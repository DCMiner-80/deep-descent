// Worker routes: room modifiers/crew view, admin suspends and enforcement, finish/confirm awards.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { runXp, crewScale, mineNightXp } from '../src/shared/features.js';
import {
  ORIGIN, makeEnv, req, post, postForm, runCalls, allCalls, firstCalls, roomRow, memberRow,
} from './helpers/fake-d1.mjs';

// ---------------------------------------------------------------------------
// Room create / settings: modifiers, wingmen and fill bots
// ---------------------------------------------------------------------------
test('POST /api/rooms validates coop wingmen, PvP bots, fill bots and modifiers', async () => {
  const inserts = [];
  const { env, calls } = makeEnv({
    run: [[/INSERT INTO rooms \(code, name, mode/i, (args) => { inserts.push(args); return { meta: { changes: 1 } }; }]],
  });
  // Column order: code, name, mode, difficulty, max_players, host_sub, status, seed, match_id, map, is_private,
  // kill_limit, round_minutes, bot_count, fill_bots, relays, auto_start, auto_rematch, objective, boss, hazards, modifier, created_at, updated_at
  const coop = await worker.fetch(post('/api/rooms', 'alice', { mode: 'coop', map: 'spire', botCount: 9, fillBots: true, modifier: 'meltdown', objective: 'blackbox' }), env);
  assert.equal(coop.status, 201);
  assert.equal(inserts.length, 1);
  let a = inserts[0];
  assert.equal(a[2], 'coop');
  assert.equal(a[5], 'dev:alice');
  assert.equal(a[9], 'spire', 'Cinder Spire can be selected');
  assert.equal(a[13], 4, 'coop bots are wingmen capped at four');
  assert.equal(a[14], 1, 'fill bots is allowed in coop');
  assert.equal(a[18], 'blackbox');
  assert.equal(a[21], 'meltdown', 'meltdown is allowed in coop');

  const pvp = await worker.fetch(post('/api/rooms', 'alice', { mode: 'anarchy', map: 'spire', botCount: 9, fillBots: 'on', modifier: 'meltdown' }), env);
  assert.equal(pvp.status, 201);
  a = inserts[1];
  assert.equal(a[2], 'anarchy');
  assert.equal(a[9], 'spire');
  assert.equal(a[13], 6, 'PvP bots are capped at six');
  assert.equal(a[14], 1);
  assert.equal(a[19], 0, 'boss is coop only');
  assert.equal(a[21], 'none', 'meltdown is dropped outside Mine Run');

  const shield = await worker.fetch(post('/api/rooms', 'alice', { mode: 'team', modifier: 'shield', map: 'spire', botCount: 2 }), env);
  assert.equal(shield.status, 201);
  a = inserts[2];
  assert.equal(a[2], 'team');
  assert.equal(a[13], 2);
  assert.equal(a[14], 0);
  assert.equal(a[21], 'shield');

  const bogus = await worker.fetch(post('/api/rooms', 'alice', { mode: 'nope', modifier: 'storm', map: 'atlantis', botCount: -4 }), env);
  assert.equal(bogus.status, 201);
  a = inserts[3];
  assert.equal(a[2], 'coop', 'unknown mode falls back to coop');
  assert.equal(a[9], 'abyss');
  assert.equal(a[13], 0);
  assert.equal(a[21], 'none');
  assert.ok(runCalls(calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'rooms_created'));
  assert.ok(runCalls(calls, /DELETE FROM match_queue WHERE user_sub = \?/i).some((c) => c.args[0] === 'dev:alice'), 'creating a room leaves the queue');

  const evil = await worker.fetch(req('/api/rooms', { method: 'POST', user: 'alice', body: { mode: 'coop' }, headers: { Origin: 'https://evil.example' } }), env);
  assert.equal(evil.status, 403);
  const anon = await worker.fetch(req('/api/rooms', { method: 'POST', body: { mode: 'coop' }, headers: { Origin: ORIGIN } }), env);
  assert.equal(anon.status, 401);
});

test('POST /api/rooms/:code/settings validates coop and PvP modifier and bot fields', async () => {
  const updates = [];
  const room = roomRow({ code: 'ABCD', host_sub: 'dev:alice', mode: 'coop', bot_count: 2, fill_bots: 0, modifier: 'none' });
  const { env } = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => room],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => memberRow({ user_sub: 'dev:alice', callsign: 'Alice' })],
      [/SELECT COUNT\(\*\) AS c FROM room_members WHERE room_code = \?/i, () => ({ c: 1 })],
    ],
    run: [[/UPDATE rooms SET mode = \?, difficulty = \?/i, (args) => { updates.push(args); return { meta: { changes: 1 } }; }]],
  });
  // UPDATE binds: mode, difficulty, map, max_players, is_private, kill_limit, round_minutes, bot_count, fill_bots,
  // relays, auto_start, auto_rematch, objective, boss, hazards, modifier, updated_at, code
  const coop = await worker.fetch(post('/api/rooms/ABCD/settings', 'alice', { mode: 'coop', botCount: 7, fillBots: true, modifier: 'hazard' }), env);
  assert.equal(coop.status, 200);
  assert.equal(updates.length, 1);
  assert.equal(updates[0][0], 'coop');
  assert.equal(updates[0][7], 4, 'coop wingmen clamp to four');
  assert.equal(updates[0][8], 1, 'fill bots can be saved in coop');
  assert.equal(updates[0][15], 'hazard');
  assert.equal(updates[0][17], 'ABCD');

  const pvp = await worker.fetch(post('/api/rooms/ABCD/settings', 'alice', { mode: 'anarchy', botCount: 5, fillBots: true, modifier: 'meltdown' }), env);
  assert.equal(pvp.status, 200);
  assert.equal(updates[1][0], 'anarchy');
  assert.equal(updates[1][7], 5);
  assert.equal(updates[1][8], 1);
  assert.equal(updates[1][15], 'none', 'meltdown drops to none in PvP settings');
  assert.equal(updates[1][13], 0, 'boss is forced off outside coop');

  // Omitted fields keep the stored room values.
  const keep = await worker.fetch(post('/api/rooms/ABCD/settings', 'alice', { modifier: 'shield' }), env);
  assert.equal(keep.status, 200);
  assert.equal(updates[2][0], 'coop', 'stored mode kept');
  assert.equal(updates[2][7], 2, 'stored bot count kept');
  assert.equal(updates[2][15], 'shield');

  const bogus = await worker.fetch(post('/api/rooms/ABCD/settings', 'alice', { modifier: 'storm', map: 'nowhere' }), env);
  assert.equal(bogus.status, 200);
  assert.equal(updates[3][2], 'abyss', 'bad map falls back for the room mode');
  assert.equal(updates[3][15], 'none');

  const evil = await worker.fetch(req('/api/rooms/ABCD/settings', { method: 'POST', user: 'alice', body: { modifier: 'hazard' }, headers: { Origin: 'https://evil.example' } }), env);
  assert.equal(evil.status, 403);

  // A member who is not the host (and the host is still online) cannot change settings.
  const notHost = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomRow({ code: 'ABCD', host_sub: 'dev:carol' })],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => memberRow({ user_sub: 'dev:alice', callsign: 'Alice' })],
      [/SELECT last_seen FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => ({ last_seen: Date.now() })],
      [/SELECT COUNT\(\*\) AS c FROM room_members WHERE room_code = \?/i, () => ({ c: 2 })],
    ],
  });
  const denied = await worker.fetch(post('/api/rooms/ABCD/settings', 'alice', { modifier: 'hazard' }), notHost.env);
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: 'not_host' });
  assert.equal(runCalls(notHost.calls, /UPDATE rooms SET mode = \?/i).length, 0);
});

