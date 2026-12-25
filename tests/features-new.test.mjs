// New gameplay features: extra weapons, weapon auto-upgrades, upgrade cards, Survival mode,
// new robot kinds (Stinger, Bulwark, Seeder) and the optional Intel Core objective.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WEAPONS, PRIMARY_WEAPONS, SECONDARY_WEAPONS, isSecondaryWeapon, isHomingWeapon, isHeavyWeapon,
  primarySlot, secondarySlot, secondaryWeaponAt, BOT_TYPES, SURVIVAL, MODES,
} from '../src/shared/config.js';
import {
  LOADOUTS, MAX_WEAPON_LEVEL, WEAPON_LEVEL_THRESHOLDS, weaponLevelForXp, weaponLevelMult, weaponRateMult,
  UPGRADES, UPGRADE_IDS, rollUpgrades, INTEL, runXp, validateRunResult, offlineImportRuns,
  validateReplayShape, REPLAY_VERSION,
} from '../src/shared/features.js';
import { createWorld, isPveMode } from '../src/game/level.js';
import { HostSim, isFrontalHit } from '../src/game/host.js';

function inside(cell, p, margin = 0) {
  for (let i = 0; i < 3; i++) if (p[i] < cell.c[i] - cell.h[i] + margin || p[i] > cell.c[i] + cell.h[i] - margin) return false;
  return true;
}

function survivalWorld(seed = 1234, extraRules = {}) {
  return createWorld(seed, 'survival', 'pilot', { mapId: 'arena', rules: { hazards: false, ...extraRules } });
}

function playersAt(world, pid = 'p1', pos = null) {
  const p = pos || world.startSpawns[0]?.p || [0, 0, 0];
  return new Map([[pid, { alive: true, p: [...p] }]]);
}

// ---------------------------------------------------------------------------
// Weapons registry
// ---------------------------------------------------------------------------
test('weapons registry exposes 8 weapons with consistent slots and helpers', () => {
  assert.equal(WEAPONS.length, 8);
  WEAPONS.forEach((spec, i) => {
    assert.equal(spec.w, i, `w index ${i}`);
    assert.ok(spec.id && spec.name && spec.short && spec.css);
    assert.ok(['primary', 'secondary'].includes(spec.slot), `${spec.id} slot`);
    for (const key of ['rate', 'dmg', 'speed', 'life', 'radius']) {
      assert.ok(Number.isFinite(spec[key]) && spec[key] > 0, `${spec.id}.${key}`);
    }
  });
  assert.deepEqual(PRIMARY_WEAPONS, [0, 1, 2, 5]);
  assert.deepEqual(SECONDARY_WEAPONS, [3, 4, 6, 7]);
  for (const w of PRIMARY_WEAPONS) {
    assert.equal(WEAPONS[w].slot, 'primary');
    assert.equal(primarySlot(w), PRIMARY_WEAPONS.indexOf(w));
    assert.equal(isSecondaryWeapon(w), false);
  }
  for (const w of SECONDARY_WEAPONS) {
    assert.equal(WEAPONS[w].slot, 'secondary');
    assert.equal(isSecondaryWeapon(w), true);
    assert.equal(secondarySlot(w), SECONDARY_WEAPONS.indexOf(w));
    assert.ok(Number.isInteger(WEAPONS[w].ammoMax) && WEAPONS[w].ammoMax > 0, `${WEAPONS[w].id} ammoMax`);
  }
  for (let slot = 0; slot < SECONDARY_WEAPONS.length; slot++) assert.equal(secondaryWeaponAt(slot), SECONDARY_WEAPONS[slot]);
  assert.equal(secondaryWeaponAt(99), SECONDARY_WEAPONS[SECONDARY_WEAPONS.length - 1]);
  assert.equal(secondaryWeaponAt(-3), SECONDARY_WEAPONS[0]);

  assert.equal(isHomingWeapon(4), true);
  assert.equal(isHomingWeapon(7), true);
  assert.equal(isHomingWeapon(0), false);
  assert.equal(isHomingWeapon(5), false);
  assert.equal(isHeavyWeapon(0), false);
  assert.equal(isHeavyWeapon(2), true);
  assert.equal(isHeavyWeapon(3), true);
  assert.equal(isHeavyWeapon(6), true);
  assert.equal(isHeavyWeapon(5), false);

  // New weapons keep their identity from the feature contract.
  assert.equal(WEAPONS[5].id, 'railgun');
  assert.equal(WEAPONS[5].slot, 'primary');
  assert.ok(WEAPONS[5].pierce >= 1, 'railgun pierces');
  assert.equal(WEAPONS[6].id, 'mine');
  assert.equal(WEAPONS[6].mine, true);
  assert.equal(WEAPONS[6].slot, 'secondary');
  assert.equal(WEAPONS[7].id, 'swarm');
  assert.equal(WEAPONS[7].slot, 'secondary');
  assert.equal(WEAPONS[7].homing, true);
  assert.equal(WEAPONS[7].shots, 3);
});

