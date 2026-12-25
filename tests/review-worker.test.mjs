// Code-review hardening for the Worker: tighter result caps, host-only finish/replay,
// unverified-run XP cap, unique callsigns, atomic host takeover, suspend guards and error handling.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { validateRunResult, plausibilityCaps, UNVERIFIED_RUN_XP_CAP, runXp, mineNightXp } from '../src/shared/features.js';
import { makeEnv, req, post, roomRow, memberRow, runCalls } from './helpers/fake-d1.mjs';

const now = Date.now();
const ALICE = { user_sub: 'dev:alice', callsign: 'Alice' };
const BOB = { user_sub: 'dev:bob', callsign: 'Bob' };

// A coop replay that agrees with a single Alice row (1 kill, 0 deaths, escaped, 180 s).
const ALICE_REPLAY = {
  v: 1, mapId: 'trench', mode: 'coop', dur: 180,
  players: [{ name: 'Alice' }], samples: [],
  events: [{ t: 10, kind: 'kill', by: 'Alice' }, { t: 170, kind: 'escape', by: 'Alice' }],
};
const ALICE_BODY = {
  matchId: 1, outcome: 'complete', duration: 180, mapId: 'trench', detail: 'a', escapedPid: 'a', winner: '',
  players: [{ callsign: 'Alice', pid: 'a', team: 0, score: 5000, kills: 1, deaths: 0, escaped: true }],
};

function finishEnv({ storedReplay = null, hostOnline = false, rateCount = 0, member = ALICE } = {}) {
  const roomObj = roomRow({ status: 'playing', match_id: 1, started_at: now - 200000 });
  return makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomObj],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => memberRow({ user_sub: member.user_sub, callsign: member.callsign })],
      [/SELECT last_seen FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => ({ last_seen: hostOnline ? now : now - 200000 })],
      [/SELECT COUNT\(\*\) AS c FROM rate_events WHERE user_sub = \? AND kind = \?/i, (args) => ({ c: args[1] === 'room_finish' ? rateCount : 0 })],
      [/SELECT payload FROM match_replays WHERE room_code = \? AND match_id = \?/i, () => (storedReplay ? { payload: JSON.stringify(storedReplay) } : null)],
      [/SELECT xp FROM users WHERE sub = \?/i, () => ({ xp: 0 })],
      [/SELECT summary FROM runs WHERE room_code = \? AND match_id = \?/i, () => null],
    ],
    all: [
      [/SELECT user_sub, callsign FROM room_members WHERE room_code = \?/i, () => ({ results: [ALICE, BOB] })],
      [/SELECT user_sub, score, kills, deaths, escaped FROM result_confirmations WHERE room_code = \? AND match_id = \?/i, () => ({ results: [] })],
    ],
    run: [
      [/UPDATE rooms SET status = 'finished'/i, () => ({ meta: { changes: 1 } })],
      [/INSERT INTO runs \(/i, () => ({ meta: { changes: 1, last_row_id: 77 } })],
    ],
  });
}

test('validateRunResult caps a short run to plausible stats and still accepts a real Survival run', () => {
  const shortScore = validateRunResult({
    mode: 'coop', outcome: 'complete', duration: 10,
    players: [{ pid: 'a', callsign: 'Ace', kills: 8, deaths: 0, score: 86000, escaped: true }],
  }, {});
  assert.equal(shortScore.ok, false);
  assert.equal(shortScore.reason, 'impossible_score');
  const shortKills = validateRunResult({
    mode: 'coop', outcome: 'complete', duration: 10,
    players: [{ pid: 'a', callsign: 'Ace', kills: 12, deaths: 0, score: 5000, escaped: true }],
  }, {});
  assert.equal(shortKills.reason, 'impossible_kills');
  // A real Survival clear (about 11.5k score in 87 s with no pilot kills) passes.
  const survival = validateRunResult({
    mode: 'survival', outcome: 'complete', duration: 87,
    players: [{ pid: 'a', callsign: 'Alice', kills: 0, deaths: 0, score: 11490, escaped: false }],
  }, { elapsedSec: 90 });
  assert.equal(survival.ok, true);
  assert.equal(plausibilityCaps('coop', 10).kills, 8);
  assert.equal(plausibilityCaps('coop', 10).score, 16400);
  assert.equal(UNVERIFIED_RUN_XP_CAP, 300);
});

