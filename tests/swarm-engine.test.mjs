// Engine tests for the growth features: chaos modifiers, daily ghost interpolation,
// named bot pilots with upgrades, live-watch snapshots and the rolling clip recorder.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Game } from '../src/game/game.js';
import { createWorld } from '../src/game/level.js';
import { ghostSampleAt, ghostDuration, normalizeGhostPoints } from '../src/game/ghost.js';
import {
  RAIL_WEAPON, RAIL_DAMAGE_MULT, RAIL_RATE_MULT, LOWG,
  modifierPrimaryWeapons, allowedPrimarySlots, lowGravityTuning, botFireTuning,
} from '../src/game/modifiers.js';
import {
  pickClipMime, clipSupported, clipFilename, ClipRecorder, clipOverlayPayload, drawClipOverlay,
} from '../src/client/clip.js';
import {
  PRIMARY_WEAPONS, WEAPONS, MODES, DIFFICULTIES, PLAYER_COLORS, BOT_TYPES,
} from '../src/shared/config.js';
import { LOADOUTS, SHIP_CLASSES, BOT_PILOT_ROSTER, BOT_PILOT_SKILLS } from '../src/shared/features.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Modifiers
// ---------------------------------------------------------------------------
test('rail modifier allows only the railgun primary and keeps slot mapping valid', () => {
  assert.equal(RAIL_WEAPON, 5);
  assert.ok(WEAPONS[RAIL_WEAPON].id === 'railgun');
  for (const lo of Object.values(LOADOUTS)) {
    assert.deepEqual(modifierPrimaryWeapons('rail', lo.primaries), [RAIL_WEAPON]);
    const slots = allowedPrimarySlots('rail', lo.primaries);
    assert.equal(slots.length, 1);
    assert.equal(PRIMARY_WEAPONS[slots[0]], RAIL_WEAPON);
  }
  assert.deepEqual(modifierPrimaryWeapons('none', LOADOUTS.skirmisher.primaries), LOADOUTS.skirmisher.primaries);
  assert.deepEqual(modifierPrimaryWeapons('lowg', LOADOUTS.skirmisher.primaries), LOADOUTS.skirmisher.primaries);
  assert.equal(RAIL_DAMAGE_MULT > 1, true);
  assert.equal(RAIL_RATE_MULT < 1, true);
});

test('low gravity tuning only changes the lowg rule', () => {
  assert.deepEqual(lowGravityTuning('none'), { speedMult: 1, accelMult: 1, dampingMult: 1, botSpeedMult: 1 });
  assert.deepEqual(lowGravityTuning('rail'), { speedMult: 1, accelMult: 1, dampingMult: 1, botSpeedMult: 1 });
  const t = lowGravityTuning('lowg');
  assert.equal(t.speedMult, LOWG.speedMult);
  assert.equal(t.accelMult, LOWG.accelMult);
  assert.equal(t.dampingMult, LOWG.dampingMult);
  assert.ok(t.speedMult > 1 && t.dampingMult < 1);
  assert.deepEqual(botFireTuning('rail'), { damageMult: RAIL_DAMAGE_MULT, rateMult: RAIL_RATE_MULT });
  assert.deepEqual(botFireTuning('none'), { damageMult: 1, rateMult: 1 });
});

test('createWorld accepts rail and lowg without changing other modifier rules', () => {
  for (const mod of ['rail', 'lowg']) {
    const w = createWorld(7, 'anarchy', 'pilot', { mapId: 'arena', rules: { modifier: mod, killLimit: 10, roundMinutes: 4 } });
    assert.equal(w.modifier, mod);
    assert.equal(w.maxShield, 100);
    assert.equal(w.hazardDamageMult, 1);
    assert.equal(w.escapeSeconds, 90);
    assert.equal(w.killLimit, 10);
    assert.equal(w.roundSeconds, 240);
    assert.equal(w.mode, 'anarchy');
  }
  const thin = createWorld(7, 'anarchy', 'pilot', { mapId: 'arena', rules: { modifier: 'shield' } });
  assert.equal(thin.maxShield, 55);
  const hazard = createWorld(7, 'anarchy', 'pilot', { mapId: 'arena', rules: { modifier: 'hazard' } });
  assert.equal(hazard.hazardDamageMult, 1.5);
  const melt = createWorld(7, 'coop', 'pilot', { mapId: 'abyss', rules: { modifier: 'meltdown' } });
  assert.equal(melt.escapeSeconds, 45);
});