test('every weapon appears in at least one loadout and all loadout indices are valid', () => {
  const primaryCovered = new Set();
  const secondaryCovered = new Set();
  const signatures = new Set();
  for (const lo of Object.values(LOADOUTS)) {
    assert.ok(lo.primaries.length >= 1 && lo.primaries.length <= 3, `${lo.id} primaries count`);
    assert.ok(lo.secondaries.length >= 1 && lo.secondaries.length <= 3, `${lo.id} secondaries count`);
    for (const w of lo.primaries) {
      assert.ok(PRIMARY_WEAPONS.includes(w) && WEAPONS[w].slot === 'primary', `${lo.id}: primary ${w}`);
      primaryCovered.add(w);
    }
    for (const w of lo.secondaries) {
      assert.ok(SECONDARY_WEAPONS.includes(w) && WEAPONS[w].slot === 'secondary', `${lo.id}: secondary ${w}`);
      secondaryCovered.add(w);
    }
    const sig = `${lo.primaries.join(',')}|${lo.secondaries.join(',')}`;
    assert.ok(!signatures.has(sig), 'loadout signatures differ');
    signatures.add(sig);
  }
  assert.deepEqual([...primaryCovered].sort((a, b) => a - b), [...PRIMARY_WEAPONS].sort((a, b) => a - b));
  assert.deepEqual([...secondaryCovered].sort((a, b) => a - b), [...SECONDARY_WEAPONS].sort((a, b) => a - b));
});

// ---------------------------------------------------------------------------
// Weapon auto-upgrade, upgrade cards, survival rules and extraction helpers
// ---------------------------------------------------------------------------
test('weapon level thresholds and multipliers are monotonic and capped', () => {
  assert.equal(MAX_WEAPON_LEVEL, 5);
  assert.deepEqual(WEAPON_LEVEL_THRESHOLDS, [0, 140, 380, 760, 1300]);
  assert.equal(weaponLevelForXp(0), 1);
  assert.equal(weaponLevelForXp(139), 1);
  assert.equal(weaponLevelForXp(140), 2);
  assert.equal(weaponLevelForXp(379), 2);
  assert.equal(weaponLevelForXp(380), 3);
  assert.equal(weaponLevelForXp(759), 3);
  assert.equal(weaponLevelForXp(760), 4);
  assert.equal(weaponLevelForXp(1299), 4);
  assert.equal(weaponLevelForXp(1300), 5);
  assert.equal(weaponLevelForXp(1e9), 5);
  assert.equal(weaponLevelForXp(-50), 1);
  assert.ok(Math.abs(weaponLevelMult(1) - 1) < 1e-9);
  assert.ok(Math.abs(weaponLevelMult(3) - 1.3) < 1e-9);
  assert.ok(Math.abs(weaponLevelMult(5) - 1.6) < 1e-9);
  for (let l = 2; l <= 5; l++) {
    assert.ok(weaponLevelMult(l) > weaponLevelMult(l - 1), `damage mult level ${l}`);
    assert.ok(weaponRateMult(l) > weaponRateMult(l - 1), `rate mult level ${l}`);
  }
  assert.ok(weaponLevelMult(99) <= weaponLevelMult(5) + 1e-9, 'damage mult is capped');
  assert.ok(weaponRateMult(99) <= weaponRateMult(5) + 1e-9, 'rate mult is capped');
  assert.ok(weaponLevelMult(0) >= weaponLevelMult(1) - 1e-9, 'low levels clamp to level 1');
});

