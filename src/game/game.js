// Core browser game: renderer, local flight, weapons, multiplayer sync and HUD.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import {
  WEAPONS, BOT_TYPES, PLAYER_COLORS, FLARE, SHIP_MAX_SHIELD, SHIP_MAX_ENERGY,
  SHIP_MAX_BOOST, KILL_LIMIT, ESCAPE_SECONDS,
} from '../shared/config.js';
import {
  createWorld, makeCollisionBoxes, insideBoxes, cellAtPoint, cellPathToWaypoints, findCellPath,
  segmentInsideCells, segmentDistanceSq, facePoint, PLAYER_RADIUS, REACTOR_POS, REACTOR_RADIUS,
  EXIT_POS, EXIT_RADIUS, LIGHT_COLORS, CELL_BY_ID, spawnPointForMatch, makeRng,
} from './level.js';
import {
  buildMine, createShip, createBotVisual, createReactor, updateReactorVisual, createExitPad,
  createPickupVisual, updatePickupVisual, createDustField, disposeObject, makeGlowSprite, cssColor,
} from './models.js';
import { Effects } from './effects.js';
import { HostSim } from './host.js';
import { GameAudio } from './audio.js';
import { drawRadar, drawMap } from './hud.js';

const TAU = Math.PI * 2;
const NET_TICK = 0.1;
const HERO_SEED = 0x5eed11;
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _axX = new THREE.Vector3(1, 0, 0);
const _axY = new THREE.Vector3(0, 1, 0);
const _axZ = new THREE.Vector3(0, 0, 1);
const _fwdZ = new THREE.Vector3(0, 0, -1);
const _mat4 = new THREE.Matrix4();

const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const byId = (id) => document.getElementById(id);

function loadSettings() {
  const defaults = { sensitivity: 1, invertY: false, volume: 0.65, muted: false };
  try {
    const raw = JSON.parse(localStorage.getItem('dd_settings') || '{}');
    return {
      sensitivity: clamp(Number(raw.sensitivity) || 1, 0.3, 2.5),
      invertY: !!raw.invertY,
      volume: clamp(Number.isFinite(Number(raw.volume)) ? Number(raw.volume) : 0.65, 0, 1),
      muted: !!raw.muted,
    };
  } catch { return defaults; }
}

function ksCheck(game, killerPid) {
  if (!game || !killerPid) return false;
  const sc = game.ensureScore(killerPid);
  return game.matchMode === 'anarchy' && sc.kills >= KILL_LIMIT;
}

export class Game {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.opts = opts;
    this.settings = loadSettings();
    this.audio = new GameAudio();
    this.audio.setVolume(this.settings.volume);
    this.audio.setMuted(this.settings.muted);

    this.time = 0;
    this.lastTime = performance.now();
    this.screenMode = 'hero'; // 'hero' | 'match'
    this.world = null;
    this.worldRoot = null;
    this.heroShip = null;
    this.heroCurve = null;
    this.heroT = 0.02;
    this.heroWorld = null;

    // identity + session
    this.pid = '';
    this.name = 'PILOT';
    this.color = PLAYER_COLORS[0];
    this.joinOrder = 0;
    this.roomCode = '';
    this.transport = null;
    this.ownConnectionId = null;
    this.matchId = 0;
    this.matchMode = 'coop';
    this.matchDifficulty = 'pilot';
    this.worldSeed = 0;
    this.pendingInfo = null;

    // multiplayer state
    this.players = new Map();
    this.scores = new Map();
    this.online = new Set();
    this.isHost = false;
    this.hostPid = null;
    this.hostGraceUntil = 0;
    this.pendingJoin = false;
    this.joinRequestedAt = 0;
    this.joinedActive = false;
    this.matchActive = false;
    this.ended = false;
    this.finishNotified = false;

    // input
    this.keys = new Set();
    this.locked = false;
    this.chatOpen = false;
    this.mapOpen = false;
    this.mapHeld = false;
    this.mouse = { left: false, right: false, dx: 0, dy: 0 };
    this.wheelAt = 0;

    // match runtime
    this.me = null;
    this.hostSim = null;
    this.botRender = [];
    this.pickupState = [];
    this.pickupVisuals = [];
    this.localShots = [];
    this.remoteShots = [];
    this.enemyShots = [];
    this.flares = [];
    this.outShots = [];
    this.outEvents = [];
    this.netAcc = 0;
    this.elapsed = 0;
    this.exitCooldown = 0;
    this.reactorHp = 0;
    this.reactorMax = 1;
    this.escapeActive = false;
    this.escapeRemaining = -1;
    this.reactorDownHandled = false;
    this.summary = null;
    this.helloCooldown = 0;
    this.syncRetryAt = 0;
    this.currentCellId = 'bay';
    this.lastFeed = [];
    this.bannerUntil = 0;

    // HUD helpers
    this.dom = {};
    for (const el of document.querySelectorAll('[id]')) {
      this.dom[el.id] = el;
      // HUD code uses camelCase keys (e.g. bigBanner) while markup uses kebab-case ids.
      const camel = el.id.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (camel !== el.id && !(camel in this.dom)) this.dom[camel] = el;
    }
    this.hudAcc = 0;
    this.radarAcc = 0;
    this.boardAcc = 0;
    this.lightAcc = 0;
    this.mapAcc = 0;
    this.hudCache = new Map();
    this.shake = 0;
    this.damageFlash = 0;
    this.alarmPulse = 0;
    this.hitMarkerUntil = 0;
    this.killMarkerUntil = 0;
    this.radarFrame = 0;

