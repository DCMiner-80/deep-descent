// Batch 2 worker routes: parties, weekly mine, seed challenges, replays, client errors,
// admin funnel/notes, share links, Web Push routes and public helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, * as workerExports from '../src/worker.js';
import {
  RATE_LIMITS, METRIC_EVENTS, METRIC_LABELS, buildFunnel, adminReportsHtml,
  base64UrlEncode, base64UrlDecode,
} from '../src/worker.js';
import { weeklyConfig } from '../src/shared/features.js';
import {
  ORIGIN, makeEnv, req, post, postForm, runCalls, allCalls, firstCalls, roomRow, memberRow, captureRoomWrites,
} from './helpers/fake-d1.mjs';

const now = () => Date.now();
const replayFor = (overrides = {}) => ({
  v: 1, mapId: 'abyss', mode: 'coop', dur: 180, players: [{ name: 'Alice' }, { name: 'Bob' }],
  cells: [[-20, -10, 40, 20]],
  samples: [{ t: 0, p: [[0, 0, 0], [3, 0, -4]] }, { t: 1.5, p: [[1, 0.5, 2], [2, 0, -3]] }],
  events: [
    { t: 10, kind: 'kill', by: 'Alice' },
    { t: 20, kind: 'death', target: 'Bob' },
    { t: 100, kind: 'escape', by: 'Alice' },
  ],
  ...overrides,
});
const resultPlayers = () => [
  { callsign: 'Alice', pid: 'a', team: 0, score: 5000, kills: 1, deaths: 0, escaped: 1, won: 1 },
  { callsign: 'Bob', pid: 'b', team: 0, score: 3000, kills: 0, deaths: 1, escaped: 0, won: 0 },
];
const pushSubRow = () => ({
  endpoint: 'https://push.example.net/send/abc', p256dh: 'BOr7b2x0d3h0dXJl', auth: 'YXV0aHNlY3JldDE2Yg',
});

// ---------------------------------------------------------------------------
// Parties
// ---------------------------------------------------------------------------
function partyCreateEnv(state) {
  return makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT 1 AS ok FROM parties WHERE code = \?/i, () => null],
      [/SELECT code, leader_sub, room_code, created_at FROM parties WHERE code = \?/i, () => state.party],
    ],
    all: [
      [/SELECT user_sub, name, callsign, joined_at FROM party_members WHERE party_code = \?/i, () => ({ results: state.members })],
    ],
    run: [
      [/INSERT INTO parties \(code, leader_sub, room_code, created_at\)/i, (args) => {
        state.party = { code: args[0], leader_sub: args[1], room_code: args[2], created_at: args[3] };
        return { meta: { changes: 1 } };
      }],
      [/INSERT INTO party_members \(party_code, user_sub, name, callsign, joined_at\)/i, (args) => {
        state.members.push({ user_sub: args[1], name: args[2], callsign: args[3], joined_at: args[4] });
        return { meta: { changes: 1 } };
      }],
    ],
  });
}

test('POST /api/party/create creates a 6-char party with the caller as leader', async () => {
  const state = { party: null, members: [] };
  const { env, calls } = partyCreateEnv(state);
  const res = await worker.fetch(post('/api/party/create', 'alice', {}), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.match(data.party.code, /^[A-Z0-9]{6}$/);
  assert.equal(data.party.leaderSub, 'dev:alice');
  assert.equal(data.party.roomCode, '');
  assert.deepEqual(data.party.members, [{ sub: 'dev:alice', name: 'alice', callsign: 'alice', leader: true }]);
  assert.equal(state.party.leader_sub, 'dev:alice');
  assert.equal(state.members.length, 1);
  assert.equal(state.members[0].user_sub, 'dev:alice');
  assert.ok(runCalls(calls, /INSERT INTO rate_events/i).some((c) => c.args[1] === 'party_create'));
  assert.ok(runCalls(calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'party_created'));

  // Origin and sign-in are enforced on party writes, and the create limit is 10 per hour.
  const evil = await worker.fetch(req('/api/party/create', { method: 'POST', user: 'alice', body: {}, headers: { Origin: 'https://evil.example' } }), env);
  assert.equal(evil.status, 403);
  assert.deepEqual(await evil.json(), { error: 'bad_origin' });
  const anon = await worker.fetch(req('/api/party/create', { method: 'POST', body: {}, headers: { Origin: ORIGIN } }), env);
  assert.equal(anon.status, 401);
  const limited = makeEnv({ first: [[/SELECT COUNT\(\*\) AS c FROM rate_events WHERE user_sub = \? AND kind = \?/i, () => ({ c: 10 })]] });
  const rl = await worker.fetch(post('/api/party/create', 'alice', {}), limited.env);
  assert.equal(rl.status, 429);
  assert.deepEqual(await rl.json(), { error: 'rate_limited' });
  assert.equal(runCalls(limited.calls, /INSERT INTO parties/i).length, 0);
});

test('POST /api/party/join validates codes, party size and membership', async () => {
  const state = { party: { code: 'ABC234', leader_sub: 'dev:bob', room_code: '', created_at: 1 }, members: [{ user_sub: 'dev:bob', name: 'bob', callsign: 'bob', joined_at: 1 }] };
  const envFor = (party, existing = null, count = 1) => makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT code, leader_sub, room_code, created_at FROM parties WHERE code = \?$/i, () => state.party],
      [/SELECT code, leader_sub FROM parties WHERE code = \?$/i, () => party],
      [/SELECT 1 AS ok FROM party_members WHERE party_code = \? AND user_sub = \?$/i, () => existing],
      [/SELECT COUNT\(\*\) AS c FROM party_members WHERE party_code = \?$/i, () => ({ c: count })],
    ],
    all: [
      [/SELECT p.code, p.leader_sub FROM parties p JOIN party_members m/i, () => ({ results: [] })],
      [/SELECT user_sub, name, callsign, joined_at FROM party_members WHERE party_code = \?/i, () => ({ results: state.members })],
    ],
    run: [
      [/INSERT INTO party_members \(party_code, user_sub, name, callsign, joined_at\)/i, (args) => {
        state.members.push({ user_sub: args[1], name: args[2], callsign: args[3], joined_at: args[4] });
        return { meta: { changes: 1 } };
      }],
    ],
  });

  const bad = await worker.fetch(post('/api/party/join', 'alice', { code: 'bad' }), envFor(state.party).env);
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'bad_request' });

  const missing = await worker.fetch(post('/api/party/join', 'alice', { code: 'ZZZZZZ' }), envFor(null).env);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'party_not_found' });

  const fullEnv = envFor(state.party, null, 4);
  const full = await worker.fetch(post('/api/party/join', 'alice', { code: 'abc234' }), fullEnv.env);
  assert.equal(full.status, 409);
  assert.deepEqual(await full.json(), { error: 'party_full' });
  assert.equal(runCalls(fullEnv.calls, /INSERT INTO party_members/i).length, 0);
  assert.equal(runCalls(fullEnv.calls, /INSERT INTO metrics/i).length, 0);

  // Joining a party you are already in is idempotent, even when it is full.
  state.members.push({ user_sub: 'dev:alice', name: 'alice', callsign: 'alice', joined_at: 2 });
  const already = await worker.fetch(post('/api/party/join', 'alice', { code: 'abc234' }), envFor(state.party, { ok: 1 }, 4).env);
  assert.equal(already.status, 200);
  assert.equal((await already.json()).party.members.length, 2);
  state.members.pop();

  const okEnv = envFor(state.party, null, 1);
  const ok = await worker.fetch(post('/api/party/join', 'alice', { code: ' abc234 ' }), okEnv.env);
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.party.code, 'ABC234');
  assert.deepEqual(data.party.members.map((m) => m.sub), ['dev:bob', 'dev:alice']);
  assert.equal(data.party.members[1].leader, false);
  assert.ok(runCalls(okEnv.calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'party_joined'));
});

test('POST /api/party/kick and /leave enforce leadership and promote the next leader', async () => {
  const party = { code: 'ABC234', leader_sub: 'dev:alice', room_code: 'WXYZ', created_at: 1 };
  const members = [
    { user_sub: 'dev:alice', name: 'alice', callsign: 'alice', joined_at: 1 },
    { user_sub: 'dev:bob', name: 'bob', callsign: 'bob', joined_at: 2 },
  ];
  const kickEnv = (leaderSub, target = true) => makeEnv({
    first: [
      [/SELECT p.code FROM parties p JOIN party_members m/i, () => ({ code: 'ABC234' })],
      [/SELECT leader_sub FROM parties WHERE code = \?$/i, () => ({ leader_sub: leaderSub })],
      [/SELECT 1 AS ok FROM party_members WHERE party_code = \? AND user_sub = \?$/i, () => (target ? { ok: 1 } : null)],
      [/SELECT code, leader_sub, room_code, created_at FROM parties WHERE code = \?/i, () => party],
    ],
    all: [
      [/SELECT user_sub, name, callsign, joined_at FROM party_members WHERE party_code = \?/i, () => ({ results: [members[0]] })],
    ],
  });
  const notLeader = await worker.fetch(post('/api/party/kick', 'bob', { sub: 'dev:alice' }), kickEnv('dev:alice').env);
  assert.equal(notLeader.status, 403);
  assert.deepEqual(await notLeader.json(), { error: 'not_leader' });

  const self = await worker.fetch(post('/api/party/kick', 'alice', { sub: 'dev:alice' }), kickEnv('dev:alice').env);
  assert.equal(self.status, 404);
  assert.deepEqual(await self.json(), { error: 'not_in_party' });

  const gone = await worker.fetch(post('/api/party/kick', 'alice', { sub: 'dev:carol' }), kickEnv('dev:alice', false).env);
  assert.equal(gone.status, 404);
  assert.deepEqual(await gone.json(), { error: 'not_in_party' });

  const okEnv = kickEnv('dev:alice');
  const ok = await worker.fetch(post('/api/party/kick', 'alice', { sub: 'dev:bob' }), okEnv.env);
  assert.equal(ok.status, 200);
  assert.deepEqual(runCalls(okEnv.calls, /DELETE FROM party_members WHERE party_code = \? AND user_sub = \?$/i)[0].args, ['ABC234', 'dev:bob']);
  assert.equal((await ok.json()).party.code, 'ABC234');

  const nobody = makeEnv({
    first: [[/SELECT p.code FROM parties p JOIN party_members m/i, () => null]],
  });
  const notIn = await worker.fetch(post('/api/party/kick', 'alice', { sub: 'dev:bob' }), nobody.env);
  assert.equal(notIn.status, 404);
  assert.deepEqual(await notIn.json(), { error: 'not_in_party' });

  // Leader leaves: the oldest remaining member becomes leader and the room link is cleared.
  const leaveLeader = makeEnv({
    all: [
      [/SELECT p.code, p.leader_sub FROM parties p JOIN party_members m/i, () => ({ results: [{ code: 'ABC234', leader_sub: 'dev:alice' }] })],
      [/SELECT user_sub FROM party_members WHERE party_code = \? ORDER BY joined_at ASC, user_sub ASC/i, () => ({ results: [{ user_sub: 'dev:bob' }, { user_sub: 'dev:carol' }] })],
    ],
  });
  const r1 = await worker.fetch(post('/api/party/leave', 'alice', {}), leaveLeader.env);
  assert.equal(r1.status, 200);
  assert.deepEqual(await r1.json(), { party: null });
  assert.deepEqual(runCalls(leaveLeader.calls, /DELETE FROM party_members WHERE party_code = \? AND user_sub = \?$/i)[0].args, ['ABC234', 'dev:alice']);
  const promote = runCalls(leaveLeader.calls, /UPDATE parties SET leader_sub = \?, room_code = '' WHERE code = \?/i);
  assert.equal(promote.length, 1);
  assert.deepEqual(promote[0].args, ['dev:bob', 'ABC234']);

  // Last member leaves: the party row is removed.
  const leaveLast = makeEnv({
    all: [
      [/SELECT p.code, p.leader_sub FROM parties p JOIN party_members m/i, () => ({ results: [{ code: 'ABC234', leader_sub: 'dev:bob' }] })],
      [/SELECT user_sub FROM party_members WHERE party_code = \? ORDER BY joined_at ASC, user_sub ASC/i, () => ({ results: [] })],
    ],
  });
  await worker.fetch(post('/api/party/leave', 'bob', {}), leaveLast.env);
  assert.equal(runCalls(leaveLast.calls, /DELETE FROM parties WHERE code = \?$/i)[0].args[0], 'ABC234');
  assert.equal(runCalls(leaveLast.calls, /UPDATE parties SET leader_sub/i).length, 0);
});