test('upgrade cards are well formed and rollUpgrades is deterministic with exclusions', () => {
  assert.equal(UPGRADE_IDS.length, 8);
  for (const id of UPGRADE_IDS) {
    const u = UPGRADES[id];
    assert.equal(u.id, id);
    assert.ok(u.name && u.short && u.glyph, `${id} has display text`);
    assert.ok(Number.isInteger(u.max) && u.max > 0, `${id} max`);
  }
  const a = rollUpgrades('p1|7|0');
  const b = rollUpgrades('p1|7|0');
  assert.deepEqual(a, b, 'same seed gives the same offer');
  assert.equal(a.length, 3);
  assert.equal(new Set(a).size, 3, 'offer has three distinct cards');
  for (const id of a) assert.ok(UPGRADE_IDS.includes(id));
  const excluded = UPGRADE_IDS.slice(0, 6);
  const left = rollUpgrades('p1|7|1', excluded);
  assert.equal(left.length, 2);
  for (const id of left) assert.ok(!excluded.includes(id));
  assert.deepEqual(rollUpgrades('x', UPGRADE_IDS), [], 'no cards left when all are maxed');
  assert.equal(rollUpgrades('x', [], 5).length, 5);
  assert.equal(rollUpgrades('x', [], 99).length, UPGRADE_IDS.length);
  const offers = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => rollUpgrades(`seed-${i}`).join(',')));
  assert.ok(offers.size > 1, 'different seeds can give different offers');
});

test('survival XP, run validation, offline import and replay shape are accepted', () => {
  assert.equal(MODES.survival?.id, 'survival');

  const base = { mode: 'survival', difficulty: 'pilot', score: 1500, kills: 25, duration: 180, outcome: 'complete', won: true };
  const complete = runXp(base);
  const failed = runXp({ ...base, outcome: 'failed', won: false });
  assert.ok(complete > failed, 'clearing survival earns more XP than losing');
  assert.ok(complete > 0 && complete <= 2500);

  const players = [{ pid: 'p1', kills: 14, deaths: 0, score: 3200, escaped: false }];
  const cleared = validateRunResult({ mode: 'survival', outcome: 'complete', duration: 120, players }, { elapsedSec: 130 });
  assert.equal(cleared.ok, true);
  const lost = validateRunResult({ mode: 'survival', outcome: 'failed', duration: 40, players: [{ pid: 'p1', kills: 6, deaths: 2, score: 900, escaped: false }] }, { elapsedSec: 45 });
  assert.equal(lost.ok, true);
  const pveKills = validateRunResult({ mode: 'survival', outcome: 'complete', duration: 60, players: [{ pid: 'p1', kills: 20, deaths: 3, score: 2500, escaped: false }] }, { elapsedSec: 70 });
  assert.equal(pveKills.ok, true, 'survival clear needs no escape and allows kills above deaths');
  const tooFast = validateRunResult({ mode: 'survival', outcome: 'complete', duration: 10, players: [{ pid: 'p1', kills: 6, deaths: 0, score: 900, escaped: false }] }, { elapsedSec: 15 });
  assert.equal(tooFast.ok, false);
  assert.equal(tooFast.reason, 'too_fast_to_escape');
  const badOutcome = validateRunResult({ mode: 'survival', outcome: 'anarchy', duration: 60, players }, {});
  assert.equal(badOutcome.ok, false);
  assert.equal(badOutcome.reason, 'bad_outcome');

  const runs = [
    { mode: 'survival', mapId: 'arena', difficulty: 'pilot', outcome: 'complete', score: 4200, kills: 38, duration: 240, won: true, players: [{ pid: 'p1', score: 4200, kills: 38 }] },
    { mode: 'survival', mapId: 'spire', difficulty: 'ace', outcome: 'failed', score: 900, kills: 9, duration: 70, players: [{ pid: 'p1', score: 900, kills: 9 }] },
  ];
  const imported = offlineImportRuns(runs, 'p1');
  assert.equal(imported.length, 2);
  assert.equal(imported[0].mode, 'survival');
  assert.equal(imported[0].outcome, 'complete');
  assert.equal(imported[0].escaped, false);
  assert.equal(imported[0].won, false);
  assert.equal(imported[0].score, 4200);
  assert.equal(imported[1].mode, 'survival');
  assert.equal(imported[1].outcome, 'failed');

  const replay = { v: REPLAY_VERSION, mapId: 'arena', mode: 'survival', dur: 120, players: [{ name: 'Ace' }], samples: [], events: [] };
  assert.equal(validateReplayShape(replay).ok, true, 'survival replays are valid');
  assert.equal(validateReplayShape({ ...replay, mode: 'bogus' }).ok, false, 'unknown modes are still rejected');
});

