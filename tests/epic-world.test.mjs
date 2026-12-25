// World/render slice of the epic expansion: raid, heist, props, sudden death, HUD and adaptive audio.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorld, isPveMode, getMapDef, MAP_IDS } from '../src/game/level.js';
import { BOT_TYPES, DIFFICULTIES, SURVIVAL } from '../src/shared/config.js';
import { PROPS, HEIST, LEVIATHAN, SUDDEN_DEATH, leviathanHp } from '../src/shared/epic.js';
import { drawRadar, drawMap } from '../src/game/hud.js';
import { GameAudio } from '../src/game/audio.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const MODES_WITH_PROPS = ['coop', 'raid', 'survival', 'anarchy', 'team'];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function inside(cell, p, margin = 0) {
  for (let i = 0; i < 3; i++) {
    assert.ok(Number.isFinite(p[i]), `non-finite coordinate ${p[i]} in ${cell.id}`);
    if (p[i] < cell.c[i] - cell.h[i] + margin || p[i] > cell.c[i] + cell.h[i] - margin) return false;
  }
  return true;
}

function makeCanvas(w = 760, h = 520) {
  const calls = { fillText: [], fillStyles: [] };
  const grad = { addColorStop() {} };
  const ctx = new Proxy({}, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => grad;
      if (prop === 'measureText') return (text) => ({ width: String(text).length * 6 });
      if (prop === 'fillText') return (text) => { calls.fillText.push(String(text)); };
      return () => {};
    },
    set(target, prop, value) {
      target[prop] = value;
      if (prop === 'fillStyle') calls.fillStyles.push(String(value));
      return true;
    },
  });
  return { canvas: { width: w, height: h, clientWidth: w, clientHeight: h, getContext: () => ctx }, calls };
}

test('isPveMode includes raid', () => {
  assert.equal(isPveMode('coop'), true);
  assert.equal(isPveMode('survival'), true);
  assert.equal(isPveMode('raid'), true);
  assert.equal(isPveMode('anarchy'), false);
  assert.equal(isPveMode('team'), false);
});

