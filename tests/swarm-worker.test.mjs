// Growth-release worker routes: public stats, live watch feed, community digest,
// Mine Night reminders and rewards, daily ghosts, share-page beat links and grants.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker, { mineNightReminderDue } from '../src/worker.js';
import {
  dailyConfig, dailyKey, weeklyConfig, runXp, mineNightRange, mineNightXp, utcWeekKey, MINE_NIGHT_SKIN, CHAOS_RULES,
} from '../src/shared/features.js';
import {
  ORIGIN, makeEnv, req, post, runCalls, allCalls, firstCalls, roomRow, memberRow,
} from './helpers/fake-d1.mjs';

const utc = (y, mo, d, h = 0, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s);
const realNow = Date.now;
async function withNow(ms, fn) {
  Date.now = () => ms;
  try { return await fn(); } finally { Date.now = realNow; }
}

// ---------------------------------------------------------------------------
// Public reads
// ---------------------------------------------------------------------------
test('GET /api/public/stats works without sign-in and returns live counts, Mine Night and chaos rule', async () => {
  const { env } = makeEnv({
    first: [
      [/SELECT COUNT\(\*\) AS c FROM \(/i, () => ({ c: 7 })],
      [/SELECT SUM\(CASE WHEN status = 'lobby'/i, () => ({ lobby: 3, playing: 2 })],
    ],
  });
  const res = await worker.fetch(req('/api/public/stats'), env); // no user
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.online, 7);
  assert.equal(data.openRooms, 3);
  assert.equal(data.playing, 2);
  assert.equal(data.mineNight.xpMult, 2);
  assert.equal(data.mineNight.skin, MINE_NIGHT_SKIN);
  assert.equal(typeof data.mineNight.start, 'number');
  assert.equal(typeof data.mineNight.end, 'number');
  assert.equal(typeof data.mineNight.nextStart, 'number');
  assert.ok(CHAOS_RULES.some((r) => r.id === data.chaos.id));
  assert.equal(data.chaos.modifier, CHAOS_RULES.find((r) => r.id === data.chaos.id).modifier);
  assert.match(data.chaos.weekKey, /^\d{4}-W\d{2}$/);
  assert.ok(data.chaos.name && data.chaos.desc && data.chaos.mapId);

  // A cold/failing database falls back to zero counts instead of a 500.
  const broken = makeEnv();
  broken.env.DB.prepare = () => { throw new Error('db down'); };
  const res2 = await worker.fetch(req('/api/public/stats'), broken.env);
  assert.equal(res2.status, 200);
  const data2 = await res2.json();
  assert.deepEqual([data2.online, data2.openRooms, data2.playing], [0, 0, 0]);
});

test('GET /api/watch lists public live rooms with sanitized players and cells', async () => {
  const now = Date.now();
  const pl = Array.from({ length: 10 }, (_, i) => (i === 0
    ? ['A'.repeat(30), 1, 123.9, 5.2, -3, 12.34, 'bad', 99]
    : [`Pilot ${i}`, 0, 10, 2, 1, 1, 2, 3]));
  const cells = Array.from({ length: 50 }, (_, i) => [i, 0, 10, 10]);
  const good = {
    matchId: 5, savedAt: now - 2000,
    state: { elapsed: 77.6, killLimit: 15, roundMinutes: 6, roundRemaining: 210, reactorHp: 433.4, pl, cells },
  };
  const stale = { matchId: 2, savedAt: now - 400000, state: { elapsed: 10, pl: [] } };
  const rows = [
    { code: 'ABCD', name: 'Night Shift', mode: 'team', map: 'nope', difficulty: 'ace', match_id: 5, kill_limit: 15, round_minutes: 6, match_state: JSON.stringify(good) },
    { code: 'STAL', name: 'Old', mode: 'coop', map: 'abyss', difficulty: 'pilot', match_id: 2, kill_limit: 0, round_minutes: 0, match_state: JSON.stringify(stale) },
    { code: 'EMPT', name: 'Empty', mode: 'coop', map: 'abyss', difficulty: 'pilot', match_id: 3, kill_limit: 0, round_minutes: 0, match_state: '' },
  ];
  const { env, calls } = makeEnv({ all: [[/FROM rooms WHERE status = 'playing'/i, () => ({ results: rows })]] });
  const res = await worker.fetch(req('/api/watch'), env); // no user
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(typeof data.updatedAt === 'number' && Math.abs(data.updatedAt - now) < 5000);
  assert.equal(data.rooms.length, 1, 'stale and empty states are skipped');
  const room = data.rooms[0];
  assert.equal(room.id, createHash('sha256').update('ABCD:5').digest('hex').slice(0, 12), 'watch id is an opaque hash of code and match');
  assert.match(room.id, /^[0-9a-f]{12}$/);
  assert.equal(room.code, undefined, 'the joinable room code is never exposed');
  assert.ok(!JSON.stringify(data).includes('ABCD'), 'the room code does not appear anywhere in the watch feed');
  assert.equal(room.mode, 'team');
  assert.equal(room.teams, true);
  assert.equal(room.mapId, 'abyss', 'unknown map falls back');
  assert.equal(room.mapName, 'Abyss Mine');
  assert.equal(room.difficulty, 'ace');
  assert.equal(room.matchId, 5);
  assert.ok(room.ageMs >= 2000 && room.ageMs <= 2005, 'age is computed from savedAt');
  assert.equal(room.elapsed, 78);
  assert.equal(room.killLimit, 15);
  assert.equal(room.roundRemaining, 210);
  assert.equal(room.reactorHp, 433);
  assert.equal(room.players.length, 8, 'capped at eight players');
  assert.deepEqual(room.players[0], { name: 'A'.repeat(16), team: 1, score: 123, kills: 5, deaths: 0, x: 12.34, z: 0 });
  assert.deepEqual(room.players[1], { name: 'Pilot 1', team: 0, score: 10, kills: 2, deaths: 1, x: 1, z: 2 });
  assert.equal(room.cells.length, 48, 'capped at 48 cells');
  assert.deepEqual(room.cells[0], [0, 0, 10, 10]);
  assert.ok(allCalls(calls, /FROM rooms WHERE status = 'playing' AND is_private = 0/i).length === 1, 'private rooms are filtered in SQL');
  assert.ok(!JSON.stringify(data).includes('user_sub'), 'no account ids leak');
});

test('GET /api/community/digest returns daily, weekly and Mine Night data without sign-in', async () => {
  const now = Date.now();
  const { env } = makeEnv({
    all: [
      [/FROM daily_runs WHERE day_key = \? ORDER BY score DESC, duration ASC LIMIT 50/i, () => ({ results: [
        { user_sub: 'dev:alice', callsign: 'Alice', score: 9000, duration: 120, outcome: 'complete' },
        { user_sub: 'dev:alice', callsign: 'Alice', score: 8000, duration: 110, outcome: 'complete' },
        { user_sub: 'dev:bob', callsign: 'Bob', score: 7000, duration: 100, outcome: 'complete' },
      ] })],
      [/FROM weekly_runs WHERE week_key = \? ORDER BY score DESC, duration ASC LIMIT 50/i, () => ({ results: [
        { user_sub: 'dev:bob', name: 'Bob', score: 8000, duration: 130, outcome: 'complete' },
        { user_sub: 'dev:bob', name: 'Bob', score: 7500, duration: 125, outcome: 'complete' },
        { user_sub: 'dev:cara', name: 'Cara', score: 6000, duration: 140, outcome: 'complete' },
      ] })],
    ],
  });
  const res = await worker.fetch(req('/api/community/digest'), env);
  assert.equal(res.status, 200);
  const d = await res.json();
  const dc = dailyConfig(now);
  assert.equal(d.site, ORIGIN);
  assert.equal(d.daily.dayKey, dc.dayKey);
  assert.equal(d.daily.mapId, dc.mapId);
  assert.deepEqual(d.daily.top, [
    { name: 'Alice', score: 9000, duration: 120, outcome: 'complete' },
    { name: 'Bob', score: 7000, duration: 100, outcome: 'complete' },
  ], 'each pilot appears once with their best run');
  assert.match(d.weekly.weekKey, /^\d{4}-W\d{2}$/);
  assert.deepEqual(d.weekly.top, [
    { name: 'Bob', score: 8000, duration: 130, outcome: 'complete' },
    { name: 'Cara', score: 6000, duration: 140, outcome: 'complete' },
  ], 'weekly top list also dedupes pilots');
  assert.equal(typeof d.mineNight.start, 'number');
  assert.equal(typeof d.chaos.id, 'string');
});

test('GET /watch serves the static watch page without auth', async () => {
  const { env } = makeEnv();
  const seen = [];
  env.ASSETS.fetch = async (r) => { seen.push(new URL(r.url).pathname); return new Response('watch-page'); };
  const res = await worker.fetch(req('/watch'), env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'watch-page');
  assert.deepEqual(seen, ['/watch.html']);
});

// ---------------------------------------------------------------------------
// Mine Night reminder cron and rewards
// ---------------------------------------------------------------------------
test('mineNightReminderDue marks the 1 to 35 minute window before Saturday 19:00 UTC', () => {
  assert.equal(mineNightReminderDue(utc(2026, 12, 26, 18, 30, 0)), true);
  assert.equal(mineNightReminderDue(utc(2026, 12, 26, 18, 50, 0)), true, '10 minutes before is still due');
  assert.equal(mineNightReminderDue(utc(2026, 12, 26, 18, 58, 59)), true, 'a late cron run with one minute left is still due');
  assert.equal(mineNightReminderDue(utc(2026, 12, 26, 18, 59, 30)), false, 'under one minute is too late');
  assert.equal(mineNightReminderDue(utc(2026, 12, 26, 18, 0, 0)), false, 'too early');
  assert.equal(mineNightReminderDue(utc(2026, 12, 26, 18, 24, 59)), false, 'over 35 minutes before is too early');
  assert.equal(mineNightReminderDue(utc(2026, 12, 26, 19, 5, 0)), false, 'already active');
  assert.equal(mineNightReminderDue(utc(2026, 12, 23, 18, 30, 0)), false, 'Wednesday is not due');
});

test('POST /api/cron/mine-night checks the secret, window and per-week dedupe', async () => {
  const noSecret = await worker.fetch(post('/api/cron/mine-night', '', {}), makeEnv().env);
  assert.equal(noSecret.status, 503);
  assert.deepEqual(await noSecret.json(), { error: 'cron_disabled' });

  const wrong = makeEnv();
  wrong.env.CRON_SECRET = 's3cret';
  const forbidden = await worker.fetch(post('/api/cron/mine-night', '', {}, { Authorization: 'Bearer nope' }), wrong.env);
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), { error: 'forbidden' });

  const header = { Authorization: 'Bearer s3cret' };
  await withNow(utc(2026, 12, 23, 12, 0, 0), async () => {
    const { env } = makeEnv();
    env.CRON_SECRET = 's3cret';
    const res = await worker.fetch(post('/api/cron/mine-night', '', {}, header), env);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, sent: 0, skipped: 'not_window' });
  });

  const fixed = utc(2026, 12, 26, 18, 30, 0); // Saturday, 30 minutes before the window
  await withNow(fixed, async () => {
    // A pilot who already has the weekly marker is skipped; pilots with no subscription or a failed
    // send keep no marker, so the next cron run retries them.
    const { env, calls } = makeEnv({
      first: [[/SELECT 1 AS ok FROM push_reminders WHERE kind = \? AND week_key = \? AND user_sub = \?/i, (args) => (args[2] === 'dev:alice' ? { ok: 1 } : null)]],
      all: [[/SELECT DISTINCT user_sub FROM push_subscriptions/i, () => ({ results: [{ user_sub: 'dev:alice' }, { user_sub: 'dev:bob' }, { user_sub: 'dev:cara' }] })]],
    });
    env.CRON_SECRET = 's3cret';
    const res = await worker.fetch(post('/api/cron/mine-night', '', {}, header), env);
    assert.equal(res.status, 200);
    const data = await res.json();
    const weekKey = utcWeekKey(mineNightRange(fixed).nextStart);
    assert.deepEqual(data, { ok: true, sent: 0, notifications: 0, weekKey });
    assert.equal(runCalls(calls, /INSERT OR IGNORE INTO push_reminders/i).length, 0, 'zero-send pilots stay retryable');
    assert.equal(runCalls(calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'mine_night_reminders'), false);

    // A real successful push writes the per-week marker and counts the pilot and the notification.
    const receiver = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const p256dh = Buffer.from(new Uint8Array(await crypto.subtle.exportKey('raw', receiver.publicKey))).toString('base64url');
    const auth = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
    const pushRow = { endpoint: 'https://push.example.net/send/abc', p256dh, auth };
    const pushed = [];
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url, init) => { pushed.push({ url: String(url), init }); return new Response('', { status: 201 }); };
      const delivered = makeEnv({
        first: [[/SELECT 1 AS ok FROM push_reminders WHERE kind = \? AND week_key = \? AND user_sub = \?/i, () => null]],
        all: [
          [/SELECT DISTINCT user_sub FROM push_subscriptions/i, () => ({ results: [{ user_sub: 'dev:bob' }, { user_sub: 'dev:cara' }] })],
          [/SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_sub = \?/i, (args) => ({ results: args[0] === 'dev:bob' ? [pushRow] : [] })],
        ],
      });
      delivered.env.CRON_SECRET = 's3cret';
      const ok = await worker.fetch(post('/api/cron/mine-night', '', {}, header), delivered.env);
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { ok: true, sent: 1, notifications: 1, weekKey });
      assert.equal(pushed.length, 1);
      assert.equal(pushed[0].url, pushRow.endpoint);
      const markers = runCalls(delivered.calls, /INSERT OR IGNORE INTO push_reminders/i);
      assert.deepEqual(markers.map((c) => c.args), [['mine_night', weekKey, 'dev:bob', fixed]]);
      assert.ok(runCalls(delivered.calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'mine_night_reminders' && c.args[2] === 1));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