// ---------------------------------------------------------------------------
// World building: survival, new robot spawns, Intel Core
// ---------------------------------------------------------------------------
test('isPveMode marks coop and survival as PvE', () => {
  assert.equal(isPveMode('coop'), true);
  assert.equal(isPveMode('survival'), true);
  assert.equal(isPveMode('anarchy'), false);
  assert.equal(isPveMode('team'), false);
});

test('survival world builds with dormant wave robots, no relays, no boss and crew scaling', () => {
  const world = survivalWorld(77);
  assert.equal(world.mode, 'survival');
  assert.deepEqual(world.survival, { waves: SURVIVAL.waves, baseBots: SURVIVAL.baseBots, intermission: SURVIVAL.intermission, firstDelay: SURVIVAL.firstDelay });
  assert.equal(world.relaysEnabled, false);
  assert.equal(world.relays.length, 0);
  assert.equal(world.objective, 'core');
  assert.equal(world.killLimit, 0);
  assert.equal(world.roundSeconds, 0);
  assert.equal(world.botCount, 0);
  assert.equal(world.wingmen, 0);
  assert.equal(world.bossEnabled, false);
  assert.equal(world.blackbox, null);
  assert.equal(world.drill, null);

  const waveBots = world.bots.filter((b) => b.wave);
  assert.equal(waveBots.length, 8);
  assert.ok(waveBots.every((b) => b.dormant === true && b.optional === false && !b.ally));
  const suddenBosses = world.bots.filter((b) => b.boss && b.suddenDeath);
  assert.equal(suddenBosses.length, 1, 'survival has one dormant Sudden Death boss');
  assert.ok(suddenBosses.every((b) => b.dormant === true && b.kind === 'warden'));
  assert.equal(world.bots.filter((b) => b.boss && !b.suddenDeath).length, 0);
  assert.deepEqual([...new Set(waveBots.map((b) => b.kind))].sort(), ['bulwark', 'driller', 'drone', 'seeder', 'stinger', 'wasp']);
  for (const b of world.bots) {
    assert.ok(BOT_TYPES[b.kind], `valid kind ${b.kind}`);
    const cell = world.cellById[b.cell];
    assert.ok(cell && inside(cell, b.home, 0.3), `wave robot home inside ${b.cell}`);
    assert.ok(b.maxHp > 0);
  }
  assert.deepEqual(world.bots.map((b) => b.id), world.bots.map((_, i) => i), 'robot ids are sequential');

  const crew4 = survivalWorld(77, { crew: 4 });
  assert.equal(crew4.crewScale.crew, 4);
  assert.ok(crew4.reactorHp > world.reactorHp, 'survival reactor scales with crew size');

  const withWingmen = survivalWorld(77, { botCount: 2 });
  assert.equal(withWingmen.wingmen, 2);
  const allies = withWingmen.bots.filter((b) => b.ally);
  assert.equal(allies.length, 2);
  assert.equal(withWingmen.bots.filter((b) => b.wave).length, 8);
  assert.ok(withWingmen.bots.slice(0, 8).every((b) => b.wave), 'wave robots come before wingmen');
});

