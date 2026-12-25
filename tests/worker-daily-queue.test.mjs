// Worker routes: play counts, Mine of the Day and the quick-play queue.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { METRIC_EVENTS } from '../src/worker.js';
import { dailyKey, dailyConfig, dailyEndsAt, runXp, mineNightXp } from '../src/shared/features.js';
import {
  ORIGIN, makeEnv, req, post, runCalls, allCalls, firstCalls, roomRow, captureRoomWrites,
} from './helpers/fake-d1.mjs';

// ---------------------------------------------------------------------------
// Play counts: POST /api/metrics
// ---------------------------------------------------------------------------
test('POST /api/metrics accepts client events without sign-in and rejects everything else', async () => {
  const { env, calls } = makeEnv();
  const ok = await worker.fetch(post('/api/metrics', '', { event: 'offline_launch' }), env);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true });
  const inserts = runCalls(calls, /INSERT INTO metrics/i);
  assert.equal(inserts.length, 1);
  assert.deepEqual(inserts[0].args, ['offline_launch', dailyKey(), 1]);

  for (const event of METRIC_EVENTS) {
    const res = await worker.fetch(post('/api/metrics', '', { event }), env);
    assert.equal(res.status, 200, event);
  }
  assert.equal(runCalls(calls, /INSERT INTO metrics/i).length, 1 + METRIC_EVENTS.size);

  const before = runCalls(calls, /INSERT INTO metrics/i).length;
  const bad = await worker.fetch(post('/api/metrics', '', { event: 'active_pilots' }), env);
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'bad_request' });
  const missing = await worker.fetch(post('/api/metrics', '', {}), env);
  assert.equal(missing.status, 400);
  const evil = await worker.fetch(req('/api/metrics', { method: 'POST', body: { event: 'offline_launch' }, headers: { Origin: 'https://evil.example' } }), env);
  assert.equal(evil.status, 403);
  assert.deepEqual(await evil.json(), { error: 'bad_origin' });
  assert.equal(runCalls(calls, /INSERT INTO metrics/i).length, before, 'rejected events never bump a counter');
});