test('roomView reports modifier, launched bots and the crew size used at launch', async () => {
  const now = Date.now();
  const view = async (room, members) => {
    const { env } = makeEnv({
      first: [
        [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
        [/SELECT \* FROM rooms WHERE code = \?/i, () => room],
        [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => members.find((m) => m.user_sub === 'dev:alice') || memberRow()],
      ],
      all: [[/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members WHERE room_code = \? ORDER BY joined_at ASC, user_sub ASC/i, () => ({ results: members })]],
    });
    const res = await worker.fetch(req('/api/rooms/ABCD', { user: 'alice' }), env);
    assert.equal(res.status, 200);
    return (await res.json()).room;
  };
  const active = (sub, name) => ({ user_sub: sub, callsign: name, joined_at: now - 5000, last_seen: now, team: 0, ready: 0 });

  // Live coop match: drop-in pilots get the launch crew and launched wingmen.
  const live = await view(roomRow({ status: 'playing', match_id: 1, launch_crew: 5, launch_bots: 4, fill_bots: 1, bot_count: 0, modifier: 'hazard' }), [active('dev:alice', 'Alice'), active('dev:bob', 'Bob'), active('dev:carol', 'Carol')]);
  assert.equal(live.crew, 5, 'crew stays at the launch value even after pilots drop');
  assert.equal(live.botCount, 4);
  assert.equal(live.modifier, 'hazard');
  assert.equal(live.members.length, 3);

  // Live match from before crew was stored: falls back to active pilots plus wingmen.
  const legacyLive = await view(roomRow({ status: 'playing', match_id: 1, launch_crew: 0, launch_bots: 0, fill_bots: 0, bot_count: 2 }), [active('dev:alice', 'Alice'), active('dev:bob', 'Bob')]);
  assert.equal(legacyLive.crew, 4, 'two pilots plus two wingmen');
  const liveFillView = await view(roomRow({ status: 'playing', match_id: 1, launch_crew: 0, launch_bots: 3, fill_bots: 1, bot_count: 0 }), [active('dev:alice', 'Alice'), active('dev:bob', 'Bob')]);
  assert.equal(liveFillView.botCount, 3, 'the launched wingman count is reported');
  assert.ok(liveFillView.crew >= 4 && liveFillView.crew <= 8);

  // Lobby previews.
  assert.equal((await view(roomRow({ status: 'lobby', bot_count: 2 }), [active('dev:alice', 'Alice'), active('dev:bob', 'Bob')])).crew, 4);
  assert.equal((await view(roomRow({ status: 'lobby', bot_count: 0, fill_bots: 1, max_players: 8 }), [active('dev:alice', 'Alice'), active('dev:bob', 'Bob')])).crew, 6, 'fill preview: two pilots plus four wingmen');
  const staleCrew = await view(roomRow({ status: 'lobby', bot_count: 0 }), [active('dev:alice', 'Alice'), { ...active('dev:bob', 'Bob'), last_seen: now - 50 * 60 * 1000 }]);
  assert.equal(staleCrew.crew, 1, 'stale crew rows do not count');
  const clamped = await view(roomRow({ status: 'lobby', bot_count: 9 }), [active('dev:alice', 'Alice')]);
  assert.equal(clamped.crew, 5, 'one pilot plus four wingmen');
  assert.equal(clamped.botCount, 4);
  const crowd = Array.from({ length: 12 }, (_, i) => active(`dev:p${i}`, `P${i}`));
  assert.equal((await view(roomRow({ status: 'lobby', bot_count: 0 }), crowd)).crew, 8, 'crew is capped at eight');
  const pvp = await view(roomRow({ status: 'lobby', mode: 'anarchy', map: 'arena', bot_count: 3 }), [active('dev:alice', 'Alice'), active('dev:bob', 'Bob')]);
  assert.equal(pvp.crew, 1, 'PvP never scales');
  assert.equal(pvp.botCount, 3);
  assert.equal(pvp.modifier, 'none');
  assert.ok(Math.abs(crewScale(8).reactor - 3.45) < 1e-9);
});

// ---------------------------------------------------------------------------
// Admin suspends and enforcement
// ---------------------------------------------------------------------------
function suspendEnv({ user = {}, rooms = [], changes = 1 } = {}) {
  const updates = [];
  const actions = [];
  const built = makeEnv({
    adminSubs: 'dev:alice',
    first: [[/SELECT sub FROM users WHERE sub = \?/i, () => user]],
    all: [[/SELECT room_code FROM room_members WHERE user_sub = \?/i, () => ({ results: rooms })]],
    run: [
      [/UPDATE users SET suspended_until = \?, suspend_reason = \? WHERE sub = \?/i, (args) => { updates.push(args); return { meta: { changes } }; }],
      [/INSERT INTO account_actions/i, (args) => { actions.push(args); return { meta: { changes: 1 } }; }],
    ],
  });
  return { ...built, updates, actions };
}

test('POST /admin/users/:sub/suspend sets time limits, writes an audit row and removes the pilot from rooms', async () => {
  const target = { sub: 'dev:bob' };
  const before = Date.now();
  const { env, calls, updates, actions } = suspendEnv({ user: target, rooms: [{ room_code: 'ABCD' }] });
  const res = await worker.fetch(postForm('/admin/users/dev%3Abob/suspend', 'alice', 'hours=24&reason=cheating+in+arena'), env);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('Location'), '/admin/reports');
  assert.equal(updates.length, 1);
  const until = updates[0][0];
  assert.ok(until >= before + 24 * 3600000 && until <= Date.now() + 24 * 3600000, 'until is now plus 24 hours');
  assert.equal(updates[0][1], 'cheating in arena');
  assert.equal(updates[0][2], 'dev:bob');
  assert.equal(actions.length, 1);
  assert.deepEqual(actions[0].slice(0, 4), ['dev:bob', 'dev:alice', 'suspend', 'cheating in arena']);
  assert.equal(actions[0][4], until);
  assert.ok(Math.abs(actions[0][5] - Date.now()) < 5000);
  assert.ok(runCalls(calls, /DELETE FROM room_members WHERE room_code = \? AND user_sub = \?/i).some((c) => c.args[0] === 'ABCD' && c.args[1] === 'dev:bob'));
  assert.ok(runCalls(calls, /DELETE FROM match_queue WHERE user_sub = \?/i).some((c) => c.args[0] === 'dev:bob'));
  assert.ok(runCalls(calls, /DELETE FROM room_invites WHERE from_sub = \? OR to_sub = \?/i).some((c) => c.args[0] === 'dev:bob' && c.args[1] === 'dev:bob'));
  const metrics = runCalls(calls, /INSERT INTO metrics/i).map((c) => c.args[0]);
  assert.ok(metrics.includes('suspensions'));

  // Every allowed duration is accepted.
  for (const hours of [1, 24, 168, 720]) {
    const one = suspendEnv({ user: target });
    const r = await worker.fetch(postForm('/admin/users/dev%3Abob/suspend', 'alice', `hours=${hours}`), one.env);
    assert.equal(r.status, 303, `hours ${hours}`);
    const hrs = (one.updates[0][0] - Date.now()) / 3600000;
    assert.ok(Math.abs(hrs - hours) < 0.01, `until matches ${hours} hours`);
  }
});