test('co-op maps include the new robots on Pilot, PvP rotations include them, and Cadet skips optional robots', () => {
  const allNew = new Set();
  for (const mapId of ['abyss', 'arena', 'circuit', 'trench', 'spire']) {
    const pilot = createWorld(99, 'coop', 'pilot', { mapId, rules: { objective: 'core', boss: false, hazards: false } });
    const kinds = new Set(pilot.bots.map((b) => b.kind));
    const fresh = ['stinger', 'bulwark', 'seeder'].filter((k) => kinds.has(k));
    assert.ok(fresh.length >= 1, `${mapId}: at least one new robot spawns on Pilot`);
    for (const k of fresh) allNew.add(k);
    const cadet = createWorld(99, 'coop', 'cadet', { mapId, rules: { objective: 'core', boss: false, hazards: false } });
    for (const b of cadet.bots) assert.equal(BOT_TYPES[b.kind].optional, false, `${mapId}: cadet has only non-optional robots (${b.kind})`);
  }
  assert.deepEqual([...allNew].sort(), ['bulwark', 'seeder', 'stinger'], 'all new robots appear across the co-op maps');

  const pvpKinds = new Set();
  for (const mapId of ['arena', 'trench']) {
    const pvp = createWorld(5, 'anarchy', 'pilot', { mapId, rules: { botCount: 6 } });
    assert.equal(pvp.bots.length, 6);
    for (const b of pvp.bots) { assert.ok(BOT_TYPES[b.kind]); pvpKinds.add(b.kind); }
  }
  for (const k of ['stinger', 'bulwark']) assert.ok(pvpKinds.has(k), `PvP bot rotation includes ${k}`);
});

test('the Intel Core bonus spawns in a side room of PvE worlds and can be collected once', () => {
  for (const mapId of ['abyss', 'arena', 'spire']) {
    for (const mode of ['coop', 'survival']) {
      const world = createWorld(31337, mode, 'pilot', { mapId, rules: { hazards: false, objective: 'core' } });
      assert.ok(world.intel, `${mode}/${mapId}: intel exists`);
      const cell = world.cellById[world.intel.cell];
      assert.ok(cell && inside(cell, world.intel.pos, 0.2), `${mode}/${mapId}: intel inside ${world.intel.cell}`);
      assert.equal(world.intel.radius, INTEL.radius);
      assert.ok(!['start', 'tunnel', 'reactor'].includes(cell.kind), 'intel sits in a side room');
    }
  }
  const blackboxWorld = createWorld(31337, 'coop', 'pilot', { mapId: 'abyss', rules: { objective: 'blackbox', hazards: false } });
  assert.ok(blackboxWorld.blackbox && blackboxWorld.intel && blackboxWorld.blackbox.cell !== blackboxWorld.intel.cell, 'intel does not share the black box room');
  const pvp = createWorld(31337, 'anarchy', 'pilot', { mapId: 'arena', rules: { botCount: 0 } });
  assert.equal(pvp.intel, null, 'PvP worlds have no intel core');
  assert.equal(INTEL.score, 500);

  const world = createWorld(4242, 'coop', 'pilot', { mapId: 'arena', rules: { hazards: false } });
  const sim = new HostSim(world);
  assert.equal(sim.intelCollected, false);
  assert.equal(sim.meta()[10], 0);
  assert.deepEqual(sim.applyIntelCollect('p1'), [['intel', 'p1']]);
  assert.equal(sim.intelCollected, true);
  assert.equal(sim.meta()[10], 1);
  assert.deepEqual(sim.applyIntelCollect('p2'), [], 'intel can only be collected once');

  const pvpSim = new HostSim(pvp);
  assert.equal(pvpSim.intelCollected, true, 'no intel object means nothing to collect');
  assert.deepEqual(pvpSim.applyIntelCollect('p1'), []);
});