for (const mapId of MAP_IDS) {
  test(`${mapId}: raid world places a dormant Leviathan, escorts and relays`, () => {
    const map = getMapDef(mapId);
    const world = createWorld(1337, 'raid', 'pilot', {
      mapId, rules: { crew: 3, botCount: 0, relays: false, objective: 'blackbox', boss: true, hazards: true },
    });
    assert.equal(world.mode, 'raid');
    assert.equal(world.raid, true);
    assert.equal(world.mapId, mapId);
    assert.equal(world.objective, 'core', 'raid always uses the core objective');
    assert.equal(world.bossEnabled, false, 'no optional Warden in raid');
    assert.equal(world.relaysEnabled, true, 'raid forces relays on');
    assert.equal(world.relays.length, 2);
    assert.equal(world.core, null);
    assert.equal(world.suddenDeathBossId, null);

    const leviathans = world.bots.filter((b) => b.kind === 'leviathan');
    assert.equal(leviathans.length, 1);
    const lev = leviathans[0];
    assert.equal(lev.boss, true);
    assert.equal(lev.dormant, true);
    assert.equal(lev.raid, true);
    assert.equal(lev.maxHp, leviathanHp(3));
    assert.equal(lev.cell, map.reactorCell);
    const rc = world.cellById[map.reactorCell];
    assert.ok(inside(rc, lev.home, 2), 'Leviathan home inside the reactor room');
    assert.ok(dist(lev.home, world.reactorPos) > 8, 'Leviathan clear of the reactor housing');

    const escorts = world.bots.filter((b) => b.raidAdd);
    assert.equal(escorts.length, LEVIATHAN.adds.escorts);
    for (const e of escorts) {
      assert.equal(e.dormant, true);
      assert.ok(['wasp', 'drone'].includes(e.kind));
      assert.equal(e.cell, map.reactorCell);
      assert.ok(e.maxHp > 0);
      assert.ok(inside(rc, e.home, 2), `escort home inside ${map.reactorCell}`);
      assert.ok(dist(e.home, world.reactorPos) > 8);
    }
    assert.equal(world.bots.filter((b) => b.boss).length, 1, 'only the Leviathan is a boss bot');
    assert.equal(world.bots.filter((b) => b.ally).length, 0);
    assert.deepEqual(world.bots.map((b) => b.id), world.bots.map((_, i) => i));

    // Wingmen are still allowed and appended after hostile robots.
    const withWing = createWorld(1337, 'raid', 'pilot', { mapId, rules: { crew: 2, botCount: 2 } });
    assert.equal(withWing.wingmen, 2);
    assert.equal(withWing.bots.filter((b) => b.ally).length, 2);
    assert.equal(withWing.bots.filter((b) => b.raidAdd).length, LEVIATHAN.adds.escorts);
    assert.ok(withWing.bots.slice(-2).every((b) => b.ally), 'allies come last');
    assert.equal(withWing.bots.find((b) => b.kind === 'leviathan').maxHp, leviathanHp(2));
  });

  test(`${mapId}: heist objective places the loose core and no other objective item`, () => {
    const world = createWorld(4242, 'coop', 'pilot', { mapId, rules: { objective: 'heist', relays: true, hazards: true } });
    assert.equal(world.objective, 'heist');
    assert.ok(world.core, 'heist core exists');
    assert.equal(world.core.active, false);
    assert.equal(world.core.radius, HEIST.pickupRadius);
    const rc = world.cellById[world.reactorCellId];
    assert.ok(inside(rc, world.core.pos, 0.5), 'core spawn inside the reactor room');
    assert.ok(dist(world.core.pos, world.reactorPos) < 12);
    assert.equal(world.blackbox, null);
    assert.equal(world.drill, null);
    assert.equal(world.relaysEnabled, true);
    assert.equal(world.relays.length, 2);

    const plain = createWorld(4242, 'coop', 'pilot', { mapId, rules: { objective: 'core' } });
    assert.equal(plain.core, null);
    for (const mode of ['raid', 'survival', 'anarchy']) {
      const w = createWorld(4242, mode, 'pilot', { mapId, rules: { objective: 'heist', botCount: 0 } });
      assert.equal(w.objective, 'core', `${mode} never uses the heist objective`);
      assert.equal(w.core, null);
    }
  });

  test(`${mapId}: destructible props are seeded, typed and clear of hazards and key points`, () => {
    for (const mode of MODES_WITH_PROPS) {
      const rules = { hazards: true, botCount: mode === 'anarchy' || mode === 'team' ? 4 : 0 };
      const world = createWorld(1337, mode, 'pilot', { mapId, rules });
      assert.equal(world.props.length, PROPS.count, `${mapId}/${mode}: prop count`);
      const again = createWorld(1337, mode, 'pilot', { mapId, rules });
      assert.deepEqual(again.props, world.props, `${mapId}/${mode}: props are deterministic`);
      const fuels = world.props.filter((p) => p.type === 'fuel');
      const crates = world.props.filter((p) => p.type === 'crate');
      assert.equal(fuels.length, Math.round(PROPS.count * PROPS.fuelShare));
      assert.equal(crates.length, PROPS.count - fuels.length);
      assert.deepEqual(world.props.map((p) => p.id), world.props.map((_, i) => `prop-${i}`));
      for (const p of world.props) {
        const def = PROPS[p.type];
        assert.ok(def, `valid prop type ${p.type}`);
        assert.equal(p.hp, def.hp);
        assert.equal(p.maxHp, def.hp);
        const cell = world.cellById[p.cell];
        assert.ok(cell, `${mapId}/${mode}: prop in unknown cell ${p.cell}`);
        assert.ok(inside(cell, p.pos, 0.5), `${mapId}/${mode}: ${p.id} outside ${p.cell}`);
        assert.ok(dist(p.pos, world.reactorPos) > 8, `${mapId}/${mode}: ${p.id} too close to the reactor`);
        assert.ok(dist(p.pos, world.exitPos) > 5.5, `${mapId}/${mode}: ${p.id} too close to the exit pad`);
        for (const r of world.relays) assert.ok(dist(p.pos, r.pos) > 5, `${mapId}/${mode}: ${p.id} too close to a relay`);
        for (const h of world.hazards) {
          if (h.cell !== p.cell) continue;
          assert.ok(dist(p.pos, h.pos) > h.radius + 1, `${mapId}/${mode}: ${p.id} inside hazard ${h.id}`);
        }
      }
      // Props never change bot lists.
      assert.equal(world.bots.filter((b) => b.suddenDeath).length, mode === 'survival' ? 1 : 0);
    }
    // Practice drills have no props.
    const practice = createWorld(1337, 'practice', 'pilot', { mapId, rules: { hazards: false } });
    assert.deepEqual(practice.props, []);
  });
}

