// Game rule tests that run headless: match modifiers, crew scaling and wingman drones in createWorld.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, getMapDef } from '../src/game/level.js';
import { BOT_TYPES, DIFFICULTIES, SHIP_MAX_SHIELD, ESCAPE_SECONDS, MAX_WINGMEN, MAX_BOTS } from '../src/shared/config.js';
import { BOSS, crewScale } from '../src/shared/features.js';

function inside(cell, p, margin = 0) {
  for (let i = 0; i < 3; i++) {
    if (p[i] < cell.c[i] - cell.h[i] + margin || p[i] > cell.c[i] + cell.h[i] - margin) return false;
  }
  return true;
}

test('default worlds keep the standard shield, hazard, meltdown and crew values', () => {
  const world = createWorld(7, 'coop', 'pilot', { mapId: 'abyss', rules: { objective: 'core', boss: true, hazards: true } });
  assert.equal(world.modifier, 'none');
  assert.equal(world.maxShield, SHIP_MAX_SHIELD);
  assert.equal(SHIP_MAX_SHIELD, 100);
  assert.equal(world.hazardDamageMult, 1);
  assert.equal(world.escapeSeconds, ESCAPE_SECONDS);
  assert.equal(ESCAPE_SECONDS, 90);
  assert.deepEqual(world.crewScale, { crew: 1, reactor: 1, robotHp: 1, robotDmg: 1 });
  assert.equal(world.reactorHp, Math.round(DIFFICULTIES.pilot.reactor));
  assert.equal(world.wingmen, 0);
  assert.equal(world.bots.filter((b) => b.ally).length, 0);
});

test('thin shields modifier caps every pilot shield at 55 in every mode', () => {
  for (const mode of ['coop', 'anarchy', 'team']) {
    for (const difficulty of Object.keys(DIFFICULTIES)) {
      const mapId = mode === 'coop' ? 'abyss' : 'arena';
      const standard = createWorld(31, mode, difficulty, { mapId, rules: { modifier: 'none' } });
      const thin = createWorld(31, mode, difficulty, { mapId, rules: { modifier: 'shield' } });
      assert.equal(thin.modifier, 'shield');
      assert.equal(thin.maxShield, 55, `${mode}/${difficulty}`);
      assert.equal(standard.maxShield, SHIP_MAX_SHIELD);
      assert.equal(thin.hazardDamageMult, 1);
      assert.equal(thin.escapeSeconds, ESCAPE_SECONDS);
      assert.equal(thin.reactorHp, standard.reactorHp, 'shield modifier does not scale the reactor');
      assert.equal(thin.bots.length, standard.bots.length);
    }
  }
  const pvp = createWorld(5, 'anarchy', 'pilot', { mapId: 'arena', rules: { modifier: 'shield' } });
  assert.equal(pvp.modifier, 'shield');
  assert.equal(pvp.maxShield, 55);
});

test('hazard surge modifier doubles hazards and multiplies their damage by 1.5', () => {
  for (const mode of ['coop', 'anarchy', 'team']) {
    const mapId = mode === 'coop' ? 'abyss' : 'arena';
    const standard = createWorld(1337, mode, 'pilot', { mapId, rules: { modifier: 'none', hazards: true } });
    const surge = createWorld(1337, mode, 'pilot', { mapId, rules: { modifier: 'hazard', hazards: true } });
    assert.equal(surge.modifier, 'hazard');
    assert.equal(surge.hazardDamageMult, 1.5);
    assert.ok(standard.hazards.length >= 1, `${mode}: baseline hazards placed`);
    assert.equal(surge.hazards.length, standard.hazards.length * 2, `${mode}: hazard zones double`);
    assert.equal(surge.maxShield, SHIP_MAX_SHIELD, 'hazard surge does not change shields');
    assert.equal(surge.escapeSeconds, ESCAPE_SECONDS);
    const ids = new Set();
    for (const hz of surge.hazards) {
      assert.ok(!ids.has(hz.id), 'hazard ids stay unique');
      ids.add(hz.id);
      const cell = surge.cellById[hz.cell];
      assert.ok(cell && inside(cell, hz.pos, 0.5), `${mode}: hazard outside its room`);
      assert.ok(hz.radius > 0 && hz.dps > 0);
      assert.ok(!['start', 'tunnel', 'reactor'].includes(cell.kind), 'hazards avoid safe rooms');
    }
    const off = createWorld(1337, mode, 'pilot', { mapId, rules: { modifier: 'hazard', hazards: false } });
    assert.equal(off.hazards.length, 0, 'hazard surge places nothing when hazards are off');
    assert.equal(off.hazardDamageMult, 1.5, 'the damage multiplier is still reported');
  }
  // The doubled hazards stay deterministic for the same seed.
  const a = createWorld(77, 'coop', 'pilot', { mapId: 'trench', rules: { modifier: 'hazard', hazards: true } });
  const b = createWorld(77, 'coop', 'pilot', { mapId: 'trench', rules: { modifier: 'hazard', hazards: true } });
  assert.deepEqual(a.hazards, b.hazards);
});