// ---------------------------------------------------------------------------
// HostSim: survival waves, reactor damage, meta sync
// ---------------------------------------------------------------------------
test('survival waves start after the delay, scale in size and clear on the next tick', () => {
  const world = survivalWorld(1234);
  const sim = new HostSim(world);
  const players = playersAt(world);
  const waveBots = sim.bots.filter((b) => b.wave);
  assert.equal(sim.wave, 0);
  assert.equal(sim.survived, 0);
  assert.equal(sim.waveActive, false);
  assert.equal(sim.waveTimer, SURVIVAL.firstDelay);
  assert.ok(waveBots.every((b) => !b.alive), 'wave robots start dormant');

  const events = [];
  let now = 0;
  for (let i = 0; i < 20 && !sim.waveActive; i++) { events.push(...sim.update(0.5, players, now)); now += 500; }
  assert.ok(events.some((e) => e[0] === 'wave_start' && e[1] === 1), 'wave 1 starts after the first delay');
  assert.equal(sim.wave, 1);
  assert.equal(sim.waveActive, true);
  assert.equal(waveBots.filter((b) => b.alive).length, Math.min(SURVIVAL.maxBots, SURVIVAL.baseBots + 1));
  assert.equal(sim.aliveCount, 3);
  assert.equal(sim.survived, 0);

  for (const b of waveBots.filter((x) => x.alive)) events.push(...sim.applyHit(b.id, 200, '', now));
  assert.ok(waveBots.every((b) => !b.alive), '200 damage kills each wave robot');
  events.push(...sim.update(0.5, players, now)); now += 500;
  assert.ok(events.some((e) => e[0] === 'wave_clear' && e[1] === 1), 'clearing all wave robots ends the wave');
  assert.equal(sim.survived, 1);
  assert.equal(sim.waveActive, false);

  for (let i = 0; i < 20 && !sim.waveActive; i++) { events.push(...sim.update(0.5, players, now)); now += 500; }
  assert.ok(events.some((e) => e[0] === 'wave_start' && e[1] === 2));
  assert.equal(waveBots.filter((b) => b.alive).length, Math.min(SURVIVAL.maxBots, SURVIVAL.baseBots + 2));
  assert.ok(waveBots.filter((b) => b.alive).some((b) => b.kind === 'stinger'), 'wave 2 includes the Stinger');
});

