// Host simulation tests for the epic expansion: Leviathan Raid, Core Heist, destructible props,
// mine events and the Survival Sudden Death wave.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HostSim } from '../src/game/host.js';
import { BOT_TYPES, SURVIVAL } from '../src/shared/config.js';
import {
  LEVIATHAN, RAID, HEIST, PROPS, MINE_EVENTS, MINE_EVENT_TIMING, SUDDEN_DEATH,
  pickMineEvent, caveInImpacts,
} from '../src/shared/epic.js';

// One big room is enough for host rules; no level.js changes are needed here.
function makeWorld(opts = {}) {
  const cell = { id: 'hall', name: 'Hall', kind: 'hall', c: [0, 0, 0], h: [80, 14, 80], portals: {} };
  return {
    seed: 12345, mode: 'coop', diff: { hp: 1, dmg: 1, speed: 1, reactor: 560 },
    cells: [cell], nav: { cellMap: { hall: cell }, edges: { hall: [] } },
    reactorHp: 560, reactorPos: [10, 0, 0], exitPos: [-40, 0, 0], exitRadius: 7,
    escapeSeconds: 90,
    relays: [{ id: 0, pos: [0, 0, 30], maxHp: 100 }, { id: 1, pos: [0, 0, -30], maxHp: 100 }],
    objective: 'core', bots: [], survival: { waves: SURVIVAL.waves }, intel: null, drill: null,
    props: [], core: null, roundSeconds: 0,
    crewScale: { crew: 1, reactor: 1, robotHp: 1, robotDmg: 1 },
    ...opts,
  };
}

const noPlayers = new Map();

test('raid: relays wake the Leviathan, phases wake escorts, death starts the meltdown', () => {
  const bots = [
    { id: 0, kind: LEVIATHAN.kind, boss: true, dormant: true, home: [0, 0, 40], maxHp: LEVIATHAN.baseHp, raid: true },
    ...[0, 1, 2, 3, 4].map((i) => ({
      id: i + 1, kind: i % 2 ? 'drone' : 'wasp', dormant: true, home: [-24 - i * 5, 0, 20], maxHp: 40, raidAdd: true,
    })),
  ];
  const sim = new HostSim(makeWorld({ mode: 'raid', bots }));
  const lev = sim.bots[0];
  assert.equal(sim.isRaid, true);
  assert.equal(sim.meta().length, 14, 'raid keeps the boss meta slots');
  assert.equal(lev.alive, false, 'the Leviathan sleeps until the relays fall');
  assert.equal(lev.radius, LEVIATHAN.radius);
  assert.ok(Math.abs(lev.speed - LEVIATHAN.speed) < 1e-9);
  assert.equal(lev.maxHp, LEVIATHAN.baseHp);

  // The reactor stays sealed for the whole raid: only the Leviathan can start the meltdown.
  assert.deepEqual(sim.applyReactorHit(200, 1000), []);
  assert.equal(sim.reactorHp, 560);

  let ev = sim.applyRelayHit(0, 500, 'p1');
  assert.equal(sim.raidAwake, false, 'one relay down is not enough');
  assert.equal(lev.alive, false);

  ev = sim.applyRelayHit(1, 500, 'p1');
  assert.ok(ev.some((e) => e[0] === 'relay_down' && e[1] === 1));
  assert.ok(ev.some((e) => e[0] === 'boss_awake' && e[1] === 0));
  assert.equal(sim.raidAwake, true);
  assert.equal(lev.alive, true);
  assert.equal(lev.hp, lev.maxHp);
  assert.equal(sim.bots.filter((b) => b.alive).length, 1, 'escorts stay asleep at wake-up');

  // Phase II wakes 2 escorts.
  lev.hp = Math.floor(lev.maxHp * 0.66);
  ev = sim.applyHit(0, 1, 'p1', 2000);
  assert.ok(ev.some((e) => e[0] === 'boss_phase' && e[1] === 0 && e[2] === 1));
  assert.equal(lev.bossPhase, 1);
  assert.equal(sim.bots.filter((b) => b.alive && b.def.raidAdd).length, 2);

  // Phase III wakes 3 more escorts (5 total).
  lev.hp = Math.floor(lev.maxHp * 0.33);
  ev = sim.applyHit(0, 1, 'p1', 3000);
  assert.equal(lev.bossPhase, 2);
  assert.equal(sim.bots.filter((b) => b.alive && b.def.raidAdd).length, 5);

  // A raid escort never respawns.
  const escort = sim.bots.find((b) => b.def.raidAdd);
  escort.hp = 5;
  sim.applyHit(escort.id, 50, 'p1', 4000);
  assert.equal(escort.alive, false);
  assert.equal(escort.respawnAt, 0);

  // Killing the Leviathan starts the meltdown escape.
  lev.hp = 5;
  ev = sim.applyHit(0, 50, 'p1', 5000);
  assert.equal(lev.alive, false);
  assert.ok(ev.some((e) => e[0] === 'boss_down' && e[1] === 'p1' && e[2] === 0));
  assert.ok(ev.some((e) => e[0] === 'reactor_down'));
  assert.equal(sim.bossDefeated, true);
  assert.equal(sim.escapeActive, true);
  assert.equal(sim.escapeRemaining, RAID.escapeSeconds);
  assert.equal(sim.reactorHp, 0);
  const meta = sim.meta();
  assert.equal(meta.length, 14);
  assert.equal(meta[1], RAID.escapeSeconds);
  assert.equal(meta[12], 2);
  assert.equal(meta[13], 1);
});

