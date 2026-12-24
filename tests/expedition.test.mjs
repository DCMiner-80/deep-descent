// Shared rules: offline Expedition plans, XP bonus and carried-progress validation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPEDITION_LENGTHS, EXPEDITION_TITLES, EXPEDITION_MIN_SHIELD_PCT,
  buildExpedition, expeditionXpMultiplier, expeditionBonus, sanitizeExpeditionCarry,
  offlineImportRuns, runXp,
  UPGRADES, UPGRADE_IDS, OBJECTIVE_IDS, DAILY_MAPS,
} from '../src/shared/features.js';
import { MODIFIERS } from '../src/shared/config.js';
import { offlineImportXp } from '../src/worker.js';

const MODIFIER_IDS = Object.keys(MODIFIERS);

test('Expedition constants expose the two lengths, titles and shield floor', () => {
  assert.deepEqual(EXPEDITION_LENGTHS, [3, 5]);
  assert.equal(EXPEDITION_TITLES[3], 'Descent');
  assert.equal(EXPEDITION_TITLES[5], 'Deep Descent');
  assert.equal(EXPEDITION_MIN_SHIELD_PCT, 0.25);
});

test('buildExpedition snaps the length to 3 or 5', () => {
  assert.equal(buildExpedition().length, 3);
  assert.equal(buildExpedition({ length: 3 }).length, 3);
  assert.equal(buildExpedition({ length: 5 }).length, 5);
  assert.equal(buildExpedition({ length: 4 }).length, 5);
  assert.equal(buildExpedition({ length: 9 }).length, 5);
  assert.equal(buildExpedition({ length: 1 }).length, 3);
  assert.equal(buildExpedition({ length: -2 }).length, 3);
  assert.equal(buildExpedition({ length: 'nope' }).length, 3);
});

test('3-stage expedition goes through three distinct deeper mines and ramps to Ace', () => {
  const plan = buildExpedition({ length: 3, seed: 7 });
  assert.equal(plan.label, 'Descent');
  assert.equal(plan.stages.length, 3);
  const maps = plan.stages.map((s) => s.mapId);
  assert.equal(new Set(maps).size, 3, 'stage maps are distinct');
  for (const m of maps) assert.ok(DAILY_MAPS.includes(m), `valid map ${m}`);
  assert.deepEqual(maps.slice().sort(), ['abyss', 'spire', 'trench'], 'short route uses the larger mines');
  assert.deepEqual(plan.stages.map((s) => s.difficulty), ['cadet', 'pilot', 'ace']);
  assert.deepEqual(plan.stages.map((s) => s.index), [0, 1, 2]);
  assert.deepEqual(plan.stages.map((s) => s.boss), [false, false, true]);
  assert.ok(plan.stages.every((s) => s.hazards === true));
  assert.equal(new Set(plan.stages.map((s) => s.objective)).size, 3, 'objectives rotate across the stages');
  for (const s of plan.stages) {
    assert.ok(OBJECTIVE_IDS.includes(s.objective), `valid objective ${s.objective}`);
    assert.ok(MODIFIER_IDS.includes(s.modifier), `valid modifier ${s.modifier}`);
  }
});

test('5-stage expedition visits all five layouts with a steeper difficulty ramp', () => {
  const plan = buildExpedition({ length: 5, seed: 11 });
  assert.equal(plan.label, 'Deep Descent');
  assert.equal(plan.stages.length, 5);
  const maps = plan.stages.map((s) => s.mapId);
  assert.equal(new Set(maps).size, 5, 'stage maps are distinct');
  assert.deepEqual(maps.slice().sort(), DAILY_MAPS.slice().sort(), 'full route uses every layout');
  assert.deepEqual(plan.stages.map((s) => s.difficulty), ['cadet', 'pilot', 'pilot', 'ace', 'ace']);
  assert.deepEqual(plan.stages.map((s) => s.boss), [false, false, false, false, true]);
  assert.ok(plan.stages.every((s) => s.hazards === true));
  for (const s of plan.stages) {
    assert.ok(OBJECTIVE_IDS.includes(s.objective));
    assert.ok(MODIFIER_IDS.includes(s.modifier));
  }
});

test('expedition plans are deterministic for the same length and seed', () => {
  assert.deepEqual(buildExpedition({ length: 3, seed: 42 }), buildExpedition({ length: 3, seed: 42 }));
  assert.deepEqual(buildExpedition({ length: 5, seed: 42 }), buildExpedition({ length: 5, seed: 42 }));
  assert.deepEqual(buildExpedition({ length: 3, seed: 0 }), buildExpedition({ length: 3, seed: 1 }));
  assert.deepEqual(buildExpedition({ length: 3, seed: '42' }), buildExpedition({ length: 3, seed: 42 }));
});

test('different seeds vary the map order, objectives or modifiers', () => {
  for (const length of [3, 5]) {
    const seen = new Set();
    for (let seed = 1; seed <= 12; seed++) seen.add(JSON.stringify(buildExpedition({ length, seed }).stages));
    assert.ok(seen.size > 1, `length ${length} plans vary across seeds`);
  }
  const a = buildExpedition({ length: 5, seed: 3 }).stages.map((s) => s.mapId).join(',');
  const b = buildExpedition({ length: 5, seed: 8 }).stages.map((s) => s.mapId).join(',');
  assert.notEqual(a, b, 'map order follows the seed');
});