test('faster meltdown is a 45 second escape window and only exists in Mine Run', () => {
  for (const mapId of ['abyss', 'trench', 'spire']) {
    const coop = createWorld(21, 'coop', 'ace', { mapId, rules: { modifier: 'meltdown', hazards: true } });
    assert.equal(coop.modifier, 'meltdown');
    assert.equal(coop.escapeSeconds, 45, mapId);
    assert.equal(coop.hazardDamageMult, 1);
    assert.equal(coop.maxShield, SHIP_MAX_SHIELD);
    assert.equal(createWorld(21, 'coop', 'ace', { mapId, rules: { modifier: 'none' } }).escapeSeconds, ESCAPE_SECONDS);
  }
  for (const mode of ['anarchy', 'team']) {
    const pvp = createWorld(21, mode, 'pilot', { mapId: 'arena', rules: { modifier: 'meltdown' } });
    assert.equal(pvp.modifier, 'none', `${mode}: meltdown falls back to none`);
    assert.equal(pvp.escapeSeconds, ESCAPE_SECONDS);
  }
});

test('co-op reactor health and robot health scale with the crew size', () => {
  const diff = DIFFICULTIES.pilot;
  const reactorByCrew = [];
  for (const crew of [1, 2, 3, 4, 6, 8]) {
    const world = createWorld(11, 'coop', 'pilot', { mapId: 'abyss', rules: { crew, botCount: 0, objective: 'core', boss: true } });
    const scale = crewScale(crew);
    assert.deepEqual(world.crewScale, scale, `crew ${crew}`);
    assert.equal(world.reactorHp, Math.round(diff.reactor * scale.reactor), `reactor at crew ${crew}`);
    reactorByCrew.push(world.reactorHp);
    const hostile = world.bots.filter((b) => !b.ally);
    assert.ok(hostile.length >= 4);
    for (const b of hostile) {
      const base = BOT_TYPES[b.kind].hp * diff.hp * (b.boss ? BOSS.hpMult : 1);
      assert.equal(b.maxHp, Math.round(base * scale.robotHp), `${b.kind}${b.boss ? ' boss' : ''} at crew ${crew}`);
    }
  }
  assert.deepEqual([...reactorByCrew].sort((a, b) => a - b), reactorByCrew, 'reactor health never drops as the crew grows');
  assert.equal(new Set(reactorByCrew).size, reactorByCrew.length, 'every crew size changes reactor health');
  assert.ok(reactorByCrew[0] === 560 && reactorByCrew[reactorByCrew.length - 1] === Math.round(560 * 3.45));

  const solo = createWorld(11, 'coop', 'pilot', { mapId: 'abyss', rules: { crew: 1, botCount: 0, objective: 'core', boss: true } });
  const eight = createWorld(11, 'coop', 'pilot', { mapId: 'abyss', rules: { crew: 8, botCount: 0, objective: 'core', boss: true } });
  const droneSolo = solo.bots.find((b) => b.kind === 'drone' && !b.ally);
  const droneEight = eight.bots.find((b) => b.kind === 'drone' && !b.ally);
  assert.ok(droneSolo && droneEight && droneEight.maxHp > droneSolo.maxHp, 'hostile robots are tougher at crew 8');
  const small = createWorld(11, 'coop', 'pilot', { mapId: 'abyss', rules: { crew: 0, botCount: 0 } });
  assert.equal(small.crewScale.crew, 1, 'crew below 1 falls back to solo scaling');
  assert.equal(small.reactorHp, solo.reactorHp);
  const over = createWorld(11, 'coop', 'pilot', { mapId: 'abyss', rules: { crew: 50, botCount: 0 } });
  assert.deepEqual(over.crewScale, crewScale(8), 'crew is clamped at 8');
  assert.equal(over.reactorHp, eight.reactorHp);
});

test('crew scaling never applies to PvP worlds', () => {
  for (const mode of ['anarchy', 'team']) {
    const solo = createWorld(14, mode, 'pilot', { mapId: 'arena', rules: { crew: 1, botCount: 4, killLimit: 10, roundMinutes: 5 } });
    const eight = createWorld(14, mode, 'pilot', { mapId: 'arena', rules: { crew: 8, botCount: 4, killLimit: 10, roundMinutes: 5 } });
    assert.deepEqual(eight.crewScale, { crew: 1, reactor: 1, robotHp: 1, robotDmg: 1 });
    assert.equal(eight.reactorHp, solo.reactorHp);
    assert.deepEqual(eight.bots, solo.bots, 'arena robots do not change with crew size');
  }
});

