import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ULTIMATES, ultimateFor, ultChargeForDamage, ultChargeForKill, ultChargeAdd, isUltReady,
  EVOLUTIONS, evolutionFor, isEvolvedWeapon, evolvedWeapon, weaponDisplayName, EVOLUTION_IDS,
  FINISHER, RAID, LEVIATHAN, isRaidMode, leviathanHp, SUDDEN_DEATH,
  HEIST, isHeistObjective, MINE_EVENTS, MINE_EVENT_IDS, pickMineEvent, caveInImpacts,
  eventFlightTuning, eventBotTuning, eventHazardTuning, MINE_EVENT_TIMING,
  PROPS, PROP_IDS, COMMUNITY_RAID, communityRaidDamage, communityRaidPct, musicIntensityFor,
} from '../src/shared/epic.js';
import { WEAPONS } from '../src/shared/config.js';
const WEAPON_IDS = WEAPONS.map((w) => w.id);

test('every ship class has its own ultimate', () => {
  for (const cls of ['scout', 'vanguard', 'juggernaut']) {
    const u = ultimateFor(cls);
    assert.equal(u, ULTIMATES[cls]);
    assert.ok(u.name && u.desc && u.id);
    assert.equal(u.chargeMax, 100);
  }
  assert.equal(ultimateFor('unknown'), ULTIMATES.vanguard);
  assert.equal(new Set(Object.values(ULTIMATES).map((u) => u.id)).size, 3);
});

test('ultimate charge helpers clamp and scale', () => {
  assert.equal(ultChargeForDamage(0), 0);
  assert.equal(ultChargeForDamage(-5), 0);
  assert.ok(ultChargeForDamage(100) > ultChargeForKill());
  assert.equal(ultChargeAdd(95, 20), 100);
  assert.equal(ultChargeAdd(10, 20), 30);
  assert.equal(ultChargeAdd(10, -50), 0);
  assert.equal(ultChargeAdd('bad', 'bad'), 0);
  assert.equal(isUltReady(100), true);
  assert.equal(isUltReady(99.9), false);
});

test('each of the 8 weapons has an evolution with level 5 tuning', () => {
  assert.equal(EVOLUTION_IDS.length, 8);
  for (const id of EVOLUTION_IDS) {
    const evo = evolutionFor(id);
    assert.ok(evo.name && evo.desc && evo.tuning && typeof evo.tuning === 'object');
    assert.equal(evo.name === '', false);
  }
  assert.equal(EVOLUTION_IDS.length, WEAPON_IDS.length);
  for (const id of WEAPON_IDS) assert.ok(EVOLUTIONS[id], `missing evolution for ${id}`);
  assert.equal(isEvolvedWeapon(4), false);
  assert.equal(isEvolvedWeapon(5), true);
  assert.equal(weaponDisplayName('Railgun', 'railgun', 4), 'Railgun');
  assert.equal(weaponDisplayName('Railgun', 'railgun', 5), 'Nova Lance');
});

test('evolvedWeapon merges stats without touching the base spec', () => {
  const base = WEAPONS.find((w) => w.id === 'pulse');
  const before = { ...base };
  const plain = evolvedWeapon(base, 'pulse', 3);
  assert.equal(plain.evolved, false);
  assert.equal(plain.dmg, base.dmg);
  const evo = evolvedWeapon(base, 'pulse', 5);
  assert.equal(evo.evolved, true);
  assert.equal(evo.evoName, 'Twin Storm');
  assert.equal(evo.shots, 2);
  assert.ok(evo.dmg > base.dmg);
  assert.ok(evo.rate > base.rate);
  assert.deepEqual(base, before);
  const spread = evolvedWeapon(WEAPONS.find((w) => w.id === 'spread'), 'spread', 5);
  assert.equal(spread.shots, 5);
  assert.ok(spread.splash > 0);
  const rail = evolvedWeapon(WEAPONS.find((w) => w.id === 'railgun'), 'railgun', 5);
  assert.equal(rail.pierce, 5);
  assert.equal(evolvedWeapon(base, 'pulse', 5).color, EVOLUTIONS.pulse.tuning.color);
});

test('raid, Leviathan, sudden death and heist rules are consistent', () => {
  assert.equal(RAID.modeId, 'raid');
  assert.equal(isRaidMode('raid'), true);
  assert.equal(isRaidMode('coop'), false);
  assert.equal(RAID.relays, 2);
  assert.equal(RAID.stages.length, 3);
  assert.equal(LEVIATHAN.kind, 'leviathan');
  assert.ok(LEVIATHAN.phases.length >= 2);
  assert.ok(leviathanHp(4) > leviathanHp(1));
  assert.equal(leviathanHp(99), leviathanHp(8));
  assert.equal(leviathanHp(0), leviathanHp(1));
  assert.equal(SUDDEN_DEATH.bossKind, 'warden');
  assert.ok(SUDDEN_DEATH.wave >= 1);
  assert.equal(isHeistObjective('heist'), true);
  assert.equal(isHeistObjective('core'), false);
  assert.ok(HEIST.pickupRadius > 0 && HEIST.carrySpeedMult < 1);
  assert.ok(FINISHER.slowScale > 0 && FINISHER.slowScale < 1 && FINISHER.durationMs > 0);
});

