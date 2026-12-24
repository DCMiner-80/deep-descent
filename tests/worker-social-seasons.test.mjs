// Worker routes: account blocks, pilot profile, leaderboard seasons and actionable reports.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { seasonKey, seasonRange, seasonLabel, recentSeasonKeys } from '../src/shared/features.js';
import {
  ORIGIN, makeEnv, req, post, runCalls, allCalls, firstCalls, roomRow,
} from './helpers/fake-d1.mjs';

// ---------------------------------------------------------------------------
// Account-level block list
// ---------------------------------------------------------------------------
function blocksEnv({ count = 0, list } = {}) {
  const state = { list: list || [{ blocked_sub: 'dev:bob', blocked_name: 'Bob', created_at: 111, account_name: 'Bobby' }] };
  return makeEnv({
    first: [
      [/SELECT sub, name FROM users WHERE sub = \?/i, (args) => (args[0] === 'dev:bob' ? { sub: 'dev:bob', name: 'Bob' } : null)],
      [/SELECT COUNT\(\*\) AS c FROM blocks WHERE blocker_sub = \?/i, () => ({ c: count })],
    ],
    all: [
      [/SELECT b\.blocked_sub, b\.blocked_name, b\.created_at, u\.name AS account_name FROM blocks b/i, () => ({ results: state.list })],
      [/SELECT user_sub, callsign FROM room_members WHERE room_code = \?/i, (args) => ({ results: args[0] === 'ABCD'
        ? [{ user_sub: 'dev:alice', callsign: 'Alice' }, { user_sub: 'dev:bob', callsign: 'Bobby' }, { user_sub: 'dev:carol', callsign: 'Carol' }]
        : [] })],
    ],
  });
}

test('GET, POST and remove blocks resolve pilots by account id or room callsign', async () => {
  const { env, calls } = blocksEnv();
  const before = Date.now();
  const list = await worker.fetch(req('/api/blocks', { user: 'alice' }), env);
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), { blocked: [{ sub: 'dev:bob', name: 'Bobby', names: ['Bobby', 'Bob'], createdAt: 111 }] });

  // Block by account id.
  const bySub = await worker.fetch(post('/api/blocks', 'alice', { sub: 'dev:bob' }), env);
  assert.equal(bySub.status, 200);
  const bySubData = await bySub.json();
  assert.equal(bySubData.ok, true);
  assert.deepEqual(bySubData.blocked, [{ sub: 'dev:bob', name: 'Bobby', names: ['Bobby', 'Bob'], createdAt: 111 }]);
  const upsert = runCalls(calls, /INSERT INTO blocks \(blocker_sub, blocked_sub, blocked_name, created_at\)/i);
  assert.equal(upsert.length, 1);
  assert.equal(upsert[0].args[0], 'dev:alice');
  assert.equal(upsert[0].args[1], 'dev:bob');
  assert.equal(upsert[0].args[2], 'Bob');
  assert.ok(upsert[0].args[3] >= before && upsert[0].args[3] <= Date.now());
  const frDel = runCalls(calls, /DELETE FROM friendships WHERE \(requester_sub = \? AND addressee_sub = \?\) OR \(requester_sub = \? AND addressee_sub = \?\)/i);
  assert.deepEqual(frDel.at(-1).args, ['dev:alice', 'dev:bob', 'dev:bob', 'dev:alice'], 'friendship is removed in both directions');
  const invDel = runCalls(calls, /DELETE FROM room_invites WHERE \(from_sub = \? AND to_sub = \?\) OR \(from_sub = \? AND to_sub = \?\)/i);
  assert.deepEqual(invDel.at(-1).args, ['dev:alice', 'dev:bob', 'dev:bob', 'dev:alice'], 'pending invites are removed in both directions');

  // Block by room callsign (case-insensitive, never yourself).
  const byRoom = await worker.fetch(post('/api/blocks', 'alice', { room: 'ABCD', target: 'bobby' }), env);
  assert.equal(byRoom.status, 200);
  assert.equal((await byRoom.json()).ok, true);
  const upserts = runCalls(calls, /INSERT INTO blocks/i);
  assert.equal(upserts.length, 2);
  assert.deepEqual(upserts[1].args.slice(0, 3), ['dev:alice', 'dev:bob', 'Bobby']);
  const selfCallsign = await worker.fetch(post('/api/blocks', 'alice', { room: 'ABCD', target: 'Alice' }), env);
  assert.equal(selfCallsign.status, 400);
  assert.deepEqual(await selfCallsign.json(), { error: 'bad_request' });
  const roomCode = await worker.fetch(post('/api/blocks', 'alice', { room: 'abcd', target: 'Bobby' }), env);
  assert.equal(roomCode.status, 200, 'room codes are normalized');
  const missingRoom = await worker.fetch(post('/api/blocks', 'alice', { room: 'ZZZZ', target: 'bobby' }), env);
  assert.equal(missingRoom.status, 404);

  // Bad input.
  const self = await worker.fetch(post('/api/blocks', 'alice', { sub: 'dev:alice' }), env);
  assert.equal(self.status, 400);
  assert.deepEqual(await self.json(), { error: 'bad_request' });
  const unknown = await worker.fetch(post('/api/blocks', 'alice', { sub: 'dev:zed' }), env);
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), { error: 'pilot_not_found' });
  const noTarget = await worker.fetch(post('/api/blocks', 'alice', { room: 'ABCD' }), env);
  assert.equal(noTarget.status, 400);

  // Unblock.
  const removed = await worker.fetch(post('/api/blocks/remove', 'alice', { sub: 'dev:bob' }), env);
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).ok, true);
  const del = runCalls(calls, /DELETE FROM blocks WHERE blocker_sub = \? AND blocked_sub = \?/i);
  assert.equal(del.length, 1);
  assert.deepEqual(del[0].args, ['dev:alice', 'dev:bob']);
  const badRemove = await worker.fetch(post('/api/blocks/remove', 'alice', {}), env);
  assert.equal(badRemove.status, 400);
});