test('wingman drones launch in Mine Run only, cap at four and sit in the start bay', () => {
  assert.equal(MAX_WINGMEN, 4);
  const map = getMapDef('spire');
  const bay = map.cells.find((c) => c.kind === 'start');
  const base = createWorld(55, 'coop', 'pilot', { mapId: 'spire', rules: { botCount: 0, objective: 'core', boss: true, hazards: true } });
  const world = createWorld(55, 'coop', 'pilot', { mapId: 'spire', rules: { botCount: 3, objective: 'core', boss: true, hazards: true } });
  assert.equal(world.wingmen, 3);
  assert.equal(world.botCount, 0, 'coop botCount stays the PvP robot count');
  const allies = world.bots.filter((b) => b.ally);
  assert.equal(allies.length, 3);
  assert.equal(world.bots.length, base.bots.length + 3, 'allies are appended after the hostile robots');
  const firstAlly = world.bots.findIndex((b) => b.ally);
  assert.ok(world.bots.slice(0, firstAlly).every((b) => !b.ally), 'hostile robots come first');
  assert.equal(world.bots.filter((b) => !b.ally).length, base.bots.length, 'regular robots are unchanged');
  world.bots.forEach((b, i) => assert.equal(b.id, i, 'bot ids stay unique and sequential'));
  for (const ally of allies) {
    assert.equal(ally.kind, 'drone');
    assert.equal(ally.ally, true);
    assert.equal(ally.maxHp, 60);
    assert.equal(ally.optional, false);
    assert.equal(ally.cell, bay.id);
    assert.ok(inside(bay, ally.home, 1), `wingman home ${ally.home} outside the start bay`);
  }
  for (let i = 0; i < allies.length; i++) {
    for (let j = i + 1; j < allies.length; j++) {
      const d = Math.hypot(allies[i].home[0] - allies[j].home[0], allies[i].home[1] - allies[j].home[1], allies[i].home[2] - allies[j].home[2]);
      assert.ok(d >= 2, 'wingmen do not stack on the same spot');
    }
  }
  assert.equal(base.wingmen, 0);
  assert.equal(base.bots.filter((b) => b.ally).length, 0);

  assert.equal(createWorld(55, 'coop', 'pilot', { mapId: 'abyss', rules: { botCount: 99 } }).wingmen, MAX_WINGMEN, 'capped at four');
  assert.equal(createWorld(55, 'coop', 'pilot', { mapId: 'abyss', rules: { botCount: 99 } }).bots.filter((b) => b.ally).length, MAX_WINGMEN);
  assert.equal(createWorld(55, 'coop', 'pilot', { mapId: 'abyss', rules: { botCount: -3 } }).wingmen, 0);
  assert.equal(createWorld(55, 'coop', 'pilot', { mapId: 'abyss', rules: {} }).wingmen, 0);

  // Offline solo run with wingmen: crew is the pilot plus the drones.
  const offline = createWorld(55, 'coop', 'pilot', { mapId: 'abyss', rules: { botCount: 2, crew: 3 } });
  assert.deepEqual(offline.crewScale, crewScale(3));
  assert.equal(offline.reactorHp, Math.round(DIFFICULTIES.pilot.reactor * crewScale(3).reactor));
});

test('PvP worlds never receive wingmen and keep hostile robot bots', () => {
  for (const mode of ['anarchy', 'team']) {
    const world = createWorld(55, mode, 'pilot', { mapId: 'arena', rules: { botCount: 4 } });
    assert.equal(world.wingmen, 0);
    assert.equal(world.bots.filter((b) => b.ally).length, 0);
    assert.equal(world.bots.length, 4);
    assert.equal(world.botCount, 4);
    const maxed = createWorld(55, mode, 'pilot', { mapId: 'arena', rules: { botCount: 99 } });
    assert.equal(maxed.bots.length, MAX_BOTS);
    assert.equal(maxed.bots.filter((b) => b.ally).length, 0);
  }
});

test('modifiers, crew scaling and wingmen combine in one Mine Run world', () => {
  const world = createWorld(2026, 'coop', 'ace', { mapId: 'trench', rules: { modifier: 'shield', botCount: 2, crew: 4, hazards: true, objective: 'blackbox', boss: true } });
  assert.equal(world.modifier, 'shield');
  assert.equal(world.maxShield, 55);
  assert.equal(world.wingmen, 2);
  assert.equal(world.bots.filter((b) => b.ally).length, 2);
  assert.ok(world.bots.some((b) => b.boss));
  assert.equal(world.objective, 'blackbox');
  assert.ok(world.blackbox);
  assert.equal(world.crewScale.crew, 4);
  assert.equal(world.reactorHp, Math.round(DIFFICULTIES.ace.reactor * crewScale(4).reactor));
  assert.ok(world.hazards.length >= 1);
});