function dailyFinishEnv({ token = 'tok123', startedAt = Date.now() - 60000, dayKeyValue = dailyKey(), fixedNow = null, profileRow = null, xp = 0 } = {}) {
  const startRow = { user_sub: 'dev:alice', day_key: dayKeyValue, started_at: startedAt, token };
  return makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM daily_starts WHERE user_sub = \?/i, () => startRow],
      [/SELECT COUNT\(\*\) AS c FROM daily_runs WHERE day_key = \? AND user_sub = \?/i, () => ({ c: 0 })],
      [/SELECT xp FROM users WHERE sub = \?/i, () => ({ xp })],
      [/SELECT \* FROM users WHERE sub = \?/i, () => (profileRow ? { ...profileRow, xp: fixedNow === null ? xp : profileRow.xp } : null)],
    ],
    run: [[/INSERT INTO runs \(/i, () => ({ meta: { changes: 1, last_row_id: 42 } })]],
  });
}

test('daily ghost: start returns today\'s best path, finish stores it, bad ghosts are rejected without burning the token', async () => {
  // GET /api/daily shows the ghost summary.
  const view = makeEnv({
    first: [[/SELECT user_sub, callsign, score, duration FROM daily_ghosts WHERE day_key = \?/i, () => ({ user_sub: 'dev:alice', callsign: 'Alice', score: 12000, duration: 240 })]],
  });
  const viewRes = await worker.fetch(req('/api/daily', { user: 'alice' }), view.env);
  assert.equal(viewRes.status, 200);
  const viewData = await viewRes.json();
  assert.deepEqual(viewData.ghost, { callsign: 'Alice', score: 12000, duration: 240, you: true });

  // POST /api/daily/start includes validated samples for the game.
  const samples = [[0, 1.04, 2.46, -3], [1.5, 4, 5, 6]];
  const start = makeEnv({
    first: [[/SELECT callsign, score, duration, samples FROM daily_ghosts WHERE day_key = \?/i, () => ({ callsign: 'Alice', score: 12000, duration: 240, samples: JSON.stringify(samples) })]],
  });
  const startRes = await worker.fetch(post('/api/daily/start', 'alice', {}), start.env);
  assert.equal(startRes.status, 200);
  const startData = await startRes.json();
  assert.equal(startData.ghost.callsign, 'Alice');
  assert.equal(startData.ghost.score, 12000);
  assert.deepEqual(startData.ghost.samples, [[0, 1, 2.5, -3], [1.5, 4, 5, 6]]);

  const badStart = makeEnv({
    first: [[/SELECT callsign, score, duration, samples FROM daily_ghosts WHERE day_key = \?/i, () => ({ callsign: 'Alice', score: 1, duration: 1, samples: '{broken' })]],
  });
  const badStartData = await (await worker.fetch(post('/api/daily/start', 'alice', {}), badStart.env)).json();
  assert.equal(badStartData.ghost, null, 'unreadable stored samples are ignored');

  // Invalid ghost on finish: 400 and the start token is not claimed.
  const badFinish = dailyFinishEnv();
  const badRes = await worker.fetch(post('/api/daily/finish', 'alice', {
    token: 'tok123', outcome: 'complete', score: 4000, kills: 5, deaths: 0, duration: 120, escaped: true, callsign: 'Ace',
    ghost: [[0, 1, 2, 3]],
  }), badFinish.env);
  assert.equal(badRes.status, 400);
  assert.deepEqual(await badRes.json(), { error: 'bad_request' });
  assert.equal(runCalls(badFinish.calls, /DELETE FROM daily_starts/i).length, 0, 'token stays valid');
  assert.equal(runCalls(badFinish.calls, /INSERT INTO daily_runs/i).length, 0);

  // Valid ghost on finish: stored with the best-run upsert.
  const okFinish = dailyFinishEnv();
  const okRes = await worker.fetch(post('/api/daily/finish', 'alice', {
    token: 'tok123', outcome: 'complete', score: 4000, kills: 5, deaths: 0, duration: 120, escaped: true, callsign: 'Ace',
    ghost: samples,
  }), okFinish.env);
  assert.equal(okRes.status, 200);
  const ghostInserts = runCalls(okFinish.calls, /INSERT INTO daily_ghosts/i);
  assert.equal(ghostInserts.length, 1);
  assert.match(ghostInserts[0].sql, /ON CONFLICT\(day_key\) DO UPDATE/i);
  assert.match(ghostInserts[0].sql, /excluded\.score > daily_ghosts\.score/i);
  assert.deepEqual(ghostInserts[0].args.slice(0, 5), [dailyKey(), 'dev:alice', 'Ace', 4000, 120]);
  assert.deepEqual(JSON.parse(ghostInserts[0].args[5]), [[0, 1, 2.5, -3], [1.5, 4, 5, 6]]);
});