test('Game.allowedPrimaryWeapons follows the active modifier', () => {
  const g = Object.create(Game.prototype);
  g.identity = { loadout: 'skirmisher' };
  g.world = { modifier: 'rail' };
  assert.deepEqual(g.allowedPrimaryWeapons(), [RAIL_WEAPON]);
  g.world = { modifier: 'none' };
  assert.deepEqual(g.allowedPrimaryWeapons(), LOADOUTS.skirmisher.primaries);
  g.identity = { loadout: 'breacher' };
  g.world = { modifier: 'rail' };
  assert.deepEqual(g.allowedPrimaryWeapons(), [RAIL_WEAPON], 'even a loadout without the railgun uses it under rail');
});

test('firePrimary forces the railgun under the rail modifier', () => {
  const g = Object.create(Game.prototype);
  let firedWeapon = null;
  Object.assign(g, {
    matchActive: true, ended: false, world: { modifier: 'rail' }, upgrades: {}, weaponLevels: {},
    buffs: { quadUntil: 0, hasteUntil: 0 },
    me: { alive: true, fireCd: 0, weapon: 0, energy: 100, energyDelay: 0, p: new THREE.Vector3(0, 0, 0), secondary: 0, ammo: [] },
    audio: { rail() {}, laser() {}, denied() {}, ui() {} },
    identityClass: () => ({ damage: 1 }),
    weaponEnergyMult: () => 1, weaponCooldownMult: () => 1, weaponDamageMult: () => 1,
    shipBasis: () => ({ fwd: new THREE.Vector3(0, 0, -1), right: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 1, 0) }),
    addLocalProjectile: (w) => { firedWeapon = w; },
    spawnSparkBurst: () => {}, addToast: () => {},
  });
  g.firePrimary();
  assert.equal(g.me.weapon, RAIL_WEAPON);
  assert.equal(firedWeapon, RAIL_WEAPON);
  assert.ok(g.me.fireCd > 0);
});

test('selectPrimary and cyclePrimary reject other weapons under the rail modifier', () => {
  const g = Object.create(Game.prototype);
  const toasts = [];
  Object.assign(g, {
    world: { modifier: 'rail' }, identity: { loadout: 'skirmisher' },
    me: { weapon: RAIL_WEAPON, alive: true },
    audio: { denied() {}, ui() {} },
    addToast: (text, kind) => toasts.push([text, kind]),
  });
  g.selectPrimary(0); // pulse laser slot
  assert.equal(g.me.weapon, RAIL_WEAPON);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0][0], /RAILGUNS ONLY/);
  assert.equal(toasts[0][1], 'warn');
  g.nextDenyAt = 0;
  g.cyclePrimary(1);
  assert.equal(g.me.weapon, RAIL_WEAPON);
  assert.equal(toasts.length, 2);
  // The railgun slot itself is accepted and plays the UI sound.
  let ui = 0;
  g.audio.ui = () => { ui++; };
  g.selectPrimary(PRIMARY_WEAPONS.indexOf(RAIL_WEAPON));
  assert.equal(g.me.weapon, RAIL_WEAPON);
  assert.equal(ui, 1);
});

// ---------------------------------------------------------------------------
// Ghost path interpolation
// ---------------------------------------------------------------------------
test('ghostSampleAt interpolates, clamps and ignores bad samples', () => {
  const samples = [[0, 0, 0, 0], [2, 10, 20, -10], [4, 10, 20, 10]];
  assert.deepEqual(ghostSampleAt(samples, -5), [0, 0, 0]);
  assert.deepEqual(ghostSampleAt(samples, 0), [0, 0, 0]);
  assert.deepEqual(ghostSampleAt(samples, 1), [5, 10, -5]);
  assert.deepEqual(ghostSampleAt(samples, 3), [10, 20, 0]);
  assert.deepEqual(ghostSampleAt(samples, 99), [10, 20, 10]);
  assert.equal(ghostDuration(samples), 4);
  assert.equal(ghostSampleAt([[0, 1, 2, 3]], 0), null, 'one point is not a path');
  assert.equal(ghostSampleAt(null, 0), null);
  assert.equal(ghostSampleAt(samples, 'nope'), null);
  const messy = [[2, 10, 0, 0], ['bad'], [0, 0, 0, 0], [4, NaN, 0, 0]];
  assert.equal(normalizeGhostPoints(messy).length, 2);
  assert.deepEqual(ghostSampleAt(messy, 1), [5, 0, 0], 'valid samples still interpolate after sorting');
});