test('props differ between seeds but stay valid', () => {
  const a = createWorld(1, 'coop', 'pilot', { mapId: 'abyss', rules: { hazards: true } });
  const b = createWorld(987654, 'coop', 'pilot', { mapId: 'abyss', rules: { hazards: true } });
  assert.notDeepEqual(a.props.map((p) => p.pos), b.props.map((p) => p.pos));
  assert.equal(a.props.length, PROPS.count);
  assert.equal(b.props.length, PROPS.count);
});

test('survival appends one dormant Sudden Death boss after the wave robots', () => {
  for (const mapId of MAP_IDS) {
    for (const difficulty of Object.keys(DIFFICULTIES)) {
      const world = createWorld(77, 'survival', difficulty, { mapId, rules: { hazards: false } });
      const waveBots = world.bots.filter((b) => b.wave);
      assert.equal(waveBots.length, SURVIVAL.maxBots);
      assert.ok(world.bots.slice(0, SURVIVAL.maxBots).every((b) => b.wave), 'wave robots stay first');
      const bosses = world.bots.filter((b) => b.suddenDeath);
      assert.equal(bosses.length, 1);
      const boss = bosses[0];
      assert.equal(boss.kind, SUDDEN_DEATH.bossKind);
      assert.equal(boss.boss, true);
      assert.equal(boss.dormant, true);
      assert.equal(boss.wave, undefined);
      assert.equal(boss.cell, world.reactorCellId);
      assert.equal(world.suddenDeathBossId, boss.id);
      const expected = Math.round(BOT_TYPES[SUDDEN_DEATH.bossKind].hp * DIFFICULTIES[difficulty].hp * SUDDEN_DEATH.bossHpMult * world.crewScale.robotHp);
      assert.equal(boss.maxHp, expected);
      assert.ok(boss.maxHp > 0);
      const rc = world.cellById[world.reactorCellId];
      assert.ok(inside(rc, boss.home, 0.3), `${mapId}: sudden death boss home inside reactor room`);
      assert.ok(dist(boss.home, world.reactorPos) > 8, `${mapId}: boss clear of reactor housing`);
      assert.equal(world.relays.length, 0);
      assert.deepEqual(world.bots.map((b) => b.id), world.bots.map((_, i) => i));
    }
  }
  const withWingmen = createWorld(77, 'survival', 'pilot', { mapId: 'arena', rules: { hazards: false, botCount: 2 } });
  assert.equal(withWingmen.wingmen, 2);
  assert.ok(withWingmen.bots.slice(-2).every((b) => b.ally), 'wingmen stay last');
  assert.equal(withWingmen.bots.filter((b) => b.wave).length, SURVIVAL.maxBots);
});