test('block list falls back to the stored name and caps at 100 entries', async () => {
  const fallback = blocksEnv({ list: [{ blocked_sub: 'dev:bob', blocked_name: 'Bob', created_at: 111, account_name: null }] });
  const res = await worker.fetch(req('/api/blocks', { user: 'alice' }), fallback.env);
  assert.deepEqual((await res.json()).blocked, [{ sub: 'dev:bob', name: 'Bob', names: ['Bob'], createdAt: 111 }]);

  const full = blocksEnv({ count: 100 });
  const blocked = await worker.fetch(post('/api/blocks', 'alice', { sub: 'dev:bob' }), full.env);
  assert.equal(blocked.status, 429);
  assert.deepEqual(await blocked.json(), { error: 'rate_limited' });
  assert.equal(runCalls(full.calls, /INSERT INTO blocks/i).length, 0);

  const anon = await worker.fetch(req('/api/blocks'), full.env);
  assert.equal(anon.status, 401);
  const evil = await worker.fetch(req('/api/blocks', { method: 'POST', user: 'alice', body: { sub: 'dev:bob' }, headers: { Origin: 'https://evil.example' } }), full.env);
  assert.equal(evil.status, 403);
});

test('GET /api/social hides blocked pilots and returns the block list', async () => {
  const now = Date.now();
  const names = { 'dev:carol': 'Carol', 'dev:dave': 'Dave', 'dev:erin': 'Erin', 'dev:bob': 'Bobby' };
  const { env, calls } = makeEnv({
    first: [
      [/SELECT \* FROM users WHERE sub = \?/i, () => ({ sub: 'dev:alice', name: 'alice', friend_code: 'ABC234', xp: 0, last_seen: now })],
      [/ORDER BY m\.joined_at DESC LIMIT 1/i, () => null],
    ],
    all: [
      [/SELECT blocked_sub, blocked_name, created_at FROM blocks WHERE blocker_sub = \?/i, () => ({ results: [{ blocked_sub: 'dev:bob', blocked_name: 'Bob', created_at: 111 }] })],
      [/SELECT requester_sub, addressee_sub, status FROM friendships/i, () => ({ results: [
        { requester_sub: 'dev:alice', addressee_sub: 'dev:bob', status: 'accepted' },
        { requester_sub: 'dev:alice', addressee_sub: 'dev:carol', status: 'accepted' },
        { requester_sub: 'dev:dave', addressee_sub: 'dev:alice', status: 'pending' },
        { requester_sub: 'dev:bob', addressee_sub: 'dev:alice', status: 'pending' },
        { requester_sub: 'dev:alice', addressee_sub: 'dev:erin', status: 'pending' },
      ] })],
      [/SELECT sub, name, xp, last_seen FROM users WHERE sub IN/i, (args) => ({ results: args.map((sub) => ({ sub, name: names[sub] || 'Pilot', xp: 0, last_seen: 0 })) })],
      [/FROM room_invites i JOIN rooms r/i, () => ({ results: [] })],
      [/SELECT run_id FROM run_participants WHERE user_sub = \?/i, () => ({ results: [] })],
    ],
  });
  const res = await worker.fetch(req('/api/social', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.friendCode, 'ABC234');
  assert.deepEqual(data.blocked, [{ sub: 'dev:bob', name: 'Bobby', names: ['Bobby', 'Bob'], createdAt: 111 }]);
  assert.deepEqual(data.friends.map((f) => f.sub), ['dev:carol'], 'blocked friend is hidden');
  assert.equal(data.friends[0].callsign, 'Carol');
  assert.deepEqual(data.requests.incoming.map((r) => r.sub), ['dev:dave'], 'blocked incoming request is hidden');
  assert.deepEqual(data.requests.outgoing.map((r) => r.sub), ['dev:erin']);
  assert.deepEqual(data.recent, []);
  assert.ok(allCalls(calls, /FROM room_invites i JOIN rooms r/i)[0].sql.includes('NOT EXISTS (SELECT 1 FROM blocks'), 'invites from blocked pilots are excluded in SQL');
});

test('blocks stop room joins, friend requests, invites and queue matches', async () => {
  const list = await worker.fetch(req('/api/rooms', { user: 'alice' }), makeEnv().env);
  assert.equal(list.status, 200);

  // listRooms filters blocked hosts both ways.
  const listed = makeEnv();
  const rooms = await worker.fetch(req('/api/rooms', { user: 'alice' }), listed.env);
  assert.equal(rooms.status, 200);
  assert.deepEqual(await rooms.json(), { rooms: [], online: 1 });
  const roomSql = allCalls(listed.calls, /FROM rooms r\s+WHERE r.status IN/i)[0];
  assert.match(roomSql.sql, /NOT EXISTS \(SELECT 1 FROM blocks b WHERE \(b\.blocker_sub = \? AND b\.blocked_sub = r\.host_sub\) OR \(b\.blocker_sub = r\.host_sub AND b\.blocked_sub = \?\)\)/);
  assert.deepEqual(roomSql.args.slice(-3), ['dev:alice', 'dev:alice', 'dev:alice']);

  // Joining a room whose host blocked me (or whom I blocked).
  const hostBlocked = makeEnv({
    first: [
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomRow({ host_sub: 'dev:carol' })],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => null],
      [/SELECT COUNT\(\*\) AS c FROM room_members WHERE room_code = \?/i, () => ({ c: 1 })],
      [/SELECT 1 AS ok FROM blocks WHERE \(blocker_sub = \? AND blocked_sub = \?\) OR \(blocker_sub = \? AND blocked_sub = \?\) LIMIT 1/i, () => ({ ok: 1 })],
    ],
  });
  const join1 = await worker.fetch(post('/api/rooms/ABCD/join', 'alice', {}), hostBlocked.env);
  assert.equal(join1.status, 403);
  assert.deepEqual(await join1.json(), { error: 'cannot_join' });
  assert.equal(runCalls(hostBlocked.calls, /INSERT INTO room_members/i).length, 0);

  // Joining a room where another member and I block each other.
  const memberBlocked = makeEnv({
    first: [
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomRow({ host_sub: 'dev:carol' })],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => null],
      [/SELECT COUNT\(\*\) AS c FROM room_members WHERE room_code = \?/i, () => ({ c: 1 })],
      [/SELECT 1 AS ok FROM blocks WHERE/i, () => null],
      [/SELECT 1 AS ok FROM room_members m JOIN blocks b/i, () => ({ ok: 1 })],
    ],
  });
  const join2 = await worker.fetch(post('/api/rooms/ABCD/join', 'alice', {}), memberBlocked.env);
  assert.equal(join2.status, 403);
  assert.deepEqual(await join2.json(), { error: 'cannot_join' });
  assert.equal(runCalls(memberBlocked.calls, /INSERT INTO room_members/i).length, 0);

  // A block also cancels normal joins (a non-member gets room_full etc. only after the block checks).
  const clean = makeEnv({
    first: [
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomRow({ host_sub: 'dev:carol' })],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => null],
      [/SELECT COUNT\(\*\) AS c FROM room_members WHERE room_code = \?/i, () => ({ c: 1 })],
    ],
  });
  const joinOk = await worker.fetch(post('/api/rooms/ABCD/join', 'alice', {}), clean.env);
  assert.equal(joinOk.status, 200, 'a pilot with no blocks still joins');

  // Friend request to a blocked pilot.
  const friendBlocked = makeEnv({
    first: [
      [/SELECT \* FROM users WHERE sub = \?/i, () => ({ sub: 'dev:bob', name: 'Bob' })],
      [/SELECT 1 AS ok FROM blocks WHERE/i, () => ({ ok: 1 })],
    ],
  });
  const fr = await worker.fetch(post('/api/social/request', 'alice', { sub: 'dev:bob' }), friendBlocked.env);
  assert.equal(fr.status, 404);
  assert.deepEqual(await fr.json(), { error: 'friend_not_found' });
  assert.equal(runCalls(friendBlocked.calls, /INSERT INTO friendships/i).length, 0);

  // Invite to a blocked friend.
  const inviteBlocked = makeEnv({
    first: [
      [/SELECT id FROM friendships WHERE status = 'accepted'/i, () => ({ id: 1 })],
      [/SELECT 1 AS ok FROM blocks WHERE/i, () => ({ ok: 1 })],
    ],
  });
  const inv = await worker.fetch(post('/api/social/invite', 'alice', { sub: 'dev:bob' }), inviteBlocked.env);
  assert.equal(inv.status, 403);
  assert.deepEqual(await inv.json(), { error: 'not_friends' });
  assert.equal(runCalls(inviteBlocked.calls, /INSERT OR IGNORE INTO room_invites/i).length, 0);
});