test('POST /api/metrics throttles per IP and silently drops over-limit events', async () => {
  const over = makeEnv({ first: [[/SELECT COUNT\(\*\) AS c FROM rate_events WHERE user_sub = \? AND kind = \?/i, () => ({ c: 120 })]] });
  const res = await worker.fetch(post('/api/metrics', '', { event: 'offline_finish' }, { 'CF-Connecting-IP': '203.0.113.9' }), over.env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(runCalls(over.calls, /INSERT INTO metrics/i).length, 0, 'over the limit: no bump');
  assert.equal(runCalls(over.calls, /INSERT INTO rate_events/i).length, 0, 'over the limit: no new rate row');
  const countCall = firstCalls(over.calls, /FROM rate_events/i)[0];
  assert.deepEqual(countCall.args.slice(0, 2), ['ip:203.0.113.9', 'metric']);

  const under = makeEnv({ first: [[/SELECT COUNT\(\*\) AS c FROM rate_events WHERE user_sub = \? AND kind = \?/i, () => ({ c: 7 })]] });
  const okRes = await worker.fetch(post('/api/metrics', '', { event: 'tutorial_done' }, { 'CF-Connecting-IP': '203.0.113.9' }), under.env);
  assert.equal(okRes.status, 200);
  const rec = runCalls(under.calls, /INSERT INTO rate_events/i);
  assert.equal(rec.length, 1);
  assert.deepEqual(rec[0].args.slice(0, 2), ['ip:203.0.113.9', 'metric']);
  const bump = runCalls(under.calls, /INSERT INTO metrics/i);
  assert.equal(bump.length, 1);
  assert.deepEqual(bump[0].args, ['tutorial_done', dailyKey(), 1]);
});

// ---------------------------------------------------------------------------
// Mine of the Day
// ---------------------------------------------------------------------------
test('GET /api/daily returns the shared config, deduped top list, personal best and past winners', async () => {
  const now = Date.now();
  const today = dailyKey(now);
  const seenBinds = [];
  const { env } = makeEnv({
    first: [
      [/SELECT COUNT\(\*\) AS c FROM daily_runs WHERE day_key = \? AND user_sub = \?/i, () => ({ c: 2 })],
      [/SELECT callsign, score, duration, outcome FROM daily_runs WHERE day_key = \? ORDER BY score DESC/i, (args) => {
        seenBinds.push(args[0]);
        return { callsign: args[0] === '2026-12-22' ? 'Bob' : 'Cara', score: args[0] === '2026-12-22' ? 9000 : 1500, duration: args[0] === '2026-12-22' ? 200 : 90, outcome: 'complete' };
      }],
    ],
    all: [
      [/FROM daily_runs WHERE day_key = \? ORDER BY score DESC, duration ASC, id ASC/i, () => ({ results: [
        { user_sub: 'dev:alice', callsign: 'Alice', score: 12000, duration: 240, outcome: 'complete', escaped: 1, created_at: now },
        { user_sub: 'dev:alice', callsign: 'Alice', score: 5000, duration: 100, outcome: 'failed', escaped: 0, created_at: now - 1000 },
        { user_sub: 'dev:bob', callsign: 'Bob', score: 9000, duration: 200, outcome: 'complete', escaped: 1, created_at: now - 2000 },
        { user_sub: 'dev:carol', callsign: 'Carol', score: 100, duration: 50, outcome: 'failed', escaped: 0, created_at: now - 3000 },
      ] })],
      [/FROM daily_runs WHERE day_key < \? GROUP BY day_key ORDER BY day_key DESC LIMIT 5/i, () => ({ results: [{ day_key: '2026-12-22' }, { day_key: '2026-12-20' }] })],
    ],
  });
  const res = await worker.fetch(req('/api/daily', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  const conf = dailyConfig(now);
  assert.equal(data.dayKey, today);
  assert.deepEqual(data.config, conf);
  assert.equal(data.endsAt, dailyEndsAt(now));
  assert.deepEqual(data.top, [
    { rank: 1, name: 'Alice', score: 12000, duration: 240, outcome: 'complete', escaped: true, you: true },
    { rank: 2, name: 'Bob', score: 9000, duration: 200, outcome: 'complete', escaped: true, you: false },
    { rank: 3, name: 'Carol', score: 100, duration: 50, outcome: 'failed', escaped: false, you: false },
  ], 'one row per pilot, best score first');
  assert.deepEqual(seenBinds, ['2026-12-22', '2026-12-20'], 'past-winner lookups only read earlier days');
  assert.deepEqual(data.me, { played: true, runs: 2, bestScore: 12000, bestDuration: 240, bestOutcome: 'complete' });
  assert.deepEqual(data.past, [
    { dayKey: '2026-12-22', name: 'Bob', score: 9000, duration: 200, outcome: 'complete' },
    { dayKey: '2026-12-20', name: 'Cara', score: 1500, duration: 90, outcome: 'complete' },
  ]);
});

test('GET /api/daily handles a day with no runs yet', async () => {
  const { env } = makeEnv();
  const res = await worker.fetch(req('/api/daily', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data.top, []);
  assert.deepEqual(data.past, []);
  assert.deepEqual(data.me, { played: false, runs: 0, bestScore: 0, bestDuration: null, bestOutcome: '' });
  assert.equal(data.dayKey, dailyKey());
});

test('POST /api/daily/start issues a token, stores the start and counts the run', async () => {
  const { env, calls } = makeEnv();
  const res = await worker.fetch(post('/api/daily/start', 'alice', {}), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  const conf = dailyConfig();
  assert.equal(data.dayKey, conf.dayKey);
  assert.deepEqual(data.config, conf);
  assert.match(data.token, /^[0-9a-f]{32}$/);
  assert.ok(Math.abs(data.startedAt - Date.now()) < 5000);
  assert.equal(data.serverNow, data.startedAt);
  assert.equal(data.endsAt, conf.endsAt);
  const upsert = runCalls(calls, /INSERT INTO daily_starts/i);
  assert.equal(upsert.length, 1);
  assert.deepEqual(upsert[0].args.slice(0, 2), ['dev:alice', conf.dayKey]);
  assert.equal(upsert[0].args[3], data.token);
  const metric = runCalls(calls, /INSERT INTO metrics/i);
  assert.ok(metric.some((c) => c.args[0] === 'daily_started'));

  const anon = await worker.fetch(req('/api/daily/start', { method: 'POST', body: {}, headers: { Origin: ORIGIN } }), env);
  assert.equal(anon.status, 401);
  const evil = await worker.fetch(req('/api/daily/start', { method: 'POST', user: 'alice', body: {}, headers: { Origin: 'https://evil.example' } }), env);
  assert.equal(evil.status, 403);
});

test('POST /api/daily/start refuses suspended accounts', async () => {
  const until = Date.now() + 2 * 3600000;
  const { env, calls } = makeEnv({ first: [[/SELECT suspended_until FROM users WHERE sub = \?/i, () => ({ suspended_until: until })]] });
  const res = await worker.fetch(post('/api/daily/start', 'alice', {}), env);
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'suspended', until });
  assert.equal(runCalls(calls, /INSERT INTO daily_starts/i).length, 0);
});

function dailyFinishEnv({ token = 'tok123', startedAt = Date.now() - 60000, dayKey = dailyKey(), attempts = 0, suspendedUntil = 0, xp = 0 } = {}) {
  const startRow = { user_sub: 'dev:alice', day_key: dayKey, started_at: startedAt, token };
  return makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => (suspendedUntil ? { suspended_until: suspendedUntil } : null)],
      [/SELECT \* FROM daily_starts WHERE user_sub = \?/i, () => startRow],
      [/SELECT COUNT\(\*\) AS c FROM daily_runs WHERE day_key = \? AND user_sub = \?/i, () => ({ c: attempts })],
      [/SELECT xp FROM users WHERE sub = \?/i, () => ({ xp })],
    ],
    run: [[/INSERT INTO runs \(/i, () => ({ meta: { changes: 1, last_row_id: 42 } })]],
  });
}

