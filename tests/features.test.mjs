import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHIP_CLASSES, LOADOUTS, COSMETICS, COSMETIC_KINDS, DEFAULT_COSMETICS,
  resolveSelection, unlockedCosmetics, cosmeticById, profileFromRow,
  xpToReachLevel, levelFromXp, xpProgress, runXp, newUnlocks, MAX_LEVEL,
  getChallenges, challengeProgress, utcDayKey, utcWeekKey,
  validateRunResult, cleanChat, KEY_ACTIONS, DEFAULT_KEYBINDS, normalizeKeybinds, keyLabel,
  normalizeFriendCode, OBJECTIVES, OBJECTIVE_IDS, HAZARD_TYPES, BOSS, PALETTES, SAFETY_REASONS,
  pickOpenRoom, offlineImportRuns,
  crewScale, normalizeModifier, dailyConfig, dailyKey, dayNumber, dailyEndsAt, DAILY_MAPS, DAILY_OBJECTIVES, DAILY_DIFFICULTIES, DAILY_MODIFIERS,
  seasonKey, isSeasonKey, seasonRange, seasonLabel, recentSeasonKeys,
} from '../src/shared/features.js';
import { MODIFIERS, MAX_WINGMEN, ESCAPE_SECONDS } from '../src/shared/config.js';

test('ship classes have finite balanced multipliers', () => {
  const ids = Object.keys(SHIP_CLASSES);
  assert.ok(ids.length >= 3);
  for (const id of ids) {
    const c = SHIP_CLASSES[id];
    assert.equal(c.id, id);
    assert.ok(c.name && c.desc);
    for (const key of ['speed', 'accel', 'turn', 'shield', 'damage', 'scale']) {
      assert.ok(Number.isFinite(c[key]) && c[key] > 0.5 && c[key] < 1.6, `${id}.${key}`);
    }
  }
  assert.ok(SHIP_CLASSES.scout.speed > SHIP_CLASSES.juggernaut.speed);
  assert.ok(SHIP_CLASSES.juggernaut.shield > SHIP_CLASSES.scout.shield);
});

test('loadouts use valid unique weapon slots', () => {
  const ids = Object.keys(LOADOUTS);
  assert.ok(ids.length >= 3);
  const seen = new Set();
  for (const id of ids) {
    const lo = LOADOUTS[id];
    assert.equal(lo.id, id);
    assert.ok(lo.name && lo.desc);
    assert.ok(lo.primaries.length >= 1 && lo.primaries.length <= 3);
    assert.ok(lo.secondaries.length >= 1 && lo.secondaries.length <= 3);
    for (const p of lo.primaries) assert.ok(Number.isInteger(p) && [0, 1, 2, 5].includes(p));
    for (const s of lo.secondaries) assert.ok(Number.isInteger(s) && [3, 4, 6, 7].includes(s));
    const sig = `${lo.primaries.join(',')}|${lo.secondaries.join(',')}`;
    assert.ok(!seen.has(sig), 'loadout signatures should differ');
    seen.add(sig);
  }
});

test('resolveSelection falls back for unknown ids and enforces unlock levels', () => {
  const unknown = resolveSelection({ shipClass: 'bogus', loadout: 'nope', skin: 'ghost', trail: 'zzz', badge: '??', decal: '' }, 50);
  assert.equal(unknown.shipClass, 'vanguard');
  assert.equal(unknown.loadout, 'skirmisher');
  assert.deepEqual(
    { skin: unknown.skin, trail: unknown.trail, badge: unknown.badge, decal: unknown.decal },
    DEFAULT_COSMETICS,
  );
  const locked = resolveSelection({ skin: 'ember', trail: 'solar', badge: 'legend', decal: 'skull' }, 1);
  assert.equal(locked.skin, 'standard');
  assert.equal(locked.trail, 'ion');
  assert.equal(locked.badge, 'rookie');
  assert.equal(locked.decal, 'none');
  const high = resolveSelection({ skin: 'ember', trail: 'solar', badge: 'legend', decal: 'skull', shipClass: 'scout', loadout: 'lancer' }, 20);
  assert.equal(high.skin, 'ember');
  assert.equal(high.trail, 'solar');
  assert.equal(high.badge, 'legend');
  assert.equal(high.decal, 'skull');
  assert.equal(high.shipClass, 'scout');
  assert.equal(high.loadout, 'lancer');
});

