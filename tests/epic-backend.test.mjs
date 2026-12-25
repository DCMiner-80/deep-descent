// Epic backend: Leviathan Raid rules, Core Heist objective, ultimate key action,
// World Eater badge, weekly community raid endpoint and finish-route damage.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import {
  runXp, validateRunResult, validateReplayShape, KEY_ACTIONS, COSMETICS, OBJECTIVES, OBJECTIVE_IDS,
  weeklyRange, mineNightXp,
} from '../src/shared/features.js';
import { RAID, COMMUNITY_RAID, communityRaidDamage } from '../src/shared/epic.js';
import {
  makeEnv, req, post, runCalls, allCalls, roomRow, memberRow,
} from './helpers/fake-d1.mjs';

// ---------------------------------------------------------------------------
// Shared rules: raid XP, validation, replay shape, key action, badge, objective
// ---------------------------------------------------------------------------
test('runXp and validateRunResult accept Leviathan Raid with Mine Run escape rules', () => {
  const base = { difficulty: 'pilot', score: 1000, kills: 2, escaped: true, won: true, duration: 60 };
  const raid = runXp({ ...base, mode: 'raid', outcome: 'complete' });
  const manual = Math.round(40 + 1000 / 25 + 2 * 8 + 60 + 50 + RAID.xpComplete + 4);
  assert.equal(raid, manual);
  assert.ok(raid > runXp({ ...base, mode: 'coop', outcome: 'complete' }), 'raid clears pay more than Mine Run clears');
  assert.equal(
    runXp({ mode: 'raid', difficulty: 'pilot', outcome: 'failed', score: 0, kills: 0, escaped: false, won: false, duration: 0 }),
    40 + RAID.xpFailed,
  );
  const players = [{ callsign: 'Alice', pid: 'a', kills: 2, deaths: 0, score: 1000, escaped: true }];
  assert.deepEqual(validateRunResult({ mode: 'raid', outcome: 'complete', duration: 120, players }), { ok: true, escaped: 1, totalKills: 2 });
  const noEscape = validateRunResult({ mode: 'raid', outcome: 'complete', duration: 120, players: [{ ...players[0], escaped: false }] });
  assert.equal(noEscape.ok, false);
  assert.equal(noEscape.reason, 'complete_without_escape');
  assert.equal(validateRunResult({ mode: 'raid', outcome: 'failed', duration: 60, players: [{ ...players[0], escaped: false }] }).ok, true);
  assert.equal(validateRunResult({ mode: 'raid', outcome: 'anarchy', duration: 60, players }).reason, 'bad_outcome');
});

test('replays accept raid mode and the new core and prop event kinds', () => {
  const replay = {
    v: 1, mapId: 'abyss', mode: 'raid', dur: 300, players: [{ name: 'Alice' }], samples: [],
    events: [{ t: 10, kind: 'core', by: 'Alice' }, { t: 20, kind: 'prop', by: 'Alice' }],
  };
  assert.equal(validateReplayShape(replay).ok, true);
  assert.equal(validateReplayShape({ ...replay, mode: 'nope' }).ok, false);
});

test('ultimate key action, World Eater badge and Core Heist objective are registered', () => {
  const ult = KEY_ACTIONS.find((a) => a.id === 'ultimate');
  assert.equal(ult?.def, 'KeyB');
  assert.equal(KEY_ACTIONS.some((a) => a.def === 'KeyN'), false, 'KeyN stays free for the voice mute');
  assert.equal(new Set(KEY_ACTIONS.map((a) => a.def)).size, KEY_ACTIONS.length);
  const badge = COSMETICS.badges.find((b) => b.id === 'eater');
  assert.equal(badge?.special, 'communityRaid');
  assert.equal(badge?.unlockLevel, 9999);
  assert.equal(OBJECTIVES.heist.id, 'heist');
  assert.ok(OBJECTIVE_IDS.includes('heist'));
});

