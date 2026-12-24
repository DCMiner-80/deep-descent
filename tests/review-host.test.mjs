// Regression tests for review fixes in src/game/host.js:
// Stinger ram vs reactor damage, boss state and respawn timers across host migration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld } from '../src/game/level.js';
import { HostSim } from '../src/game/host.js';
import { BOT_TYPES } from '../src/shared/config.js';

function survivalWorld(seed = 555) {
  return createWorld(seed, 'survival', 'pilot', { mapId: 'arena', rules: { hazards: false } });
}

function coopWorld(seed = 99, rules = {}) {
  return createWorld(seed, 'coop', 'pilot', { mapId: 'arena', rules: { objective: 'core', boss: false, hazards: false, ...rules } });
}

test('a survival Stinger that rams a pilot does not damage the reactor', () => {
  const world = survivalWorld(555);
  const sim = new HostSim(world);
  sim.reactorHp = 500;
  const rp = world.reactorPos;
  const far = [rp[0] + 60, rp[1], rp[2]];
  const p = new Map([['p1', { alive: true, p: far }]]);
  const stinger = sim.bots.find((b) => b.kind === 'stinger');
  assert.ok(stinger, 'arena survival world has a Stinger');
  stinger.alive = true; stinger.hp = stinger.maxHp;
  stinger.pos = [far[0], far[1] + 3, far[2]];
  const events = sim.update(0.05, p, 1000);
  assert.ok(events.some((e) => e[0] === 'bot_boom' && e[6] === stinger.id), 'ram detonates the Stinger');
  assert.equal(stinger.alive, false);
  assert.equal(sim.reactorHp, 500, 'the reactor 60 m away is untouched by the ram');
  assert.equal(sim.survivalLost, false);

  // Direct call without the reactor flag also leaves the reactor alone.
  const other = sim.bots.find((b) => b.kind === 'stinger');
  other.alive = true; other.hp = other.maxHp;
  sim.detonateStinger(other, BOT_TYPES.stinger, '', 1000, false);
  assert.equal(sim.reactorHp, 500);
});

test('a survival Stinger that reaches the reactor deals its 12 damage exactly once', () => {
  const world = survivalWorld(555);
  const sim = new HostSim(world);
  sim.reactorHp = 400;
  const stinger = sim.bots.find((b) => b.kind === 'stinger');
  stinger.alive = true; stinger.hp = stinger.maxHp;
  stinger.pos = [...world.reactorPos];
  sim.updateStingerReactor(stinger, BOT_TYPES.stinger, 0.05, 1000);
  assert.equal(stinger.alive, false);
  assert.equal(sim.reactorHp, 388, 'reactor loses 12 HP when the Stinger reaches the core');
  sim.updateStingerReactor(stinger, BOT_TYPES.stinger, 0.05, 1100);
  assert.equal(sim.reactorHp, 388, 'a dead Stinger cannot damage the reactor again');
});

test('meta carries boss phase and defeat flag only for boss worlds and round-trips', () => {
  const plain = new HostSim(survivalWorld(321));
  assert.equal(plain.meta().length, 12, 'worlds without a boss keep the 12-field meta');

  const world = coopWorld(4242, { boss: true });
  const simA = new HostSim(world);
  const bossA = simA.bots.find((b) => b.boss);
  assert.ok(bossA, 'co-op world with boss: true has a boss bot');
  let meta = simA.meta();
  assert.equal(meta.length, 14);
  assert.equal(meta[12], 0);
  assert.equal(meta[13], 0);

  bossA.bossPhase = 2;
  simA.bossDefeated = true;
  meta = simA.meta();
  assert.equal(meta[12], 2);
  assert.equal(meta[13], 1);

  const simB = new HostSim(world);
  simB.applyMeta(meta);
  const bossB = simB.bots.find((b) => b.boss);
  assert.equal(bossB.bossPhase, 2, 'promoted host keeps the boss phase');
  assert.equal(simB.bossDefeated, true);

  // Older 12-field meta leaves the boss state untouched.
  simB.applyMeta(meta.slice(0, 12));
  assert.equal(bossB.bossPhase, 2);
  assert.equal(simB.bossDefeated, true);
});

test('a dead co-op robot without a respawn time gets one after snapshots or on host promotion', () => {
  const world = coopWorld(99);
  const sim = new HostSim(world);
  const bot = sim.bots.find((b) => !b.boss && !b.wave && !b.ally);
  assert.ok(bot);
  const snaps = sim.fullSnapshot().map((s) => (s[0] === bot.id ? [...s.slice(0, 8), 0] : s));
  sim.applySnapshots(snaps, true, 5000);
  assert.equal(bot.alive, false);
  assert.equal(bot.respawnAt, 35000, 'full snapshots schedule a default respawn time');

  // A bot that died through an event (no snapshot) gets a respawn time on the first host tick.
  const world2 = coopWorld(99);
  const sim2 = new HostSim(world2);
  const bot2 = sim2.bots.find((b) => !b.boss && !b.wave && !b.ally);
  for (const b of sim2.bots) if (b !== bot2) { b.alive = false; b.hp = 0; }
  bot2.alive = false; bot2.hp = 0; bot2.respawnAt = 0;
  const farPilot = new Map([['p1', { alive: true, p: [bot2.home[0] + 100, bot2.home[1], bot2.home[2]] }]]);
  const tick = (now) => sim2.update(0.05, farPilot, now);
  const first = tick(7000);
  assert.equal(bot2.respawnAt, 37000, 'promoted host schedules a missing respawn time');
  assert.equal(bot2.alive, false);
  assert.equal(first.some((e) => e[0] === 'r_spawn' && e[1] === bot2.id), false);
  const later = tick(37001);
  assert.equal(bot2.alive, true, 'the robot respawns after the default delay');
  assert.ok(later.some((e) => e[0] === 'r_spawn' && e[1] === bot2.id));
});