test('Mine Night doubles daily XP and grants the skin only inside the Saturday window', async () => {
  const body = { token: 'tok123', outcome: 'complete', score: 4000, kills: 5, deaths: 0, duration: 120, escaped: true, callsign: 'Ace' };
  const night = utc(2026, 12, 26, 19, 30, 0);
  const day = utc(2026, 12, 24, 12, 0, 0);
  const profileRow = { sub: 'dev:alice', name: 'Ace', xp: 0, ship_class: 'vanguard', loadout: 'skirmisher', skin: 'standard', trail: 'ion', badge: 'rookie', decal: 'none' };

  const confNight = dailyConfig(night);
  const baseNight = runXp({ mode: 'coop', difficulty: confNight.difficulty, outcome: 'complete', score: 4000, kills: 5, escaped: true, won: true, duration: 120 });
  await withNow(night, async () => {
    const { env, calls } = dailyFinishEnv({ startedAt: night - 60000, dayKeyValue: confNight.dayKey, fixedNow: night, profileRow });
    const res = await worker.fetch(post('/api/daily/finish', 'alice', body), env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.xpGained, mineNightXp(baseNight, night));
    assert.equal(data.xpGained, baseNight * 2);
    const grants = runCalls(calls, /INSERT OR IGNORE INTO cosmetic_grants/i);
    assert.deepEqual(grants[0].args, ['dev:alice', MINE_NIGHT_SKIN, night]);
    assert.ok(data.unlocks.some((u) => u.id === MINE_NIGHT_SKIN && u.kind === 'skin'), 'new skin is announced');
    assert.ok(data.profile.unlocked.skin.includes(MINE_NIGHT_SKIN));
  });

  const confDay = dailyConfig(day);
  const baseDay = runXp({ mode: 'coop', difficulty: confDay.difficulty, outcome: 'complete', score: 4000, kills: 5, escaped: true, won: true, duration: 120 });
  await withNow(day, async () => {
    const { env, calls } = dailyFinishEnv({ startedAt: day - 60000, dayKeyValue: confDay.dayKey, fixedNow: day, profileRow });
    const res = await worker.fetch(post('/api/daily/finish', 'alice', body), env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.xpGained, baseDay);
    assert.equal(runCalls(calls, /INSERT OR IGNORE INTO cosmetic_grants/i).length, 0);
    assert.ok(!data.unlocks.some((u) => u.id === MINE_NIGHT_SKIN));
    assert.ok(!(data.profile?.unlocked?.skin || []).includes(MINE_NIGHT_SKIN));
  });
});