// ---------------------------------------------------------------------------
// Rooms: raid create/settings/start, heist only in coop
// ---------------------------------------------------------------------------
test('POST /api/rooms accepts raid and heist with forced PvE rules', async () => {
  const inserts = [];
  const { env } = makeEnv({
    run: [[/INSERT INTO rooms \(code, name, mode/i, (args) => { inserts.push(args); return { meta: { changes: 1 } }; }]],
  });
  // Binds: 0 code, 1 name, 2 mode, 3 difficulty, 4 max_players, 5 host_sub, 6 status, 7 seed, 8 match_id, 9 map,
  // 10 is_private, 11 kill_limit, 12 round_minutes, 13 bot_count, 14 fill_bots, 15 relays, 16 auto_start,
  // 17 auto_rematch, 18 objective, 19 boss, 20 hazards, 21 modifier, 22 created_at, 23 updated_at
  const raid = await worker.fetch(post('/api/rooms', 'alice', {
    mode: 'raid', map: 'spire', botCount: 9, fillBots: true, relays: false, objective: 'heist', boss: true, modifier: 'meltdown',
  }), env);
  assert.equal(raid.status, 201);
  let a = inserts[0];
  assert.equal(a[2], 'raid');
  assert.equal(a[9], 'spire');
  assert.equal(a[13], 4, 'raid bots are wingmen capped at four');
  assert.equal(a[14], 1, 'fill bots is allowed in raid');
  assert.equal(a[15], 1, 'raid relays are forced on');
  assert.equal(a[18], 'core', 'raid always uses the core objective');
  assert.equal(a[19], 0, 'the Leviathan does not use the coop boss flag');
  assert.equal(a[21], 'none', 'meltdown is dropped outside Mine Run');

  const heist = await worker.fetch(post('/api/rooms', 'alice', { mode: 'coop', objective: 'heist' }), env);
  assert.equal(heist.status, 201);
  assert.equal(inserts[1][18], 'heist', 'Core Heist is allowed in Mine Run');

  const survival = await worker.fetch(post('/api/rooms', 'alice', { mode: 'survival', objective: 'heist' }), env);
  assert.equal(survival.status, 201);
  assert.equal(inserts[2][18], 'core', 'heist falls back to core outside Mine Run');

  const anarchy = await worker.fetch(post('/api/rooms', 'alice', { mode: 'anarchy', objective: 'heist' }), env);
  assert.equal(anarchy.status, 201);
  assert.equal(inserts[3][18], 'core');
});

test('POST settings accepts heist in coop and forces raid and survival rules', async () => {
  const updates = [];
  const room = roomRow({ code: 'ABCD', host_sub: 'dev:alice', mode: 'coop' });
  const { env } = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => room],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => memberRow({ user_sub: 'dev:alice', callsign: 'Alice' })],
      [/SELECT COUNT\(\*\) AS c FROM room_members WHERE room_code = \?/i, () => ({ c: 1 })],
    ],
    run: [[/UPDATE rooms SET mode = \?, difficulty = \?/i, (args) => { updates.push(args); return { meta: { changes: 1 } }; }]],
  });
  // UPDATE binds: 0 mode, 1 difficulty, 2 map, 3 max_players, 4 is_private, 5 kill_limit, 6 round_minutes,
  // 7 bot_count, 8 fill_bots, 9 relays, 10 auto_start, 11 auto_rematch, 12 objective, 13 boss, 14 hazards,
  // 15 modifier, 16 updated_at, 17 code.
  const heist = await worker.fetch(post('/api/rooms/ABCD/settings', 'alice', { objective: 'heist' }), env);
  assert.equal(heist.status, 200);
  assert.equal(updates[0][0], 'coop');
  assert.equal(updates[0][12], 'heist');

  const raid = await worker.fetch(post('/api/rooms/ABCD/settings', 'alice', { mode: 'raid', objective: 'heist', relays: false, boss: true }), env);
  assert.equal(raid.status, 200);
  assert.equal(updates[1][0], 'raid');
  assert.equal(updates[1][12], 'core');
  assert.equal(updates[1][13], 0);
  assert.equal(updates[1][9], 1, 'raid relays are forced on');

  const survival = await worker.fetch(post('/api/rooms/ABCD/settings', 'alice', { mode: 'survival', objective: 'heist' }), env);
  assert.equal(survival.status, 200);
  assert.equal(updates[2][12], 'core');
  assert.equal(updates[2][9], 0, 'survival relays stay off');
});