// ---------------------------------------------------------------------------
// Bot pilots
// ---------------------------------------------------------------------------
test('bot roster covers six distinct pilots and skills', () => {
  assert.equal(BOT_PILOT_ROSTER.length, 6);
  const skills = BOT_PILOT_ROSTER.map((b) => b.skill);
  assert.ok(skills.includes('ace') && skills.includes('cadet'));
  for (const b of BOT_PILOT_ROSTER) {
    assert.ok(BOT_PILOT_SKILLS[b.skill]);
    assert.ok(SHIP_CLASSES[b.shipClass]);
  }
});

test('noteBotKill upgrades a bot every fourth kill and ignores non-bots', () => {
  const g = Object.create(Game.prototype);
  const feeds = [];
  g.addFeed = (text, kind) => feeds.push([text, kind]);
  const ai = { kills: 0, upgradeStacks: 0, dmgMult: 1, rateMult: 1 };
  const rec = { pid: 'bot0', bot: true, name: 'Rook', botAi: ai };
  g.players = new Map([['bot0', rec]]);
  g.noteBotKill('bot0');
  g.noteBotKill('bot0');
  g.noteBotKill('bot0');
  assert.equal(ai.upgradeStacks, 0);
  g.noteBotKill('bot0');
  assert.equal(ai.kills, 4);
  assert.equal(ai.upgradeStacks, 1);
  assert.ok(Math.abs(ai.dmgMult - 1.08) < 1e-9);
  assert.ok(Math.abs(ai.rateMult - 1.06) < 1e-9);
  assert.equal(feeds.length, 1);
  assert.match(feeds[0][0], /ROOK UPGRADED WEAPONS/);
  for (let i = 0; i < 16; i++) g.noteBotKill('bot0');
  assert.equal(ai.upgradeStacks, 4, 'upgrade stacks cap at four');
  assert.ok(Math.abs(ai.dmgMult - 1.32) < 1e-9);
  g.noteBotKill('bot0'); // 21 kills: no extra upgrade
  assert.equal(ai.upgradeStacks, 4);
  g.noteBotKill('missing');
  const human = { pid: 'p', bot: false, name: 'Alice', botAi: { kills: 3 } };
  g.players.set('p', human);
  g.noteBotKill('p');
  assert.equal(human.botAi.kills, 3);
});

test('buildSummary adds a rival from offline pilot bots and keeps existing fields', () => {
  const g = Object.create(Game.prototype);
  g.pid = 'me';
  g.name = 'Alice';
  g.matchMode = 'anarchy';
  g.matchId = 0;
  g.worldSeed = 99;
  g.matchDifficulty = 'pilot';
  g.elapsed = 65.4;
  g.offline = true;
  g.offlineBots = ['bot0', 'bot1'];
  g.world = { mapId: 'arena', mapName: 'Foundry Ring', killLimit: 15, objective: 'core', bossEnabled: false, hazardsEnabled: false, modifier: 'none' };
  g.hostSim = { escaped: new Set() };
  g.players = new Map([
    ['bot0', { pid: 'bot0', name: 'Rook', bot: true, botAi: { taunt: 'Heavy hull.', skill: 'ace' } }],
    ['bot1', { pid: 'bot1', name: 'Vega', bot: true, botAi: { taunt: 'Fast learner.', skill: 'pilot' } }],
  ]);
  g.scores = new Map([
    ['me', { score: 1200, kills: 3, deaths: 2 }],
    ['bot0', { score: 800, kills: 5, deaths: 1 }],
    ['bot1', { score: 1500, kills: 7, deaths: 2 }],
  ]);
  g.boardEntries = () => [{ pid: 'me', name: 'Alice', team: 0, score: 1200, kills: 3, deaths: 2, escaped: 0 }];
  g.teamOf = () => 0;
  const s = g.buildSummary('anarchy', 'me', 'me');
  assert.equal(s.mode, 'anarchy');
  assert.equal(s.duration, 65);
  assert.equal(s.score, 1200);
  assert.equal(s.players.length, 1);
  assert.deepEqual(s.rival, { name: 'Vega', taunt: 'Fast learner.', skill: 'pilot', kills: 7, score: 1500 });
  g.offline = false;
  const online = g.buildSummary('anarchy', 'me', 'me');
  assert.equal(online.rival, null);
});