test('profileFromRow returns sane defaults for an empty row', () => {
  const p = profileFromRow({});
  assert.equal(p.level, 1);
  assert.equal(p.xp, 0);
  assert.equal(p.title, 'ROOKIE');
  assert.equal(p.shipClass, 'vanguard');
  assert.equal(p.loadout, 'skirmisher');
  assert.deepEqual(p.cosmetics, DEFAULT_COSMETICS);
  assert.ok(Array.isArray(p.unlocked.skin) && p.unlocked.skin.includes('standard'));
  assert.ok(p.pct >= 0 && p.pct <= 100);
});

test('xp thresholds and levels are consistent', () => {
  assert.equal(xpToReachLevel(1), 0);
  assert.equal(xpToReachLevel(2), 500);
  assert.equal(xpToReachLevel(3), 1500);
  for (let l = 2; l <= 12; l++) assert.ok(xpToReachLevel(l + 1) > xpToReachLevel(l));
  assert.equal(levelFromXp(0), 1);
  assert.equal(levelFromXp(499), 1);
  assert.equal(levelFromXp(500), 2);
  assert.equal(levelFromXp(1499), 2);
  assert.equal(levelFromXp(1500), 3);
  assert.equal(levelFromXp(10 ** 9), MAX_LEVEL);
  for (const xp of [0, 250, 499, 500, 1200, 1500, 5000, 99999]) {
    const p = xpProgress(xp);
    assert.equal(p.level, levelFromXp(xp));
    assert.ok(p.pct >= 0 && p.pct <= 100);
    assert.ok(p.into >= 0 && p.into <= p.need || p.need === 0);
    assert.equal(p.xp, xp);
  }
});

test('runXp is bounded and rewards harder runs', () => {
  const base = { mode: 'coop', difficulty: 'pilot', score: 1000, kills: 5, duration: 120, outcome: 'complete', escaped: true, won: true };
  const xp = runXp(base);
  assert.ok(xp > 0 && xp <= 2500);
  assert.ok(runXp({ ...base, difficulty: 'ace' }) > xp);
  assert.ok(runXp({ ...base, difficulty: 'cadet' }) < xp);
  assert.ok(runXp({ ...base, escaped: false, won: false, outcome: 'failed' }) < xp);
  assert.ok(runXp({ ...base, kills: 20 }) > runXp({ ...base, kills: 2 }));
  assert.equal(runXp({ score: 1e12, kills: 1e6, duration: 1e9 }), 2500);
  assert.ok(runXp({}) >= 0);
  assert.ok(runXp({ outcome: 'failed', difficulty: 'cadet', mode: 'bogus' }) >= 0);
});

test('newUnlocks lists only items crossed between levels', () => {
  const u12 = newUnlocks(1, 2);
  assert.ok(u12.some((u) => u.id === 'ember' && u.kind === 'skin'));
  assert.ok(!u12.some((u) => u.id === 'glacier'));
  const none = newUnlocks(3, 3);
  assert.deepEqual(none, []);
  const wide = newUnlocks(1, 10);
  assert.ok(wide.length >= 8);
  assert.ok(wide.every((u) => u.kind && u.id && u.name));
});

test('cosmetics have defaults at level 1 and unique ids', () => {
  for (const kind of COSMETIC_KINDS) {
    const list = COSMETICS[kind];
    assert.ok(list.length >= 3, kind);
    assert.equal(new Set(list.map((c) => c.id)).size, list.length, `${kind} ids unique`);
    assert.ok(list.some((c) => c.unlockLevel === 1), `${kind} has starter item`);
    assert.ok(list.every((c) => Number.isInteger(c.unlockLevel) && c.unlockLevel >= 1));
    const first = list.find((c) => c.id === DEFAULT_COSMETICS[kind.slice(0, -1)]);
    assert.ok(first && first.unlockLevel === 1, `${kind} default exists at level 1`);
  }
  const l1Skins = unlockedCosmetics(1).skin;
  assert.ok(l1Skins.every((id) => cosmeticById('skins', id).unlockLevel === 1));
  assert.ok(l1Skins.includes('standard'));
  assert.ok(!l1Skins.includes('ember'));
  assert.equal(unlockedCosmetics(50).skin.length, COSMETICS.skins.filter((c) => !c.special).length);
  assert.ok(!unlockedCosmetics(50).skin.includes('minenight'));
  assert.ok(unlockedCosmetics(1, ['minenight']).skin.includes('minenight'));
});