test('raid: a world without relays wakes the boss on the first host tick (host migration safe)', () => {
  const bots = [{ id: 0, kind: LEVIATHAN.kind, boss: true, dormant: true, home: [0, 0, 40], maxHp: 1200, raid: true }];
  const sim = new HostSim(makeWorld({ mode: 'raid', relays: [], bots }));
  const ev = sim.update(0.05, noPlayers, 1000);
  assert.ok(ev.some((e) => e[0] === 'boss_awake' && e[1] === 0));
  assert.equal(sim.bots[0].alive, true);
});

test('heist: core frees after the relays, follows the carrier, drops on death and delivers at the exit', () => {
  const world = makeWorld({
    objective: 'heist', bots: [],
    core: { pos: [10, 0, 6], active: false, radius: HEIST.pickupRadius },
  });
  const sim = new HostSim(world);
  const farPilot = new Map([['p1', { alive: true, p: [50, 0, 50] }]]);

  let ev = sim.update(0.05, farPilot, 100);
  assert.equal(sim.core.state, 'sealed');
  assert.equal(ev.some((e) => e[0] === 'core_take'), false);
  assert.deepEqual(sim.batchExtra().cr.slice(0, 4), ['sealed', 10, 0, 6]);

  sim.applyRelayHit(0, 500, 'p1');
  sim.applyRelayHit(1, 500, 'p1');
  ev = sim.update(0.05, farPilot, 200);
  assert.equal(sim.core.state, 'loose');
  assert.deepEqual(sim.core.pos, [10, 0, 6]);
  assert.equal(sim.batchExtra().cr[0], 'loose');

  // Step into the pickup radius.
  const near = new Map([['p1', { alive: true, p: [10, 0, 10] }]]);
  ev = sim.update(0.05, near, 300);
  assert.equal(sim.core.state, 'carried');
  assert.equal(sim.core.carrier, 'p1');
  assert.ok(ev.some((e) => e[0] === 'core_take' && e[1] === 'p1'));

  // The carried core follows the ship.
  const moving = new Map([['p1', { alive: true, p: [20, 2, 20] }]]);
  ev = sim.update(0.05, moving, 400);
  assert.deepEqual(sim.core.pos, [20, 2, 20]);
  assert.deepEqual(sim.batchExtra().cr, ['carried', 20, 2, 20, 'p1']);

  // Carrier dies: the core drops where it was.
  const dead = new Map([['p1', { alive: false, p: [20, 2, 20] }]]);
  ev = sim.update(0.05, dead, 500);
  assert.equal(sim.core.state, 'loose');
  assert.equal(sim.core.carrier, null);
  assert.ok(ev.some((e) => e[0] === 'core_drop' && e[1] === 20 && e[2] === 2 && e[3] === 20));

  // Pick it up again and deliver it at the landing bay.
  ev = sim.update(0.05, moving, 600);
  assert.equal(sim.core.state, 'carried');
  const atExit = new Map([['p1', { alive: true, p: [-40, 0, 0] }]]);
  ev = sim.update(0.05, atExit, 700);
  assert.equal(sim.core.state, 'delivered');
  assert.ok(ev.some((e) => e[0] === 'core_done' && e[1] === 'p1'));
  assert.ok(ev.some((e) => e[0] === 'escaped' && e[1] === 'p1'));
  assert.equal(sim.escaped.has('p1'), true);
  assert.equal(sim.escapeActive, true);
  assert.equal(sim.escapeRemaining, HEIST.breachSeconds);
  assert.equal(sim.reactorHp, 0);
  assert.equal(sim.batchExtra().cr[0], 'delivered');

  // A delivered core stays delivered.
  ev = sim.update(0.05, moving, 800);
  assert.equal(sim.core.state, 'delivered');
  assert.equal(ev.some((e) => e[0] === 'core_done'), false);
});