test('finish without a stored replay logs the run but caps XP at the unverified baseline', async () => {
  const full = mineNightXp(runXp({ mode: 'coop', difficulty: 'pilot', outcome: 'complete', score: 5000, kills: 1, escaped: true, won: true, duration: 180 }), Date.now());
  assert.ok(full > UNVERIFIED_RUN_XP_CAP, 'precondition: a verified run earns more than the cap');

  const none = finishEnv({ storedReplay: null });
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', ALICE_BODY), none.env);
  assert.equal(res.status, 200);
  const data = await res.json();
  const capped = mineNightXp(UNVERIFIED_RUN_XP_CAP, Date.now());
  assert.equal(data.xpGained, capped);
  assert.equal(data.summary.replayVerified, false);
  const runInsert = runCalls(none.calls, /INSERT INTO runs \(/i)[0];
  assert.equal(JSON.parse(runInsert.args[9]).replayVerified, false);
  const userRow = runCalls(none.calls, /INSERT INTO users \(sub, name, created_at, last_seen, missions/i)[0];
  assert.equal(userRow.args[8], capped);

  const verified = finishEnv({ storedReplay: ALICE_REPLAY });
  const ok = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', ALICE_BODY), verified.env);
  assert.equal(ok.status, 200);
  const okData = await ok.json();
  assert.equal(okData.xpGained, full);
  assert.equal(okData.summary.replayVerified, true);
});

test('only the host can log the finish or upload the replay', async () => {
  const guestFinish = finishEnv({ member: BOB, hostOnline: true });
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'bob', ALICE_BODY), guestFinish.env);
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'not_host' });
  assert.equal(runCalls(guestFinish.calls, /INSERT INTO runs \(/i).length, 0, 'a guest cannot log a run');

  const guestReplay = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomRow({ status: 'playing', match_id: 1 })],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => memberRow({ user_sub: 'dev:bob', callsign: 'Bob' })],
      [/SELECT last_seen FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => ({ last_seen: now })],
    ],
  });
  const up = await worker.fetch(post('/api/rooms/ABCD/replay', 'bob', { matchId: 1, replay: ALICE_REPLAY }), guestReplay.env);
  assert.equal(up.status, 403);
  assert.deepEqual(await up.json(), { error: 'not_host' });
  assert.equal(runCalls(guestReplay.calls, /INSERT INTO match_replays/i).length, 0);
});

test('finish is rate limited per pilot', async () => {
  const env = finishEnv({ storedReplay: ALICE_REPLAY, rateCount: 12 });
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', ALICE_BODY), env.env);
  assert.equal(res.status, 429);
  assert.deepEqual(await res.json(), { error: 'rate_limited' });
  assert.equal(runCalls(env.calls, /INSERT INTO runs \(/i).length, 0);
});

test('host takeover only updates the stale host row and does not flip on a race', async () => {
  const makeRoom = () => roomRow({ status: 'lobby', host_sub: 'dev:alice' });
  const base = () => [
    [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
    [/SELECT \* FROM rooms WHERE code = \?/i, () => makeRoom()],
    [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => memberRow({ user_sub: 'dev:bob', callsign: 'Bob' })],
    [/SELECT last_seen FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => ({ last_seen: now - 200000 })],
  ];
  const updated = makeEnv({
    first: [...base(), [/SELECT host_sub FROM rooms WHERE code = \?/i, () => ({ host_sub: 'dev:bob' })]],
    all: [[/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members/i, () => ({ results: [BOB, ALICE] })]],
  });
  const res = await worker.fetch(post('/api/rooms/ABCD/settings', 'bob', {}), updated.env);
  assert.equal(res.status, 200);
  const takeover = runCalls(updated.calls, /UPDATE rooms SET host_sub = \?/i);
  assert.equal(takeover.length, 1);
  assert.match(takeover[0].sql, /AND host_sub = \?/i, 'takeover must be conditional on the old host');
  assert.deepEqual(takeover[0].args.slice(2), ['ABCD', 'dev:alice']);

  // Another member won the race: the conditional UPDATE changes nothing and the fresh host is not Bob.
  const raced = makeEnv({
    first: [...base(), [/SELECT host_sub FROM rooms WHERE code = \?/i, () => ({ host_sub: 'dev:carol' })]],
    run: [[/UPDATE rooms SET host_sub = \?/i, () => ({ meta: { changes: 0 } })]],
  });
  const lost = await worker.fetch(post('/api/rooms/ABCD/settings', 'bob', {}), raced.env);
  assert.equal(lost.status, 403);
  assert.deepEqual(await lost.json(), { error: 'not_host' });
});

test('joining with a callsign that is already in the room gets a numbered suffix', async () => {
  let insertArgs = null;
  const env = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT COUNT\(\*\) AS c FROM rate_events WHERE user_sub = \? AND kind = \?/i, () => ({ c: 0 })],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomRow({ status: 'lobby' })],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => null],
      [/SELECT 1 AS ok FROM blocks WHERE/i, () => null],
      [/SELECT 1 AS ok FROM room_members m JOIN blocks b/i, () => null],
      [/SELECT COUNT\(\*\) AS c FROM room_members WHERE room_code = \?$/i, () => ({ c: 1 })],
      [/SELECT room_code FROM room_members WHERE user_sub = \? AND room_code != \?/i, () => ({ results: [] })],
    ],
    all: [
      [/SELECT user_sub, callsign FROM room_members WHERE room_code = \?$/i, () => ({ results: [{ user_sub: 'dev:alice', callsign: 'Bob' }] })],
      [/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members/i, () => ({ results: [ALICE, BOB] })],
    ],
    run: [
      [/INSERT INTO room_members \(room_code, user_sub, callsign, joined_at, last_seen, team, ready\)/i, (args) => { insertArgs = args; return { meta: { changes: 1 } }; }],
    ],
  });
  const res = await worker.fetch(post('/api/rooms/ABCD/join', 'bob', { callsign: 'Bob' }), env.env);
  assert.equal(res.status, 200);
  assert.ok(insertArgs, 'join inserts the member');
  assert.equal(insertArgs[2], 'Bob 2');
});

