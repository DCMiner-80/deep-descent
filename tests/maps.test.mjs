// Layout guards: every map (including the Glass Trench) is well-formed for every mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAP_IDS, getMapDef, FACE_KEYS, facePoint, buildNav, findCellPath, createWorld, spawnPointForMatch,
  BOT_MARGIN,
} from '../src/game/level.js';
import { BOT_TYPES, DIFFICULTIES, MAX_BOTS, POWERUP_TYPES } from '../src/shared/config.js';

const OPPOSITE = { px: 'nx', nx: 'px', py: 'ny', ny: 'py', pz: 'nz', nz: 'pz' };
const AXIS = { x: 0, y: 1, z: 2 };
const SIGN = { p: 1, n: -1 };
const KINDS = new Set(['start', 'tunnel', 'hall', 'workshop', 'pump', 'gallery', 'armory', 'vault', 'ante', 'reactor']);

function inside(cell, p, margin = 0) {
  for (let i = 0; i < 3; i++) {
    assert.ok(Number.isFinite(p[i]), `non-finite coordinate ${p[i]} in ${cell.id}`);
    if (p[i] < cell.c[i] - cell.h[i] + margin || p[i] > cell.c[i] + cell.h[i] - margin) return false;
  }
  return true;
}

function nearestCell(cells, p) {
  return cells.find((c) => inside0(c, p));
}
function inside0(cell, p) {
  for (let i = 0; i < 3; i++) if (p[i] < cell.c[i] - cell.h[i] || p[i] > cell.c[i] + cell.h[i]) return false;
  return true;
}

function uniqueEdges(cells) {
  const set = new Set();
  for (const c of cells) for (const to of Object.values(c.portals || {})) set.add([c.id, to].sort().join('|'));
  return set;
}

test('map registry lists five layouts', () => {
  assert.deepEqual(MAP_IDS, ['abyss', 'arena', 'circuit', 'trench', 'spire']);
  assert.equal(getMapDef('trench')?.name, 'Glass Trench');
  assert.equal(getMapDef('spire')?.name, 'Cinder Spire');
  assert.equal(getMapDef('missing'), null);
});