test('daily and weekly challenges are deterministic and well-formed', () => {
  const fixed = Date.UTC(2026, 11, 22, 12, 0, 0);
  const a = getChallenges(fixed);
  const b = getChallenges(fixed);
  assert.deepEqual(a, b);
  assert.equal(a.dayKey, '2026-12-22');
  assert.match(a.weekKey, /^\d{4}-W\d{2}$/);
  assert.equal(a.daily.length, 3);
  assert.equal(a.weekly.length, 3);
  const allowed = new Set(['missions', 'escapes', 'kills', 'score', 'wins', 'quick_escape']);
  const ids = new Set();
  for (const ch of [...a.daily, ...a.weekly]) {
    assert.ok(!ids.has(ch.id), `duplicate challenge id ${ch.id}`);
    ids.add(ch.id);
    assert.ok(allowed.has(ch.metric));
    assert.ok(Number.isInteger(ch.target) && ch.target > 0);
    assert.ok(ch.title && ch.desc && !ch.desc.includes('{'));
    if (ch.metric === 'quick_escape') assert.ok(Number.isFinite(ch.bound) && ch.bound > 0);
  }
  assert.ok(a.daily.every((c) => c.id.startsWith(`daily-${a.dayKey}-`)));
  assert.ok(a.weekly.every((c) => c.id.startsWith(`weekly-${a.weekKey}-`)));
  assert.ok(a.dailyStart < a.dailyEnd && a.weeklyStart < a.weeklyEnd);
  assert.equal(a.dailyEnd - a.dailyStart, 86400000);
  assert.equal(a.weeklyEnd - a.weeklyStart, 7 * 86400000);
  assert.ok(Number.isInteger(a.weeklyEnd) && Number.isInteger(a.dailyEnd));
  // Different days must rotate at least one daily challenge across a week and mention the day in ids.
  const day2 = getChallenges(fixed + 86400000);
  assert.equal(day2.dayKey, '2026-12-23');
  assert.ok(day2.daily.every((c) => c.id.includes('2026-12-23')));
  const pools = new Set();
  for (let i = 0; i < 10; i++) {
    const c = getChallenges(fixed + i * 86400000);
    assert.equal(c.daily.length, 3);
    pools.add(c.daily.map((d) => d.metric).sort().join(','));
  }
  assert.ok(pools.size > 1, 'daily sets should rotate');
  assert.equal(utcDayKey(fixed), '2026-12-22');
  assert.equal(utcWeekKey(Date.UTC(2026, 11, 21)), utcWeekKey(Date.UTC(2026, 11, 22)));
  assert.notEqual(utcWeekKey(Date.UTC(2026, 11, 21)), utcWeekKey(Date.UTC(2026, 11, 28)));
});

test('challengeProgress computes every metric including quick_escape boundary', () => {
  const runs = [
    { escaped: true, kills: 6, score: 900, won: true, duration: 200 },
    { escaped: true, kills: 4, score: 600, won: false, duration: 240 },
    { escaped: false, kills: 10, score: 500, won: false, duration: 300 },
  ];
  const p = (metric, target = 100, bound) => challengeProgress({ metric, target, bound }, runs);
  assert.deepEqual({ value: p('missions', 2).value, done: p('missions', 2).done }, { value: 3, done: true });
  assert.equal(p('escapes', 2).value, 2);
  assert.equal(p('kills', 20).value, 20);
  assert.equal(p('kills', 30).done, false);
  assert.equal(p('score', 3000).value, 2000);
  assert.equal(p('wins', 1).value, 1);
  const quick = p('quick_escape', 2, 240);
  assert.equal(quick.value, 2, 'escape at exactly the bound counts');
  assert.equal(quick.done, true);
  assert.equal(p('quick_escape', 2, 199).value, 0);
  const partial = p('kills', 20);
  assert.equal(partial.progress, 20);
  assert.equal(partial.pct, 100);
  const half = p('score', 4000);
  assert.equal(half.progress, 2000);
  assert.equal(half.pct, 50);
  assert.equal(half.done, false);
  const empty = challengeProgress({ metric: 'missions', target: 2 }, []);
  assert.equal(empty.value, 0);
  assert.equal(empty.pct, 0);
});

test('validateRunResult accepts plausible coop runs', () => {
  const ctx = { elapsedSec: 130, killLimit: 15, roundMinutes: 6 };
  const ok = validateRunResult({
    mode: 'coop', outcome: 'complete', duration: 120,
    players: [{ pid: 'p1', callsign: 'Ace', kills: 5, deaths: 1, score: 2400, escaped: true }],
  }, ctx);
  assert.equal(ok.ok, true);
  const fail = validateRunResult({
    mode: 'coop', outcome: 'failed', duration: 95,
    players: [{ pid: 'p1', callsign: 'Ace', kills: 2, deaths: 2, score: 400, escaped: false }],
  }, { elapsedSec: 100 });
  assert.equal(fail.ok, true);
});