test('POST /api/daily/finish validates the run, logs a normal run and awards XP', async () => {
  const { env, calls } = dailyFinishEnv();
  const res = await worker.fetch(post('/api/daily/finish', 'alice', { token: 'tok123', outcome: 'complete', score: 4000, kills: 5, deaths: 0, duration: 120, escaped: true, callsign: 'Ace' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  const conf = dailyConfig();
  const gained = mineNightXp(runXp({ mode: 'coop', difficulty: conf.difficulty, outcome: 'complete', score: 4000, kills: 5, escaped: true, won: true, duration: 120 }), Date.now());
  assert.equal(data.ok, true);
  assert.equal(data.xpGained, gained);
  assert.ok(data.summary && data.daily);
  assert.equal(data.summary.daily, true);
  assert.equal(data.summary.dayKey, conf.dayKey);
  assert.equal(data.summary.seed, conf.seed);
  assert.equal(data.summary.mode, 'coop');
  assert.equal(data.summary.mapId, conf.mapId);
  assert.equal(data.summary.difficulty, conf.difficulty);
  assert.equal(data.summary.objective, conf.objective);
  assert.equal(data.summary.modifier, conf.modifier);
  assert.equal(data.summary.outcome, 'complete');
  assert.equal(data.summary.duration, 120);
  assert.equal(data.summary.score, 4000);
  assert.equal(data.summary.escapedPid, 'daily');
  assert.equal(data.summary.detail, 'DAILY');
  assert.deepEqual(data.summary.players, [{ callsign: 'Ace', pid: 'daily', team: 0, score: 4000, kills: 5, deaths: 0, escaped: 1, won: 1 }]);
  assert.equal(data.daily.dayKey, conf.dayKey);
  assert.ok(Array.isArray(data.daily.top));

  // Start token is single use and run rows feed the shared boards.
  const delStart = runCalls(calls, /DELETE FROM daily_starts WHERE user_sub = \? AND token = \?/i);
  assert.equal(delStart.length, 1);
  assert.deepEqual(delStart[0].args, ['dev:alice', 'tok123']);
  const dailyInsert = runCalls(calls, /INSERT INTO daily_runs/i);
  assert.equal(dailyInsert.length, 1);
  assert.deepEqual(dailyInsert[0].args.slice(0, 9), [conf.dayKey, 'dev:alice', 'Ace', 4000, 5, 0, 120, 'complete', 1]);
  const runInsert = runCalls(calls, /INSERT INTO runs \(/i);
  assert.equal(runInsert.length, 1);
  assert.deepEqual(runInsert[0].args.slice(0, 8), ['DAILY', 0, conf.seed, 'coop', conf.difficulty, 'complete', 4000, 120]);
  assert.deepEqual(JSON.parse(runInsert[0].args[8]), [{ callsign: 'Ace', pid: 'daily', team: 0, score: 4000, kills: 5, deaths: 0, escaped: 1, won: 1 }]);
  assert.equal(JSON.parse(runInsert[0].args[9]).daily, true);
  const partInsert = runCalls(calls, /INSERT INTO run_participants/i);
  assert.equal(partInsert.length, 1);
  assert.deepEqual(partInsert[0].args.slice(0, 12), [42, 'dev:alice', 'Ace', 'coop', conf.mapId, 'complete', 4000, 5, 0, 1, 1, 120]);
  const userInsert = runCalls(calls, /INSERT INTO users \(sub, name, created_at, last_seen, missions/i).filter((c) => c.args[0] === 'dev:alice');
  assert.equal(userInsert.length, 1);
  assert.equal(userInsert[0].args[2], userInsert[0].args[3], 'created and last seen set');
  assert.equal(userInsert[0].args[4], 1, 'escape counted');
  assert.equal(userInsert[0].args[5], 4000, 'best score');
  assert.equal(userInsert[0].args[6], 5, 'kills added');
  assert.equal(userInsert[0].args[7], 0, 'deaths added');
  assert.equal(userInsert[0].args[8], gained, 'xp added');
  assert.ok(runCalls(calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'daily_finished'));
});

test('POST /api/daily/finish rejects expired tokens, attempts over 30 and impossible results', async () => {
  const body = { token: 'tok123', outcome: 'complete', score: 4000, kills: 5, deaths: 0, duration: 120, escaped: true };

  const wrongToken = dailyFinishEnv();
  const r1 = await worker.fetch(post('/api/daily/finish', 'alice', { ...body, token: 'other' }), wrongToken.env);
  assert.equal(r1.status, 409);
  assert.deepEqual(await r1.json(), { error: 'daily_expired' });
  assert.equal(runCalls(wrongToken.calls, /INSERT INTO daily_runs/i).length, 0);

  const yesterday = dailyFinishEnv({ dayKey: '2000-01-01' });
  const r2 = await worker.fetch(post('/api/daily/finish', 'alice', body), yesterday.env);
  assert.equal(r2.status, 409);
  assert.deepEqual(await r2.json(), { error: 'daily_expired' });

  const tooMany = dailyFinishEnv({ attempts: 30 });
  const r3 = await worker.fetch(post('/api/daily/finish', 'alice', body), tooMany.env);
  assert.equal(r3.status, 429);
  assert.deepEqual(await r3.json(), { error: 'rate_limited' });

  const noEscape = dailyFinishEnv();
  const r4 = await worker.fetch(post('/api/daily/finish', 'alice', { ...body, escaped: false }), noEscape.env);
  assert.equal(r4.status, 422);
  assert.deepEqual(await r4.json(), { error: 'invalid_result', reason: 'complete_without_escape' });

  const tooFast = dailyFinishEnv();
  const r5 = await worker.fetch(post('/api/daily/finish', 'alice', { ...body, duration: 5 }), tooFast.env);
  assert.equal(r5.status, 422);
  assert.deepEqual(await r5.json(), { error: 'invalid_result', reason: 'too_fast_to_escape' });

  const slowClock = dailyFinishEnv({ startedAt: Date.now() - 5000 });
  const r6 = await worker.fetch(post('/api/daily/finish', 'alice', { ...body, duration: 120 }), slowClock.env);
  assert.equal(r6.status, 422);
  assert.deepEqual(await r6.json(), { error: 'invalid_result', reason: 'duration_exceeds_match_clock' });

  const badOutcome = dailyFinishEnv();
  const r7 = await worker.fetch(post('/api/daily/finish', 'alice', { ...body, outcome: 'victory' }), badOutcome.env);
  assert.equal(r7.status, 400);
  assert.deepEqual(await r7.json(), { error: 'bad_request' });

  const failed = dailyFinishEnv();
  const r8 = await worker.fetch(post('/api/daily/finish', 'alice', { token: 'tok123', outcome: 'failed', score: 500, kills: 2, deaths: 0, duration: 60, escaped: false }), failed.env);
  assert.equal(r8.status, 200, 'a failed daily run is still logged');
  const failedData = await r8.json();
  assert.equal(failedData.summary.outcome, 'failed');
  assert.equal(failedData.summary.players[0].escaped, 0);
  assert.equal(failedData.summary.players[0].won, 0);

  const banned = dailyFinishEnv({ suspendedUntil: Date.now() + 3600000 });
  const r9 = await worker.fetch(post('/api/daily/finish', 'alice', body), banned.env);
  assert.equal(r9.status, 403);
  assert.equal((await r9.json()).error, 'suspended');

  for (const e of [wrongToken, yesterday, tooMany, noEscape, tooFast, slowClock]) {
    assert.equal(runCalls(e.calls, /INSERT INTO runs \(/i).length, 0, 'rejected finishes never log a run');
  }
});

// ---------------------------------------------------------------------------
// Quick-play queue
// ---------------------------------------------------------------------------
test('POST /api/queue/join holds a waiting pilot when no open room or partner exists', async () => {
  const { env, calls } = makeEnv({
    first: [[/SELECT COUNT\(\*\) AS c FROM match_queue WHERE seen_at > \?/i, () => ({ c: 3 })]],
  });
  const before = Date.now();
  const res = await worker.fetch(post('/api/queue/join', 'alice', {}), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.waiting, true);
  assert.equal(data.count, 3);
  assert.ok(data.since >= before && data.since <= Date.now());
  const upsert = runCalls(calls, /INSERT INTO match_queue \(user_sub, callsign, joined_at, seen_at\)/i);
  assert.equal(upsert.length, 1);
  assert.equal(upsert[0].args[0], 'dev:alice');
  assert.equal(upsert[0].args[1], 'alice');
  assert.ok(runCalls(calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'queue_joined'));
  assert.ok(runCalls(calls, /DELETE FROM match_queue WHERE seen_at < \?/i).length >= 1, 'stale queue rows are pruned');
  assert.ok(runCalls(calls, /DELETE FROM match_queue WHERE seen_at < \?/i).length >= 1);
  const partnerSql = firstCalls(calls, /FROM match_queue q/i)[0].sql;
  assert.match(partnerSql, /NOT EXISTS \(SELECT 1 FROM blocks/i, 'queue matching skips blocked pilots');
  assert.ok(allCalls(calls, /FROM rooms r\s+WHERE r.status IN/i)[0].sql.includes('NOT EXISTS (SELECT 1 FROM blocks'), 'open rooms skip blocked hosts');

  // An explicit callsign is kept.
  const named = makeEnv();
  const res2 = await worker.fetch(post('/api/queue/join', 'alice', { callsign: 'Ace' }), named.env);
  assert.equal(res2.status, 200);
  assert.equal(runCalls(named.calls, /INSERT INTO match_queue/i)[0].args[1], 'Ace');
});

test('POST /api/queue/join matches a waiting partner into one new room with the earlier pilot as host', async () => {
  const now = Date.now();
  const cap = captureRoomWrites();
  const { env, calls } = makeEnv({
    first: [
      [/FROM match_queue q\b/i, () => ({ user_sub: 'dev:bob', callsign: 'bob', joined_at: now - 5000 })],
      [/FROM room_members m JOIN rooms r ON r.code = m.room_code\s+WHERE m.user_sub = \? AND m.last_seen > \? AND r.status IN/i, () => null],
      [/SELECT joined_at, claimed_by FROM match_queue WHERE user_sub = \?/i, () => ({ joined_at: now - 1000 })],
      [/SELECT 1 AS ok FROM rooms WHERE code = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => cap.state.room],
    ],
    all: [
      [/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members WHERE room_code = \?/i, () => ({ results: cap.state.members })],
    ],
    run: cap.run,
  });
  const res = await worker.fetch(post('/api/queue/join', 'alice', {}), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.opened, true);
  assert.equal(data.matched, true);
  assert.ok(data.room && data.room.code);
  assert.equal(cap.state.room.host_sub, 'dev:bob', 'the pilot who waited longer hosts');
  assert.equal(cap.state.room.name, "bob's Run");
  assert.equal(cap.state.room.mode, 'coop');
  assert.equal(cap.state.room.map, 'abyss');
  assert.equal(cap.state.room.difficulty, 'pilot');
  assert.equal(cap.state.room.max_players, 8);
  assert.equal(cap.state.room.is_private, 0);
  assert.equal(cap.state.room.modifier, 'none');
  assert.equal(cap.state.room.objective, 'core');
  const roomInsert = runCalls(calls, /INSERT INTO rooms \(/i)[0];
  assert.equal(roomInsert.args[5], 'dev:bob');
  assert.deepEqual(cap.state.members.map((m) => m.user_sub), ['dev:bob', 'dev:alice'], 'host is inserted first');
  assert.ok(cap.state.members[0].joined_at < cap.state.members[1].joined_at);
  assert.deepEqual(runCalls(calls, /DELETE FROM match_queue WHERE user_sub IN \(\?, \?\)/i)[0].args, ['dev:alice', 'dev:bob']);
  assert.equal(data.room.crew, 2, 'both pilots count as launch crew');
  assert.equal(data.room.members.length, 2);
  assert.equal(data.room.members.find((m) => m.self).callsign, 'alice');
  assert.equal(data.room.members.find((m) => m.host).callsign, 'bob');
  const metrics = runCalls(calls, /INSERT INTO metrics/i).map((c) => c.args[0]);
  assert.ok(metrics.includes('rooms_created') && metrics.includes('queue_joined'));
});

test('POST /api/queue/join takes an open room before opening a new one', async () => {
  const now = Date.now();
  const { env, calls } = makeEnv({
    first: [
      [/FROM room_members m JOIN rooms r ON r.code = m.room_code\s+WHERE m.user_sub = \? AND m.last_seen > \? AND r.status IN/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomRow({ code: 'WXYZ', name: "carol's Run", host_sub: 'dev:carol', seed: 55, updated_at: now })],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => null],
      [/SELECT COUNT\(\*\) AS c FROM room_members WHERE room_code = \?/i, () => ({ c: 1 })],
      [/SELECT 1 AS ok FROM blocks WHERE \(blocker_sub = \? AND blocked_sub = \?\)/i, () => null],
      [/SELECT 1 AS ok FROM room_members m JOIN blocks b/i, () => null],
    ],
    all: [
      [/FROM rooms r\s+WHERE r.status IN/i, () => ({ results: [{ code: 'WXYZ', name: "carol's Run", mode: 'coop', difficulty: 'pilot', map: 'abyss', max_players: 8, status: 'lobby', updated_at: now, member_count: 1, host_callsign: 'carol', mine: 0 }] })],
      [/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members WHERE room_code = \?/i, () => ({ results: [
        { user_sub: 'dev:carol', callsign: 'carol', joined_at: now - 1000, last_seen: now, team: 0, ready: 0 },
        { user_sub: 'dev:alice', callsign: 'alice', joined_at: now, last_seen: now, team: 0, ready: 0 },
      ] })],
    ],
  });
  const res = await worker.fetch(post('/api/queue/join', 'alice', { callsign: 'Ace' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.joined, true);
  assert.equal(data.room.code, 'WXYZ');
  assert.equal(data.room.crew, 2);
  assert.equal(runCalls(calls, /INSERT INTO rooms \(/i).length, 0, 'no new room is opened when one is joinable');
  const member = runCalls(calls, /INSERT INTO room_members \(room_code, user_sub, callsign, joined_at, last_seen, team, ready\)/i);
  assert.equal(member.length, 1);
  assert.deepEqual(member[0].args.slice(0, 3), ['WXYZ', 'dev:alice', 'Ace']);
  assert.ok(runCalls(calls, /DELETE FROM match_queue WHERE user_sub = \?/i).some((c) => c.args[0] === 'dev:alice'));
});

test('POST /api/queue/join returns pilots who are already in a live room', async () => {
  const { env, calls } = makeEnv({
    first: [
      [/FROM room_members m JOIN rooms r ON r.code = m.room_code\s+WHERE m.user_sub = \? AND m.last_seen > \? AND r.status IN/i, () => ({ code: 'WXYZ', name: 'Room', status: 'lobby' })],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomRow({ code: 'WXYZ' })],
    ],
  });
  const res = await worker.fetch(post('/api/queue/join', 'alice', {}), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.joined, true);
  assert.equal(data.room.code, 'WXYZ');
  assert.equal(runCalls(calls, /INSERT INTO match_queue/i).length, 0, 'no queue row for a pilot already in a room');
  assert.equal(runCalls(calls, /INSERT INTO rooms \(/i).length, 0);
});

test('POST /api/queue/join is rate limited and refuses suspended accounts', async () => {
  const limited = makeEnv({ first: [[/SELECT COUNT\(\*\) AS c FROM rate_events WHERE user_sub = \? AND kind = \?/i, () => ({ c: 60 })]] });
  const r1 = await worker.fetch(post('/api/queue/join', 'alice', {}), limited.env);
  assert.equal(r1.status, 429);
  assert.deepEqual(await r1.json(), { error: 'rate_limited' });
  assert.equal(runCalls(limited.calls, /INSERT INTO match_queue/i).length, 0);
  assert.equal(runCalls(limited.calls, /INSERT INTO rate_events/i).length, 0);

  const until = Date.now() + 3600000;
  const banned = makeEnv({ first: [[/SELECT suspended_until FROM users WHERE sub = \?/i, () => ({ suspended_until: until })]] });
  const r2 = await worker.fetch(post('/api/queue/join', 'alice', {}), banned.env);
  assert.equal(r2.status, 403);
  assert.deepEqual(await r2.json(), { error: 'suspended', until });
  assert.equal(runCalls(banned.calls, /INSERT INTO match_queue/i).length, 0);

  const evil = await worker.fetch(req('/api/queue/join', { method: 'POST', user: 'alice', body: {}, headers: { Origin: 'https://evil.example' } }), makeEnv().env);
  assert.equal(evil.status, 403);
});

test('GET /api/queue reports waiting, hands back a room, and opens one alone after 25 seconds', async () => {
  // Not queued and not in a room.
  const idle = makeEnv();
  const r0 = await worker.fetch(req('/api/queue', { user: 'alice' }), idle.env);
  assert.equal(r0.status, 200);
  assert.deepEqual(await r0.json(), { waiting: false });
  assert.ok(runCalls(idle.calls, /DELETE FROM match_queue WHERE seen_at < \?/i).length >= 1);

  // Queued and still waiting.
  const waiting = makeEnv({
    first: [[/SELECT user_sub, callsign, joined_at, claimed_by FROM match_queue WHERE user_sub = \?/i, () => ({ user_sub: 'dev:alice', callsign: 'alice', joined_at: Date.now() - 2000 })]],
  });
  const r1 = await worker.fetch(req('/api/queue', { user: 'alice' }), waiting.env);
  assert.equal(r1.status, 200);
  const w = await r1.json();
  assert.equal(w.waiting, true);
  assert.equal(w.count, 1);
  const beat = runCalls(waiting.calls, /UPDATE match_queue SET seen_at = \? WHERE user_sub = \?/i);
  assert.equal(beat.length, 1);
  assert.equal(beat[0].args[1], 'dev:alice');

  // Queued for 40 s with no partner: open a room alone.
  const cap = captureRoomWrites();
  const auto = makeEnv({
    first: [
      [/SELECT user_sub, callsign, joined_at, claimed_by FROM match_queue WHERE user_sub = \?/i, () => ({ user_sub: 'dev:alice', callsign: 'alice', joined_at: Date.now() - 40000 })],
      [/SELECT 1 AS ok FROM rooms WHERE code = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => cap.state.room],
    ],
    all: [[/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members WHERE room_code = \?/i, () => ({ results: cap.state.members })]],
    run: cap.run,
  });
  const r2 = await worker.fetch(req('/api/queue', { user: 'alice' }), auto.env);
  assert.equal(r2.status, 200);
  const a = await r2.json();
  assert.equal(a.opened, true);
  assert.equal(a.matched, false);
  assert.equal(cap.state.room.host_sub, 'dev:alice');
  assert.equal(cap.state.room.name, "alice's Run");
  assert.equal(a.room.code, cap.state.room.code);
  assert.equal(a.solo, true, 'a lone pilot gets the solo quick-play room');
  assert.equal(a.room.crew, 4, '1 pilot + 3 wingmen in the lobby');
  assert.deepEqual(runCalls(auto.calls, /DELETE FROM match_queue WHERE user_sub IN \(\?\)/i)[0].args, ['dev:alice']);
  assert.ok(runCalls(auto.calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'rooms_created'));

  // Partner arrived in the meantime: match both even before 25 s.
  const cap2 = captureRoomWrites();
  const paired = makeEnv({
    first: [
      [/FROM match_queue q\b/i, () => ({ user_sub: 'dev:bob', callsign: 'bob', joined_at: Date.now() - 9000 })],
      [/SELECT user_sub, callsign, joined_at, claimed_by FROM match_queue WHERE user_sub = \?/i, () => ({ user_sub: 'dev:alice', callsign: 'alice', joined_at: Date.now() - 2000 })],
      [/SELECT 1 AS ok FROM rooms WHERE code = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => cap2.state.room],
    ],
    all: [[/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members WHERE room_code = \?/i, () => ({ results: cap2.state.members })]],
    run: cap2.run,
  });
  const r3 = await worker.fetch(req('/api/queue', { user: 'alice' }), paired.env);
  assert.equal(r3.status, 200);
  const p = await r3.json();
  assert.equal(p.opened, true);
  assert.equal(p.matched, true);
  assert.equal(cap2.state.room.host_sub, 'dev:bob', 'the earlier pilot hosts');
  assert.deepEqual(cap2.state.members.map((m) => m.user_sub), ['dev:bob', 'dev:alice']);
  assert.deepEqual(runCalls(paired.calls, /DELETE FROM match_queue WHERE user_sub IN \(\?,\?\)/i)[0].args, ['dev:alice', 'dev:bob']);

  // A queued pilot who is already in an active room is sent back to it.
  const holding = makeEnv({
    first: [
      [/SELECT user_sub, callsign, joined_at, claimed_by FROM match_queue WHERE user_sub = \?/i, () => ({ user_sub: 'dev:alice', callsign: 'alice', joined_at: Date.now() - 1000 })],
      [/FROM room_members m JOIN rooms r ON r.code = m.room_code\s+WHERE m.user_sub = \? AND m.last_seen > \? AND r.status IN/i, () => ({ code: 'WXYZ', name: 'Room', status: 'lobby' })],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomRow({ code: 'WXYZ' })],
    ],
  });
  const r4 = await worker.fetch(req('/api/queue', { user: 'alice' }), holding.env);
  const h = await r4.json();
  assert.equal(h.joined, true);
  assert.equal(h.room.code, 'WXYZ');
  assert.equal(runCalls(holding.calls, /INSERT INTO rooms \(/i).length, 0);
});

test('POST /api/queue/leave removes the queue row', async () => {
  const { env, calls } = makeEnv();
  const res = await worker.fetch(post('/api/queue/leave', 'alice', {}), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  const del = runCalls(calls, /DELETE FROM match_queue WHERE user_sub = \?/i);
  assert.equal(del.length, 1);
  assert.deepEqual(del[0].args, ['dev:alice']);
  const anon = await worker.fetch(req('/api/queue/leave', { method: 'POST', body: {}, headers: { Origin: ORIGIN } }), env);
  assert.equal(anon.status, 401);
});

test('daily finish stops when a parallel request already claimed the start token', async () => {
  const now = Date.now();
  const token = 'tok-race';
  const { env, calls } = makeEnv({
    first: [
      [/SELECT \* FROM daily_starts WHERE user_sub = \?/i, () => ({ user_sub: 'dev:alice', token, day_key: dailyKey(now), started_at: now - 5000 })],
      [/SELECT COUNT\(\*\) AS c FROM daily_runs WHERE day_key = \? AND user_sub = \?/i, () => ({ c: 0 })],
    ],
    run: [[/DELETE FROM daily_starts WHERE user_sub = \? AND token = \?/i, () => ({ meta: { changes: 0 } })]],
  });
  const res = await worker.fetch(post('/api/daily/finish', 'alice', { token, outcome: 'complete', score: 100, kills: 1, deaths: 0, duration: 9, escaped: true }), env);
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'daily_expired' });
  assert.equal(runCalls(calls, /INSERT INTO daily_runs/i).length, 0, 'no second run row is written');
  assert.equal(runCalls(calls, /INSERT INTO metrics/i).length, 0, 'no second finish is counted');
});

test('queue join waits when another request already claimed the partner', async () => {
  const now = Date.now();
  const { env, calls } = makeEnv({
    first: [
      [/FROM match_queue q\b/i, () => ({ user_sub: 'dev:bob', callsign: 'bob', joined_at: now - 5000 })],
      [/FROM room_members m JOIN rooms r ON r.code = m.room_code\s+WHERE m.user_sub = \? AND m.last_seen > \? AND r.status IN/i, () => null],
      [/SELECT joined_at, claimed_by FROM match_queue WHERE user_sub = \?/i, () => null],
      [/SELECT 1 AS ok FROM rooms WHERE code = \?/i, () => null],
    ],
    run: [[/UPDATE match_queue SET claimed_by = \?/i, () => ({ meta: { changes: 0 } })]],
  });
  const res = await worker.fetch(post('/api/queue/join', 'alice', {}), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.waiting, true, 'the losing request keeps waiting for the winner room');
  assert.equal(runCalls(calls, /INSERT INTO rooms \(/i).length, 0, 'no second room is opened');
  assert.equal(runCalls(calls, /INSERT INTO match_queue \(user_sub/i).length, 1);
});