test('survival clears pays all ten waves and ends in a single survival_win', () => {
  const world = survivalWorld(2024);
  const sim = new HostSim(world);
  sim.reactorHp = 1e9; // keep the reactor alive so this test only checks the wave flow
  const players = playersAt(world);
  const events = [];
  let now = 0;
  let guard = 0;
  while (!sim.survivalWon && guard++ < 5000) {
    events.push(...sim.update(0.5, players, now)); now += 500;
    if (sim.waveActive) {
      for (let tries = 0; tries < 3 && sim.bots.some((b) => b.wave && b.alive); tries++) {
        for (const b of sim.bots.filter((x) => x.wave && x.alive)) events.push(...sim.applyHit(b.id, 200, '', now));
      }
    }
  }
  assert.equal(sim.survivalWon, true, 'survival finishes after the last wave');
  assert.equal(sim.survived, SURVIVAL.waves);
  assert.equal(sim.wave, SURVIVAL.waves);
  assert.equal(sim.survivalLost, false);
  const starts = events.filter((e) => e[0] === 'wave_start').map((e) => e[1]);
  const clears = events.filter((e) => e[0] === 'wave_clear').map((e) => e[1]);
  assert.deepEqual(starts, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(clears, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(events.filter((e) => e[0] === 'survival_win').length, 1);
  const after = sim.update(1, players, now + 1000);
  assert.ok(!after.some((e) => e[0] === 'wave_start'), 'no new wave starts after the win');
});

test('survival robots near the reactor drain it and emit reactor_down once', () => {
  const world = survivalWorld(2222);
  const rp = world.reactorPos;

  const sim = new HostSim(world);
  const b = sim.bots.find((x) => x.wave && x.kind !== 'stinger');
  b.alive = true; b.pos = [rp[0] + 3, rp[1], rp[2]];
  const before = sim.reactorHp;
  const events = sim.update(0.1, new Map(), 0);
  const drained = before - sim.reactorHp;
  assert.ok(drained > 0.4 && drained < 0.6, `one robot drains ~0.5 hp in 0.1s, got ${drained}`);
  assert.ok(!events.some((e) => e[0] === 'reactor_down'), 'reactor still holds');
  assert.equal(sim.escapeActive, false, 'survival never starts a meltdown');

  const far = new HostSim(world);
  const fb = far.bots.find((x) => x.wave && x.kind !== 'stinger');
  fb.alive = true; fb.pos = [rp[0] + 60, rp[1], rp[2]];
  const hpBefore = far.reactorHp;
  far.update(0.1, new Map(), 0);
  assert.equal(far.reactorHp, hpBefore, 'robots outside reactorRange do not drain the reactor');
  assert.equal(isPveMode(world.mode), true);

  const dead = new HostSim(world);
  dead.reactorHp = 0.3;
  const db = dead.bots.find((x) => x.wave);
  db.alive = true; db.pos = [rp[0] + 4, rp[1], rp[2]];
  const ev1 = dead.update(0.2, new Map(), 0);
  assert.equal(dead.reactorHp, 0);
  assert.equal(dead.survivalLost, true);
  assert.equal(ev1.filter((e) => e[0] === 'reactor_down').length, 1);
  const ev2 = dead.update(0.2, new Map(), 0);
  assert.equal(ev2.filter((e) => e[0] === 'reactor_down').length, 0, 'reactor_down fires once');

  const safe = new HostSim(world);
  const hp = safe.reactorHp;
  assert.deepEqual(safe.applyReactorHit(100, 0), [], 'pilots cannot damage the reactor in survival');
  assert.equal(safe.reactorHp, hp);
  assert.equal(safe.escapeActive, false);
});

test('survival meta carries wave, survived, waveActive and intel flags and round-trips through applyMeta', () => {
  const world = survivalWorld(321);
  const simA = new HostSim(world);
  const meta0 = simA.meta();
  assert.equal(meta0.length, 12);
  assert.deepEqual(meta0.slice(7, 11), [0, 0, 0, 0]);
  assert.equal(meta0[11], 4, 'wave timer syncs to non-host peers');
  assert.equal(meta0[4], -1, 'no PvP round timer in PvE');

  simA.wave = 4; simA.survived = 3; simA.waveActive = true; simA.intelCollected = true; simA.waveTimer = 5;
  const meta = simA.meta();
  assert.equal(meta.length, 12);
  assert.deepEqual(meta.slice(7, 11), [4, 3, 1, 1]);

  const simB = new HostSim(world);
  simB.applyMeta(meta);
  assert.equal(simB.wave, 4);
  assert.equal(simB.survived, 3);
  assert.equal(simB.waveActive, true);
  assert.equal(simB.intelCollected, true);
  assert.equal(simB.waveTimer, 5);
  assert.equal(simB.survivalWon, false);
  assert.equal(simB.survivalLost, false);

  simB.applyMeta([...meta.slice(0, 7), 10, 10, 0, 0]);
  assert.equal(simB.survivalWon, true, 'a synced cleared board marks the win');
});

// ---------------------------------------------------------------------------
// New robot behaviour
// ---------------------------------------------------------------------------
test('Stinger charges and explodes with bot_boom, then does not respawn in survival', () => {
  const world = survivalWorld(555);
  const sim = new HostSim(world);
  const players = playersAt(world);
  const p = players.get('p1').p;
  const stinger = sim.bots.find((b) => b.kind === 'stinger');
  assert.ok(stinger && !stinger.alive, 'stinger is a dormant wave robot');
  stinger.alive = true; stinger.hp = stinger.maxHp;
  stinger.pos = [p[0], p[1] + 3, p[2]];
  const events = sim.update(0.05, players, 0);
  const boom = events.find((e) => e[0] === 'bot_boom');
  assert.ok(boom, 'stinger emits bot_boom on contact');
  assert.equal(boom.length, 7);
  assert.ok(boom[4] > 0 && boom[5] > 0, 'boom has radius and damage');
  assert.equal(boom[6], stinger.id);
  assert.ok(events.some((e) => e[0] === 'r_kill' && e[1] === stinger.id));
  assert.equal(stinger.alive, false);
  assert.equal(stinger.respawnAt, 0, 'survival wave robots do not respawn');
});

test('Bulwark frontal shield cuts frontal damage and leaves rear shots at full damage', () => {
  assert.equal(isFrontalHit({ pos: [0, 0, 0], quat: [0, 0, 0, 1] }, [0, 0, -5]), true, 'identity quat faces -Z');
  assert.equal(isFrontalHit({ pos: [0, 0, 0], quat: [0, 0, 0, 1] }, [0, 0, 5]), false);
  assert.equal(isFrontalHit({ pos: [0, 0, 0], quat: [0, 0, 0, 1] }, [5, 0, 0]), false);
  assert.equal(isFrontalHit({ pos: [0, 0, 0], quat: [0, 0, 0, 1] }, [0, 0, 0]), false);
  assert.equal(isFrontalHit(null, [0, 0, -5]), false);

  const world = survivalWorld(556);
  const sim = new HostSim(world);
  const bulwark = sim.bots.find((b) => b.kind === 'bulwark');
  assert.ok(bulwark);
  bulwark.alive = true; bulwark.hp = bulwark.maxHp; bulwark.pos = [0, 0, 0]; bulwark.quat = [0, 0, 0, 1];

  sim.players = new Map([['p1', { alive: true, p: [0, 0, -10] }]]);
  const frontEvents = sim.applyHit(bulwark.id, 50, 'p1', 0);
  const frontHit = frontEvents.find((e) => e[0] === 'r_hit' && e[1] === bulwark.id);
  assert.ok(frontHit, 'front hit emits r_hit');
  assert.equal(frontHit[4], 15, 'frontal hit is reduced to 30%');
  assert.ok(Math.abs(bulwark.hp - (bulwark.maxHp - 15)) < 1e-6);
  assert.equal(bulwark.alive, true);

  bulwark.hp = bulwark.maxHp;
  sim.players = new Map([['p1', { alive: true, p: [0, 0, 10] }]]);
  const rearEvents = sim.applyHit(bulwark.id, 50, 'p1', 0);
  const rearHit = rearEvents.find((e) => e[0] === 'r_hit' && e[1] === bulwark.id);
  assert.ok(rearHit, 'rear hit emits r_hit');
  assert.equal(rearHit[4], 50, 'rear hit deals full damage');
  assert.ok(Math.abs(bulwark.hp - (bulwark.maxHp - 50)) < 1e-6);
});

test('Seeder fires spread shots plus two slow style-5 drifting orbs on every third shot', () => {
  const world = survivalWorld(557);
  const sim = new HostSim(world);
  const seeder = sim.bots.find((b) => b.kind === 'seeder');
  assert.ok(seeder);
  sim.drainEnemyShots();
  const target = [seeder.pos[0] + 12, seeder.pos[1], seeder.pos[2]];
  for (let i = 0; i < 3; i++) sim.fireBot(seeder, BOT_TYPES.seeder, target, 20);
  const shots = sim.drainEnemyShots();
  assert.ok(shots.every((s) => s.length === 9), 'enemy shot entries stay 9 fields');
  const orbs = shots.filter((s) => s[7] === 10);
  const fast = shots.filter((s) => s[7] !== 10);
  assert.equal(fast.length, 6, 'two normal spread shots per fire');
  assert.equal(orbs.length, 2, 'one orb per side on every third shot');
  assert.ok(fast.every((s) => s[8] === 5), 'Seeder shots use style 5');
  const normalDmg = fast[0][6];
  assert.ok(normalDmg > 0);
  for (const o of orbs) {
    assert.equal(o[8], 5, 'orb uses style 5');
    assert.ok(o[6] > 0 && o[6] < normalDmg, 'orb does less damage than a direct shot');
    assert.ok(o.slice(0, 6).every(Number.isFinite));
  }
});