test('mine events are deterministic, varied and avoid repeats', () => {
  assert.equal(MINE_EVENT_IDS.length, 4);
  for (const id of MINE_EVENT_IDS) assert.ok(MINE_EVENTS[id].name && MINE_EVENTS[id].durationMs > 0);
  const a = pickMineEvent(1234, 0, '');
  const b = pickMineEvent(1234, 0, '');
  assert.equal(a, b);
  assert.ok(MINE_EVENT_IDS.includes(a));
  const seen = new Set();
  for (let i = 0; i < 24; i++) seen.add(pickMineEvent(77, i, ''));
  assert.equal(seen.size, 4);
  for (const id of MINE_EVENT_IDS) {
    let prev = id;
    for (let i = 0; i < 10; i++) {
      const next = pickMineEvent(9, i, prev);
      assert.notEqual(next, prev);
      prev = next;
    }
  }
  assert.ok(MINE_EVENT_TIMING.firstDelayMs > 0 && MINE_EVENT_TIMING.gapMinMs > 0);
});

test('cave-in impacts are deterministic and near room centers', () => {
  const centers = [[10, 2, 10], [-20, 2, 5], [0, 2, -30], [40, 2, 0], [12, 2, -12]];
  const a = caveInImpacts(centers, 4242, 4);
  const b = caveInImpacts(centers, 4242, 4);
  assert.deepEqual(a, b);
  assert.equal(a.length, 4);
  assert.equal(new Set(a.map((p) => p.join(','))).size, 4);
  for (const p of a) {
    assert.equal(p.length, 3);
    assert.ok(p.every(Number.isFinite));
    assert.ok(centers.some((c) => Math.abs(c[0] - p[0]) <= 3.001 && Math.abs(c[2] - p[2]) <= 3.001));
  }
  assert.deepEqual(caveInImpacts([], 1, 4), []);
  assert.deepEqual(caveInImpacts(null, 1, 4), []);
  // An explicit 0 (or negative) count means no impacts; a missing or non-numeric count uses the default.
  assert.deepEqual(caveInImpacts(centers, 4242, 0), []);
  assert.deepEqual(caveInImpacts(centers, 4242, -3), []);
  assert.equal(caveInImpacts(centers, 4242, 2).length, 2);
  assert.equal(caveInImpacts(centers, 4242, 'nope').length, MINE_EVENTS.cavein.impacts);
  assert.equal(caveInImpacts(centers, 4242, null).length, MINE_EVENTS.cavein.impacts);
  assert.equal(caveInImpacts(centers, 4242, 2.9).length, 2);
});

test('event tuning helpers return neutral values for other events', () => {
  assert.equal(eventFlightTuning('grav').speedMult, MINE_EVENTS.grav.speedMult);
  assert.ok(eventFlightTuning('grav').upAccel > 0);
  assert.deepEqual(eventFlightTuning('none'), { upAccel: 0, speedMult: 1, dampingMult: 1 });
  assert.ok(eventBotTuning('blackout').speedMult < 1);
  assert.deepEqual(eventBotTuning('grav'), { speedMult: 1, rateMult: 1 });
  assert.equal(eventHazardTuning('lava').dmgMult, 2);
  assert.deepEqual(eventHazardTuning('cavein'), { dmgMult: 1, radiusMult: 1 });
});

test('destructible props have sane tuning', () => {
  assert.deepEqual(PROP_IDS.sort(), ['crate', 'fuel']);
  assert.ok(PROPS.fuel.blastRadius > 0 && PROPS.fuel.blastDmg > 0 && PROPS.fuel.shipDmg > 0);
  assert.ok(PROPS.fuel.hp > 0 && PROPS.crate.hp > 0);
  assert.equal(PROPS.crate.blastRadius, 0);
  assert.ok(PROPS.crate.score > PROPS.fuel.score);
  assert.ok(PROPS.count >= 4);
});

test('community raid damage is bounded and rewards play', () => {
  assert.ok(COMMUNITY_RAID.maxHp > 0 && COMMUNITY_RAID.rewardThreshold > 0);
  assert.equal(communityRaidDamage(), 0);
  const push = communityRaidDamage({ mode: 'coop', score: 4000, kills: 25, escaped: true, won: true });
  assert.ok(push > 500);
  assert.ok(communityRaidDamage({ mode: 'raid', score: 4000, kills: 25, escaped: true, won: true, duration: 400 }) > push);
  assert.ok(communityRaidDamage({ score: 1e12, kills: 1e9, escaped: true, won: true }) <= 3000);
  assert.equal(communityRaidPct(100000, 100000), 0);
  assert.equal(communityRaidPct(50000, 100000), 50);
  assert.equal(communityRaidPct(0, 100000), 100);
  assert.equal(communityRaidPct(-5, 0), 100);
});

test('adaptive music intensity follows danger', () => {
  assert.equal(musicIntensityFor({}), 0);
  assert.equal(musicIntensityFor({ botsNear: true }), 1);
  assert.equal(musicIntensityFor({ enemiesFiring: true }), 1);
  assert.equal(musicIntensityFor({ lowShield: true }), 1);
  assert.equal(musicIntensityFor({ escapeActive: true }), 2);
  assert.equal(musicIntensityFor({ bossPhase: 2 }), 2);
  assert.equal(musicIntensityFor({ escapeActive: true, botsNear: true }), 2);
});