// ---------------------------------------------------------------------------
// Pilot profile and match history
// ---------------------------------------------------------------------------
test('GET /api/me/profile returns totals, per-map bests, mode stats and recent runs', async () => {
  const { env } = makeEnv({
    first: [
      [/SELECT \* FROM users WHERE sub = \?/i, () => ({ sub: 'dev:alice', name: 'Alice', xp: 700, created_at: 1000, ship_class: null, loadout: null })],
      [/SELECT COUNT\(\*\) AS missions, COALESCE\(SUM\(escaped\),0\) AS escapes/i, () => ({ missions: 4, escapes: 3, wins: 3, kills: 20, deaths: 2, best_score: 9000, play_time: 600 })],
    ],
    all: [
      [/SELECT map_id, COUNT\(\*\) AS runs/i, () => ({ results: [
        { map_id: 'abyss', runs: 3, best_score: 9000, escapes: 2, wins: 2, best_time: 200 },
        { map_id: 'trench', runs: 1, best_score: 3000, escapes: 1, wins: 1, best_time: null },
      ] })],
      [/SELECT mode, COUNT\(\*\) AS runs/i, () => ({ results: [
        { mode: 'coop', runs: 3, wins: 2, best_score: 9000 },
        { mode: 'anarchy', runs: 1, wins: 1, best_score: 1200 },
      ] })],
      [/SELECT mode, map_id, outcome, score, kills, deaths, duration, escaped, won, created_at FROM run_participants/i, () => ({ results: [
        { mode: 'coop', map_id: 'abyss', outcome: 'complete', score: 9000, kills: 10, deaths: 1, duration: 200, escaped: 1, won: 1, created_at: 5000 },
        { mode: 'anarchy', map_id: 'arena', outcome: 'anarchy', score: 1200, kills: 5, deaths: 6, duration: 180, escaped: 0, won: 0, created_at: 4000 },
      ] })],
    ],
  });
  const res = await worker.fetch(req('/api/me/profile', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data.pilot, { sub: 'dev:alice', name: 'Alice', level: 2, title: 'ROOKIE', xp: 700, shipClass: 'vanguard', loadout: 'skirmisher', joinedAt: 1000 });
  assert.deepEqual(data.totals, { missions: 4, escapes: 3, wins: 3, kills: 20, deaths: 2, bestScore: 9000, playTime: 600, winRate: 75, escapeRate: 75 });
  assert.deepEqual(data.perMap, [
    { mapId: 'abyss', runs: 3, bestScore: 9000, bestTime: 200, escapes: 2, wins: 2 },
    { mapId: 'trench', runs: 1, bestScore: 3000, bestTime: null, escapes: 1, wins: 1 },
  ]);
  assert.deepEqual(data.byMode, [
    { mode: 'coop', runs: 3, wins: 2, bestScore: 9000 },
    { mode: 'anarchy', runs: 1, wins: 1, bestScore: 1200 },
  ]);
  assert.deepEqual(data.recent, [
    { at: 5000, mode: 'coop', mapId: 'abyss', outcome: 'complete', score: 9000, kills: 10, deaths: 1, duration: 200, escaped: true, won: true },
    { at: 4000, mode: 'anarchy', mapId: 'arena', outcome: 'anarchy', score: 1200, kills: 5, deaths: 6, duration: 180, escaped: false, won: false },
  ]);
});

test('GET /api/me/profile handles a pilot with no finished runs', async () => {
  const { env } = makeEnv();
  const res = await worker.fetch(req('/api/me/profile', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.pilot.name, 'alice');
  assert.equal(data.pilot.level, 1);
  assert.equal(data.pilot.title, 'ROOKIE');
  assert.equal(data.pilot.xp, 0);
  assert.ok(data.pilot.joinedAt > 0);
  assert.deepEqual(data.totals, { missions: 0, escapes: 0, wins: 0, kills: 0, deaths: 0, bestScore: 0, playTime: 0, winRate: 0, escapeRate: 0 });
  assert.deepEqual(data.perMap, []);
  assert.deepEqual(data.byMode, []);
  assert.deepEqual(data.recent, []);
});

// ---------------------------------------------------------------------------
// Leaderboard seasons
// ---------------------------------------------------------------------------
function leaderboardEnv() {
  const prevKey = recentSeasonKeys(Date.now(), 1)[0];
  const rows = {
    allTime: [{ name: 'Ace', missions: 20, escapes: 10, best_score: 99999, kills: 100, deaths: 40 }],
    top: [{ sub: 'dev:bob', name: 'Bob', missions: 3, escapes: 2, best_score: 7000, kills: 12, deaths: 4 }],
    runs: [{ mode: 'coop', outcome: 'complete', score: 7000, duration: 210, players: JSON.stringify([{ callsign: 'Bob', escaped: 1 }]), summary: JSON.stringify({ mapId: 'spire', winner: '', winnerTeam: -1 }), created_at: 1700000000000 }],
    fastest: [{ mode: 'coop', duration: 210, players: JSON.stringify([{ callsign: 'Bob', escaped: 1 }]), summary: JSON.stringify({ mapId: 'spire' }), created_at: 1700000000000 }],
    byMap: [{ map: 'spire', runs: 2, best_score: 7000, fastest: 210 }],
    seasons: [
      { season: prevKey, sub: 'dev:bob', name: 'Bob', best_score: 7000, escapes: 2 },
      { season: prevKey, sub: 'dev:carol', name: 'Carol', best_score: 6000, escapes: 3 },
      { season: '2020-01', sub: 'dev:old', name: 'Old', best_score: 99999, escapes: 9 },
    ],
  };
  const built = makeEnv({
    all: [
      [/SELECT name, missions, escapes, best_score, kills, deaths FROM users ORDER BY best_score DESC/i, () => ({ results: rows.allTime })],
      [/GROUP BY p\.user_sub ORDER BY best_score DESC, escapes DESC LIMIT 10/i, () => ({ results: rows.top })],
      [/SELECT r\.mode, r\.outcome, r\.score, r\.duration, r\.players, r\.summary, r\.created_at FROM runs r/i, () => ({ results: rows.runs })],
      [/SELECT r\.mode, r\.duration, r\.players, r\.summary, r\.created_at FROM runs r[\s\S]*r\.outcome = 'complete' ORDER BY r\.duration ASC/i, () => ({ results: rows.fastest })],
      [/json_extract\(r\.summary, '\$\.mapId'\) AS map, COUNT\(\*\) AS runs/i, () => ({ results: rows.byMap })],
      [/strftime\('%Y-%m'/i, () => ({ results: rows.seasons })],
    ],
  });
  return { ...built, prevKey, rows };
}

test('GET /api/leaderboard?season=YYYY-MM filters every board to that month', async () => {
  const { env, calls, prevKey } = leaderboardEnv();
  const res = await worker.fetch(req(`/api/leaderboard?season=${prevKey}`, { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  const range = seasonRange(prevKey);
  const currentKey = seasonKey();
  const currentRange = seasonRange(currentKey);
  assert.deepEqual(data.season, {
    key: prevKey, label: seasonLabel(prevKey), isCurrent: false,
    startsAt: range.start, endsAt: range.end,
    current: { key: currentKey, label: currentRange.label, endsAt: currentRange.end },
  });
  assert.deepEqual(data.filters, { mode: null, map: null, season: prevKey });
  assert.deepEqual(data.top, [{ sub: 'dev:bob', name: 'Bob', missions: 3, escapes: 2, best_score: 7000, kills: 12, deaths: 4 }]);
  assert.deepEqual(data.allTimeTop, [{ name: 'Ace', missions: 20, escapes: 10, best_score: 99999, kills: 100, deaths: 40 }], 'all-time top is always returned');
  assert.deepEqual(data.awards, []);
  assert.deepEqual(data.runs, [{
    mode: 'coop', outcome: 'complete', score: 7000, duration: 210, created_at: 1700000000000,
    players: [{ callsign: 'Bob', escaped: 1 }], mapId: 'spire', winner: '', winnerTeam: -1, escapedPid: '',
  }]);
  assert.deepEqual(data.fastest, [{ mode: 'coop', duration: 210, mapId: 'spire', players: ['Bob'], created_at: 1700000000000 }]);
  assert.deepEqual(data.byMap.spire, { runs: 2, bestScore: 7000, fastest: 210 });
  assert.deepEqual(data.byMap.abyss, { runs: 0, bestScore: 0, fastest: null });
  assert.deepEqual(Object.keys(data.byMap).sort(), ['abyss', 'arena', 'circuit', 'spire', 'trench']);
  assert.deepEqual(data.seasons, [{ key: prevKey, label: seasonLabel(prevKey), name: 'Bob', score: 7000 }], 'only the last six months, top pilot per month');

  // Every period query is bound to the month range.
  const topQuery = allCalls(calls, /GROUP BY p\.user_sub ORDER BY best_score DESC, escapes DESC LIMIT 10/i)[0];
  assert.match(topQuery.sql, /r\.created_at >= \? AND r\.created_at < \?/);
  assert.deepEqual(topQuery.args, [range.start, range.end]);
  const runsQuery = allCalls(calls, /SELECT r\.mode, r\.outcome, r\.score, r\.duration, r\.players, r\.summary, r\.created_at FROM runs r/i)[0];
  assert.deepEqual(runsQuery.args, [range.start, range.end]);
  const fastQuery = allCalls(calls, /r\.outcome = 'complete' ORDER BY r\.duration ASC/i)[0];
  assert.deepEqual(fastQuery.args, [range.start, range.end]);
  const mapQuery = allCalls(calls, /json_extract\(r\.summary, '\$\.mapId'\) AS map, COUNT\(\*\) AS runs/i)[0];
  assert.deepEqual(mapQuery.args, [range.start, range.end]);
  const pastKeys = recentSeasonKeys(Date.now(), 6);
  const seasonQuery = allCalls(calls, /strftime\('%Y-%m'/i)[0];
  assert.deepEqual(seasonQuery.args, [seasonRange(pastKeys[pastKeys.length - 1]).start, currentRange.start]);
});

test('GET /api/leaderboard defaults to the current month and treats invalid seasons as current', async () => {
  const { env, calls } = leaderboardEnv();
  const currentKey = seasonKey();
  const range = seasonRange(currentKey);
  const data = await (await worker.fetch(req('/api/leaderboard', { user: 'alice' }), env)).json();
  assert.equal(data.season.key, currentKey);
  assert.equal(data.season.isCurrent, true);
  assert.equal(data.season.startsAt, range.start);
  assert.equal(data.season.endsAt, range.end);
  assert.equal(data.filters.season, currentKey);
  const topQuery = allCalls(calls, /GROUP BY p\.user_sub ORDER BY best_score DESC, escapes DESC LIMIT 10/i)[0];
  assert.deepEqual(topQuery.args, [range.start, range.end]);

  const bogus = await (await worker.fetch(req('/api/leaderboard?season=bogus', { user: 'alice' }), env)).json();
  assert.equal(bogus.season.key, currentKey);
  assert.equal(bogus.season.isCurrent, true);
  assert.equal(bogus.filters.season, currentKey);

  const d = new Date();
  const nextKey = seasonKey(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  const future = await (await worker.fetch(req(`/api/leaderboard?season=${nextKey}`, { user: 'alice' }), env)).json();
  assert.equal(future.season.key, currentKey, 'a future month falls back to the current season');
  assert.equal(future.season.isCurrent, true);
});

test('GET /api/leaderboard?season=all uses all-time top and keeps mode and map filters', async () => {
  const { env, calls } = leaderboardEnv();
  const data = await (await worker.fetch(req('/api/leaderboard?season=all&mode=coop&map=spire', { user: 'alice' }), env)).json();
  assert.deepEqual(data.season, {
    key: 'all', label: 'All time', isCurrent: false, startsAt: null, endsAt: null,
    current: { key: seasonKey(), label: seasonLabel(seasonKey()), endsAt: seasonRange(seasonKey()).end },
  });
  assert.deepEqual(data.filters, { mode: 'coop', map: 'spire', season: 'all' });
  const topQueries = allCalls(calls, /GROUP BY p\.user_sub ORDER BY best_score DESC, escapes DESC LIMIT 10/i);
  assert.equal(topQueries.length, 1, 'filtered all-time board comes from run_participants');
  assert.match(topQueries[0].sql, /r\.mode = \?/);
  assert.match(topQueries[0].sql, /json_extract\(r\.summary, '\$\.mapId'\) = \?/);
  assert.deepEqual(topQueries[0].args, ['coop', 'spire']);
  const runsQuery = allCalls(calls, /SELECT r\.mode, r\.outcome, r\.score, r\.duration, r\.players, r\.summary, r\.created_at FROM runs r/i)[0];
  assert.ok(!runsQuery.sql.includes('created_at >='), 'all-time has no date filter');
  assert.deepEqual(runsQuery.args, ['coop', 'spire']);
  const seasonQuery = allCalls(calls, /strftime\('%Y-%m'/i)[0];
  assert.deepEqual(seasonQuery.args.slice(0, 2), ['coop', 'spire']);

  // Unfiltered all-time uses the users table for both the board and all-time top.
  const plain = leaderboardEnv();
  const all = await (await worker.fetch(req('/api/leaderboard?season=all', { user: 'alice' }), plain.env)).json();
  assert.equal(all.season.key, 'all');
  assert.equal(allTimeCalls(plain.calls), 2, 'users table is read for top and allTimeTop');
  assert.equal(allCalls(plain.calls, /GROUP BY p\.user_sub ORDER BY best_score DESC, escapes DESC LIMIT 10/i).length, 0);
  assert.deepEqual(all.top, all.allTimeTop);
});

function allTimeCalls(calls) {
  return allCalls(calls, /SELECT name, missions, escapes, best_score, kills, deaths FROM users ORDER BY best_score DESC/i).length;
}

// ---------------------------------------------------------------------------
// Reports that link the target account, room and match
// ---------------------------------------------------------------------------
function reportsEnv({ count = 0 } = {}) {
  return makeEnv({
    first: [
      [/SELECT COUNT\(\*\) AS c FROM reports WHERE reporter_sub = \? AND created_at > \?/i, () => ({ c: count })],
      [/SELECT match_id FROM rooms WHERE code = \?/i, (args) => (args[0] === 'ABCD' ? { match_id: 2 } : null)],
    ],
    all: [
      [/SELECT user_sub, callsign FROM room_members WHERE room_code = \?/i, (args) => ({ results: args[0] === 'ABCD'
        ? [{ user_sub: 'dev:alice', callsign: 'Alice' }, { user_sub: 'dev:bob', callsign: 'Bobby' }, { user_sub: 'dev:carol', callsign: 'Carol' }]
        : [] })],
    ],
  });
}

test('POST /api/reports stores the target account id, room code and match id', async () => {
  const { env, calls } = reportsEnv();
  const res = await worker.fetch(post('/api/reports', 'alice', { target: 'bobby', reason: 'abuse', room: 'ABCD' }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, linked: true });
  const insert = runCalls(calls, /INSERT INTO reports \(reporter_sub, target_name, target_sub, reason, room_code, match_id, created_at\)/i);
  assert.equal(insert.length, 1);
  assert.deepEqual(insert[0].args.slice(0, 6), ['dev:alice', 'bobby', 'dev:bob', 'abuse', 'ABCD', 2]);
  assert.ok(runCalls(calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'reports_sent'));

  // Callsign no longer in the room: still saved, but not linked.
  const notFound = await worker.fetch(post('/api/reports', 'alice', { target: 'Zed', reason: 'spam', room: 'ABCD' }), env);
  assert.equal(notFound.status, 200);
  assert.deepEqual(await notFound.json(), { ok: true, linked: false });
  const second = runCalls(calls, /INSERT INTO reports/i)[1];
  assert.deepEqual(second.args.slice(0, 6), ['dev:alice', 'Zed', '', 'spam', 'ABCD', 2]);

  // Reporting yourself through your own callsign never links your account.
  const self = await worker.fetch(post('/api/reports', 'alice', { target: 'alice', reason: 'abuse', room: 'ABCD' }), env);
  assert.deepEqual(await self.json(), { ok: true, linked: false });
  assert.equal(runCalls(calls, /INSERT INTO reports/i)[2].args[2], '', 'self reports never store a target sub');

  // Unknown room code: the code is kept but nothing links and the match id is zero.
  const noRoom = await worker.fetch(post('/api/reports', 'alice', { target: 'bob', reason: 'other', room: 'NOPE' }), env);
  assert.deepEqual(await noRoom.json(), { ok: true, linked: false });
  const third = runCalls(calls, /INSERT INTO reports/i)[3];
  assert.deepEqual(third.args.slice(0, 6), ['dev:alice', 'bob', '', 'other', 'NOPE', 0]);
  // Missing or malformed room code: stored as empty, match id zero.
  const malformed = await worker.fetch(post('/api/reports', 'alice', { target: 'bob', reason: 'made-up', room: 'ZZ' }), env);
  assert.deepEqual(await malformed.json(), { ok: true, linked: false });
  assert.deepEqual(runCalls(calls, /INSERT INTO reports/i)[4].args.slice(0, 6), ['dev:alice', 'bob', '', 'other', '', 0], 'unknown reasons fall back to other');

  const blank = await worker.fetch(post('/api/reports', 'alice', { target: '   ' }), env);
  assert.equal(blank.status, 400);
  assert.deepEqual(await blank.json(), { error: 'bad_request' });
  const evil = await worker.fetch(req('/api/reports', { method: 'POST', user: 'alice', body: { target: 'bob' }, headers: { Origin: 'https://evil.example' } }), env);
  assert.equal(evil.status, 403);
});

test('POST /api/reports keeps its rate limit', async () => {
  const { env, calls } = reportsEnv({ count: 20 });
  const res = await worker.fetch(post('/api/reports', 'alice', { target: 'bobby', reason: 'abuse', room: 'ABCD' }), env);
  assert.equal(res.status, 429);
  assert.deepEqual(await res.json(), { error: 'rate_limited' });
  assert.equal(runCalls(calls, /INSERT INTO reports \(/i).length, 0);
});