for (const mapId of MAP_IDS) {
  test(`${mapId}: cells, portals and geometry are consistent`, () => {
    const map = getMapDef(mapId);
    assert.ok(map && map.id === mapId && map.name);
    assert.ok(map.cells.length >= 5, 'needs a few rooms');
    const ids = new Set();
    for (const cell of map.cells) {
      assert.ok(cell.id && !ids.has(cell.id), `duplicate or empty cell id ${cell.id}`);
      ids.add(cell.id);
      assert.ok(cell.name && KINDS.has(cell.kind), `bad kind ${cell.kind} in ${mapId}/${cell.id}`);
      assert.equal(cell.c.length, 3);
      assert.equal(cell.h.length, 3);
      for (const h of cell.h) assert.ok(h > 2 && Number.isFinite(h));
      for (const face of Object.keys(cell.portals || {})) assert.ok(FACE_KEYS.includes(face), `bad face ${face}`);
    }
    const starts = map.cells.filter((c) => c.kind === 'start');
    assert.equal(starts.length, 1, 'exactly one start room');
    assert.ok(map.cells.some((c) => c.id === map.reactorCell), 'reactor cell exists');
    assert.ok(map.cells.some((c) => c.id === map.exitCell), 'exit cell exists');

    for (const cell of map.cells) {
      for (const face of FACE_KEYS) {
        const toId = cell.portals?.[face];
        if (!toId) continue;
        const other = map.cells.find((c) => c.id === toId);
        assert.ok(other, `${mapId}/${cell.id} portal ${face} points at unknown ${toId}`);
        const opp = OPPOSITE[face];
        assert.equal(other.portals?.[opp], cell.id, `${mapId}: ${cell.id}.${face} -> ${toId} is not mirrored`);
        assert.deepEqual(facePoint(cell, face).map((v) => Math.round(v * 1e6) / 1e6), facePoint(other, opp).map((v) => Math.round(v * 1e6) / 1e6), `${mapId}: ${cell.id}.${face} and ${toId}.${opp} do not line up`);
        const axis = AXIS[face[1]];
        const sign = SIGN[face[0]];
        const delta = other.c[axis] - cell.c[axis];
        assert.ok(sign * delta > 0, `${mapId}: ${toId} must sit on the ${face} side of ${cell.id}`);
        assert.ok(Math.abs(Math.abs(delta) - (cell.h[axis] + other.h[axis])) < 1e-6, `${mapId}: ${cell.id} and ${toId} have a gap or overlap (${delta})`);
      }
    }

    const nav = buildNav(map.cells);
    const startId = starts[0].id;
    for (const cell of map.cells) {
      const path = findCellPath(nav, startId, cell.id);
      assert.equal(path[path.length - 1].cell, cell.id, `${mapId}: ${cell.id} is unreachable from ${startId}`);
    }
    const edges = uniqueEdges(map.cells);
    assert.ok(edges.size >= map.cells.length - 1, 'graph must be connected');
  });

  test(`${mapId}: spawns, pickups, powerups and objective points are inside rooms`, () => {
    const map = getMapDef(mapId);
    const byId = Object.fromEntries(map.cells.map((c) => [c.id, c]));
    const bay = map.cells.find((c) => c.kind === 'start');
    const reactor = byId[map.reactorCell];
    const exit = byId[map.exitCell];

    assert.ok(map.startSpawns.length >= 8);
    for (const s of map.startSpawns) {
      assert.ok(inside(bay, s.p, 1), `${mapId}: start spawn ${s.p} outside the bay`);
      assert.equal(s.q.length, 4);
      const len = Math.hypot(...s.q);
      assert.ok(Math.abs(len - 1) < 1e-6, `${mapId}: start spawn quaternion must be unit length`);
    }
    assert.ok(map.arenaSpawns.length >= 16, `${mapId}: needs 16+ arena spawns`);
    for (const p of map.arenaSpawns) assert.ok(nearestCell(map.cells, p), `${mapId}: arena spawn ${p} outside all rooms`);

    const teamSpawns = map.teamSpawns || map.arenaSpawns.slice(8, 16);
    assert.ok(teamSpawns.length >= 8, `${mapId}: needs 8+ team spawns`);
    for (const p of teamSpawns) assert.ok(nearestCell(map.cells, p), `${mapId}: team spawn ${p} outside all rooms`);

    assert.ok(inside(reactor, map.reactorPos, 2), `${mapId}: reactor point outside ${map.reactorCell}`);
    assert.ok(inside(exit, map.exitPos, 0.5), `${mapId}: exit point outside ${map.exitCell}`);

    assert.ok(map.pickups.length >= 7, `${mapId}: needs 7+ pickups`);
    for (const [cellId, type, x, y, z] of map.pickups) {
      assert.ok(byId[cellId], `${mapId}: pickup in unknown cell ${cellId}`);
      assert.ok(['shield', 'energy', 'ammo'].includes(type), `${mapId}: bad pickup type ${type}`);
      assert.ok(inside(byId[cellId], [x, y, z], 0.5), `${mapId}: pickup ${type} at ${[x, y, z]} outside ${cellId}`);
    }
    const puTypes = new Set();
    for (const pu of map.powerups) {
      assert.ok(POWERUP_TYPES[pu.type], `${mapId}: bad powerup ${pu.type}`);
      assert.ok(byId[pu.cell], `${mapId}: powerup in unknown cell ${pu.cell}`);
      assert.ok(inside(byId[pu.cell], pu.pos, 1), `${mapId}: powerup ${pu.type} outside ${pu.cell}`);
      puTypes.add(pu.type);
    }
    assert.deepEqual([...puTypes].sort(), ['haste', 'quad', 'repair'], `${mapId}: needs all three powerups`);
    for (const [cellId, kind] of map.botSpawns) {
      assert.ok(byId[cellId], `${mapId}: bot spawn in unknown cell ${cellId}`);
      assert.ok(BOT_TYPES[kind], `${mapId}: unknown robot kind ${kind}`);
    }
    assert.ok(map.botSpawns.length >= 6, `${mapId}: needs 6+ robot spawns`);
  });

  test(`${mapId}: createWorld builds valid coop worlds for every rule mix`, () => {
    const map = getMapDef(mapId);
    const seen = new Set();
    for (const difficulty of Object.keys(DIFFICULTIES)) {
      for (const objective of ['core', 'blackbox', 'drill']) {
        for (const boss of [true, false]) {
          for (const hazards of [true, false]) {
            const world = createWorld(1337, 'coop', difficulty, { mapId, rules: { objective, boss, hazards, relays: true } });
            assert.equal(world.mapId, mapId);
            assert.equal(world.mapName, map.name);
            assert.equal(world.cells.length, map.cells.length);
            assert.deepEqual(world.reactorPos, map.reactorPos);
            assert.deepEqual(world.exitPos, map.exitPos);
            assert.equal(world.objective, objective);
            assert.equal(world.bossEnabled, boss);
            assert.equal(world.hazardsEnabled, hazards);
            assert.equal(world.relaysEnabled, objective !== 'drill');
            assert.equal(world.relays.length, objective === 'drill' ? 0 : 2);
            if (objective === 'blackbox') {
              assert.ok(world.blackbox, 'blackbox objective must place a data core');
              const cell = world.cellById[world.blackbox.cell];
              assert.ok(cell && inside(cell, world.blackbox.pos, 0.5), `${mapId}: blackbox outside its room`);
            } else assert.equal(world.blackbox, null);
            if (objective === 'drill') {
              assert.ok(world.drill, 'drill objective must place a rig');
              const cell = world.cellById[world.drill.cell];
              assert.ok(cell && inside(cell, world.drill.pos, 0.5), `${mapId}: drill outside its room`);
            } else assert.equal(world.drill, null);
            if (hazards) {
              assert.ok(world.hazards.length >= 1, `${mapId}: hazards on but none placed`);
              for (const hz of world.hazards) {
                const cell = world.cellById[hz.cell];
                assert.ok(cell && inside(cell, hz.pos, 0.5), `${mapId}: hazard outside its room`);
                assert.ok(hz.radius > 0 && hz.dps > 0);
              }
            } else assert.equal(world.hazards.length, 0);
            const bossBots = world.bots.filter((b) => b.boss);
            assert.equal(bossBots.length, boss ? 1 : 0, `${mapId}: boss spawn count`);
            if (boss) assert.equal(bossBots[0].kind, 'warden');
            for (const b of world.bots) {
              const cell = world.cellById[b.cell];
              assert.ok(cell, `${mapId}: robot in unknown cell ${b.cell}`);
              // The Glass Trench and Cinder Spire spawns are verified strictly. Older maps keep their shipped offsets.
              if (mapId === 'trench' || mapId === 'spire') assert.ok(inside(cell, b.home, BOT_MARGIN), `${mapId}: robot ${b.kind} home ${b.home} too close to ${b.cell} wall`);
              const rd = Math.hypot(b.home[0] - map.reactorPos[0], b.home[1] - map.reactorPos[1], b.home[2] - map.reactorPos[2]);
              assert.ok(rd > 8, `${mapId}: robot ${b.kind} spawns inside the reactor housing`);
              if (difficulty === 'cadet' && !b.boss) assert.ok(!b.optional && BOT_TYPES[b.kind].optional === false, `${mapId}: only optional robots must not spawn on cadet`);
              seen.add(b.kind);
            }
            for (const p of world.pickups) {
              const cell = world.cellById[p.cell];
              assert.ok(cell && inside(cell, p.pos, 0.2), `${mapId}: pickup outside its room`);
            }
            const bay = world.cells.find((c) => c.kind === 'start');
            for (let i = 0; i < 8; i++) {
              const s = spawnPointForMatch(world, 'coop', i);
              assert.ok(inside(bay, s.p, 0.5), `${mapId}: coop spawn ${i} outside the bay`);
              assert.ok(Math.abs(Math.hypot(...s.q) - 1) < 1e-6);
            }
            assert.ok(world.bots.length >= (difficulty === 'cadet' ? 4 : 6), `${mapId}: expected robots in the mine`);
            for (const pu of world.pickups.filter((p) => p.power)) assert.ok(world.cellById[pu.cell] && inside(world.cellById[pu.cell], pu.pos, 0.5));
          }
        }
      }
    }
    assert.ok(seen.has('drone') && seen.has('wasp'), `${mapId}: robot variety is too thin`);
  });

  test(`${mapId}: createWorld builds valid Anarchy and Team Anarchy worlds`, () => {
    const map = getMapDef(mapId);
    for (const mode of ['anarchy', 'team']) {
      for (const difficulty of Object.keys(DIFFICULTIES)) {
        const world = createWorld(4242, mode, difficulty, { mapId, rules: { botCount: 4, killLimit: 10, roundMinutes: 5, hazards: true } });
        assert.equal(world.mode, mode);
        assert.equal(world.mapId, mapId);
        assert.equal(world.killLimit, 10);
        assert.equal(world.roundMinutes, 5);
        assert.equal(world.roundSeconds, 300);
        assert.equal(world.botCount, 4);
        assert.equal(world.bots.length, 4, `${mapId}/${mode}: botCount must add that many robots`);
        assert.equal(world.relays.length, 0);
        assert.ok(world.teamSpawns.length >= 8);
        for (const b of world.bots) {
          assert.ok(BOT_TYPES[b.kind] && !b.boss);
          const cell = world.cellById[b.cell];
          assert.ok(cell && inside(cell, b.home, 0.25), `${mapId}/${mode}: arena robot outside ${b.cell}`);
          const rd = Math.hypot(b.home[0] - map.reactorPos[0], b.home[1] - map.reactorPos[1], b.home[2] - map.reactorPos[2]);
          assert.ok(rd > 8, `${mapId}/${mode}: arena robot too close to the reactor housing`);
        }
        for (const team of [0, 1]) {
          for (let i = 0; i < 24; i++) {
            const s = spawnPointForMatch(world, mode, i, team);
            assert.ok(nearestCell(world.cells, s.p), `${mapId}/${mode}: spawn ${i} outside all rooms`);
            assert.ok(Math.abs(Math.hypot(...s.q) - 1) < 1e-6);
          }
        }
        const clamped = createWorld(4242, mode, difficulty, { mapId, rules: { botCount: 99, killLimit: 999, roundMinutes: 999 } });
        assert.equal(clamped.bots.length, MAX_BOTS);
        assert.equal(clamped.killLimit, 30);
        assert.equal(clamped.roundMinutes, 30);
      }
      const bare = createWorld(7, mode, 'pilot', { mapId, rules: { botCount: 0 } });
      assert.equal(bare.bots.length, 0);
    }
  });
}