test('validateRunResult rejects impossible or contradictory results', () => {
  const base = { mode: 'coop', outcome: 'complete', duration: 120, players: [{ pulls: 0, pid: 'p1', kills: 4, deaths: 1, score: 1200, escaped: true }] };
  assert.equal(validateRunResult({ ...base, mode: 'bogus' }, {}).reason, 'bad_mode');
  assert.equal(validateRunResult({ ...base, outcome: 'anarchy' }, {}).reason, 'bad_outcome');
  assert.equal(validateRunResult({ ...base, duration: -5 }, {}).reason, 'bad_duration');
  assert.equal(validateRunResult({ ...base, players: [] }, {}).reason, 'no_players');
  assert.equal(validateRunResult({ ...base, players: Array.from({ length: 9 }, () => ({ escaped: true })) }, {}).reason, 'too_many_players');
  assert.equal(validateRunResult({ ...base, players: [{ ...base.players[0], escaped: false }] }, {}).reason, 'complete_without_escape');
  assert.equal(validateRunResult({ ...base, duration: 5 }, {}).reason, 'too_fast_to_escape');
  assert.equal(validateRunResult({ ...base, duration: 8 }, {}).ok, true, 'eight seconds is the escape floor');
  assert.equal(validateRunResult({ ...base, duration: 200 }, { elapsedSec: 100 }).reason, 'duration_exceeds_match_clock');
  assert.equal(validateRunResult(base, { elapsedSec: 130 }).ok, true, 'tolerance allows 60 seconds of slack');
  assert.equal(validateRunResult({ ...base, players: [{ ...base.players[0], kills: 500 }] }, { elapsedSec: 130 }).reason, 'impossible_kills');
  assert.equal(validateRunResult({ ...base, players: [{ ...base.players[0], score: 10 ** 8 }] }, { elapsedSec: 130 }).reason, 'impossible_score');
  assert.equal(validateRunResult({ ...base, players: [{ ...base.players[0], kills: -1 }] }, { elapsedSec: 130 }).reason, 'negative_stat');
  assert.equal(validateRunResult({ ...base, players: [{ ...base.players[0], deaths: -2 }] }, { elapsedSec: 130 }).reason, 'negative_stat');
});

test('validateRunResult checks anarchy and team win conditions', () => {
  // Every PvP kill needs a pilot death in the same match, so deaths >= kills in valid fixtures.
  const anarchyPlayers = [
    { pid: 'p1', kills: 15, deaths: 14, score: 4200 },
    { pid: 'p2', kills: 9, deaths: 12, score: 2100 },
  ];
  const ok = validateRunResult({ mode: 'anarchy', outcome: 'anarchy', duration: 240, winner: 'p1', players: anarchyPlayers }, { elapsedSec: 250, killLimit: 15, roundMinutes: 6 });
  assert.equal(ok.ok, true);
  const noWinner = validateRunResult({ mode: 'anarchy', outcome: 'anarchy', duration: 240, winner: '', players: anarchyPlayers }, { elapsedSec: 250 });
  assert.equal(noWinner.reason, 'missing_winner');
  const below = validateRunResult({
    mode: 'anarchy', outcome: 'anarchy', duration: 120, winner: 'p1',
    players: [{ pid: 'p1', kills: 10, deaths: 10 }, { pid: 'p2', kills: 5, deaths: 6 }],
  }, { elapsedSec: 130, killLimit: 15, roundMinutes: 0 });
  assert.equal(below.reason, 'winner_below_kill_limit');
  const timed = validateRunResult({
    mode: 'anarchy', outcome: 'anarchy', duration: 360, winner: 'p1',
    players: [{ pid: 'p1', kills: 10, deaths: 10 }, { pid: 'p2', kills: 5, deaths: 6 }],
  }, { elapsedSec: 370, killLimit: 15, roundMinutes: 6 });
  assert.equal(timed.ok, true, 'timer expiry can decide a match below the kill limit');

  const teamPlayers = [
    { pid: 'a', team: 0, kills: 5, deaths: 4, score: 1000 },
    { pid: 'b', team: 0, kills: 10, deaths: 6, score: 3000 },
    { pid: 'c', team: 1, kills: 6, deaths: 12, score: 1500 },
  ];
  const teamOk = validateRunResult({ mode: 'team', outcome: 'anarchy', duration: 300, winner: 'team:0', winnerTeam: 0, players: teamPlayers }, { elapsedSec: 310, killLimit: 15, roundMinutes: 6 });
  assert.equal(teamOk.ok, true);
  const teamShortPlayers = [
    { pid: 'a', team: 0, kills: 3, deaths: 3, score: 600 },
    { pid: 'b', team: 0, kills: 4, deaths: 4, score: 900 },
    { pid: 'c', team: 1, kills: 2, deaths: 6, score: 500 },
  ];
  const teamShort = validateRunResult({ mode: 'team', outcome: 'anarchy', duration: 120, winner: 'team:0', winnerTeam: 0, players: teamShortPlayers }, { elapsedSec: 130, killLimit: 15, roundMinutes: 0 });
  assert.equal(teamShort.reason, 'winner_below_kill_limit');
  const teamMissing = validateRunResult({ mode: 'team', outcome: 'anarchy', duration: 300, winner: 'team:0', players: teamPlayers }, { elapsedSec: 310, killLimit: 15, roundMinutes: 6 });
  assert.equal(teamMissing.reason, 'missing_winner_team');
  const teamBadOutcome = validateRunResult({ mode: 'team', outcome: 'complete', winnerTeam: 0, duration: 300, players: teamPlayers }, {});
  assert.equal(teamBadOutcome.reason, 'bad_outcome');
});