// ---------------------------------------------------------------------------
// Live watch snapshot
// ---------------------------------------------------------------------------
test('snapshotState includes live pilots and map cells within the size limit', () => {
  const g = Object.create(Game.prototype);
  g.hostSim = { reactorHp: 420.4, relays: [{ hp: 100.2 }, { hp: 0 }], escapeRemaining: -1, blackboxCollected: false, drillProgress: 0, roundRemaining: 123.6 };
  g.matchId = 5;
  g.matchMode = 'anarchy';
  g.matchDifficulty = 'ace';
  g.elapsed = 77.7;
  g.pid = 'me';
  g.name = 'Alice';
  g.team = 0;
  g.me = { p: { x: 1.234, y: 5, z: -4.567 } };
  g.world = { mapId: 'arena', killLimit: 15, roundMinutes: 6, cells: Array.from({ length: 40 }, (_, i) => ({ c: [i * 10, 0, i * 5], h: [4, 3, 6] })) };
  g.scores = new Map([['me', { score: 320, kills: 2, deaths: 1 }]]);
  const players = new Map();
  for (let i = 0; i < 9; i++) {
    const pid = `p${i}`;
    g.scores.set(pid, { score: 100 + i, kills: i, deaths: 2 });
    players.set(pid, { pid, name: `Pilot ${i}`, team: i % 2, pos: { x: i * 2.5, z: -i * 3.5 }, joined: i < 8, online: true });
  }
  g.players = players;
  const snap = g.snapshotState();
  assert.equal(snap.mode, 'anarchy');
  assert.equal(snap.mapId, 'arena');
  assert.equal(snap.difficulty, 'ace');
  assert.equal(snap.killLimit, 15);
  assert.equal(snap.roundMinutes, 6);
  assert.equal(snap.roundRemaining, 124);
  assert.equal(snap.elapsed, 78);
  assert.equal(snap.reactorHp, 420);
  assert.deepEqual(snap.relays, [100, 0]);
  assert.equal(snap.pl.length, 8, 'self + seven pilots, capped at eight');
  assert.deepEqual(snap.pl[0], ['Alice', 0, 320, 2, 1, 1.2, -4.6]);
  assert.equal(snap.pl[1][0], 'Pilot 0');
  assert.equal(snap.cells.length, 40);
  assert.deepEqual(snap.cells[0], [-4, -6, 8, 12]);
  assert.ok(JSON.stringify(snap).length < 5500, 'watch snapshot stays under the Worker limit');
  assert.ok(JSON.stringify(snap).length > 1000, 'cells and pilots are actually included');
  // Existing host-sync consumers still see the original keys.
  for (const key of ['matchId', 'reactorHp', 'relays', 'escapeRemaining', 'blackbox', 'drill', 'elapsed', 'scores']) {
    assert.ok(Object.hasOwn(snap, key), key);
  }
});

// ---------------------------------------------------------------------------
// Clip recorder
// ---------------------------------------------------------------------------
test('pickClipMime chooses the first supported type and reports none', () => {
  const mk = (supported) => ({ MediaRecorder: Object.assign(function Fake() {}, { isTypeSupported: (t) => supported.includes(t) }) });
  assert.equal(pickClipMime(mk(['video/webm;codecs=vp9', 'video/webm'])), 'video/webm;codecs=vp9');
  assert.equal(pickClipMime(mk(['video/webm;codecs=vp8'])), 'video/webm;codecs=vp8');
  assert.equal(pickClipMime(mk(['video/mp4'])), 'video/mp4');
  assert.equal(pickClipMime(mk([])), '');
  assert.equal(pickClipMime({}), '');
  assert.equal(pickClipMime(mk(['video/webm;codecs=vp9'])), 'video/webm;codecs=vp9');
  assert.equal(clipSupported(mk(['video/webm;codecs=vp9'])), true);
  assert.equal(clipSupported(mk([])), false);
});

test('clipFilename cleans the callsign, stamps the time and picks the extension', () => {
  const d = new Date(2026, 11, 24, 9, 5, 7);
  assert.equal(clipFilename('Alice', d, 'video/webm;codecs=vp9'), 'deep-descent-clip-Alice-20261224-090507.webm');
  assert.equal(clipFilename('  ~Z3r0 / Div!  ', d, 'video/mp4'), 'deep-descent-clip-Z3r0-Div-20261224-090507.mp4');
  assert.equal(clipFilename('', d, 'video/webm'), 'deep-descent-clip-Pilot-20261224-090507.webm');
});