test('props: crates pay score, fuel tanks blast nearby robots and chain to nearby props', () => {
  const bots = [
    { id: 0, kind: 'drone', home: [4, 0, 0], maxHp: 40 },
    { id: 1, kind: 'drone', home: [65, 0, 60], maxHp: 40 },
    { id: 2, kind: 'drone', ally: true, home: [2, 0, 0], maxHp: 999 },
  ];
  const props = [
    { id: 'prop-0', type: 'fuel', pos: [0, 0, 0], hp: PROPS.fuel.hp, maxHp: PROPS.fuel.hp },
    { id: 'prop-1', type: 'crate', pos: [4, 0, 0], hp: PROPS.crate.hp, maxHp: PROPS.crate.hp },
    { id: 'prop-2', type: 'crate', pos: [50, 0, -50], hp: PROPS.crate.hp, maxHp: PROPS.crate.hp },
    { id: 'prop-3', type: 'crate', pos: [-60, 0, -60], hp: PROPS.crate.hp, maxHp: PROPS.crate.hp },
  ];
  const sim = new HostSim(makeWorld({ bots, props }));
  assert.equal(sim.batchExtra().pr.length, 4);

  // A non-lethal hit reports the new HP and keeps the prop alive.
  let ev = sim.applyPropHit('prop-2', 10, 'p1', 1000);
  assert.ok(ev.some((e) => e[0] === 'prop_hit' && e[1] === 'prop-2' && e[2] === PROPS.crate.hp - 10));
  assert.equal(sim.props.find((p) => p.id === 'prop-2').alive, true);
  assert.equal(ev.some((e) => e[0] === 'prop_down'), false);

  // Supply crate destroyed: score event, no blast.
  ev = sim.applyPropHit('prop-2', 100, 'p1', 1100);
  const crateDown = ev.find((e) => e[0] === 'prop_down' && e[1] === 'prop-2');
  assert.ok(crateDown);
  assert.equal(crateDown[2], 'crate');
  assert.equal(crateDown[6], 'p1');
  assert.deepEqual(crateDown.slice(7), [0, 0, 0, PROPS.crate.score]);
  assert.equal(sim.props.find((p) => p.id === 'prop-2').alive, false);

  // Fuel tank destroyed: blasts the nearby drone, ignores the wingman, chains into the nearby crate.
  ev = sim.applyPropHit('prop-0', 100, 'p1', 1200);
  const fuelDown = ev.find((e) => e[0] === 'prop_down' && e[1] === 'prop-0');
  assert.ok(fuelDown);
  assert.equal(fuelDown[2], 'fuel');
  assert.equal(fuelDown[7], PROPS.fuel.blastRadius);
  assert.equal(fuelDown[8], PROPS.fuel.blastDmg);
  assert.equal(fuelDown[9], PROPS.fuel.shipDmg);
  assert.equal(sim.bots[0].alive, false, 'drone inside the blast is destroyed');
  assert.equal(sim.bots[0].hp, 0);
  assert.equal(sim.bots[2].hp, 999, 'a wingman takes no blast damage');
  assert.equal(sim.bots[1].hp, 40, 'far drone is untouched');
  assert.ok(ev.some((e) => e[0] === 'prop_down' && e[1] === 'prop-1'), 'the blast chains into the crate next door');
  assert.equal(sim.props.find((p) => p.id === 'prop-1').alive, false);
  assert.equal(sim.props.find((p) => p.id === 'prop-3').alive, true, 'far crate is untouched');
  assert.equal(sim.props.find((p) => p.id === 'prop-3').hp, PROPS.crate.hp);

  // Dead props ignore further hits. batchExtra reports zero HP for destroyed props.
  assert.deepEqual(sim.applyPropHit('prop-0', 50, 'p1', 1300), []);
  const pr = sim.batchExtra().pr;
  assert.deepEqual(pr.find(([id]) => id === 'prop-0'), ['prop-0', 0]);
  assert.deepEqual(pr.find(([id]) => id === 'prop-3'), ['prop-3', PROPS.crate.hp]);
});