test('validateRunResult rejects PvP results where kills exceed deaths', () => {
  const ctx = { elapsedSec: 250, killLimit: 15, roundMinutes: 6 };
  const inflated = validateRunResult({
    mode: 'anarchy', outcome: 'anarchy', duration: 240, winner: 'p1',
    players: [{ pid: 'p1', kills: 15, deaths: 3, score: 4200 }, { pid: 'p2', kills: 9, deaths: 4, score: 2100 }],
  }, ctx);
  assert.equal(inflated.ok, false);
  assert.equal(inflated.reason, 'kills_exceed_deaths');
  const oneOver = validateRunResult({
    mode: 'anarchy', outcome: 'anarchy', duration: 240, winner: 'p1',
    players: [{ pid: 'p1', kills: 11, deaths: 10, score: 1000 }, { pid: 'p2', kills: 2, deaths: 2, score: 200 }],
  }, ctx);
  assert.equal(oneOver.reason, 'kills_exceed_deaths');
  const equal = validateRunResult({
    mode: 'anarchy', outcome: 'anarchy', duration: 240, winner: 'p1',
    players: [{ pid: 'p1', kills: 15, deaths: 15, score: 1000 }, { pid: 'p2', kills: 2, deaths: 2, score: 200 }],
  }, ctx);
  assert.equal(equal.ok, true, 'kills equal to deaths is allowed');
  const teamInflated = validateRunResult({
    mode: 'team', outcome: 'anarchy', duration: 300, winner: 'team:0', winnerTeam: 0,
    players: [{ pid: 'a', team: 0, kills: 5, deaths: 1 }, { pid: 'b', team: 0, kills: 10, deaths: 2 }, { pid: 'c', team: 1, kills: 6, deaths: 5 }],
  }, { elapsedSec: 310, killLimit: 15, roundMinutes: 6 });
  assert.equal(teamInflated.reason, 'kills_exceed_deaths');
  // Co-op kills are robots, so the PvP cross-check must not apply there.
  const coop = validateRunResult({
    mode: 'coop', outcome: 'complete', duration: 120,
    players: [{ pid: 'p1', callsign: 'Ace', kills: 30, deaths: 0, score: 2400, escaped: true }],
  }, { elapsedSec: 130 });
  assert.equal(coop.ok, true);
});

test('cleanChat strips markup, collapses space, truncates and masks profanity', () => {
  assert.equal(cleanChat('  hello   crew  '), 'hello crew');
  assert.equal(cleanChat('a < b > c'), 'a b c');
  assert.equal(cleanChat('line\u0000one\u001f'), 'line one');
  assert.equal(cleanChat('fuck this'), '**** this');
  assert.equal(cleanChat('FUCK'), '****');
  assert.equal(cleanChat('classic assessment'), 'classic assessment');
  assert.equal(cleanChat('abcdefghij', 5), 'abcde');
  assert.equal(cleanChat(null), '');
  assert.equal(cleanChat(undefined), '');
  assert.ok(cleanChat('what the shit', 140).includes('****'));
});