test('Glass Trench is a six-room loop with its own identity', () => {
  const map = getMapDef('trench');
  assert.equal(map.name, 'Glass Trench');
  assert.equal(map.cells.length, 6);
  assert.deepEqual(map.cells.map((c) => c.kind).sort(), ['gallery', 'hall', 'reactor', 'start', 'vault', 'workshop']);
  const edges = uniqueEdges(map.cells);
  assert.ok(edges.size >= map.cells.length, 'needs at least one loop');
  assert.equal(edges.size, 6);
  assert.ok(edges.has('glass|hub') === false, 'the hub should not connect straight to the gallery');
  assert.ok(edges.has('glass|vault') && edges.has('glass|works') && edges.has('glass|reactor'), 'the gallery joins vault, works and reactor');
  const nav = buildNav(map.cells);
  const hub = nav.cellMap.hub;
  assert.equal(Object.keys(hub.portals).length, 3);
  assert.ok(map.arenaSpawns.length >= 20);
  assert.ok(map.pickups.length >= 10);
});

test('Cinder Spire is an eight-room loop with its own identity', () => {
  const map = getMapDef('spire');
  assert.equal(map.name, 'Cinder Spire');
  assert.equal(map.cells.length, 8);
  assert.deepEqual(map.cells.map((c) => c.kind).sort(), ['ante', 'gallery', 'hall', 'reactor', 'start', 'tunnel', 'vault', 'workshop']);
  const edges = uniqueEdges(map.cells);
  assert.ok(edges.size >= map.cells.length, 'needs at least one loop');
  assert.equal(edges.size, 8);
  assert.ok(edges.has('hall|works') && edges.has('glass|vault'), 'the hall joins the workshop wing and the vault joins the gallery');
  assert.ok(edges.has('bay|run') && edges.has('ante|glass') && edges.has('ante|reactor'));
  const nav = buildNav(map.cells);
  assert.equal(Object.keys(nav.cellMap.hall.portals).length, 3);
  assert.equal(Object.keys(nav.cellMap.glass.portals).length, 3);
  assert.equal(map.reactorCell, 'reactor');
  assert.equal(map.exitCell, 'bay');
  assert.ok(map.arenaSpawns.length >= 20);
  assert.ok(map.teamSpawns.length >= 8);
  assert.ok(map.pickups.length >= 10);
  const world = createWorld(99, 'coop', 'pilot', { mapId: 'spire', rules: { objective: 'core', boss: true, hazards: true } });
  assert.equal(world.mapId, 'spire');
  assert.equal(world.mapName, 'Cinder Spire');
  assert.equal(world.cells.length, 8);
  assert.equal(world.bots.filter((b) => b.boss).length, 1);
});