test('mine events: start after the delay, last their duration, then end and resync', () => {
  const world = makeWorld({ seed: 4242 });
  const sim = new HostSim(world);
  const log = [];
  let now = 0;
  for (let i = 0; i < 300; i++) {
    now += 250;
    for (const e of sim.update(0.25, noPlayers, now)) log.push({ e, at: now });
  }
  const start = log.find((x) => x.e[0] === 'mine_event');
  assert.ok(start, 'a mine event starts once the first delay passes');
  const expectedType = pickMineEvent(4242, 0, '');
  assert.equal(start.e[1], expectedType);
  assert.equal(start.e[3], MINE_EVENTS[expectedType].durationMs);
  assert.ok(start.at >= MINE_EVENT_TIMING.firstDelayMs, 'no event during the first delay');
  assert.ok(start.at <= MINE_EVENT_TIMING.firstDelayMs + 300);
  const end = log.find((x) => x.e[0] === 'mine_event_end' && x.e[1] === expectedType);
  assert.ok(end, 'the event ends with mine_event_end');
  assert.ok(Math.abs((end.at - start.at) - MINE_EVENTS[expectedType].durationMs) <= 300);
  assert.equal(sim.event, null);
  assert.equal(sim.eventPrev, expectedType);

  // batchExtra carries the active event while it runs.
  sim.event = { type: 'grav', seed: 99, durMs: 12000, remainingMs: 12000, impactCdMs: 0, impactsDone: 0 };
  assert.deepEqual(sim.batchExtra().mx, ['grav', 99, 12000]);
  sim.event = null;
});

test('mine events: cave-in impacts damage robots near the seeded room points only', () => {
  const pts = caveInImpacts([[0, 0, 0]], 777, MINE_EVENTS.cavein.impacts);
  const bots = [
    { id: 0, kind: 'drone', home: [...pts[0]], maxHp: 300 },
    { id: 1, kind: 'drone', home: [...pts[1]], maxHp: 300 },
    { id: 2, kind: 'drone', home: [65, 0, 65], maxHp: 300 },
  ];
  const sim = new HostSim(makeWorld({ bots }));
  sim.event = { type: 'cavein', seed: 777, durMs: MINE_EVENTS.cavein.durationMs, remainingMs: MINE_EVENTS.cavein.durationMs, impactCdMs: 0, impactsDone: 0 };
  let ev = sim.update(0.05, noPlayers, 50);
  assert.equal(sim.event.impactsDone, 1);
  assert.ok(ev.some((e) => e[0] === 'r_hit' && e[1] === 0));
  assert.equal(sim.bots[0].hp, 300 - MINE_EVENTS.cavein.botDmg);
  assert.equal(sim.bots[2].hp, 300, 'a robot far from every impact is untouched');
  assert.equal(sim.bots[2].alive, true);

  // Run the rest of the event: all four impacts land, then the event ends.
  const all = [];
  let now = 50;
  for (let i = 0; i < 48; i++) {
    now += 250;
    all.push(...sim.update(0.25, noPlayers, now));
  }
  assert.equal(sim.event, null);
  assert.ok(all.some((e) => e[0] === 'mine_event_end' && e[1] === 'cavein'));
  assert.ok(sim.bots[0].hp <= 300 - MINE_EVENTS.cavein.botDmg * 2, 'more impacts landed on the nearby robot');
  assert.equal(sim.bots[2].hp, 300);
});