test('keybind table and key labels behave', () => {
  const ids = KEY_ACTIONS.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(KEY_ACTIONS.length >= 12);
  for (const a of KEY_ACTIONS) {
    assert.ok(a.label && DEFAULT_KEYBINDS[a.id] === a.def);
    assert.equal(normalizeKeybinds({ [a.id]: a.def })[a.id], a.def);
  }
  const custom = normalizeKeybinds({ forward: 'KeyI', back: 'NotAKey', flare: 'Mouse0', map: 'KeyO', boosting: '<script>' });
  assert.equal(custom.forward, 'KeyI');
  assert.equal(custom.back, 'KeyS', 'junk value keeps the default');
  assert.equal(custom.flare, 'Mouse0');
  assert.equal(custom.map, 'KeyO');
  assert.equal(custom.boosting, DEFAULT_KEYBINDS.boosting);
  assert.deepEqual(normalizeKeybinds(null), DEFAULT_KEYBINDS);
  assert.equal(keyLabel('KeyW'), 'W');
  assert.equal(keyLabel('Mouse0'), 'LMB');
  assert.equal(keyLabel('Mouse2'), 'RMB');
  assert.equal(keyLabel('Digit1'), '1');
  assert.equal(keyLabel('ShiftLeft'), 'L-Shift');
  assert.equal(keyLabel('ArrowUp'), 'Up');
  assert.equal(keyLabel(''), '—');
});

test('friend codes, palettes and safety reasons normalize', () => {
  assert.equal(normalizeFriendCode('ab-12cd'), 'AB12CD');
  assert.equal(normalizeFriendCode('zz!@#$%^&*()'), 'ZZ');
  assert.equal(normalizeFriendCode(null), '');
  assert.ok(PALETTES.includes('default') && PALETTES.includes('deuteranopia') && PALETTES.includes('high-contrast'));
  assert.ok(SAFETY_REASONS.includes('abuse') && SAFETY_REASONS.includes('cheating'));
});

test('objectives, hazards and boss constants are well-formed', () => {
  assert.deepEqual(OBJECTIVE_IDS.slice().sort(), ['blackbox', 'core', 'drill', 'heist']);
  for (const id of OBJECTIVE_IDS) {
    assert.equal(OBJECTIVES[id].id, id);
    assert.ok(OBJECTIVES[id].name && OBJECTIVES[id].desc);
  }
  assert.ok(Object.keys(HAZARD_TYPES).length >= 3);
  for (const h of Object.values(HAZARD_TYPES)) {
    assert.ok(h.id && h.name);
    assert.ok(Number.isFinite(h.radius) && h.radius > 1);
    assert.ok(Number.isFinite(h.dps) && h.dps > 0);
  }
  assert.ok(BOSS.name && BOSS.hpMult > 1 && BOSS.score > 0);
  assert.ok(Array.isArray(BOSS.phases) && BOSS.phases.length >= 2);
  assert.ok(BOSS.phases[0].at > BOSS.phases[1].at);
  assert.ok(BOSS.phases[1].fireRate > BOSS.phases[0].fireRate);
});

test('pickOpenRoom prefers open lobbies with the most pilots', () => {
  const rooms = [
    { code: 'AAAA', status: 'playing', members: 4, maxPlayers: 8 },
    { code: 'BBBB', status: 'lobby', members: 2, maxPlayers: 4 },
    { code: 'CCCC', status: 'lobby', members: 3, maxPlayers: 8 },
    { code: 'DDDD', status: 'lobby', members: 4, maxPlayers: 4 },
  ];
  assert.equal(pickOpenRoom(rooms).code, 'CCCC');
  assert.equal(pickOpenRoom([rooms[0]]).code, 'AAAA');
  assert.equal(pickOpenRoom([rooms[3]]), null);
  assert.equal(pickOpenRoom([]), null);
  assert.equal(pickOpenRoom(null), null);
});