function makeFakeClipScope(types = ['video/webm;codecs=vp9']) {
  const state = { recorders: [], tracksStopped: 0 };
  class FakeBlob {
    constructor(parts, opts) {
      this.parts = parts.slice();
      this.type = opts?.type || '';
      this.size = parts.reduce((n, p) => n + (p.size || 0), 0);
    }
  }
  class FakeRecorder {
    static isTypeSupported(t) { return types.includes(t); }
    constructor(stream, opts) {
      this.stream = stream; this.opts = opts; this.state = 'inactive';
      this.ondataavailable = null; this.onstop = null; this.onerror = null;
      this.id = state.recorders.length;
      state.recorders.push(this);
    }
    start() { this.state = 'recording'; }
    requestData() {}
    stop() {
      if (this.state === 'inactive') return;
      this.state = 'inactive';
      queueMicrotask(() => {
        this.ondataavailable?.({ data: { size: 32, id: this.id } });
        this.onstop?.();
      });
    }
  }
  const tracks = [{ stop() { state.tracksStopped++; } }];
  const canvas = { captureStream: () => ({ getTracks: () => tracks }) };
  const scope = { MediaRecorder: FakeRecorder, Blob: FakeBlob, performance: { now: () => Date.now() } };
  return { scope, canvas, state };
}

test('ClipRecorder reports unsupported without MediaRecorder or captureStream', async () => {
  const none = new ClipRecorder({}, { scope: {}, download: false });
  assert.equal(await none.start(), false);
  assert.equal(none.isRecording(), false);
  const res = await none.saveClip();
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'unsupported');
  const { scope } = makeFakeClipScope();
  const noStream = new ClipRecorder({}, { scope, download: false });
  assert.equal(await noStream.start(), false);
  assert.equal((await noStream.saveClip()).reason, 'unsupported');
});

test('ClipRecorder starts, rotates segments, saves a clip and keeps recording', async () => {
  const { scope, canvas, state } = makeFakeClipScope();
  const rec = new ClipRecorder(canvas, { scope, segmentMs: 20, minClipMs: 0, download: false, name: 'Alice' });
  assert.equal(await rec.start(), true);
  assert.equal(rec.isRecording(), true);
  assert.equal(state.recorders.length, 1);
  await sleep(75);
  assert.ok(state.recorders.length >= 3, 'segments rotate on the timer');
  const currentId = state.recorders.length - 1;
  const res = await rec.saveClip();
  assert.equal(res.ok, true);
  assert.ok(res.blob && res.blob.size > 0);
  assert.equal(res.blob.type, 'video/webm;codecs=vp9');
  assert.equal(res.blob.parts[0].id, currentId, 'minClipMs 0 returns the just-finished segment');
  assert.match(res.filename, /^deep-descent-clip-Alice-\d{8}-\d{6}\.webm$/);
  assert.ok(res.seconds >= 0);
  assert.equal(rec.isRecording(), true, 'saving a clip restarts recording');
  assert.equal(state.recorders.length, currentId + 2, 'a fresh segment starts after saving');
  assert.equal(rec.current.rec.state, 'recording');
  rec.stop();
  assert.equal(rec.isRecording(), false);
  assert.equal(state.tracksStopped, 1);
  assert.equal(state.recorders[state.recorders.length - 1].state, 'inactive');
});

test('ClipRecorder falls back to the previous full segment when the current one is too short', async () => {
  const { scope, canvas, state } = makeFakeClipScope();
  const rec = new ClipRecorder(canvas, { scope, segmentMs: 20, minClipMs: 5000, download: false, name: 'Bob' });
  await rec.start();
  await sleep(60);
  const currentId = state.recorders.length - 1;
  assert.ok(currentId >= 2, 'at least two previous segments exist');
  const res = await rec.saveClip();
  assert.equal(res.ok, true);
  assert.ok(res.blob.parts[0].id < currentId, 'picks an older finished segment');
  rec.stop();
});

test('ClipRecorder saveClip starts recording when idle and returns empty without data', async () => {
  const { scope, canvas, state } = makeFakeClipScope();
  const rec = new ClipRecorder(canvas, { scope, segmentMs: 5000, minClipMs: 0, download: false });
  assert.equal(rec.isRecording(), false);
  const res = await rec.saveClip();
  assert.equal(res.ok, true);
  assert.equal(res.blob.parts.length, 1);
  assert.equal(state.recorders.length, 2, 'one segment was saved and a fresh one started');
  rec.stop();
});