test('existing modes keep their bot layout (co-op boss and PvP bots unchanged)', () => {
  const coop = createWorld(99, 'coop', 'pilot', { mapId: 'arena', rules: { objective: 'core', boss: true, hazards: false } });
  assert.equal(coop.bots.filter((b) => b.boss).length, 1);
  assert.equal(coop.bots.find((b) => b.boss).kind, 'warden');
  assert.equal(coop.suddenDeathBossId, null);
  assert.equal(coop.props.length, PROPS.count);
  const noBoss = createWorld(99, 'coop', 'pilot', { mapId: 'arena', rules: { objective: 'core', boss: false, hazards: false } });
  assert.equal(noBoss.bots.filter((b) => b.boss).length, 0);
  const pvp = createWorld(4242, 'anarchy', 'pilot', { mapId: 'arena', rules: { botCount: 4, killLimit: 10, roundMinutes: 5, hazards: true } });
  assert.equal(pvp.bots.length, 4);
  assert.equal(pvp.raid, false);
  assert.equal(pvp.relaysEnabled, false);
});

test('radar draws core and prop blips with their colors', () => {
  const { canvas, calls } = makeCanvas(150, 150);
  assert.doesNotThrow(() => drawRadar(canvas, [
    { rx: 12, ry: 4, kind: 'core' },
    { rx: -10, ry: 8, kind: 'prop' },
    { rx: 20, ry: -14, kind: 'enemy', color: '#ff4f5e' },
  ], 1.25, 0.6));
  assert.ok(calls.fillStyles.includes('#ffd166'), 'core blip uses the core color');
  assert.ok(calls.fillStyles.includes('#ff9f43'), 'prop blip uses the prop color');
});

test('tactical map handles raid label, relays, heist core and props', () => {
  const world = createWorld(1337, 'raid', 'pilot', { mapId: 'arena', rules: { hazards: false } });
  const { canvas, calls } = makeCanvas();
  const data = {
    mode: 'raid', mapName: world.mapName, cells: world.cells, cellById: world.cellById,
    reactorPos: world.reactorPos, exitPos: world.exitPos, reactorCellId: world.reactorCellId, exitCellId: world.exitCellId,
    reactorAlive: true, exitUnlocked: false,
    relays: world.relays.map((r) => ({ cell: world.reactorCellId, pos: r.pos, alive: true })),
    pickups: world.pickups, bots: [{ alive: true, cell: 'hub', pos: [40, 0, 0], big: true }], players: [], pings: [],
    core: { x: 54, z: 0, state: 'carried' },
    props: world.props.map((p) => ({ x: p.pos[0], z: p.pos[2], type: p.type })),
  };
  assert.doesNotThrow(() => drawMap(canvas, data));
  assert.ok(calls.fillText.includes('TACTICAL OVERVIEW // LEVIATHAN RAID'));
  assert.ok(calls.fillText.includes('LEVIATHAN'), 'raid legend names the Leviathan');
  assert.ok(calls.fillText.includes('CORE'), 'core legend appears when a core marker is present');
  assert.ok(calls.fillStyles.includes('#ff8a3d'), 'fuel prop marker drawn');

  // Co-op map keeps its old label and also supports the heist core marker.
  const coop = createWorld(1337, 'coop', 'pilot', { mapId: 'arena', rules: { objective: 'heist', hazards: false } });
  const coopCanvas = makeCanvas();
  assert.doesNotThrow(() => drawMap(coopCanvas.canvas, {
    mode: 'coop', mapName: coop.mapName, cells: coop.cells, cellById: coop.cellById,
    reactorPos: coop.reactorPos, exitPos: coop.exitPos, reactorCellId: coop.reactorCellId, exitCellId: coop.exitCellId,
    reactorAlive: true, relays: coop.relays.map((r) => ({ cell: coop.reactorCellId, pos: r.pos, alive: true })), exitUnlocked: false,
    pickups: [], bots: [], players: [], pings: [],
    core: { x: coop.core.pos[0], z: coop.core.pos[2], state: 'loose' },
  }));
  assert.ok(coopCanvas.calls.fillText.includes('TACTICAL OVERVIEW // MINE RUN'));

  // Two-deck Abyss map renders without errors for raid data.
  const abyss = createWorld(1337, 'raid', 'pilot', { mapId: 'abyss', rules: { hazards: false } });
  assert.doesNotThrow(() => drawMap(makeCanvas().canvas, {
    mode: 'raid', mapName: abyss.mapName, cells: abyss.cells, cellById: abyss.cellById,
    reactorPos: abyss.reactorPos, exitPos: abyss.exitPos, reactorCellId: abyss.reactorCellId, exitCellId: abyss.exitCellId,
    reactorAlive: true, relays: abyss.relays.map((r) => ({ cell: abyss.reactorCellId, pos: r.pos, alive: true })), exitUnlocked: false,
    pickups: abyss.pickups, bots: [], players: [], pings: [],
    core: { x: 242, z: 94, state: 'loose' },
    props: abyss.props.map((p) => ({ x: p.pos[0], z: p.pos[2], type: p.type })),
  }));
});