test('POST /api/party/queue opens a coop room with the whole party and notifies members', async () => {
  const cap = captureRoomWrites();
  const party = { code: 'ABC234', leader_sub: 'dev:alice', room_code: '' };
  const members = [
    { user_sub: 'dev:alice', name: 'alice', callsign: 'alice', joined_at: 1 },
    { user_sub: 'dev:bob', name: 'bob', callsign: 'bob', joined_at: 2 },
    { user_sub: 'dev:carol', name: 'carol', callsign: 'carol', joined_at: 3 },
  ];
  const { env, calls } = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT p.code FROM parties p JOIN party_members m/i, () => ({ code: 'ABC234' })],
      [/SELECT code, leader_sub, room_code FROM parties WHERE code = \?$/i, () => (members[0].user_sub === 'dev:alice' ? party : { ...party, leader_sub: 'dev:bob' })],
      [/SELECT 1 AS ok FROM rooms WHERE code = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => cap.state.room],
    ],
    all: [
      [/SELECT user_sub, name, callsign FROM party_members WHERE party_code = \?/i, () => ({ results: members })],
      [/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members WHERE room_code = \?/i, () => ({ results: cap.state.members })],
      [/SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_sub = \?/i, () => ({ results: [] })],
    ],
    run: cap.run,
  });
  const res = await worker.fetch(post('/api/party/queue', 'alice', {}), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(data.room && data.room.code);
  assert.equal(data.room.code, cap.state.room.code);
  assert.equal(cap.state.room.host_sub, 'dev:alice');
  assert.equal(cap.state.room.name, "alice's Party");
  assert.equal(cap.state.room.mode, 'coop');
  assert.equal(cap.state.room.status, 'lobby');
  assert.deepEqual(cap.state.members.map((m) => m.user_sub), ['dev:alice', 'dev:bob', 'dev:carol']);
  assert.equal(data.room.crew, 3);
  const updateParty = runCalls(calls, /UPDATE parties SET room_code = \? WHERE code = \?/i);
  assert.equal(updateParty.length, 1);
  assert.deepEqual(updateParty[0].args, [cap.state.room.code, 'ABC234']);
  const metrics = runCalls(calls, /INSERT INTO metrics/i).map((c) => c.args[0]);
  assert.ok(metrics.includes('party_queued') && metrics.includes('rooms_created'));
  const pushLookups = allCalls(calls, /FROM push_subscriptions WHERE user_sub = \?/i).map((c) => c.args[0]);
  assert.deepEqual(pushLookups, ['dev:bob', 'dev:carol'], 'other party members get a party-ready push');

  // A second queue call reuses the lobby room linked to the party.
  const reuse = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT p.code FROM parties p JOIN party_members m/i, () => ({ code: 'ABC234' })],
      [/SELECT code, leader_sub, room_code FROM parties WHERE code = \?$/i, () => ({ ...party, room_code: 'WXYZ' })],
      [/SELECT code FROM rooms WHERE code = \? AND status = 'lobby' AND updated_at > \?/i, () => ({ code: 'WXYZ' })],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomRow({ code: 'WXYZ', host_sub: 'dev:alice', name: "alice's Party" })],
    ],
    all: [
      [/SELECT user_sub, name, callsign FROM party_members WHERE party_code = \?/i, () => ({ results: members })],
      [/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members WHERE room_code = \?/i, () => ({ results: [{ user_sub: 'dev:alice', callsign: 'alice', joined_at: 1, last_seen: now(), team: 0, ready: 0 }] })],
    ],
  });
  const res2 = await worker.fetch(post('/api/party/queue', 'alice', {}), reuse.env);
  assert.equal(res2.status, 200);
  assert.equal((await res2.json()).room.code, 'WXYZ');
  assert.equal(runCalls(reuse.calls, /INSERT INTO rooms \(/i).length, 0);

  // Only the leader can queue the party.
  const notLeader = await worker.fetch(post('/api/party/queue', 'alice', {}), makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT p.code FROM parties p JOIN party_members m/i, () => ({ code: 'ABC234' })],
      [/SELECT code, leader_sub, room_code FROM parties WHERE code = \?$/i, () => ({ code: 'ABC234', leader_sub: 'dev:bob', room_code: '' })],
    ],
  }).env);
  assert.equal(notLeader.status, 403);
  assert.deepEqual(await notLeader.json(), { error: 'not_leader' });
});

// ---------------------------------------------------------------------------
// Weekly community mine
// ---------------------------------------------------------------------------
test('GET /api/weekly returns the config, deduped top 10, personal best and past winners', async () => {
  const t = now();
  const weekKey = weeklyConfig(t).weekKey;
  const seenBinds = [];
  const { env } = makeEnv({
    all: [
      [/SELECT user_sub, name, score, duration, outcome, escaped, created_at FROM weekly_runs WHERE week_key = \? ORDER BY score DESC, duration ASC, id ASC LIMIT 200/i, () => ({ results: [
        { user_sub: 'dev:alice', name: 'Alice', score: 12000, duration: 240, outcome: 'complete', escaped: 1, created_at: t },
        { user_sub: 'dev:alice', name: 'Alice', score: 4000, duration: 100, outcome: 'failed', escaped: 0, created_at: t - 1000 },
        { user_sub: 'dev:bob', name: 'Bob', score: 9000, duration: 200, outcome: 'complete', escaped: 1, created_at: t - 2000 },
      ] })],
      [/SELECT DISTINCT week_key FROM weekly_runs WHERE week_key != \?/i, () => ({ results: [{ week_key: '2026-W01' }] })],
    ],
    first: [
      [/SELECT COUNT\(\*\) AS c FROM weekly_runs WHERE week_key = \? AND user_sub = \?/i, () => ({ c: 2 })],
      [/SELECT name, score FROM weekly_runs WHERE week_key = \? ORDER BY score DESC, duration ASC, id ASC LIMIT 1/i, (args) => {
        seenBinds.push(args[0]);
        return { name: 'Cara', score: 15000 };
      }],
    ],
  });
  const res = await worker.fetch(req('/api/weekly', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  const conf = weeklyConfig();
  assert.deepEqual(data.config, conf);
  assert.equal(data.label, conf.label);
  assert.equal(data.startsAt, conf.startsAt);
  assert.equal(data.endsAt, conf.endsAt);
  assert.equal(data.top.length, 2, 'one row per pilot');
  assert.deepEqual(data.top[0], { rank: 1, name: 'Alice', score: 12000, duration: 240, outcome: 'complete', escaped: true, you: true });
  assert.deepEqual(data.top[1], { rank: 2, name: 'Bob', score: 9000, duration: 200, outcome: 'complete', escaped: true, you: false });
  assert.deepEqual(data.me, { played: true, runs: 2, bestScore: 12000, bestDuration: 240, bestOutcome: 'complete' });
  assert.deepEqual(seenBinds, ['2026-W01'], 'past lookups only read earlier weeks');
  assert.equal(data.past.length, 1);
  assert.equal(data.past[0].weekKey, '2026-W01');
  assert.equal(data.past[0].winnerName, 'Cara');
  assert.equal(data.past[0].winnerScore, 15000);
  assert.ok(data.past[0].mapId && data.past[0].difficulty);

  // A fresh week with no runs yet.
  const empty = await worker.fetch(req('/api/weekly', { user: 'alice' }), makeEnv().env);
  assert.equal(empty.status, 200);
  const d2 = await empty.json();
  assert.deepEqual(d2.top, []);
  assert.deepEqual(d2.past, []);
  assert.deepEqual(d2.me, { played: false, runs: 0, bestScore: 0, bestDuration: null, bestOutcome: '' });
  assert.equal(d2.config.weekKey, weekKey);
});

test('POST /api/weekly/start issues a token and finish logs a valid run', async () => {
  const { env, calls } = makeEnv();
  const res = await worker.fetch(post('/api/weekly/start', 'alice', {}), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  const conf = weeklyConfig();
  assert.equal(data.weekKey, conf.weekKey);
  assert.deepEqual(data.config, conf);
  assert.match(data.token, /^[0-9a-f]{32}$/);
  assert.equal(data.endsAt, conf.endsAt);
  assert.equal(data.startedAt, data.serverNow);
  const upsert = runCalls(calls, /INSERT INTO weekly_starts/i);
  assert.equal(upsert.length, 1);
  assert.deepEqual(upsert[0].args.slice(0, 2), ['dev:alice', conf.weekKey]);
  assert.equal(upsert[0].args[2], data.token);
  assert.ok(runCalls(calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'weekly_started'));
  const anon = await worker.fetch(req('/api/weekly/start', { method: 'POST', body: {}, headers: { Origin: ORIGIN } }), env);
  assert.equal(anon.status, 401);

  // Finish a valid run.
  const startedAt = Date.now() - 120000;
  const fin = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM weekly_starts WHERE user_sub = \?$/i, () => ({ user_sub: 'dev:alice', week_key: conf.weekKey, token: 'tok123', created_at: startedAt })],
      [/SELECT COUNT\(\*\) AS c FROM weekly_runs WHERE week_key = \? AND user_sub = \?/i, () => ({ c: 0 })],
      [/SELECT score, duration, outcome FROM weekly_runs WHERE week_key = \? AND user_sub = \?/i, () => ({ score: 4000, duration: 120, outcome: 'complete' })],
    ],
    all: [[/SELECT user_sub, score, duration, id FROM weekly_runs WHERE week_key = \? ORDER BY score DESC, duration ASC, id ASC/i, () => ({ results: [{ user_sub: 'dev:bob', score: 9000, duration: 100, id: 1 }, { user_sub: 'dev:alice', score: 4000, duration: 120, id: 2 }] })]],
    run: [[/INSERT INTO weekly_runs/i, () => ({ meta: { changes: 1, last_row_id: 91 } })]],
  });
  const ok = await worker.fetch(post('/api/weekly/finish', 'alice', { token: 'tok123', outcome: 'complete', score: 4000, kills: 5, deaths: 0, duration: 120, escaped: true, callsign: 'Ace' }), fin.env);
  assert.equal(ok.status, 200);
  const out = await ok.json();
  assert.equal(out.ok, true);
  assert.equal(out.runId, 91);
  assert.equal(out.rank, 2);
  assert.deepEqual(out.best, { score: 4000, duration: 120, outcome: 'complete' });
  const del = runCalls(fin.calls, /DELETE FROM weekly_starts WHERE user_sub = \? AND token = \?/i);
  assert.equal(del.length, 1);
  assert.deepEqual(del[0].args, ['dev:alice', 'tok123']);
  const ins = runCalls(fin.calls, /INSERT INTO weekly_runs/i);
  assert.equal(ins.length, 1);
  assert.deepEqual(ins[0].args.slice(0, 9), [conf.weekKey, 'dev:alice', 'Ace', 'complete', 4000, 5, 0, 120, 1]);
  assert.ok(runCalls(fin.calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'weekly_finished'));
});