test('POST start launches a raid room with relays on, core objective, boss off and scaled crew', async () => {
  const room = roomRow({ code: 'ABCD', host_sub: 'dev:alice', mode: 'raid', bot_count: 2, objective: 'core', relays: 1 });
  const { env, calls } = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => room],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => memberRow({ user_sub: 'dev:alice', callsign: 'Alice' })],
      [/SELECT COUNT\(\*\) AS c FROM room_members WHERE room_code = \? AND last_seen > \?/i, () => ({ c: 2 })],
      [/SELECT COUNT\(\*\) AS c FROM rate_events/i, () => ({ c: 0 })],
    ],
    run: [[/UPDATE rooms SET status = 'playing'/i, () => ({ meta: { changes: 1 } })]],
  });
  const res = await worker.fetch(post('/api/rooms/ABCD/start', 'alice', {}), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.start.mode, 'raid');
  assert.equal(data.start.rules.objective, 'core');
  assert.equal(data.start.rules.relays, true);
  assert.equal(data.start.rules.boss, false);
  assert.equal(data.start.rules.botCount, 2, 'raid wingmen are kept');
  assert.equal(data.start.rules.crew, 4, 'two pilots plus two wingmen scale the raid');
  const upd = runCalls(calls, /UPDATE rooms SET status = 'playing'/i)[0];
  assert.ok(upd, 'room moves to playing');
  assert.equal(upd.args[4], 2, 'launch_bots stored for drop-in pilots');
  assert.equal(upd.args[5], 4, 'launch_crew stored for drop-in pilots');
});

// ---------------------------------------------------------------------------
// Finish route: raid run, community raid damage, badge grant, dead boss, broken table
// ---------------------------------------------------------------------------
const RAID_PLAYERS = [
  { callsign: 'Alice', pid: 'a', team: 0, score: 3000, kills: 4, deaths: 0, escaped: true },
  { callsign: 'Bob', pid: 'b', team: 0, score: 2500, kills: 6, deaths: 1, escaped: true },
];
const RAID_FINISH_BODY = { matchId: 1, outcome: 'complete', duration: 180, mapId: 'abyss', detail: 'a', escapedPid: 'a', winner: '', players: RAID_PLAYERS };
// A replay that agrees with RAID_PLAYERS: Alice 4 kills + escape, Bob 6 kills, 1 death + escape.
function raidReplay(mode = 'raid', dur = 180) {
  const events = [];
  for (let i = 0; i < 4; i++) events.push({ t: 10 + i, kind: 'kill', by: 'Alice' });
  for (let i = 0; i < 6; i++) events.push({ t: 30 + i, kind: 'kill', by: 'Bob' });
  events.push({ t: 80, kind: 'death', target: 'Bob' });
  events.push({ t: 150, kind: 'escape', by: 'Alice' }, { t: 151, kind: 'escape', by: 'Bob' });
  return {
    v: 1, mapId: 'abyss', mode, dur, players: [{ name: 'Alice' }, { name: 'Bob' }], cells: [],
    samples: [{ t: 0, p: [[0, 0, 0], [1, 1, 1]] }], events,
  };
}

function raidFinishEnv({ room = {}, first = [], all = [], run = [], replay = null } = {}) {
  const roomObj = roomRow({ status: 'playing', match_id: 1, started_at: Date.now() - 200000, mode: 'raid', ...room });
  return makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => null],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => roomObj],
      [/SELECT \* FROM room_members WHERE room_code = \? AND user_sub = \?/i, () => memberRow({ callsign: 'Alice' })],
      [/SELECT xp FROM users WHERE sub = \?/i, () => ({ xp: 0 })],
      [/SELECT payload FROM match_replays WHERE room_code = \? AND match_id = \?/i, () => (replay ? { payload: JSON.stringify(replay) } : null)],
      ...first,
    ],
    all: [
      [/SELECT user_sub, callsign FROM room_members WHERE room_code = \?/i, () => ({ results: [{ user_sub: 'dev:alice', callsign: 'Alice' }, { user_sub: 'dev:bob', callsign: 'Bob' }] })],
      [/SELECT user_sub, score, kills, deaths, escaped FROM result_confirmations/i, () => ({ results: [] })],
      ...all,
    ],
    run: [
      [/UPDATE rooms SET status = 'finished'/i, () => ({ meta: { changes: 1 } })],
      [/INSERT INTO runs \(/i, () => ({ meta: { changes: 1, last_row_id: 77 } })],
      ...run,
    ],
  });
}