test('suspend reason is cleaned and truncated and lifting clears the suspension without kicking rooms', async () => {
  const dirty = suspendEnv({ user: { sub: 'dev:bob' } });
  const long = 'x'.repeat(200);
  const r1 = await worker.fetch(postForm('/admin/users/dev%3Abob/suspend', 'alice', `hours=1&reason=${encodeURIComponent(`<b>rude\u0007</b>${long}`)}`), dirty.env);
  assert.equal(r1.status, 303);
  const reason = dirty.updates[0][1];
  assert.ok(!reason.includes('<') && !reason.includes('>') && !reason.includes('\u0007'), 'markup and control characters are stripped');
  assert.equal(reason.length, 120, 'reason is capped at 120 characters');
  assert.ok(reason.startsWith('brude/b'));

  const lift = suspendEnv({ user: { sub: 'dev:bob' }, rooms: [{ room_code: 'ABCD' }] });
  const r2 = await worker.fetch(postForm('/admin/users/dev%3Abob/suspend', 'alice', 'hours=0&reason='), lift.env);
  assert.equal(r2.status, 303);
  assert.deepEqual(lift.updates[0], [0, '', 'dev:bob']);
  assert.deepEqual(lift.actions[0].slice(0, 4), ['dev:bob', 'dev:alice', 'unsuspend', '']);
  assert.equal(lift.actions[0][4], 0);
  assert.equal(runCalls(lift.calls, /DELETE FROM room_members/i).length, 0, 'lifting does not kick anyone');
  assert.equal(runCalls(lift.calls, /DELETE FROM match_queue/i).length, 0);
  assert.ok(runCalls(lift.calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'suspension_lifts'));
});