    this.initThree();
    this.bindEvents();
    this.enterHero();
    if (!this.fatal) {
      this.frame = this.frame.bind(this);
      requestAnimationFrame(this.frame);
    }
  }

  // -------------------------------------------------------------------------
  // Renderer and global lighting
  // -------------------------------------------------------------------------
  initThree() {
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      this.renderer.setSize(window.innerWidth, window.innerHeight, false);
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.15;

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x050a12);
      this.scene.fog = new THREE.FogExp2(0x050a12, 0.0062);
      this.camera = new THREE.PerspectiveCamera(66, window.innerWidth / Math.max(1, window.innerHeight), 0.08, 900);

      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.62, 0.58, 0.68);
      this.composer.addPass(this.bloomPass);
      this.composer.addPass(new OutputPass());

      this.hemi = new THREE.HemisphereLight(0x8dc4f5, 0x1a1310, 0.78);
      this.scene.add(this.hemi);
      this.headLight = new THREE.PointLight(0xd4efff, 0, 72, 1.55);
      this.scene.add(this.headLight);
      this.roomLights = [];
      this.roomLightTargets = [];
      for (let i = 0; i < 3; i++) {
        const l = new THREE.PointLight(0x7fc4ff, 0, 58, 1.65);
        l.position.set(0, 0, -9999);
        this.scene.add(l); this.roomLights.push(l);
        this.roomLightTargets.push({ pos: new THREE.Vector3(0, 0, -9999), color: new THREE.Color(0x7fc4ff) });
      }
      this.reactorLight = new THREE.PointLight(0xff4d3d, 0, 95, 1.55);
      this.scene.add(this.reactorLight);
      this.flareLights = [new THREE.PointLight(0xffc46a, 0, 50, 1.6), new THREE.PointLight(0xffc46a, 0, 50, 1.6)];
      for (const l of this.flareLights) this.scene.add(l);

      this.dust = createDustField(650);
      this.scene.add(this.dust);
      this.effects = new Effects(this.scene);
      this.heroShip = createShip('#42f5e6');
      this.heroShip.scale.setScalar(1.25);
      this.heroShip.visible = false;
      this.scene.add(this.heroShip);
      this.accents = [];
      this.hasWebGL = true;
    } catch (err) {
      console.error('WebGL init failed', err);
      this.fatal = true;
      this.opts.onFatal?.('WebGL could not start in this browser. Enable hardware acceleration or try another browser.');
    }
  }

  resize() {
    if (!this.hasWebGL) return;
    const w = window.innerWidth, h = Math.max(1, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloomPass.setSize(w, h);
  }

  // -------------------------------------------------------------------------
  // World visuals (shared by the flying hero background and live matches)
  // -------------------------------------------------------------------------
  buildHeroCurve() {
    const P = (x, y, z) => new THREE.Vector3(x, y, z);
    const pts = [
      P(-12, 0.8, 2.2), P(2, 0.8, 2.2), P(14, 0.5, 2.5), P(23, 0.2, 2.2), P(38, 0.2, 1.8),
      P(53, 0.3, 1.8), P(62, 0.6, 0.8), P(68, 1.2, 6), P(74, 2, 12), P(86, 3, 15), P(97, 2.5, 10),
      P(96, 1.5, -8), P(86, 1.6, -12), P(74, 1.2, -6), P(67, 0.6, -1), P(62, 0.4, -1.8),
      P(52, 0.2, -2), P(38, 0.2, -2), P(24, 0.4, -2), P(14, 0.7, -2.5), P(6, 1, -4),
      P(-4, 1, -6), P(-13, 1, -2), P(-15, 0.8, 4),
    ];
    this.heroCurve = new THREE.CatmullRomCurve3(pts, true, 'centripetal');
  }

  clearTransientVisuals() {
    // Drop references to projectiles/flares attached to the effects roots before a world rebuild.
    this.localShots = []; this.remoteShots = []; this.enemyShots = []; this.flares = [];
    this.outShots = []; this.outEvents = [];
    this.pickupVisuals = []; this.botRender = [];
    this.effects?.clearDynamic();
  }

  clearWorld() {
    this.clearRemotePlayers();
    this.clearTransientVisuals();
    if (this.worldRoot) {
      disposeObject(this.worldRoot);
      this.worldRoot = null;
    }
    this.mine = null; this.reactor = null; this.exitPad = null; this.heroShip.visible = false;
    this.botRender = []; this.pickupVisuals = []; this.hostSim = null;
  }

  setupWorldVisuals(world, { hero = false } = {}) {
    this.clearWorld();
    this.world = world;
    this.cells = world.cells;
    this.cellMap = Object.fromEntries(world.cells.map((c) => [c.id, c]));
    this.playerBoxes = makeCollisionBoxes(world.cells, PLAYER_RADIUS);
    this.shotBoxes = makeCollisionBoxes(world.cells, 0.12);
    this.botBoxes = makeCollisionBoxes(world.cells, 1.9);
    this.reactorMax = world.reactorHp;
    this.reactorHp = world.reactorHp;
    this.worldRoot = new THREE.Group();
    this.scene.add(this.worldRoot);

    this.mine = buildMine(world);
    this.worldRoot.add(this.mine);
    this.reactor = createReactor();
    this.worldRoot.add(this.reactor);
    this.exitPad = createExitPad();
    this.worldRoot.add(this.exitPad.group);
    this.exitPad.setUnlocked(false);

    this.pickupVisuals = [];
    world.pickups.forEach((p, i) => {
      const vis = createPickupVisual(p.type);
      vis.position.set(p.pos[0], p.pos[1], p.pos[2]);
      vis.userData.phase = i * 1.7;
      this.worldRoot.add(vis);
      this.pickupVisuals.push(vis);
    });
    this.pickupState = world.pickups.map((p) => ({ id: p.id, active: true, respawnAt: 0 }));

    this.botRender = [];
    if (!hero && world.mode === 'coop') {
      for (const def of world.bots) {
        const group = createBotVisual(def.kind);
        group.position.set(def.home[0], def.home[1], def.home[2]);
        group.visible = false;
        this.worldRoot.add(group);
        this.botRender[def.id] = {
          id: def.id, kind: def.kind, cell: def.cell, group, bar: group.userData.bar,
          pos: new THREE.Vector3(...def.home), quat: new THREE.Quaternion(), flash: 0,
          lastFrac: 1, forceSnap: true,
        };
      }
    }
    this.heroShip.visible = hero;
    this.roomLightTargets.forEach((t) => { t.pos.set(0, 0, -9999); });
  }

  enterHero() {
    this.screenMode = 'hero';
    this.matchActive = false; this.ended = false; this.pendingJoin = false; this.joinedActive = false;
    this.isHost = false; this.hostPid = null; this.summary = null;
    this.audio.setAlarm(false);
    this.audio.updateEngine(0, false, false);
    this.buildHeroCurve();
    this.heroWorld = createWorld(HERO_SEED, 'coop', 'pilot');
    this.setupWorldVisuals(this.heroWorld, { hero: true });
    this.reactorDownHandled = false;
    this.camera.fov = 66;
    this.camera.updateProjectionMatrix();
    this.hideGameOverlays();
  }

  hideGameOverlays() {
    this.setVisible('waiting-overlay', false);
    this.setVisible('respawn-overlay', false);
    this.setVisible('lock-prompt', false);
    this.setVisible('big-banner', false);
    this.setVisible('map-overlay', false);
  }

  // -------------------------------------------------------------------------
  // Per-frame updates (hero flight + render loop)
  // -------------------------------------------------------------------------
  updateHero(dt) {
    if (!this.heroCurve) return;
    this.heroT = (this.heroT + dt * 0.0115) % 1;
    const t = this.heroT;
    const pos = this.heroCurve.getPointAt(t);
    const ahead = this.heroCurve.getPointAt((t + 0.045) % 1);
    _v1.copy(pos);
    _v1.y += Math.sin(this.time * 0.8) * 0.12;
    this.camera.position.copy(_v1);
    _v2.copy(ahead);
    _v2.y += 0.35;
    this.camera.up.set(Math.sin(this.time * 0.31) * 0.06, 1, 0).normalize();
    _mat4.lookAt(_v1, _v2, this.camera.up);
    this.camera.quaternion.setFromRotationMatrix(_mat4);
    this.camera.fov += (66 - this.camera.fov) * (1 - Math.exp(-3 * dt));
    this.camera.updateProjectionMatrix();

    const st = (t + 0.018) % 1;
    const shipPos = this.heroCurve.getPointAt(st);
    const shipNext = this.heroCurve.getPointAt((st + 0.012) % 1);
    const tan = shipNext.clone().sub(shipPos).normalize();
    shipPos.y += 0.25;
    this.heroShip.position.copy(shipPos);
    _mat4.lookAt(shipPos, shipPos.clone().add(tan), _axY);
    this.heroShip.quaternion.setFromRotationMatrix(_mat4);
    _q1.setFromAxisAngle(_axZ, tan.x * 0.35); // slight bank in turns
    this.heroShip.quaternion.multiply(_q1);
    const glows = this.heroShip.userData.engineGlows || [];
    for (let i = 0; i < glows.length; i++) {
      const base = i === glows.length - 1 ? 3.2 : 2.4;
      glows[i].scale.setScalar(base * (1.15 + 0.18 * Math.sin(this.time * 13 + i * 1.7)));
    }
  }

  updateWorldAmbient(dt) {
    if (this.reactor) {
      const live = this.matchMode === 'coop' || this.screenMode === 'hero' ? this.reactorHp > 0 : true;
      updateReactorVisual(this.reactor, this.time, dt, clamp(this.reactorHp / Math.max(1, this.reactorMax), 0, 1), live);
      const pulse = 0.7 + 0.3 * Math.sin(this.time * 2.6);
      this.reactorLight.position.set(REACTOR_POS[0], REACTOR_POS[1], REACTOR_POS[2]);
      this.reactorLight.intensity = live ? 160 + pulse * 90 + (1 - this.reactorHp / Math.max(1, this.reactorMax)) * 90 : 0;
    }
    if (this.exitPad) this.exitPad.update(this.time);
    for (let i = 0; i < this.pickupVisuals.length; i++) {
      const st = this.pickupState[i];
      const vis = this.pickupVisuals[i];
      const active = !st || st.active || this.screenMode === 'hero';
      vis.visible = active;
      if (active) updatePickupVisual(vis, this.time, vis.userData.phase);
    }
  }

  updateLights(dt) {
    const inMatch = this.screenMode === 'match';
    const focus = inMatch && this.me ? (this.me.alive ? this.me.p : this.deathPos) : this.camera.position;
    // headlight
    this.camera.getWorldDirection(_v1);
    this.headLight.position.copy(this.camera.position).addScaledVector(_v1, 2.4);
    const targetHead = !inMatch ? 150 : (this.me && this.me.alive ? 250 : 40);
    this.headLight.intensity += (targetHead - this.headLight.intensity) * (1 - Math.exp(-8 * dt));
    // room fill lights hop between the nearest chamber centres
    this.lightAcc += dt;
    if (this.lightAcc > 0.22 && this.cells) {
      this.lightAcc = 0;
      const sorted = this.cells.map((c) => ({
        c, d: (c.c[0] - focus.x) ** 2 + (c.c[1] - focus.y) ** 2 + (c.c[2] - focus.z) ** 2,
      })).sort((a, b) => a.d - b.d).slice(0, 3);
      for (let i = 0; i < 3; i++) {
        const c = sorted[i]?.c;
        const tgt = this.roomLightTargets[i];
        if (!c) { tgt.pos.set(0, 0, -9999); continue; }
        tgt.pos.set(c.c[0], c.c[1], c.c[2]);
        tgt.color.setHex(LIGHT_COLORS[c.kind] || 0x88bbff);
        this.roomLights[i].color.copy(tgt.color);
      }
    }
    for (let i = 0; i < 3; i++) {
      const l = this.roomLights[i]; const tgt = this.roomLightTargets[i];
      l.position.lerp(tgt.pos, 1 - Math.exp(-4 * dt));
      l.intensity = this.cells ? 115 : 0;
    }
    // flare lights follow the two most recent live flares
    const activeFlares = this.flares.slice(-2);
    for (let i = 0; i < 2; i++) {
      const fl = activeFlares[i]; const l = this.flareLights[i];
      if (fl) {
        l.position.copy(fl.pos);
        l.intensity = 210 * clamp(fl.life / 1.4, 0, 1) * (0.85 + 0.15 * Math.sin(this.time * 22 + i));
      } else l.intensity = 0;
    }
  }

  frame(now) {
    requestAnimationFrame(this.frame);
    const dt = Math.min(0.05, Math.max(0.0005, (now - this.lastTime) / 1000));
    this.lastTime = now;
    this.time += dt;
    if (this.screenMode === 'hero') {
      this.updateHero(dt);
      this.updateWorldAmbient(dt);
      this.updateLights(dt);
      this.effects.update(dt, this.camera);
      this.composer.render();
      return;
    }
    this.updateMatch(dt, now, performance.now());
    this.updateWorldAmbient(dt);
    this.updateLights(dt);
    this.effects.update(dt, this.camera);
    this.composer.render();
  }

  // -------------------------------------------------------------------------
  // Session setup, match lifecycle and realtime protocol
  // -------------------------------------------------------------------------
  configureSession({ code, pid, name, color, joinOrder, transport }) {
    this.roomCode = code;
    this.pid = pid;
    this.name = name;
    this.color = color;
    this.joinOrder = joinOrder;
    this.transport = transport || null;
    this.scores.clear();
    this.online = new Set([pid]);
    this.ensureScore(pid);
    this.audio.startEngine();
  }

  updateSelfIdentity({ name, color, joinOrder }) {
    if (name) this.name = name;
    if (color) this.color = color;
    if (joinOrder !== undefined) this.joinOrder = joinOrder;
    if (this.pid) this.ensureScore(this.pid);
  }

  initializeRuntime() {
    this.hostSim = new HostSim(this.world);
    this.scores.clear();
    this.ensureScore(this.pid);
    this.reactorHp = this.reactorMax;
    this.escapeActive = false; this.escapeRemaining = -1; this.reactorDownHandled = false;
    this.exitCooldown = 0; this.elapsed = 0; this.netAcc = 0;
    this.pickupState = this.world.pickups.map((p) => ({ id: p.id, active: true, respawnAt: 0 }));
    this.botRender.forEach((h) => {
      h.pos.set(h.group.position.x, h.group.position.y, h.group.position.z);
      h.quat.identity(); h.flash = 0; h.forceSnap = true; h.lastFrac = 1; h.group.visible = false;
    });
    this.effects.clearDynamic();
    this.localShots = []; this.remoteShots = []; this.enemyShots = []; this.flares = [];
    this.outShots = []; this.outEvents = [];
    if (this.exitPad) this.exitPad.setUnlocked(false);
    this.audio.setAlarm(false);
  }

  prepareMatch(info) {
    const same = this.world && this.world.mode === info.mode && this.worldSeed === info.seed
      && this.matchId === info.matchId && !this.ended;
    this.pendingInfo = { ...info };
    if (same) return;
    this.matchId = info.matchId;
    this.worldSeed = info.seed;
    this.matchMode = info.mode;
    this.matchDifficulty = info.difficulty;
    const world = createWorld(info.seed, info.mode, info.difficulty);
    this.screenMode = 'match';
    this.setupWorldVisuals(world, { hero: false });
    this.matchActive = false; this.ended = false; this.finishNotified = false;
    this.joinedActive = false; this.pendingJoin = false; this.summary = null;
    this.isHost = false; this.hostPid = null; this.hostGraceUntil = Infinity;
    this.initializeRuntime();
    this.camera.fov = 78; this.camera.updateProjectionMatrix();
    this.heroShip.visible = false;
  }

  resetBotsForNewMatch() {
    this.botRender.forEach((h, i) => {
      const def = this.world.bots[i];
      if (!def) return;
      h.pos.set(def.home[0], def.home[1], def.home[2]);
      h.quat.identity(); h.forceSnap = true; h.flash = 0; h.lastFrac = 1; h.bar.set(0); h.group.visible = false;
    });
  }

  beginMatch(info) {
    const now = performance.now();
    if (!this.pendingInfo || this.worldSeed !== info.seed || this.matchId !== info.matchId || this.matchMode !== info.mode || !this.world) {
      this.ended = false;
      this.prepareMatch(info);
    }
    this.matchId = info.matchId; this.worldSeed = info.seed;
    this.matchMode = info.mode; this.matchDifficulty = info.difficulty;
    this.initializeRuntime();
    this.resetBotsForNewMatch();
    this.ended = false; this.finishNotified = false; this.pendingJoin = false;
    this.matchActive = true; this.joinedActive = true; this.summary = null;
    this.elapsed = 0; this.currentCellId = 'bay';
    this.hostPid = null; this.isHost = false;
    this.hostGraceUntil = now + (this.joinOrder === 0 ? 0 : 1700);
    const spawn = spawnPointForMatch(this.world, this.matchMode, this.joinOrder);
    this.resetMe(spawn, now);
    this.updateHost(now, true);
    this.screenMode = 'match';
    this.camera.fov = 78; this.camera.updateProjectionMatrix();
    this.mapOpen = false; this.mapHeld = false;
    this.dom.mapOverlay?.classList.add('hidden');
    this.setVisible('waiting-overlay', false);
    this.setVisible('respawn-overlay', false);
    this.opts.onEnterGame?.();
    this.sendHello(true, false);
    this.opts.onRequestPresence?.();
    this.helloCooldown = 2.5;
    this.netAcc = NET_TICK;
    this.audio.startEngine(); this.audio.init();
    this.audio.setAlarm(false);
    if (this.matchMode === 'anarchy') this.showBanner('ANARCHY', `FIRST PILOT TO ${KILL_LIMIT} KILLS TAKES THE SECTOR`, 3.2);
    else this.showBanner('MINE RUN', 'DESTROY THE REACTOR CORE', 3.2);
    this.addFeed(this.matchMode === 'anarchy' ? 'ANARCHY PROTOCOL ACTIVE — ALL WEAPONS HOT' : 'MISSION START — FIND AND DESTROY THE REACTOR', 'info');
  }

  joinInProgress(info) {
    const now = performance.now();
    this.matchId = info.matchId; this.worldSeed = info.seed;
    this.matchMode = info.mode; this.matchDifficulty = info.difficulty;
    if (!this.world || this.world.mode !== info.mode || this.worldSeed !== info.seed || this.pendingInfo?.matchId !== info.matchId) {
      this.pendingInfo = null;
      this.matchId = info.matchId; this.worldSeed = info.seed; this.matchMode = info.mode; this.matchDifficulty = info.difficulty;
      this.screenMode = 'match';
      this.setupWorldVisuals(createWorld(info.seed, info.mode, info.difficulty), { hero: false });
    }
    this.pendingInfo = { ...info };
    this.ended = false; this.finishNotified = false; this.matchActive = false;
    this.pendingJoin = true; this.joinedActive = false; this.summary = null;
    this.isHost = false; this.hostPid = null; this.hostGraceUntil = Infinity;
    this.initializeRuntime();
    this.resetBotsForNewMatch();
    this.joinRequestedAt = now; this.syncRetryAt = 0; this.helloCooldown = 0;
    this.screenMode = 'match';
    this.camera.fov = 78; this.camera.updateProjectionMatrix();
    this.opts.onEnterGame?.();
    this.setVisible('waiting-overlay', true);
    this.setVisible('respawn-overlay', false);
    this.setVisible('big-banner', false);
    if (this.dom.waitingText) this.dom.waitingText.textContent = 'LINKING WITH CREW…';
    this.sendHello(false, true);
    this.opts.onRequestPresence?.();
  }

  // If nobody is left to answer a join request (for example the whole crew reloaded
  // mid-mission), the lowest join order online takes command and restarts the mine.
  pendingFallbackHost() {
    let bestPid = this.pid, bestJ = Number.isFinite(this.joinOrder) ? this.joinOrder : 99;
    for (const pl of this.players.values()) {
      if (!this.online.has(pl.pid)) continue;
      const j = Number.isFinite(pl.joinOrder) ? pl.joinOrder : 99;
      if (j < bestJ || (j === bestJ && pl.pid < bestPid)) { bestJ = j; bestPid = pl.pid; }
    }
    return bestPid === this.pid;
  }

  activateFromFallback(now) {
    if (!this.pendingJoin || !this.world || !this.hostSim) return;
    this.pendingJoin = false; this.joinedActive = true; this.matchActive = true; this.ended = false;
    this.elapsed = 0; this.initializeRuntime(); this.resetBotsForNewMatch();
    const spawn = spawnPointForMatch(this.world, this.matchMode, this.joinOrder);
    this.resetMe(spawn, now);
    this.setVisible('waiting-overlay', false);
    this.hostPid = this.pid; this.isHost = false; this.hostGraceUntil = 0;
    this.updateHost(now, true);
    this.netAcc = NET_TICK; this.helloCooldown = 2.5; this.escapeSentAt = 0;
    this.audio.startEngine(); this.audio.init();
    this.sendHello(true, false);
    this.showBanner(this.matchMode === 'anarchy' ? 'ANARCHY' : 'MINE REBUILT', this.matchMode === 'anarchy' ? 'First to 15 kills' : 'No host found — taking command', 2.6);
    this.addToast('NO ACTIVE HOST — YOU HAVE COMMAND', 'warn');
  }

  // -------------------------------------------------------------------------
  // Identity, scores and host election
  // -------------------------------------------------------------------------
  ensureScore(pid) {
    if (!pid) return { score: 0, kills: 0, deaths: 0 };
    let s = this.scores.get(pid);
    if (!s) { s = { score: 0, kills: 0, deaths: 0 }; this.scores.set(pid, s); }
    return s;
  }

  packPlayerBase(pl) {
    const p = pl.p, q = pl.q, v = pl.v;
    return [
      r2(p.x), r2(p.y), r2(p.z), r3(q.x), r3(q.y), r3(q.z), r3(q.w),
      r2(v.x), r2(v.y), r2(v.z), Math.round(pl.shield), Math.round(pl.energy),
      Math.round(pl.boost ?? 100), pl.alive ? 1 : 0, pl.flags || 0,
    ];
  }

  packSelf() {
    if (!this.me) return [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 100, 100, 100, 0, 0];
    return this.packPlayerBase(this.me);
  }

  applyPackToPlayer(rec, p, now) {
    if (!Array.isArray(p) || p.length < 15) return;
    const wasAlive = rec.alive;
    rec.targetPos.set(clamp(+p[0] || 0, -1000, 1000), clamp(+p[1] || 0, -1000, 1000), clamp(+p[2] || 0, -1000, 1000));
    rec.targetQuat.set(+p[3] || 0, +p[4] || 0, +p[5] || 0, Number.isFinite(+p[6]) ? +p[6] : 1);
    if (rec.targetQuat.lengthSq() < 1e-6) rec.targetQuat.identity(); else rec.targetQuat.normalize();
    rec.vel.set(+p[7] || 0, +p[8] || 0, +p[9] || 0);
    rec.shield = clamp(+p[10] || 0, 0, 100);
    rec.energy = clamp(+p[11] || 0, 0, 100);
    rec.boost = clamp(+p[12] || 0, 0, 100);
    rec.alive = +p[13] ? 1 : 0;
    rec.flags = +p[14] || 0;
    rec.lastRecv = now;
    if (!rec.hasRender) {
      rec.pos.copy(rec.targetPos); rec.quat.copy(rec.targetQuat); rec.hasRender = true; rec.shipShield = rec.shield;
    }
    if (wasAlive !== rec.alive) {
      if (rec.alive) this.spawnSparkBurst(rec.targetPos, rec.color, 10, 2.2);
    }
    if (rec.ship) {
      const eg = rec.ship.userData.engineGlows || [];
      const boost = !!(rec.flags & 1);
      const k = boost ? 1.35 + 0.2 * Math.sin(this.time * 38 + rec.joinOrder) : 1;
      for (const g of eg) g.scale.setScalar((g === eg[eg.length - 1] ? 3.2 : 2.4) * k);
    }
  }

  buildPlayerViews() {
    const map = new Map();
    const now = performance.now();
    if (this.me && this.joinedActive) map.set(this.pid, { p: [this.me.p.x, this.me.p.y, this.me.p.z], alive: this.me.alive && !this.ended });
    for (const pl of this.players.values()) {
      if (!pl.joined || !pl.online) continue;
      // Ignore stale remote state (for example a backgrounded tab that stopped sending batches).
      if (now - Math.max(pl.lastRecv, pl.metaAt) > 5000) continue;
      map.set(pl.pid, { p: [pl.targetPos.x, pl.targetPos.y, pl.targetPos.z], alive: !!pl.alive });
    }
    return map;
  }

  computeHostPid(now) {
    let best = null, bestJ = Infinity, bestP = '';
    const consider = (pid, j, joined, online, isSelf) => {
      if (!joined || !online) return;
      if (isSelf && j > 0 && now < this.hostGraceUntil) return;
      if (j < bestJ || (j === bestJ && pid < bestP)) { best = pid; bestJ = j; bestP = pid; }
    };
    if (this.joinedActive) consider(this.pid, this.joinOrder, true, true, true);
    for (const pl of this.players.values()) {
      consider(pl.pid, pl.joinOrder, pl.joined, pl.online || (now - pl.lastRecv < 1200), false);
    }
    return best;
  }

  updateHost(now, silent = false) {
    const desired = this.computeHostPid(now);
    if (!desired) { this.hostPid = null; if (this.isHost) this.isHost = false; return; }
    if (desired === this.pid) {
      this.hostPid = this.pid;
      if (!this.isHost) { this.isHost = true; this.becomeHost(silent); }
    } else {
      if (this.isHost) { this.isHost = false; if (!silent) this.addToast('COMMAND LINK HANDED OVER', 'warn'); }
      this.hostPid = desired;
    }
  }

  becomeHost(silent = false) {
    if (!this.hostSim || !this.matchActive || this.ended) return;
    this.hostSim.time = this.elapsed;
    for (const b of this.hostSim.bots) {
      b.think = 0; b.fireCd = Math.min(b.fireCd, 1.0); b.target = null; b.path = []; b.pathIdx = 0;
    }
    this.netAcc = NET_TICK;
    this.helloCooldown = 0;
    if (!silent) this.addToast('COMMAND LINK — YOU ARE NOW HOST', 'info');
  }

  pickSpawnFar() {
    const existing = [];
    for (const pl of this.players.values()) if (pl.joined && pl.alive) existing.push(pl.targetPos);
    const list = this.matchMode === 'anarchy'
      ? this.world.arenaSpawns.map((p) => ({ p, q: [0, -Math.SQRT1_2, 0, Math.SQRT1_2] }))
      : this.world.startSpawns;
    let best = list[0], bestD = -1;
    for (const cand of list) {
      const cp = cand.p;
      let md = Infinity;
      for (const e of existing) md = Math.min(md, Math.hypot(e.x - cp[0], e.y - cp[1], e.z - cp[2]));
      if (md === Infinity) md = 999;
      if (md > bestD) { bestD = md; best = cand; }
    }
    return { p: [...best.p], q: [...best.q] };
  }

  // -------------------------------------------------------------------------
  // Realtime message handlers
  // -------------------------------------------------------------------------
  onSocketReady(connectionId) {
    this.ownConnectionId = connectionId || null;
    if (this.screenMode !== 'match') return;
    if (this.pendingJoin) {
      this.helloCooldown = 0; this.syncRetryAt = 0;
      this.sendHello(false, true);
    } else if (this.matchActive && !this.ended) {
      this.sendHello(true, false);
      if (this.isHost) this.netAcc = NET_TICK;
    }
  }

  onSocketDisconnected() {
    if (this.screenMode === 'match' && !this.ended) this.addToast('LINK INTERRUPTED — RECONNECTING', 'warn');
  }

  sendHello(active, wantSync) {
    this.transport?.broadcast('hello', {
      i: this.pid, j: this.joinOrder, n: this.name, c: this.color,
      a: active ? 1 : 0, w: wantSync ? 1 : 0,
    });
  }

  sendBatch(force = false) {
    if (!this.transport || !this.me) return;
    if (!force && (!this.matchActive || this.ended || this.pendingJoin)) return;
    const shots = this.outShots.splice(0);
    const events = this.outEvents.splice(0);
    const batch = { i: this.pid, j: this.joinOrder, m: this.matchId, p: this.packSelf() };
    if (shots.length) batch.s = shots;
    if (events.length) batch.ev = events;
    if (this.isHost && this.hostSim) {
      let enemy = [];
      if (!this.ended) {
        enemy = this.hostSim.drainEnemyShots();
        if (enemy.length) this.spawnEnemyShots(enemy);
      }
      batch.b = this.hostSim.botSnapshot(true);
      batch.g = this.hostSim.meta();
      if (enemy.length) batch.e = enemy;
    }
    this.transport.broadcast('batch', batch);
  }

  sendSyncTo(toPid) {
    if (!this.isHost || !this.matchActive || this.ended || !this.hostSim) return;
    const sc = {};
    for (const [pid, s] of this.scores) sc[pid] = [s.score, s.kills, s.deaths];
    const players = [[this.pid, this.joinOrder, this.packSelf()]];
    for (const pl of this.players.values()) {
      if (pl.pid === this.pid || !pl.joined) continue;
      players.push([pl.pid, pl.joinOrder, [r2(pl.targetPos.x), r2(pl.targetPos.y), r2(pl.targetPos.z), r3(pl.targetQuat.x), r3(pl.targetQuat.y), r3(pl.targetQuat.z), r3(pl.targetQuat.w), r2(pl.vel.x), r2(pl.vel.y), r2(pl.vel.z), Math.round(pl.shield), Math.round(pl.energy), Math.round(pl.boost), pl.alive ? 1 : 0, pl.flags]]);
    }
    const pk = this.pickupState.filter((p) => !p.active).map((p) => [p.id, Math.max(0, Math.round(p.respawnAt - performance.now()))]);
    const data = {
      t: 'sync', i: this.pid, j: this.joinOrder, to: toPid, m: this.matchId,
      el: Math.round(this.elapsed * 10) / 10, b: this.hostSim.fullSnapshot(), g: this.hostSim.meta(), sc, pk, p: players,
    };
    this.transport?.broadcast('sync', data);
  }

  onPresence(members) {
    if (this.screenMode !== 'match') return;
    const now = performance.now();
    const set = new Set();
    for (const m of members || []) {
      const d = m?.data;
      if (!d || typeof d.i !== 'string') continue;
      set.add(d.i);
      if (d.i === this.pid) continue;
      const rec = this.ensurePlayer(d.i, { joinOrder: d.j, name: d.n, color: d.c });
      if (rec && rec.joinOrder !== d.j && Number.isFinite(d.j)) rec.joinOrder = d.j;
    }
    this.online = set; this.online.add(this.pid);
    for (const pl of this.players.values()) {
      const was = pl.online;
      pl.online = set.has(pl.pid);
      if (was && !pl.online) { pl.offlineAt = now; pl.hasRender = false; }
      if (!pl.online && now - pl.lastRecv > 3500) pl.shipShield = 0;
    }
    if (!this.pendingJoin && this.matchActive) this.updateHost(now);
  }

  handleRealtime(msg) {
    if (!msg || msg.type !== 'broadcast') return;
    if (msg.connectionId && msg.connectionId === this.ownConnectionId) return;
    const data = msg.data;
    if (msg.event === 'hello') this.handleHello(data);
    else if (msg.event === 'batch') this.handleBatch(data);
    else if (msg.event === 'sync') this.handleSync(data);
  }

  handleHello(data) {
    if (!data || typeof data !== 'object' || typeof data.i !== 'string' || data.i === this.pid) return;
    if (this.screenMode !== 'match') return;
    const pid = data.i;
    const now = performance.now();
    let rec = this.ensurePlayer(pid, { joinOrder: data.j, name: data.n, color: data.c });
    if (!rec) return;
    rec.metaAt = now;
    if (data.a) {
      rec.joined = true; rec.online = true; rec.lastRecv = Math.max(rec.lastRecv, now - 250);
    }
    if (data.w && this.isHost && this.matchActive && !this.ended) {
      rec.joined = false;
      setTimeout(() => { if (this.screenMode === 'match' && this.matchActive && this.isHost) this.sendSyncTo(pid); }, 60);
    }
    if (this.matchActive && this.joinedActive) this.updateHost(now);
  }

  handleBatch(data) {
    if (!data || typeof data !== 'object' || typeof data.i !== 'string' || data.i === this.pid) return;
    if (this.matchId && data.m !== this.matchId) return;
    if (!this.hostSim) return;
    const now = performance.now();
    const from = data.i;
    const rec = this.ensurePlayer(from, { joinOrder: data.j });
    if (!rec) return;
    rec.joined = true; rec.online = true; rec.lastRecv = now; rec.metaAt = now;
    if (this.pendingJoin) { this.updateHost(now); return; }
    if (!this.matchActive) return;

    const host = this.computeHostPid(now);
    if (host === from && !this.ended) {
      if (Array.isArray(data.b)) this.hostSim.applySnapshots(data.b, true);
      if (Array.isArray(data.g)) {
        this.hostSim.applyMeta(data.g);
        if (data.g[0] <= 0 && this.matchMode === 'coop' && !this.reactorDownHandled) this.handleReactorDown();
      }
      this.hostPid = host;
      if (Array.isArray(data.e) && data.e.length) this.spawnEnemyShots(data.e);
    }
    if (Array.isArray(data.s)) this.spawnRemoteShots(data.s);
    // Events first: a p_death event needs the victim's record to still read as alive.
    if (Array.isArray(data.ev)) for (const ev of data.ev) this.handleRemoteEvent(ev, from, now);
    if (Array.isArray(data.p)) this.applyPackToPlayer(rec, data.p, now);
    this.updateHost(now);
  }

  handleSync(data) {
    if (!data || typeof data !== 'object' || data.m !== this.matchId) return;
    if (data.to && data.to !== this.pid) return;
    const now = performance.now();
    const host = this.ensurePlayer(data.i, { joinOrder: data.j });
    if (!host || !this.hostSim) return;
    host.joined = true; host.online = true; host.lastRecv = now; host.metaAt = now;
    if (Array.isArray(data.b)) this.hostSim.applySnapshots(data.b, true);
    if (Array.isArray(data.g)) this.hostSim.applyMeta(data.g);
    if (data.sc && typeof data.sc === 'object') {
      for (const [pid, val] of Object.entries(data.sc)) {
        if (!Array.isArray(val)) continue;
        const sc = this.ensureScore(pid);
        sc.score = clamp(Number(val[0]) || 0, 0, 1e7);
        sc.kills = clamp(Number(val[1]) || 0, 0, 999);
        sc.deaths = clamp(Number(val[2]) || 0, 0, 999);
      }
    }
    if (Array.isArray(data.pk)) {
      this.pickupState.forEach((p) => { p.active = true; p.respawnAt = 0; });
      for (const entry of data.pk) {
        const st = this.pickupState[entry[0]];
        if (st) { st.active = false; st.respawnAt = now + clamp(Number(entry[1]) || 0, 0, 60000); }
      }
    }
    if (Array.isArray(data.p)) {
      for (const row of data.p) {
        if (!Array.isArray(row) || typeof row[0] !== 'string' || row[0] === this.pid) continue;
        const pRec = this.ensurePlayer(row[0], { joinOrder: row[1] });
        if (!pRec) continue;
        pRec.joined = true; pRec.online = true;
        this.applyPackToPlayer(pRec, row[2], now);
      }
    }
    if (this.pendingJoin) this.activateFromSync(data, now);
    else { this.hostPid = this.computeHostPid(now) || data.i; }
  }

  activateFromSync(data, now) {
    const spawn = this.pickSpawnFar();
    this.resetMe(spawn, now);
    this.pendingJoin = false; this.joinedActive = true; this.matchActive = true; this.ended = false;
    this.elapsed = clamp(Number(data.el) || 0, 0, 3600);
    if (this.dom.waitingOverlay) this.dom.waitingOverlay.classList.add('hidden');
    this.setVisible('waiting-overlay', false);
    const live = this.matchMode === 'coop' && this.hostSim.reactorHp > 0;
    this.exitPad?.setUnlocked(this.matchMode === 'coop' && !live && this.hostSim.escapeActive);
    if (this.matchMode === 'coop' && !live) {
      this.reactorDownHandled = true;
      this.hostSim.escapeActive = true;
      this.escapeActive = true; this.escapeRemaining = this.hostSim.escapeRemaining;
      this.audio.setAlarm(true);
      this.showBanner('REACTOR DESTROYED', 'Escape to the Landing Bay', 3);
    }
    this.hostPid = data.i;
    this.hostGraceUntil = now + 2200;
    this.updateHost(now, true);
    this.netAcc = NET_TICK;
    this.audio.startEngine(); this.audio.init();
    this.sendHello(true, false);
    this.opts.onRequestPresence?.();
    this.showBanner(this.matchMode === 'anarchy' ? 'ANARCHY' : 'CREW LINKED', this.matchMode === 'anarchy' ? 'First to 15 kills' : 'Join the fight', 2.2);
  }

  // -------------------------------------------------------------------------
  // Remote player records and ship rendering
  // -------------------------------------------------------------------------
  ensurePlayer(pid, info = {}) {
    if (!pid || pid === this.pid) return null;
    let pl = this.players.get(pid);
    if (!pl) {
      const j = Number.isFinite(+info.joinOrder) ? +info.joinOrder : 99;
      pl = {
        pid, joinOrder: j, name: `PILOT ${String(pid).slice(-3).toUpperCase()}`,
        color: PLAYER_COLORS[((j % PLAYER_COLORS.length) + PLAYER_COLORS.length) % PLAYER_COLORS.length],
        online: true, joined: false, offlineAt: 0, lastRecv: 0, metaAt: 0,
        pos: new THREE.Vector3(), targetPos: new THREE.Vector3(), vel: new THREE.Vector3(),
        quat: new THREE.Quaternion(), targetQuat: new THREE.Quaternion(),
        shield: 100, energy: 100, boost: 100, alive: 1, flags: 0, shipShield: 100,
        hasRender: false, ship: null, shipColor: '', label: null, labelBar: null, labelName: null,
      };
      this.players.set(pid, pl);
      this.ensureScore(pid);
      pl.label = this.createNameplate(pl);
    }
    let changed = false;
    if (info.name) { const n = String(info.name).replace(/[<>]/g, '').slice(0, 16).trim(); if (n && n !== pl.name) { pl.name = n; changed = true; } }
    if (info.color && /^#[0-9a-fA-F]{6}$/.test(info.color) && info.color !== pl.color) { pl.color = info.color; changed = true; }
    if (Number.isFinite(+info.joinOrder) && +info.joinOrder !== pl.joinOrder) { pl.joinOrder = +info.joinOrder; if (!info.color) pl.color = PLAYER_COLORS[((pl.joinOrder % 8) + 8) % 8]; changed = true; }
    if (changed) this.refreshPlayerVisuals(pl);
    return pl;
  }

  createNameplate(pl) {
    const root = byId('nameplates');
    if (!root) return null;
    const el = document.createElement('div');
    el.className = 'nameplate';
    const top = document.createElement('div'); top.className = 'np-top';
    const dot = document.createElement('span'); dot.className = 'np-dot';
    const nm = document.createElement('span'); nm.className = 'np-name'; nm.textContent = pl.name;
    top.append(dot, nm);
    const bar = document.createElement('div'); bar.className = 'np-bar';
    const fill = document.createElement('div'); fill.className = 'np-fill';
    bar.append(fill);
    el.append(top, bar);
    el.style.setProperty('--c', pl.color);
    el.style.display = 'none';
    root.append(el);
    pl.labelBar = fill; pl.labelName = nm;
    return el;
  }

  refreshPlayerVisuals(pl) {
    if (pl.label) {
      pl.label.style.setProperty('--c', pl.color);
      if (pl.labelName) pl.labelName.textContent = pl.name;
    }
    if (pl.ship && pl.shipColor !== pl.color) {
      const parent = pl.ship.parent;
      if (parent) parent.remove(pl.ship);
      disposeObject(pl.ship);
      pl.ship = this.makeRemoteShip(pl);
    }
  }

  makeRemoteShip(pl) {
    const ship = createShip(pl.color);
    pl.shipColor = pl.color;
    const parent = this.worldRoot || this.scene;
    parent.add(ship);
    ship.position.copy(pl.pos); ship.quaternion.copy(pl.quat);
    ship.visible = false;
    return ship;
  }

  clearRemotePlayers() {
    for (const pl of this.players.values()) {
      if (pl.ship) { if (pl.ship.parent) pl.ship.parent.remove(pl.ship); disposeObject(pl.ship); }
      if (pl.label) pl.label.remove();
    }
    this.players.clear();
    const root = byId('nameplates');
    if (root) root.replaceChildren();
  }

  updateRemotePlayers(dt, now) {
    for (const pl of this.players.values()) {
      if (!pl.ship) pl.ship = this.makeRemoteShip(pl);
      const fresh = now - pl.lastRecv < 5000;
      const visible = !!(pl.online && pl.alive && pl.joined && fresh && this.matchActive && !this.pendingJoin);
      pl.ship.visible = visible;
      if (visible) {
        const ahead = now - pl.lastRecv < 300 ? 0.055 : 0;
        _v1.copy(pl.targetPos).addScaledVector(pl.vel, ahead);
        if (!pl.hasRender) { pl.pos.copy(pl.targetPos); pl.quat.copy(pl.targetQuat); pl.hasRender = true; }
        else {
          const k = 1 - Math.exp(-13 * dt);
          pl.pos.lerp(_v1, k);
          pl.quat.slerp(pl.targetQuat, k);
        }
        pl.ship.position.copy(pl.pos);
        pl.ship.quaternion.copy(pl.quat);
        pl.shipShield = pl.shipShield + (pl.shield - pl.shipShield) * 0.15;
      }
      if (pl.label) {
        if (visible) {
          _v1.copy(pl.pos); _v1.y += 3.4;
          const dist = _v1.distanceTo(this.camera.position);
          _v1.project(this.camera);
          if (_v1.z > -1 && _v1.z < 1 && dist < 120 && Math.abs(_v1.x) < 1.25 && Math.abs(_v1.y) < 1.25) {
            pl.label.style.display = 'flex';
            pl.label.style.left = `${(_v1.x * 0.5 + 0.5) * 100}%`;
            pl.label.style.top = `${(-_v1.y * 0.5 + 0.5) * 100}%`;
            pl.label.style.opacity = String(clamp(1.15 - dist / 130, 0.35, 1));
            if (pl.labelBar) pl.labelBar.style.width = `${clamp(pl.shipShield, 0, 100)}%`;
          } else pl.label.style.display = 'none';
        } else pl.label.style.display = 'none';
      }
    }
  }

  // -------------------------------------------------------------------------
  // Host events, scoring, death and mission results
  // -------------------------------------------------------------------------
  applyHostEvents(events) {
    if (!Array.isArray(events) || !events.length) return;
    const now = performance.now();
    for (const ev of events) {
      this.handleRemoteEvent(ev, this.pid, now);
      this.outEvents.push(ev);
    }
    // Mission events are emitted by explicit hostEndMatch/broadcastMission calls.
  }

  handleRemoteEvent(ev, from, now) {
    if (!Array.isArray(ev) || !ev.length) return;
    switch (ev[0]) {
      case 'r_hit': {
        const botId = ev[1] | 0, hp = clamp(+ev[2] || 0, 0, 9999), byPid = String(ev[3] || ''), dmg = +ev[4] || 0;
        const b = this.hostSim?.bots[botId];
        if (!b) break;
        b.hp = hp; b.flash = 1;
        const h = this.botRender[botId];
        if (h) { h.flash = 1; const f = clamp(hp / b.maxHp, 0, 1); if (Math.abs(f - h.lastFrac) > 0.002) { h.lastFrac = f; h.bar.set(f); } }
        if (byPid === this.pid) { this.hitMarkerUntil = performance.now() + 150; }
        break;
      }
      case 'r_kill': {
        this.applyBotKill(ev);
        break;
      }
      case 'r_spawn': {
        const botId = ev[1] | 0;
        const b = this.hostSim?.bots[botId];
        const def = this.world?.bots[botId];
        if (!b || !def) break;
        b.alive = true; b.hp = b.maxHp; b.pos = [...def.home]; b.quat = [0, 0, 0, 1];
        b.think = 0; b.path = []; b.pathIdx = 0; b.fireCd = 1.5; b.flash = 0; b.target = null;
        const h = this.botRender[botId];
        if (h) { h.pos.set(...def.home); h.quat.identity(); h.forceSnap = true; h.flash = 0; h.lastFrac = 1; h.bar.set(0); }
        this.spawnSparkBurst(def.home, 0xff8a4d, 8, 1.4);
        break;
      }
      case 'reactor_down': {
        this.handleReactorDown();
        break;
      }
      case 'mission': {
        const outcome = String(ev[1] || '');
        const detail = ev[2] === undefined ? '' : ev[2];
        if (!this.ended && ['complete', 'failed', 'anarchy'].includes(outcome)) {
          const detailStr = typeof detail === 'number' ? String(detail) : detail;
          const actor = outcome === 'failed' ? from : detailStr;
          this.endMatchLocal(outcome, detailStr, actor);
        }
        break;
      }
      case 'flare': {
        this.spawnFlareFromEvent(ev);
        break;
      }
      case 'p_hit': {
        const targetPid = String(ev[1] || ''), dmg = clamp(+ev[2] || 0, 0, 200), attackerPid = String(ev[3] || ''), w = ev[4] === undefined ? null : ev[4] | 0;
        if (targetPid === this.pid && !this.ended && this.me && this.me.alive) this.applyLocalDamage(dmg, attackerPid || null, w, now);
        break;
      }
      case 'p_death': {
        const victimPid = String(ev[1] || ''), killerPid = String(ev[2] || ''), w = ev[3] === undefined ? null : ev[3] | 0;
        if (victimPid && victimPid !== this.pid) this.handleRemoteDeath(victimPid, killerPid, w);
        break;
      }
      case 'pickup': {
        const id = ev[1] | 0;
        const st = this.pickupState[id];
        if (st) { st.active = false; st.respawnAt = now + 35000; }
        break;
      }
      case 'exit': {
        const pid = String(ev[1] || '');
        if (!this.isHost || !this.matchActive || this.ended || this.matchMode !== 'coop' || !this.hostSim) break;
        if (this.hostSim.reactorHp > 0 || !this.hostSim.escapeActive) break;
        const pl = this.players.get(pid);
        if (pl && pl.targetPos.distanceTo(_v1.set(EXIT_POS[0], EXIT_POS[1], EXIT_POS[2])) < EXIT_RADIUS + 7) {
          this.hostEndMatch('complete', pid);
        }
        break;
      }
      case 'r_hit_req': {
        // Host only: a shooter reports damage on a robot.
        if (!this.isHost || !this.hostSim) break;
        const events = this.hostSim.applyHit(ev[1] | 0, clamp(+ev[2] || 0, 0, 200), String(ev[3] || ''), now);
        this.applyHostEvents(events);
        break;
      }
      case 'reactor_hit': {
        if (!this.isHost || !this.hostSim || this.matchMode !== 'coop') break;
        const events = this.hostSim.applyReactorHit(clamp(+ev[1] || 0, 0, 300), now);
        this.applyHostEvents(events);
        break;
      }
      default: break;
    }
  }

  applyBotKill(ev) {
    const botId = ev[1] | 0;
    const byPid = String(ev[2] || '');
    const kind = String(ev[3] || 'drone');
    const score = clamp(+ev[4] || 0, 0, 5000);
    const pos = [clamp(+ev[5] || 0, -1000, 1000), clamp(+ev[6] || 0, -1000, 1000), clamp(+ev[7] || 0, -1000, 1000)];
    const b = this.hostSim?.bots[botId];
    if (b) { b.alive = false; b.hp = 0; }
    const h = this.botRender[botId];
    if (h) { h.group.visible = false; }
    const sc = this.ensureScore(byPid);
    sc.score += score;
    const bt = BOT_TYPES[kind] || { name: 'Robot', color: 0xff8a4d };
    const dist = this.me ? this.me.p.distanceTo(_v1.set(pos[0], pos[1], pos[2])) : 50;
    this.effects.explosion(pos, 1.9, bt.color, this.camera);
    this.audio.explosion(1.7, dist);
    if (dist < 60) this.shake = Math.min(1.8, this.shake + 0.45 * (1 - dist / 60));
    if (byPid === this.pid) {
      this.addToast(`${bt.name.toUpperCase()} DESTROYED  +${score}`, 'good');
      this.killMarkerUntil = performance.now() + 450;
      this.audio.kill();
      this.addFeed(`YOU ▸ ${bt.name} +${score}`, 'self');
    } else {
      this.addFeed(`${this.nameOf(byPid)} ▸ ${bt.name} +${score}`, 'kill');
    }
  }

  handleReactorDown() {
    if (this.reactorDownHandled || !this.hostSim) return;
    this.reactorDownHandled = true;
    this.reactorHp = 0;
    this.hostSim.reactorHp = 0;
    this.hostSim.escapeActive = true;
    if (!(this.hostSim.escapeRemaining > 0)) this.hostSim.escapeRemaining = this.world.escapeSeconds || ESCAPE_SECONDS;
    this.escapeActive = true; this.escapeRemaining = this.hostSim.escapeRemaining;
    this.exitPad?.setUnlocked(true);
    this.audio.setAlarm(true);
    this.shake = Math.max(this.shake, 1.1);
    this.showBanner('REACTOR DESTROYED', 'ESCAPE TO THE LANDING BAY BEFORE MELTDOWN', 3.6);
    this.addToast('EXIT UNLOCKED — LANDING BAY', 'warn');
    this.addFeed('REACTOR CORE DESTROYED — MELTDOWN IMMINENT', 'danger');
    const base = REACTOR_POS;
    const blasts = [[0, 0, 0, 0], [6, 4, -5, 130], [-7, -3, 4, 260], [4, -6, -6, 420], [-5, 5, 5, 600]];
    for (const [dx, dy, dz, delay] of blasts) {
      setTimeout(() => {
        if (this.screenMode !== 'match' || !this.world) return;
        const p = [base[0] + dx, base[1] + dy, base[2] + dz];
        this.effects.explosion(p, delay === 0 ? 2.8 : 2.0, dx === 0 ? 0xffd36b : 0xff5a36, this.camera);
        const dist = this.me ? this.me.p.distanceTo(_v1.set(p[0], p[1], p[2])) : 100;
        this.audio.explosion(2.4, dist);
      }, delay);
    }
  }

  handleLocalDeath(killerPid, w) {
    if (!this.me || !this.me.alive) return;
    const now = performance.now();
    this.me.alive = 0; this.me.flags = 0; this.me.v.set(0, 0, 0);
    this.deathPos.copy(this.me.p); this.deathQuat.copy(this.me.q);
    this.me.respawnAt = now + (this.matchMode === 'anarchy' ? 2800 : 4500);
    this.effects.explosion([this.me.p.x, this.me.p.y, this.me.p.z], 2.3, new THREE.Color(this.color).getHex(), this.camera);
    this.audio.explosion(2.3, 0);
    this.shake = 1.6;
    const sc = this.ensureScore(this.pid);
    sc.deaths++;
    const killer = killerPid && killerPid !== this.pid ? String(killerPid) : '';
    if (killer) {
      const ks = this.ensureScore(killer); ks.kills++; ks.score += 100;
      this.addFeed(`${this.nameOf(killer)} ▸ ${this.name} +100`, 'danger');
      this.addToast(`DESTROYED BY ${this.nameOf(killer).toUpperCase()}`, 'danger');
    } else {
      this.addFeed(`${this.name} WAS DESTROYED`, 'danger');
      this.addToast('SHIP DESTROYED — REBUILDING', 'danger');
    }
    this.outEvents.push(['p_death', this.pid, killer, w === null || w === undefined ? -1 : w]);
    if (this.matchMode === 'anarchy' && killer && !this.ended && ksCheck(this, killer)) {
      this.outEvents.push(['mission', 'anarchy', killer]);
      this.endMatchLocal('anarchy', killer, killer);
      this.sendBatch(true);
    }
  }

  handleRemoteDeath(victimPid, killerPid, w) {
    const rec = this.players.get(victimPid);
    if (!rec || !rec.alive) return;
    rec.alive = 0; rec.flags = 0; rec.shipShield = 0;
    if (rec.ship) rec.ship.visible = false;
    const pos = [rec.targetPos.x, rec.targetPos.y, rec.targetPos.z];
    const dist = this.me ? this.me.p.distanceTo(rec.targetPos) : 50;
    this.effects.explosion(pos, 2.2, new THREE.Color(rec.color).getHex(), this.camera);
    this.audio.explosion(2.1, dist);
    if (dist < 55) this.shake = Math.min(1.6, this.shake + 0.35);
    const vs = this.ensureScore(victimPid); vs.deaths++;
    const killer = killerPid && killerPid !== victimPid ? String(killerPid) : '';
    if (killer) {
      const ks = this.ensureScore(killer); ks.kills++; ks.score += 100;
      this.addFeed(`${this.nameOf(killer)} ▸ ${this.nameOf(victimPid)} +100`, killer === this.pid ? 'self' : 'kill');
      if (killer === this.pid) {
        this.addToast(`TARGET DESTROYED: ${this.nameOf(victimPid).toUpperCase()} +100`, 'good');
        this.killMarkerUntil = performance.now() + 450; this.audio.kill();
      }
    } else {
      this.addFeed(`${this.nameOf(victimPid)} WAS DESTROYED`, 'kill');
    }
    if (this.matchMode === 'anarchy' && killer && !this.ended && ksCheck(this, killer)) {
      this.endMatchLocal('anarchy', killer, killer);
    }
  }

  hostEndMatch(outcome, detail) {
    if (this.ended || !this.matchActive) return;
    this.outEvents.push(['mission', outcome, detail]);
    this.endMatchLocal(outcome, detail, detail);
    this.sendBatch(true);
  }

  endMatchLocal(outcome, detail, actorPid) {
    if (this.ended) return;
    this.ended = true; this.matchActive = false;
    this.audio.setAlarm(false); this.audio.updateEngine(0, false, false);
    this.mouse.left = false; this.mouse.right = false; this.keys.clear();
    this.summary = this.buildSummary(outcome, detail, actorPid);
    this.setVisible('respawn-overlay', false);
    this.setVisible('lock-prompt', false);
    this.setVisible('waiting-overlay', false);
    this.setVisible('map-overlay', false);
    this.opts.onRequestUnlock?.();
    this.opts.onMissionEnd?.(this.summary);
  }

  buildSummary(outcome, detail, actorPid) {
    const entries = this.boardEntries(true);
    const players = entries.map((e) => ({
      callsign: e.name.slice(0, 16), pid: e.pid, score: Math.max(0, Math.round(e.score || 0)),
      kills: Math.max(0, Math.round(e.kills || 0)), deaths: Math.max(0, Math.round(e.deaths || 0)),
      escaped: outcome === 'complete' && e.pid === actorPid ? 1 : 0,
    }));
    const selfScore = this.ensureScore(this.pid);
    return {
      matchId: this.matchId, mode: this.matchMode, seed: this.worldSeed, outcome, detail: detail || '',
      winner: outcome === 'anarchy' ? String(detail || '') : '',
      escapedPid: outcome === 'complete' ? String(detail || '') : '',
      duration: Math.max(0, Math.round(this.elapsed)), score: Math.max(0, Math.round(selfScore.score)),
      players,
    };
  }

  boardEntries(includeOffline = false) {
    const out = [];
    const selfScore = this.ensureScore(this.pid);
    out.push({ pid: this.pid, name: this.name, color: this.color, online: true, self: true, score: selfScore.score, kills: selfScore.kills, deaths: selfScore.deaths, scoreObj: selfScore });
    for (const pl of this.players.values()) {
      const sc = this.ensureScore(pl.pid);
      const active = pl.joined || sc.score > 0 || sc.kills > 0 || sc.deaths > 0;
      if (!active) continue;
      if (!includeOffline && !pl.online && !pl.joined) continue;
      out.push({ pid: pl.pid, name: pl.name, color: pl.color, online: pl.online, self: false, score: sc.score, kills: sc.kills, deaths: sc.deaths, scoreObj: sc });
    }
    const mode = this.matchMode;
    out.sort((a, b) => mode === 'anarchy'
      ? (b.kills - a.kills || a.deaths - b.deaths || b.score - a.score)
      : (b.score - a.score || a.deaths - b.deaths || a.name.localeCompare(b.name)));
    return out;
  }

  nameOf(pid) {
    if (pid === this.pid) return this.name;
    return this.players.get(pid)?.name || (pid ? 'PILOT' : 'MINE');
  }

  colorOf(pid) {
    if (pid === this.pid) return this.color;
    return this.players.get(pid)?.color || '#8fb8cc';
  }

  // -------------------------------------------------------------------------
  // Small DOM helpers shared by HUD and events
  // -------------------------------------------------------------------------
  setVisible(id, visible) {
    const el = this.dom[id];
    if (!el) return;
    el.classList.toggle('hidden', !visible);
  }

  showBanner(title, sub, dur = 2.8) {
    const el = this.dom.bigBanner;
    if (!el) return;
    this.dom.bannerTitle.textContent = title;
    this.dom.bannerSub.textContent = sub || '';
    el.classList.remove('hidden');
    el.classList.remove('banner-anim');
    void el.offsetWidth;
    el.classList.add('banner-anim');
    this.bannerUntil = performance.now() + dur * 1000;
  }

  addFeed(text, kind = 'info') {
    const root = this.dom.gameFeed;
    if (!root) return;
    const row = document.createElement('div');
    row.className = `feed-row feed-${kind}`;
    row.textContent = String(text).slice(0, 120);
    root.append(row);
    while (root.children.length > 5) root.firstChild.remove();
    setTimeout(() => row.classList.add('feed-out'), 4800);
    setTimeout(() => row.remove(), 5500);
  }

  addToast(text, kind = 'info') {
    const root = this.dom.gameToasts;
    if (!root) return;
    const el = document.createElement('div');
    el.className = `toast toast-${kind}`;
    el.textContent = String(text).slice(0, 100);
    root.append(el);
    while (root.children.length > 4) root.firstChild.remove();
    setTimeout(() => el.classList.add('toast-out'), 2300);
    setTimeout(() => el.remove(), 2800);
  }

  addChat(data) {
    const root = this.dom.gameChatLog;
    if (!root || !data) return;
    const row = document.createElement('div');
    row.className = 'chat-line';
    const nm = document.createElement('span'); nm.className = 'chat-name'; nm.style.color = /^#[0-9a-fA-F]{6}$/.test(data.c || '') ? data.c : '#7fe6ff';
    nm.textContent = `${String(data.n || 'PILOT').slice(0, 16)}:`;
    const tx = document.createElement('span'); tx.className = 'chat-text'; tx.textContent = String(data.t || '').replace(/[<>]/g, '').slice(0, 160);
    row.append(nm, tx); root.append(row);
    while (root.children.length > 5) root.firstChild.remove();
    setTimeout(() => row.classList.add('feed-out'), 9000);
    setTimeout(() => row.remove(), 9800);
  }

  sendChat(text) {
    const clean = String(text || '').replace(/[<>]/g, '').trim().slice(0, 140);
    if (!clean || !this.transport) return;
    const now = performance.now();
    if (this.lastChatAt && now - this.lastChatAt < 650) return;
    this.lastChatAt = now;
    this.transport.broadcast('chat', { i: this.pid, n: this.name, c: this.color, t: clean });
    this.addChat({ n: this.name, c: this.color, t: clean });
  }

  // -------------------------------------------------------------------------
  // Local ship, weapons, flares and pickups
  // -------------------------------------------------------------------------
  resetMe(spawn, now, keepWeapons = false) {
    const prevWeapon = keepWeapons && this.me ? this.me.weapon : 0;
    const prevSecondary = keepWeapons && this.me ? this.me.secondary : 0;
    this.me = {
      p: new THREE.Vector3(spawn.p[0], spawn.p[1], spawn.p[2]),
      q: new THREE.Quaternion(spawn.q[0], spawn.q[1], spawn.q[2], spawn.q[3]).normalize(),
      v: new THREE.Vector3(),
      shield: SHIP_MAX_SHIELD, energy: SHIP_MAX_ENERGY, boost: SHIP_MAX_BOOST,
      alive: true, flags: 0, invulnUntil: now + 2600, lastDamageAt: -99999,
      weapon: clamp(prevWeapon, 0, 2), secondary: clamp(prevSecondary, 0, 1),
      ammo: [8, 3], flares: FLARE.max, flareCharge: 0,
      fireCd: 0, secondaryCd: 0, flareCd: 0, energyDelay: 0, respawnAt: 0,
    };
    if (!this.deathPos) { this.deathPos = new THREE.Vector3(); this.deathQuat = new THREE.Quaternion(); }
    this.deathPos.copy(this.me.p); this.deathQuat.copy(this.me.q);
    this.currentCellId = cellAtPoint([spawn.p[0], spawn.p[1], spawn.p[2]], this.cells).id;
    this.damageFlash = 0; this.shake = 0; this.escapeSentAt = 0;
    this.ensureScore(this.pid);
  }

  respawnLocal(now) {
    const list = this.matchMode === 'anarchy'
      ? this.world.arenaSpawns.map((p) => ({ p, q: [0, -Math.SQRT1_2, 0, Math.SQRT1_2] }))
      : this.world.startSpawns;
    const spawn = this.matchMode === 'anarchy' ? this.pickSpawnFar() : list[this.joinOrder % list.length];
    this.resetMe(spawn, now, true);
    this.me.invulnUntil = now + 3000;
    this.setVisible('respawn-overlay', false);
    this.spawnSparkBurst(this.me.p, this.color, 16, 5);
    this.addToast('SHIP REBUILT — SHIELDS ONLINE', 'good');
    this.audio.escape();
    this.netAcc = NET_TICK;
  }

  addAmmo(c, s) {
    if (!this.me) return;
    this.me.ammo[0] = clamp(this.me.ammo[0] + (c || 0), 0, 12);
    this.me.ammo[1] = clamp(this.me.ammo[1] + (s || 0), 0, 6);
  }

  cyclePrimary(dir) {
    if (!this.me) return;
    this.me.weapon = (this.me.weapon + (dir > 0 ? 1 : 2)) % 3;
    this.audio.ui();
  }

  selectPrimary(i) {
    if (!this.me || i < 0 || i > 2) return;
    this.me.weapon = i; this.audio.ui();
  }

  cycleSecondary() {
    if (!this.me) return;
    this.me.secondary = this.me.secondary === 0 ? 1 : 0;
    this.audio.ui();
  }

  selectSecondary(i) {
    if (!this.me || i < 0 || i > 1) return;
    this.me.secondary = i; this.audio.ui();
  }

  shipBasis() {
    const q = this.me.q;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    return { fwd, right, up };
  }

  findSeekerTargetKey() {
    const origin = this.me.p;
    let best = null, bestScore = Infinity;
    if (this.matchMode === 'coop') {
      const fwd = _v1.set(0, 0, -1).applyQuaternion(this.me.q);
      for (const h of this.botRender) {
        if (!h) continue;
        const b = this.hostSim?.bots[h.id];
        if (!b || !b.alive) continue;
        _v2.copy(h.pos).sub(origin);
        const d = _v2.length();
        if (d > 150) continue;
        const facing = _v2.dot(fwd) / Math.max(0.01, d);
        const sc = d - facing * 34;
        if (sc < bestScore) { bestScore = sc; best = `b${h.id}`; }
      }
    } else {
      for (const pl of this.players.values()) {
        if (!pl.joined || !pl.alive || !pl.online) continue;
        const d = pl.targetPos.distanceTo(origin);
        if (d > 160) continue;
        if (d < bestScore) { bestScore = d; best = `p${pl.pid}`; }
      }
    }
    return best;
  }

  firePrimary() {
    if (!this.matchActive || this.ended || !this.me || !this.me.alive) return;
    if (this.me.fireCd > 0) return;
    const spec = WEAPONS[this.me.weapon];
    if (this.me.energy < spec.cost) {
      const now = performance.now();
      if (now > (this.nextDenyAt || 0)) { this.nextDenyAt = now + 900; this.addToast('ENERGY LOW', 'warn'); this.audio.denied(); }
      return;
    }
    this.me.fireCd = 1 / spec.rate;
    this.me.energy -= spec.cost;
    this.me.energyDelay = 0.42;
    const { fwd, right, up } = this.shipBasis();
    const origin = this.me.p.clone().addScaledVector(fwd, 2.15).addScaledVector(right, 0.55).addScaledVector(up, -0.28);
    const offsets = spec.shots === 3 ? [-spec.spread, 0, spec.spread] : [0];
    for (const ang of offsets) {
      const dir = fwd.clone();
      if (ang) dir.applyAxisAngle(up, ang).normalize();
      this.addLocalProjectile(spec.w, origin, dir, null);
    }
    this.spawnSparkBurst(origin, spec.color, spec.w === 2 ? 5 : 2, 2.2);
    this.audio.laser(spec.w);
    if (spec.w === 2) this.shake = Math.min(1.2, this.shake + 0.1);
  }

  fireSecondary() {
    if (!this.matchActive || this.ended || !this.me || !this.me.alive) return;
    if (this.me.secondaryCd > 0) return;
    const idx = this.me.secondary;
    const w = 3 + idx;
    const spec = WEAPONS[w];
    if (this.me.ammo[idx] <= 0) {
      const now = performance.now();
      if (now > (this.nextDenyAt || 0)) { this.nextDenyAt = now + 900; this.addToast(`${spec.name.toUpperCase()} EMPTY`, 'warn'); this.audio.denied(); }
      return;
    }
    this.me.ammo[idx]--;
    this.me.secondaryCd = 1 / spec.rate;
    const { fwd, up } = this.shipBasis();
    const origin = this.me.p.clone().addScaledVector(fwd, 2.5).addScaledVector(up, -0.35);
    const targetKey = idx === 1 ? this.findSeekerTargetKey() : null;
    this.addLocalProjectile(w, origin, fwd.clone().normalize(), targetKey);
    this.spawnSparkBurst(origin, spec.color, 6, 3.5);
    this.audio.missile();
    this.shake = Math.min(1.4, this.shake + 0.16);
  }

  fireFlare() {
    if (!this.matchActive || this.ended || !this.me || !this.me.alive) return;
    if (this.me.flareCd > 0) return;
    if (this.me.flares <= 0) {
      const now = performance.now();
      if (now > (this.nextDenyAt || 0)) { this.nextDenyAt = now + 700; this.addToast('NO FLARES — RECHARGING', 'warn'); this.audio.denied(); }
      return;
    }
    this.me.flares--; this.me.flareCd = FLARE.cooldown;
    const { fwd } = this.shipBasis();
    const origin = this.me.p.clone().addScaledVector(fwd, 1.8);
    const vel = fwd.clone().multiplyScalar(FLARE.speed).addScaledVector(this.me.v, 0.55);
    this.spawnFlareAt(origin, vel);
    this.outEvents.push(['flare', r2(origin.x), r2(origin.y), r2(origin.z), r2(vel.x), r2(vel.y), r2(vel.z)]);
    this.audio.tone({ type: 'triangle', freq: 700, endFreq: 320, dur: 0.18, gain: 0.045 });
  }

  spawnFlareFromEvent(ev) {
    const x = +ev[1], y = +ev[2], z = +ev[3], vx = +ev[4], vy = +ev[5], vz = +ev[6];
    if (![x, y, z, vx, vy, vz].every(Number.isFinite)) return;
    this.spawnFlareAt(new THREE.Vector3(x, y, z), new THREE.Vector3(vx, vy, vz));
  }

  spawnFlareAt(pos, vel) {
    const visual = this.effects.createFlare();
    this.effects.flareRoot.add(visual);
    visual.position.copy(pos);
    this.flares.push({ pos: pos.clone(), vel: vel.clone(), life: FLARE.life, visual });
    if (this.flares.length > 14) { const old = this.flares.shift(); this.effects.flareRoot.remove(old.visual); }
  }

  updateFlares(dt) {
    for (let i = this.flares.length - 1; i >= 0; i--) {
      const f = this.flares[i];
      f.life -= dt;
      if (f.life <= 0) { this.effects.flareRoot.remove(f.visual); this.flares.splice(i, 1); continue; }
      _v1.copy(f.pos);
      f.pos.addScaledVector(f.vel, dt);
      f.vel.multiplyScalar(Math.exp(-1.15 * dt));
      if (!insideBoxes(this.shotBoxes, f.pos.x, f.pos.y, f.pos.z)) {
        f.pos.copy(_v1); f.vel.multiplyScalar(-0.35);
      }
      f.visual.position.copy(f.pos);
      const s = 3.2 + 0.8 * Math.sin(this.time * 18 + i * 2.3);
      f.visual.children[1]?.scale.setScalar(s);
    }
  }

  updatePickups(dt, now) {
    if (!this.me) return;
    for (const st of this.pickupState) {
      if (!st.active && st.respawnAt > 0 && now >= st.respawnAt) { st.active = true; st.respawnAt = 0; }
    }
    if (!this.me.alive || this.ended || !this.matchActive) return;
    for (const st of this.pickupState) {
      if (!st.active) continue;
      const p = this.world.pickups[st.id];
      const dx = p.pos[0] - this.me.p.x, dy = p.pos[1] - this.me.p.y, dz = p.pos[2] - this.me.p.z;
      if (dx * dx + dy * dy + dz * dz > 12.5) continue;
      let apply = false, label = '', color = 0xffe066;
      if (p.type === 'shield' && this.me.shield < 99.5) { this.me.shield = Math.min(100, this.me.shield + 45); apply = true; label = 'SHIELD +45'; color = 0x58f0d5; }
      else if (p.type === 'energy' && this.me.energy < 98) { this.me.energy = 100; apply = true; label = 'ENERGY RESTORED'; color = 0xffe066; }
      else if (p.type === 'ammo' && (this.me.ammo[0] < 12 || this.me.ammo[1] < 6)) { this.addAmmo(3, 1); apply = true; label = 'ORDNANCE +3 / +1'; color = 0xff9a4d; }
      if (!apply) continue;
      st.active = false; st.respawnAt = now + 35000;
      this.outEvents.push(['pickup', p.id, this.pid]);
      this.audio.pickup();
      this.addToast(label, 'good');
      this.spawnSparkBurst([p.pos[0], p.pos[1], p.pos[2]], color, 14, 5);
    }
  }

  spawnSparkBurst(pos, color, count = 4, speed = 6) {
    const arr = pos?.isVector3 ? [pos.x, pos.y, pos.z] : pos;
    this.effects.spawnBurst(arr, color, count, speed, 0.34);
  }

  // -------------------------------------------------------------------------
  // Projectiles, impacts and robot visuals
  // -------------------------------------------------------------------------
  addLocalProjectile(w, origin, dir, targetKey) {
    const spec = WEAPONS[w];
    const visual = this.effects.createPlayerShotVisual(w);
    this.effects.shotRoot.add(visual);
    visual.position.copy(origin);
    if (w >= 3) visual.quaternion.setFromUnitVectors(_fwdZ, dir);
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const nd = new THREE.Vector3(dir.x / len, dir.y / len, dir.z / len);
    this.localShots.push({
      w, pos: origin.clone(), dir: nd, visual, local: true, homing: w === 4,
      targetKey: targetKey || null, life: spec.life, radius: spec.radius, splash: spec.splash || 0, dmg: spec.dmg,
    });
    const entry = [r2(origin.x), r2(origin.y), r2(origin.z), r3(nd.x), r3(nd.y), r3(nd.z), w];
    if (targetKey) entry.push(String(targetKey).slice(0, 28));
    this.outShots.push(entry);
  }

  spawnRemoteShots(list) {
    for (const entry of list) {
      if (!Array.isArray(entry) || entry.length < 7) continue;
      const w = clamp(entry[6] | 0, 0, 4);
      const ox = +entry[0], oy = +entry[1], oz = +entry[2], dx = +entry[3], dy = +entry[4], dz = +entry[5];
      if (![ox, oy, oz, dx, dy, dz].every(Number.isFinite)) continue;
      const dl = Math.hypot(dx, dy, dz); if (dl < 1e-4) continue;
      const dir = new THREE.Vector3(dx / dl, dy / dl, dz / dl);
      const visual = this.effects.createPlayerShotVisual(w);
      this.effects.shotRoot.add(visual);
      const pos = new THREE.Vector3(ox, oy, oz);
      visual.position.copy(pos);
      if (w >= 3) visual.quaternion.setFromUnitVectors(_fwdZ, dir);
      this.remoteShots.push({
        w, pos, dir, visual, local: false, life: clamp(WEAPONS[w].life, 0.4, 5), homing: w === 4,
        targetKey: typeof entry[7] === 'string' ? entry[7].slice(0, 28) : null,
      });
    }
    while (this.remoteShots.length > 90) {
      const old = this.remoteShots.shift(); this.effects.shotRoot.remove(old.visual);
    }
  }

  resolveSeekTarget(key) {
    if (!key || typeof key !== 'string') return null;
    if (key[0] === 'b') {
      const id = parseInt(key.slice(1), 10);
      const h = this.botRender[id]; const b = this.hostSim?.bots[id];
      return h && b && b.alive ? h.pos : null;
    }
    if (key[0] === 'p') {
      const pid = key.slice(1);
      if (pid === this.pid) return null;
      const pl = this.players.get(pid);
      return pl && pl.joined && pl.online && pl.alive ? pl.pos : null;
    }
    return null;
  }

  updateLocalShots(dt, now) {
    for (let i = this.localShots.length - 1; i >= 0; i--) {
      const s = this.localShots[i];
      s.life -= dt;
      if (s.homing) {
        let tgt = this.resolveSeekTarget(s.targetKey);
        if (!tgt) {
          const nk = this.findSeekerTargetKey();
          if (nk) { s.targetKey = nk; tgt = this.resolveSeekTarget(nk); }
        }
        if (tgt) {
          _v1.copy(tgt).sub(s.pos);
          const len = _v1.length();
          if (len > 0.05) { _v1.multiplyScalar(1 / len); s.dir.lerp(_v1, Math.min(1, 3.5 * dt)).normalize(); }
        }
      }
      const speed = WEAPONS[s.w].speed;
      const total = speed * dt;
      const steps = Math.max(1, Math.min(7, Math.ceil(total / 0.9)));
      const stepLen = total / steps;
      let removed = false;
      for (let st = 0; st < steps; st++) {
        _v2.copy(s.pos);
        s.pos.addScaledVector(s.dir, stepLen);
        if (this.collidesLocalShot(s, _v2, now)) { removed = true; break; }
      }
      if (!removed) {
        if (s.life <= 0) removed = true;
        else {
          s.visual.position.copy(s.pos);
          if (s.w >= 3) s.visual.quaternion.setFromUnitVectors(_fwdZ, s.dir);
        }
      }
      if (removed) {
        this.effects.shotRoot.remove(s.visual);
        this.localShots.splice(i, 1);
      }
    }
  }

  collidesLocalShot(s, prev, now) {
    const pos = s.pos;
    if (!insideBoxes(this.shotBoxes, pos.x, pos.y, pos.z)) {
      this.impactLocalShot(s, pos, 'wall', null, now);
      return true;
    }
    if (this.matchMode === 'coop' && this.hostSim && this.hostSim.reactorHp > 0) {
      const dx = pos.x - REACTOR_POS[0], dy = pos.y - REACTOR_POS[1], dz = pos.z - REACTOR_POS[2];
      const rr = REACTOR_RADIUS + s.radius;
      if (dx * dx + dy * dy + dz * dz <= rr * rr) {
        this.impactLocalShot(s, pos, 'reactor', null, now);
        return true;
      }
    }
    const pA = [prev.x, prev.y, prev.z], pB = [pos.x, pos.y, pos.z];
    if (this.matchMode === 'coop') {
      for (const h of this.botRender) {
        if (!h) continue;
        const b = this.hostSim?.bots[h.id];
        if (!b || !b.alive) continue;
        const rr = b.radius + s.radius;
        if (segmentDistanceSq(pA, pB, [h.pos.x, h.pos.y, h.pos.z]) <= rr * rr) {
          this.impactLocalShot(s, pos, 'bot', h.id, now);
          return true;
        }
      }
    } else if (this.matchMode === 'anarchy') {
      for (const pl of this.players.values()) {
        if (!pl.joined || !pl.alive || !pl.online) continue;
        const rr = 2.2 + s.radius;
        if (segmentDistanceSq(pA, pB, [pl.pos.x, pl.pos.y, pl.pos.z]) <= rr * rr) {
          this.impactLocalShot(s, pos, 'player', pl.pid, now);
          return true;
        }
      }
    }
    return false;
  }

  impactLocalShot(s, pos, kind, targetId, now) {
    const spec = WEAPONS[s.w];
    const pArr = [pos.x, pos.y, pos.z];
    const heavy = s.w >= 2;
    if (kind === 'wall') {
      this.effects.spawnBurst(pArr, spec.color, heavy ? 8 : 3, heavy ? 9 : 4, 0.3);
      if (heavy) {
        this.effects.explosion(pArr, s.w >= 3 ? 0.8 : 0.5, spec.color, this.camera);
        const d = this.me ? this.me.p.distanceTo(pos) : 30;
        if (d < 40) this.audio.explosion(0.5, d * 2);
      }
      return;
    }
    if (kind === 'reactor') {
      this.hitReactorDamage(s.dmg);
      this.effects.spawnBurst(pArr, 0xffd36b, heavy ? 12 : 5, heavy ? 14 : 7, 0.4);
      if (heavy) this.effects.explosion(pArr, 0.8, spec.color, this.camera);
      return;
    }
    if (kind === 'bot') {
      const directId = targetId | 0;
      const h = this.botRender[directId];
      const b = this.hostSim?.bots[directId];
      const targetPos = h ? [h.pos.x, h.pos.y, h.pos.z] : pArr;
      this.dealBotDamage(directId, s.dmg, targetPos, s.w, true);
      this.hitMarkerUntil = now + 140;
      if (s.splash > 0) {
        for (const other of this.botRender) {
          if (!other || other.id === directId) continue;
          const ob = this.hostSim?.bots[other.id];
          if (!ob || !ob.alive) continue;
          const dx = other.pos.x - pos.x, dy = other.pos.y - pos.y, dz = other.pos.z - pos.z;
          const rr = s.splash + ob.radius;
          if (dx * dx + dy * dy + dz * dz <= rr * rr) {
            this.dealBotDamage(other.id, s.dmg * 0.55, [other.pos.x, other.pos.y, other.pos.z], s.w, false);
          }
        }
      }
      this.effects.spawnBurst(targetPos, spec.color, heavy ? 12 : 5, heavy ? 12 : 6, 0.35);
      if (heavy) {
        this.effects.explosion(pArr, s.w >= 3 ? 0.9 : 0.55, spec.color, this.camera);
        const d = this.me ? this.me.p.distanceTo(pos) : 25;
        this.audio.explosion(s.w >= 3 ? 0.9 : 0.5, d * 1.8);
      }
      void b;
      return;
    }
    if (kind === 'player') {
      const target = this.players.get(targetId);
      if (!target) return;
      const dmg = Math.max(1, Math.round(s.dmg));
      this.outEvents.push(['p_hit', target.pid, dmg, this.pid, s.w]);
      this.hitMarkerUntil = now + 140;
      this.audio.hit();
      const tp = [target.pos.x, target.pos.y, target.pos.z];
      this.effects.spawnBurst(tp, target.color, heavy ? 12 : 5, heavy ? 12 : 6, 0.35);
      if (s.splash > 0) {
        for (const other of this.players.values()) {
          if (other.pid === target.pid || !other.online || !other.alive || !other.joined) continue;
          const dd = other.pos.distanceTo(target.pos);
          if (dd <= s.splash + 2.2) this.outEvents.push(['p_hit', other.pid, Math.max(1, Math.round(s.dmg * 0.55)), this.pid, s.w]);
        }
      }
      if (heavy) {
        this.effects.explosion(tp, s.w >= 3 ? 0.9 : 0.55, spec.color, this.camera);
        const d = this.me ? this.me.p.distanceTo(pos) : 25;
        this.audio.explosion(s.w >= 3 ? 0.9 : 0.5, d * 1.8);
      }
    }
  }

  dealBotDamage(botId, dmg, pos, w, direct) {
    if (!this.matchActive || this.ended) return;
    const amount = Math.max(0.1, Math.round(dmg * 10) / 10);
    if (this.isHost && this.hostSim) {
      const events = this.hostSim.applyHit(botId, amount, this.pid, performance.now());
      this.applyHostEvents(events);
    } else {
      this.outEvents.push(['r_hit_req', botId, amount, this.pid]);
      const h = this.botRender[botId];
      if (h) { h.flash = 1; if (direct) { const f = clamp((this.hostSim?.bots[botId]?.hp ?? 1) / Math.max(1, this.hostSim?.bots[botId]?.maxHp ?? 1), 0, 1); h.bar.set(Math.max(0.02, f * 0.9)); } }
    }
    if (direct) this.audio.hit();
  }

  hitReactorDamage(dmg) {
    if (this.matchMode !== 'coop' || !this.hostSim || this.hostSim.reactorHp <= 0) return;
    const amount = Math.max(0.1, Math.round(dmg * 10) / 10);
    if (this.isHost) {
      const events = this.hostSim.applyReactorHit(amount, performance.now());
      this.applyHostEvents(events);
    } else {
      this.outEvents.push(['reactor_hit', amount, this.pid]);
    }
    this.hitMarkerUntil = performance.now() + 130;
    this.audio.hit();
  }

  updateRemoteShots(dt) {
    for (let i = this.remoteShots.length - 1; i >= 0; i--) {
      const s = this.remoteShots[i];
      s.life -= dt;
      if (s.homing) {
        const tgt = this.resolveSeekTarget(s.targetKey);
        if (tgt) {
          _v1.copy(tgt).sub(s.pos);
          if (_v1.lengthSq() > 0.01) { _v1.normalize(); s.dir.lerp(_v1, Math.min(1, 3.5 * dt)).normalize(); }
        }
      }
      s.pos.addScaledVector(s.dir, WEAPONS[s.w].speed * dt);
      let remove = false;
      if (!insideBoxes(this.shotBoxes, s.pos.x, s.pos.y, s.pos.z)) {
        if (this.me && s.pos.distanceToSquared(this.me.p) < 6400) this.effects.spawnBurst([s.pos.x, s.pos.y, s.pos.z], WEAPONS[s.w].color, 4, 5, 0.3);
        remove = true;
      } else if (s.life <= 0) remove = true;
      if (remove) { this.effects.shotRoot.remove(s.visual); this.remoteShots.splice(i, 1); continue; }
      s.visual.position.copy(s.pos);
      if (s.w >= 3) s.visual.quaternion.setFromUnitVectors(_fwdZ, s.dir);
    }
  }

  spawnEnemyShots(list) {
    const styles = [
      { color: 0xff5a45, rad: 0.28, css: '#ff5a45' }, { color: 0xffe066, rad: 0.2, css: '#ffe066' },
      { color: 0xb58cff, rad: 0.3, css: '#b58cff' }, { color: 0xff9a3d, rad: 0.38, css: '#ff9a3d' },
      { color: 0xff5fb2, rad: 0.32, css: '#ff5fb2' },
    ];
    let played = 0;
    for (const e of list) {
      if (!Array.isArray(e) || e.length < 9) continue;
      const ox = +e[0], oy = +e[1], oz = +e[2], dx = +e[3], dy = +e[4], dz = +e[5];
      if (![ox, oy, oz, dx, dy, dz].every(Number.isFinite)) continue;
      const dl = Math.hypot(dx, dy, dz); if (dl < 1e-4) continue;
      const style = clamp(e[8] | 0, 0, 4); const st = styles[style];
      const dir = new THREE.Vector3(dx / dl, dy / dl, dz / dl);
      const pos = new THREE.Vector3(ox, oy, oz);
      const visual = this.effects.createEnemyShotVisual(style);
      this.effects.shotRoot.add(visual); visual.position.copy(pos);
      this.enemyShots.push({ pos, dir, speed: clamp(+e[7] || 50, 10, 140), dmg: clamp(+e[6] || 5, 0.5, 80), style, color: st.color, css: st.css, rad: st.rad, life: 4.4, visual });
      if (played < 2 && this.me) { this.audio.enemyShot(pos.distanceTo(this.me.p)); played++; }
      while (this.enemyShots.length > 120) { const old = this.enemyShots.shift(); this.effects.shotRoot.remove(old.visual); }
    }
  }

  updateEnemyShots(dt, now) {
    if (!this.enemyShots.length) return;
    const me = this.me;
    for (let i = this.enemyShots.length - 1; i >= 0; i--) {
      const s = this.enemyShots[i];
      s.life -= dt;
      let dead = false;
      if (s.life <= 0) dead = true;
      const total = s.speed * dt;
      if (!dead) {
        const steps = Math.max(1, Math.min(6, Math.ceil(total / 0.85)));
        const stepLen = total / steps;
        for (let st = 0; st < steps; st++) {
          _v2.copy(s.pos);
          s.pos.addScaledVector(s.dir, stepLen);
          if (!insideBoxes(this.shotBoxes, s.pos.x, s.pos.y, s.pos.z)) {
            if (me && s.pos.distanceToSquared(me.p) < 4900) this.effects.spawnBurst([s.pos.x, s.pos.y, s.pos.z], s.color, 4, 5, 0.3);
            dead = true; break;
          }
          if (me && me.alive && !this.ended && now >= me.invulnUntil) {
            const rr = 1.8 + s.rad;
            if (segmentDistanceSq([_v2.x, _v2.y, _v2.z], [s.pos.x, s.pos.y, s.pos.z], [me.p.x, me.p.y, me.p.z]) <= rr * rr) {
              this.effects.spawnBurst([s.pos.x, s.pos.y, s.pos.z], s.color, 8, 8, 0.35);
              this.applyLocalDamage(s.dmg, null, null, now);
              dead = true; break;
            }
          }
        }
      }
      if (dead) { this.effects.shotRoot.remove(s.visual); this.enemyShots.splice(i, 1); }
      else s.visual.position.copy(s.pos);
    }
  }

  applyLocalDamage(amount, attackerPid, w, now) {
    if (!this.me || !this.me.alive || this.ended) return;
    if (now < this.me.invulnUntil) return;
    const dmg = clamp(Number(amount) || 0, 0, 200);
    if (dmg <= 0) return;
    this.me.shield = Math.max(0, this.me.shield - dmg);
    this.me.lastDamageAt = now;
    this.damageFlash = Math.min(1.3, this.damageFlash + 0.32 + dmg / 85);
    this.shake = Math.min(2.3, this.shake + 0.24 + dmg / 85);
    this.audio.damage();
    if (this.me.shield <= 0) this.handleLocalDeath(attackerPid, w);
  }

  updateBotsVisual(dt) {
    if (!this.botRender.length || !this.hostSim) return;
    const active = (this.matchActive || this.ended) && !this.pendingJoin;
    for (const h of this.botRender) {
      if (!h) continue;
      const b = this.hostSim.bots[h.id];
      if (!active || !b || !b.alive) { h.group.visible = false; continue; }
      h.group.visible = true;
      _v1.set(b.pos[0], b.pos[1], b.pos[2]);
      _q1.set(b.quat[0], b.quat[1], b.quat[2], b.quat[3]).normalize();
      if (this.isHost || h.forceSnap) {
        h.pos.copy(_v1); h.quat.copy(_q1); h.forceSnap = false;
      } else {
        const k = 1 - Math.exp(-15 * dt);
        h.pos.lerp(_v1, k); h.quat.slerp(_q1, k);
      }
      h.group.position.copy(h.pos);
      h.group.quaternion.copy(h.quat);
      const frac = clamp(b.hp / Math.max(1, b.maxHp), 0, 1);
      if (Math.abs(frac - h.lastFrac) > 0.002) { h.lastFrac = frac; h.bar.set(frac); }
      if (h.flash > 0) {
        h.flash = Math.max(0, h.flash - dt * 5);
        h.group.scale.setScalar(1 + h.flash * 0.09);
      } else if (h.group.scale.x !== 1) h.group.scale.setScalar(1);
      for (const sp of h.group.userData.spin || []) {
        sp.mesh.rotation.x += dt * sp.ax; sp.mesh.rotation.y += dt * sp.ay; sp.mesh.rotation.z += dt * sp.az;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Input, match loop and camera
  // -------------------------------------------------------------------------
  bindEvents() {
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => this.onKeyUp(e));
    window.addEventListener('blur', () => { this.keys.clear(); this.mouse.left = false; this.mouse.right = false; });
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.mouse.dx += e.movementX || 0;
      this.mouse.dy += e.movementY || 0;
    });
    this.canvas.addEventListener('mousedown', (e) => {
      this.audio.init();
      if (this.screenMode !== 'match' || !this.matchActive || this.ended) return;
      if (!this.locked) { if (e.button === 0) this.requestLock(); return; }
      if (this.chatOpen) return;
      if (e.button === 0) { this.mouse.left = true; this.firePrimary(); }
      else if (e.button === 2) { this.mouse.right = true; this.fireSecondary(); }
      e.preventDefault();
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouse.left = false;
      if (e.button === 2) this.mouse.right = false;
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('wheel', (e) => {
      if (!this.locked || this.screenMode !== 'match' || !this.matchActive || this.ended) return;
      const now = performance.now();
      if (now - this.wheelAt > 130) { this.wheelAt = now; this.cyclePrimary(e.deltaY > 0 ? 1 : -1); }
      e.preventDefault();
    }, { passive: false });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked) { this.mouse.left = false; this.mouse.right = false; this.mouse.dx = 0; this.mouse.dy = 0; }
      this.opts.onLockChange?.(this.locked);
    });
    document.addEventListener('pointerlockerror', () => { this.opts.onLockChange?.(false); });
  }

  onKeyDown(e) {
    const t = e.target;
    const tag = (t?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || t?.isContentEditable) return;
    if (this.screenMode !== 'match') return;
    if (e.code === 'Enter') {
      if (!this.ended && !this.chatOpen) { e.preventDefault(); this.opts.onRequestChat?.(); }
      return;
    }
    if (this.chatOpen || this.ended) return;
    this.keys.add(e.code);
    switch (e.code) {
      case 'Tab': e.preventDefault(); this.mapHeld = true; break;
      case 'KeyM': e.preventDefault(); this.mapOpen = !this.mapOpen; break;
      case 'Digit1': this.selectPrimary(0); break;
      case 'Digit2': this.selectPrimary(1); break;
      case 'Digit3': this.selectPrimary(2); break;
      case 'KeyX': this.cycleSecondary(); break;
      case 'KeyF': e.preventDefault(); this.fireFlare(); break;
      case 'Space': case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight': e.preventDefault(); break;
      default: break;
    }
  }

  onKeyUp(e) {
    this.keys.delete(e.code);
    if (e.code === 'Tab') this.mapHeld = false;
  }

  setChatOpen(open) {
    this.chatOpen = !!open;
    if (open) {
      this.keys.clear(); this.mouse.left = false; this.mouse.right = false; this.mapHeld = false;
      if (this.locked && document.exitPointerLock) document.exitPointerLock();
    }
  }

  requestLock() {
    if (this.screenMode !== 'match' || !this.matchActive || this.ended || this.chatOpen) { this.opts.onLockChange?.(false); return; }
    try {
      const r = this.canvas.requestPointerLock?.();
      if (r && typeof r.catch === 'function') r.catch(() => { this.opts.onLockChange?.(false); });
    } catch { this.opts.onLockChange?.(false); }
  }

  releaseLock() {
    if (document.pointerLockElement === this.canvas && document.exitPointerLock) document.exitPointerLock();
  }

  updateSettings(next) {
    this.settings = { ...this.settings, ...next };
    this.settings.sensitivity = clamp(Number(this.settings.sensitivity) || 1, 0.3, 2.5);
    this.settings.volume = clamp(Number(this.settings.volume) || 0, 0, 1);
    try { localStorage.setItem('dd_settings', JSON.stringify(this.settings)); } catch { /* ignore */ }
    this.audio.setVolume(this.settings.volume);
    this.audio.setMuted(this.settings.muted);
  }

  leaveSession() {
    this.releaseLock();
    this.transport = null; this.roomCode = ''; this.pid = ''; this.pendingInfo = null; this.matchId = 0;
    this.me = null; this.hostSim = null; this.matchActive = false; this.ended = false; this.pendingJoin = false;
    this.joinedActive = false; this.isHost = false; this.hostPid = null; this.summary = null;
    this.chatOpen = false; this.mapOpen = false; this.mapHeld = false; this.keys.clear();
    this.scores.clear(); this.online.clear();
    this.enterHero();
  }

  updateLocalControls(dt, now) {
    const me = this.me;
    if (!me || !me.alive) return;
    // orientation: yaw/pitch around the ship's local axes for true 6DOF flight
    if (this.locked) {
      const sens = 0.0021 * this.settings.sensitivity;
      const mx = this.mouse.dx, my = this.mouse.dy;
      this.mouse.dx = 0; this.mouse.dy = 0;
      if (mx || my) {
        const yaw = clamp(-mx * sens, -0.22, 0.22);
        const myAdj = this.settings.invertY ? -my : my;
        const pitch = clamp(-myAdj * sens, -0.2, 0.2);
        me.q.multiply(_q1.setFromAxisAngle(_axY, yaw));
        me.q.multiply(_q2.setFromAxisAngle(_axX, pitch));
      }
    }
    const K = this.keys;
    let yawRate = 0, pitchRate = 0;
    if (K.has('ArrowLeft')) yawRate += 1.9;
    if (K.has('ArrowRight')) yawRate -= 1.9;
    if (K.has('ArrowUp')) pitchRate += 1.45;
    if (K.has('ArrowDown')) pitchRate -= 1.45;
    if (yawRate) me.q.multiply(_q1.setFromAxisAngle(_axY, yawRate * dt));
    if (pitchRate) me.q.multiply(_q2.setFromAxisAngle(_axX, pitchRate * dt));
    const rollRate = ((K.has('KeyQ') ? 1 : 0) - (K.has('KeyE') ? 1 : 0)) * 2.2;
    if (rollRate) me.q.multiply(_q1.setFromAxisAngle(_axZ, rollRate * dt));
    me.q.normalize();

    const f = (K.has('KeyW') ? 1 : 0) - (K.has('KeyS') ? 1 : 0);
    const s = (K.has('KeyD') ? 1 : 0) - (K.has('KeyA') ? 1 : 0);
    const u = (K.has('Space') ? 1 : 0) - ((K.has('KeyC') || K.has('ControlLeft') || K.has('ControlRight')) ? 1 : 0);
    const boosting = (K.has('ShiftLeft') || K.has('ShiftRight')) && (f !== 0 || s !== 0 || u !== 0) && me.boost > 0.5;
    me.flags = boosting ? 1 : 0;
    if (boosting) me.boost = Math.max(0, me.boost - 30 * dt);
    else me.boost = Math.min(SHIP_MAX_BOOST, me.boost + 19 * dt);

    const { fwd, right, up } = this.shipBasis();
    if (f) me.v.addScaledVector(fwd, (f > 0 ? (boosting ? 168 : 94) : 64) * f * dt);
    if (s) me.v.addScaledVector(right, 76 * s * dt);
    if (u) me.v.addScaledVector(up, 76 * u * dt);
    me.v.multiplyScalar(Math.exp(-1.38 * dt));
    const cap = boosting ? 56 : 40;
    const sp = me.v.length();
    if (sp > cap) me.v.multiplyScalar(cap / sp);

    const move = _v3.copy(me.v).multiplyScalar(dt);
    const dist = move.length();
    if (dist > 1e-6) {
      const steps = Math.max(1, Math.min(6, Math.ceil(dist / 1.0)));
      const sx = move.x / steps, sy = move.y / steps, sz = move.z / steps;
      for (let st = 0; st < steps; st++) {
        if (insideBoxes(this.playerBoxes, me.p.x + sx, me.p.y, me.p.z)) me.p.x += sx; else me.v.x *= -0.05;
        if (insideBoxes(this.playerBoxes, me.p.x, me.p.y + sy, me.p.z)) me.p.y += sy; else me.v.y *= -0.05;
        if (insideBoxes(this.playerBoxes, me.p.x, me.p.y, me.p.z + sz)) me.p.z += sz; else me.v.z *= -0.05;
        if (this.matchMode === 'coop' && this.hostSim && this.hostSim.reactorHp > 0) {
          const dx = me.p.x - REACTOR_POS[0], dy = me.p.y - REACTOR_POS[1], dz = me.p.z - REACTOR_POS[2];
          const d = Math.hypot(dx, dy, dz);
          const keep = 7.6;
          if (d < keep && d > 0.001) {
            const nx = dx / d, ny = dy / d, nz = dz / d;
            const px = REACTOR_POS[0] + nx * keep, py = REACTOR_POS[1] + ny * keep, pz = REACTOR_POS[2] + nz * keep;
            if (insideBoxes(this.playerBoxes, px, py, pz)) {
              me.p.set(px, py, pz);
              const vn = me.v.x * nx + me.v.y * ny + me.v.z * nz;
              if (vn < 0) { me.v.x -= nx * vn * 1.08; me.v.y -= ny * vn * 1.08; me.v.z -= nz * vn * 1.08; }
            }
          }
        }
      }
    }
    const cell = cellAtPoint([me.p.x, me.p.y, me.p.z], this.cells);
    if (cell.id !== this.currentCellId) {
      this.currentCellId = cell.id;
      this.addToast(cell.name.toUpperCase(), 'info');
    }
    if (this.mouse.left) this.firePrimary();
    if (this.mouse.right) this.fireSecondary();
  }

  updateCamera(dt) {
    const me = this.me;
    if (!me) return;
    let targetFov = 78;
    if (me.alive) {
      this.camera.position.copy(me.p);
      const right = _v1.set(1, 0, 0).applyQuaternion(me.q);
      const up = _v2.set(0, 1, 0).applyQuaternion(me.q);
      const sh = this.shake;
      if (sh > 0.004) {
        this.camera.position.addScaledVector(right, Math.sin(this.time * 73) * sh * 0.14);
        this.camera.position.addScaledVector(up, Math.cos(this.time * 61) * sh * 0.14);
      }
      this.camera.quaternion.copy(me.q);
      if (sh > 0.004) {
        this.camera.rotateX(Math.sin(this.time * 45) * sh * 0.009);
        this.camera.rotateY(Math.cos(this.time * 37) * sh * 0.009);
      }
      const boosting = !!(me.flags & 1);
      targetFov = 78 + (boosting ? 7 : 0) + clamp(me.v.length() / 56, 0, 1) * 2.5;
    } else {
      this.camera.position.copy(this.deathPos);
      this.camera.quaternion.copy(this.deathQuat);
      this.camera.rotateZ(Math.sin(this.time * 0.6) * 0.08);
      this.camera.rotateX(Math.sin(this.time * 0.4) * 0.05);
    }
    this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-6 * dt));
    this.camera.updateProjectionMatrix();
  }

  updateMatch(dt, rafNow, now) {
    if (this.screenMode !== 'match') return;
    if (this.pendingJoin) {
      this.updateRemotePlayers(dt, now);
      this.updateBotsVisual(dt);
      this.updateCamera(dt);
      if (now - this.joinRequestedAt > 3800 && this.pendingFallbackHost()) { this.activateFromFallback(now); return; }
      this.helloCooldown -= dt;
      if (this.helloCooldown <= 0) {
        this.helloCooldown = 1.1;
        this.sendHello(false, true);
        if (this.dom.waitingText) this.dom.waitingText.textContent = now - this.joinRequestedAt > 5500 ? 'WAITING FOR HOST — STILL TRYING…' : 'LINKING WITH CREW…';
        if (this.computeHostPid(now) === this.pid && !this.isHost) this.updateHost(now, true);
      }
      this.updateHud(dt, now);
      return;
    }
    if (!this.hostSim || !this.me) return;
    const me = this.me;
    this.elapsed += dt;
    me.fireCd = Math.max(0, me.fireCd - dt);
    me.secondaryCd = Math.max(0, me.secondaryCd - dt);
    me.flareCd = Math.max(0, me.flareCd - dt);
    me.energyDelay = Math.max(0, me.energyDelay - dt);
    if (me.alive && me.energyDelay <= 0 && me.energy < SHIP_MAX_ENERGY) me.energy = Math.min(SHIP_MAX_ENERGY, me.energy + 15 * dt);
    if (me.alive && me.flares < FLARE.max) {
      me.flareCharge += dt;
      if (me.flareCharge >= FLARE.recharge) { me.flares++; me.flareCharge -= FLARE.recharge; }
    }
    this.exitCooldown = Math.max(0, this.exitCooldown - dt);
    if (this.matchActive && !this.ended) this.updateLocalControls(dt, now);
    if (me.alive) me.flags = (me.flags & 1) | (now < me.invulnUntil ? 2 : 0); else me.flags = 0;

    if (this.isHost && this.matchActive && !this.ended) {
      const events = this.hostSim.update(dt, this.buildPlayerViews(), now);
      if (events.length) this.applyHostEvents(events);
      if (this.hostSim.timedOut) { this.hostSim.timedOut = false; this.hostEndMatch('failed', 'MELTDOWN'); }
    }

    this.reactorHp = this.matchMode === 'coop' ? this.hostSim.reactorHp : this.reactorMax;
    this.escapeActive = this.matchMode === 'coop' && this.hostSim.escapeActive;
    this.escapeRemaining = this.hostSim.escapeRemaining;
    if (this.escapeActive && !this.reactorDownHandled) this.handleReactorDown();

    this.updateBotsVisual(dt);
    this.updateRemotePlayers(dt, now);
    this.updatePickups(dt, now);
    this.updateFlares(dt);
    this.updateLocalShots(dt, now);
    this.updateRemoteShots(dt);
    this.updateEnemyShots(dt, now);

    if (this.matchActive && !this.ended && !me.alive && me.respawnAt && now >= me.respawnAt) this.respawnLocal(now);

    if (this.matchActive && !this.ended && this.matchMode === 'coop' && me.alive && this.hostSim.reactorHp <= 0 && this.hostSim.escapeActive) {
      const dx = me.p.x - EXIT_POS[0], dy = me.p.y - EXIT_POS[1], dz = me.p.z - EXIT_POS[2];
      if (dx * dx + dy * dy + dz * dz < EXIT_RADIUS * EXIT_RADIUS && this.exitCooldown <= 0) {
        this.exitCooldown = 0.65;
        if (this.isHost) this.hostEndMatch('complete', this.pid);
        else this.outEvents.push(['exit', this.pid]);
      }
    }

    this.updateCamera(dt);

    if (this.matchActive && !this.ended) {
      this.helloCooldown -= dt;
      if (this.helloCooldown <= 0) { this.helloCooldown = 3.6; this.sendHello(true, false); }
      this.netAcc += dt;
      if (this.netAcc >= NET_TICK) { this.netAcc = 0; this.sendBatch(); }
    }
    if (this.bannerUntil && now > this.bannerUntil) { this.setVisible('big-banner', false); this.bannerUntil = 0; }
    this.damageFlash *= Math.exp(-2.6 * dt);
    this.shake *= Math.exp(-4.4 * dt);
    this.alarmPulse += dt;
    this.updateHud(dt, now);
  }

  // -------------------------------------------------------------------------
  // HUD, radar and tactical map
  // -------------------------------------------------------------------------
  updateHud(dt, now) {
    const dom = this.dom;
    if (this.screenMode !== 'match' || this.pendingJoin || !this.me) {
      if (this.pendingJoin) {
        this.setVisible('lock-prompt', false);
        this.setVisible('respawn-overlay', false);
        dom.mapOverlay?.classList.add('hidden');
      }
      return;
    }
    const me = this.me;
    const ended = this.ended;
    const active = this.matchActive && !ended;

    if (dom.damageVignette) dom.damageVignette.style.opacity = String(clamp(this.damageFlash * 0.72, 0, 1));
    const alarm = this.escapeActive && !ended;
    if (dom.hud) dom.hud.classList.toggle('alarm-on', alarm);
    if (dom.alarmVignette) dom.alarmVignette.style.opacity = alarm ? String(0.3 + 0.18 * Math.sin(this.alarmPulse * 6)) : '0';
    if (dom.hitmarker) {
      const hit = now < this.hitMarkerUntil;
      const kill = now < this.killMarkerUntil;
      dom.hitmarker.style.opacity = hit ? '1' : '0';
      dom.hitmarker.classList.toggle('kill', kill);
    }
    if (dom.crosshair) dom.crosshair.classList.toggle('dim', !me.alive || ended);
    this.setVisible('lock-prompt', active && !this.locked && !this.chatOpen);
    if (!me.alive && active) {
      this.setVisible('respawn-overlay', true);
      if (dom.respawnCount) dom.respawnCount.textContent = String(Math.max(0, Math.ceil((me.respawnAt - now) / 1000)));
      if (dom.respawnBy) dom.respawnBy.textContent = this.matchMode === 'anarchy' ? 'REDEPLOYING AT A CLEAR BAY' : 'REBUILDING AT THE LANDING BAY';
    } else this.setVisible('respawn-overlay', false);

    const mapVisible = active && (this.mapHeld || this.mapOpen);
    if (dom.mapOverlay) dom.mapOverlay.classList.toggle('hidden', !mapVisible);
    this.mapAcc += dt;
    if (mapVisible && this.mapAcc >= 0.09) { this.mapAcc = 0; this.drawMatchMap(); }

    this.radarAcc += dt;
    if (this.radarAcc >= 0.055) { this.radarAcc = 0; this.drawMatchRadar(); }

    this.hudAcc += dt;
    if (this.hudAcc < 0.075) return;
    this.hudAcc = 0;

    let objTitle = '', objText = '', targetPos = null, targetLabel = '', objColor = '#ffe066';
    if (this.matchMode === 'coop') {
      if (this.reactorHp > 0) {
        targetPos = REACTOR_POS; targetLabel = 'REACTOR'; objColor = '#ff6a75';
        objTitle = 'PRIMARY OBJECTIVE'; objText = 'Destroy the reactor core';
      } else {
        targetPos = EXIT_POS; targetLabel = 'EXIT'; objColor = '#9dff7a';
        objTitle = this.escapeActive ? 'EMERGENCY' : 'REACTOR DOWN';
        objText = this.escapeActive ? 'Escape to the Landing Bay' : 'Reach the Landing Bay exit pad';
      }
    } else {
      objTitle = 'ANARCHY'; objText = `First pilot to ${KILL_LIMIT} kills wins`;
      let nearest = null, nd = Infinity;
      for (const pl of this.players.values()) {
        if (!pl.online || !pl.alive || !pl.joined) continue;
        const d = pl.pos.distanceToSquared(me.p);
        if (d < nd) { nd = d; nearest = pl; }
      }
      if (nearest) { targetPos = [nearest.pos.x, nearest.pos.y, nearest.pos.z]; targetLabel = 'HOSTILE'; objColor = '#ff6a75'; }
    }
    if (dom.hudObjectiveTitle) dom.hudObjectiveTitle.textContent = objTitle;
    if (dom.hudObjectiveText) dom.hudObjectiveText.textContent = objText;
    if (dom.objectiveLabel) { dom.objectiveLabel.textContent = targetLabel; dom.objectiveLabel.style.color = objColor; }
    let arrowAngle = 0, dist = 0, hasTarget = false;
    if (targetPos && me.alive) {
      _v1.set(targetPos[0] - me.p.x, targetPos[1] - me.p.y, targetPos[2] - me.p.z);
      dist = _v1.length();
      _v1.applyQuaternion(_q1.copy(me.q).invert());
      arrowAngle = Math.atan2(_v1.x, -_v1.z);
      hasTarget = true;
    }
    if (dom.objectiveArrow) {
      dom.objectiveArrow.style.transform = `rotate(${arrowAngle}rad)`;
      dom.objectiveArrow.style.color = objColor;
    }
    if (dom.objectiveArrowWrap) dom.objectiveArrowWrap.classList.toggle('no-target', !hasTarget);
    if (dom.objectiveDist) dom.objectiveDist.textContent = hasTarget ? `${Math.round(dist)}m` : '—';

    const showReactor = this.matchMode === 'coop';
    if (dom.reactorPanel) dom.reactorPanel.classList.toggle('hidden', !showReactor);
    if (showReactor) {
      const frac = clamp(this.reactorHp / Math.max(1, this.reactorMax), 0, 1);
      if (dom.reactorFill) {
        dom.reactorFill.style.width = `${(frac * 100).toFixed(1)}%`;
        dom.reactorFill.classList.toggle('empty', frac <= 0);
      }
      if (dom.reactorValue) dom.reactorValue.textContent = this.reactorHp > 0 ? `${Math.ceil(this.reactorHp)} / ${this.reactorMax}` : 'OFFLINE';
    }
    const showTimer = showReactor && this.escapeActive;
    if (dom.escapeTimer) dom.escapeTimer.classList.toggle('hidden', !showTimer);
    if (showTimer) {
      const secs = Math.max(0, Math.ceil(this.escapeRemaining));
      if (dom.timerValue) dom.timerValue.textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      dom.escapeTimer.classList.toggle('urgent', secs <= 20);
    }

    if (dom.shieldFill) dom.shieldFill.style.width = `${clamp(me.shield, 0, 100)}%`;
    if (dom.energyFill) dom.energyFill.style.width = `${clamp(me.energy, 0, 100)}%`;
    if (dom.boostFill) dom.boostFill.style.width = `${clamp(me.boost, 0, 100)}%`;
    if (dom.shieldValue) dom.shieldValue.textContent = String(Math.round(me.shield));
    if (dom.energyValue) dom.energyValue.textContent = String(Math.round(me.energy));
    if (dom.boostValue) dom.boostValue.textContent = String(Math.round(me.boost));
    if (dom.shieldFill) dom.shieldFill.classList.toggle('low', me.shield < 30);

    const pSpec = WEAPONS[me.weapon];
    const sSpec = WEAPONS[3 + me.secondary];
    if (dom.primaryName) dom.primaryName.textContent = pSpec.name;
    if (dom.secondaryName) dom.secondaryName.textContent = sSpec.name;
    if (dom.ammoValue) dom.ammoValue.textContent = String(me.ammo[me.secondary]);
    if (dom.ammoLabel) dom.ammoLabel.textContent = sSpec.short;
    if (dom.flareValue) dom.flareValue.textContent = String(me.flares);
    dom.primarySlots?.querySelectorAll('[data-w]').forEach((el) => el.classList.toggle('active', +el.dataset.w === me.weapon));
    dom.secondarySlots?.querySelectorAll('[data-w]').forEach((el) => el.classList.toggle('active', +el.dataset.w === me.secondary));

    if (dom.hudSpeed) dom.hudSpeed.textContent = `${String(Math.round(me.v.length() * 12)).padStart(3, '0')} KPH`;
    if (dom.hudClock) {
      const t = Math.max(0, Math.floor(this.elapsed));
      dom.hudClock.textContent = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
    }
    if (dom.hudRoomName) dom.hudRoomName.textContent = (this.cellMap?.[this.currentCellId]?.name || 'MINE').toUpperCase();

    this.boardAcc += 0.075;
    if (this.boardAcc >= 0.3) { this.boardAcc = 0; this.updateBoard(); }
  }

  updateBoard() {
    const root = this.dom.hudPilots;
    if (!root) return;
    const entries = this.boardEntries(false).slice(0, 8);
    if (this.dom.hudBoardTitle) this.dom.hudBoardTitle.textContent = this.matchMode === 'anarchy' ? `ANARCHY — ${KILL_LIMIT} KILLS` : 'CREW SCORE';
    root.replaceChildren();
    for (const e of entries) {
      const row = document.createElement('div');
      row.className = `pilot-row${e.self ? ' self' : ''}${e.online ? '' : ' offline'}`;
      row.style.setProperty('--c', e.color);
      const dot = document.createElement('span'); dot.className = 'pilot-dot';
      const nm = document.createElement('span'); nm.className = 'pilot-name'; nm.textContent = e.self ? `${e.name} (YOU)` : e.name;
      const val = document.createElement('span'); val.className = 'pilot-val';
      val.textContent = this.matchMode === 'anarchy' ? `${e.kills} K` : String(Math.round(e.score)).padStart(5, '0');
      const sub = document.createElement('span'); sub.className = 'pilot-sub';
      sub.textContent = `${e.kills}K · ${e.deaths}D`;
      row.append(dot, nm, val, sub);
      root.append(row);
    }
  }

  drawMatchRadar() {
    const canvas = this.dom.radar;
    if (!canvas || !this.me || !this.hostSim) return;
    const me = this.me;
    const inv = _q1.copy(me.q).invert();
    const blips = [];
    const add = (pos, color, kind, big = false) => {
      _v1.set(pos[0] - me.p.x, pos[1] - me.p.y, pos[2] - me.p.z);
      if (_v1.lengthSq() > 125 * 125) return;
      _v1.applyQuaternion(inv);
      blips.push({ rx: _v1.x, ry: -_v1.z, color, kind, big });
    };
    if (this.matchMode === 'coop') {
      for (const h of this.botRender) {
        if (!h) continue;
        const b = this.hostSim.bots[h.id];
        if (!b || !b.alive) continue;
        const bt = BOT_TYPES[h.kind] || { color: 0xff5a45 };
        add([h.pos.x, h.pos.y, h.pos.z], cssColor(bt.color), 'enemy', h.kind === 'bomber' || h.kind === 'warden');
      }
      if (this.hostSim.reactorHp > 0) add(REACTOR_POS, '#ff5a65', 'objective', true);
      else if (this.hostSim.escapeActive) add(EXIT_POS, '#9dff7a', 'objective', true);
    }
    for (const pl of this.players.values()) {
      if (!pl.joined || !pl.online || !pl.alive) continue;
      add([pl.pos.x, pl.pos.y, pl.pos.z], this.matchMode === 'anarchy' ? '#ff6a75' : '#58e9ff', 'ally');
    }
    for (let i = 0; i < this.world.pickups.length; i++) {
      const st = this.pickupState[i];
      if (!st || !st.active) continue;
      const p = this.world.pickups[i];
      add(p.pos, p.type === 'shield' ? '#58f0d5' : p.type === 'energy' ? '#ffe066' : '#ff9a4d', 'pickup');
    }
    drawRadar(canvas, blips, this.time, 0.5 + 0.5 * Math.sin(this.time * 5));
  }

  drawMatchMap() {
    const canvas = this.dom.mapCanvas;
    if (!canvas || !this.me || !this.world) return;
    const me = this.me;
    const fwd = _v1.set(0, 0, -1).applyQuaternion(me.q);
    const bots = this.matchMode === 'coop' ? this.hostSim.bots.map((b, i) => ({
      alive: b.alive, pos: b.pos, cell: this.world.bots[i]?.cell || 'hall', big: b.kind === 'bomber' || b.kind === 'warden',
    })) : [];
    const players = [];
    for (const pl of this.players.values()) {
      if (!pl.joined) continue;
      const p = [pl.pos.x, pl.pos.y, pl.pos.z];
      players.push({ pos: p, cell: cellAtPoint(p, this.cells).id, color: this.matchMode === 'anarchy' ? '#ff6a75' : pl.color, online: pl.online, alive: !!pl.alive });
    }
    const pickups = this.world.pickups.map((p, i) => ({ ...p, active: !!this.pickupState[i]?.active }));
    let target = null;
    if (this.matchMode === 'coop') {
      target = this.hostSim.reactorHp > 0 ? { cell: 'reactor', pos: REACTOR_POS } : { cell: 'bay', pos: EXIT_POS };
    }
    drawMap(canvas, {
      cells: this.cells,
      self: { pos: [me.p.x, me.p.y, me.p.z], cell: cellAtPoint([me.p.x, me.p.y, me.p.z], this.cells).id, fwd: [fwd.x, fwd.y, fwd.z] },
      bots, players, pickups, mode: this.matchMode,
      reactorAlive: this.hostSim.reactorHp > 0, exitUnlocked: this.matchMode === 'coop' && this.hostSim.reactorHp <= 0 && this.hostSim.escapeActive, target,
    });
  }
}