test('offlineImportRuns builds a sanitized import payload', () => {
  const runs = [
    { mode: 'coop', mapId: 'trench', outcome: 'complete', duration: 300.7, xpGained: 999, importRun: { mode: 'coop', mapId: 'trench', difficulty: 'ace', outcome: 'complete', score: 4200.9, kills: 12.8, duration: 301.2, escaped: true, won: true } },
    { mode: 'anarchy', mapId: 'arena', outcome: 'anarchy', score: 10, duration: 80, won: 1, players: [] },
    { mode: 'team', mapId: 'nope', outcome: 'anarchy', duration: 0, won: 0, players: [{ pid: 'p1', score: 900, kills: 4, escaped: 0 }] },
    { mode: 'bad', mapId: 'arena', outcome: 'anarchy' },
  ];
  const out = offlineImportRuns(runs, 'p1');
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], { mode: 'coop', mapId: 'trench', difficulty: 'ace', outcome: 'complete', score: 4200, kills: 12, duration: 301, escaped: true, won: false });
  assert.equal(out[1].outcome, 'anarchy');
  assert.equal(out[1].difficulty, 'pilot');
  assert.equal(out[1].won, true);
  assert.equal(out[1].mapId, 'arena');
  assert.equal(out[2].score, 900);
  assert.equal(out[2].kills, 4);
  assert.equal(out[2].won, false);
  assert.equal(out[2].escaped, false);
  const many = Array.from({ length: 40 }, (_, i) => ({ mode: 'anarchy', mapId: 'arena', outcome: 'anarchy', score: i }));
  assert.equal(offlineImportRuns(many).length, 30);
  assert.deepEqual(offlineImportRuns(undefined), []);
});

test('crewScale grows with crew size, clamps to 1..8 and stays linear', () => {
  assert.deepEqual(crewScale(1), { crew: 1, reactor: 1, robotHp: 1, robotDmg: 1 });
  assert.deepEqual(crewScale(0), { crew: 1, reactor: 1, robotHp: 1, robotDmg: 1 });
  assert.deepEqual(crewScale(-4), { crew: 1, reactor: 1, robotHp: 1, robotDmg: 1 });
  assert.deepEqual(crewScale(undefined), { crew: 1, reactor: 1, robotHp: 1, robotDmg: 1 });
  assert.deepEqual(crewScale('nope'), { crew: 1, reactor: 1, robotHp: 1, robotDmg: 1 });
  for (let n = 1; n <= 8; n++) {
    const s = crewScale(n);
    assert.equal(s.crew, n);
    assert.ok(Math.abs(s.reactor - (1 + 0.35 * (n - 1))) < 1e-9, `reactor at crew ${n}`);
    assert.ok(Math.abs(s.robotHp - (1 + 0.1 * (n - 1))) < 1e-9, `robotHp at crew ${n}`);
    assert.ok(Math.abs(s.robotDmg - (1 + 0.06 * (n - 1))) < 1e-9, `robotDmg at crew ${n}`);
    if (n > 1) {
      const prev = crewScale(n - 1);
      assert.ok(s.reactor > prev.reactor && s.robotHp > prev.robotHp && s.robotDmg > prev.robotDmg, 'monotonic');
    }
  }
  const eight = crewScale(8);
  assert.ok(Math.abs(eight.reactor - 3.45) < 1e-9);
  assert.ok(Math.abs(eight.robotHp - 1.7) < 1e-9);
  assert.ok(Math.abs(eight.robotDmg - 1.42) < 1e-9);
  assert.deepEqual(crewScale(99), eight, 'clamped at 8');
  assert.equal(crewScale(3.9).crew, 3, 'floored');
});

test('normalizeModifier keeps known values and limits meltdown to Mine Run', () => {
  assert.equal(MAX_WINGMEN, 4);
  assert.ok(MODIFIERS.meltdown.coopOnly);
  for (const id of ['none', 'hazard', 'shield']) {
    for (const mode of ['coop', 'anarchy', 'team']) assert.equal(normalizeModifier(id, mode), id, `${id} in ${mode}`);
  }
  assert.equal(normalizeModifier('meltdown', 'coop'), 'meltdown');
  assert.equal(normalizeModifier('meltdown', 'anarchy'), 'none');
  assert.equal(normalizeModifier('meltdown', 'team'), 'none');
  for (const bad of ['', null, undefined, 'HAZARD', 'storm', 'toString', '__proto__', 7]) {
    assert.equal(normalizeModifier(bad, 'coop'), 'none', `bad modifier ${String(bad)}`);
  }
});