test('POST /api/weekly/finish rejects expired tokens, extra attempts and impossible results', async () => {
  const conf = weeklyConfig();
  const base = { token: 'tok123', outcome: 'complete', score: 4000, kills: 5, deaths: 0, duration: 120, escaped: true };
  const envFor = ({ start = { user_sub: 'dev:alice', week_key: conf.weekKey, token: 'tok123', created_at: Date.now() - 120000 }, attempts = 0, claim = 1 } = {}) => makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM weekly_starts WHERE user_sub = \?$/i, () => start],
      [/SELECT COUNT\(\*\) AS c FROM weekly_runs WHERE week_key = \? AND user_sub = \?/i, () => ({ c: attempts })],
    ],
    run: [
      [/DELETE FROM weekly_starts WHERE user_sub = \? AND token = \?/i, () => ({ meta: { changes: claim } })],
      [/INSERT INTO weekly_runs/i, () => ({ meta: { changes: 1, last_row_id: 5 } })],
    ],
  });
  const cases = [
    [{ start: null }, base, 409, { error: 'weekly_expired' }],
    [{ start: { user_sub: 'dev:alice', week_key: '2020-W01', token: 'tok123', created_at: Date.now() - 120000 } }, base, 409, { error: 'weekly_expired' }],
    [{ start: { user_sub: 'dev:alice', week_key: conf.weekKey, token: 'other', created_at: Date.now() - 120000 } }, base, 409, { error: 'weekly_expired' }],
    [{}, { ...base, outcome: 'victory' }, 400, { error: 'bad_request' }],
    [{}, { ...base, escaped: false }, 422, { error: 'invalid_result', reason: 'complete_without_escape' }],
    [{}, { ...base, duration: 5 }, 422, { error: 'invalid_result', reason: 'too_fast_to_escape' }],
    [{ start: { user_sub: 'dev:alice', week_key: conf.weekKey, token: 'tok123', created_at: Date.now() - 3000 } }, { ...base, duration: 120 }, 422, { error: 'invalid_result', reason: 'duration_exceeds_match_clock' }],
    [{ attempts: 30 }, base, 429, { error: 'rate_limited' }],
    [{ claim: 0 }, base, 409, { error: 'weekly_expired' }],
  ];
  for (const [opts, body, status, payload] of cases) {
    const e = envFor(opts);
    const res = await worker.fetch(post('/api/weekly/finish', 'alice', body), e.env);
    assert.equal(res.status, status, JSON.stringify(payload));
    assert.deepEqual(await res.json(), payload);
    assert.equal(runCalls(e.calls, /INSERT INTO weekly_runs/i).length, 0, 'rejected finishes never log a run');
  }
  const failed = await worker.fetch(post('/api/weekly/finish', 'alice', { token: 'tok123', outcome: 'failed', score: 500, kills: 2, deaths: 0, duration: 60, escaped: false }), envFor().env);
  assert.equal(failed.status, 200, 'a failed weekly run is still logged');
});

// ---------------------------------------------------------------------------
// Share-a-seed challenges
// ---------------------------------------------------------------------------
test('POST /api/seeds creates a 6-char challenge and validates the rules', async () => {
  const inserts = [];
  const { env, calls } = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT 1 AS ok FROM seed_challenges WHERE code = \?/i, () => null],
    ],
    run: [[/INSERT INTO seed_challenges/i, (args) => {
      inserts.push(args);
      return { meta: { changes: 1 } };
    }]],
  });
  const res = await worker.fetch(post('/api/seeds', 'alice', { mapId: 'spire', difficulty: 'ace', objective: 'drill', modifier: 'meltdown', title: ' Relay <rush> ', seed: 777 }), env);
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.match(data.code, /^[A-Z0-9]{6}$/);
  assert.equal(data.title, 'Relay rush');
  assert.equal(data.config.code, data.code);
  assert.equal(data.config.mapId, 'spire');
  assert.equal(data.config.difficulty, 'ace');
  assert.equal(data.config.objective, 'drill');
  assert.equal(data.config.modifier, 'meltdown');
  assert.equal(data.config.seed, 777);
  assert.equal(data.config.escapeSeconds, 45);
  assert.equal(inserts.length, 1);
  const args = inserts[0];
  assert.deepEqual(args.slice(0, 9), [data.code, 'dev:alice', 'alice', 'Relay rush', 'spire', 'ace', 'drill', 'meltdown', 777]);
  assert.ok(runCalls(calls, /INSERT INTO rate_events/i).some((c) => c.args[1] === 'seed_create'));
  assert.ok(runCalls(calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'seed_created'));

  // Bad maps are rejected before any insert.
  const before = inserts.length;
  for (const body of [{ mapId: 'atlantis' }, {}, { mapId: 'abyss', title: 42, seed: 'nope' }]) {
    const badEnv = makeEnv({ first: [[/SELECT suspended_until FROM users WHERE sub = \?/i, () => null]] });
    const bad = await worker.fetch(post('/api/seeds', 'alice', body), badEnv.env);
    if (body.mapId === 'abyss') {
      assert.equal(bad.status, 201, 'missing difficulty/objective/modifier get safe defaults');
      const d = await bad.json();
      assert.equal(d.config.difficulty, 'pilot');
      assert.equal(d.config.objective, 'core');
      assert.equal(d.config.modifier, 'none');
      assert.ok(d.config.seed > 0, 'a random seed is generated when missing');
      assert.ok(d.title.length > 0);
    } else {
      assert.equal(bad.status, 400);
      assert.deepEqual(await bad.json(), { error: 'bad_request' });
      assert.equal(runCalls(badEnv.calls, /INSERT INTO seed_challenges/i).length, 0);
    }
  }
  assert.equal(inserts.length, before);

  const limited = makeEnv({ first: [
    [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
    [/SELECT COUNT\(\*\) AS c FROM rate_events WHERE user_sub = \? AND kind = \?/i, () => ({ c: 10 })],
  ] });
  const rl = await worker.fetch(post('/api/seeds', 'alice', { mapId: 'abyss' }), limited.env);
  assert.equal(rl.status, 429);
  assert.deepEqual(await rl.json(), { error: 'rate_limited' });
});

test('GET /api/seeds/:code returns the challenge view and rejects unknown codes', async () => {
  const t = now();
  const row = { code: 'ABC234', creator_sub: 'dev:bob', creator_name: 'Bob', title: 'Relay rush', map_id: 'spire', difficulty: 'ace', objective: 'drill', modifier: 'meltdown', seed: 777, plays: 3, created_at: t };
  const { env } = makeEnv({
    first: [
      [/SELECT \* FROM seed_challenges WHERE code = \?$/i, () => row],
      [/SELECT COUNT\(\*\) AS c FROM seed_runs WHERE code = \? AND user_sub = \?/i, () => ({ c: 1 })],
    ],
    all: [[/SELECT user_sub, name, score, duration, outcome, escaped, created_at FROM seed_runs WHERE code = \? ORDER BY score DESC, duration ASC, id ASC LIMIT 200/i, () => ({ results: [
      { user_sub: 'dev:alice', name: 'Alice', score: 8000, duration: 150, outcome: 'complete', escaped: 1, created_at: t },
      { user_sub: 'dev:alice', name: 'Alice', score: 2000, duration: 60, outcome: 'failed', escaped: 0, created_at: t - 1000 },
      { user_sub: 'dev:bob', name: 'Bob', score: 9500, duration: 170, outcome: 'complete', escaped: 1, created_at: t - 2000 },
    ] })]],
  });
  const res = await worker.fetch(req('/api/seeds/abc234', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.code, 'ABC234');
  assert.equal(data.title, 'Relay rush');
  assert.equal(data.creatorName, 'Bob');
  assert.equal(data.plays, 3);
  assert.equal(data.createdAt, t);
  assert.deepEqual(data.config, { code: 'ABC234', title: 'Relay rush', mode: 'coop', mapId: 'spire', difficulty: 'ace', objective: 'drill', modifier: 'meltdown', seed: 777, relays: true, boss: true, hazards: true, escapeSeconds: 45 });
  assert.deepEqual(data.top.map((e) => [e.rank, e.name, e.score, e.you]), [[1, 'Bob', 9500, false], [2, 'Alice', 8000, true]]);
  assert.deepEqual(data.me, { played: true, runs: 1, bestScore: 8000, bestDuration: 150, bestOutcome: 'complete' });

  const missing = await worker.fetch(req('/api/seeds/ZZZZZZ', { user: 'alice' }), makeEnv().env);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'seed_not_found' });
});