test('ClipRecorder uses mp4 extension when only mp4 is supported', async () => {
  const { scope, canvas } = makeFakeClipScope(['video/mp4']);
  const rec = new ClipRecorder(canvas, { scope, segmentMs: 5000, minClipMs: 0, download: false, name: 'Mako' });
  const res = await rec.saveClip();
  assert.equal(res.ok, true);
  assert.match(res.filename, /\.mp4$/);
  assert.equal(res.blob.type, 'video/mp4');
  rec.stop();
});

// ---------------------------------------------------------------------------
// Clip overlay caption
// ---------------------------------------------------------------------------
test('clipOverlayPayload cleans the title and keeps up to three short lines', () => {
  const p = clipOverlayPayload({
    title: '  Al\nice<script>xxxxxxxxxxxxxxxxxxxx',
    lines: ['a\u0000b', '', 123, 'l'.repeat(100), 'extra', 'extra2', 'extra3'],
  });
  assert.equal(p.title.length <= 16, true);
  assert.ok(!/[\u0000-\u001f]/.test(p.title));
  assert.equal(p.lines.length, 3);
  assert.ok(p.lines.every((l) => l.length <= 60 && l.length > 0));
  assert.equal(p.lines[1], '123');
  assert.deepEqual(clipOverlayPayload(), { title: 'PILOT', lines: [] });
  assert.deepEqual(clipOverlayPayload(null), { title: 'PILOT', lines: [] });
  assert.deepEqual(clipOverlayPayload({ title: 'Alice', lines: 'one line' }).lines, ['one line']);
});

test('drawClipOverlay draws the caption bar and fails safely on bad contexts', () => {
  assert.equal(drawClipOverlay(null, 1280, 720, { title: 'Alice' }), false);
  assert.equal(drawClipOverlay({}, 1280, 720, { title: 'Alice' }), false);
  assert.equal(drawClipOverlay({ fillRect() {}, fillText() {} }, 0, 0, { title: 'Alice' }), false);
  const seen = { rects: [], texts: [] };
  const ctx = { fillRect: (...a) => seen.rects.push(a), fillText: (...a) => seen.texts.push(a), save() {}, restore() {} };
  assert.equal(drawClipOverlay(ctx, 1280, 720, { title: 'Alice', lines: ['ANARCHY // FOUNDRY RING', '1200 PTS · 5 KILLS'] }), true);
  assert.ok(seen.rects.length >= 2);
  assert.deepEqual(seen.texts.map((t) => t[0]), ['ALICE', 'ANARCHY // FOUNDRY RING', '1200 PTS · 5 KILLS']);
  for (const t of seen.texts) {
    assert.ok(t[1] > 0 && t[2] > 0 && t[2] < 720 && t[1] < 1280);
  }
  const throwing = { fillRect() { throw new Error('boom'); }, fillText() {} };
  assert.equal(drawClipOverlay(throwing, 1280, 720, { title: 'Alice' }), false);
});

function makeFakeCompositeScope(types = ['video/webm;codecs=vp9']) {
  const base = makeFakeClipScope(types);
  const draw = { images: [], rects: [], texts: [] };
  const ctx = {
    fillRect(...a) { draw.rects.push(a); },
    fillText(...a) { draw.texts.push(a); },
    drawImage(...a) { draw.images.push(a); },
    save() {}, restore() {},
  };
  let comp = null;
  const compositeTracks = [{ stop() { base.state.tracksStopped++; } }];
  const createCanvas = (w, h) => {
    comp = { width: w, height: h, getContext: (type) => (type === '2d' ? ctx : null), captureStream: () => ({ getTracks: () => compositeTracks }) };
    return comp;
  };
  return { ...base, draw, ctx, createCanvas, comp: () => comp };
}