test('suspended accounts are refused on the write routes that used to miss the guard', async () => {
  const until = now + 60000;
  for (const [path, body] of [
    ['/api/me/loadout', {}],
    ['/api/me/import-offline', { runs: [] }],
    ['/api/blocks/remove', { sub: 'dev:carol' }],
    ['/api/social/respond', { sub: 'dev:carol', accept: true }],
    ['/api/social/remove', { sub: 'dev:carol' }],
    ['/api/social/invite/respond', { id: 1, accept: true }],
    ['/api/push/unsubscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc' }],
    ['/api/push/test', {}],
  ]) {
    const env = makeEnv({ first: [[/SELECT suspended_until FROM users WHERE sub = \?/i, () => ({ suspended_until: until })]] });
    const res = await worker.fetch(post(path, 'alice', body), env.env);
    assert.equal(res.status, 403, path);
    const data = await res.json();
    assert.equal(data.error, 'suspended', path);
    assert.equal(data.until, until, path);
  }
});

test('malformed dev cookies do not crash session lookup', async () => {
  const env = makeEnv();
  const res = await worker.fetch(req('/api/session', { headers: { Cookie: 'dd_dev_user=%E0%A4%A' } }), env.env);
  assert.equal(res.status, 200);
});

test('an unexpected database error returns JSON for API routes instead of an HTML crash page', async () => {
  const env = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT xp, offline_imported FROM users WHERE sub = \?/i, () => { throw new Error('db down'); }],
    ],
  });
  const run = {
    mode: 'coop', mapId: 'abyss', difficulty: 'pilot', outcome: 'complete', score: 500, kills: 1, duration: 60, escaped: true, won: true,
  };
  const res = await worker.fetch(post('/api/me/import-offline', 'alice', { runs: [run] }), env.env);
  assert.equal(res.status, 500);
  assert.match(res.headers.get('Content-Type') || '', /application\/json/);
  assert.deepEqual(await res.json(), { error: 'server_error' });
});

test('the 30 second fallback clamps an unconfirmed pilot row to the plausibility caps', async () => {
  const created = now - 40000;
  const room = roomRow({ status: 'finished', match_id: 1, updated_at: now });
  const run = {
    id: 42, room_code: 'ABCD', match_id: 1, seed: 123, outcome: 'complete', duration: 10,
    players: JSON.stringify([{ callsign: 'Bob', pid: 'b', team: 0, score: 999999, kills: 500, deaths: 0, escaped: true }]),
    summary: JSON.stringify({ matchId: 1, mapId: 'trench', winner: '', winnerTeam: -1 }),
    created_at: created,
  };
  const env = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => room],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => memberRow({ callsign: 'Alice' })],
      [/SELECT \* FROM runs WHERE room_code = \? AND match_id = \? ORDER BY id DESC LIMIT 1/i, () => run],
    ],
    all: [
      [/SELECT m\.user_sub, m\.callsign, m\.team FROM room_members m\s+LEFT JOIN run_participants p/i, () => ({ results: [{ user_sub: 'dev:bob', callsign: 'Bob', team: 0 }] })],
      [/SELECT user_sub, score, kills, deaths, escaped FROM result_confirmations WHERE room_code = \? AND match_id = \?/i, () => ({ results: [] })],
      [/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members WHERE room_code = \? ORDER BY joined_at ASC, user_sub ASC/i, () => ({ results: [{ ...ALICE, joined_at: now - 1000, last_seen: now, team: 0, ready: 0 }, { ...BOB, joined_at: now - 1000, last_seen: now, team: 0, ready: 0 }] })],
    ],
  });
  const res = await worker.fetch(req('/api/rooms/ABCD', { user: 'alice' }), env.env);
  assert.equal(res.status, 200);
  const parts = runCalls(env.calls, /INSERT INTO run_participants/i);
  assert.equal(parts.length, 1);
  // duration 10, coop: kills cap 8, score cap 8000 + 10*200 + 8*800 = 16400.
  assert.deepEqual(parts[0].args.slice(0, 12), [42, 'dev:bob', 'Bob', 'coop', 'trench', 'complete', 16400, 8, 0, 1, 1, 10]);
});