test('dailyConfig is deterministic per UTC day and picks valid rules', () => {
  const morning = Date.UTC(2026, 11, 23, 0, 0, 5);
  const evening = Date.UTC(2026, 11, 23, 23, 59, 55);
  const a = dailyConfig(morning);
  const b = dailyConfig(evening);
  assert.deepEqual(a, b, 'same UTC day gives the same seed, map and rules');
  assert.equal(dailyKey(morning), '2026-12-23');
  assert.equal(a.dayKey, '2026-12-23');
  assert.equal(a.mode, 'coop');
  assert.ok(DAILY_MAPS.includes(a.mapId));
  assert.ok(DAILY_OBJECTIVES.includes(a.objective));
  assert.ok(DAILY_DIFFICULTIES.includes(a.difficulty));
  assert.ok(DAILY_MODIFIERS.includes(a.modifier));
  assert.equal(a.relays, true);
  assert.equal(a.boss, true);
  assert.equal(a.hazards, true);
  assert.ok(Number.isInteger(a.seed) && a.seed > 0 && a.seed <= 0xffffffff);
  assert.equal(a.escapeSeconds, a.modifier === 'meltdown' ? 45 : ESCAPE_SECONDS);
  assert.equal(a.endsAt, Date.UTC(2026, 11, 24));
  assert.equal(dailyEndsAt(morning), Date.UTC(2026, 11, 24));
  assert.equal(dayNumber('2026-12-23') - dayNumber('2026-12-22'), 1);
  assert.equal(dayNumber('bogus'), 0);

  const next = dailyConfig(morning + 86400000);
  assert.equal(next.dayKey, '2026-12-24');
  assert.notEqual(next.seed, a.seed, 'seed rotates each day');
  assert.equal(dailyConfig(0).dayKey, '1970-01-01');
  assert.equal(dailyConfig(0).endsAt, 86400000);

  // Over five days the board rotates through every map and never leaves the allowed pools.
  const maps = new Set();
  for (let i = 0; i < 5; i++) {
    const c = dailyConfig(Date.UTC(2026, 11, 20 + i, 12));
    assert.ok(DAILY_MAPS.includes(c.mapId));
    assert.ok(DAILY_OBJECTIVES.includes(c.objective));
    assert.ok('none hazard shield meltdown'.split(' ').includes(c.modifier));
    assert.ok(['cadet', 'pilot', 'ace'].includes(c.difficulty));
    assert.ok(c.seed > 0);
    assert.equal(c.endsAt, Date.UTC(2026, 11, 21 + i));
    maps.add(c.mapId);
  }
  assert.equal(maps.size, 5, 'each of the five mines hosts a daily run inside five days');
  assert.deepEqual(DAILY_MAPS.slice().sort(), ['abyss', 'arena', 'circuit', 'spire', 'trench']);
});

test('leaderboard season helpers use UTC calendar months', () => {
  const now = Date.UTC(2026, 11, 23, 10, 0, 0);
  assert.equal(seasonKey(now), '2026-12');
  assert.equal(seasonKey(Date.UTC(2026, 0, 1, 0, 0, 0)), '2026-01');
  assert.equal(seasonKey(Date.UTC(2025, 11, 31, 23, 59, 59)), '2025-12');

  for (const ok of ['2026-01', '2026-09', '2026-10', '2026-11', '2026-12', '2025-12']) assert.equal(isSeasonKey(ok), true, ok);
  for (const bad of ['', 'all', '2026-00', '2026-13', '2026-1', '2026-012', '26-12', '2026/12', ' 2026-12', null, undefined, 202612]) assert.equal(isSeasonKey(bad), false, String(bad));

  const dec = seasonRange('2026-12');
  assert.deepEqual(dec, { key: '2026-12', start: Date.UTC(2026, 11, 1), end: Date.UTC(2027, 0, 1), label: 'December 2026' });
  const jan = seasonRange('2026-01');
  assert.deepEqual(jan, { key: '2026-01', start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 1, 1), label: 'January 2026' });
  assert.ok(dec.end - dec.start === 31 * 86400000);
  assert.ok(jan.end - jan.start === 31 * 86400000);
  assert.equal(seasonRange('2026-02').end - seasonRange('2026-02').start, 28 * 86400000, '2026 is not a leap year');
  assert.equal(seasonRange('2024-02').end - seasonRange('2024-02').start, 29 * 86400000, '2024 is a leap year');
  assert.equal(seasonRange('all'), null);
  assert.equal(seasonRange('2026-13'), null);
  assert.equal(seasonLabel('2026-12'), 'December 2026');
  assert.equal(seasonLabel('2026-01'), 'January 2026');
  assert.equal(seasonLabel('all'), 'all');

  assert.deepEqual(recentSeasonKeys(now, 6), ['2026-11', '2026-10', '2026-09', '2026-08', '2026-07', '2026-06']);
  assert.deepEqual(recentSeasonKeys(Date.UTC(2026, 0, 15), 3), ['2025-12', '2025-11', '2025-10'], 'crosses the year boundary');
  assert.deepEqual(recentSeasonKeys(Date.UTC(2026, 2, 31), 1), ['2026-02']);
  assert.deepEqual(recentSeasonKeys(now, 0), []);
  assert.deepEqual(recentSeasonKeys(now, -2), []);
});