test('mine events: blackout slows robot fire, and only in PvE modes', () => {
  function shootCooldowns(blackout) {
    const bots = [{ id: 0, kind: 'drone', home: [0, 0, 0], maxHp: 80 }];
    const sim = new HostSim(makeWorld({ bots }));
    const players = new Map([['p1', { alive: true, p: [25, 0, 0] }]]);
    if (blackout) sim.event = { type: 'blackout', seed: 1, durMs: 60000, remainingMs: 60000, impactCdMs: 0, impactsDone: 0 };
    const cds = [];
    let now = 0;
    for (let i = 0; i < 4000 && cds.length < 12; i++) {
      now += 50;
      sim.update(0.05, players, now);
      if (sim.drainEnemyShots().length > 0) cds.push(sim.bots[0].fireCd);
    }
    return cds;
  }
  const normal = shootCooldowns(false);
  const dark = shootCooldowns(true);
  assert.equal(normal.length, 12, 'drone fired normally');
  assert.equal(dark.length, 12, 'drone fired during the blackout');
  const avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  assert.ok(avg(normal) < 1.4, `normal cooldown average ${avg(normal)}`);
  assert.ok(avg(dark) > 1.47, `blackout cooldown average ${avg(dark)}`);
  assert.ok(Math.max(...dark) <= BOT_TYPES.drone.fireRate / MINE_EVENTS.blackout.botRate * 1.18 + 1e-6);

  // PvP worlds never schedule mine events.
  const pvp = new HostSim(makeWorld({ mode: 'anarchy', relays: [] }));
  for (let i = 0; i < 320; i++) pvp.update(0.25, noPlayers, (i + 1) * 250);
  assert.equal(pvp.event, null);
  assert.equal(pvp.eventIndex, 0);
});

test('sudden death: Survival wave 10 wakes the Core Warden Prime boss with escorts', () => {
  const defs = [];
  for (let i = 0; i < 8; i++) defs.push({ id: i, kind: 'drone', home: [-60 + i * 8, 0, 50], maxHp: 40, wave: true, dormant: true });
  defs.push({ id: 8, kind: SUDDEN_DEATH.bossKind, boss: true, dormant: true, suddenDeath: true, home: [0, 0, 30] });
  const sim = new HostSim(makeWorld({ mode: 'survival', bots: defs }));
  const boss = sim.bots[8];
  assert.equal(boss.boss, true);
  assert.equal(boss.wave, true, 'the boss counts toward the wave');
  assert.equal(sim.meta().length, 12, 'survival meta stays 12 fields with the dormant boss');
  assert.equal(boss.alive, false);

  sim.wave = SUDDEN_DEATH.wave - 1;
  sim.waveTimer = 0.01;
  let ev = sim.update(0.05, noPlayers, 1000);
  assert.ok(ev.some((e) => e[0] === 'wave_start' && e[1] === SUDDEN_DEATH.wave));
  assert.equal(boss.alive, true);
  assert.equal(boss.hp, boss.maxHp);
  assert.equal(boss.maxHp, Math.round(BOT_TYPES[SUDDEN_DEATH.bossKind].hp * SUDDEN_DEATH.bossHpMult));
  assert.equal(sim.bots.slice(0, 8).filter((b) => b.alive).length, SUDDEN_DEATH.escorts);

  // Killing the boss counts as a boss down; the wave only clears when every robot is dead.
  boss.hp = 5;
  ev = sim.applyHit(boss.id, 50, 'p1', 2000);
  assert.ok(ev.some((e) => e[0] === 'boss_down' && e[2] === boss.id));
  assert.equal(sim.bossDefeated, true);
  for (const b of sim.bots) {
    if (!b.alive) continue;
    b.hp = 5;
    sim.applyHit(b.id, 50, 'p1', 2000);
  }
  ev = sim.update(0.05, noPlayers, 3000);
  assert.ok(ev.some((e) => e[0] === 'wave_clear' && e[1] === SUDDEN_DEATH.wave));
  assert.ok(ev.some((e) => e[0] === 'survival_win'));
  assert.equal(sim.survivalWon, true);
});

test('meta keeps 12 fields for plain worlds; batchExtra has no core or event keys unless active', () => {
  const sim = new HostSim(makeWorld());
  assert.equal(sim.meta().length, 12);
  assert.deepEqual(sim.batchExtra(), {});
  assert.equal(sim.core, null);
  assert.equal(sim.event, null);
  assert.equal(sim.isRaid, false);
});