test('models and effects expose the new render API', () => {
  const models = read('src/game/models.js');
  const effects = read('src/game/effects.js');
  assert.match(models, /import \{ PROPS, LEVIATHAN \} from '\.\.\/shared\/epic\.js'/);
  assert.match(models, /export function createPropVisual\(type = 'fuel'\)/);
  assert.match(models, /export function createCoreVisual\(\)/);
  assert.match(models, /kind === 'leviathan'/);
  assert.ok(models.indexOf("kind === 'leviathan'") < models.indexOf('// warden'), 'leviathan branch comes before the warden fallback');
  assert.match(models, /LEVIATHAN\.eyeColor/);
  assert.match(effects, /createPlayerShotVisual\(w, colorOverride = null\)/);
  assert.match(effects, /shotMaterial\(w, colorOverride = null\)/);
  assert.match(effects, /spawnDome\(pos, radius = 8/);
  assert.match(effects, /spawnEmbers\(center, color = 0xff7a3d/);
  assert.match(effects, /spawnDebris\(pos, color = 0xc9a37a/);
  assert.match(effects, /clearDynamic\(\)[\s\S]*_removeDome/);
});

test('audio adds adaptive buses and new SFX', () => {
  const src = read('src/game/audio.js');
  for (const method of ['setIntensity(level)', 'ultimate()', 'evolution()', "eventAlert(kind = '')", 'corePickup()', 'leviathanRoar()', 'finisher()']) {
    assert.ok(src.includes(method), `audio.js has ${method}`);
  }
  assert.match(src, /this\.combatBus = this\.ctx\.createGain\(\)/);
  assert.match(src, /this\.criticalBus = this\.ctx\.createGain\(\)/);
  assert.match(src, /musicCombatKick\(t\)/);
  assert.match(src, /musicCriticalStab\(freq, t, stepInBar\)/);

  const silent = new GameAudio();
  assert.equal(silent.intensity, 0);
  assert.doesNotThrow(() => {
    silent.setIntensity(2);
    silent.ultimate();
    silent.evolution();
    silent.eventAlert('blackout');
    silent.eventAlert('cavein');
    silent.eventAlert('grav');
    silent.eventAlert('lava');
    silent.eventAlert();
    silent.corePickup();
    silent.leviathanRoar();
    silent.finisher();
    silent.setIntensity(1);
    silent.setIntensity(0);
  });
  assert.equal(silent.intensity, 0);

  // With stub buses the intensity levels fade the right layers in and out.
  const a = new GameAudio();
  const mkBus = () => {
    const b = { target: null, immediate: null };
    b.gain = {
      value: 0,
      setTargetAtTime(v) { b.target = v; },
      setValueAtTime(v) { b.immediate = v; },
      cancelScheduledValues() {},
    };
    return b;
  };
  a.ctx = { currentTime: 10 };
  a.combatBus = mkBus();
  a.criticalBus = mkBus();
  a.setIntensity(1);
  assert.equal(a.intensity, 1);
  assert.equal(a.combatBus.target, 1);
  assert.ok(a.criticalBus.target < 0.01, 'critical stays silent at combat level');
  a.setIntensity(2);
  assert.equal(a.intensity, 2);
  assert.equal(a.criticalBus.target, 1);
  a.setIntensity(2);
  assert.equal(a.criticalBus.target, 1, 'same level is a no-op');
  a.setIntensity(0);
  assert.ok(a.combatBus.target < 0.01 && a.criticalBus.target < 0.01, 'both layers fade out when calm');
  a.setIntensity(99);
  assert.equal(a.intensity, 2, 'levels clamp to 0..2');
  a.setIntensity(-4);
  assert.equal(a.intensity, 0);
});

// --- Review fixes: prop visual size, dome cap, evolved rail halo ---

function withCanvasStub(fn) {
  const prev = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0, height: 0,
      getContext: () => ({
        createRadialGradient: () => ({ addColorStop() {} }),
        fillRect() {},
      }),
    }),
  };
  return Promise.resolve().then(fn).finally(() => {
    if (prev === undefined) delete globalThis.document; else globalThis.document = prev;
  });
}

