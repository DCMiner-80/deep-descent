// Worker routes: online pilot count and the solo quick-play fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import {
  makeEnv, req, post, runCalls, roomRow, captureRoomWrites,
} from './helpers/fake-d1.mjs';

const ROOM_COLUMNS = [
  'code', 'name', 'mode', 'difficulty', 'max_players', 'host_sub', 'status', 'seed', 'match_id', 'map',
  'is_private', 'kill_limit', 'round_minutes', 'bot_count', 'fill_bots', 'relays', 'auto_start', 'auto_rematch',
  'objective', 'boss', 'hazards', 'modifier', 'created_at', 'updated_at',
];
const insertRow = (calls) => {
  const insert = runCalls(calls, /INSERT INTO rooms \(/i)[0];
  assert.ok(insert, 'a room row was inserted');
  return Object.fromEntries(ROOM_COLUMNS.map((k, i) => [k, insert.args[i]]));
};

test('GET /api/rooms returns the open rooms and an online pilot count', async () => {
  const now = Date.now();
  const { env, calls } = makeEnv({
    first: [[/SELECT COUNT\(\*\) AS c FROM \(/i, () => ({ c: 5 })]],
    all: [[/FROM rooms r\s+WHERE r.status IN/i, () => ({
      results: [{
        code: 'WXYZ', name: "carol's Run", mode: 'coop', difficulty: 'pilot', map: 'abyss', max_players: 8,
        status: 'lobby', updated_at: now, member_count: 2, host_callsign: 'carol', mine: 0,
      }],
    })]],
  });
  const res = await worker.fetch(req('/api/rooms', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.online, 5);
  assert.equal(data.rooms.length, 1);
  assert.equal(data.rooms[0].code, 'WXYZ');
  assert.equal(data.rooms[0].members, 2);
  const countCall = calls.find((c) => c.kind === 'first' && /SELECT COUNT\(\*\) AS c FROM \(/i.test(c.sql));
  assert.ok(countCall, 'online count query ran');
  assert.match(countCall.sql, /FROM room_members WHERE last_seen > \?/);
  assert.match(countCall.sql, /FROM match_queue WHERE seen_at > \?/);
  assert.match(countCall.sql, /FROM users WHERE last_seen > \?/);
  assert.equal(countCall.args.length, 3);
  const tenMinAgo = now - 10 * 60 * 1000;
  assert.ok(Math.abs(countCall.args[0] - tenMinAgo) < 5000, 'rooms window is 10 minutes');
  assert.ok(Math.abs(countCall.args[2] - tenMinAgo) < 5000, 'users window is 10 minutes');
  assert.ok(Math.abs(countCall.args[1] - (now - 60000)) < 5000, 'queue window is 60 seconds');

  // No rows at all: the caller still counts, so online is at least 1.
  const empty = makeEnv();
  const res2 = await worker.fetch(req('/api/rooms', { user: 'alice' }), empty.env);
  assert.equal(res2.status, 200);
  assert.deepEqual(await res2.json(), { rooms: [], online: 1 });
});

test('GET /api/queue opens a solo room with 3 wingmen after 25 seconds without a partner', async () => {
  const now = Date.now();
  const cap = captureRoomWrites();
  const { env, calls } = makeEnv({
    first: [
      [/SELECT user_sub, callsign, joined_at, claimed_by FROM match_queue WHERE user_sub = \?/i, () => ({ user_sub: 'dev:alice', callsign: 'alice', joined_at: now - 26000 })],
      [/FROM room_members m JOIN rooms r ON r.code = m.room_code\s+WHERE m.user_sub = \? AND m.last_seen > \? AND r.status IN/i, () => null],
      [/FROM match_queue q\b/i, () => null],
      [/SELECT 1 AS ok FROM rooms WHERE code = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => cap.state.room],
    ],
    all: [[/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members WHERE room_code = \?/i, () => ({ results: cap.state.members })]],
    run: cap.run,
  });
  const res = await worker.fetch(req('/api/queue', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.opened, true);
  assert.equal(data.matched, false);
  assert.equal(data.solo, true);
  assert.equal(data.room.code, cap.state.room.code);
  assert.equal(data.room.fillBots, true);
  assert.equal(data.room.botCount, 3);
  assert.equal(data.room.maxPlayers, 4, 'three empty slots stay open for the wingmen');
  assert.equal(data.room.crew, 4, '1 pilot + 3 wingmen in the lobby');
  const row = insertRow(calls);
  assert.equal(row.mode, 'coop');
  assert.equal(row.map, 'abyss');
  assert.equal(row.host_sub, 'dev:alice');
  assert.equal(row.max_players, 4);
  assert.equal(row.bot_count, 3);
  assert.equal(row.fill_bots, 1);
  assert.equal(row.is_private, 0);
  assert.deepEqual(runCalls(calls, /DELETE FROM match_queue WHERE user_sub IN \(\?\)/i)[0].args, ['dev:alice']);
});

test('GET /api/queue keeps waiting before 25 seconds when no partner is present', async () => {
  const now = Date.now();
  const { env, calls } = makeEnv({
    first: [
      [/SELECT user_sub, callsign, joined_at, claimed_by FROM match_queue WHERE user_sub = \?/i, () => ({ user_sub: 'dev:alice', callsign: 'alice', joined_at: now - 24000 })],
      [/FROM room_members m JOIN rooms r ON r.code = m.room_code\s+WHERE m.user_sub = \? AND m.last_seen > \? AND r.status IN/i, () => null],
      [/FROM match_queue q\b/i, () => null],
      [/SELECT COUNT\(\*\) AS c FROM match_queue WHERE seen_at > \?/i, () => ({ c: 1 })],
    ],
  });
  const res = await worker.fetch(req('/api/queue', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.waiting, true);
  assert.equal(data.since, now - 24000);
  assert.equal(data.opened, undefined);
  assert.equal('solo' in data, false);
  assert.equal(runCalls(calls, /INSERT INTO rooms \(/i).length, 0, 'no room opens before the wait ends');
});

test('GET /api/queue still pairs two waiting pilots into a room without wingmen', async () => {
  const now = Date.now();
  const cap = captureRoomWrites();
  const { env, calls } = makeEnv({
    first: [
      [/SELECT user_sub, callsign, joined_at, claimed_by FROM match_queue WHERE user_sub = \?/i, () => ({ user_sub: 'dev:alice', callsign: 'alice', joined_at: now - 2000 })],
      [/FROM room_members m JOIN rooms r ON r.code = m.room_code\s+WHERE m.user_sub = \? AND m.last_seen > \? AND r.status IN/i, () => null],
      [/FROM match_queue q\b/i, () => ({ user_sub: 'dev:bob', callsign: 'bob', joined_at: now - 9000 })],
      [/SELECT 1 AS ok FROM rooms WHERE code = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => cap.state.room],
    ],
    all: [[/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members WHERE room_code = \?/i, () => ({ results: cap.state.members })]],
    run: cap.run,
  });
  const res = await worker.fetch(req('/api/queue', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.opened, true);
  assert.equal(data.matched, true);
  assert.equal('solo' in data, false, 'matched pairs are not solo');
  assert.equal(data.room.crew, 2);
  const row = insertRow(calls);
  assert.equal(row.max_players, 8, 'paired rooms keep all pilot slots');
  assert.equal(row.bot_count, 0, 'paired rooms start without wingmen');
  assert.equal(row.fill_bots, 0);
});

test('POST /api/queue/join into an open room does not mark the pilot solo', async () => {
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
      [/FROM rooms r\s+WHERE r.status IN/i, () => ({
        results: [{ code: 'WXYZ', name: "carol's Run", mode: 'coop', difficulty: 'pilot', map: 'abyss', max_players: 8, status: 'lobby', updated_at: now, member_count: 1, host_callsign: 'carol', mine: 0 }],
      })],
      [/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members WHERE room_code = \?/i, () => ({
        results: [
          { user_sub: 'dev:carol', callsign: 'carol', joined_at: now - 1000, last_seen: now, team: 0, ready: 0 },
          { user_sub: 'dev:alice', callsign: 'Ace', joined_at: now, last_seen: now, team: 0, ready: 0 },
        ],
      })],
    ],
  });
  const res = await worker.fetch(post('/api/queue/join', 'alice', { callsign: 'Ace' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.joined, true);
  assert.equal(data.room.code, 'WXYZ');
  assert.equal('solo' in data, false);
  assert.equal(runCalls(calls, /INSERT INTO rooms \(/i).length, 0, 'no new room is opened');
});

test('POST /api/party/queue rooms are not marked solo and keep wingmen off', async () => {
  const cap = captureRoomWrites();
  const party = { code: 'ABC234', leader_sub: 'dev:alice', room_code: '' };
  const members = [
    { user_sub: 'dev:alice', name: 'alice', callsign: 'alice', joined_at: 1 },
    { user_sub: 'dev:bob', name: 'bob', callsign: 'bob', joined_at: 2 },
  ];
  const { env, calls } = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT p.code FROM parties p JOIN party_members m/i, () => ({ code: 'ABC234' })],
      [/SELECT code, leader_sub, room_code FROM parties WHERE code = \?$/i, () => party],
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
  assert.equal('solo' in data, false, 'party rooms never get the solo flag');
  const row = insertRow(calls);
  assert.equal(row.bot_count, 0, 'party rooms keep wingmen off');
  assert.equal(row.fill_bots, 0);
  assert.equal(row.max_players, 8);
  assert.equal(data.room.fillBots, false);
  assert.ok(!runCalls(calls, /INSERT INTO rooms \(/i).some((c) => c.args[13] === 3), 'no wingmen in party rooms');
});