test('finishing a verified raid run logs the raid and credits the host and the guest', async () => {
  const { env, calls } = raidFinishEnv({ replay: raidReplay() });
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', RAID_FINISH_BODY), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.summary.mode, 'raid');
  assert.equal(data.summary.replayVerified, true);
  assert.equal(data.summary.players.every((p) => p.won === 1), true);
  const aliceDmg = communityRaidDamage({ mode: 'raid', score: 3000, kills: 4, escaped: true, won: true, duration: 180 });
  const bobDmg = communityRaidDamage({ mode: 'raid', score: 2500, kills: 6, escaped: true, won: true, duration: 180 });
  assert.equal(aliceDmg, 900, 'Alice: score, kills, escape, win and the raid bonus');
  assert.equal(bobDmg, 920, 'Bob gets his own share');
  const total = aliceDmg + bobDmg;
  assert.deepEqual(data.communityRaid, { damage: aliceDmg, hp: COMMUNITY_RAID.maxHp - total, maxHp: COMMUNITY_RAID.maxHp, defeated: false });
  const week = weeklyRange(Date.now()).key;
  const ins = runCalls(calls, /INSERT OR IGNORE INTO community_raid/i);
  assert.equal(ins.length, 1);
  assert.deepEqual(ins[0].args.slice(0, 3), [week, COMMUNITY_RAID.maxHp, COMMUNITY_RAID.maxHp]);
  const upd = runCalls(calls, /UPDATE community_raid SET hp = \?, updated_at = \? WHERE week_key = \? AND hp = \?/i);
  assert.equal(upd.length, 1);
  assert.equal(upd[0].args[0], COMMUNITY_RAID.maxHp - total, 'boss HP drops by both shares');
  assert.equal(upd[0].args[3], COMMUNITY_RAID.maxHp, 'compare-and-swap on the previous HP');
  const hits = runCalls(calls, /INSERT INTO community_raid_hits/i);
  assert.equal(hits.length, 2, 'the guest gets a hit row too, not only the host');
  assert.deepEqual(hits[0].args.slice(0, 3), [week, 'dev:alice', aliceDmg]);
  assert.deepEqual(hits[1].args.slice(0, 3), [week, 'dev:bob', bobDmg]);
  // Raid XP with a verified replay: the finisher is paid the full run XP.
  const aliceRow = runCalls(calls, /INSERT INTO users \(sub, name, created_at, last_seen, missions/i)[0];
  const full = runXp({ mode: 'raid', difficulty: 'pilot', outcome: 'complete', score: 3000, kills: 4, escaped: true, won: true, duration: 180 });
  assert.equal(aliceRow.args[8], mineNightXp(full, Date.now()));
});

test('an unverified run deals no community raid damage and nobody gets credit', async () => {
  const { env, calls } = raidFinishEnv();
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', RAID_FINISH_BODY), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.summary.replayVerified, false);
  assert.equal(data.communityRaid, undefined);
  const raidWrites = /INSERT OR IGNORE INTO community_raid|UPDATE community_raid|INSERT INTO community_raid_hits/i;
  assert.equal(runCalls(calls, raidWrites).length, 0, 'no boss HP or hit rows are touched');
  // Unverified runs stay under the 300 XP cap.
  const aliceRow = runCalls(calls, /INSERT INTO users \(sub, name, created_at, last_seen, missions/i)[0];
  const full = runXp({ mode: 'raid', difficulty: 'pilot', outcome: 'complete', score: 3000, kills: 4, escaped: true, won: true, duration: 180 });
  assert.equal(aliceRow.args[8], mineNightXp(Math.min(full, 300), Date.now()));
});

test('a raid run must finish as complete or failed', async () => {
  const { env, calls } = raidFinishEnv();
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', { ...RAID_FINISH_BODY, outcome: 'anarchy' }), env);
  assert.equal(res.status, 400);
  assert.equal(runCalls(calls, /INSERT INTO runs \(/i).length, 0);
});

test('crossing the weekly reward threshold grants the World Eater badge', async () => {
  const grants = [];
  const profileRow = {
    sub: 'dev:alice', name: 'Alice', xp: 0, ship_class: 'vanguard', loadout: 'skirmisher',
    skin: 'standard', trail: 'ion', badge: 'rookie', decal: 'none',
  };
  const { env } = raidFinishEnv({
    replay: raidReplay(),
    first: [
      // Alice crossed the threshold this week; Bob is still below it.
      [/SELECT damage FROM community_raid_hits WHERE week_key = \? AND user_id = \?/i, (args) => (args[1] === 'dev:alice' ? { damage: 3100 } : { damage: 820 })],
      [/SELECT \* FROM users WHERE sub = \?/i, () => profileRow],
    ],
    run: [[/INSERT OR IGNORE INTO cosmetic_grants/i, (args) => { grants.push(args); return { meta: { changes: 1 } }; }]],
  });
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', RAID_FINISH_BODY), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  const eater = grants.filter((g) => g[1] === COMMUNITY_RAID.rewardBadge);
  assert.equal(eater.length, 1, 'only the pilot over the threshold gets the eater badge');
  assert.equal(eater[0][0], 'dev:alice');
  assert.equal(eater[0][1], 'eater');
  assert.ok(data.unlocks.some((u) => u.kind === 'badge' && u.id === 'eater'), 'the unlock is reported');
  assert.ok(data.profile.unlocked.badge.includes('eater'), 'the badge is unlocked on the profile');
});

test('an already granted badge is not reported again', async () => {
  const grants = [];
  const profileRow = {
    sub: 'dev:alice', name: 'Alice', xp: 0, ship_class: 'vanguard', loadout: 'skirmisher',
    skin: 'standard', trail: 'ion', badge: 'rookie', decal: 'none',
  };
  const { env } = raidFinishEnv({
    replay: raidReplay(),
    first: [
      [/SELECT damage FROM community_raid_hits WHERE week_key = \? AND user_id = \?/i, (args) => (args[1] === 'dev:alice' ? { damage: 5000 } : { damage: 500 })],
      [/SELECT \* FROM users WHERE sub = \?/i, () => profileRow],
    ],
    run: [[/INSERT OR IGNORE INTO cosmetic_grants/i, (args) => {
      if (args[1] === COMMUNITY_RAID.rewardBadge) { grants.push(args); return { meta: { changes: 0 } }; }
      return { meta: { changes: 1 } };
    }]],
  });
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', RAID_FINISH_BODY), env);
  const data = await res.json();
  assert.equal(grants.length, 1);
  assert.equal(grants[0][1], 'eater');
  assert.equal(data.unlocks.some((u) => u.id === 'eater'), false);
});

test('finishing a run does not hit a defeated boss and survives a missing community table', async () => {
  const dead = raidFinishEnv({ replay: raidReplay(), first: [[/SELECT hp, max_hp FROM community_raid WHERE week_key = \?/i, () => ({ hp: 0, max_hp: 100000 })]] });
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', RAID_FINISH_BODY), dead.env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.communityRaid, undefined, 'no damage applies to a defeated boss');
  assert.equal(runCalls(dead.calls, /UPDATE community_raid/i).length, 0);
  assert.equal(runCalls(dead.calls, /INSERT INTO community_raid_hits/i).length, 0);

  const broken = raidFinishEnv({ replay: raidReplay(), run: [[/INSERT OR IGNORE INTO community_raid/i, () => { throw new Error('no such table: community_raid'); }]] });
  const res2 = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', RAID_FINISH_BODY), broken.env);
  assert.equal(res2.status, 200, 'the weekly boss never blocks a finish');
  const data2 = await res2.json();
  assert.equal(data2.ok, true);
  assert.equal(data2.communityRaid, undefined);
});

test('community raid damage never goes below zero HP and only the remaining HP is credited', async () => {
  const { env, calls } = raidFinishEnv({
    replay: raidReplay(),
    first: [[/SELECT hp, max_hp FROM community_raid WHERE week_key = \?/i, () => ({ hp: 500, max_hp: 100000 })]],
  });
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', RAID_FINISH_BODY), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.communityRaid.damage, 500, 'only the 500 HP that was left is taken');
  assert.equal(data.communityRaid.hp, 0);
  assert.equal(data.communityRaid.defeated, true);
  const upd = runCalls(calls, /UPDATE community_raid SET hp = \?/i);
  assert.equal(upd.length, 1);
  assert.equal(upd[0].args[0], 0);
  assert.equal(upd[0].args[3], 500);
  const hits = runCalls(calls, /INSERT INTO community_raid_hits/i);
  assert.equal(hits.length, 1, 'the guest share is skipped when the boss is already down');
  assert.deepEqual(hits[0].args.slice(0, 3), [weeklyRange(Date.now()).key, 'dev:alice', 500]);
});

test('community raid damage retries when another finish changes the boss HP first', async () => {
  let selectCount = 0;
  let updateCount = 0;
  const { env, calls } = raidFinishEnv({
    replay: raidReplay(),
    first: [[/SELECT hp, max_hp FROM community_raid WHERE week_key = \?/i, () => {
      selectCount++;
      return selectCount === 1 ? { hp: 60000, max_hp: 100000 } : { hp: 59000, max_hp: 100000 };
    }]],
    run: [[/UPDATE community_raid SET hp = \?/i, () => {
      updateCount++;
      return updateCount === 1 ? { meta: { changes: 0 } } : { meta: { changes: 1 } };
    }]],
  });
  const res = await worker.fetch(post('/api/rooms/ABCD/finish', 'alice', RAID_FINISH_BODY), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(selectCount, 2, 'the HP is read again after losing the race');
  assert.equal(updateCount, 2);
  assert.equal(data.communityRaid.hp, 59000 - 1820, 'the recorded damage is what the retried update really removed');
  const upd = runCalls(calls, /UPDATE community_raid SET hp = \?/i);
  assert.equal(upd[0].args[0], 60000 - 1820);
  assert.equal(upd[1].args[0], 59000 - 1820);
  assert.equal(upd[1].args[3], 59000);
});

// ---------------------------------------------------------------------------
// GET /api/community-raid
// ---------------------------------------------------------------------------
test('GET /api/community-raid shows a fresh week for signed-out pilots', async () => {
  const { env, calls } = makeEnv();
  const res = await worker.fetch(req('/api/community-raid'), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.week, weeklyRange(Date.now()).key);
  assert.equal(data.bossName, 'World Eater');
  assert.equal(data.hp, COMMUNITY_RAID.maxHp);
  assert.equal(data.maxHp, COMMUNITY_RAID.maxHp);
  assert.equal(data.pct, 0);
  assert.equal(data.defeated, false);
  assert.deepEqual(data.top, []);
  assert.equal(data.me, null);
  assert.deepEqual(data.reward, { badge: 'eater', name: 'World Eater', threshold: COMMUNITY_RAID.rewardThreshold });
  assert.equal(runCalls(calls, /community_raid/i).length, 0, 'reading the weekly boss never writes to the database');
});

test('GET /api/community-raid reports shared HP, top contributors and my weekly damage', async () => {
  const week = weeklyRange(Date.now()).key;
  const { env, calls } = makeEnv({
    first: [
      [/SELECT hp, max_hp FROM community_raid WHERE week_key = \?/i, () => ({ hp: 60000, max_hp: 100000 })],
      [/SELECT damage FROM community_raid_hits WHERE week_key = \? AND user_id = \?/i, () => ({ damage: 2600 })],
    ],
    all: [
      [/SELECT h\.damage AS damage, u\.name AS name FROM community_raid_hits h/i, () => ({ results: [{ name: 'Alice', damage: 2600 }, { name: null, damage: 900 }] })],
    ],
  });
  const res = await worker.fetch(req('/api/community-raid', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.hp, 60000);
  assert.equal(data.maxHp, 100000);
  assert.equal(data.pct, 40);
  assert.equal(data.defeated, false);
  assert.deepEqual(data.top, [{ name: 'Alice', damage: 2600 }, { name: 'Pilot', damage: 900 }]);
  assert.deepEqual(data.me, { damage: 2600, eligible: true, threshold: COMMUNITY_RAID.rewardThreshold, badge: 'eater' });
  assert.equal(JSON.stringify(data).includes('dev:alice'), false, 'never leak user ids');
  const topCall = allCalls(calls, /SELECT h\.damage AS damage/i)[0];
  assert.deepEqual(topCall.args, [week, COMMUNITY_RAID.topCount]);
});

test('GET /api/community-raid marks a defeated boss and ineligible pilots', async () => {
  const { env } = makeEnv({
    first: [
      [/SELECT hp, max_hp FROM community_raid WHERE week_key = \?/i, () => ({ hp: 0, max_hp: 100000 })],
      [/SELECT damage FROM community_raid_hits WHERE week_key = \? AND user_id = \?/i, () => ({ damage: 500 })],
    ],
  });
  const res = await worker.fetch(req('/api/community-raid', { user: 'bob' }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.hp, 0);
  assert.equal(data.pct, 100);
  assert.equal(data.defeated, true);
  assert.equal(data.me.damage, 500);
  assert.equal(data.me.eligible, false);
});

test('GET /api/community-raid falls back to a fresh view when the DB fails', async () => {
  const { env } = makeEnv({
    first: [[/SELECT hp, max_hp FROM community_raid/i, () => { throw new Error('D1 down'); }]],
  });
  const res = await worker.fetch(req('/api/community-raid'), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.hp, COMMUNITY_RAID.maxHp);
  assert.equal(data.defeated, false);
  assert.deepEqual(data.top, []);
});