test('expedition XP multiplier grows with cleared stages and caps at 1.5', () => {
  assert.equal(expeditionXpMultiplier(0, 3), 1.1);
  assert.equal(expeditionXpMultiplier(1, 3), 1.2);
  assert.equal(expeditionXpMultiplier(2, 3), 1.3);
  assert.equal(expeditionXpMultiplier(0, 5), 1.1);
  assert.equal(expeditionXpMultiplier(3, 5), 1.4);
  assert.equal(expeditionXpMultiplier(4, 5), 1.5);
  assert.equal(expeditionXpMultiplier(9, 5), 1.5, 'bonus is capped');
  assert.equal(expeditionXpMultiplier(4, 3), 1.3, 'stage index is clamped to the length');
  assert.equal(expeditionXpMultiplier(-3, 3), 1, 'negative index earns no bonus');
  assert.equal(expeditionXpMultiplier(NaN, 3), 1, 'bad index earns no bonus');
  assert.equal(expeditionBonus(0, 3), 1.1, 'expeditionBonus is an alias of expeditionXpMultiplier');
});

test('sanitizeExpeditionCarry clamps shield, upgrade counts and drops unknown ids', () => {
  assert.deepEqual(sanitizeExpeditionCarry(), { shieldPct: 1, upgrades: {} });
  assert.deepEqual(sanitizeExpeditionCarry(null), { shieldPct: 1, upgrades: {} });
  assert.deepEqual(sanitizeExpeditionCarry('bad'), { shieldPct: 1, upgrades: {} });
  assert.deepEqual(sanitizeExpeditionCarry({ shieldPct: 0.05 }), { shieldPct: 0.25, upgrades: {} });
  assert.deepEqual(sanitizeExpeditionCarry({ shieldPct: 7 }), { shieldPct: 1, upgrades: {} });
  assert.deepEqual(sanitizeExpeditionCarry({ shieldPct: 'oops' }), { shieldPct: 1, upgrades: {} });
  assert.deepEqual(sanitizeExpeditionCarry({ shieldPct: null }), { shieldPct: 1, upgrades: {} });
  assert.deepEqual(sanitizeExpeditionCarry({ shieldPct: '' }), { shieldPct: 1, upgrades: {} });
  assert.deepEqual(sanitizeExpeditionCarry({ shieldPct: 0.5, upgrades: [] }), { shieldPct: 0.5, upgrades: {} });

  const clean = sanitizeExpeditionCarry({
    shieldPct: 0.6,
    upgrades: { damage: 99, speed: 2.9, overclock: -4, energy: 0, nope: 3, toString: 1, constructor: 2 },
  });
  assert.equal(clean.shieldPct, 0.6);
  assert.deepEqual(clean.upgrades, { damage: UPGRADES.damage.max, speed: 2 });
  assert.deepEqual(Object.keys(clean.upgrades).every((id) => UPGRADE_IDS.includes(id)), true);
  for (const [id, count] of Object.entries(clean.upgrades)) {
    assert.ok(Number.isInteger(count) && count >= 1 && count <= UPGRADES[id].max, `${id} within bounds`);
  }

  const evil = sanitizeExpeditionCarry(JSON.parse('{"shieldPct":0.8,"upgrades":{"__proto__":{"polluted":1},"shield":7}}'));
  assert.deepEqual(evil, { shieldPct: 0.8, upgrades: { shield: UPGRADES.shield.max } });
  assert.equal({}.polluted, undefined, 'prototype is not polluted');
});

test('offline import keeps the expedition bonus XP in step with the local reward', () => {
  const fields = { mode: 'coop', mapId: 'abyss', difficulty: 'pilot', outcome: 'complete', score: 5000, kills: 20, duration: 600, escaped: true, won: true };
  const run = { ...fields, expedition: { label: 'Descent', length: 3, cleared: 3 }, importRun: { ...fields, expedition: { length: 3, cleared: 3 } } };
  const payload = offlineImportRuns([run], 'p1');
  assert.equal(payload.length, 1);
  assert.deepEqual(payload[0].expedition, { length: 3, cleared: 3 });
  const base = runXp(fields);
  assert.equal(offlineImportXp(payload).xp, Math.round(base * expeditionXpMultiplier(2, 3)), '3 cleared mines earn the 1.3x bonus');
  assert.equal(offlineImportXp([{ ...payload[0], expedition: { length: 3, cleared: 1 } }]).xp, Math.round(base * 1.1), '1 cleared mine earns 1.1x');
  assert.equal(offlineImportXp([{ ...payload[0], expedition: { length: 9, cleared: 99 } }]).xp, base, 'bad expedition data earns no bonus');
  assert.equal(offlineImportXp([{ ...payload[0], expedition: { length: 5, cleared: 0 } }]).xp, base, 'zero cleared mines earn no bonus');
  const plain = offlineImportRuns([{ ...fields }], 'p1');
  assert.equal('expedition' in plain[0], false, 'normal runs carry no expedition field');
});