test('prop visuals fit inside their collision radius', async () => {
  await withCanvasStub(async () => {
    const THREE = await import('three');
    const { createPropVisual } = await import('../src/game/models.js');
    for (const type of ['fuel', 'crate']) {
      const group = createPropVisual(type);
      group.updateMatrixWorld(true);
      const box = new THREE.Box3();
      group.traverse((o) => {
        if (!o.isMesh || !o.geometry) return;
        o.geometry.computeBoundingBox();
        const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
        box.union(b);
      });
      const r = PROPS[type].radius + 1e-6;
      assert.ok(box.min.x >= -r && box.max.x <= r, `${type} x extent fits radius ${PROPS[type].radius}`);
      assert.ok(box.min.y >= -r && box.max.y <= r, `${type} y extent fits radius ${PROPS[type].radius}`);
      assert.ok(box.min.z >= -r && box.max.z <= r, `${type} z extent fits radius ${PROPS[type].radius}`);
      assert.equal(group.userData.radius, PROPS[type].radius);
    }
  });
});

test('spawnDome keeps at most 6 live domes', async () => {
  await withCanvasStub(async () => {
    const { Effects } = await import('../src/game/effects.js');
    const fx = new Effects({ add() {}, remove() {} });
    for (let i = 0; i < 10; i++) fx.spawnDome([0, 0, 0], 12, 0x7fe6ff, 5);
    assert.equal(fx.domes.length, 6);
    assert.equal(fx.domes[fx.domes.length - 1].life, 5);
    fx.clearDynamic();
    assert.equal(fx.domes.length, 0);
  });
});

test('evolved railgun halo follows the color override and stays cached', async () => {
  await withCanvasStub(async () => {
    const { Effects } = await import('../src/game/effects.js');
    const fx = new Effects({ add() {}, remove() {} });
    const base = fx.createPlayerShotVisual(5);
    const evolvedA = fx.createPlayerShotVisual(5, 0xd7a8ff);
    const evolvedB = fx.createPlayerShotVisual(5, 0xd7a8ff);
    const baseHalo = base.children[1].material;
    const evolvedHalo = evolvedA.children[1].material;
    assert.equal(baseHalo.color.getHex(), 0xdff9ff);
    assert.notEqual(evolvedHalo, baseHalo);
    assert.notEqual(evolvedHalo.color.getHex(), 0xdff9ff);
    assert.equal(evolvedA.children[1].material, evolvedB.children[1].material, 'halo material is cached per color');
    assert.equal(fx.createPlayerShotVisual(5).children[1].material, baseHalo, 'default halo unchanged');
  });
});