test('POST /admin/users/:sub/suspend validates admin, origin, form, duration and account', async () => {
  const okUser = { sub: 'dev:bob' };
  // Non-admin and signed-out callers.
  const plain = suspendEnv({ user: okUser });
  const bob = await worker.fetch(postForm('/admin/users/dev%3Abob/suspend', 'bob', 'hours=24'), plain.env);
  assert.equal(bob.status, 403);
  const anon = await worker.fetch(postForm('/admin/users/dev%3Abob/suspend', '', 'hours=24'), plain.env);
  assert.equal(anon.status, 401);

  const evil = await worker.fetch(postForm('/admin/users/dev%3Abob/suspend', 'alice', 'hours=24', { Origin: 'https://evil.example' }), plain.env);
  assert.equal(evil.status, 403);
  const json = await worker.fetch(req('/admin/users/dev%3Abob/suspend', { method: 'POST', user: 'alice', body: { hours: 24 }, headers: { Origin: ORIGIN } }), plain.env);
  assert.equal(json.status, 400);
  const huge = await worker.fetch(postForm('/admin/users/dev%3Abob/suspend', 'alice', `hours=24&reason=${'a'.repeat(2100)}`), plain.env);
  assert.equal(huge.status, 400);
  for (const bad of ['12', '-1', '9999', 'one day', '1.5']) {
    const r = await worker.fetch(postForm('/admin/users/dev%3Abob/suspend', 'alice', `hours=${bad}`), plain.env);
    assert.equal(r.status, 400, `hours=${bad}`);
  }
  assert.equal(plain.updates.length, 0, 'rejected requests never update an account');

  const missing = suspendEnv({ user: null });
  const r404 = await worker.fetch(postForm('/admin/users/dev%3Aghost/suspend', 'alice', 'hours=24'), missing.env);
  assert.equal(r404.status, 404);
  assert.equal(missing.updates.length, 0);
  assert.equal(missing.actions.length, 0);

  const raced = suspendEnv({ user: okUser, changes: 0 });
  const rRaced = await worker.fetch(postForm('/admin/users/dev%3Abob/suspend', 'alice', 'hours=24'), raced.env);
  assert.equal(rRaced.status, 404);
  assert.equal(raced.actions.length, 0, 'no audit row when no account changed');
});