test('POST /api/seeds/:code/start and finish issue tokens and log runs', async () => {
  const row = { code: 'ABC234', creator_sub: 'dev:bob', creator_name: 'Bob', title: 'Relay rush', map_id: 'spire', difficulty: 'ace', objective: 'drill', modifier: 'meltdown', seed: 777, plays: 0, created_at: 1 };
  const startEnv = makeEnv({ first: [
    [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
    [/SELECT \* FROM seed_challenges WHERE code = \?$/i, () => row],
  ] });
  const started = await worker.fetch(post('/api/seeds/abc234/start', 'alice', {}), startEnv.env);
  assert.equal(started.status, 200);
  const sdata = await started.json();
  assert.equal(sdata.code, 'ABC234');
  assert.equal(sdata.title, 'Relay rush');
  assert.match(sdata.token, /^[0-9a-f]{32}$/);
  assert.equal(sdata.config.seed, 777);
  assert.equal(sdata.config.mapId, 'spire', 'start uses the stored challenge rules');
  assert.equal(sdata.config.difficulty, 'ace');
  assert.equal(sdata.config.modifier, 'meltdown');
  const upsert = runCalls(startEnv.calls, /INSERT INTO seed_starts/i);
  assert.equal(upsert.length, 1);
  assert.deepEqual(upsert[0].args.slice(0, 2), ['ABC234', 'dev:alice']);
  assert.equal(upsert[0].args[2], sdata.token);
  assert.ok(runCalls(startEnv.calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'seed_started'));

  const noSeed = await worker.fetch(post('/api/seeds/ZZZZZZ/start', 'alice', {}), makeEnv({ first: [[/SELECT suspended_until FROM users WHERE sub = \?/i, () => null]] }).env);
  assert.equal(noSeed.status, 404);
  assert.deepEqual(await noSeed.json(), { error: 'seed_not_found' });

  // Finish a valid run.
  const fin = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM seed_challenges WHERE code = \?$/i, () => row],
      [/SELECT \* FROM seed_starts WHERE code = \? AND user_sub = \?$/i, () => ({ code: 'ABC234', user_sub: 'dev:alice', token: 'tok123', created_at: Date.now() - 120000 })],
      [/SELECT score, duration, outcome FROM seed_runs WHERE code = \? AND user_sub = \?/i, () => ({ score: 4000, duration: 120, outcome: 'complete' })],
    ],
    all: [[/SELECT user_sub, score, duration, id FROM seed_runs WHERE code = \? ORDER BY score DESC, duration ASC, id ASC/i, () => ({ results: [{ user_sub: 'dev:bob', score: 9000, duration: 100, id: 1 }, { user_sub: 'dev:alice', score: 4000, duration: 120, id: 2 }] })]],
    run: [[/INSERT INTO seed_runs/i, () => ({ meta: { changes: 1, last_row_id: 61 } })]],
  });
  const ok = await worker.fetch(post('/api/seeds/ABC234/finish', 'alice', { token: 'tok123', outcome: 'complete', score: 4000, kills: 5, deaths: 1, duration: 120, escaped: true, callsign: 'Ace' }), fin.env);
  assert.equal(ok.status, 200);
  const out = await ok.json();
  assert.equal(out.ok, true);
  assert.equal(out.runId, 61);
  assert.equal(out.rank, 2);
  assert.deepEqual(out.best, { score: 4000, duration: 120, outcome: 'complete' });
  const del = runCalls(fin.calls, /DELETE FROM seed_starts WHERE code = \? AND user_sub = \? AND token = \?/i);
  assert.equal(del.length, 1);
  assert.deepEqual(del[0].args, ['ABC234', 'dev:alice', 'tok123']);
  const ins = runCalls(fin.calls, /INSERT INTO seed_runs/i);
  assert.equal(ins.length, 1);
  assert.deepEqual(ins[0].args.slice(0, 9), ['ABC234', 'dev:alice', 'Ace', 'complete', 4000, 5, 1, 120, 1]);
  const plays = runCalls(fin.calls, /UPDATE seed_challenges SET plays = plays \+ 1 WHERE code = \?/i);
  assert.equal(plays.length, 1);
  assert.deepEqual(plays[0].args, ['ABC234']);
  assert.ok(runCalls(fin.calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'seed_finished'));
});

test('POST /api/seeds/:code/finish rejects expired tokens, bad stats and unknown seeds', async () => {
  const row = { code: 'ABC234', creator_sub: 'dev:bob', creator_name: 'Bob', title: 'Relay rush', map_id: 'spire', difficulty: 'ace', objective: 'drill', modifier: 'meltdown', seed: 777, plays: 0, created_at: 1 };
  const base = { token: 'tok123', outcome: 'complete', score: 4000, kills: 5, deaths: 0, duration: 120, escaped: true };
  const envFor = ({ seedRow = row, start = { code: 'ABC234', user_sub: 'dev:alice', token: 'tok123', created_at: Date.now() - 120000 }, claim = 1 } = {}) => makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM seed_challenges WHERE code = \?$/i, () => seedRow],
      [/SELECT \* FROM seed_starts WHERE code = \? AND user_sub = \?$/i, () => start],
    ],
    run: [[/DELETE FROM seed_starts WHERE code = \? AND user_sub = \? AND token = \?/i, () => ({ meta: { changes: claim } })]],
  });
  const cases = [
    [{ seedRow: null }, base, 404, { error: 'seed_not_found' }],
    [{ start: null }, base, 409, { error: 'seed_expired' }],
    [{ start: { code: 'ABC234', user_sub: 'dev:alice', token: 'other', created_at: Date.now() - 120000 } }, base, 409, { error: 'seed_expired' }],
    [{}, { ...base, outcome: 'victory' }, 400, { error: 'bad_request' }],
    [{}, { ...base, escaped: false }, 422, { error: 'invalid_result', reason: 'complete_without_escape' }],
    [{}, { ...base, duration: 4 }, 422, { error: 'invalid_result', reason: 'too_fast_to_escape' }],
    [{ start: { code: 'ABC234', user_sub: 'dev:alice', token: 'tok123', created_at: Date.now() - 2000 } }, { ...base, duration: 120 }, 422, { error: 'invalid_result', reason: 'duration_exceeds_match_clock' }],
    [{ claim: 0 }, base, 409, { error: 'seed_expired' }],
  ];
  for (const [opts, body, status, payload] of cases) {
    const e = envFor(opts);
    const res = await worker.fetch(post('/api/seeds/ABC234/finish', 'alice', body), e.env);
    assert.equal(res.status, status, JSON.stringify(payload));
    assert.deepEqual(await res.json(), payload);
    assert.equal(runCalls(e.calls, /INSERT INTO seed_runs/i).length, 0, 'rejected finishes never log a seed run');
  }
});

// ---------------------------------------------------------------------------
// Replays
// ---------------------------------------------------------------------------
function replayEnv({ room = {}, member = true, run = null, storedPayload = null, existingReplay = null, replay = replayFor(), body = null, matchId = 7 } = {}) {
  const roomObj = roomRow({ code: 'ABCD', status: 'finished', match_id: 7, started_at: Date.now() - 300000, ...room });
  return makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomObj],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => (member ? memberRow({ callsign: 'Alice' }) : null)],
      [/SELECT players, summary FROM runs WHERE room_code = \? AND match_id = \?/i, () => run],
      [/SELECT payload FROM match_replays WHERE room_code = \? AND match_id = \?/i, () => (storedPayload ? { payload: storedPayload } : existingReplay)],
    ],
  });
}