test('ClipRecorder composites the overlay onto a capped canvas and keeps rotating', async () => {
  const f = makeFakeCompositeScope();
  let sourceCaptured = false;
  const source = { width: 1920, height: 1080, captureStream() { sourceCaptured = true; return null; } };
  let payload = { title: 'Alice', lines: ['ANARCHY // FOUNDRY RING', '1200 PTS · 5 KILLS'] };
  const rec = new ClipRecorder(source, {
    scope: f.scope, createCanvas: f.createCanvas, segmentMs: 5000, minClipMs: 0, download: false, name: 'Alice',
    overlay: () => payload,
  });
  assert.equal(await rec.start(), true);
  assert.equal(sourceCaptured, false, 'composite canvas is recorded, not the raw canvas');
  assert.deepEqual([f.comp().width, f.comp().height], [1280, 720], 'output is capped at 1280x720');
  assert.equal(rec.usingComposite, true);
  await sleep(70);
  assert.ok(f.draw.images.length >= 1, 'frames are drawn to the composite');
  assert.ok(f.draw.texts.some((t) => t[0] === 'ALICE'), 'title is burned in');
  assert.ok(f.draw.texts.some((t) => t[0].includes('ANARCHY // FOUNDRY RING')));
  payload = { title: 'Bob', lines: [] };
  await sleep(50);
  assert.ok(f.draw.texts.some((t) => t[0] === 'BOB'), 'overlay text follows the live provider');
  const res = await rec.saveClip();
  assert.equal(res.ok, true);
  assert.ok(res.blob && res.blob.size > 0);
  assert.match(res.filename, /^deep-descent-clip-Alice-\d{8}-\d{6}\.webm$/);
  assert.equal(rec.isRecording(), true);
  rec.stop();
  assert.equal(rec.isRecording(), false);
  assert.equal(rec.drawTimer, null);
  assert.equal(rec.compositeCanvas, null);
  assert.equal(rec.usingComposite, false);
  assert.ok(f.state.tracksStopped >= 1, 'composite stream tracks are stopped');
  const count = f.draw.images.length;
  await sleep(60);
  assert.equal(f.draw.images.length, count, 'draw loop stops with the recorder');
});

test('ClipRecorder survives a throwing overlay provider and falls back without a composite canvas', async () => {
  const f = makeFakeCompositeScope();
  const source = { width: 1920, height: 1080, captureStream() { return null; } };
  const rec = new ClipRecorder(source, {
    scope: f.scope, createCanvas: f.createCanvas, segmentMs: 5000, minClipMs: 0, download: false,
    overlay: () => { throw new Error('overlay failed'); },
  });
  assert.equal(await rec.start(), true);
  await sleep(50);
  assert.ok(f.draw.images.length >= 1, 'frames still draw');
  assert.equal(f.draw.texts.length, 0, 'no caption on overlay failure');
  const res = await rec.saveClip();
  assert.equal(res.ok, true);
  rec.stop();

  const direct = makeFakeClipScope();
  const rec2 = new ClipRecorder(direct.canvas, {
    scope: direct.scope, createCanvas: () => null, segmentMs: 5000, minClipMs: 0, download: false, name: 'Fallback',
    overlay: () => ({ title: 'Fallback', lines: ['LINE'] }),
  });
  assert.equal(await rec2.start(), true);
  assert.equal(rec2.usingComposite, false);
  const res2 = await rec2.saveClip();
  assert.equal(res2.ok, true);
  rec2.stop();
});

test('Game.clipOverlayInfo builds the caption from live match state and never throws', () => {
  const g = Object.create(Game.prototype);
  g.name = 'Alice';
  g.matchMode = 'anarchy';
  g.world = { mapName: 'Foundry Ring' };
  g.pid = 'me';
  g.elapsed = 125.4;
  g.ensureScore = () => ({ score: 1200, kills: 5, deaths: 2 });
  const info = g.clipOverlayInfo();
  assert.equal(info.title, 'Alice');
  assert.equal(info.lines[0], 'ANARCHY // FOUNDRY RING');
  assert.equal(info.lines[1], '1200 PTS · 5 KILLS · 2 DEATHS');
  assert.equal(info.lines[2], 'TIME 02:05');
  const bare = Object.create(Game.prototype);
  bare.name = 'Bob';
  const safe = bare.clipOverlayInfo();
  assert.equal(safe.title, 'Bob');
  assert.ok(Array.isArray(safe.lines));
  assert.equal(safe.lines[0], 'MINE RUN // ABYSS MINE');
});

// Keep unused imports referenced so future edits notice config drift.
test('engine config constants used by the growth features stay in sync', () => {
  assert.ok(MODES.anarchy && DIFFICULTIES.pilot && PLAYER_COLORS.length >= 8 && BOT_TYPES.drone);
});