test('suspended accounts get 403 suspended with the end time on online routes', async () => {
  const until = Date.now() + 3600000;
  const envFor = () => makeEnv({ first: [[/SELECT suspended_until FROM users WHERE sub = \?/i, () => ({ suspended_until: until })]] });
  const cases = [
    ['POST', '/api/rooms', { mode: 'coop' }],
    ['POST', '/api/rooms/ABCD/join', {}],
    ['POST', '/api/rooms/ABCD/start', {}],
    ['POST', '/api/queue/join', {}],
    ['POST', '/api/daily/start', {}],
    ['POST', '/api/realtime/ticket', { room: 'room:ABCD' }],
    ['GET', '/api/rooms/ABCD', undefined],
    ['POST', '/api/rooms/ABCD/finish', { matchId: 1 }],
  ];
  for (const [method, path, body] of cases) {
    const { env, calls } = envFor();
    const res = await worker.fetch(req(path, { method, user: 'alice', body, headers: method === 'GET' ? {} : { Origin: ORIGIN } }), env);
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.deepEqual(await res.json(), { error: 'suspended', until }, `${method} ${path}`);
    if (path === '/api/rooms') assert.equal(runCalls(calls, /INSERT INTO rooms \(/i).length, 0, 'suspended pilot cannot create a room');
    if (path === '/api/rooms/ABCD/join') assert.equal(runCalls(calls, /INSERT INTO room_members/i).length, 0, 'suspended pilot cannot join');
    if (path === '/api/queue/join') assert.equal(runCalls(calls, /INSERT INTO match_queue/i).length, 0, 'suspended pilot cannot queue');
  }

  // An expired suspension is ignored.
  const past = makeEnv({ first: [[/SELECT suspended_until FROM users WHERE sub = \?/i, () => ({ suspended_until: Date.now() - 1000 })]] });
  const res = await worker.fetch(req('/api/rooms/ABCD', { user: 'alice' }), past.env);
  assert.equal(res.status, 404, 'expired suspensions fall through to the normal room lookup');
  assert.deepEqual(await res.json(), { error: 'room_not_found' });
});

// ---------------------------------------------------------------------------
// Per-pilot result confirmation and award fallback
// ---------------------------------------------------------------------------
const PLAYERS = [
  { callsign: 'Alice', pid: 'a', team: 0, score: 5000, kills: 1, deaths: 0, escaped: true },
  { callsign: 'Bob', pid: 'b', team: 0, score: 9000, kills: 6, deaths: 1, escaped: true },
];
const FINISH_BODY = { matchId: 1, outcome: 'complete', duration: 180, mapId: 'trench', detail: 'a', escapedPid: 'a', winner: '', players: PLAYERS };
// A valid replay that agrees with PLAYERS: Alice 1 kill / 0 deaths, Bob 6 kills / 1 death, both escape.
const MATCH_REPLAY = {
  v: 1, mapId: 'trench', mode: 'coop', dur: 180,
  players: [{ name: 'Alice' }, { name: 'Bob' }],
  samples: [],
  events: [
    { t: 10, kind: 'kill', by: 'Alice' },
    ...Array.from({ length: 6 }, (_, i) => ({ t: 20 + i * 5, kind: 'kill', by: 'Bob' })),
    { t: 35, kind: 'death', target: 'Bob' },
    { t: 170, kind: 'escape', by: 'Alice' },
    { t: 175, kind: 'escape', by: 'Bob' },
  ],
};

function finishEnv({ room = {}, members, confirmations = [], runSummary = null, runId = 77, changes = 1, storedReplay = JSON.stringify(MATCH_REPLAY) } = {}) {
  const roomObj = roomRow({ status: 'playing', match_id: 1, started_at: Date.now() - 200000, ...room });
  const memberList = members || [{ user_sub: 'dev:alice', callsign: 'Alice' }, { user_sub: 'dev:bob', callsign: 'Bob' }];
  return makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomObj],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => memberList.find((m) => m.user_sub === 'dev:alice') || memberRow({ callsign: 'Alice' })],
      [/SELECT xp FROM users WHERE sub = \?/i, () => ({ xp: 0 })],
      [/SELECT summary FROM runs WHERE room_code = \? AND match_id = \?/i, () => (runSummary ? { summary: JSON.stringify(runSummary) } : null)],
      [/SELECT payload FROM match_replays WHERE room_code = \? AND match_id = \?/i, () => (storedReplay ? { payload: storedReplay } : null)],
    ],
    all: [
      [/SELECT user_sub, callsign FROM room_members WHERE room_code = \?/i, () => ({ results: memberList })],
      [/SELECT user_sub, score, kills, deaths, escaped FROM result_confirmations WHERE room_code = \? AND match_id = \?/i, () => ({ results: confirmations })],
    ],
    run: [
      [/UPDATE rooms SET status = 'finished'/i, () => ({ meta: { changes } })],
      [/INSERT INTO runs \(/i, () => ({ meta: { changes: 1, last_row_id: runId } })],
    ],
  });
}