test('POST /api/rooms/:code/replay stores valid replays and rejects mismatches against a logged run', async () => {
  const replay = replayFor();
  const run = { players: JSON.stringify(resultPlayers()), summary: JSON.stringify({ duration: 180, mode: 'coop' }) };
  const okEnv = replayEnv({ run });
  const res = await worker.fetch(post('/api/rooms/ABCD/replay', 'alice', { matchId: 7, replay }), okEnv.env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  const ins = runCalls(okEnv.calls, /INSERT INTO match_replays \(room_code, match_id, user_sub, payload, created_at\)/i);
  assert.equal(ins.length, 1);
  assert.deepEqual(ins[0].args.slice(0, 3), ['ABCD', 7, 'dev:alice']);
  assert.deepEqual(JSON.parse(ins[0].args[3]), replay);
  assert.ok(runCalls(okEnv.calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'replay_saved'));
  assert.ok(runCalls(okEnv.calls, /INSERT INTO rate_events/i).some((c) => c.args[1] === 'replay'));

  // Mismatch: the replay says Bob got the kill, the logged run says Alice did.
  const wrong = replayFor({ events: [{ t: 10, kind: 'kill', by: 'Bob' }, { t: 20, kind: 'death', target: 'Bob' }, { t: 100, kind: 'escape', by: 'Alice' }] });
  const badEnv = replayEnv({ run, replay: wrong });
  const bad = await worker.fetch(post('/api/rooms/ABCD/replay', 'alice', { matchId: 7, replay: wrong }), badEnv.env);
  assert.equal(bad.status, 422);
  assert.deepEqual(await bad.json(), { error: 'invalid_result', reason: 'replay_mismatch' });
  assert.equal(runCalls(badEnv.calls, /INSERT INTO match_replays/i).length, 0, 'a mismatching replay is not stored');
  assert.equal(runCalls(badEnv.calls, /INSERT INTO metrics/i).length, 0);

  // Duration mismatch is rejected too.
  const long = replayFor({ dur: 260 });
  const longEnv = replayEnv({ run, replay: long });
  const r3 = await worker.fetch(post('/api/rooms/ABCD/replay', 'alice', { matchId: 7, replay: long }), longEnv.env);
  assert.equal(r3.status, 422);
  assert.deepEqual(await r3.json(), { error: 'invalid_result', reason: 'replay_mismatch' });

  // While the match is still playing the replay is stored for the finish cross-check.
  const playingEnv = replayEnv({ room: { status: 'playing' } });
  const r4 = await worker.fetch(post('/api/rooms/ABCD/replay', 'alice', { matchId: 7, replay }), playingEnv.env);
  assert.equal(r4.status, 200);
  assert.equal(runCalls(playingEnv.calls, /INSERT INTO match_replays/i).length, 1);
});

test('POST /api/rooms/:code/replay validates replay shape, size, membership and match state', async () => {
  const bodyFor = (replay) => ({ matchId: 7, replay });
  const invalidEnv = replayEnv({ body: bodyFor({ ...replayFor(), v: 2 }) });
  const r1 = await worker.fetch(post('/api/rooms/ABCD/replay', 'alice', bodyFor({ ...replayFor(), v: 2 })), invalidEnv.env);
  assert.equal(r1.status, 400);
  assert.deepEqual(await r1.json(), { error: 'replay_invalid' });
  assert.equal(runCalls(invalidEnv.calls, /INSERT INTO match_replays/i).length, 0);

  for (const badReplay of [
    replayFor({ mapId: 'atlantis' }), replayFor({ mode: 'solo' }), replayFor({ players: [] }),
    replayFor({ events: [{ t: 1, kind: 'explode' }] }), replayFor({ samples: [{ t: 0, p: [[0, 0]] }] }),
    null, 'nope',
  ]) {
    const e = replayEnv();
    const r = await worker.fetch(post('/api/rooms/ABCD/replay', 'alice', bodyFor(badReplay)), e.env);
    assert.equal(r.status, 400, JSON.stringify(badReplay)?.slice(0, 60));
    assert.deepEqual(await r.json(), { error: 'replay_invalid' });
    assert.equal(runCalls(e.calls, /INSERT INTO match_replays/i).length, 0);
  }

  // Oversize request bodies are stopped by the body reader before parsing.
  const huge = { matchId: 7, replay: { blob: 'x'.repeat(210000) } };
  const bigEnv = replayEnv();
  const rBig = await worker.fetch(post('/api/rooms/ABCD/replay', 'alice', huge), bigEnv.env);
  assert.equal(rBig.status, 413);
  assert.deepEqual(await rBig.json(), { error: 'replay_too_large' });
  assert.equal(runCalls(bigEnv.calls, /INSERT INTO match_replays/i).length, 0);

  const badMatch = await worker.fetch(post('/api/rooms/ABCD/replay', 'alice', { matchId: 8, replay: replayFor() }), replayEnv().env);
  assert.equal(badMatch.status, 409);
  assert.deepEqual(await badMatch.json(), { error: 'bad_match' });

  const lobby = await worker.fetch(post('/api/rooms/ABCD/replay', 'alice', { matchId: 7, replay: replayFor() }), replayEnv({ room: { status: 'lobby' } }).env);
  assert.equal(lobby.status, 409);
  assert.deepEqual(await lobby.json(), { error: 'bad_match' });

  const noMatch = await worker.fetch(post('/api/rooms/ABCD/replay', 'alice', { matchId: 0, replay: replayFor() }), replayEnv().env);
  assert.equal(noMatch.status, 400);
  assert.deepEqual(await noMatch.json(), { error: 'bad_request' });

  const outsider = await worker.fetch(post('/api/rooms/ABCD/replay', 'alice', { matchId: 7, replay: replayFor() }), replayEnv({ member: false }).env);
  assert.equal(outsider.status, 403);
  assert.deepEqual(await outsider.json(), { error: 'not_member' });

  const limited = makeEnv({ first: [
    [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
    [/SELECT \* FROM rooms WHERE code = \?/i, () => roomRow({ code: 'ABCD', status: 'finished', match_id: 7 })],
    [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => memberRow({ callsign: 'Alice' })],
    [/SELECT COUNT\(\*\) AS c FROM rate_events WHERE user_sub = \? AND kind = \?/i, () => ({ c: 20 })],
  ] });
  const rl = await worker.fetch(post('/api/rooms/ABCD/replay', 'alice', { matchId: 7, replay: replayFor() }), limited.env);
  assert.equal(rl.status, 429);
  assert.deepEqual(await rl.json(), { error: 'rate_limited' });
  assert.equal(runCalls(limited.calls, /INSERT INTO match_replays/i).length, 0);
});

test('GET /api/rooms/:code/replay returns saved replays to members only', async () => {
  const replay = replayFor();
  const okEnv = replayEnv({ storedPayload: JSON.stringify(replay) });
  const res = await worker.fetch(req('/api/rooms/ABCD/replay?matchId=7', { user: 'alice' }), okEnv.env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { matchId: 7, replay });

  const missing = await worker.fetch(req('/api/rooms/ABCD/replay?matchId=7', { user: 'alice' }), replayEnv().env);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'replay_not_found' });

  const corrupt = await worker.fetch(req('/api/rooms/ABCD/replay?matchId=7', { user: 'alice' }), replayEnv({ storedPayload: '{not json' }).env);
  assert.equal(corrupt.status, 404);
  assert.deepEqual(await corrupt.json(), { error: 'replay_not_found' });

  const outsider = await worker.fetch(req('/api/rooms/ABCD/replay?matchId=7', { user: 'alice' }), replayEnv({ member: false, storedPayload: JSON.stringify(replay) }).env);
  assert.equal(outsider.status, 403);
  assert.deepEqual(await outsider.json(), { error: 'not_member' });

  const badId = await worker.fetch(req('/api/rooms/ABCD/replay', { user: 'alice' }), replayEnv().env);
  assert.equal(badId.status, 400);
  assert.deepEqual(await badId.json(), { error: 'bad_request' });

  const anon = await worker.fetch(req('/api/rooms/ABCD/replay?matchId=7'), replayEnv({ storedPayload: JSON.stringify(replay) }).env);
  assert.equal(anon.status, 401);
});