test('Mine Night doubles room-finish XP and grants the finisher the skin', async () => {
  const fixed = utc(2026, 12, 26, 19, 30, 0);
  const replay = {
    v: 1, mapId: 'trench', mode: 'coop', dur: 180, players: [{ name: 'Alice' }], samples: [],
    events: [{ t: 10, kind: 'kill', by: 'Alice' }, { t: 170, kind: 'escape', by: 'Alice' }],
  };
  const room = roomRow({ status: 'playing', match_id: 1, started_at: fixed - 200000, map: 'trench' });
  const body = { matchId: 1, outcome: 'complete', duration: 180, mapId: 'trench', detail: 'a', escapedPid: 'a', winner: '', players: [{ callsign: 'Alice', pid: 'a', team: 0, score: 5000, kills: 1, deaths: 0, escaped: true }] };
  await withNow(fixed, async () => {
    const { env, calls } = makeEnv({
      first: [
        [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
        [/SELECT \* FROM rooms WHERE code = \?/i, () => room],
        [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => ({ room_code: 'ABCD', user_sub: 'dev:alice', callsign: 'Alice', team: 0 })],
        [/SELECT xp FROM users WHERE sub = \?/i, () => ({ xp: 0 })],
        [/SELECT \* FROM users WHERE sub = \?/i, () => ({ sub: 'dev:alice', name: 'Alice', xp: 0, ship_class: 'vanguard', loadout: 'skirmisher', skin: 'standard', trail: 'ion', badge: 'rookie', decal: 'none' })],
        [/SELECT payload FROM match_replays WHERE room_code = \? AND match_id = \?/i, () => ({ payload: JSON.stringify(replay) })],
      ],
      all: [
        [/SELECT user_sub, callsign FROM room_members WHERE room_code = \?/i, () => ({ results: [{ user_sub: 'dev:alice', callsign: 'Alice' }] })],
        [/SELECT user_sub, score, kills, deaths, escaped FROM result_confirmations/i, () => ({ results: [] })],
      ],
      run: [
        [/UPDATE rooms SET status = 'finished'/i, () => ({ meta: { changes: 1 } })],
        [/INSERT INTO runs \(/i, () => ({ meta: { changes: 1, last_row_id: 77 } })],
      ],
    });
    const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', body), env);
    assert.equal(res.status, 200);
    const data = await res.json();
    const base = runXp({ mode: 'coop', difficulty: 'pilot', outcome: 'complete', score: 5000, kills: 1, escaped: true, won: true, duration: 180 });
    assert.equal(data.xpGained, mineNightXp(base, fixed));
    const grant = runCalls(calls, /INSERT OR IGNORE INTO cosmetic_grants/i);
    assert.deepEqual(grant[0].args, ['dev:alice', MINE_NIGHT_SKIN, fixed]);
    assert.ok(data.unlocks.some((u) => u.id === MINE_NIGHT_SKIN));
    assert.ok(data.profile.unlocked.skin.includes(MINE_NIGHT_SKIN));
  });
});

test('POST /api/me/loadout accepts the granted Mine Night skin and rejects it without a grant', async () => {
  const payload = { skin: 'minenight', trail: 'ion', badge: 'rookie', decal: 'none', shipClass: 'vanguard', loadout: 'skirmisher' };
  const make = (granted) => makeEnv({
    first: [[/SELECT xp FROM users WHERE sub = \?/i, () => ({ xp: 0 })]],
    all: [[/SELECT item_id FROM cosmetic_grants WHERE user_sub = \?/i, () => ({ results: granted ? [{ item_id: 'minenight' }] : [] })]],
  });
  const granted = make(true);
  const res1 = await worker.fetch(post('/api/me/loadout', 'alice', payload), granted.env);
  assert.equal(res1.status, 200);
  const upd1 = runCalls(granted.calls, /UPDATE users SET skin = \?, trail = \?/i)[0];
  assert.equal(upd1.args[0], 'minenight');
  assert.equal(allCalls(granted.calls, /SELECT item_id FROM cosmetic_grants/i)[0].args[0], 'dev:alice');

  const plain = make(false);
  const res2 = await worker.fetch(post('/api/me/loadout', 'alice', payload), plain.env);
  assert.equal(res2.status, 200);
  const upd2 = runCalls(plain.calls, /UPDATE users SET skin = \?, trail = \?/i)[0];
  assert.equal(upd2.args[0], 'standard', 'locked skin falls back to the default');
});

// ---------------------------------------------------------------------------
// Share-page beat links
// ---------------------------------------------------------------------------
test('public share pages show a one-click beat link for every share kind', async () => {
  const page = async (kind, payload, code = 'ABC234') => {
    const { env } = makeEnv({
      first: [[/SELECT code, kind, payload, created_at FROM share_cards WHERE code = \?/i, () => ({ code, kind, payload: JSON.stringify(payload), created_at: 1 })]],
    });
    const res = await worker.fetch(req(`/s/${code}`), env);
    assert.equal(res.status, 200, kind);
    return res.text();
  };

  const seedHtml = await page('seed', { name: 'Alice', mapId: 'spire', difficulty: 'ace', objective: 'drill', modifier: 'meltdown', seed: 777, code: 'SEED22' }, 'SEED22');
  assert.ok(seedHtml.includes('href="/?seed=SEED22"'));
  assert.ok(seedHtml.includes('Play this exact mine'));

  const dailyHtml = await page('daily', { name: 'Alice', mapId: 'arena', difficulty: 'pilot', score: 1200, duration: 90, outcome: 'complete' });
  assert.ok(dailyHtml.includes('href="/?daily=1"'));
  assert.ok(dailyHtml.includes('Play today'));

  const weeklyHtml = await page('weekly', { name: 'Alice', mapId: 'arena', difficulty: 'pilot', score: 1200, duration: 90, outcome: 'complete' });
  assert.ok(weeklyHtml.includes('href="/?weekly=1"'));
  assert.ok(weeklyHtml.includes('Play this week'));

  const offlineHtml = await page('offline', { name: 'Alice', mapId: 'trench', difficulty: 'ace', modifier: 'hazard', seed: 4242, mode: 'coop', score: 100, duration: 60, outcome: 'complete' });
  assert.ok(offlineHtml.includes('href="/?play=1&amp;mode=coop&amp;map=trench&amp;diff=ace&amp;mod=hazard&amp;seed=4242"'));
  assert.ok(offlineHtml.includes('Play this mine'));

  const coilObjective = await page('offline', { name: 'Alice', mapId: 'circuit', difficulty: 'pilot', modifier: 'none', seed: 0, mode: 'coop', objective: 'blackbox', score: 100, duration: 60, outcome: 'complete' });
  assert.ok(coilObjective.includes('href="/?play=1&amp;mode=coop&amp;map=circuit&amp;diff=pilot&amp;objective=blackbox"'), 'Mine Run shares keep the objective');

  const anarchyOffline = await page('offline', { name: 'Alice', mapId: 'arena', difficulty: 'pilot', modifier: 'meltdown', objective: 'blackbox', mode: 'anarchy', score: 100, duration: 60, outcome: 'anarchy' });
  assert.ok(anarchyOffline.includes('href="/?play=1&amp;mode=anarchy&amp;map=arena&amp;diff=pilot"'), 'meltdown is dropped outside Mine Run');
  assert.ok(!anarchyOffline.includes('objective='), 'non-coop modes drop the objective');

  const matchHtml = await page('match', { name: 'Alice', mapId: 'abyss', difficulty: 'pilot', score: 100, duration: 60, outcome: 'complete' });
  assert.ok(matchHtml.includes('href="/?play=1"'));
  assert.ok(matchHtml.includes('Play a run now'));

  // Escaping: a hostile seed code is not used as a link, and card text stays escaped.
  const evilHtml = await page('seed', { name: '<img src=x onerror=alert(1)>', mapId: 'abyss', difficulty: 'pilot', code: '<script>' });
  assert.ok(!evilHtml.includes('<script>'));
  assert.ok(!evilHtml.includes('?seed='));
  assert.ok(evilHtml.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('the new growth tables exist in the worker schema', async () => {
  // A fresh module import has an empty schema cache, so the first API request runs the DDL batch.
  const fresh = await import('../src/worker.js?swarm-schema=1');
  const seen = [];
  const fake = makeEnv();
  fake.env.DB.batch = async (stmts) => { stmts.forEach((s) => seen.push(s.sql)); return []; };
  const res = await fresh.default.fetch(post('/api/metrics', '', { event: 'offline_launch' }), fake.env);
  assert.equal(res.status, 200);
  assert.ok(seen.some((s) => /CREATE TABLE IF NOT EXISTS daily_ghosts/i.test(s)));
  assert.ok(seen.some((s) => /CREATE TABLE IF NOT EXISTS cosmetic_grants/i.test(s)));
  assert.ok(seen.some((s) => /CREATE TABLE IF NOT EXISTS push_reminders/i.test(s)));
});

// ---------------------------------------------------------------------------
// Review fixes: watch snapshots, weekly/seed Mine Night grants, share objective, import skin
test('host state snapshots round-trip through /api/rooms/:code/state into /api/watch', async () => {
  const now = Date.now();
  const room = roomRow({ status: 'playing', match_id: 1, host_sub: 'dev:alice', mode: 'team', map: 'circuit', is_private: 0, name: 'Night Shift' });
  const member = memberRow({ callsign: 'Alice', last_seen: now });
  let saved = '';
  const stateEnv = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?$/i, () => room],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => member],
    ],
    run: [[/UPDATE rooms SET match_state = \? WHERE code = \?/i, (args) => { saved = args[0]; return { meta: { changes: 1 } }; }]],
  });
  const body = {
    matchId: 1,
    state: {
      matchId: 1, mode: 'team', mapId: 'circuit', difficulty: 'pilot', elapsed: 42, killLimit: 15, roundMinutes: 6, roundRemaining: 200, reactorHp: 500,
      pl: [['Alice', 0, 3, 1, 1, 12.5, -4.5], ['Bob', 1, 2, 0, 2, -6, 8]],
      cells: [[0, 0, 20, 10]],
    },
  };
  const res = await worker.fetch(post('/api/rooms/ABCD/state', 'alice', body), stateEnv.env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.ok(saved.length <= 6000, 'packed state stays under the row limit');
  assert.equal(JSON.parse(saved).state.pl.length, 2);

  const watchEnv = makeEnv({ all: [[/FROM rooms WHERE status = 'playing'/i, () => ({ results: [{ ...room, match_state: saved }] })]] });
  const wres = await worker.fetch(req('/api/watch'), watchEnv.env);
  assert.equal(wres.status, 200);
  const wdata = await wres.json();
  assert.equal(wdata.rooms.length, 1);
  const r = wdata.rooms[0];
  assert.equal(r.id, createHash('sha256').update('ABCD:1').digest('hex').slice(0, 12));
  assert.equal(r.code, undefined);
  assert.equal(r.mapName, 'Crossfire');
  assert.equal(r.teams, true);
  assert.equal(r.elapsed, 42);
  assert.equal(r.roundRemaining, 200);
  assert.equal(r.reactorHp, 500);
  assert.deepEqual(r.players, [
    { name: 'Alice', team: 0, score: 3, kills: 1, deaths: 1, x: 12.5, z: -4.5 },
    { name: 'Bob', team: 1, score: 2, kills: 0, deaths: 2, x: -6, z: 8 },
  ]);
  assert.deepEqual(r.cells, [[0, 0, 20, 10]]);

  // The client wraps snapshotState in { matchId, state }; a raw state, a missing state and an oversized state stay rejected.
  const noState = await worker.fetch(post('/api/rooms/ABCD/state', 'alice', { matchId: 1 }), stateEnv.env);
  assert.equal(noState.status, 400);
  const raw = await worker.fetch(post('/api/rooms/ABCD/state', 'alice', { matchId: 1, state: body.state }), stateEnv.env);
  assert.equal(raw.status, 200, 'the wrapped state object is accepted');
  const big = await worker.fetch(post('/api/rooms/ABCD/state', 'alice', { matchId: 1, state: { blob: 'x'.repeat(6000) } }), stateEnv.env);
  assert.equal(big.status, 400);
  const wrongMatch = await worker.fetch(post('/api/rooms/ABCD/state', 'alice', { matchId: 2, state: body.state }), stateEnv.env);
  assert.equal(wrongMatch.status, 409);
});

test('weekly and seed Mine Night finishes report the skin unlock and profile only when the grant is new', async () => {
  const inNight = utc(2026, 12, 26, 19, 30, 0); // Saturday inside the window
  const outsideNight = utc(2026, 12, 23, 12, 0, 0); // Wednesday outside the window
  const unlock = [{ kind: 'skin', id: MINE_NIGHT_SKIN, name: 'Mine Night', glyph: '' }];

  const weeklyEnv = ({ nowMs, grants = [], grantChanges = 1, grantThrows = false } = {}) => {
    const wk = weeklyConfig(nowMs).weekKey;
    const state = { grants: [...grants] };
    return {
      state,
      ...makeEnv({
        first: [
          [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
          [/SELECT friend_code FROM users WHERE sub = \?$/i, () => ({ friend_code: 'ABC234' })],
          [/SELECT \* FROM weekly_starts WHERE user_sub = \?$/i, () => ({ user_sub: 'dev:alice', week_key: wk, token: 'tok123', created_at: nowMs - 120000 })],
          [/SELECT COUNT\(\*\) AS c FROM weekly_runs WHERE week_key = \? AND user_sub = \?/i, () => ({ c: 0 })],
          [/SELECT score, duration, outcome FROM weekly_runs WHERE week_key = \? AND user_sub = \?/i, () => ({ score: 4000, duration: 120, outcome: 'complete' })],
          [/SELECT \* FROM users WHERE sub = \?/i, () => ({ sub: 'dev:alice', name: 'Alice', xp: 0 })],
        ],
        all: [
          [/SELECT user_sub, score, duration, id FROM weekly_runs WHERE week_key = \? ORDER BY score DESC, duration ASC, id ASC/i, () => ({ results: [{ user_sub: 'dev:alice', score: 4000, duration: 120, id: 2 }] })],
          [/SELECT item_id FROM cosmetic_grants WHERE user_sub = \?/i, () => ({ results: state.grants.map((id) => ({ item_id: id })) })],
        ],
        run: [
          [/INSERT INTO weekly_runs/i, () => ({ meta: { changes: 1, last_row_id: 91 } })],
          [/INSERT OR IGNORE INTO cosmetic_grants/i, () => {
            if (grantThrows) throw new Error('grant failed');
            if (grantChanges > 0 && !state.grants.includes(MINE_NIGHT_SKIN)) state.grants.push(MINE_NIGHT_SKIN);
            return { meta: { changes: grantChanges } };
          }],
        ],
      }),
    };
  };
  const weeklyBody = { token: 'tok123', outcome: 'complete', score: 4000, kills: 5, deaths: 0, duration: 120, escaped: true, callsign: 'Ace' };

  await withNow(inNight, async () => {
    const e = weeklyEnv({ nowMs: inNight });
    const res = await worker.fetch(post('/api/weekly/finish', 'alice', weeklyBody), e.env);
    assert.equal(res.status, 200);
    const out = await res.json();
    assert.deepEqual(out.unlocks, unlock);
    assert.ok(out.profile && out.profile.unlocked.skin.includes(MINE_NIGHT_SKIN), 'granted profile includes the skin');
    const grant = runCalls(e.calls, /INSERT OR IGNORE INTO cosmetic_grants/i);
    assert.equal(grant.length, 1);
    assert.deepEqual(grant[0].args, ['dev:alice', MINE_NIGHT_SKIN, inNight]);

    const already = weeklyEnv({ nowMs: inNight, grants: [MINE_NIGHT_SKIN] });
    const res2 = await worker.fetch(post('/api/weekly/finish', 'alice', weeklyBody), already.env);
    const out2 = await res2.json();
    assert.equal(out2.unlocks, undefined, 'an existing grant is not announced again');
    assert.equal(out2.profile, undefined);
    assert.equal(runCalls(already.calls, /INSERT OR IGNORE INTO cosmetic_grants/i).length, 0);

    const failed = weeklyEnv({ nowMs: inNight, grantThrows: true });
    const res3 = await worker.fetch(post('/api/weekly/finish', 'alice', weeklyBody), failed.env);
    assert.equal(res3.status, 200);
    const out3 = await res3.json();
    assert.equal(out3.unlocks, undefined, 'a failed grant insert is not reported as an unlock');
    assert.equal(out3.profile, undefined);

    const raced = weeklyEnv({ nowMs: inNight, grantChanges: 0 });
    const resRaced = await worker.fetch(post('/api/weekly/finish', 'alice', weeklyBody), raced.env);
    assert.equal((await resRaced.json()).unlocks, undefined, 'a no-op insert is not reported as a new unlock');
  });
  await withNow(outsideNight, async () => {
    const e = weeklyEnv({ nowMs: outsideNight });
    const res = await worker.fetch(post('/api/weekly/finish', 'alice', weeklyBody), e.env);
    const out = await res.json();
    assert.equal(out.unlocks, undefined);
    assert.equal(out.profile, undefined);
    assert.equal(runCalls(e.calls, /INSERT OR IGNORE INTO cosmetic_grants/i).length, 0);
  });

  const seedRow = { code: 'ABC234', creator_sub: 'dev:bob', creator_name: 'Bob', title: 'Relay rush', map_id: 'spire', difficulty: 'ace', objective: 'drill', modifier: 'meltdown', seed: 777, plays: 0, created_at: 1 };
  const seedEnv = ({ nowMs, grants = [] } = {}) => {
    const state = { grants: [...grants] };
    return {
      state,
      ...makeEnv({
        first: [
          [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
          [/SELECT friend_code FROM users WHERE sub = \?$/i, () => ({ friend_code: 'ABC234' })],
          [/SELECT \* FROM seed_challenges WHERE code = \?$/i, () => seedRow],
          [/SELECT \* FROM seed_starts WHERE code = \? AND user_sub = \?$/i, () => ({ code: 'ABC234', user_sub: 'dev:alice', token: 'tok123', created_at: nowMs - 120000 })],
          [/SELECT score, duration, outcome FROM seed_runs WHERE code = \? AND user_sub = \?/i, () => ({ score: 4000, duration: 120, outcome: 'complete' })],
          [/SELECT \* FROM users WHERE sub = \?/i, () => ({ sub: 'dev:alice', name: 'Alice', xp: 0 })],
        ],
        all: [
          [/SELECT user_sub, score, duration, id FROM seed_runs WHERE code = \? ORDER BY score DESC, duration ASC, id ASC/i, () => ({ results: [{ user_sub: 'dev:alice', score: 4000, duration: 120, id: 2 }] })],
          [/SELECT item_id FROM cosmetic_grants WHERE user_sub = \?/i, () => ({ results: state.grants.map((id) => ({ item_id: id })) })],
        ],
        run: [
          [/INSERT INTO seed_runs/i, () => ({ meta: { changes: 1, last_row_id: 61 } })],
          [/INSERT OR IGNORE INTO cosmetic_grants/i, () => { if (!state.grants.includes(MINE_NIGHT_SKIN)) state.grants.push(MINE_NIGHT_SKIN); return { meta: { changes: 1 } }; }],
        ],
      }),
    };
  };
  const seedBody = { token: 'tok123', outcome: 'complete', score: 4000, kills: 5, deaths: 1, duration: 120, escaped: true, callsign: 'Ace' };

  await withNow(inNight, async () => {
    const e = seedEnv({ nowMs: inNight });
    const res = await worker.fetch(post('/api/seeds/ABC234/finish', 'alice', seedBody), e.env);
    assert.equal(res.status, 200);
    const out = await res.json();
    assert.deepEqual(out.unlocks, unlock);
    assert.ok(out.profile && out.profile.unlocked.skin.includes(MINE_NIGHT_SKIN));
    const grant = runCalls(e.calls, /INSERT OR IGNORE INTO cosmetic_grants/i);
    assert.equal(grant.length, 1);
    assert.deepEqual(grant[0].args, ['dev:alice', MINE_NIGHT_SKIN, inNight]);

    const already = seedEnv({ nowMs: inNight, grants: [MINE_NIGHT_SKIN] });
    const res2 = await worker.fetch(post('/api/seeds/ABC234/finish', 'alice', seedBody), already.env);
    const out2 = await res2.json();
    assert.equal(out2.unlocks, undefined);
    assert.equal(out2.profile, undefined);
  });
  await withNow(outsideNight, async () => {
    const e = seedEnv({ nowMs: outsideNight });
    const res = await worker.fetch(post('/api/seeds/ABC234/finish', 'alice', seedBody), e.env);
    const out = await res.json();
    assert.equal(out.unlocks, undefined);
    assert.equal(out.profile, undefined);
    assert.equal(runCalls(e.calls, /INSERT OR IGNORE INTO cosmetic_grants/i).length, 0);
  });
});

test('POST /api/share stores the offline objective and mode, and offline imports can grant the Mine Night skin', async () => {
  const inserted = [];
  const shareEnv = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT 1 AS ok FROM share_cards WHERE code = \?/i, () => null],
    ],
    run: [[/INSERT INTO share_cards/i, (args) => { inserted.push(args); return { meta: { changes: 1 } }; }]],
  });
  const shareRes = await worker.fetch(post('/api/share', 'alice', {
    kind: 'offline', mode: 'coop', mapId: 'circuit', difficulty: 'ace', objective: 'blackbox', modifier: 'lowg', seed: 42, score: 100, duration: 60, callsigns: ['Alice'], outcome: 'complete',
  }), shareEnv.env);
  assert.equal(shareRes.status, 201);
  assert.equal(inserted.length, 1);
  const payload = JSON.parse(inserted[0][2]);
  assert.equal(payload.mode, 'coop');
  assert.equal(payload.objective, 'blackbox');
  assert.equal(payload.modifier, 'lowg');
  assert.equal(payload.seed, 42);

  const run = { mode: 'coop', mapId: 'trench', difficulty: 'pilot', outcome: 'complete', score: 9000, kills: 10, duration: 200, escaped: true, won: true };
  const importEnv = () => {
    let userRow = { sub: 'dev:alice', name: 'alice', xp: 100, offline_imported: 0 };
    const grants = [];
    const e = makeEnv({
      first: [
        [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
        [/SELECT friend_code FROM users WHERE sub = \?/i, () => ({ friend_code: 'ABC234' })],
        [/SELECT xp, offline_imported FROM users/i, () => ({ ...userRow })],
        [/SELECT \* FROM users WHERE sub = \?/i, () => ({ ...userRow })],
      ],
      all: [[/SELECT item_id FROM cosmetic_grants WHERE user_sub = \?/i, () => ({ results: grants.map((id) => ({ item_id: id })) })]],
      run: [
        [/UPDATE users SET xp = xp \+ \?/i, (args) => {
          if (userRow.offline_imported) return { meta: { changes: 0 } };
          userRow = { ...userRow, xp: userRow.xp + args[0], offline_imported: 1 };
          return { meta: { changes: 1 } };
        }],
        [/INSERT OR IGNORE INTO cosmetic_grants/i, () => { if (!grants.includes(MINE_NIGHT_SKIN)) grants.push(MINE_NIGHT_SKIN); return { meta: { changes: 1 } }; }],
      ],
    });
    return { ...e, grants };
  };

  const plain = importEnv();
  const r1 = await worker.fetch(post('/api/me/import-offline', 'alice', { runs: [run], mineNightSkin: false }), plain.env);
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(plain.grants.length, 0);
  assert.ok(!d1.profile.unlocked.skin.includes(MINE_NIGHT_SKIN));
  assert.equal(runCalls(plain.calls, /INSERT OR IGNORE INTO cosmetic_grants/i).length, 0);

  const withSkin = importEnv();
  const r2 = await worker.fetch(post('/api/me/import-offline', 'alice', { runs: [run], mineNightSkin: true }), withSkin.env);
  assert.equal(r2.status, 200);
  const d2 = await r2.json();
  assert.ok(withSkin.grants.includes(MINE_NIGHT_SKIN));
  assert.ok(d2.profile.unlocked.skin.includes(MINE_NIGHT_SKIN), 'the imported profile exposes the granted skin');
  const grant = runCalls(withSkin.calls, /INSERT OR IGNORE INTO cosmetic_grants/i);
  assert.equal(grant.length, 1);
  assert.deepEqual(grant[0].args.slice(0, 2), ['dev:alice', MINE_NIGHT_SKIN]);

  // A repeated import is rejected and never grants the skin a second time.
  const repeat = importEnv();
  const r3 = await worker.fetch(post('/api/me/import-offline', 'alice', { runs: [run], mineNightSkin: true }), repeat.env);
  assert.equal(r3.status, 200);
  assert.equal(runCalls(repeat.calls, /INSERT OR IGNORE INTO cosmetic_grants/i).length, 1);
  const r4 = await worker.fetch(post('/api/me/import-offline', 'alice', { runs: [run], mineNightSkin: true }), repeat.env);
  assert.equal(r4.status, 409);
  assert.equal(runCalls(repeat.calls, /INSERT OR IGNORE INTO cosmetic_grants/i).length, 1);
});