test('POST finish awards the finisher now and leaves unconfirmed crew members for later', async () => {
  const { env, calls } = finishEnv();
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', FINISH_BODY), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  const aliceXp = mineNightXp(runXp({ mode: 'coop', difficulty: 'pilot', outcome: 'complete', score: 5000, kills: 1, escaped: true, won: true, duration: 180 }), Date.now());
  assert.equal(data.ok, true);
  assert.equal(data.duplicate, undefined);
  assert.equal(data.xpGained, aliceXp);
  assert.equal(data.summary.matchId, 1);
  assert.equal(data.summary.mode, 'coop');
  assert.equal(data.summary.mapId, 'trench');
  assert.equal(data.summary.score, 9000, 'summary score is the top pilot score');
  assert.equal(data.summary.duration, 180);
  assert.equal(data.summary.escapedPid, 'a');
  assert.equal(data.summary.detail, 'a');
  assert.equal(data.summary.modifier, 'none');
  assert.deepEqual(data.summary.players.map((p) => [p.callsign, p.won, p.escaped]), [['Alice', 1, 1], ['Bob', 1, 1]]);

  const parts = runCalls(calls, /INSERT INTO run_participants/i);
  assert.equal(parts.length, 1, 'only the finisher is logged right away');
  assert.deepEqual(parts[0].args.slice(0, 12), [77, 'dev:alice', 'Alice', 'coop', 'trench', 'complete', 5000, 1, 0, 1, 1, 180]);
  const userRows = runCalls(calls, /INSERT INTO users \(sub, name, created_at, last_seen, missions/i);
  assert.equal(userRows.length, 1);
  assert.equal(userRows[0].args[0], 'dev:alice');
  assert.equal(userRows[0].args[8], aliceXp, 'finisher XP');
  assert.ok(!userRows.some((c) => c.args[0] === 'dev:bob'), 'Bob has no confirmation yet');
  assert.ok(runCalls(calls, /INSERT INTO metrics/i).some((c) => c.args[0] === 'rooms_finished'));
  const runInsert = runCalls(calls, /INSERT INTO runs \(/i)[0];
  assert.equal(JSON.parse(runInsert.args[9]).modifier, 'none');
});

test('POST finish pays confirmed crew members with stats clamped to their own confirmation', async () => {
  const { env, calls } = finishEnv({ confirmations: [{ user_sub: 'dev:bob', score: 3000, kills: 9, deaths: 0, escaped: 1 }] });
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', FINISH_BODY), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  const aliceXp = mineNightXp(runXp({ mode: 'coop', difficulty: 'pilot', outcome: 'complete', score: 5000, kills: 1, escaped: true, won: true, duration: 180 }), Date.now());
  assert.equal(data.xpGained, aliceXp, 'response XP is still the finisher own award');
  const parts = runCalls(calls, /INSERT INTO run_participants/i);
  assert.equal(parts.length, 2);
  const bobPart = parts.find((c) => c.args[1] === 'dev:bob');
  assert.ok(bobPart, 'confirmed teammate is logged with the finisher');
  // Reported Bob: score 9000, kills 6, deaths 1, escaped 1. Confirmation: score 3000, kills 9, deaths 0, escaped 1.
  assert.deepEqual(bobPart.args.slice(0, 12), [77, 'dev:bob', 'Bob', 'coop', 'trench', 'complete', 3000, 6, 0, 1, 1, 180], 'score and deaths take the lower value, kills cannot be raised');
  const bobXp = mineNightXp(runXp({ mode: 'coop', difficulty: 'pilot', outcome: 'complete', score: 3000, kills: 6, escaped: true, won: true, duration: 180 }), Date.now());
  const bobUser = runCalls(calls, /INSERT INTO users \(sub, name, created_at, last_seen, missions/i).find((c) => c.args[0] === 'dev:bob');
  assert.ok(bobUser);
  assert.equal(bobUser.args[5], 3000);
  assert.equal(bobUser.args[6], 6);
  assert.equal(bobUser.args[7], 0);
  assert.equal(bobUser.args[8], bobXp);
  assert.equal(bobPart.args[6], 3000);
});

test('duplicate finish returns the stored summary without awarding again', async () => {
  const { env, calls } = finishEnv({ room: { status: 'finished', match_id: 1 }, runSummary: { matchId: 1, score: 9000, players: PLAYERS } });
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', FINISH_BODY), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.duplicate, true);
  assert.equal(data.summary.score, 9000);
  assert.equal(runCalls(calls, /INSERT INTO runs \(/i).length, 0);
  assert.equal(runCalls(calls, /INSERT INTO run_participants/i).length, 0);
  assert.equal(runCalls(calls, /INSERT INTO users \(sub, name/i).length, 0);
});

test('finish rejects PvP results where kills exceed deaths', async () => {
  const { env, calls } = finishEnv({ room: { mode: 'anarchy', map: 'arena', started_at: Date.now() - 250000 } });
  const body = {
    matchId: 1, outcome: 'anarchy', duration: 240, winner: 'a',
    players: [
      { callsign: 'Alice', pid: 'a', team: 0, kills: 15, deaths: 3, score: 4200 },
      { callsign: 'Bob', pid: 'b', team: 0, kills: 9, deaths: 4, score: 2100 },
    ],
  };
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', body), env);
  assert.equal(res.status, 422);
  assert.deepEqual(await res.json(), { error: 'invalid_result', reason: 'kills_exceed_deaths' });
  assert.equal(runCalls(calls, /INSERT INTO runs \(/i).length, 0);
  assert.equal(runCalls(calls, /INSERT INTO run_participants/i).length, 0);
  assert.equal(runCalls(calls, /UPDATE rooms SET status = 'finished'/i).length, 0);
});

function confirmEnv({ room = {}, member, stored, existing = null, run }) {
  const inserts = [];
  const roomObj = roomRow({ status: 'finished', match_id: 2, updated_at: Date.now(), ...room });
  const memberObj = member || memberRow({ user_sub: 'dev:alice', callsign: 'Alice' });
  const built = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomObj],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => memberObj],
      [/SELECT \* FROM runs WHERE room_code = \? AND match_id = \? ORDER BY id DESC LIMIT 1/i, () => run],
      [/SELECT id FROM run_participants WHERE run_id = \? AND user_sub = \?/i, () => existing],
      [/SELECT score, kills, deaths, escaped FROM result_confirmations WHERE room_code = \? AND match_id = \? AND user_sub = \?/i, () => stored],
      [/SELECT xp FROM users WHERE sub = \?/i, () => ({ xp: 500 })],
    ],
    run: [[/INSERT OR IGNORE INTO result_confirmations/i, (args) => { inserts.push(args); return { meta: { changes: 1 } }; }]],
  });
  return { ...built, inserts };
}

const CONFIRM_RUN = {
  id: 42, room_code: 'ABCD', match_id: 2, outcome: 'complete', duration: 200,
  players: JSON.stringify([
    { callsign: 'Bob', pid: 'b', team: 0, score: 9000, kills: 10, deaths: 1, escaped: 1, won: 1 },
    { callsign: 'Alice', pid: 'a', team: 0, score: 5000, kills: 6, deaths: 2, escaped: 1, won: 1 },
  ]),
  summary: JSON.stringify({ mapId: 'abyss', outcome: 'complete', winner: '', winnerTeam: -1 }),
  created_at: Date.now(),
};

test('POST /api/rooms/:code/confirm stores the first confirmation and awards the pilot once', async () => {
  const { env, calls, inserts } = confirmEnv({ stored: { score: 4000, kills: 8, deaths: 2, escaped: 1 }, run: CONFIRM_RUN });
  const res = await worker.fetch(post('/api/rooms/ABCD/confirm', 'alice', { matchId: 2, score: 9000, kills: 99, deaths: 2, escaped: true }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  const xp = mineNightXp(runXp({ mode: 'coop', difficulty: 'pilot', outcome: 'complete', score: 4000, kills: 6, escaped: true, won: true, duration: 200 }), Date.now());
  assert.equal(data.ok, true);
  assert.equal(data.already, undefined);
  assert.equal(data.xpGained, xp);
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0][0], 'ABCD');
  assert.equal(inserts[0][1], 2);
  assert.equal(inserts[0][2], 'dev:alice');
  assert.equal(inserts[0][3], 9000);
  assert.equal(inserts[0][4], 99);
  assert.equal(inserts[0][5], 2);
  assert.equal(inserts[0][6], 1);
  // Stored confirmation (first wins): score 4000, kills 8, deaths 2, escaped 1. Alice reported 5000 / 6 / 2 / 1.
  const parts = runCalls(calls, /INSERT INTO run_participants/i);
  assert.equal(parts.length, 1);
  assert.deepEqual(parts[0].args.slice(0, 12), [42, 'dev:alice', 'Alice', 'coop', 'abyss', 'complete', 4000, 6, 2, 1, 1, 200]);
  const userRow = runCalls(calls, /INSERT INTO users \(sub, name, created_at, last_seen, missions/i)[0];
  assert.equal(userRow.args[0], 'dev:alice');
  assert.equal(userRow.args[4], 1);
  assert.equal(userRow.args[5], 4000);
  assert.equal(userRow.args[6], 6);
  assert.equal(userRow.args[7], 2);
  assert.equal(userRow.args[8], xp);
});

test('POST confirm is idempotent and rejects rooms that are not finished for that match', async () => {
  // Already awarded: nothing new is written.
  const already = confirmEnv({ existing: { id: 5 }, stored: { score: 4000, kills: 8, deaths: 2, escaped: 1 }, run: CONFIRM_RUN });
  const r1 = await worker.fetch(post('/api/rooms/ABCD/confirm', 'alice', { matchId: 2, score: 9000, kills: 99, deaths: 2, escaped: true }), already.env);
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.ok, true);
  assert.equal(d1.already, true);
  assert.equal(runCalls(already.calls, /INSERT INTO run_participants/i).length, 0);
  assert.equal(runCalls(already.calls, /INSERT INTO users \(sub, name/i).length, 0);

  // Still playing: bad_match and no confirmation row.
  const playing = confirmEnv({ room: { status: 'playing', match_id: 2 }, stored: null, run: CONFIRM_RUN });
  const r2 = await worker.fetch(post('/api/rooms/ABCD/confirm', 'alice', { matchId: 2, score: 1, kills: 0, deaths: 0, escaped: false }), playing.env);
  assert.equal(r2.status, 409);
  assert.deepEqual(await r2.json(), { error: 'bad_match' });
  assert.equal(playing.inserts.length, 0);

  // Wrong match id.
  const wrongMatch = confirmEnv({ stored: null, run: CONFIRM_RUN });
  const r3 = await worker.fetch(post('/api/rooms/ABCD/confirm', 'alice', { matchId: 1, score: 1, kills: 0, deaths: 0, escaped: false }), wrongMatch.env);
  assert.equal(r3.status, 409);
  assert.deepEqual(await r3.json(), { error: 'bad_match' });
  assert.equal(wrongMatch.inserts.length, 0);

  // No logged run for that match.
  const noRun = confirmEnv({ stored: { score: 1, kills: 0, deaths: 0, escaped: 0 }, run: null });
  const r4 = await worker.fetch(post('/api/rooms/ABCD/confirm', 'alice', { matchId: 2, score: 1, kills: 0, deaths: 0, escaped: false }), noRun.env);
  assert.equal(r4.status, 409);
  assert.deepEqual(await r4.json(), { error: 'bad_match' });
  assert.equal(runCalls(noRun.calls, /INSERT INTO run_participants/i).length, 0);

  // Missing matchId.
  const noId = confirmEnv({ stored: null, run: CONFIRM_RUN });
  const r5 = await worker.fetch(post('/api/rooms/ABCD/confirm', 'alice', { score: 1 }), noId.env);
  assert.equal(r5.status, 400);
  const evil = await worker.fetch(req('/api/rooms/ABCD/confirm', { method: 'POST', user: 'alice', body: { matchId: 2 }, headers: { Origin: 'https://evil.example' } }), noId.env);
  assert.equal(evil.status, 403);
});

test('GET room gives unconfirmed pilots the reported result after the 30 second grace period', async () => {
  const now = Date.now();
  const members = [memberRow({ user_sub: 'dev:alice', callsign: 'Alice' }), memberRow({ user_sub: 'dev:bob', callsign: 'Bob' })];
  const pendingAwardsEnv = ({ ageMs, confirmations = [] }) => {
    const run = {
      id: 42, room_code: 'ABCD', match_id: 1, outcome: 'complete', duration: 180, created_at: now - ageMs,
      players: JSON.stringify([
        { callsign: 'Alice', pid: 'a', team: 0, score: 5000, kills: 1, deaths: 0, escaped: 1, won: 1 },
        { callsign: 'Bob', pid: 'b', team: 0, score: 9000, kills: 6, deaths: 1, escaped: 1, won: 1 },
      ]),
      summary: JSON.stringify({ mapId: 'trench', outcome: 'complete', winner: '', winnerTeam: -1 }),
    };
    const room = roomRow({ status: 'finished', match_id: 1, updated_at: now });
    return makeEnv({
      first: [
        [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
        [/SELECT \* FROM rooms WHERE code = \?/i, () => room],
        [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => members[0]],
        [/SELECT \* FROM runs WHERE room_code = \? AND match_id = \? ORDER BY id DESC LIMIT 1/i, () => run],
      ],
      all: [
        [/SELECT m\.user_sub, m\.callsign, m\.team FROM room_members m\s+LEFT JOIN run_participants p/i, () => ({ results: [{ user_sub: 'dev:bob', callsign: 'Bob', team: 0 }] })],
        [/SELECT user_sub, score, kills, deaths, escaped FROM result_confirmations WHERE room_code = \? AND match_id = \?/i, () => ({ results: confirmations })],
        [/SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members WHERE room_code = \? ORDER BY joined_at ASC, user_sub ASC/i, () => ({ results: [{ user_sub: 'dev:alice', callsign: 'Alice', joined_at: now - 1000, last_seen: now, team: 0, ready: 0 }, { user_sub: 'dev:bob', callsign: 'Bob', joined_at: now - 1000, last_seen: now, team: 0, ready: 0 }] })],
      ],
    });
  };

  // Still inside the grace period: no fallback query, no award.
  const fresh = pendingAwardsEnv({ ageMs: 1000 });
  const r1 = await worker.fetch(req('/api/rooms/ABCD', { user: 'alice' }), fresh.env);
  assert.equal(r1.status, 200);
  assert.equal(allCalls(fresh.calls, /LEFT JOIN run_participants p/i).length, 0, 'fallback waits 30 seconds');
  assert.equal(runCalls(fresh.calls, /INSERT INTO run_participants/i).length, 0);

  // After 30 s: Bob gets the reported row.
  const late = pendingAwardsEnv({ ageMs: 40000 });
  const r2 = await worker.fetch(req('/api/rooms/ABCD', { user: 'alice' }), late.env);
  assert.equal(r2.status, 200);
  assert.equal(allCalls(late.calls, /LEFT JOIN run_participants p/i).length, 1);
  const parts = runCalls(late.calls, /INSERT INTO run_participants/i);
  assert.equal(parts.length, 1);
  assert.deepEqual(parts[0].args.slice(0, 12), [42, 'dev:bob', 'Bob', 'coop', 'trench', 'complete', 9000, 6, 1, 1, 1, 180]);
  const bobXp = mineNightXp(runXp({ mode: 'coop', difficulty: 'pilot', outcome: 'complete', score: 9000, kills: 6, escaped: true, won: true, duration: 180 }), Date.now());
  const bobUser = runCalls(late.calls, /INSERT INTO users \(sub, name, created_at, last_seen, missions/i)[0];
  assert.equal(bobUser.args[0], 'dev:bob');
  assert.equal(bobUser.args[8], bobXp);
  assert.deepEqual(allCalls(late.calls, /LEFT JOIN run_participants p/i)[0].args.slice(0, 2), [42, 'ABCD']);

  // After 30 s with a confirmation on file: the fallback still clamps to that confirmation.
  const clamped = pendingAwardsEnv({ ageMs: 40000, confirmations: [{ user_sub: 'dev:bob', score: 2000, kills: 6, deaths: 1, escaped: 1 }] });
  const r3 = await worker.fetch(req('/api/rooms/ABCD', { user: 'alice' }), clamped.env);
  assert.equal(r3.status, 200);
  const clampedPart = runCalls(clamped.calls, /INSERT INTO run_participants/i)[0];
  assert.deepEqual(clampedPart.args.slice(0, 12), [42, 'dev:bob', 'Bob', 'coop', 'trench', 'complete', 2000, 6, 1, 1, 1, 180]);
});