test('POST /api/rooms/:code/finish cross-checks a stored replay and rejects mismatches', async () => {
  const body = { matchId: 7, outcome: 'complete', duration: 180, mapId: 'abyss', detail: 'a', escapedPid: 'a', winner: '', players: resultPlayers() };
  const finishEnvFor = (stored) => makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomRow({ code: 'ABCD', status: 'playing', match_id: 7, started_at: Date.now() - 200000, map: 'abyss' })],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => memberRow({ callsign: 'Alice' })],
      [/SELECT payload FROM match_replays WHERE room_code = \? AND match_id = \?/i, () => (stored === undefined ? null : { payload: stored })],
      [/SELECT xp FROM users WHERE sub = \?/i, () => ({ xp: 0 })],
      [/SELECT summary FROM runs WHERE room_code = \? AND match_id = \?/i, () => null],
    ],
    all: [
      [/SELECT user_sub, callsign FROM room_members WHERE room_code = \?/i, () => ({ results: [{ user_sub: 'dev:alice', callsign: 'Alice' }, { user_sub: 'dev:bob', callsign: 'Bob' }] })],
      [/SELECT user_sub, score, kills, deaths, escaped FROM result_confirmations WHERE room_code = \? AND match_id = \?/i, () => ({ results: [] })],
    ],
    run: [
      [/UPDATE rooms SET status = 'finished'/i, () => ({ meta: { changes: 1 } })],
      [/INSERT INTO runs \(/i, () => ({ meta: { changes: 1, last_row_id: 88 } })],
    ],
  });

  // Matching replay: the run is logged normally.
  const good = finishEnvFor(JSON.stringify(replayFor()));
  const ok = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', body), good.env);
  assert.equal(ok.status, 200);
  assert.equal(runCalls(good.calls, /UPDATE rooms SET status = 'finished'/i).length, 1);
  assert.equal(runCalls(good.calls, /INSERT INTO runs \(/i).length, 1);

  // Mismatching replay: 422 replay_mismatch and nothing is written.
  const wrong = replayFor({ dur: 400 });
  const bad = finishEnvFor(JSON.stringify(wrong));
  const rejected = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', body), bad.env);
  assert.equal(rejected.status, 422);
  assert.deepEqual(await rejected.json(), { error: 'invalid_result', reason: 'replay_mismatch' });
  assert.equal(runCalls(bad.calls, /UPDATE rooms SET status = 'finished'/i).length, 0, 'room stays playing');
  assert.equal(runCalls(bad.calls, /INSERT INTO runs \(/i).length, 0, 'no run logged');
  assert.equal(runCalls(bad.calls, /INSERT INTO run_participants/i).length, 0, 'no XP awarded');

  // Corrupt stored replay: 422 replay_invalid.
  const corrupt = finishEnvFor('{not json');
  const r3 = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', body), corrupt.env);
  assert.equal(r3.status, 422);
  assert.deepEqual(await r3.json(), { error: 'invalid_result', reason: 'replay_invalid' });
  assert.equal(runCalls(corrupt.calls, /INSERT INTO runs \(/i).length, 0);

  // No stored replay: finish is unaffected (existing behaviour).
  const none = finishEnvFor(undefined);
  const r4 = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', body), none.env);
  assert.equal(r4.status, 200);
  assert.equal(runCalls(none.calls, /INSERT INTO runs \(/i).length, 1);
});

// ---------------------------------------------------------------------------
// Client errors, admin funnel, admin notes, my reports
// ---------------------------------------------------------------------------
test('POST /api/client-errors stores sanitized errors from guests and signed-in pilots', async () => {
  const inserts = [];
  const envFor = () => makeEnv({ run: [[/INSERT INTO client_errors/i, (args) => {
    inserts.push(args);
    return { meta: { changes: 1 } };
  }]] });

  // Guest report: no sign-in needed, same-origin required.
  const guest = envFor();
  const res = await worker.fetch(req('/api/client-errors', {
    method: 'POST', body: { kind: 'rejection', message: `boom <${'m'.repeat(400)}>`, source: `s${'x'.repeat(300)}`, line: 12.9, col: -3, path: `/p${'a'.repeat(200)}`, stack: 't'.repeat(1000) },
    headers: { Origin: ORIGIN, 'CF-Connecting-IP': '203.0.113.5' },
  }), guest.env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(inserts.length, 1);
  const args = inserts[0];
  assert.equal(args[0], '', 'guest reports have an empty user sub');
  assert.equal(args[1], 'rejection');
  assert.equal(args[2].length, 300);
  assert.ok(args[2].startsWith('boom '));
  assert.equal(/[<>]/.test(args[2]), false, 'angle brackets are stripped');
  assert.equal(args[3].length, 200);
  assert.equal(args[4], 12);
  assert.equal(args[5], 0);
  assert.equal(args[6].length, 120);
  assert.equal(args[7].length, 800);
  assert.equal(args[8], '203.0.113.5');
  assert.ok(args[9] > 0);
  assert.equal(runCalls(guest.calls, /INSERT INTO rate_events/i).some((c) => c.args[0] === 'ip:203.0.113.5' && c.args[1] === 'client_error'), true);
  assert.equal(runCalls(guest.calls, /DELETE FROM client_errors WHERE created_at < \?/i).length, 1, 'old error rows are pruned');

  // Signed-in report gets the user sub, the default kind and the user rate key too.
  const userEnv = envFor();
  const res2 = await worker.fetch(post('/api/client-errors', 'alice', { message: 'TypeError: x is undefined', path: '/play' }), userEnv.env);
  assert.equal(res2.status, 200);
  assert.equal(inserts[1][0], 'dev:alice');
  assert.equal(inserts[1][1], 'error');
  assert.equal(inserts[1][2], 'TypeError: x is undefined');
  const keys = runCalls(userEnv.calls, /INSERT INTO rate_events/i).map((c) => c.args[0]).sort();
  assert.deepEqual(keys, ['dev:alice', 'ip:local']);
});

test('POST /api/client-errors enforces same-origin, message validation and rate limits', async () => {
  const evil = await worker.fetch(req('/api/client-errors', { method: 'POST', body: { message: 'x' }, headers: { Origin: 'https://evil.example' } }), makeEnv().env);
  assert.equal(evil.status, 403);
  assert.deepEqual(await evil.json(), { error: 'forbidden' });

  for (const body of [{}, { message: '' }, { message: '   ' }, { message: '<>' }, 'not json']) {
    const e = makeEnv();
    const r = await worker.fetch(post('/api/client-errors', '', body), e.env);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.deepEqual(await r.json(), { error: 'bad_request' });
    assert.equal(runCalls(e.calls, /INSERT INTO client_errors/i).length, 0);
  }
  const notJson = await worker.fetch(req('/api/client-errors', { method: 'POST', body: 'plain', headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' } }), makeEnv().env);
  assert.equal(notJson.status, 400);

  const limited = makeEnv({ first: [[/SELECT COUNT\(\*\) AS c FROM rate_events WHERE user_sub = \? AND kind = \?/i, () => ({ c: 20 })]] });
  const rl = await worker.fetch(post('/api/client-errors', '', { message: 'too many' }), limited.env);
  assert.equal(rl.status, 429);
  assert.deepEqual(await rl.json(), { error: 'rate_limited' });
  assert.equal(runCalls(limited.calls, /INSERT INTO client_errors/i).length, 0);
  assert.equal(RATE_LIMITS.client_error.limit, 20);
});

test('buildFunnel and adminReportsHtml render the funnel and escaped client errors', () => {
  const funnel = buildFunnel({
    active_pilots: 200, rooms_created: 100, rooms_started: 50, rooms_finished: 20,
    daily_started: 0, daily_finished: 0, weekly_started: 9, weekly_finished: 3,
    seed_created: 5, seed_started: 3, seed_finished: 2, offline_launch: 8, offline_finish: 6,
    party_created: 4, party_queued: 2, push_sent: 7, coop_tutorial_done: 2, replay_saved: 4, share_created: 6,
  });
  const by = (name) => funnel.find((r) => r.name === name);
  assert.equal(by('active_pilots').count, 200);
  assert.equal(by('active_pilots').pct, 100);
  assert.equal(by('rooms_created').pct, 50);
  assert.equal(by('rooms_started').pct, 25);
  assert.equal(by('rooms_finished').pct, 10);
  assert.equal(by('daily_started').pct, 0, 'zero first step never divides by zero');
  assert.equal(by('weekly_finished').count, 3);
  assert.equal(by('weekly_finished').pct, 33);
  assert.equal(by('seed_finished').pct, 40);
  assert.equal(by('offline_finish').pct, 75);
  assert.equal(by('party_queued').pct, 50);
  assert.equal(by('push_sent').group, 'Counters');
  assert.equal(by('push_sent').pct, 0);
  assert.equal(by('coop_tutorial_done').count, 2);
  assert.equal(by('replay_saved').count, 4);
  assert.equal(by('share_created').count, 6);
  assert.equal(by('rooms_finished').label, METRIC_LABELS.rooms_finished);
  assert.deepEqual(buildFunnel({}).find((r) => r.name === 'active_pilots'), { group: 'Pilots', name: 'active_pilots', label: METRIC_LABELS.active_pilots, count: 0, pct: 0 });

  const html = adminReportsHtml({
    funnel,
    clientErrors: [
      { user_sub: 'dev:x', kind: 'error', message: '<script>bad()</script>', source: '<img src=x>', line: 9, col: 1, path: '/<b>p</b>', created_at: 1700000000000 },
    ],
  });
  assert.ok(html.includes('<h2>FUNNEL</h2>'));
  assert.ok(html.includes('<h2>CLIENT ERRORS</h2>'));
  assert.ok(html.includes('Signed-in pilots'));
  assert.ok(html.includes('<td>200</td><td>100%</td>'));
  assert.ok(html.includes('&lt;script&gt;bad()&lt;/script&gt;'));
  assert.ok(!html.includes('<script>bad()'));
  assert.ok(html.includes('&lt;img src=x&gt;:9'));
  assert.ok(!html.includes('<img src=x>'));
  assert.ok(html.includes('&lt;b&gt;p&lt;/b&gt;'));
  assert.ok(html.includes('<td>guest</td>') || html.includes('dev:x'));

  const empty = adminReportsHtml({ funnel: [], clientErrors: [] });
  assert.ok(empty.includes('No client errors logged.'));
  assert.ok(empty.includes('<h2>FUNNEL</h2>'));

  // Report rows include the logged run summary and the admin note, all escaped.
  const withReport = adminReportsHtml({
    reports: [{
      id: 5, reporter_sub: 'dev:a', target_name: '<b>Bob</b>', reason: 'cheat', room_code: 'ABCD', match_id: 3, status: 'actioned',
      created_at: 1700000000000, reviewed_by: 'dev:admin', admin_note: 'note <x>',
      run_summary: { mode: 'coop', mapId: 'trench', outcome: 'complete', score: 4200, duration: 180, players: [{ callsign: '<i>Bob</i>', kills: 3, deaths: 1, escaped: true }] },
    }],
    counts: { actioned: 1 },
  });
  assert.ok(withReport.includes('coop · trench · complete · 4200 pts · 180s'));
  assert.ok(withReport.includes('&lt;i&gt;Bob&lt;/i&gt; 3/1 escaped'));
  assert.ok(!withReport.includes('<i>Bob</i>'));
  assert.ok(withReport.includes('Note: note &lt;x&gt;'));
  assert.ok(withReport.includes('name="note"'));
});

test('GET /admin/reports loads funnel and client errors; status updates save admin notes and push', async () => {
  const { env } = makeEnv({
    adminSubs: 'dev:alice',
    all: [
      [/FROM reports/i, () => ({ results: [] })],
      [/FROM metrics WHERE day >= \?/i, () => ({ results: [] })],
      [/SUM\(count\) AS total FROM metrics/i, () => ({ results: [{ name: 'active_pilots', total: 10 }, { name: 'rooms_created', total: 4 }, { name: 'rooms_started', total: 2 }, { name: 'rooms_finished', total: 1 }] })],
      [/FROM client_errors/i, () => ({ results: [{ user_sub: 'dev:x', kind: 'error', message: '<svg onload=1>', source: 'app.js', line: 12, col: 3, path: '/', created_at: 1700000000000 }] })],
    ],
  });
  const page = await worker.fetch(req('/admin/reports', { user: 'alice' }), env);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('<h2>FUNNEL</h2>'));
  assert.ok(html.includes('<h2>CLIENT ERRORS</h2>'));
  assert.ok(html.includes('&lt;svg onload=1&gt;'));
  assert.ok(!html.includes('<svg onload=1>'));
  assert.ok(html.includes('app.js:12'));
  assert.ok(html.includes('<td>10</td><td>100%</td>'));
  assert.ok(html.includes('<td>4</td><td>40%</td>'));

  // Status update with a note also notifies the reporter when the status changes.
  const updates = [];
  const noteUpdates = [];
  const pushLookups = [];
  const reportEnv = makeEnv({
    adminSubs: 'dev:alice',
    first: [[/SELECT id, reporter_sub, status FROM reports WHERE id = \?/i, (args) => (args[0] === 7 ? { id: 7, reporter_sub: 'dev:bob', status: 'new' } : null)]],
    all: [[/SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_sub = \?/i, (args) => { pushLookups.push(args[0]); return { results: [] }; }]],
    run: [
      [/UPDATE reports SET status = \?, reviewed_by = \?, reviewed_at = \? WHERE id = \?/i, (args) => { updates.push(args); return { meta: { changes: args[3] === 7 ? 1 : 0 } }; }],
      [/UPDATE reports SET admin_note = \? WHERE id = \?/i, (args) => { noteUpdates.push(args); return { meta: { changes: 1 } }; }],
    ],
  });
  const ok = await worker.fetch(postForm('/admin/reports/7/status', 'alice', 'status=reviewed&note=Checked+the+clip'), reportEnv.env);
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('Location'), '/admin/reports');
  assert.equal(updates.length, 1);
  assert.equal(updates[0][0], 'reviewed');
  assert.equal(updates[0][1], 'dev:alice');
  assert.equal(updates[0][3], 7);
  assert.deepEqual(noteUpdates, [['Checked the clip', 7]]);
  assert.deepEqual(pushLookups, ['dev:bob'], 'reporter gets a report-update push');

  // Plain status update (no note field) does not touch admin_note.
  const plainEnv = makeEnv({
    adminSubs: 'dev:alice',
    first: [[/SELECT id, reporter_sub, status FROM reports WHERE id = \?/i, () => ({ id: 7, reporter_sub: 'dev:bob', status: 'new' })]],
    run: [[/UPDATE reports SET status/i, () => ({ meta: { changes: 1 } })]],
  });
  const plain = await worker.fetch(postForm('/admin/reports/7/status', 'alice', 'status=actioned'), plainEnv.env);
  assert.equal(plain.status, 303);
  assert.equal(runCalls(plainEnv.calls, /UPDATE reports SET admin_note/i).length, 0);

  // Same status: no push is sent; note with markup is cleaned.
  const sameUpdates = [];
  const sameEnv = makeEnv({
    adminSubs: 'dev:alice',
    first: [[/SELECT id, reporter_sub, status FROM reports WHERE id = \?/i, () => ({ id: 7, reporter_sub: 'dev:bob', status: 'reviewed' })]],
    run: [[/UPDATE reports SET admin_note/i, (args) => { sameUpdates.push(args); return { meta: { changes: 1 } }; }]],
  });
  const same = await worker.fetch(postForm('/admin/reports/7/status', 'alice', 'status=reviewed&note=%3Cb%3Enice%3C%2Fb%3E'), sameEnv.env);
  assert.equal(same.status, 303);
  assert.deepEqual(sameUpdates, [['bnice/b', 7]]);
  assert.equal(allCalls(sameEnv.calls, /FROM push_subscriptions/i).length, 0, 'no push when the status does not change');

  const missing = await worker.fetch(postForm('/admin/reports/99/status', 'alice', 'status=actioned'), reportEnv.env);
  assert.equal(missing.status, 404);
});

test('GET /api/reports/mine lists the caller reports and hides notes while new', async () => {
  const { env, calls } = makeEnv({
    all: [[/SELECT id, target_name, reason, room_code, status, admin_note, created_at, reviewed_at FROM reports WHERE reporter_sub = \?/i, (args) => ({
      results: [
        { id: 3, target_name: 'Bob', reason: 'abuse', room_code: 'ABCD', status: 'actioned', admin_note: 'Action taken', created_at: 300, reviewed_at: 400 },
        { id: 2, target_name: 'Cara', reason: 'cheat', room_code: '', status: 'new', admin_note: 'internal secret', created_at: 200, reviewed_at: null },
        { id: 1, target_name: 'Dan', reason: 'spam', room_code: null, status: 'weird', admin_note: 'stale', created_at: 100, reviewed_at: 0 },
      ],
      lastArgs: args,
    })]],
  });
  const res = await worker.fetch(req('/api/reports/mine', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(allCalls(calls, /FROM reports WHERE reporter_sub/i)[0].args[0], 'dev:alice');
  assert.deepEqual(data.reports, [
    { id: 3, targetName: 'Bob', reason: 'abuse', roomCode: 'ABCD', status: 'actioned', note: 'Action taken', createdAt: 300, reviewedAt: 400 },
    { id: 2, targetName: 'Cara', reason: 'cheat', roomCode: '', status: 'new', note: '', createdAt: 200, reviewedAt: null },
    { id: 1, targetName: 'Dan', reason: 'spam', roomCode: '', status: 'new', note: '', createdAt: 100, reviewedAt: null },
  ]);
  const anon = await worker.fetch(req('/api/reports/mine'), env);
  assert.equal(anon.status, 401);
});

// ---------------------------------------------------------------------------
// Share links and the public /s/:code page
// ---------------------------------------------------------------------------
test('POST /api/share stores a sanitized share card and returns a 6-char link code', async () => {
  const inserts = [];
  const { env, calls } = makeEnv({
    first: [[/SELECT 1 AS ok FROM share_cards WHERE code = \?/i, () => null]],
    run: [[/INSERT INTO share_cards/i, (args) => { inserts.push(args); return { meta: { changes: 1 } }; }]],
  });
  const body = {
    kind: 'match', mode: 'anarchy', mapId: 'trench', difficulty: 'ace', modifier: 'hazard', outcome: 'anarchy',
    score: 9000, duration: 200, callsigns: ['Alice', '<Bob>', '', 'x'.repeat(40)], seed: 42, detail: '<gg>', code: 'abc234',
  };
  const res = await worker.fetch(post('/api/share', 'alice', body), env);
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.match(data.code, /^[A-Z0-9]{6}$/);
  assert.equal(data.url, `/s/${data.code}`);
  assert.equal(inserts.length, 1);
  const [code, kind, payloadRaw, owner] = inserts[0];
  assert.equal(code, data.code);
  assert.equal(kind, 'match');
  assert.equal(owner, 'dev:alice');
  const payload = JSON.parse(payloadRaw);
  assert.equal(payload.kind, 'match');
  assert.equal(payload.mode, 'anarchy');
  assert.equal(payload.mapId, 'trench');
  assert.equal(payload.difficulty, 'ace');
  assert.equal(payload.modifier, 'hazard');
  assert.equal(payload.outcome, 'anarchy');
  assert.equal(payload.score, 9000);
  assert.equal(payload.duration, 200);
  assert.deepEqual(payload.callsigns, ['Alice', 'Bob', 'Pilot', 'x'.repeat(16)]);
  assert.equal(payload.seed, 42);
  assert.equal(payload.detail, 'gg');
  assert.equal(payload.code, 'ABC234');
  assert.equal(payload.name, 'alice');
  assert.ok(runCalls(calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'share_created'));

  // Bad kind, bad origin and sign-in are rejected.
  const badKind = await worker.fetch(post('/api/share', 'alice', { kind: 'bogus' }), env);
  assert.equal(badKind.status, 400);
  assert.deepEqual(await badKind.json(), { error: 'bad_request' });
  const evil = await worker.fetch(req('/api/share', { method: 'POST', user: 'alice', body: { kind: 'match' }, headers: { Origin: 'https://evil.example' } }), env);
  assert.equal(evil.status, 403);
  const anon = await worker.fetch(req('/api/share', { method: 'POST', body: { kind: 'match' }, headers: { Origin: ORIGIN } }), env);
  assert.equal(anon.status, 401);

  const limited = makeEnv({ first: [[/SELECT COUNT\(\*\) AS c FROM rate_events WHERE user_sub = \? AND kind = \?/i, () => ({ c: 20 })]] });
  const rl = await worker.fetch(post('/api/share', 'alice', { kind: 'match' }), limited.env);
  assert.equal(rl.status, 429);
  assert.deepEqual(await rl.json(), { error: 'rate_limited' });
  assert.equal(runCalls(limited.calls, /INSERT INTO share_cards/i).length, 0);
});

test('GET /s/:code serves a public Open Graph page and a 404 fallback', async () => {
  const card = (name, kind, payload) => ({ code: name, kind, payload: JSON.stringify({ name, kind, ...payload }), created_at: 1 });

  // Match card with hostile text: public access, OG tags and escaped HTML.
  const xss = '<img src=x onerror=alert(1)>';
  const matchCard = card('ABC234', 'match', { mode: 'coop', mapId: 'trench', difficulty: 'ace', modifier: 'hazard', outcome: 'complete', score: 12345, duration: 185, callsigns: [xss, 'Bob'], detail: '<b>clean run</b>' });
  const { env, calls } = makeEnv({ first: [[/SELECT code, kind, payload, created_at FROM share_cards WHERE code = \?/i, () => matchCard]] });
  const res = await worker.fetch(req('/s/ABC234'), env); // no user: public route
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type'), /text\/html/);
  assert.equal(res.headers.get('Cache-Control'), 'public, max-age=300');
  const html = await res.text();
  assert.ok(html.includes('<meta property="og:title" content="'));
  assert.ok(html.includes('<meta property="og:description" content="'));
  assert.ok(html.includes('<meta property="og:type" content="website">'));
  assert.ok(html.includes(`<meta property="og:url" content="${ORIGIN}/s/ABC234">`));
  assert.ok(html.includes('<meta name="twitter:card" content="summary">'));
  assert.ok(html.includes('Mission complete'));
  assert.ok(html.includes('12345 pts'));
  assert.ok(html.includes('3:05'));
  assert.ok(html.includes('Trench'));
  assert.ok(html.includes('Play Deep Descent'));
  assert.ok(html.includes('href="/"'));
  assert.ok(!html.includes('<img src=x'), 'user text is escaped in the page and meta tags');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&lt;b&gt;clean run&lt;/b&gt;'));
  assert.ok(!html.includes('noindex'));
  // Lowercase code is normalized before the lookup.
  assert.equal(firstCalls(calls, /FROM share_cards WHERE code = \?/i)[0].args[0], 'ABC234');

  // Seed card shows the seed code and rules.
  const seedCard = card('SEED22', 'seed', { mapId: 'spire', difficulty: 'ace', objective: 'drill', modifier: 'meltdown', seed: 777, code: 'SEED22' });
  const seedEnv = makeEnv({ first: [[/SELECT code, kind, payload, created_at FROM share_cards WHERE code = \?/i, () => seedCard]] });
  const seedRes = await worker.fetch(req('/s/SEED22'), seedEnv.env);
  assert.equal(seedRes.status, 200);
  const seedHtml = await seedRes.text();
  assert.ok(seedHtml.includes('SEED CODE: SEED22'));
  assert.ok(seedHtml.includes('shared a seed challenge'));
  assert.ok(seedHtml.includes('Spire'));
  assert.ok(seedHtml.includes('meltdown'));
  assert.ok(seedHtml.includes('Drill') || seedHtml.includes('drill'));

  // Missing card and malformed paths show a friendly 404 page.
  const missing = await worker.fetch(req('/s/ZZZZZZ'), makeEnv().env);
  assert.equal(missing.status, 404);
  const missingHtml = await missing.text();
  assert.ok(missingHtml.includes('Share link not found'));
  assert.ok(missingHtml.includes('noindex'));
  assert.ok(missingHtml.includes('href="/"'));
  assert.equal(missing.headers.get('Cache-Control'), 'no-store');
  const bad = await worker.fetch(req('/s/'), makeEnv().env);
  assert.equal(bad.status, 404);
  assert.ok((await bad.text()).includes('Share link not found'));
  // Cards with invalid kind fall back safely and never crash rendering.
  const legacy = makeEnv({ first: [[/SELECT code, kind, payload, created_at FROM share_cards WHERE code = \?/i, () => ({ code: 'OLD123', kind: 'weird', payload: '{broken', created_at: 1 })]] });
  const legacyRes = await worker.fetch(req('/s/OLD123'), legacy.env);
  assert.equal(legacyRes.status, 200);
  assert.ok((await legacyRes.text()).includes('shared a'));
});

// ---------------------------------------------------------------------------
// Web Push routes
// ---------------------------------------------------------------------------
function validPushSubscription(endpoint = 'https://fcm.googleapis.com/fcm/send/abc') {
  const p256 = new Uint8Array(65);
  p256[0] = 4;
  for (let i = 1; i < 65; i++) p256[i] = i;
  const auth = new Uint8Array(16).map((_, i) => i + 1);
  return { endpoint, keys: { p256dh: base64UrlEncode(p256), auth: base64UrlEncode(auth) } };
}

test('GET /api/push/status and POST /api/push/subscribe validate keys and store subscriptions', async () => {
  const state = { config: null, inserts: [], deleted: 0 };
  const envFor = (subCount = 0) => makeEnv({
    first: [
      [/SELECT public_key, private_jwk FROM push_config WHERE id = 1/i, () => state.config],
      [/SELECT COUNT\(\*\) AS c FROM push_subscriptions WHERE user_sub = \?$/i, () => ({ c: subCount })],
    ],
    run: [
      [/INSERT INTO push_config/i, (args) => { state.config = { public_key: args[0], private_jwk: args[1] }; return { meta: { changes: 1 } }; }],
      [/INSERT INTO push_subscriptions/i, (args) => { state.inserts.push(args); return { meta: { changes: 1 } }; }],
      [/DELETE FROM push_subscriptions WHERE user_sub = \? AND id NOT IN/i, () => { state.deleted++; return { meta: { changes: 0 } }; }],
    ],
  });
  const statusEnv = envFor(0);
  const res = await worker.fetch(req('/api/push/status', { user: 'alice' }), statusEnv.env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.enabled, true);
  assert.equal(data.subscribed, false);
  assert.equal(base64UrlDecode(data.publicKey).length, 65, 'VAPID public key is an uncompressed P-256 point');
  assert.equal(base64UrlDecode(data.publicKey)[0], 4);
  assert.equal(runCalls(statusEnv.calls, /INSERT INTO push_config/i).length, 1, 'VAPID keypair is generated once and cached');
  assert.ok(statusEnv.calls.every((c) => !c.sql.includes('private_jwk') || c.kind !== 'all'));

  const subStatus = await (await worker.fetch(req('/api/push/status', { user: 'alice' }), envFor(2).env)).json();
  assert.equal(subStatus.subscribed, true);

  // Valid subscription (HTTPS and local HTTP) is stored and pruned to 5 per pilot.
  const sub = validPushSubscription();
  const subEnv = envFor(0);
  const ok = await worker.fetch(post('/api/push/subscribe', 'alice', { subscription: sub }), subEnv.env);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true });
  assert.equal(state.inserts.length, 1);
  assert.deepEqual(state.inserts[0].slice(0, 4), ['dev:alice', sub.endpoint, sub.keys.p256dh, sub.keys.auth]);
  assert.equal(runCalls(subEnv.calls, /DELETE FROM push_subscriptions WHERE user_sub = \? AND id NOT IN/i).length, 1);
  const local = validPushSubscription('http://localhost:8787/sub');
  const localRes = await worker.fetch(post('/api/push/subscribe', 'alice', { subscription: local }), envFor(0).env);
  assert.equal(localRes.status, 200);

  // Invalid subscriptions are rejected before any write.
  const badLength = validPushSubscription();
  badLength.keys.p256dh = base64UrlEncode(new Uint8Array(64).fill(4));
  const badPoint = validPushSubscription();
  badPoint.keys.p256dh = base64UrlEncode(new Uint8Array(65).fill(7));
  const badAuth = validPushSubscription();
  badAuth.keys.auth = base64UrlEncode(new Uint8Array(15).fill(1));
  const nullBody = await worker.fetch(post('/api/push/subscribe', 'alice', null), envFor(0).env);
  assert.equal(nullBody.status, 400);
  assert.deepEqual(await nullBody.json(), { error: 'bad_json' });
  for (const bad of [
    {}, { subscription: null }, { subscription: { ...sub, endpoint: 'http://push.example.net/x' } },
    { subscription: { ...sub, endpoint: 'ftp://push.example.net/x' } }, { subscription: { ...sub, endpoint: 'not a url' } },
    { subscription: { ...sub, endpoint: 'https://push.example.net/send/abc' } },
    { subscription: { ...sub, endpoint: 'https://push.example.net/' + 'a'.repeat(1100) } },
    { subscription: { endpoint: sub.endpoint, keys: {} } }, { subscription: { ...sub, keys: { p256dh: 'not base64 !!', auth: sub.keys.auth } } },
    { subscription: badLength }, { subscription: badPoint }, { subscription: badAuth },
  ]) {
    const before = state.inserts.length;
    const e = envFor(0);
    const r = await worker.fetch(post('/api/push/subscribe', 'alice', bad), e.env);
    assert.equal(r.status, 400, JSON.stringify(bad)?.slice(0, 90));
    assert.deepEqual(await r.json(), { error: 'bad_request' });
    assert.equal(runCalls(e.calls, /INSERT INTO push_subscriptions/i).length, 0);
    assert.equal(state.inserts.length, before);
  }

  // Unsubscribe removes only the caller's endpoint.
  const unEnv = envFor(0);
  const un = await worker.fetch(post('/api/push/unsubscribe', 'alice', { endpoint: sub.endpoint }), unEnv.env);
  assert.equal(un.status, 200);
  assert.deepEqual(await un.json(), { ok: true });
  const del = runCalls(unEnv.calls, /DELETE FROM push_subscriptions WHERE user_sub = \? AND endpoint = \?/i);
  assert.equal(del.length, 1);
  assert.deepEqual(del[0].args, ['dev:alice', sub.endpoint]);
  const unBad = await worker.fetch(post('/api/push/unsubscribe', 'alice', {}), unEnv.env);
  assert.equal(unBad.status, 400);
});

test('POST /api/push/test encrypts and sends a push, and removes gone subscriptions', async () => {
  const receiver = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const p256dh = base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', receiver.publicKey)));
  const auth = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
  const sub = { endpoint: 'https://push.example.net/send/abc', p256dh, auth };
  const originalFetch = globalThis.fetch;
  const sent = [];
  let pushResponse = () => new Response('', { status: 201 });

  const envFor = (rows = [sub]) => makeEnv({
    first: [[/SELECT public_key, private_jwk FROM push_config WHERE id = 1/i, () => null]],
    all: [[/SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_sub = \? ORDER BY created_at DESC, id DESC LIMIT 5/i, () => ({ results: rows })]],
  });

  try {
    globalThis.fetch = async (url, init) => {
      sent.push({ url: String(url), init });
      return pushResponse();
    };
    const e = envFor();
    const res = await worker.fetch(post('/api/push/test', 'alice', {}), e.env);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, sent: 1 });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, sub.endpoint);
    assert.equal(sent[0].init.method, 'POST');
    assert.equal(sent[0].init.headers['Content-Encoding'], 'aes128gcm');
    assert.match(sent[0].init.headers.Authorization, /^vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=[A-Za-z0-9_-]{87}$/);
    assert.equal(sent[0].init.headers.TTL, '86400');
    const body = sent[0].init.body;
    assert.ok(body instanceof Uint8Array && body.length > 86 + 16);
    assert.equal(new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(16, false), 4096, 'aes128gcm header');
    assert.equal(body[20], 65);
    assert.ok(runCalls(e.calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'push_sent'));
    // The push payload is JSON with the test message (decrypt it to prove end-to-end delivery).
    const salt = body.slice(0, 16);
    const asPublic = body.slice(21, 86);
    const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, receiver.privateKey, 256));
    const { derivePushKeys } = workerExports;
    const { cek, nonce } = await derivePushKeys(ecdh, base64UrlDecode(auth), base64UrlDecode(p256dh), asPublic, salt);
    const aes = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['decrypt']);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aes, body.slice(86)));
    const payload = JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
    assert.deepEqual(payload, { title: 'Deep Descent', body: 'Test notification. See you in the mine.', url: '/', tag: 'test' });

    // 410 Gone: the subscription is removed and nothing is counted as sent.
    sent.length = 0;
    pushResponse = () => new Response('', { status: 410 });
    const goneEnv = envFor();
    const gone = await worker.fetch(post('/api/push/test', 'alice', {}), goneEnv.env);
    assert.equal(gone.status, 200);
    assert.deepEqual(await gone.json(), { ok: true, sent: 0 });
    const removed = runCalls(goneEnv.calls, /DELETE FROM push_subscriptions WHERE endpoint = \?/i);
    assert.equal(removed.length, 1);
    assert.deepEqual(removed[0].args, [sub.endpoint]);
    assert.equal(runCalls(goneEnv.calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'push_sent'), false);

    // 500: no crash, nothing counted.
    pushResponse = () => new Response('', { status: 500 });
    const failEnv = envFor();
    const failed = await worker.fetch(post('/api/push/test', 'alice', {}), failEnv.env);
    assert.equal(failed.status, 200);
    assert.deepEqual(await failed.json(), { ok: true, sent: 0 });

    // No subscriptions and rate limiting.
    const none = await worker.fetch(post('/api/push/test', 'alice', {}), envFor([]).env);
    assert.deepEqual(await none.json(), { ok: true, sent: 0 });
    const limited = makeEnv({ first: [[/SELECT COUNT\(\*\) AS c FROM rate_events WHERE user_sub = \? AND kind = \?/i, () => ({ c: 5 })]] });
    const rl = await worker.fetch(post('/api/push/test', 'alice', {}), limited.env);
    assert.equal(rl.status, 429);
    assert.deepEqual(await rl.json(), { error: 'rate_limited' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('worker exports Batch 2 helpers, labels and push triggers', () => {
  for (const name of ['base64UrlEncode', 'base64UrlDecode', 'generateVapidKeys', 'vapidAuthHeader', 'derivePushKeys', 'encryptPushPayload', 'encryptPushPayloadWith', 'buildFunnel', 'adminReportsHtml']) {
    assert.equal(typeof workerExports[name], 'function', `export ${name}`);
  }
  assert.equal(METRIC_EVENTS.has('coop_tutorial_done'), true);
  for (const name of ['party_created', 'party_joined', 'party_queued', 'weekly_started', 'weekly_finished', 'seed_created', 'seed_started', 'seed_finished', 'replay_saved', 'share_created', 'push_sent', 'coop_tutorial_done']) {
    assert.ok(typeof METRIC_LABELS[name] === 'string' && METRIC_LABELS[name].length > 2, `label for ${name}`);
  }
  for (const event of METRIC_EVENTS) assert.ok(typeof METRIC_LABELS[event] === 'string' && METRIC_LABELS[event].length > 0, `label for client event ${event}`);
  for (const key of ['client_error', 'party_create', 'party_join', 'push_test', 'replay', 'seed_create', 'seed_start', 'share_create']) {
    assert.ok(RATE_LIMITS[key] && RATE_LIMITS[key].limit > 0 && RATE_LIMITS[key].windowMs > 0, `rate limit ${key}`);
  }
});

test('push triggers are wired for friend requests, invites, party ready and report updates', async () => {
  // Static check on the Worker module source it is not available here; verify through routes instead:
  // party queue notifies other members and admin status updates notify the reporter (covered above).
  // For invites, confirm the route looks up push subscriptions for the invited friend.
  const pushLookups = [];
  const { env } = makeEnv({
    first: [
      [/FROM friendships WHERE status = 'accepted'/i, () => ({ id: 1 })],
      [/SELECT m.room_code FROM room_members m JOIN rooms r/i, () => ({ room_code: 'ABCD' })],
      [/SELECT COUNT\(\*\) AS c FROM room_invites WHERE from_sub = \?/i, () => ({ c: 0 })],
    ],
    all: [[/SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_sub = \?/i, (args) => { pushLookups.push(args[0]); return { results: [] }; }]],
  });
  const res = await worker.fetch(post('/api/social/invite', 'alice', { sub: 'dev:bob' }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(pushLookups, ['dev:bob']);
});
