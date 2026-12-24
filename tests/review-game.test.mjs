// Regression tests for Game methods fixed in the code review (run without a DOM by
// calling the prototype methods with small fake instances).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game.js';
import { createWorld, findCellPath } from '../src/game/level.js';
import { REPLAY_MAX_CHARS } from '../src/shared/config.js';

const proto = Game.prototype;

test('sendBatch drops queued shots and events when there is no transport or no ship', () => {
  const offline = { transport: null, me: {}, outShots: [[1, 2]], outEvents: [['r_hit_req', 0, 5, 'p1']] };
  proto.sendBatch.call(offline, true);
  assert.equal(offline.outShots.length, 0);
  assert.equal(offline.outEvents.length, 0);

  const noShip = { transport: { broadcast() { throw new Error('must not broadcast'); } }, me: null, outShots: [[1]], outEvents: [['x']] };
  proto.sendBatch.call(noShip, false);
  assert.equal(noShip.outShots.length, 0);
  assert.equal(noShip.outEvents.length, 0);
});

test('handleHello keeps the pilot joined while their resync is pending', () => {
  const timers = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => { timers.push(fn); return 0; };
  try {
    const rec = { pid: 'p2', joined: true, online: true, lastRecv: 0, metaAt: 0, rejoinedAt: 0 };
    const fake = {
      screenMode: 'match', pid: 'host', isHost: true, matchActive: true, ended: false, joinedActive: false,
      ensurePlayer: () => rec,
      updateHost() { throw new Error('must not run when not joinedActive'); },
    };
    proto.handleHello.call(fake, { i: 'p2', j: 1, a: 1, w: 1 });
    assert.equal(rec.joined, true);
    assert.equal(rec.online, true);
    assert.equal(timers.length, 1);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

test('hitReactorDamage ignores hits after the match ended', () => {
  let hits = 0;
  let audioHits = 0;
  const hostSim = { reactorHp: 100, applyReactorHit() { hits++; return []; } };
  const fake = {
    matchActive: false, ended: true, matchMode: 'coop', hostSim, isHost: true,
    addWeaponXp() {}, applyHostEvents() {}, hitMarkerUntil: 0, audio: { hit() { audioHits++; } },
  };
  proto.hitReactorDamage.call(fake, 25, null);
  assert.equal(hits, 0);
  assert.equal(audioHits, 0);

  fake.matchActive = true; fake.ended = false;
  proto.hitReactorDamage.call(fake, 25, null);
  assert.equal(hits, 1);
  assert.equal(audioHits, 1);
});

test('updateLocalShots does not move or hit shots after the match ended', () => {
  const shot = { w: 0, life: 1, age: 0, pos: { addScaledVector() { throw new Error('must not move'); } }, dir: {} };
  const fake = { matchActive: false, ended: true, localShots: [shot] };
  proto.updateLocalShots.call(fake, 0.1, 0);
  assert.equal(fake.localShots.length, 1);
});

test('buildSummary includes difficulty and finishedAt for the result card', () => {
  const fake = {
    matchMode: 'survival', matchDifficulty: 'cadet', hostSim: null, matchId: 3, elapsed: 87.4, worldSeed: 7,
    world: { mapId: 'arena', mapName: 'Foundry Ring', killLimit: 0, objective: 'core', bossEnabled: false, hazardsEnabled: true, modifier: 'none' },
    pid: 'p1', name: 'Alice', color: '#ffffff', team: 0,
    scores: new Map([['p1', { score: 1234, kills: 5, deaths: 1 }]]), players: new Map(),
    ensureScore: proto.ensureScore, boardEntries: proto.boardEntries, teamOf: proto.teamOf,
  };
  const before = Date.now();
  const summary = proto.buildSummary.call(fake, 'complete', 'p1', 'p1');
  assert.equal(summary.difficulty, 'cadet');
  assert.ok(Number.isFinite(summary.finishedAt));
  assert.ok(summary.finishedAt >= before && summary.finishedAt <= Date.now());
  assert.equal(summary.players[0].score, 1234);
});

test('toggleMap flips the map state and fires the tutorial hook', () => {
  const actions = [];
  const fake = { mapOpen: false, opts: { onTutorialAction: (a) => actions.push(a) } };
  assert.equal(proto.toggleMap.call(fake), true);
  assert.equal(fake.mapOpen, true);
  assert.equal(proto.toggleMap.call(fake), false);
  assert.equal(fake.mapOpen, false);
  assert.deepEqual(actions, ['map', 'map']);
});

test('replayPositions follows the frozen roster order, not the players map order', () => {
  const fake = {
    pid: 'p1', me: { p: { x: 1, y: 2, z: 3 } },
    players: new Map([
      ['p4', { pos: { x: 9, y: 9, z: 9 } }],
      ['p2', { pos: { x: 4, y: 5, z: 6 } }],
    ]),
  };
  const cols = proto.replayPositions.call(fake, ['p1', 'p2', 'p3']);
  assert.deepEqual(cols, [[1, 2, 3], [4, 5, 6], [0, 0, 0]]);
});

test('getReplayPayload keeps the roster order, appends late joiners, and thins samples evenly', () => {
  const roster = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'];
  const players = new Map(roster.slice(1).map((pid, i) => [pid, { name: `Pilot ${i + 2}` }]));
  players.set('p9', { name: 'Late' });
  const samples = [];
  for (let i = 0; i < 2000; i++) {
    samples.push({ t: i * 0.5, p: roster.map((_, c) => [1000 + i + c * 0.1, -987.6, 543.2]) });
  }
  const fake = {
    pid: 'p1', name: 'Alice', matchMode: 'survival', elapsed: 1000, world: { mapId: 'arena' },
    players, ensureScore: proto.ensureScore, boardEntries: proto.boardEntries,
    replayRecorder: {
      synced: false, finished: true, finalDur: 1000, roster: [...roster], cells: [],
      samples, events: [{ t: 1, kind: 'finish' }], names: [], escaped: new Set(),
    },
    replaySyncRoster: proto.replaySyncRoster, replayNameOf: proto.replayNameOf,
  };
  const payload = proto.getReplayPayload.call(fake);
  assert.ok(payload);
  assert.deepEqual(payload.players.map((p) => p.name), ['Alice', 'Pilot 2', 'Pilot 3', 'Pilot 4', 'Pilot 5', 'Pilot 6', 'Pilot 7', 'Pilot 8']);
  assert.ok(payload.samples.length < samples.length, 'oversized samples should be thinned');
  assert.ok(payload.samples.length >= 2);
  assert.equal(payload.samples[0].t, 0);
  assert.equal(payload.samples[payload.samples.length - 1].t, samples[samples.length - 1].t);
  assert.ok(JSON.stringify(payload).length <= REPLAY_MAX_CHARS);
  for (let i = 1; i < payload.samples.length; i++) assert.ok(payload.samples[i].t > payload.samples[i - 1].t, 'samples stay in time order');
});

test('offline bots can pathfind because setupWorldVisuals stores the nav graph', () => {
  const src = readFileSync(new URL('../src/game/game.js', import.meta.url), 'utf8');
  assert.match(src, /this\.nav = world\.nav;/);
  assert.ok(src.indexOf('this.nav = world.nav;') < src.indexOf('findCellPath(this.nav'), 'nav is stored before bots use it');
  for (const [mode, mapId] of [['anarchy', 'arena'], ['survival', 'arena'], ['coop', 'abyss']]) {
    const world = createWorld(42, mode, 'pilot', { mapId, rules: { botCount: 6 } });
    assert.ok(world.nav && world.nav.cellMap && Object.keys(world.nav.edges).length > 0, `${mode} world has a nav graph`);
    const ids = world.cells.map((c) => c.id);
    const path = findCellPath(world.nav, ids[0], ids[ids.length - 1]);
    assert.equal(path[0].cell, ids[0]);
    assert.ok(path.length >= 1);
  }
});
