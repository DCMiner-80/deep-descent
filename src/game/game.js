// Core browser game: renderer, local flight, weapons, multiplayer sync and HUD.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import {
  MODES, DIFFICULTIES, WEAPONS, BOT_TYPES, PLAYER_COLORS, FLARE, SHIP_MAX_SHIELD, SHIP_MAX_ENERGY,
  SHIP_MAX_BOOST, KILL_LIMIT, ESCAPE_SECONDS, POWERUP_TYPES, TEAM_COLORS, TEAM_NAMES, TEAM_SHORT,
  MODIFIERS, MAX_WINGMEN, REPLAY_SAMPLE_MS, REPLAY_MAX_CHARS,
  PRIMARY_WEAPONS, SECONDARY_WEAPONS, isSecondaryWeapon, isHomingWeapon, isHeavyWeapon,
  primarySlot, secondarySlot, secondaryWeaponAt, SURVIVAL,
} from '../shared/config.js';
import {
  createWorld, makeCollisionBoxes, insideBoxes, cellAtPoint, cellPathToWaypoints, findCellPath,
  segmentInsideCells, segmentDistanceSq, PLAYER_RADIUS, REACTOR_POS, REACTOR_RADIUS,
  EXIT_RADIUS, LIGHT_COLORS, MAP_IDS, spawnPointForMatch,
} from './level.js';
import {
  buildMine, createShip, createBotVisual, createReactor, updateReactorVisual, createExitPad,
  createPickupVisual, updatePickupVisual, createDustField, disposeObject, makeGlowSprite, cssColor,
  createRelayVisual, createIntelVisual,
} from './models.js';
import { Effects } from './effects.js';
import { t } from '../client/i18n.js';
import { HostSim } from './host.js';
import { GameAudio } from './audio.js';
import { normalizeUpgrades, carriedShield, shieldFraction } from './carry.js';
import { drawRadar, drawMap, drawThreats } from './hud.js';
import {
  SHIP_CLASSES, LOADOUTS, COSMETICS, cosmeticById, resolveSelection, cleanChat, normalizeKeybinds,
  DEFAULT_KEYBINDS, KEY_ACTION_IDS, OBJECTIVE_IDS, BLACKBOX_RADIUS, PALETTES, MAX_LEVEL,
  normalizeModifier, REPLAY_MAX_EVENTS, REPLAY_MAX_SAMPLES,
  UPGRADES, UPGRADE_IDS, rollUpgrades, MAX_WEAPON_LEVEL, WEAPON_LEVEL_THRESHOLDS,
  weaponLevelForXp, weaponLevelMult, weaponRateMult, INTEL, BOT_PILOT_ROSTER, BOT_PILOT_SKILLS, keyLabel,
} from '../shared/features.js';
import {
  ULTIMATES, ultimateFor, ultChargeForDamage, ultChargeForKill, ultChargeAdd,
  EVOLUTION_LEVEL, evolutionFor, isEvolvedWeapon, evolvedWeapon, weaponDisplayName,
  FINISHER, RAID, LEVIATHAN, SUDDEN_DEATH, HEIST, isHeistObjective,
  MINE_EVENTS, mineEventById, caveInImpacts, eventFlightTuning, eventHazardTuning,
  PROPS, musicIntensityFor,
} from '../shared/epic.js';
import * as ModelKit from './models.js';
import { ghostSampleAt } from './ghost.js';
import {
  RAIL_WEAPON, RAIL_DAMAGE_MULT, RAIL_RATE_MULT,
  modifierPrimaryWeapons, lowGravityTuning, botFireTuning,
} from './modifiers.js';
import { ClipRecorder, clipSupported } from '../client/clip.js';

const TAU = Math.PI * 2;
const NET_TICK = 0.1;
const REJOIN_SETTLE_MS = 1600;
const AUTO_PERF_WINDOW_MS = 2000;
const AUTO_PERF_WARMUP_MS = 1200;
const AUTO_PERF_MIN_FPS = 28;
const AUTO_PERF_SEVERE_FPS = 22;
const AUTO_PERF_FLOOR = 0.5;
const SHADOW_LIGHT_INTENSITY = 130;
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
// Events only the host simulation emits. A guest may never spoof them; they are accepted only
// from the local host path or the current host's connection.
const HOST_ONLY_EVENTS = new Set([
  'r_hit', 'r_kill', 'r_spawn', 'reactor_sealed', 'blackbox', 'drill_done', 'boss_phase', 'boss_down',
  'boss_awake', 'reactor_down', 'escaped', 'relay_hit', 'relay_down', 'wave_start', 'wave_clear',
  'survival_win', 'bot_boom', 'intel', 'prop_hit', 'prop_down', 'core_take', 'core_drop', 'core_done',
  'mine_event', 'mine_event_end',
]);
// Remote ultimate validation: per-kind cooldown and how far the reported point may be from the sender.
const ULT_REMOTE_COOLDOWN_MS = { dash: 3000, aegis: 10000, quake: 6000 };
const ULT_REMOTE_MAX_DIST = 15;
// Guest prop-hit requests: range, damage clamp and a small per-sender flood limit.
const PROP_HIT_RANGE = 90;
const PROP_HIT_MAX_DMG = 120;
const PROP_HIT_MAX_PER_SEC = 8;
const _mat4 = new THREE.Matrix4();

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const byId = (id) => document.getElementById(id);
const REVIVE_RANGE = 17;
const REVIVE_CHECK_RANGE = 26; // latency allowance for the reviver's last known position

function loadSettings() {
  const defaults = {
    sensitivity: 1, invertY: false, volume: 0.65, musicVolume: 0.5, muted: false, fov: 78, flightAssist: false,
    keybinds: { ...DEFAULT_KEYBINDS }, palette: 'default', hudScale: 1, visualAlerts: true,
    renderScale: 1, bloom: true, effectsQuality: 'high', touchMode: 'auto', autoQuality: true,
    screenShake: true, textSize: 'normal',
  };
  try {
    const raw = JSON.parse(localStorage.getItem('dd_settings') || '{}');
    return {
      sensitivity: clamp(Number(raw.sensitivity) || 1, 0.3, 2.5),
      invertY: !!raw.invertY,
      volume: clamp(Number.isFinite(Number(raw.volume)) ? Number(raw.volume) : 0.65, 0, 1),
      musicVolume: clamp(Number.isFinite(Number(raw.musicVolume)) ? Number(raw.musicVolume) : 0.5, 0, 1),
      muted: !!raw.muted,
      fov: clamp(Number.isFinite(Number(raw.fov)) ? Number(raw.fov) : 78, 60, 110),
      flightAssist: !!raw.flightAssist,
      keybinds: normalizeKeybinds(raw.keybinds),
      palette: PALETTES.includes(raw.palette) ? raw.palette : 'default',
      hudScale: clamp(Number.isFinite(Number(raw.hudScale)) ? Number(raw.hudScale) : 1, 0.8, 1.3),
      visualAlerts: raw.visualAlerts !== false,
      renderScale: clamp(Number.isFinite(Number(raw.renderScale)) ? Number(raw.renderScale) : 1, 0.5, 1),
      bloom: raw.bloom !== false,
      effectsQuality: raw.effectsQuality === 'low' ? 'low' : 'high',
      touchMode: ['auto', 'on', 'off'].includes(raw.touchMode) ? raw.touchMode : 'auto',
      autoQuality: raw.autoQuality !== false,
      screenShake: raw.screenShake !== false,
      textSize: raw.textSize === 'large' ? 'large' : 'normal',
    };
  } catch { return defaults; }
}

function teamKills(game, team) {
  if (!game) return 0;
  let total = 0;
  for (const pid of [game.pid, ...game.players.keys()]) {
    if (pid && game.teamOf(pid) === team) total += game.ensureScore(pid).kills || 0;
  }
  return total;
}

function ksCheck(game, killerPid) {
  if (!game || !killerPid) return false;
  const limit = game.world?.killLimit || KILL_LIMIT;
  if (game.matchMode === 'anarchy') return game.ensureScore(killerPid).kills >= limit;
  if (game.matchMode === 'team') return teamKills(game, game.teamOf(killerPid)) >= limit;
  return false;
}

const RADIO_LINES = {
  attack: 'ATTACK THE TARGET!', defend: 'DEFEND THE OBJECTIVE!', help: 'NEED BACKUP!',
  nice: 'NICE SHOT!', revive: 'REVIVE ME!', exit: 'HEAD FOR THE EXIT!',
};

// Epic expansion helpers kept at module scope: prototype tests call Game methods with
// small fake instances that only carry the fields those methods need.
function ultimateOf(game) { return ultimateFor(game?.identity?.shipClass || 'vanguard'); }
function ultKeyOf(game) {
  const code = game?.settings?.keybinds?.ultimate || 'KeyB';
  try { return keyLabel(code); } catch { return 'B'; }
}
function grantUltCharge(game, gain) {
  const me = game && game.me;
  if (!me || !game.matchActive || game.ended) return;
  const u = ultimateOf(game);
  const max = u.chargeMax || 100;
  const before = Number(me.ultCharge) || 0;
  const next = ultChargeAdd(before, gain, max);
  me.ultCharge = next;
  if (next >= max && before < max && !game.ultReadyNotified) {
    game.ultReadyNotified = true;
    game.addToast?.(`${u.name.toUpperCase()} READY — PRESS [${ultKeyOf(game)}]`, 'good');
    game.addFeed?.(`${u.name.toUpperCase()} READY`, 'self');
    try { game.audio?.upgradeReady?.(); } catch { /* audio is optional */ }
  }
}

export class Game {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.opts = opts;
    this.settings = loadSettings();
    this.audio = new GameAudio();
    this.audio.setVolume(this.settings.volume);
    this.audio.setMusicVolume(this.settings.musicVolume);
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
    this.team = 0;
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

    // 3D spectate (read-only viewer)
    this.spectating = false;
    this.spectateLive = false;
    this.spectateWaiting = false;
    this.spectateOver = false;
    this.spectateEndedLabel = '';
    this.spectateTarget = '';
    this.spectateSnap = true;
    this.spectateInfo = null;
    this.spectateHudAcc = 0;

    // input
    this.keys = new Set();
    this.locked = false;
    this.chatOpen = false;
    this.mapOpen = false;
    this.mapHeld = false;
    this.mouse = { left: false, right: false, dx: 0, dy: 0 };
    this.wheelAt = 0;
    this.touch = { active: false, lookDx: 0, lookDy: 0, moveX: 0, moveY: 0, vertical: 0, roll: 0, boost: false, fire: false, secondary: false };
    this.touchEnabled = false;
    this.identity = resolveSelection({}, MAX_LEVEL);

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
    this.replayRecorder = null;
    this.helloCooldown = 0;
    this.syncRetryAt = 0;
    this.socketLost = false;
    this.rejoinHoldUntil = 0;
    this.rejoinTimer = null;
    this.autoPerf = { factor: 1, bloomOff: false, effectsLow: false, winStart: 0, frames: 0, lowWindows: 0, warmUntil: 0, announced: false };
    this.currentCellId = 'bay';
    this.lastFeed = [];
    this.bannerUntil = 0;
    this.pings = [];
    this.extracted = false;
    this.buffs = { quadUntil: 0, hasteUntil: 0 };
    this.reviveCooldown = 0;
    this.relayVisuals = [];
    this.padPrev = { b: false, x: false, y: false, a: false };
    this.hazardVisuals = [];
    this.blackboxVisual = null;
    this.drillVisual = null;
    this.intelVisual = null;
    this.threatDirs = [];
    this.missileWarn = null;
    this.nextLockBeepAt = 0;
    this.upgrades = {};
    this.upgradeQueue = [];
    this.upgradeOptions = [];
    this.upgradeOpen = false;
    this.upgradePicksOffered = 0;
    this.weaponLevels = {};
    this.weaponXp = {};
    this.weaponLevelFlash = null;
    this.lastIntelReqAt = 0;
    this.hazardTick = 0;
    this.nextHazardToastAt = 0;
    this.lastBlackboxReqAt = 0;
    this.lastSealedToastAt = 0;
    this.serverSyncAcc = 0;
    this.offline = false;
    this.offlineBots = [];
    this.botNames = ['Rook', 'Vega', 'Nyx', 'Talon', 'Kestrel', 'Mako'];
    // Daily rival ghost (offline daily runs only) and the rolling clip recorder.
    this.ghost = null;
    this.clipRecorder = null;
    this.clipMatchStarted = false;
    this.clipSupported = clipSupported();
    this._snapshotCells = null;
    // Epic expansion runtime: finisher cam, mine events, destructible props, Core Heist and raid state.
    this.finisherUntil = 0;
    this.finisherTitle = '';
    this.finisherTimer = null;
    this.finisherPending = false;
    this.mineEvent = null;
    this.mineEventTimer = null;
    this.caveInTimers = [];
    this.musicAcc = 0;
    this.musicIntensity = -1;
    this.lastHitByEnemyAt = -99999;
    this.emAcc = 0;
    this.calloutMarks = {};
    this.bossPhase = 0;
    this.raidAwake = false;
    this.propVisuals = new Map();
    this.propState = new Map();
    this.coreVisual = null;
    this.coreState = 'sealed';
    this.coreCarrier = '';
    this.corePos = null;
    this.ultReadyNotified = false;
    this.nextUltDenyAt = 0;
    this.weaponEvolvedFlash = null;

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

    this.applyAccessibility();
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
      // Shadows are optional: applyGraphics() turns them on only for the Quality preset.
      this.renderer.shadowMap.enabled = false;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;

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
      // One cheap spot light above the camera casts ship and robot shadows on the mine walls.
      // It stays off (and costs nothing) unless the Quality preset enables shadows in applyGraphics().
      this.shadowsOn = false;
      this.shadowLight = new THREE.SpotLight(0xcfe9ff, 0, 62, 0.72, 0.65, 1.4);
      this.shadowLight.castShadow = false;
      this.shadowLight.visible = false;
      this.shadowLight.shadow.mapSize.set(1024, 1024);
      this.shadowLight.shadow.camera.near = 1.5;
      this.shadowLight.shadow.camera.far = 72;
      this.shadowLight.shadow.bias = -0.0008;
      this.shadowLight.shadow.normalBias = 0.06;
      this.scene.add(this.shadowLight);
      this.scene.add(this.shadowLight.target);

      this.dust = createDustField(650);
      this.scene.add(this.dust);
      this.effects = new Effects(this.scene);
      this.heroShip = createShip('#42f5e6');
      this.heroShip.scale.setScalar(1.25);
      this.heroShip.visible = false;
      this.heroShip.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      this.scene.add(this.heroShip);
      this.accents = [];
      this.hasWebGL = true;
      this.applyGraphics();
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
    this.applyGraphics();
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloomPass.setSize(w, h);
  }

  // Accessibility: colourblind palettes, HUD scale and visual alert cues.
  applyAccessibility() {
    const s = this.settings || {};
    const root = document.documentElement;
    if (root) {
      root.dataset.palette = PALETTES.includes(s.palette) ? s.palette : 'default';
      root.style.setProperty('--hud-scale', String(clamp(Number(s.hudScale) || 1, 0.8, 1.3)));
    }
    this.dom.hud?.classList.toggle('visual-alerts', s.visualAlerts !== false);
    if (typeof document !== 'undefined' && document.body) document.body.classList.toggle('text-large', s.textSize === 'large');
  }

  // Effective render scale: saved setting times the session-only auto performance step-down.
  effectiveRenderScale() {
    const base = clamp(Number(this.settings.renderScale) || 1, 0.5, 1);
    const factor = this.autoPerf ? clamp(Number(this.autoPerf.factor) || 1, 0.5, 1) : 1;
    return clamp(base * factor, AUTO_PERF_FLOOR, 1);
  }

  // Graphics options: render scale, bloom toggle and effects density.
  applyGraphics() {
    if (!this.renderer) return;
    const s = this.settings || {};
    const auto = this.autoPerf || {};
    const scale = this.effectiveRenderScale();
    const pr = Math.max(0.5, Math.min(window.devicePixelRatio || 1, 1.5) * scale);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(window.innerWidth, Math.max(1, window.innerHeight), false);
    if (this.bloomPass) this.bloomPass.enabled = this.settings.bloom !== false && !auto.bloomOff;
    const lowFx = this.settings.effectsQuality === 'low' || !!auto.effectsLow;
    this.effects?.setQuality?.(lowFx ? 0.4 : 1);
    // Real-time shadows only on the Quality preset. Low effects quality, Performance mode and any
    // auto-performance step-down keep them off, so weaker machines never pay for the extra pass.
    const shadowsOn = s.effectsQuality === 'high' && !lowFx && !(Number(auto.factor) < 0.999);
    this.applyShadows(shadowsOn);
  }

  // Turn the shadow-casting light and shadow map on or off without rebuilding lights.
  applyShadows(on) {
    const want = !!on && !!this.renderer && !!this.shadowLight;
    if (this.shadowsOn === want) return;
    this.shadowsOn = want;
    if (this.renderer?.shadowMap) {
      this.renderer.shadowMap.enabled = want;
      this.renderer.shadowMap.needsUpdate = true;
    }
    const sl = this.shadowLight;
    if (!sl) return;
    sl.castShadow = want;
    sl.visible = want;
    sl.intensity = want ? SHADOW_LIGHT_INTENSITY : 0;
    if (!want && sl.shadow) {
      // Free the shadow map while shadows are off; the renderer builds a new one when they return.
      try {
        if (sl.shadow.map && sl.shadow.map.dispose) sl.shadow.map.dispose();
        sl.shadow.map = null;
        if (typeof sl.shadow.dispose === 'function') sl.shadow.dispose();
      } catch { /* shadow cleanup is optional */ }
    }
  }

  // Keep the shadow spot just above and behind the camera, aimed where the pilot is looking.
  updateShadowLight() {
    const sl = this.shadowLight;
    if (!sl || !this.shadowsOn || !this.camera) return;
    this.camera.getWorldDirection(_v1);
    const o = this.camera.position;
    sl.position.set(o.x - _v1.x * 0.6, o.y + 5.0, o.z - _v1.z * 0.6);
    sl.target.position.set(o.x + _v1.x * 34, o.y + _v1.y * 34 - 1.6, o.z + _v1.z * 34);
    sl.target.updateMatrixWorld();
  }

  // Point the 3D audio listener along the camera so world sounds pan and fade with distance.
  updateAudioListener() {
    if (!this.audio || !this.camera) return;
    this.camera.getWorldDirection(_v1);
    _v2.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
    this.audio.setListener(
      this.camera.position.x, this.camera.position.y, this.camera.position.z,
      _v1.x, _v1.y, _v1.z, _v2.x, _v2.y, _v2.z,
    );
  }

  // Auto performance: step quality down when a live match runs slow. Saved settings never change.
  resetAutoPerf(warm = true) {
    const q = this.autoPerf;
    if (!q) return;
    q.factor = 1; q.bloomOff = false; q.effectsLow = false; q.lowWindows = 0;
    q.winStart = 0; q.frames = 0; q.announced = false;
    q.warmUntil = warm ? performance.now() + AUTO_PERF_WARMUP_MS : 0;
    if (this.renderer) this.applyGraphics();
  }

  trackAutoPerf(now) {
    const q = this.autoPerf;
    if (!q) return;
    const live = this.settings.autoQuality !== false && this.screenMode === 'match' && this.matchActive && !this.ended;
    const visible = !document.hidden && document.visibilityState !== 'hidden';
    if (!live || !visible || now < q.warmUntil) { q.winStart = 0; q.frames = 0; return; }
    if (!q.winStart) { q.winStart = now; q.frames = 0; return; }
    q.frames++;
    const span = now - q.winStart;
    if (span < AUTO_PERF_WINDOW_MS) return;
    const fps = (q.frames * 1000) / span;
    q.winStart = now; q.frames = 0;
    if (span > AUTO_PERF_WINDOW_MS * 2.5) { q.lowWindows = 0; return; } // suspend / tab switch gap
    if (fps >= AUTO_PERF_MIN_FPS) { q.lowWindows = 0; return; }
    q.lowWindows++;
    if (q.lowWindows >= 2 || fps < AUTO_PERF_SEVERE_FPS) this.stepDownAutoPerf(fps, now);
  }

  stepDownAutoPerf(fps, now) {
    const q = this.autoPerf, s = this.settings;
    if (!q || s.autoQuality === false) return;
    const base = clamp(Number(s.renderScale) || 1, 0.5, 1);
    const cur = this.effectiveRenderScale();
    const next = Math.max(AUTO_PERF_FLOOR, Math.round(cur * 9) / 10);
    let changed = false;
    if (next < cur - 0.001) { q.factor = clamp(next / base, 0.5, 1); changed = true; }
    const severe = fps < AUTO_PERF_SEVERE_FPS || next <= AUTO_PERF_FLOOR;
    if (severe && !q.bloomOff && s.bloom !== false) { q.bloomOff = true; changed = true; }
    if ((severe || q.bloomOff) && !q.effectsLow && s.effectsQuality !== 'low') { q.effectsLow = true; changed = true; }
    q.lowWindows = 0; q.winStart = 0; q.frames = 0; q.warmUntil = now + AUTO_PERF_WARMUP_MS;
    if (!changed) return;
    this.applyGraphics();
    if (!q.announced) {
      q.announced = true;
      this.addToast(t('game.toast.autoPerf', { pct: Math.round(this.effectiveRenderScale() * 100) }), 'info');
    }
  }

  identityClass() { return SHIP_CLASSES[this.identity?.shipClass] || SHIP_CLASSES.vanguard; }
  loadoutDef() { return LOADOUTS[this.identity?.loadout] || LOADOUTS.skirmisher; }
  // Co-op, Survival and Leviathan Raid are player-versus-environment modes.
  isPve() { return this.matchMode === 'coop' || this.matchMode === 'survival' || this.matchMode === 'raid'; }
  isPvp() { return this.matchMode === 'anarchy' || this.matchMode === 'team'; }
  // Shield cap for this match. Thin Shields lowers it from 100 to 55 for every pilot.
  maxShield() { return (this.world?.maxShield || SHIP_MAX_SHIELD) + 25 * this.upgradeCount('shield'); }

  // ---------------------------------------------------------------------------
  // In-run weapon levels and upgrade cards
  // ---------------------------------------------------------------------------
  upgradeCount(id) { return Math.max(0, Math.floor(Number(this.upgrades?.[id]) || 0)); }
  weaponLevel(w) { return clamp(Math.floor(Number(this.weaponLevels?.[w]) || 1), 1, MAX_WEAPON_LEVEL); }
  weaponDamageMult(w) { return weaponLevelMult(this.weaponLevel(w)) * (1 + 0.18 * this.upgradeCount('damage')); }
  weaponCooldownMult(w) { return weaponRateMult(this.weaponLevel(w)) * (1 + 0.12 * this.upgradeCount('firerate')); }
  weaponEnergyMult() { return 1 - 0.2 * Math.min(3, this.upgradeCount('energy')); }
  ammoCap(w) { return Math.max(1, Math.floor(Number(WEAPONS[w]?.ammoMax) || 1) + this.upgradeCount('ammo')); }
  flightSpeedMult() { return 1 + 0.1 * this.upgradeCount('speed'); }

  // Dealing damage with a weapon raises its level in this match (max level 5).
  addWeaponXp(w, dmg) {
    const spec = WEAPONS[w];
    const amount = Number(dmg) || 0;
    if (!spec || amount <= 0 || !this.matchActive || this.ended) return;
    const xp = (this.weaponXp[w] || 0) + amount;
    this.weaponXp[w] = xp;
    const cur = this.weaponLevel(w);
    const next = Math.min(MAX_WEAPON_LEVEL, Math.max(cur, weaponLevelForXp(xp)));
    if (next <= cur) return;
    this.weaponLevels[w] = next;
    this.weaponLevelFlash = { w, until: performance.now() + 1400 };
    this.addToast(t('game.toast.weaponUpgraded', { name: spec.name.toUpperCase(), lv: next }), 'good');
    this.addFeed(`${spec.name.toUpperCase()} LV ${next} — DAMAGE +${Math.round((weaponLevelMult(next) - 1) * 100)}%`, 'self');
    this.audio.levelUp?.();
    if (next >= EVOLUTION_LEVEL && cur < EVOLUTION_LEVEL) this.announceWeaponEvolution(w);
  }

  // A weapon that reaches level 5 evolves for the rest of the run (see EVOLUTIONS in shared/epic.js).
  announceWeaponEvolution(w) {
    const spec = WEAPONS[w];
    const evo = spec ? evolutionFor(spec.id) : null;
    if (!spec || !evo) return;
    this.weaponEvolvedFlash = { w, until: performance.now() + 1800 };
    this.addToast(`${spec.name.toUpperCase()} EVOLVED: ${evo.name.toUpperCase()}`, 'good');
    this.addFeed(`${spec.name.toUpperCase()} EVOLVED ▸ ${evo.name.toUpperCase()} — ${evo.desc}`, 'self');
    if (this.me?.p) this.spawnSparkBurst([this.me.p.x, this.me.p.y, this.me.p.z], spec.color, 22, 11);
    try { this.audio.evolution?.(); } catch { /* audio is optional */ }
  }

  resetUpgrades() {
    this.upgrades = {}; this.upgradeQueue = []; this.upgradeOptions = []; this.upgradeOpen = false; this.upgradePicksOffered = 0;
    this.weaponLevels = {}; this.weaponXp = {}; this.weaponLevelFlash = null; this.weaponEvolvedFlash = null;
    this.ultReadyNotified = false;
    this.threatDirs = []; this.missileWarn = null; this.nextLockBeepAt = 0; this.lastIntelReqAt = 0;
    this.hideUpgradeOverlay();
    this.renderUpgradeTraits();
  }

  hideUpgradeOverlay() {
    this.setVisible('upgrade-overlay', false);
    if (this.dom.upgradeCards) this.dom.upgradeCards.replaceChildren();
  }

  closeUpgradePick() {
    this.upgradeQueue = []; this.upgradeOptions = []; this.upgradeOpen = false;
    this.hideUpgradeOverlay();
  }

  queueUpgradePick(reason = 'PICK ONE CARD — IT LASTS FOR THIS RUN') {
    if (this.spectating) return;
    if (!this.matchActive || this.ended) return;
    const maxed = UPGRADE_IDS.filter((id) => this.upgradeCount(id) >= (UPGRADES[id]?.max || 1));
    const options = rollUpgrades(`${this.pid}|${this.matchId}|${this.upgradePicksOffered}`, maxed, 3);
    this.upgradePicksOffered++;
    if (!options.length) return;
    this.upgradeQueue.push({ options, reason });
    if (!this.upgradeOpen) this.showNextUpgradePick();
  }

  showNextUpgradePick() {
    let next = this.upgradeQueue[0];
    // A queued offer can contain a card that became maxed after an earlier pick: drop it.
    while (next) {
      const open = next.options.filter((id) => UPGRADES[id] && this.upgradeCount(id) < UPGRADES[id].max);
      if (open.length) { next.options = open; break; }
      this.upgradeQueue.shift();
      next = this.upgradeQueue[0];
    }
    if (!next) { this.upgradeOpen = false; this.hideUpgradeOverlay(); return; }
    this.upgradeOptions = next.options.slice();
    const cards = this.dom.upgradeCards;
    if (cards) {
      cards.replaceChildren();
      this.upgradeOptions.forEach((id, i) => {
        const u = UPGRADES[id];
        if (!u) return;
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'upgrade-card'; btn.dataset.upgrade = id;
        const key = document.createElement('span'); key.className = 'upgrade-key'; key.textContent = `[${i + 1}]`;
        const glyph = document.createElement('span'); glyph.className = 'upgrade-glyph'; glyph.textContent = u.glyph || '◆';
        const name = document.createElement('span'); name.className = 'upgrade-name'; name.textContent = u.name;
        const desc = document.createElement('span'); desc.className = 'upgrade-desc'; desc.textContent = u.short;
        const owned = document.createElement('span'); owned.className = 'upgrade-owned';
        const have = this.upgradeCount(id);
        owned.textContent = have > 0 ? `OWNED ${have}/${u.max}` : 'NEW';
        btn.append(key, glyph, name, desc, owned);
        btn.addEventListener('click', () => this.pickUpgrade(i));
        cards.append(btn);
      });
    }
    if (this.dom.upgradeTitle) this.dom.upgradeTitle.textContent = 'CHOOSE AN UPGRADE';
    if (this.dom.upgradeSub) this.dom.upgradeSub.textContent = next.reason || 'PICK ONE CARD — IT LASTS FOR THIS RUN';
    this.setVisible('upgrade-overlay', true);
    this.upgradeOpen = true;
    this.mouse.left = false; this.mouse.right = false;
    this.audio.upgradeReady?.();
  }

  pickUpgrade(index) {
    if (!this.upgradeOpen) return;
    const id = this.upgradeOptions[index];
    const u = UPGRADES[id];
    if (!u) return;
    const before = this.upgradeCount(id);
    if (before >= u.max) return;
    this.upgrades[id] = before + 1;
    if (id === 'shield' && this.me) this.me.shield = Math.min(this.maxShield(), this.me.shield + 25);
    if (id === 'ammo' && this.me) {
      for (let slot = 0; slot < SECONDARY_WEAPONS.length; slot++) {
        const w = SECONDARY_WEAPONS[slot];
        this.me.ammo[slot] = Math.min(this.ammoCap(w), (this.me.ammo[slot] || 0) + 1);
      }
    }
    if (id === 'overclock') {
      const evolvedNow = [];
      for (const spec of WEAPONS) {
        const cur = this.weaponLevel(spec.w);
        const next = Math.min(MAX_WEAPON_LEVEL, cur + 1);
        if (next <= cur) continue;
        this.weaponLevels[spec.w] = next;
        this.weaponXp[spec.w] = Math.max(this.weaponXp[spec.w] || 0, WEAPON_LEVEL_THRESHOLDS[next - 1] || 0);
        if (next >= EVOLUTION_LEVEL && cur < EVOLUTION_LEVEL) evolvedNow.push(spec.w);
      }
      this.addToast('WEAPON OVERCLOCK — ALL WEAPONS GAIN A LEVEL', 'good');
      this.audio.levelUp?.();
      for (const ew of evolvedNow) this.announceWeaponEvolution(ew);
    } else {
      this.addToast(t('game.toast.upgradeAcquired', { name: u.name.toUpperCase() }), 'good');
    }
    this.addFeed(`UPGRADE: ${u.name}${this.upgrades[id] > 1 ? ` x${this.upgrades[id]}` : ''} — ${u.short}`, 'self');
    this.audio.upgradeTake?.();
    this.upgradeQueue.shift();
    this.upgradeOpen = false;
    this.hideUpgradeOverlay();
    this.renderUpgradeTraits();
    if (this.upgradeQueue.length) this.showNextUpgradePick();
  }

  renderUpgradeTraits() {
    const root = this.dom.upgradeTraits;
    if (!root) return;
    root.replaceChildren();
    for (const id of UPGRADE_IDS) {
      const n = this.upgradeCount(id);
      if (!n) continue;
      const chip = document.createElement('span');
      chip.className = 'upgrade-chip';
      chip.textContent = `${UPGRADES[id].name}${n > 1 ? ` x${n}` : ''}`;
      root.append(chip);
    }
    root.classList.toggle('hidden', !root.children.length);
  }

  setIdentity(selection) {
    this.identity = resolveSelection(selection || this.identity || {}, MAX_LEVEL);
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
    this.threatDirs = []; this.missileWarn = null; this.nextLockBeepAt = 0;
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
    this.botRender = []; this.pickupVisuals = []; this.hostSim = null; this.relayVisuals = [];
    this.hazardVisuals = []; this.blackboxVisual = null; this.drillVisual = null; this.intelVisual = null;
    this.propVisuals = new Map(); this.propState = new Map(); this.coreVisual = null;
    this.coreState = 'sealed'; this.coreCarrier = ''; this.corePos = null;
  }

  setupWorldVisuals(world, { hero = false } = {}) {
    this.clearGhost();
    this._snapshotCells = null;
    this.clearWorld();
    this.world = world;
    this.cells = world.cells;
    this.cellMap = Object.fromEntries(world.cells.map((c) => [c.id, c]));
    this.nav = world.nav;
    this.playerBoxes = makeCollisionBoxes(world.cells, PLAYER_RADIUS);
    this.shotBoxes = makeCollisionBoxes(world.cells, 0.12);
    this.botBoxes = makeCollisionBoxes(world.cells, 1.9);
    this.reactorMax = world.reactorHp;
    this.reactorHp = world.reactorHp;
    this.worldRoot = new THREE.Group();
    this.scene.add(this.worldRoot);

    this.mine = buildMine(world);
    // Mine walls, floors and ceilings receive the shadows cast by ships and robots.
    this.mine.traverse((o) => { if (o.isMesh) o.receiveShadow = true; });
    this.worldRoot.add(this.mine);
    this.reactor = createReactor(world);
    this.worldRoot.add(this.reactor);
    this.exitPad = createExitPad(world);
    this.worldRoot.add(this.exitPad.group);
    this.exitPad.setUnlocked(false);
    this.relayVisuals = [];
    for (const r of world.relays || []) {
      const vis = createRelayVisual(r.pos);
      this.worldRoot.add(vis);
      this.relayVisuals.push(vis);
    }

    // Environmental hazards, black box objective and mining drill rig.
    this.hazardVisuals = [];
    for (const h of world.hazards || []) {
      const grp = new THREE.Group();
      grp.position.set(h.pos[0], h.pos[1], h.pos[2]);
      const col = new THREE.Color(h.color || 0xff7a3d);
      const discMat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false, toneMapped: false });
      const disc = new THREE.Mesh(new THREE.CircleGeometry(h.radius, 28), discMat);
      disc.rotation.x = -Math.PI / 2; grp.add(disc);
      const ringMat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.75, toneMapped: false });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(h.radius, 0.16, 6, 40), ringMat);
      ring.rotation.x = Math.PI / 2; grp.add(ring);
      const glow = makeGlowSprite(h.css || '#ff7a3d', h.radius * 2.1, 0.35); grp.add(glow);
      this.worldRoot.add(grp);
      this.hazardVisuals.push({ grp, ring, disc, glow, ringMat, discMat, data: h });
    }
    this.blackboxVisual = null;
    if (world.blackbox) {
      const grp = new THREE.Group();
      grp.position.set(world.blackbox.pos[0], world.blackbox.pos[1], world.blackbox.pos[2]);
      const core = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.7, 1.7), new THREE.MeshBasicMaterial({ color: 0xffd24a, toneMapped: false }));
      grp.add(core);
      const frame = new THREE.Mesh(new THREE.BoxGeometry(2.3, 2.3, 2.3), new THREE.MeshBasicMaterial({ color: 0xffd24a, wireframe: true, toneMapped: false }));
      grp.add(frame);
      const glow = makeGlowSprite('#ffd24a', 7, 0.75); grp.add(glow);
      this.worldRoot.add(grp);
      this.blackboxVisual = grp;
    }
    this.drillVisual = null;
    if (world.drill) {
      const grp = new THREE.Group();
      grp.position.set(world.drill.pos[0], world.drill.pos[1], world.drill.pos[2]);
      const base = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.8, 2.0, 8), new THREE.MeshStandardMaterial({ color: 0x394654, roughness: 0.45, metalness: 0.8 }));
      grp.add(base);
      const bit = new THREE.Group(); bit.position.y = -0.6; grp.add(bit);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(1.5, 3.4, 8), new THREE.MeshStandardMaterial({ color: 0xffb347, roughness: 0.3, metalness: 0.9, emissive: 0x7a4a10, emissiveIntensity: 0.5 }));
      cone.position.y = -1.8; cone.rotation.x = Math.PI; bit.add(cone);
      const ringMat = new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.8, toneMapped: false });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(world.drill.radius * 0.45, 0.2, 6, 44), ringMat);
      ring.rotation.x = Math.PI / 2; ring.position.y = -2.2; grp.add(ring);
      const glow = makeGlowSprite('#ffb347', 9, 0.55); grp.add(glow);
      grp.userData = { bit, ring, ringMat, glow };
      this.worldRoot.add(grp);
      this.drillVisual = grp;
    }
    // Optional bonus objective: a hidden intel core in a side room.
    this.intelVisual = null;
    if (world.intel) {
      const grp = createIntelVisual();
      grp.position.set(world.intel.pos[0], world.intel.pos[1], world.intel.pos[2]);
      this.worldRoot.add(grp);
      this.intelVisual = grp;
    }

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
    if (!hero && world.bots.length) {
      for (const def of world.bots) {
        const group = createBotVisual(def.kind);
        group.position.set(def.home[0], def.home[1], def.home[2]);
        if (def.boss) group.scale.setScalar(1.85);
        group.visible = false;
        this.worldRoot.add(group);
        if (def.ally) group.scale.setScalar(0.82);
        group.traverse((o) => { if (o.isMesh) o.castShadow = true; });
        this.botRender[def.id] = {
          id: def.id, kind: def.kind, cell: def.cell, group, bar: group.userData.bar,
          pos: new THREE.Vector3(...def.home), quat: new THREE.Quaternion(), flash: 0,
          lastFrac: 1, forceSnap: true, boss: !!def.boss, ally: !!def.ally,
          baseScale: def.ally ? 0.82 : def.boss ? 1.85 : 1,
        };
      }
    }
    // Destructible props (fuel tanks, supply crates) and the loose reactor core for Core Heist.
    this.propVisuals = new Map();
    this.propState = new Map();
    if (!hero && Array.isArray(world.props)) {
      for (const p of world.props) {
        const vis = typeof ModelKit.createPropVisual === 'function' ? ModelKit.createPropVisual(p.type) : null;
        if (vis) {
          vis.position.set(p.pos[0], p.pos[1], p.pos[2]);
          this.worldRoot.add(vis);
          this.propVisuals.set(p.id, vis);
        }
        this.propState.set(p.id, { hp: p.hp, maxHp: p.maxHp, type: p.type, pos: [p.pos[0], p.pos[1], p.pos[2]], alive: (Number(p.hp) || 0) > 0 });
      }
    }
    this.coreVisual = null; this.coreState = 'sealed'; this.coreCarrier = '';
    this.corePos = world.core ? [world.core.pos[0], world.core.pos[1], world.core.pos[2]] : null;
    if (!hero && world.core) {
      const vis = typeof ModelKit.createCoreVisual === 'function' ? ModelKit.createCoreVisual() : null;
      if (vis) {
        vis.position.set(world.core.pos[0], world.core.pos[1], world.core.pos[2]);
        vis.visible = false;
        this.worldRoot.add(vis);
        this.coreVisual = vis;
      }
    }
    this.heroShip.visible = hero;
    this.roomLightTargets.forEach((t) => { t.pos.set(0, 0, -9999); });
  }

  enterHero() {
    this.stopClipRecorder();
    this.clearGhost();
    this.screenMode = 'hero';
    this.matchActive = false; this.ended = false; this.pendingJoin = false; this.joinedActive = false;
    this.isHost = false; this.hostPid = null; this.summary = null;
    this.closeUpgradePick();
    this.clearFinisher(); this.clearMineEvent();
    clearTimeout(this.finisherTimer); this.finisherTimer = null; this.finisherPending = false;
    this.musicIntensity = -1; this.musicAcc = 0; this.bossPhase = 0; this.raidAwake = false;
    try { this.audio.setIntensity?.(0); } catch { /* audio is optional */ }
    this.threatDirs = []; this.missileWarn = null;
    if (this.dom.threatCanvas) drawThreats(this.dom.threatCanvas, { dirs: [], missile: null });
    this.audio.setAlarm(false);
    this.audio.updateEngine(0, false, false);
    this.buildHeroCurve();
    this.offline = false; this.offlineBots = [];
    if (this.touch) { this.touch.active = false; this.touch.fire = false; this.touch.secondary = false; this.touch.boost = false; this.touch.moveX = 0; this.touch.moveY = 0; this.touch.vertical = 0; this.touch.roll = 0; }
    this.heroWorld = createWorld(HERO_SEED, 'coop', 'pilot', { mapId: 'abyss', rules: { boss: false, hazards: false } });
    this.setupWorldVisuals(this.heroWorld, { hero: true });
    this.reactorDownHandled = false;
    this.camera.fov = 66;
    this.camera.updateProjectionMatrix();
    this.resetSpectate();
    this.hideGameOverlays();
  }

  resetSpectate() {
    this.spectating = false; this.spectateLive = false; this.spectateWaiting = false;
    this.spectateOver = false; this.spectateEndedLabel = ''; this.spectateTarget = ''; this.spectateInfo = null;
    this.dom.hud?.classList.remove('spectating');
    this.setVisible('spectate-bar', false);
  }

  hideGameOverlays() {
    this.setVisible('waiting-overlay', false);
    this.setVisible('respawn-overlay', false);
    this.setVisible('lock-prompt', false);
    this.setVisible('big-banner', false);
    this.setVisible('map-overlay', false);
  }

  // -------------------------------------------------------------------------
  // Epic expansion: finisher cam, mine events, props, Core Heist and raid helpers
  // -------------------------------------------------------------------------
  triggerFinisher(title) {
    if (this.spectating) return 0;
    const now = performance.now();
    this.finisherUntil = now + FINISHER.durationMs;
    this.finisherTitle = String(title || '');
    const ov = this.dom.finisherOverlay;
    if (ov) ov.classList.add('on');
    if (this.dom.finisherTitle) this.dom.finisherTitle.textContent = this.finisherTitle;
    try { this.audio?.finisher?.(); } catch { /* audio is optional */ }
    return this.finisherUntil;
  }

  clearFinisher() {
    this.finisherUntil = 0;
    const ov = this.dom.finisherOverlay;
    if (ov) ov.classList.remove('on');
  }

  // Id of the mine event running on this client, or '' when none is active.
  activeMineEvent() {
    const ev = this.mineEvent;
    if (!ev || this.screenMode !== 'match' || !this.matchActive || this.ended) return '';
    if (performance.now() > ev.endsAt) return '';
    return ev.id || '';
  }

  // Start or refresh a mine event. Silent starts come from host batch/sync data (mx).
  startMineEvent(type, seed, remainingMs, silent = false) {
    const def = mineEventById(type);
    if (!def) return null;
    const dur = clamp(Number(remainingMs) || def.durationMs, 500, 90000);
    const now = performance.now();
    const prev = this.mineEvent && this.mineEvent.id === type ? this.mineEvent : null;
    const ev = prev || { id: type, seed: 0, announced: false };
    ev.seed = Number(seed) || 0;
    ev.endsAt = now + dur;
    ev.durMs = dur;
    this.mineEvent = ev;
    if (this.dom.mineEventName) this.dom.mineEventName.textContent = def.name.toUpperCase();
    if (this.dom.mineEventDesc) this.dom.mineEventDesc.textContent = def.desc;
    this.setVisible('mine-event', true);
    if (!prev) {
      clearTimeout(this.mineEventTimer);
      this.mineEventTimer = setTimeout(() => { if (this.mineEvent === ev) this.clearMineEvent(); }, dur + 250);
      if (type === 'cavein') this.scheduleCaveIn(ev.seed, def);
      if (type === 'lava' && this.me?.p) this.effects.spawnEmbers?.([this.me.p.x, this.me.p.y, this.me.p.z], 0xff7a3d, 12, 2.0);
    }
    if (!silent && !ev.announced) {
      ev.announced = true;
      this.addToast(`MINE EVENT — ${def.name.toUpperCase()}`, 'warn');
      this.addFeed(`MINE EVENT: ${def.name.toUpperCase()} — ${def.desc}`, 'warn');
      try { this.audio.eventAlert?.(type); } catch { /* audio is optional */ }
    }
    return ev;
  }

  clearMineEvent() {
    this.mineEvent = null;
    clearTimeout(this.mineEventTimer); this.mineEventTimer = null;
    for (const timer of this.caveInTimers || []) clearTimeout(timer);
    this.caveInTimers = [];
    this.setVisible('mine-event', false);
  }

  // Cave-in: deterministic rock bursts around room centres, one every impactGapMs.
  scheduleCaveIn(seed, def) {
    for (const timer of this.caveInTimers || []) clearTimeout(timer);
    this.caveInTimers = [];
    const centers = (this.world?.cells || []).map((c) => c.c);
    const pts = caveInImpacts(centers, seed, def.impacts);
    pts.forEach((p, i) => {
      const timer = setTimeout(() => {
        if (this.screenMode !== 'match' || !this.world || !this.me) return;
        this.effects.spawnShockwave?.(p, 0xffb06a, 9, 0.6);
        this.effects.spawnDebris?.(p, 0xc98a5a, 22);
        this.effects.spawnBurst?.(p, 0xd9b38c, 14, 12, 0.45);
        const d = this.me.p.distanceTo(_v1.set(p[0], p[1], p[2]));
        if (d < 70) this.audio.explosion(1.4, d, p);
        if (this.me.alive && !this.ended && d <= def.radius) {
          this.shake = Math.min(2.0, this.shake + 0.5);
          this.applyLocalDamage(def.dmg, null, null, performance.now(), p);
        }
      }, i === 0 ? 180 : i * def.impactGapMs);
      this.caveInTimers.push(timer);
    });
  }

  // Host batch/sync extras: prop HP rows (pr), Core Heist core state (cr) and mine event (mx).
  applyHostExtras(data) {
    if (!data || typeof data !== 'object') return;
    if (Array.isArray(data.pr)) this.applyPropSnapshots(data.pr);
    if (Array.isArray(data.cr)) this.applyCoreSnapshot(data.cr);
    if (Array.isArray(data.mx)) {
      const type = String(data.mx[0] || '');
      const remaining = Number(data.mx[2]);
      if (mineEventById(type) && Number.isFinite(remaining) && remaining > 0) {
        this.startMineEvent(type, Number(data.mx[1]) || 0, remaining, true);
      }
    }
  }

  applyPropSnapshots(list) {
    if (!Array.isArray(list) || !this.propState) return;
    for (const row of list) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const id = String(row[0] || '');
      const hp = Math.max(0, Math.round(Number(row[1]) || 0));
      const st = this.propState.get(id);
      if (!st) continue;
      st.hp = hp;
      // A promoted host adopts the snapshots it just saw so it never broadcasts stale prop HP.
      const hostProp = Array.isArray(this.hostSim?.props) ? this.hostSim.props.find((p) => p.id === id) : null;
      if (hostProp) { hostProp.hp = hp; hostProp.alive = hp > 0; }
      if (hp <= 0) { if (st.alive) this.markPropDown(id); }
      else {
        st.alive = true;
        const vis = this.propVisuals?.get(id);
        if (vis) vis.visible = true;
      }
    }
  }

  applyCoreSnapshot(cr) {
    if (!Array.isArray(cr) || cr.length < 4) return;
    const raw = String(cr[0] || 'sealed');
    const state = ['sealed', 'loose', 'carried', 'delivered'].includes(raw) ? raw : 'sealed';
    const x = clamp(Number(cr[1]) || 0, -1000, 1000);
    const y = clamp(Number(cr[2]) || 0, -1000, 1000);
    const z = clamp(Number(cr[3]) || 0, -1000, 1000);
    this.coreState = state;
    this.corePos = [x, y, z];
    this.coreCarrier = state === 'carried' ? String(cr[4] || '') : '';
    const hostCore = this.hostSim?.core;
    if (hostCore && typeof hostCore === 'object') {
      hostCore.state = state; hostCore.pos = [x, y, z]; hostCore.carrier = this.coreCarrier || null;
    }
  }

  markPropDown(id) {
    const st = this.propState?.get(id);
    if (st) { st.alive = false; st.hp = 0; }
    const vis = this.propVisuals?.get(id);
    if (vis) vis.visible = false;
  }

  resetPropsFromWorld() {
    if (!this.propState) this.propState = new Map();
    for (const p of this.world?.props || []) {
      this.propState.set(p.id, { hp: p.hp, maxHp: p.maxHp, type: p.type, pos: [p.pos[0], p.pos[1], p.pos[2]], alive: (Number(p.hp) || 0) > 0 });
      const vis = this.propVisuals?.get(p.id);
      if (vis) vis.visible = (Number(p.hp) || 0) > 0;
    }
  }

  bossDisplayName(botId) {
    const def = this.world?.bots?.[botId | 0];
    return def?.kind === LEVIATHAN.kind ? LEVIATHAN.name.toUpperCase() : 'CORE WARDEN PRIME';
  }

  // Live HP and position of the raid boss (Leviathan) for the objective HUD.
  raidBossState() {
    const defs = this.world?.bots || [];
    for (let i = 0; i < defs.length; i++) {
      if (defs[i]?.kind !== LEVIATHAN.kind) continue;
      const b = this.hostSim?.bots?.[i];
      const h = this.botRender?.[i];
      const pos = h ? [h.pos.x, h.pos.y, h.pos.z] : (this.world?.reactorPos || [0, 0, 0]);
      const maxHp = Math.max(1, Number(b?.maxHp) || Number(defs[i].maxHp) || 1);
      const hp = clamp(Number(b?.hp) || 0, 0, maxHp);
      return { id: i, pos, hp, maxHp, alive: !!b?.alive, frac: hp / maxHp };
    }
    return null;
  }

  // Adaptive soundtrack: 0 calm, 1 combat, 2 critical (meltdown, late boss phases, low shield).
  updateMusicIntensity(now) {
    if (!this.audio || typeof this.audio.setIntensity !== 'function') return;
    let level = 0;
    if (this.matchActive && !this.ended && this.screenMode === 'match') {
      let botsNear = false;
      const nearSq = 36 * 36;
      for (const h of this.botRender || []) {
        if (!h) continue;
        const b = this.hostSim?.bots?.[h.id];
        if (!b || !b.alive || b.ally) continue;
        if (this.me && h.pos.distanceToSquared(this.me.p) <= nearSq) { botsNear = true; break; }
      }
      let bossPhase = this.bossPhase || 0;
      if (this.matchMode === 'raid') {
        const boss = this.raidBossState();
        if (boss && boss.alive) bossPhase = Math.max(1, bossPhase);
      }
      const lowShield = !!(this.me?.alive && this.me.shield < this.maxShield() * 0.3);
      level = musicIntensityFor({
        escapeActive: !!this.escapeActive || !!this.hostSim?.escapeActive,
        bossPhase,
        botsNear,
        enemiesFiring: now - (this.lastHitByEnemyAt || -99999) < 4000,
        lowShield,
      });
    }
    if (level !== this.musicIntensity) {
      this.musicIntensity = level;
      try { this.audio.setIntensity(level); } catch { /* audio is optional */ }
    }
  }

  // -------------------------------------------------------------------------
  // Ship ultimates: one charged ability per ship class, fired with the ultimate key.
  // -------------------------------------------------------------------------
  activateUltimate() {
    const me = this.me;
    if (!this.matchActive || this.ended || !me || !me.alive || this.pendingJoin || this.upgradeOpen) return;
    const u = ultimateOf(this);
    const max = u.chargeMax || 100;
    const now = performance.now();
    if ((Number(me.ultCharge) || 0) < max) {
      if (now > (this.nextUltDenyAt || 0)) {
        this.nextUltDenyAt = now + 900;
        this.addToast(`${u.name.toUpperCase()} CHARGING — ${Math.floor(Number(me.ultCharge) || 0)}%`, 'info');
      }
      return;
    }
    const { fwd } = this.shipBasis();
    const pos = [r2(me.p.x), r2(me.p.y), r2(me.p.z)];
    if (u.id === 'dash') {
      const total = Number(u.dist) || 22;
      const steps = Math.max(1, Math.ceil(total));
      const sx = fwd.x * total / steps, sy = fwd.y * total / steps, sz = fwd.z * total / steps;
      for (let st = 0; st < steps; st++) {
        if (insideBoxes(this.playerBoxes, me.p.x + sx, me.p.y + sy, me.p.z + sz)) { me.p.x += sx; me.p.y += sy; me.p.z += sz; }
        else break;
      }
      me.invulnUntil = Math.max(me.invulnUntil || 0, now + (Number(u.invulnMs) || 1200));
      this.effects.spawnShockwave?.(pos, 0x9dfcff, 5, 0.5);
      this.effects.spawnShockwave?.([me.p.x, me.p.y, me.p.z], 0x9dfcff, 7, 0.6);
      this.spawnSparkBurst([me.p.x, me.p.y, me.p.z], '#9dfcff', 22, 14);
      this.shake = Math.min(1.4, this.shake + 0.25);
    } else if (u.id === 'aegis') {
      me.domeUntil = now + (Number(u.durationMs) || 6000);
      me.domeAbsorb = Number(u.absorb) || 80;
      this.effects.spawnDome?.([me.p.x, me.p.y, me.p.z], Number(u.radius) || 26, 0x7fe6ff, (Number(u.durationMs) || 6000) / 1000);
    } else {
      const radius = Number(u.radius) || 24;
      const dmg = Number(u.dmg) || 70;
      this.effects.spawnShockwave?.([me.p.x, me.p.y, me.p.z], 0xffb347, 14, 0.7);
      this.spawnSparkBurst([me.p.x, me.p.y, me.p.z], '#ffb347', 26, 16);
      this.shake = Math.min(2.0, this.shake + 0.6);
      if ((this.isHost || this.offline) && this.hostSim && typeof this.hostSim.applyAreaDamage === 'function') {
        this.hostSim.applyAreaDamage([me.p.x, me.p.y, me.p.z], radius, dmg, this.pid);
      }
      if (this.isPvp()) {
        for (const pl of this.players.values()) {
          if (!pl.joined || !pl.alive || !pl.online) continue;
          if (this.matchMode === 'team' && this.teamOf(pl.pid) === this.teamOf(this.pid)) continue;
          if (pl.pos.distanceTo(me.p) > radius + 2.2) continue;
          if (this.offline && pl.bot) this.damageOfflineBot(pl, dmg, this.pid, now);
          else this.outEvents.push(['p_hit', pl.pid, dmg, this.pid]);
        }
      }
    }
    me.ultCharge = 0;
    this.ultReadyNotified = false;
    try { this.audio.ultimate?.(); } catch { /* audio is optional */ }
    if (this.transport) this.outEvents.push(['ult', u.id, this.pid, pos[0], pos[1], pos[2]]);
  }

  // Remote ultimate: visuals for all, Aegis for nearby friendlies, Quake bot damage on the host.
  handleUltEvent(kind, pid, x, y, z, now) {
    const pos = [x, y, z];
    const me = this.me;
    if (kind === 'dash') {
      this.effects.spawnShockwave?.(pos, 0x9dfcff, 5, 0.55);
      this.spawnSparkBurst(pos, '#9dfcff', 16, 12);
      return;
    }
    if (kind === 'aegis') {
      const u = ULTIMATES.vanguard;
      this.effects.spawnDome?.(pos, u.radius, 0x7fe6ff, u.durationMs / 1000);
      if (me && me.alive && !this.ended) {
        const friendly = pid === this.pid || this.isPve() || (this.matchMode === 'team' && this.teamOf(pid) === this.teamOf(this.pid));
        if (friendly && me.p.distanceTo(_v1.set(x, y, z)) <= u.radius + 1) {
          me.domeUntil = Math.max(me.domeUntil || 0, now + u.durationMs);
          me.domeAbsorb = Math.max(me.domeAbsorb || 0, u.absorb);
        }
      }
      return;
    }
    if (kind === 'quake') {
      const u = ULTIMATES.juggernaut;
      this.effects.spawnShockwave?.(pos, 0xffb347, 14, 0.7);
      this.spawnSparkBurst(pos, '#ffb347', 22, 15);
      if (this.isHost && !this.offline && pid !== this.pid && this.hostSim && typeof this.hostSim.applyAreaDamage === 'function') {
        this.hostSim.applyAreaDamage(pos, u.radius, u.dmg, pid);
      }
      if (me && me.alive && pid !== this.pid && this.isPvp()) {
        const hostile = !(this.matchMode === 'team' && this.teamOf(pid) === this.teamOf(this.pid));
        const d = me.p.distanceTo(_v1.set(x, y, z));
        if (hostile && d <= u.radius) {
          _v2.set(me.p.x - x, me.p.y - y, me.p.z - z);
          if (_v2.lengthSq() < 0.01) _v2.set(0, 1, 0);
          _v2.normalize().multiplyScalar(Number(u.knockback) || 30);
          me.v.add(_v2);
          this.shake = Math.min(1.6, this.shake + 0.3);
        }
      }
    }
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
      const live = this.isPve() || this.screenMode === 'hero' ? this.reactorHp > 0 : true;
      updateReactorVisual(this.reactor, this.time, dt, clamp(this.reactorHp / Math.max(1, this.reactorMax), 0, 1), live);
      const pulse = 0.7 + 0.3 * Math.sin(this.time * 2.6);
      const rp = this.world?.reactorPos || REACTOR_POS;
      this.reactorLight.position.set(rp[0], rp[1], rp[2]);
      this.reactorLight.intensity = live ? 160 + pulse * 90 + (1 - this.reactorHp / Math.max(1, this.reactorMax)) * 90 : 0;
    }
    for (let i = 0; i < this.relayVisuals.length; i++) {
      const vis = this.relayVisuals[i]; const r = this.hostSim?.relays[i]; const u = vis.userData;
      const alive = !r || r.alive;
      u.alive = alive;
      if (!alive) { u.ringMat.color.setHex(0x3a2328); u.coreMat.color.setHex(0x4a2a30); u.glow.material.opacity = 0.08; }
      else {
        u.ringMat.color.setHex(0x58e9ff); u.coreMat.color.setHex(0x9df6ff); u.glow.material.opacity = 0.6 + 0.18 * Math.sin(this.time * 4 + i);
        u.ring.rotation.z = this.time * 0.8 + i; u.ring2.rotation.x = this.time * 0.5; u.core.rotation.y = this.time * 1.4;
        const frac = r ? clamp(r.hp / Math.max(1, r.maxHp), 0, 1) : 1;
        vis.scale.setScalar(0.9 + 0.1 * frac + 0.03 * Math.sin(this.time * 5 + i));
      }
    }
    for (const hv of this.hazardVisuals || []) {
      const h = hv.data;
      hv.ring.rotation.z = this.time * (h.type === 'cryo' ? -0.6 : 0.8) + h.id;
      const pulse = 0.5 + 0.5 * Math.sin(this.time * (h.type === 'shock' ? 7 : 3) + h.id * 1.7);
      hv.ringMat.opacity = 0.45 + 0.4 * pulse;
      hv.discMat.opacity = 0.10 + 0.12 * pulse;
      hv.glow.material.opacity = 0.22 + 0.2 * pulse;
    }
    if (this.blackboxVisual && this.world?.blackbox) {
      const taken = this.screenMode === 'match' && this.matchMode === 'coop' && this.hostSim?.objective === 'blackbox' && this.hostSim.blackboxCollected;
      this.blackboxVisual.visible = !taken;
      if (!taken) {
        this.blackboxVisual.rotation.y = this.time * 1.1;
        this.blackboxVisual.position.y = this.world.blackbox.pos[1] + Math.sin(this.time * 2.1) * 0.35;
      }
    }
    if (this.drillVisual && this.world?.drill) {
      const u = this.drillVisual.userData;
      const prog = this.matchMode === 'coop' && this.hostSim?.objective === 'drill' ? (this.hostSim.drillProgress || 0) : 0;
      u.bit.rotation.y = this.time * (prog > 0 && prog < 100 ? 7 : 1.6);
      u.ringMat.opacity = 0.55 + 0.35 * (0.5 + 0.5 * Math.sin(this.time * 4));
      if (this.hostSim?.objective === 'drill' && this.hostSim.drillDone) u.ringMat.color.setHex(0x9dff7a);
    }
    if (this.intelVisual && this.world?.intel) {
      const taken = this.screenMode === 'match' && !!this.hostSim?.intelCollected;
      this.intelVisual.visible = !taken;
      if (!taken) {
        this.intelVisual.rotation.y = this.time * 1.3;
        this.intelVisual.position.y = this.world.intel.pos[1] + Math.sin(this.time * 2.3) * 0.3;
      }
    }
    if (this.coreVisual && this.world?.core) {
      const live = this.screenMode === 'match' && this.matchMode === 'coop' && isHeistObjective(this.world.objective);
      const show = live && this.coreState !== 'sealed' && this.coreState !== 'delivered';
      this.coreVisual.visible = show;
      if (show) {
        let px = this.corePos ? this.corePos[0] : this.world.core.pos[0];
        let py = this.corePos ? this.corePos[1] : this.world.core.pos[1];
        let pz = this.corePos ? this.corePos[2] : this.world.core.pos[2];
        if (this.coreState === 'carried' && this.coreCarrier) {
          const holder = this.coreCarrier === this.pid ? this.me : this.players.get(this.coreCarrier);
          if (holder === this.me && holder && holder.alive) { px = this.me.p.x; py = this.me.p.y + 3.6; pz = this.me.p.z; }
          else if (holder && holder !== this.me && holder.pos) { px = holder.pos.x; py = holder.pos.y + 3.6; pz = holder.pos.z; }
        } else {
          py += Math.sin(this.time * 2.2) * 0.35;
        }
        this.coreVisual.position.set(px, py, pz);
        this.coreVisual.rotation.y = this.time * 1.7;
      }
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
    const evtId = inMatch ? this.activeMineEvent() : '';
    const meltdown = inMatch && this.matchActive && !!this.escapeActive;
    // headlight (brighter in a blackout so pilots can still read the walls)
    this.camera.getWorldDirection(_v1);
    this.headLight.position.copy(this.camera.position).addScaledVector(_v1, 2.4);
    const targetHead = !inMatch ? 150 : this.spectating ? (evtId === 'blackout' ? 380 : 290) : (this.me && this.me.alive ? (evtId === 'blackout' ? 360 : 250) : 40);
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
        if (meltdown) tgt.color.setHex(Math.sin(this.time * (5 + i * 0.9)) > -0.2 ? 0xff3a24 : 0xff8a3a);
        else if (evtId === 'blackout') tgt.color.setHex(Math.sin(this.time * 6 + i) > 0.25 ? 0xff3030 : 0x16213c);
        else if (evtId === 'lava') tgt.color.setHex(0xff7a2d);
        this.roomLights[i].color.copy(tgt.color);
      }
    }
    let lightMul = 1;
    if (meltdown) lightMul = 1.2 + 0.15 * Math.sin(this.time * 7);
    else if (evtId === 'blackout') lightMul = 0.24 + 0.08 * Math.sin(this.time * 6);
    else if (evtId === 'lava') lightMul = 1.25;
    for (let i = 0; i < 3; i++) {
      const l = this.roomLights[i]; const tgt = this.roomLightTargets[i];
      l.position.lerp(tgt.pos, 1 - Math.exp(-4 * dt));
      l.intensity += ((this.cells ? 115 : 0) * lightMul - l.intensity) * (1 - Math.exp(-6 * dt));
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
    this.updateShadowLight();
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
      this.updateAudioListener();
      this.composer.render();
      return;
    }
    this.updateMatch(dt, now, performance.now());
    this.trackAutoPerf(now);
    this.updateWorldAmbient(dt);
    this.updateLights(dt);
    this.effects.update(dt, this.camera);
    this.updateAudioListener();
    this.composer.render();
  }

  // -------------------------------------------------------------------------
  // Session setup, match lifecycle and realtime protocol
  // -------------------------------------------------------------------------
  configureSession({ code, pid, name, color, joinOrder, team, transport }) {
    this.roomCode = code;
    this.pid = pid;
    this.name = name;
    this.color = color;
    this.joinOrder = joinOrder;
    this.team = Number.isFinite(+team) ? +team : 0;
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
    this.stopClipRecorder();
    this.clearGhost();
    this.clipMatchStarted = false;
    this._snapshotCells = null;
    this.hostSim = new HostSim(this.world);
    this.scores.clear();
    this.ensureScore(this.pid);
    this.reactorHp = this.reactorMax;
    this.replayRecorder = null;
    this.escapeActive = false; this.escapeRemaining = -1; this.reactorDownHandled = false;
    this.exitCooldown = 0; this.elapsed = 0; this.netAcc = 0;
    this.pings = []; this.extracted = false; this.buffs = { quadUntil: 0, hasteUntil: 0 };
    this.reviveCooldown = 0; this.exitCooldown = 0;
    this.clearFinisher(); clearTimeout(this.finisherTimer); this.finisherTimer = null; this.finisherPending = false;
    this.clearMineEvent();
    this.calloutMarks = {}; this.lastHitByEnemyAt = -99999; this.emAcc = 0; this.musicAcc = 0; this.musicIntensity = -1;
    this.bossPhase = 0; this.raidAwake = false; this.ultReadyNotified = false;
    try { this.audio.setIntensity?.(0); } catch { /* audio is optional */ }
    this.resetPropsFromWorld();
    this.coreState = 'sealed'; this.coreCarrier = '';
    this.corePos = this.world?.core ? [this.world.core.pos[0], this.world.core.pos[1], this.world.core.pos[2]] : null;
    const hostCore = this.hostSim?.core;
    if (hostCore && typeof hostCore === 'object') { hostCore.state = 'sealed'; hostCore.carrier = null; }
    this.resetUpgrades();
    if (this.dom.pingLayer) this.dom.pingLayer.replaceChildren();
    this.pickupState = this.world.pickups.map((p) => ({ id: p.id, active: true, respawnAt: 0 }));
    this.offlineBots = []; this.hazardTick = 0;
    clearTimeout(this.rejoinTimer); this.rejoinTimer = null; this.rejoinHoldUntil = 0;
    this.resetAutoPerf();
    this.botRender.forEach((h) => {
      h.pos.set(h.group.position.x, h.group.position.y, h.group.position.z);
      h.quat.identity(); h.flash = 0; h.forceSnap = true; h.lastFrac = 1; h.group.visible = false;
    });
    this.effects.clearDynamic();
    this.localShots = []; this.remoteShots = []; this.enemyShots = []; this.flares = [];
    this.outShots = []; this.outEvents = [];
    if (this.exitPad) this.exitPad.setUnlocked(false);
    this.audio.setAlarm(false);
    this.dom.hud?.classList.toggle('spectating', !!this.spectating);
    this.setVisible('spectate-bar', !!this.spectating);
  }

  prepareMatch(info) {
    const mapId = info.mapId || ((info.mode === 'coop' || info.mode === 'raid') ? 'abyss' : 'arena');
    const rules = info.rules || {};
    const same = this.world && this.world.mode === info.mode && this.worldSeed === info.seed
      && this.world.mapId === mapId && this.matchId === info.matchId && !this.ended;
    this.pendingInfo = { ...info, mapId, rules };
    if (same) return;
    this.matchId = info.matchId;
    this.worldSeed = info.seed;
    this.matchMode = info.mode;
    this.matchDifficulty = info.difficulty;
    this.offline = false;
    const world = createWorld(info.seed, info.mode, info.difficulty, { mapId, rules });
    this.screenMode = 'match';
    this.setupWorldVisuals(world, { hero: false });
    this.matchActive = false; this.ended = false; this.finishNotified = false;
    this.joinedActive = false; this.pendingJoin = false; this.summary = null;
    this.isHost = false; this.hostPid = null; this.hostGraceUntil = Infinity;
    this.initializeRuntime();
    this.camera.fov = clamp(this.settings.fov || 78, 60, 110); this.camera.updateProjectionMatrix();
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
    const mapId = info.mapId || ((info.mode === 'coop' || info.mode === 'raid') ? 'abyss' : 'arena');
    const rules = info.rules || {};
    if (!this.pendingInfo || this.worldSeed !== info.seed || this.matchId !== info.matchId || this.matchMode !== info.mode || !this.world || this.world.mapId !== mapId) {
      this.ended = false;
      this.prepareMatch(info);
    }
    this.matchId = info.matchId; this.worldSeed = info.seed;
    this.matchMode = info.mode; this.matchDifficulty = info.difficulty;
    this.team = (Number.isFinite(+info.team) ? +info.team : this.team) === 1 ? 1 : 0;
    this.initializeRuntime();
    this.resetBotsForNewMatch();
    this.ended = false; this.finishNotified = false; this.pendingJoin = false;
    this.matchActive = true; this.joinedActive = true; this.summary = null;
    this.elapsed = 0; this.currentCellId = 'bay';
    this.hostPid = null; this.isHost = false;
    this.hostGraceUntil = now + (this.joinOrder === 0 ? 0 : 1700);
    const spawn = spawnPointForMatch(this.world, this.matchMode, this.joinOrder, this.team);
    this.resetMe(spawn, now);
    this.updateHost(now, true);
    this.screenMode = 'match';
    this.camera.fov = clamp(this.settings.fov || 78, 60, 110); this.camera.updateProjectionMatrix();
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
    const mapLabel = String(this.world.mapName || '').toUpperCase();
    if (this.matchMode === 'anarchy') this.showBanner('ANARCHY', `FIRST PILOT TO ${this.world.killLimit} KILLS // ${mapLabel}`, 3.2);
    else if (this.matchMode === 'team') this.showBanner('TEAM ANARCHY', `${TEAM_NAMES[this.team]} — FIRST SQUAD TO ${this.world.killLimit} KILLS`, 3.2);
    else if (this.matchMode === 'survival') this.showBanner('SURVIVAL', `${mapLabel} // DEFEND THE REACTOR FOR ${SURVIVAL.waves} WAVES`, 3.2);
    else if (this.matchMode === 'raid') this.showBanner('LEVIATHAN RAID', `${mapLabel} // BREAK THE RELAYS, KILL THE LEVIATHAN, ESCAPE`, 3.2);
    else this.showBanner('MINE RUN', `${mapLabel} // DESTROY THE REACTOR CORE`, 3.2);
    this.addFeed(this.matchMode === 'coop'
      ? (this.world.relaysEnabled ? 'MISSION START — BREAK THE RELAYS, DESTROY THE REACTOR' : 'MISSION START — DESTROY THE REACTOR, THEN EXTRACT')
      : this.matchMode === 'raid' ? 'RAID START — BREAK THE RELAYS TO WAKE THE LEVIATHAN'
        : this.matchMode === 'survival' ? `SURVIVAL START — DEFEND THE REACTOR FOR ${SURVIVAL.waves} WAVES`
          : this.matchMode === 'team' ? `${TEAM_NAMES[this.team] || TEAM_NAMES[0]} DEPLOYED — NO FRIENDLY FIRE` : 'ANARCHY PROTOCOL ACTIVE — ALL WEAPONS HOT', 'info');
    if (this.matchMode === 'coop' && this.world.relaysEnabled) this.addFeed('SHIELD RELAYS CUT REACTOR DAMAGE TO 35% — DESTROY THEM FIRST', 'info');
    if (this.matchMode === 'coop' && this.world.objective === 'heist') this.addFeed('CORE HEIST — BREAK THE RELAYS, CARRY THE REACTOR CORE TO THE LANDING BAY', 'warn');
    if (this.matchMode === 'raid') this.addFeed('SHIELD RELAYS WAKE THE LEVIATHAN — DESTROY THEM', 'info');
    if (this.matchMode === 'survival') this.addFeed('ROBOTS THAT REACH THE REACTOR DAMAGE IT — INTERCEPT THEM', 'warn');
    if (this.world.modifier && this.world.modifier !== 'none') this.addFeed(`MODIFIER — ${MODIFIERS[this.world.modifier]?.short || String(this.world.modifier).toUpperCase()}`, 'warn');
    if (this.isPve() && this.world.wingmen > 0) this.addFeed(`${this.world.wingmen} WINGMAN DRONE${this.world.wingmen === 1 ? '' : 'S'} LAUNCHED — THEY HUNT ROBOTS FOR YOU`, 'good');
    if (this.isPve() && this.world.intel) this.addFeed('OPTIONAL: RECOVER THE HIDDEN INTEL CORE FOR +500 SCORE', 'info');
  }

  joinInProgress(info) {
    const now = performance.now();
    const mapId = info.mapId || ((info.mode === 'coop' || info.mode === 'raid') ? 'abyss' : 'arena');
    const rules = info.rules || {};
    this.matchId = info.matchId; this.worldSeed = info.seed;
    this.matchMode = info.mode; this.matchDifficulty = info.difficulty;
    if (!this.world || this.world.mode !== info.mode || this.worldSeed !== info.seed || this.world.mapId !== mapId || this.pendingInfo?.matchId !== info.matchId) {
      this.pendingInfo = null;
      this.matchId = info.matchId; this.worldSeed = info.seed; this.matchMode = info.mode; this.matchDifficulty = info.difficulty;
      this.screenMode = 'match';
      this.setupWorldVisuals(createWorld(info.seed, info.mode, info.difficulty, { mapId, rules }), { hero: false });
    }
    this.pendingInfo = { ...info, mapId, rules };
    this.ended = false; this.finishNotified = false; this.matchActive = false;
    this.pendingJoin = true; this.joinedActive = false; this.summary = null;
    this.isHost = false; this.hostPid = null; this.hostGraceUntil = Infinity;
    this.initializeRuntime();
    this.resetBotsForNewMatch();
    this.joinRequestedAt = now; this.syncRetryAt = 0; this.helloCooldown = 0;
    this.screenMode = 'match';
    this.camera.fov = clamp(this.settings.fov || 78, 60, 110); this.camera.updateProjectionMatrix();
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
    const spawn = spawnPointForMatch(this.world, this.matchMode, this.joinOrder, this.team);
    this.resetMe(spawn, now);
    this.setVisible('waiting-overlay', false);
    this.hostPid = this.pid; this.isHost = false; this.hostGraceUntil = 0;
    this.updateHost(now, true);
    this.netAcc = NET_TICK; this.helloCooldown = 2.5; this.escapeSentAt = 0;
    this.audio.startEngine(); this.audio.init();
    this.sendHello(true, false);
    this.showBanner(this.matchMode === 'coop' ? 'MINE REBUILT' : this.matchMode === 'survival' ? 'SURVIVAL' : this.matchMode === 'team' ? 'TEAM ANARCHY' : 'ANARCHY', 'No host found — taking command', 2.6);
    this.addToast('NO ACTIVE HOST — YOU HAVE COMMAND', 'warn');
  }

  // -------------------------------------------------------------------------
  // 3D spectate: watch a live room read-only. No ship, no input, no outgoing gameplay messages.
  // -------------------------------------------------------------------------
  spectate(info = {}) {
    this.spectating = true;
    this.spectateOver = false; this.spectateEndedLabel = '';
    this.spectateInfo = null; this.spectateTarget = ''; this.spectateSnap = true;
    this.ended = false; this.finishNotified = false; this.summary = null;
    this.joinedActive = false; this.pendingJoin = false; this.isHost = false; this.hostPid = null; this.hostGraceUntil = Infinity;
    this.offline = false; this.offlineBots = [];
    this.closeUpgradePick();
    clearTimeout(this.finisherTimer); this.finisherTimer = null; this.finisherPending = false;
    this.outShots.length = 0; this.outEvents.length = 0; this.keys.clear();
    this.mouse.left = false; this.mouse.right = false;
    this.dom.hud?.classList.add('spectating');
    this.setVisible('spectate-bar', true);
    this.opts.onEnterGame?.();
    this.spectateAttach(info);
  }

  // Build the deterministic mine for the watched match. A lobby room waits until it launches.
  spectateAttach(info = {}) {
    const mapId = info.mapId || ((info.mode === 'coop' || info.mode === 'raid') ? 'abyss' : 'arena');
    const rules = info.rules || {};
    const live = !!(Number(info.matchId) > 0 && Number(info.seed) > 0 && info.mode);
    this.spectateInfo = { ...info, mapId, rules };
    this.spectateLive = false; this.spectateOver = false; this.spectateEndedLabel = '';
    this.spectateTarget = ''; this.spectateSnap = true;
    this.ended = false; this.finishNotified = false; this.summary = null;
    this.isHost = false; this.hostPid = null; this.joinedActive = false; this.pendingJoin = false;
    this.helloCooldown = 0; this.syncRetryAt = 0; this.musicAcc = 0; this.musicIntensity = -1; this.emAcc = 0;
    if (!live) {
      // Waiting in a lobby: keep the current backdrop and watch for the server 'started' event.
      if (this.spectateWaiting) return;
      this.spectateWaiting = true;
      this.matchActive = false; this.matchId = 0;
      this.updateSpectateBar();
      return;
    }
    this.spectateWaiting = false;
    this.matchId = Number(info.matchId); this.worldSeed = info.seed;
    this.matchMode = info.mode; this.matchDifficulty = info.difficulty || 'pilot';
    this.screenMode = 'match';
    this.setupWorldVisuals(createWorld(info.seed, info.mode, this.matchDifficulty, { mapId, rules }), { hero: false });
    this.pendingInfo = { ...this.spectateInfo };
    this.initializeRuntime();
    this.resetBotsForNewMatch();
    this.matchActive = true; this.ended = false; this.finishNotified = false;
    this.joinedActive = false; this.pendingJoin = false;
    this.isHost = false; this.hostPid = null;
    this.camera.fov = clamp(Number(this.settings.fov) || 78, 60, 110) + 4; this.camera.updateProjectionMatrix();
    this.setVisible('waiting-overlay', false);
    this.musicIntensity = -1;
    this.updateSpectateBar();
    this.sendSpectateHello();
    try { this.audio.init?.(); this.audio.startEngine?.(); } catch { /* audio is optional */ }
  }

  // Called by the app when the watched lobby launches a match.
  spectateStart(info = {}) {
    if (!this.spectating) return;
    this.spectateAttach(info);
  }

  // Called by the app when the server publishes the room result.
  spectateEnded(summary = null) {
    if (!this.spectating) return;
    const outcome = String(summary?.outcome || '');
    this.spectateOver = true;
    this.spectateEndedLabel = outcome === 'complete' ? 'MISSION COMPLETE'
      : outcome === 'failed' ? 'MISSION FAILED'
        : outcome === 'anarchy' ? 'MATCH OVER' : '';
    this.helloCooldown = 3.6;
    this.updateSpectateBar();
  }

  activateSpectateFromSync(data, now) {
    if (!this.world || !this.hostSim) return;
    this.spectateLive = true; this.spectateWaiting = false;
    this.matchActive = true; this.ended = false; this.spectateOver = false; this.spectateEndedLabel = '';
    this.elapsed = clamp(Number(data.el) || 0, 0, 3600);
    if (typeof data.i === 'string' && data.i) this.hostPid = data.i;
    this.setVisible('waiting-overlay', false);
    this.musicIntensity = -1;
    this.syncSpectateState();
    this.ensureSpectateTarget(true);
    this.updateSpectateBar();
  }

  // Apply a host batch while spectating: snapshots, events and pilot positions only.
  handleSpectateBatch(data, from, rec, now) {
    if (!this.spectateLive || !this.hostSim || !this.world) return;
    const fromConn = this.inboundConn || '';
    const host = this.computeHostPid(now) || this.hostPid || data.i;
    if (from === host && !this.spectateOver) {
      if (Array.isArray(data.b)) this.hostSim.applySnapshots(data.b, true);
      if (Array.isArray(data.g)) this.hostSim.applyMeta(data.g);
      this.applyHostExtras(data);
      this.hostPid = host;
      if (Array.isArray(data.e) && data.e.length) this.spawnEnemyShots(data.e);
    }
    if (Array.isArray(data.s)) this.spawnRemoteShots(data.s, from);
    if (Array.isArray(data.ev)) {
      for (const ev of data.ev) if (this.spectateEventVisible(ev)) this.handleRemoteEvent(ev, from, now, fromConn);
    }
    if (Array.isArray(data.p)) this.applyPackToPlayer(rec, data.p, now);
    this.syncSpectateState();
  }

  // Gameplay events that are safe to replay for a viewer with no ship (no requests, no mission end).
  spectateEventVisible(ev) {
    if (!Array.isArray(ev) || !ev.length) return false;
    const kind = String(ev[0] || '');
    return ['r_hit', 'r_kill', 'r_spawn', 'boss_phase', 'boss_down', 'boss_awake', 'reactor_down', 'flare', 'p_death',
      'pickup', 'escaped', 'relay_hit', 'relay_down', 'wave_start', 'wave_clear', 'bot_boom', 'intel', 'ult',
      'prop_hit', 'prop_down', 'core_take', 'core_drop', 'core_done', 'mine_event', 'mine_event_end', 'blackbox',
      'drill_done'].includes(kind);
  }

  // Mirror host-simulated state onto the fields the renderer and lights use.
  syncSpectateState() {
    if (!this.spectating || !this.hostSim || !this.world) return;
    this.reactorHp = this.isPve() ? this.hostSim.reactorHp : this.reactorMax;
    this.escapeActive = (this.matchMode === 'coop' || this.matchMode === 'raid') && !!this.hostSim.escapeActive;
    this.escapeRemaining = this.hostSim.escapeRemaining;
    this.bossPhase = Math.max(this.bossPhase || 0, Number(this.hostSim.bossPhase) || 0);
    if (this.exitPad) this.exitPad.setUnlocked((this.matchMode === 'coop' || this.matchMode === 'raid') && !!this.hostSim.escapeActive);
  }

  spectateRoster() {
    const now = performance.now();
    const list = [];
    for (const pl of this.players.values()) {
      if (!pl || !pl.joined) continue;
      if (!pl.online && now - Math.max(pl.lastRecv || 0, pl.metaAt || 0) > 8000) continue;
      list.push(pl);
    }
    list.sort((a, b) => ((a.joinOrder ?? 99) - (b.joinOrder ?? 99)) || String(a.pid).localeCompare(String(b.pid)));
    return list;
  }

  ensureSpectateTarget(force = false) {
    const list = this.spectateRoster();
    if (!list.length) { this.spectateTarget = ''; return; }
    const cur = list.find((p) => p.pid === this.spectateTarget) || null;
    const aliveExists = list.some((p) => p.alive);
    if (!force && cur && (!aliveExists || cur.alive)) return;
    const pick = list.find((p) => p.alive) || list[0];
    if (!cur || cur.pid !== pick.pid) { this.spectateTarget = pick.pid; this.spectateSnap = true; }
  }

  cycleSpectateTarget(dir = 1) {
    const list = this.spectateRoster();
    if (!list.length) return;
    const i = Math.max(0, list.findIndex((p) => p.pid === this.spectateTarget));
    const next = list[(i + (dir < 0 ? -1 : 1) + list.length) % list.length];
    this.spectateTarget = next.pid; this.spectateSnap = true;
    this.updateSpectateBar();
    try { this.audio.ui?.(); } catch { /* audio is optional */ }
  }

  updateSpectateBar() {
    const dom = this.dom;
    if (!dom.spectateBar) return;
    dom.spectateBar.classList.toggle('hidden', !this.spectating);
    if (!this.spectating) return;
    if (dom.spectateHint) dom.spectateHint.textContent = this.spectateOver ? t('spectate.endedHint') : t('spectate.hint');
    if (!dom.spectateName) return;
    if (this.spectateOver) {
      dom.spectateName.textContent = this.spectateEndedLabel ? `${this.spectateEndedLabel} — ${t('spectate.ended')}` : t('spectate.ended');
      return;
    }
    if (this.spectateWaiting) { dom.spectateName.textContent = t('spectate.waitingStart'); return; }
    if (!this.spectateLive) { dom.spectateName.textContent = t('spectate.connecting'); return; }
    const list = this.spectateRoster();
    const rec = list.find((p) => p.pid === this.spectateTarget) || null;
    if (!rec) { dom.spectateName.textContent = t('spectate.noPilots'); return; }
    const suffix = list.length > 1 ? ` · ${list.indexOf(rec) + 1}/${list.length}` : '';
    dom.spectateName.textContent = t('spectate.watching', { name: String(rec.name || 'PILOT').toUpperCase() }) + suffix;
  }

  // Chase camera behind the watched pilot; orbits the reactor when nobody is flying yet.
  updateSpectateCamera(dt) {
    this.ensureSpectateTarget();
    const rec = this.players.get(this.spectateTarget);
    const baseFov = clamp(Number(this.settings.fov) || 78, 60, 110) + 4;
    if (!rec) {
      const rp = this.world?.reactorPos || REACTOR_POS;
      _v1.set(rp[0] + Math.sin(this.time * 0.14) * 30, rp[1] + 12, rp[2] + Math.cos(this.time * 0.14) * 30);
      this.camera.position.lerp(_v1, 1 - Math.exp(-2 * dt));
      _v2.set(rp[0], rp[1], rp[2]);
      this.camera.lookAt(_v2);
      this.camera.fov += (baseFov - this.camera.fov) * (1 - Math.exp(-4 * dt));
      this.camera.updateProjectionMatrix();
      return;
    }
    const pos = rec.hasRender ? rec.pos : rec.targetPos;
    const quat = rec.hasRender ? rec.quat : rec.targetQuat;
    _v1.set(0, 3.4, 12.5).applyQuaternion(quat);
    _v2.copy(pos).add(_v1);
    if (this.spectateSnap) { this.camera.position.copy(_v2); this.spectateSnap = false; }
    else this.camera.position.lerp(_v2, 1 - Math.exp(-7 * dt));
    _v1.set(0, 1.0, -10).applyQuaternion(quat).add(pos);
    this.camera.lookAt(_v1);
    this.camera.fov += (baseFov - this.camera.fov) * (1 - Math.exp(-4 * dt));
    this.camera.updateProjectionMatrix();
  }

  updateSpectate(dt, now) {
    if (this.spectateWaiting || !this.world || !this.hostSim) {
      // Lobby spectate: slow orbit on the menu backdrop while the crew gets ready.
      const a = this.time * 0.05;
      this.camera.position.set(Math.sin(a) * 34, 15 + Math.sin(this.time * 0.3) * 2, Math.cos(a) * 34);
      _v2.set(0, 6, 0);
      this.camera.lookAt(_v2);
      this.camera.fov += (66 - this.camera.fov) * (1 - Math.exp(-4 * dt));
      this.camera.updateProjectionMatrix();
      this.helloCooldown -= dt;
      if (this.helloCooldown <= 0 && this.transport) { this.helloCooldown = 1.2; this.sendSpectateHello(); }
      this.spectateHudAcc = (this.spectateHudAcc || 0) + dt;
      if (this.spectateHudAcc >= 0.2) { this.spectateHudAcc = 0; this.updateSpectateBar(); }
      return;
    }
    this.helloCooldown -= dt;
    if (!this.spectateOver && this.helloCooldown <= 0) {
      this.helloCooldown = this.spectateLive ? 2.8 : 1.1;
      this.sendSpectateHello();
    }
    this.updateBotsVisual(dt);
    this.updateRemotePlayers(dt, now);
    this.updateRemoteShots(dt);
    this.updateEnemyShots(dt, now);
    this.updateFlares(dt);
    this.updateSpectateCamera(dt);
    this.syncSpectateState();
    this.musicAcc += dt;
    if (this.musicAcc >= 0.5) {
      this.musicAcc = 0;
      if (this.audio && typeof this.audio.setIntensity === 'function') {
        const level = musicIntensityFor({ escapeActive: !!this.escapeActive, bossPhase: this.bossPhase || 0 });
        if (level !== this.musicIntensity) { this.musicIntensity = level; try { this.audio.setIntensity(level); } catch { /* audio is optional */ } }
      }
    }
    this.emAcc += dt;
    if (this.emAcc >= 0.6) {
      this.emAcc = 0;
      if (this.escapeActive) this.effects.spawnEmbers?.(this.world.reactorPos, 0xff7a3d, 12, 2.6);
    }
    this.spectateHudAcc = (this.spectateHudAcc || 0) + dt;
    if (this.spectateHudAcc >= 0.15) { this.spectateHudAcc = 0; this.updateSpectateBar(); }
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

  // Survival wave bonuses go to every pilot on every client, so the host's copy of a guest's score matches the guest's own.
  awardPilotsScore(amount) {
    this.ensureScore(this.pid).score += amount;
    for (const pl of this.players.values()) if (!pl.bot) this.ensureScore(pl.pid).score += amount;
  }

  teamOf(pid) {
    if (!pid) return 0;
    if (pid === this.pid) return this.team || 0;
    return this.players.get(pid)?.team ?? 0;
  }

  winDetailFor(killerPid) {
    if (this.matchMode === 'team') return `team:${this.teamOf(killerPid)}`;
    return String(killerPid || '');
  }

  participantCount() {
    const now = performance.now();
    let n = this.joinedActive ? 1 : 0;
    for (const pl of this.players.values()) {
      if (!pl.joined || !pl.online) continue;
      if (now - Math.max(pl.lastRecv, pl.metaAt) > 5000) continue;
      n++;
    }
    return Math.max(1, n);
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
    rec.shield = clamp(+p[10] || 0, 0, this.maxShield());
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
    const consider = (pid, j, joined, online, isSelf, rejoinedAt = 0) => {
      if (!joined || !online) return;
      if (isSelf && j > 0 && now < this.hostGraceUntil) return;
      if (isSelf && now < this.rejoinHoldUntil) return;
      // A pilot who just reconnected waits briefly while they resync before taking command back.
      if (!isSelf && rejoinedAt && now - rejoinedAt < REJOIN_SETTLE_MS) return;
      if (j < bestJ || (j === bestJ && pid < bestP)) { best = pid; bestJ = j; bestP = pid; }
    };
    if (this.joinedActive) consider(this.pid, this.joinOrder, true, true, true);
    for (const pl of this.players.values()) {
      consider(pl.pid, pl.joinOrder, pl.joined, pl.online || (now - pl.lastRecv < 1200), false, pl.rejoinedAt || 0);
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
    const ffaQ = [0, -Math.SQRT1_2, 0, Math.SQRT1_2];
    const list = this.matchMode === 'anarchy'
      ? this.world.arenaSpawns.map((p) => ({ p, q: ffaQ }))
      : this.matchMode === 'team'
        ? (this.team === 1 ? this.world.teamSpawns : this.world.startSpawns.map((s) => s.p)).map((p) => ({ p, q: ffaQ }))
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
    const rejoined = this.socketLost;
    this.socketLost = false;
    if (this.screenMode !== 'match' && !this.spectating) return;
    if (this.spectating) {
      this.helloCooldown = 0; this.syncRetryAt = 0;
      if (this.screenMode === 'match' && !this.spectateWaiting) this.sendSpectateHello();
      return;
    }
    const now = performance.now();
    if (this.pendingJoin) {
      this.helloCooldown = 0; this.syncRetryAt = 0;
      if (rejoined) {
        this.joinRequestedAt = now;
        this.setVisible('waiting-overlay', true);
        if (this.dom.waitingText) this.dom.waitingText.textContent = 'LINK RESTORED — LINKING WITH CREW…';
        this.addToast('LINK RESTORED — RELINKING WITH CREW', 'good');
      }
      this.sendHello(false, true);
      this.opts.onRequestPresence?.();
      return;
    }
    if (!this.matchActive || this.ended) return;
    if (!rejoined) {
      this.sendHello(true, false);
      if (this.isHost) this.netAcc = NET_TICK;
      return;
    }
    // The link came back mid-mission. Hold off taking command so an acting host
    // can answer the hello with a full sync, then resume normal host election.
    const others = [...this.players.values()].some((pl) => pl.joined && (pl.online || now - pl.lastRecv < 1200));
    if (others) this.rejoinHoldUntil = now + REJOIN_SETTLE_MS;
    this.helloCooldown = 0; this.syncRetryAt = 0;
    this.addToast('LINK RESTORED — RESYNCING CREW', 'good');
    this.sendHello(true, true);
    this.opts.onRequestPresence?.();
    this.updateHost(now, true);
    clearTimeout(this.rejoinTimer);
    this.rejoinTimer = setTimeout(() => {
      this.rejoinTimer = null;
      if (this.screenMode !== 'match' || !this.matchActive || this.ended) return;
      this.rejoinHoldUntil = 0;
      this.updateHost(performance.now(), true);
      if (this.isHost && this.hostSim) this.sendBatch(true);
    }, REJOIN_SETTLE_MS + 120);
  }

  onSocketDisconnected() {
    this.socketLost = true;
    if (this.screenMode !== 'match' || this.ended) return;
    this.addToast('LINK INTERRUPTED — RECONNECTING', 'warn');
    if (this.pendingJoin && this.dom.waitingText) this.dom.waitingText.textContent = 'LINK LOST — RECONNECTING…';
  }

  sendHello(active, wantSync) {
    this.transport?.broadcast('hello', {
      i: this.pid, j: this.joinOrder, n: this.name, c: this.color, t: this.team || 0,
      a: active ? 1 : 0, w: wantSync ? 1 : 0, k: this.identity,
    });
  }

  // Spectators only ask the host for a sync; they never claim a crew slot (a:0, spec:1, j:999).
  sendSpectateHello() {
    if (!this.spectating || !this.transport) return;
    this.transport.broadcast('hello', { i: this.pid, j: 999, n: this.name, c: this.color, t: 0, a: 0, w: 1, spec: 1 });
  }

  sendBatch(force = false) {
    // Spectators are read-only: never send gameplay batches.
    if (this.spectating) { this.outShots.length = 0; this.outEvents.length = 0; return; }
    // No transport (offline/practice) or no ship yet: drop queued shots and events so they do not pile up.
    if (!this.transport || !this.me) { this.outShots.length = 0; this.outEvents.length = 0; return; }
    if (!force && (!this.matchActive || this.ended || this.pendingJoin)) return;
    const shots = this.outShots.splice(0);
    const events = this.outEvents.splice(0);
    const batch = { i: this.pid, j: this.joinOrder, m: this.matchId, p: this.packSelf(), t: this.team || 0 };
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
      const extra = typeof this.hostSim.batchExtra === 'function' ? this.hostSim.batchExtra() : null;
      if (extra && typeof extra === 'object') {
        if (Array.isArray(extra.pr)) batch.pr = extra.pr;
        if (Array.isArray(extra.cr)) batch.cr = extra.cr;
        if (Array.isArray(extra.mx)) batch.mx = extra.mx;
      }
      if (enemy.length) batch.e = enemy;
    }
    const sent = this.transport.broadcast('batch', batch);
    // The realtime socket drops a batch when its send buffer is over 64 KiB. Keep the gameplay
    // events for the next batch while the link is up so guests do not miss kills and wave bonuses.
    // When the link is down they are dropped, so they cannot be replayed twice after a resync.
    if (sent === false && events.length && this.transport.connected === true) {
      this.outEvents.unshift(...events);
      if (this.outEvents.length > 400) this.outEvents.splice(0, this.outEvents.length - 400);
    }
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
    const tm = { [this.pid]: this.team || 0 };
    for (const pl of this.players.values()) if (pl.joined) tm[pl.pid] = pl.team ?? 0;
    const data = {
      t: 'sync', i: this.pid, j: this.joinOrder, to: toPid, m: this.matchId,
      el: Math.round(this.elapsed * 10) / 10, b: this.hostSim.fullSnapshot(), g: this.hostSim.meta(), sc, pk, p: players, tm,
      mapId: this.world?.mapId, rules: this.world ? {
        killLimit: this.world.killLimit, roundMinutes: this.world.roundMinutes, relays: this.world.relaysEnabled,
        botCount: this.world.mode === 'coop' ? (this.world.wingmen || 0) : this.world.botCount,
        crew: this.world.crewScale?.crew || 1, modifier: this.world.modifier || 'none',
      } : null,
    };
    const extra = typeof this.hostSim.batchExtra === 'function' ? this.hostSim.batchExtra() : null;
    if (extra && typeof extra === 'object') {
      if (Array.isArray(extra.pr)) data.pr = extra.pr;
      if (Array.isArray(extra.cr)) data.cr = extra.cr;
      if (Array.isArray(extra.mx)) data.mx = extra.mx;
    }
    this.transport?.broadcast('sync', data);
  }

  onPresence(members) {
    if (this.screenMode !== 'match') return;
    const now = performance.now();
    const set = new Set();
    const conns = new Map();
    for (const m of members || []) {
      const d = m?.data;
      if (!d || typeof d.i !== 'string') continue;
      set.add(d.i);
      if (m.connectionId) conns.set(d.i, m.connectionId);
      if (d.i === this.pid) continue;
      const rec = this.ensurePlayer(d.i, { joinOrder: d.j, name: d.n, color: d.c, team: d.t, identity: d.k });
      if (rec && rec.joinOrder !== d.j && Number.isFinite(d.j)) rec.joinOrder = d.j;
    }
    this.pidConns = conns;
    this.online = set; this.online.add(this.pid);
    for (const pl of this.players.values()) {
      const was = pl.online;
      pl.online = set.has(pl.pid);
      if (was && !pl.online) { pl.offlineAt = now; pl.hasRender = false; pl.rejoinedAt = 0; }
      // A routine ticket renewal briefly drops presence; only a pilot asking for a resync (hello w=1)
      // is treated as rejoined in handleHello().
      if (!pl.online && now - pl.lastRecv > 3500) pl.shipShield = 0;
    }
    if (!this.pendingJoin && this.matchActive) this.updateHost(now);
  }

  handleRealtime(msg) {
    if (!msg || msg.type !== 'broadcast') return;
    if (msg.connectionId && msg.connectionId === this.ownConnectionId) return;
    const data = msg.data;
    if (msg.event === 'hello') this.handleHello(data);
    else if (msg.event === 'batch') {
      // Remember which realtime connection published this batch so host-only events can be checked.
      this.inboundConn = msg.connectionId || '';
      try { this.handleBatch(data); } finally { this.inboundConn = ''; }
    } else if (msg.event === 'sync') this.handleSync(data);
  }

  handleHello(data) {
    if (!data || typeof data !== 'object' || typeof data.i !== 'string' || data.i === this.pid) return;
    if (this.screenMode !== 'match') return;
    const pid = data.i;
    const now = performance.now();
    // Spectators are read-only: answer with a sync, never add them to the crew roster.
    if (data.spec) {
      if (data.w && this.isHost && this.matchActive && !this.ended) {
        setTimeout(() => { if (this.screenMode === 'match' && this.matchActive && this.isHost) this.sendSyncTo(pid); }, 60);
      }
      return;
    }
    let rec = this.ensurePlayer(pid, { joinOrder: data.j, name: data.n, color: data.c, team: data.t, identity: data.k });
    if (!rec) return;
    rec.metaAt = now;
    if (data.a) {
      if (!rec.online || data.w) rec.rejoinedAt = now;
      rec.joined = true; rec.online = true; rec.lastRecv = Math.max(rec.lastRecv, now - 250);
    }
    if (data.w && this.isHost && this.matchActive && !this.ended) {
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
    const fromConn = this.inboundConn || '';
    const rec = this.ensurePlayer(from, { joinOrder: data.j, team: data.t });
    if (!rec) return;
    rec.joined = true; rec.online = true; rec.lastRecv = now; rec.metaAt = now;
    if (this.spectating) { this.handleSpectateBatch(data, from, rec, now); return; }
    if (this.pendingJoin) { this.updateHost(now); return; }
    if (!this.matchActive) return;

    const host = this.computeHostPid(now);
    if (host === from && !this.ended) {
      if (Array.isArray(data.b)) this.hostSim.applySnapshots(data.b, true);
      if (Array.isArray(data.g)) {
        this.hostSim.applyMeta(data.g);
        if (data.g[0] <= 0 && (this.matchMode === 'coop' || this.matchMode === 'raid') && !this.reactorDownHandled) this.handleReactorDown();
      }
      this.applyHostExtras(data);
      this.hostPid = host;
      if (Array.isArray(data.e) && data.e.length) this.spawnEnemyShots(data.e);
    }
    if (Array.isArray(data.s)) this.spawnRemoteShots(data.s, from);
    // Events first: a p_death event needs the victim's record to still read as alive.
    if (Array.isArray(data.ev)) for (const ev of data.ev) this.handleRemoteEvent(ev, from, now, fromConn);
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
    this.applyHostExtras(data);
    if (data.sc && typeof data.sc === 'object') {
      for (const [pid, val] of Object.entries(data.sc)) {
        if (!Array.isArray(val)) continue;
        const sc = this.ensureScore(pid);
        sc.score = clamp(Number(val[0]) || 0, 0, 1e7);
        sc.kills = clamp(Number(val[1]) || 0, 0, 999);
        sc.deaths = clamp(Number(val[2]) || 0, 0, 999);
      }
      // Synced counters were not built from local events, so this client's replay would not match them.
      if (this.replayRecorder) this.replayRecorder.synced = true;
    }
    if (data.tm && typeof data.tm === 'object') {
      for (const [pid, t] of Object.entries(data.tm)) {
        const tv = +t === 1 ? 1 : 0;
        if (pid === this.pid) this.team = tv;
        else {
          const r = this.ensurePlayer(pid);
          if (r && r.team !== tv) { r.team = tv; this.refreshPlayerVisuals(r); }
        }
      }
    }
    if (Array.isArray(data.pk)) {
      this.pickupState.forEach((p) => { p.active = true; p.respawnAt = 0; });
      for (const entry of data.pk) {
        const st = this.pickupState[entry[0]];
        if (st) { st.active = false; st.respawnAt = now + clamp(Number(entry[1]) || 0, 0, 70000); }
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
    if (this.spectating) { this.activateSpectateFromSync(data, now); return; }
    if (this.pendingJoin) this.activateFromSync(data, now);
    else { this.hostPid = this.computeHostPid(now) || data.i; }
  }

  activateFromSync(data, now) {
    if (data.tm && typeof data.tm === 'object' && data.tm[this.pid] !== undefined) this.team = +data.tm[this.pid] === 1 ? 1 : 0;
    const spawn = this.pickSpawnFar();
    this.resetMe(spawn, now);
    this.pendingJoin = false; this.joinedActive = true; this.matchActive = true; this.ended = false;
    this.elapsed = clamp(Number(data.el) || 0, 0, 3600);
    if (this.dom.waitingOverlay) this.dom.waitingOverlay.classList.add('hidden');
    this.setVisible('waiting-overlay', false);
    const coopLike = this.matchMode === 'coop' || this.matchMode === 'raid';
    const live = coopLike && this.hostSim.reactorHp > 0 && !this.hostSim.escapeActive;
    this.exitPad?.setUnlocked(coopLike && !live && this.hostSim.escapeActive);
    if (coopLike && !live) {
      this.reactorDownHandled = true;
      this.hostSim.escapeActive = true;
      this.escapeActive = true; this.escapeRemaining = this.hostSim.escapeRemaining;
      this.audio.setAlarm(true);
      const exitName = (this.world?.cellById?.[this.world.exitCellId]?.name || 'Exit Pad').toUpperCase();
      if (this.matchMode === 'coop' && isHeistObjective(this.world?.objective)) {
        this.showBanner('CORE BREACH', `FULL SQUAD EXTRACT — EVERY LIVING PILOT TO ${exitName}`, 3.6);
      } else if (this.matchMode === 'raid') {
        this.showBanner('LEVIATHAN DOWN', `MELTDOWN — EVERY LIVING PILOT TO ${exitName}`, 3.6);
      } else {
        this.showBanner('REACTOR DESTROYED', `FULL SQUAD EXTRACT — EVERY LIVING PILOT TO ${exitName}`, 3.6);
      }
    }
    this.hostPid = data.i;
    this.hostGraceUntil = now + 2200;
    this.updateHost(now, true);
    this.netAcc = NET_TICK;
    this.audio.startEngine(); this.audio.init();
    this.sendHello(true, false);
    this.opts.onRequestPresence?.();
    const sub = coopLike ? 'Join the fight — all pilots must extract' : this.matchMode === 'survival' ? 'Join the fight — defend the reactor' : this.matchMode === 'team' ? `${TEAM_NAMES[this.team] || TEAM_NAMES[0]} — no friendly fire` : `First to ${this.world?.killLimit || KILL_LIMIT} kills`;
    this.showBanner(this.matchMode === 'anarchy' ? 'ANARCHY' : this.matchMode === 'team' ? 'TEAM ANARCHY' : this.matchMode === 'raid' ? 'LEVIATHAN RAID' : 'CREW LINKED', sub, 2.2);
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
        team: Number.isFinite(+info.team) ? (+info.team === 1 ? 1 : 0) : 0,
        color: PLAYER_COLORS[((j % PLAYER_COLORS.length) + PLAYER_COLORS.length) % PLAYER_COLORS.length],
        online: true, joined: false, offlineAt: 0, rejoinedAt: 0, lastRecv: 0, metaAt: 0,
        pos: new THREE.Vector3(), targetPos: new THREE.Vector3(), vel: new THREE.Vector3(),
        quat: new THREE.Quaternion(), targetQuat: new THREE.Quaternion(),
        shield: this.maxShield(), energy: 100, boost: 100, alive: 1, flags: 0, shipShield: this.maxShield(),
        hasRender: false, ship: null, shipColor: '', label: null, labelBar: null, labelName: null,
        identity: resolveSelection(info.identity || {}, MAX_LEVEL), bot: !!info.bot,
        botAi: null, respawnAt: 0,
      };
      this.players.set(pid, pl);
      this.ensureScore(pid);
      pl.label = this.createNameplate(pl);
    }
    let changed = false;
    if (info.name) { const n = String(info.name).replace(/[<>]/g, '').slice(0, 16).trim(); if (n && n !== pl.name) { pl.name = n; changed = true; } }
    if (info.color && /^#[0-9a-fA-F]{6}$/.test(info.color) && info.color !== pl.color) { pl.color = info.color; changed = true; }
    if (Number.isFinite(+info.joinOrder) && +info.joinOrder !== pl.joinOrder) { pl.joinOrder = +info.joinOrder; if (!info.color) pl.color = PLAYER_COLORS[((pl.joinOrder % 8) + 8) % 8]; changed = true; }
    if (info.team !== undefined && Number.isFinite(+info.team) && (+info.team === 1 ? 1 : 0) !== pl.team) { pl.team = +info.team === 1 ? 1 : 0; changed = true; }
    if (info.identity) {
      const next = resolveSelection(info.identity, MAX_LEVEL);
      const cur = pl.identity || {};
      if (next.shipClass !== cur.shipClass || next.skin !== cur.skin || next.trail !== cur.trail || next.badge !== cur.badge || next.decal !== cur.decal) {
        pl.identity = next; changed = true;
      }
    }
    if (info.bot) pl.bot = true;
    if (changed) this.refreshPlayerVisuals(pl);
    return pl;
  }

  labelFor(pl) {
    const badge = cosmeticById('badges', pl.identity?.badge);
    const decal = cosmeticById('decals', pl.identity?.decal);
    return `${badge?.glyph ? badge.glyph + ' ' : ''}${pl.name}${decal?.glyph ? ' ' + decal.glyph : ''}`;
  }

  createNameplate(pl) {
    const root = byId('nameplates');
    if (!root) return null;
    const el = document.createElement('div');
    el.className = 'nameplate';
    const top = document.createElement('div'); top.className = 'np-top';
    const dot = document.createElement('span'); dot.className = 'np-dot';
    const nm = document.createElement('span'); nm.className = 'np-name'; nm.textContent = this.labelFor(pl);
    top.append(dot, nm);
    const bar = document.createElement('div'); bar.className = 'np-bar';
    const fill = document.createElement('div'); fill.className = 'np-fill';
    bar.append(fill);
    el.append(top, bar);
    el.style.setProperty('--c', this.colorOf(pl.pid) || pl.color);
    el.style.display = 'none';
    root.append(el);
    pl.labelBar = fill; pl.labelName = nm;
    return el;
  }

  shipKeyFor(pl) {
    const color = this.colorOf(pl.pid) || pl.color;
    const idn = pl.identity || {};
    return `${color}|${idn.shipClass || 'vanguard'}|${idn.skin || 'standard'}|${idn.trail || 'ion'}`;
  }

  refreshPlayerVisuals(pl) {
    const color = this.colorOf(pl.pid) || pl.color;
    if (pl.label) {
      pl.label.style.setProperty('--c', color);
      if (pl.labelName) pl.labelName.textContent = this.labelFor(pl);
    }
    if (pl.ship && pl.shipColor !== this.shipKeyFor(pl)) {
      const parent = pl.ship.parent;
      if (parent) parent.remove(pl.ship);
      disposeObject(pl.ship);
      pl.ship = this.makeRemoteShip(pl);
    }
  }

  makeRemoteShip(pl) {
    const color = this.colorOf(pl.pid) || pl.color;
    const idn = pl.identity || resolveSelection({}, MAX_LEVEL);
    const skin = cosmeticById('skins', idn.skin) || COSMETICS.skins[0];
    const trail = cosmeticById('trails', idn.trail) || COSMETICS.trails[0];
    const cls = SHIP_CLASSES[idn.shipClass] || SHIP_CLASSES.vanguard;
    const ship = createShip(color, { hull: skin.hull, dark: skin.dark, trail: trail.color, scale: cls.scale });
    pl.shipColor = this.shipKeyFor(pl);
    ship.traverse((o) => { if (o.isMesh) o.castShadow = true; });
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
    this.offlineBots = [];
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
      if (this.transport) this.outEvents.push(ev);
    }
    // Mission events are emitted by explicit hostEndMatch/broadcastMission calls.
  }

  buffMult() { return performance.now() < this.buffs.quadUntil ? 1.75 : 1; }

  checkExtractionComplete() {
    if (!this.isHost || this.ended || (this.matchMode !== 'coop' && this.matchMode !== 'raid') || !this.hostSim || !this.matchActive) return;
    if (this.hostSim.reactorHp > 0 || !this.hostSim.escapeActive) return;
    const now = performance.now();
    const active = [];
    if (this.joinedActive) active.push({ pid: this.pid, living: !!(this.me?.alive || this.hostSim.escaped.has(this.pid)) });
    for (const pl of this.players.values()) {
      if (!pl.joined || !pl.online) continue;
      if (now - Math.max(pl.lastRecv, pl.metaAt) > 5000) continue;
      active.push({ pid: pl.pid, living: !!(pl.alive || this.hostSim.escaped.has(pl.pid)) });
    }
    const living = active.filter((a) => a.living);
    if (!living.length) return;
    if (living.every((a) => this.hostSim.escaped.has(a.pid))) {
      const list = [...this.hostSim.escaped];
      this.hostEndMatch('complete', list[list.length - 1] || this.pid);
    }
  }

  roundWinnerDetail() {
    if (this.matchMode === 'team') {
      const a = teamKills(this, 0), b = teamKills(this, 1);
      if (a !== b) return a > b ? 'team:0' : 'team:1';
      let sa = 0, sb = 0;
      for (const pid of [this.pid, ...this.players.keys()]) {
        if (!pid) continue;
        if (this.teamOf(pid) === 0) sa += this.ensureScore(pid).score; else sb += this.ensureScore(pid).score;
      }
      return sa >= sb ? 'team:0' : 'team:1';
    }
    let best = null;
    const consider = (pid) => {
      if (!pid) return;
      const s = this.ensureScore(pid);
      if (!best) { best = { pid, k: s.kills, d: s.deaths, sc: s.score }; return; }
      if (s.kills > best.k || (s.kills === best.k && s.deaths < best.d) || (s.kills === best.k && s.deaths === best.d && s.score > best.sc)) best = { pid, k: s.kills, d: s.deaths, sc: s.score };
    };
    consider(this.pid);
    for (const pl of this.players.values()) if (pl.joined || pl.online) consider(pl.pid);
    return best?.pid || this.pid;
  }

  reviveLocal(reviverPid, now) {
    if (!this.me || this.me.alive || !this.isPve() || this.ended) return;
    const spawn = { p: [this.deathPos.x, this.deathPos.y, this.deathPos.z], q: [this.deathQuat.x, this.deathQuat.y, this.deathQuat.z, this.deathQuat.w] };
    const invuln = now + 2600;
    this.resetMe(spawn, invuln, true);
    this.me.shield = Math.min(this.maxShield(), 65); this.me.energy = Math.max(this.me.energy, 70); this.me.invulnUntil = invuln;
    this.me.respawnAt = 0;
    this.extracted = false;
    this.setVisible('respawn-overlay', false);
    this.spawnSparkBurst(this.me.p, '#7dff7a', 18, 5);
    this.addToast(t('game.toast.shipRevived', { shield: Math.round(this.me.shield) }), 'good');
    this.addFeed(`${reviverPid && reviverPid !== this.pid ? this.nameOf(reviverPid) : 'AN ALLY'} REVIVED ${this.name}`, 'good');
    this.audio.escape();
    this.netAcc = NET_TICK;
  }

  sendPing() {
    if (!this.matchActive || this.ended || !this.me || !this.me.alive) return;
    const now = performance.now();
    if (now - (this.lastPingAt || 0) < 1200) return;
    this.lastPingAt = now;
    const fwd = _v1.set(0, 0, -1).applyQuaternion(this.me.q);
    const pos = [this.me.p.x + fwd.x * 55, this.me.p.y + fwd.y * 55, this.me.p.z + fwd.z * 55];
    const label = this.isPve() ? (this.matchMode === 'coop' && this.reactorHp <= 0 ? 'EXIT ROUTE' : 'ATTACK HERE') : 'CONTACT';
    const color = this.isPve() ? '#ffe066' : this.matchMode === 'team' ? TEAM_COLORS[this.team] : '#ff8a8f';
    const ev = ['ping', this.pid, r2(pos[0]), r2(pos[1]), r2(pos[2]), label, color];
    this.addPing(this.pid, [pos[0], pos[1], pos[2]], label, color, false);
    this.outEvents.push(ev);
    this.audio.tone({ type: 'sine', freq: 880, endFreq: 1320, dur: 0.14, gain: 0.05 });
  }

  addPing(pid, pos, label, color, announce = true) {
    const cleanPos = [clamp(+pos[0] || 0, -1000, 1000), clamp(+pos[1] || 0, -1000, 1000), clamp(+pos[2] || 0, -1000, 1000)];
    const now = performance.now();
    // One active ping per pilot.
    this.pings = this.pings.filter((p) => p.pid !== pid && p.until > now);
    this.pings.push({ pid: pid || '', pos: cleanPos, label: String(label || 'PING').toUpperCase().slice(0, 16), color: /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : '#ffe066', until: now + 9000 });
    if (this.pings.length > 10) this.pings.shift();
    if (announce && pid !== this.pid) {
      this.addFeed(`${this.nameOf(pid)} PINGS ${String(label || 'A LOCATION').toUpperCase()}`, 'info');
      this.audio.tone({ type: 'sine', freq: 760, endFreq: 1040, dur: 0.1, gain: 0.035 });
    }
  }

  sendRadio(code) {
    if (!this.matchActive || this.ended || !this.me || !this.me.alive) return;
    const now = performance.now();
    if (now - (this.lastRadioAt || 0) < 1300) return;
    this.lastRadioAt = now;
    this.outEvents.push(['radio', this.pid, code]);
    this.handleRadio(code, this.pid, true);
  }

  handleRadio(code, pid, self = false) {
    const line = RADIO_LINES[code] || String(code || '').toUpperCase().slice(0, 20);
    const who = self ? t('game.toast.you') : this.nameOf(pid);
    this.addFeed(`${who}: ${line}`, self ? 'self' : 'kill');
    this.addToast(t('game.toast.chatLine', { who, line }), self ? 'info' : 'warn');
    this.flashRadioCue(line, who);
    if (!self) this.audio.tone({ type: 'square', freq: code === 'help' ? 420 : 620, endFreq: code === 'help' ? 360 : 760, dur: 0.14, gain: 0.035 });
  }

  updatePingMarkers(now) {
    const layer = this.dom.pingLayer; if (!layer) return;
    this.pings = this.pings.filter((p) => p.until > now);
    const seen = new Set();
    for (const p of this.pings) {
      let el = p.el;
      if (!el || !el.isConnected) {
        el = document.createElement('div'); el.className = 'ping-marker'; layer.append(el); p.el = el;
      }
      seen.add(el);
      _v1.set(p.pos[0], p.pos[1], p.pos[2]);
      const dist = _v1.distanceTo(this.camera.position);
      _v1.project(this.camera);
      if (_v1.z > -1 && _v1.z < 1 && Math.abs(_v1.x) < 1.15 && Math.abs(_v1.y) < 1.15) {
        el.style.display = 'flex';
        el.style.left = `${(_v1.x * 0.5 + 0.5) * 100}%`;
        el.style.top = `${(-_v1.y * 0.5 + 0.5) * 100}%`;
        el.style.setProperty('--c', p.color);
        el.textContent = `${p.label} · ${Math.round(dist)}m`;
        el.style.opacity = String(clamp(1.4 - dist / 210, 0.35, 1));
      } else el.style.display = 'none';
    }
    for (const child of [...layer.children]) if (!seen.has(child)) child.remove();
  }

  // Host-authoritative events are accepted only from the local host path or the current host's connection.
  senderIsHost(from, fromConn = '') {
    if (this.isHost || this.offline) return true;
    const hostPid = this.hostPid || this.computeHostPid(performance.now());
    if (!hostPid || from !== hostPid) return false;
    const conn = this.pidConns?.get(hostPid);
    if (fromConn && conn) return fromConn === conn;
    return true;
  }

  handleRemoteEvent(ev, from, now, fromConn = '') {
    if (!Array.isArray(ev) || !ev.length) return;
    const kind = String(ev[0] || '');
    if (HOST_ONLY_EVENTS.has(kind) && !this.senderIsHost(from, fromConn)) return;
    switch (kind) {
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
      case 'reactor_sealed': {
        if (now > (this.lastSealedToastAt || 0)) {
          this.lastSealedToastAt = now + 2600;
          const obj = t(ev[1] === 'drill' ? 'game.obj.drill' : 'game.obj.blackbox');
          this.addToast(t('game.toast.reactorSealed', { obj }), 'warn');
          this.audio.denied();
        }
        break;
      }
      case 'blackbox': {
        if (this.hostSim) this.hostSim.blackboxCollected = true;
        const pid = String(ev[1] || '');
        this.recordReplayEvent('objective', { by: this.replayNameOf(pid) });
        const bp = this.world?.blackbox?.pos || [0, 0, 0];
        this.spawnSparkBurst(bp, '#ffd24a', 18, 6);
        this.audio.pickup(bp);
        if (pid === this.pid) {
          this.addToast('BLACK BOX RECOVERED — REACTOR UNSEALED', 'good');
          this.addFeed('BLACK BOX SECURED — REACTOR CORE EXPOSED', 'good');
        } else {
          this.addFeed(`${this.nameOf(pid)} RECOVERED THE BLACK BOX — REACTOR UNSEALED`, 'good');
          this.addToast('BLACK BOX RECOVERED — REACTOR UNSEALED', 'good');
        }
        break;
      }
      case 'blackbox_req': {
        if (!this.isHost || !this.hostSim || this.matchMode !== 'coop') break;
        this.applyHostEvents(this.hostSim.applyBlackboxCollect(String(ev[1] || '')));
        break;
      }
      case 'drill_done': {
        this.recordReplayEvent('objective');
        if (this.hostSim) { this.hostSim.drillDone = true; this.hostSim.drillProgress = 100; }
        this.showBanner('DRILL COMPLETE', 'REACTOR CORE UNSEALED — DESTROY IT', 2.8);
        this.addToast('DRILL CYCLE COMPLETE — REACTOR UNSEALED', 'good');
        this.addFeed('MINING DRILL FINISHED — REACTOR CORE EXPOSED', 'good');
        this.audio.escape();
        break;
      }
      case 'boss_phase': {
        const botId = ev[1] | 0, phase = ev[2] | 0, label = String(ev[3] || 'PHASE SHIFT');
        const b = this.hostSim?.bots[botId];
        if (b) b.bossPhase = phase;
        this.bossPhase = Math.max(this.bossPhase || 0, phase);
        this.showBanner(this.bossDisplayName(botId), label, 2.6);
        this.addToast(t('game.toast.bossPhase', { label }), 'danger');
        this.addFeed(`BOSS PHASE: ${label}`, 'danger');
        this.audio.setAlarm(true);
        try { if (this.world?.bots?.[botId]?.kind === LEVIATHAN.kind) this.audio.leviathanRoar?.(); } catch { /* audio is optional */ }
        break;
      }
      case 'boss_down': {
        const byPid = String(ev[1] || '');
        if (this.hostSim) this.hostSim.bossDefeated = true;
        const p = this.world?.reactorPos || [0, 0, 0];
        const raidBoss = this.matchMode === 'raid';
        const bossName = raidBoss ? LEVIATHAN.name.toUpperCase() : 'CORE WARDEN PRIME';
        const bossScore = raidBoss ? LEVIATHAN.score : 1500;
        this.bossPhase = 0;
        this.effects.explosion(p, raidBoss ? 2.8 : 3.0, raidBoss ? 0xff4d2e : 0xff2f8f, this.camera);
        this.audio.explosion(2.4, this.me ? this.me.p.distanceTo(_v1.set(p[0], p[1], p[2])) : 60, p);
        this.effects.spawnShockwave?.(p, 0xffb347, 18, 0.9);
        this.showBanner(`${bossName} DESTROYED`, byPid === this.pid ? `BOSS KILL +${bossScore}` : `${this.nameOf(byPid)} LANDED THE KILL`, 2.8);
        this.triggerFinisher(`${bossName} DOWN`);
        this.recordReplayEvent('objective', { by: this.replayNameOf(byPid) });
        break;
      }
      case 'boss_awake': {
        this.raidAwake = true;
        this.showBanner(LEVIATHAN.name.toUpperCase(), 'THE RELAYS ARE DOWN — IT IS AWAKE', 3.0);
        this.addToast('LEVIATHAN AWAKENED', 'danger');
        this.addFeed('THE LEVIATHAN HAS AWAKENED — BRING IT DOWN', 'danger');
        try { this.audio.leviathanRoar?.(); } catch { /* audio is optional */ }
        break;
      }
      case 'reactor_down': {
        if (this.matchMode === 'survival') {
          // Survival loss: robots reached the core and destroyed the reactor.
          if (this.hostSim) this.hostSim.reactorHp = 0;
          this.reactorHp = 0;
          if (this.hostSim) this.hostSim.survivalLost = true;
          this.audio.setAlarm(false);
          this.showBanner('REACTOR DESTROYED', 'SURVIVAL FAILED — THE MINE IS LOST', 3.2);
          this.addFeed('REACTOR DESTROYED — SURVIVAL FAILED', 'danger');
          if (this.isHost && this.matchActive && !this.ended) this.hostEndMatch('failed', 'REACTOR');
          break;
        }
        this.recordReplayEvent('reactor');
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
        const p = this.world?.pickups[id];
        if (st) { st.active = false; st.respawnAt = now + (p?.power ? 45000 : 35000); }
        break;
      }
      case 'exit': {
        const pid = String(ev[1] || '');
        if (!this.isHost || !this.matchActive || this.ended || (this.matchMode !== 'coop' && this.matchMode !== 'raid') || !this.hostSim) break;
        if (this.hostSim.reactorHp > 0 || !this.hostSim.escapeActive || this.hostSim.escaped.has(pid)) break;
        const pl = this.players.get(pid);
        const ep = this.world.exitPos;
        const ex = Number(ev[2]), ey = Number(ev[3]), ez = Number(ev[4]);
        const hasPos = Number.isFinite(ex) && Number.isFinite(ey) && Number.isFinite(ez);
        // The position in the same batch has not been applied yet, so use the coordinates sent with the exit call.
        const atExit = hasPos
          ? Math.hypot(ex - ep[0], ey - ep[1], ez - ep[2]) < (this.world.exitRadius || EXIT_RADIUS) + 3
          : !!(pl && pl.targetPos.distanceTo(_v1.set(ep[0], ep[1], ep[2])) < (this.world.exitRadius || EXIT_RADIUS) + 7);
        if (atExit) {
          this.applyHostEvents(this.hostSim.markEscaped(pid));
          this.checkExtractionComplete();
        }
        break;
      }
      case 'escaped': {
        const pid = String(ev[1] || '');
        this.recordReplayEvent('escape', { by: this.replayNameOf(pid) });
        if (pid === this.pid) {
          this.extracted = true;
          this.addToast('EXIT CONFIRMED — HOLD FOR THE CREW', 'good');
        } else this.addFeed(`${this.nameOf(pid)} REACHED THE EXIT`, 'good');
        break;
      }
      case 'relay_hit': {
        const rid = ev[1] | 0, hp = clamp(+ev[2] || 0, 0, 9999);
        const r = this.hostSim?.relays[rid];
        if (r) { r.hp = hp; r.alive = hp > 0; }
        break;
      }
      case 'relay_down': {
        const rid = ev[1] | 0, byPid = String(ev[2] || '');
        this.recordReplayEvent('relay', { by: this.replayNameOf(byPid) });
        const r = this.hostSim?.relays[rid];
        if (r) { r.hp = 0; r.alive = false; }
        const vis = this.relayVisuals[rid];
        if (vis) {
          const u = vis.userData;
          u.ringMat.color.setHex(0x3a2328); u.coreMat.color.setHex(0x4a2a30); u.glow.material.opacity = 0.08;
          this.effects.explosion([r?.pos?.[0] ?? 0, r?.pos?.[1] ?? 0, r?.pos?.[2] ?? 0], 1.6, 0x58e9ff, this.camera);
        }
        if (byPid === this.pid) this.addToast('SHIELD RELAY DESTROYED — REACTOR EXPOSED', 'good');
        else this.addFeed(`${this.nameOf(byPid)} DESTROYED A SHIELD RELAY`, 'kill');
        this.queueUpgradePick('SHIELD RELAY DESTROYED — PICK AN UPGRADE');
        break;
      }
      case 'relay_hit_req': {
        if (!this.isHost || !this.hostSim || (this.matchMode !== 'coop' && this.matchMode !== 'raid')) break;
        this.applyHostEvents(this.hostSim.applyRelayHit(ev[1] | 0, clamp(+ev[2] || 0, 0, 200), String(ev[3] || '')));
        break;
      }
      case 'revive_req': {
        const targetPid = String(ev[1] || ''), reviverPid = String(ev[2] || '');
        if (!this.isPve() || targetPid !== this.pid || !this.me || this.me.alive) break;
        if (!reviverPid || reviverPid === this.pid) break;
        const r = this.players.get(reviverPid);
        if (!r || now - r.lastRecv > 5000 || r.targetPos.distanceTo(this.deathPos) > REVIVE_CHECK_RANGE) break;
        this.reviveLocal(reviverPid, now);
        break;
      }
      case 'ping': {
        this.addPing(String(ev[1] || ''), [ev[2], ev[3], ev[4]], String(ev[5] || 'PING'), ev[6], true);
        break;
      }
      case 'radio': {
        this.handleRadio(String(ev[2] || ''), String(ev[1] || from), false);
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
      case 'wave_start': {
        const n = Math.max(1, ev[1] | 0);
        if (this.matchMode === 'survival' && n >= SUDDEN_DEATH.wave) {
          this.showBanner(SUDDEN_DEATH.label, 'CORE WARDEN PRIME HAS ENTERED THE MINE', 3.0);
          this.addToast(`${SUDDEN_DEATH.label} — BOSS WAVE`, 'danger');
          this.addFeed('SUDDEN DEATH — DESTROY CORE WARDEN PRIME AND ITS ESCORTS', 'danger');
          try { this.audio.leviathanRoar?.(); } catch { /* audio is optional */ }
          break;
        }
        this.showBanner(`WAVE ${n}`, this.matchMode === 'survival' ? `DEFEND THE REACTOR // ${SURVIVAL.waves} WAVES TOTAL` : 'INCOMING', 2.2);
        this.addToast(t('game.toast.waveIncoming', { n }), 'warn');
        this.addFeed(`WAVE ${n} — HOSTILE ROBOTS INBOUND`, 'danger');
        if (this.matchMode === 'survival') this.audio.tone?.({ type: 'sawtooth', freq: 300, endFreq: 460, dur: 0.4, gain: 0.05 });
        break;
      }
      case 'wave_clear': {
        const n = Math.max(0, ev[1] | 0);
        this.audio.tone?.({ type: 'triangle', freq: 520, endFreq: 880, dur: 0.25, gain: 0.045 });
        if (n > 0) {
          this.awardPilotsScore(SURVIVAL.winScore);
          this.addToast(t('game.toast.waveCleared', { n, score: SURVIVAL.winScore }), 'good');
          this.addFeed(`WAVE ${n} CLEARED — REACTOR HOLDING`, 'good');
          this.audio.kill?.();
        }
        const totalWaves = this.world?.survival?.waves || SURVIVAL.waves;
        if (n > 0 && n % SURVIVAL.upgradeEvery === 0 && n < totalWaves) this.queueUpgradePick(`WAVE ${n} CLEARED — PICK AN UPGRADE`);
        break;
      }
      case 'survival_win': {
        this.recordReplayEvent('objective');
        this.audio.setAlarm(false);
        if (this.isHost && this.matchActive && !this.ended) this.hostEndMatch('complete', this.pid);
        break;
      }
      case 'bot_boom': {
        const bx = +ev[1] || 0, by = +ev[2] || 0, bz = +ev[3] || 0;
        const radius = clamp(+ev[4] || 8, 1, 30), bdmg = clamp(+ev[5] || 10, 0, 200);
        this.effects.explosion([bx, by, bz], 1.2, 0xffa53d, this.camera);
        this.effects.spawnBurst([bx, by, bz], 0xffc46a, 12, 10, 0.4);
        const d = this.me ? this.me.p.distanceTo(_v1.set(bx, by, bz)) : 60;
        if (d < 70) this.audio.explosion(1.1, d, [bx, by, bz]);
        if (this.me && this.me.alive && !this.ended && now >= this.me.invulnUntil && d <= radius) {
          this.applyLocalDamage(bdmg, null, null, now, new THREE.Vector3(bx, by, bz));
        }
        break;
      }
      case 'intel': {
        const pid = String(ev[1] || '');
        if (this.hostSim) this.hostSim.intelCollected = true;
        this.recordReplayEvent('objective', { by: this.replayNameOf(pid) });
        const ip = this.world?.intel?.pos || [0, 0, 0];
        this.spawnSparkBurst(ip, '#ffd24a', 18, 6);
        this.audio.pickup(ip);
        this.ensureScore(pid).score += INTEL.score;
        if (pid === this.pid) {
          this.addToast(t('game.toast.intelRecovered', { score: INTEL.score }), 'good');
          this.addFeed(`${this.name} RECOVERED THE INTEL CORE +${INTEL.score}`, 'self');
        } else {
          this.addToast('INTEL CORE RECOVERED', 'good');
          this.addFeed(`${this.nameOf(pid)} RECOVERED THE INTEL CORE`, 'kill');
        }
        break;
      }
      case 'intel_req': {
        if (!this.isHost || !this.hostSim || !this.isPve()) break;
        this.applyHostEvents(this.hostSim.applyIntelCollect(String(ev[1] || '')));
        break;
      }
      case 'ult': {
        const ultKind = String(ev[1] || '');
        const ultPid = String(ev[2] || '');
        const cooldown = ULT_REMOTE_COOLDOWN_MS[ultKind];
        if (!cooldown || !ultPid || ultPid !== from) break;
        const x = clamp(+ev[3] || 0, -1000, 1000), y = clamp(+ev[4] || 0, -1000, 1000), z = clamp(+ev[5] || 0, -1000, 1000);
        const src = this.players.get(ultPid);
        if (!src || !src.alive) break;
        const srcPos = src.hasRender ? src.pos : src.targetPos;
        if (!srcPos || srcPos.distanceToSquared(_v1.set(x, y, z)) > ULT_REMOTE_MAX_DIST * ULT_REMOTE_MAX_DIST) break;
        this.ultSeenAt = this.ultSeenAt || new Map();
        const seenKey = `${ultPid}:${ultKind}`;
        if (now - (this.ultSeenAt.get(seenKey) ?? -1e12) < cooldown) break;
        this.ultSeenAt.set(seenKey, now);
        this.handleUltEvent(ultKind, ultPid, x, y, z, now);
        break;
      }
      case 'prop_hit_req': {
        if (!this.isHost || !this.hostSim || typeof this.hostSim.applyPropHit !== 'function') break;
        const shooter = this.players.get(from);
        if (!shooter || !shooter.alive) break;
        const propId = String(ev[1] || '');
        const prop = this.propState?.get(propId);
        if (!prop || !prop.alive) break;
        const shooterPos = shooter.hasRender ? shooter.pos : shooter.targetPos;
        if (!shooterPos || shooterPos.distanceTo(_v1.set(prop.pos[0], prop.pos[1], prop.pos[2])) > PROP_HIT_RANGE) break;
        const propDmg = clamp(+ev[2] || 0, 0, PROP_HIT_MAX_DMG);
        if (propDmg <= 0) break;
        this.propReqLog = this.propReqLog || new Map();
        const recent = (this.propReqLog.get(from) || []).filter((ts) => now - ts < 1000);
        if (recent.length >= PROP_HIT_MAX_PER_SEC) break;
        recent.push(now); this.propReqLog.set(from, recent);
        // The sender pid is always the batch sender, never a pid claimed in the payload.
        const propEvents = this.hostSim.applyPropHit(propId, propDmg, from, now);
        if (Array.isArray(propEvents) && propEvents.length) this.applyHostEvents(propEvents);
        break;
      }
      case 'prop_hit': {
        const id = String(ev[1] || '');
        const hp = Math.max(0, Math.round(+ev[2] || 0));
        const st = this.propState?.get(id);
        if (st) st.hp = hp;
        break;
      }
      case 'prop_down': {
        const id = String(ev[1] || ''), type = String(ev[2] || 'fuel');
        const pos = [clamp(+ev[3] || 0, -1000, 1000), clamp(+ev[4] || 0, -1000, 1000), clamp(+ev[5] || 0, -1000, 1000)];
        const byPid = String(ev[6] || '');
        const blastRadius = clamp(+ev[7] || 0, 0, 40);
        const shipDmg = clamp(+ev[9] || 0, 0, 200);
        const score = clamp(+ev[10] || 0, 0, 1000);
        const def = PROPS[type] || PROPS.fuel;
        this.markPropDown(id);
        const dist = this.me ? this.me.p.distanceTo(_v1.set(pos[0], pos[1], pos[2])) : 60;
        if (blastRadius > 0) {
          this.effects.explosion(pos, 1.7, def.color, this.camera);
          this.effects.spawnShockwave?.(pos, def.color, 10, 0.6);
          this.audio.explosion(1.5, dist, pos);
          if (dist < 60) this.shake = Math.min(1.8, this.shake + 0.4 * (1 - dist / 60));
          if (this.me && this.me.alive && !this.ended && this.matchActive && dist <= blastRadius && shipDmg > 0) {
            this.applyLocalDamage(shipDmg, null, null, now, pos);
          }
        } else {
          this.spawnSparkBurst(pos, def.color, 16, 8);
          if (dist < 50) this.audio.explosion(0.7, dist, pos);
        }
        if (byPid === this.pid && score > 0) {
          this.ensureScore(this.pid).score += score;
          this.addToast(`${def.name.toUpperCase()} +${score}`, 'good');
          this.addFeed(`YOU ▸ ${def.name.toUpperCase()} +${score}`, 'self');
        }
        this.recordReplayEvent('prop', { by: this.replayNameOf(byPid) });
        break;
      }
      case 'core_take': {
        const pid = String(ev[1] || '');
        this.coreState = 'carried'; this.coreCarrier = pid;
        const hc = this.hostSim?.core;
        if (hc && typeof hc === 'object') { hc.state = 'carried'; hc.carrier = pid; }
        this.recordReplayEvent('core', { by: this.replayNameOf(pid) });
        try { this.audio.corePickup?.(); } catch { /* audio is optional */ }
        if (pid === this.pid) {
          this.addToast('CORE SECURED — RUN IT TO THE LANDING BAY', 'good');
          this.addFeed(`${this.name} PULLED THE REACTOR CORE LOOSE`, 'self');
        } else {
          this.addToast(`${this.nameOf(pid).toUpperCase()} HAS THE CORE`, 'info');
          this.addFeed(`${this.nameOf(pid)} PULLED THE REACTOR CORE LOOSE`, 'kill');
        }
        break;
      }
      case 'core_drop': {
        const x = clamp(+ev[1] || 0, -1000, 1000), y = clamp(+ev[2] || 0, -1000, 1000), z = clamp(+ev[3] || 0, -1000, 1000);
        this.coreState = 'loose'; this.coreCarrier = ''; this.corePos = [x, y, z];
        const hc = this.hostSim?.core;
        if (hc && typeof hc === 'object') { hc.state = 'loose'; hc.carrier = null; hc.pos = [x, y, z]; }
        this.spawnSparkBurst([x, y, z], '#ffd166', 14, 5);
        this.addToast('THE CORE IS LOOSE — GRAB IT', 'warn');
        this.addFeed('REACTOR CORE DROPPED — GRAB IT', 'warn');
        break;
      }
      case 'core_done': {
        const pid = String(ev[1] || '');
        const x = clamp(+ev[2] || 0, -1000, 1000), y = clamp(+ev[3] || 0, -1000, 1000), z = clamp(+ev[4] || 0, -1000, 1000);
        this.coreState = 'delivered'; this.coreCarrier = ''; this.corePos = [x, y, z];
        const hc = this.hostSim?.core;
        if (hc && typeof hc === 'object') { hc.state = 'delivered'; hc.carrier = null; hc.pos = [x, y, z]; }
        this.recordReplayEvent('core', { by: this.replayNameOf(pid) });
        this.effects.spawnShockwave?.([x, y, z], 0xffd166, 12, 0.8);
        this.spawnSparkBurst([x, y, z], '#ffd166', 30, 14);
        this.showBanner('CORE DELIVERED', 'THE REACTOR IS GOING CRITICAL — ESCAPE!', 3.0);
        this.addToast('CORE DELIVERED — BREACH STARTING, ESCAPE', 'good');
        this.addFeed(`${this.replayNameOf(pid).toUpperCase()} DELIVERED THE CORE — REACTOR BREACH`, 'good');
        try { this.audio.corePickup?.(); } catch { /* audio is optional */ }
        break;
      }
      case 'mine_event': {
        this.startMineEvent(String(ev[1] || ''), Number(ev[2]) || 0, Number(ev[3]) || 0, false);
        break;
      }
      case 'mine_event_end': {
        if (this.mineEvent && this.mineEvent.id === String(ev[1] || '')) this.clearMineEvent();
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
    const bt = BOT_TYPES[kind] || (kind === LEVIATHAN.kind ? { name: LEVIATHAN.name, color: LEVIATHAN.eyeColor } : { name: 'Robot', color: 0xff8a4d });
    if (byPid && byPid !== 'ally') this.ensureScore(byPid).score += score;
    if (byPid === this.pid) grantUltCharge(this, ultChargeForKill());
    const dist = this.me ? this.me.p.distanceTo(_v1.set(pos[0], pos[1], pos[2])) : 50;
    this.effects.explosion(pos, kind === LEVIATHAN.kind ? 2.8 : 1.9, bt.color, this.camera);
    this.audio.explosion(1.7, dist, pos);
    if (dist < 60) this.shake = Math.min(1.8, this.shake + 0.45 * (1 - dist / 60));
    if (byPid === this.pid) {
      this.addToast(t('game.toast.botDestroyed', { name: bt.name.toUpperCase(), score }), 'good');
      this.killMarkerUntil = performance.now() + 450;
      this.audio.kill();
      this.addFeed(`YOU ▸ ${bt.name} +${score}`, 'self');
    } else if (byPid) {
      this.addFeed(`${this.nameOf(byPid)} ▸ ${bt.name} +${score}`, 'kill');
    } else {
      this.addFeed(`${bt.name} destroyed`, 'kill');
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
    this.calloutMarks = {};
    const exitName = (this.world?.cellById?.[this.world.exitCellId]?.name || 'Exit Pad').toUpperCase();
    const heistDown = this.matchMode === 'coop' && isHeistObjective(this.world?.objective);
    const raidDown = this.matchMode === 'raid';
    if (heistDown) this.showBanner('CORE BREACH', `FULL SQUAD EXTRACT — EVERY LIVING PILOT TO ${exitName}`, 3.6);
    else if (raidDown) this.showBanner('LEVIATHAN DOWN', `MELTDOWN — EVERY LIVING PILOT TO ${exitName}`, 3.6);
    else this.showBanner('REACTOR DESTROYED', `FULL SQUAD EXTRACT — EVERY LIVING PILOT TO ${exitName}`, 3.6);
    this.addToast(t('game.toast.exitUnlocked', { exit: exitName }), 'warn');
    this.addFeed('REACTOR CORE DESTROYED — ALL LIVING PILOTS MUST EXTRACT', 'danger');
    // A boss kill in the same beat already started its own finisher (for example LEVIATHAN DOWN).
    if (!(this.finisherUntil > performance.now())) this.triggerFinisher('REACTOR CRITICAL');
    const base = this.world.reactorPos;
    this.effects.spawnShockwave?.(base, 0xff5a2a, 18, 0.9);
    const blasts = [[0, 0, 0, 0], [6, 4, -5, 130], [-7, -3, 4, 260], [4, -6, -6, 420], [-5, 5, 5, 600]];
    for (const [dx, dy, dz, delay] of blasts) {
      setTimeout(() => {
        if (this.screenMode !== 'match' || !this.world) return;
        const p = [base[0] + dx, base[1] + dy, base[2] + dz];
        this.effects.explosion(p, delay === 0 ? 2.8 : 2.0, dx === 0 ? 0xffd36b : 0xff5a36, this.camera);
        const dist = this.me ? this.me.p.distanceTo(_v1.set(p[0], p[1], p[2])) : 100;
        this.audio.explosion(2.4, dist, p);
      }, delay);
    }
  }

  handleLocalDeath(killerPid, w) {
    if (!this.me || !this.me.alive) return;
    const now = performance.now();
    const coop = this.isPve();
    this.me.alive = 0; this.me.flags = 0; this.me.v.set(0, 0, 0);
    this.deathPos.copy(this.me.p); this.deathQuat.copy(this.me.q);
    this.me.respawnAt = now + (coop ? 18000 : 2800);
    this.effects.explosion([this.me.p.x, this.me.p.y, this.me.p.z], 2.3, new THREE.Color(this.color).getHex(), this.camera);
    this.audio.explosion(2.3, 0);
    this.shake = 1.6;
    const sc = this.ensureScore(this.pid);
    sc.deaths++;
    this.recordReplayEvent('death', { target: this.replayNameOf(this.pid) });
    const killer = killerPid && killerPid !== this.pid ? String(killerPid) : '';
    if (killer) {
      const ks = this.ensureScore(killer); ks.kills++; ks.score += 100;
      if (killer !== this.pid) this.noteBotKill(killer);
      if (this.replayOnRoster(killer)) this.recordReplayEvent('kill', { by: this.replayNameOf(killer), target: this.replayNameOf(this.pid) });
      this.addFeed(`${this.nameOf(killer)} ▸ ${this.name} +100`, 'danger');
      this.addToast(t('game.toast.destroyedBy', { killer: this.nameOf(killer).toUpperCase() }), 'danger');
    } else {
      this.addFeed(`${this.name} WAS DESTROYED`, 'danger');
      this.addToast(coop ? 'SHIP DOWN — HOLD FOR REVIVE OR AUTO-REBUILD' : 'SHIP DESTROYED — REBUILDING', 'danger');
    }
    if (coop && !this.ended) this.outEvents.push(['radio', this.pid, 'revive']);
    this.outEvents.push(['p_death', this.pid, killer, w === null || w === undefined ? -1 : w]);
    if (this.isPvp() && killer && !this.ended && ksCheck(this, killer)) {
      const detail = this.winDetailFor(killer);
      this.outEvents.push(['mission', 'anarchy', detail]);
      this.endMatchLocal('anarchy', detail, detail);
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
    this.audio.explosion(2.1, dist, pos);
    if (dist < 55) this.shake = Math.min(1.6, this.shake + 0.35);
    const vs = this.ensureScore(victimPid); vs.deaths++;
    this.recordReplayEvent('death', { target: this.replayNameOf(victimPid) });
    const killer = killerPid && killerPid !== victimPid ? String(killerPid) : '';
    if (killer) {
      const ks = this.ensureScore(killer); ks.kills++; ks.score += 100;
      if (this.replayOnRoster(killer)) this.recordReplayEvent('kill', { by: this.replayNameOf(killer), target: this.replayNameOf(victimPid) });
      this.addFeed(`${this.nameOf(killer)} ▸ ${this.nameOf(victimPid)} +100`, killer === this.pid ? 'self' : 'kill');
      if (killer === this.pid) {
        this.addToast(t('game.toast.targetDestroyed', { name: this.nameOf(victimPid).toUpperCase() }), 'good');
        this.killMarkerUntil = performance.now() + 450; this.audio.kill();
        grantUltCharge(this, ultChargeForKill());
        this.checkKillStreakUpgrade();
      }
    } else {
      this.addFeed(`${this.nameOf(victimPid)} WAS DESTROYED`, 'kill');
    }
    if (this.isPvp() && killer && !this.ended && ksCheck(this, killer)) {
      const detail = this.winDetailFor(killer);
      this.endMatchLocal('anarchy', detail, detail);
    }
  }

  // Every fourth PvP kill by this pilot offers an upgrade card.
  checkKillStreakUpgrade() {
    if (!this.isPvp() || !this.matchActive || this.ended) return;
    const k = Math.max(0, Math.floor(this.ensureScore(this.pid).kills || 0));
    if (k > 0 && k % SURVIVAL.killUpgradeEvery === 0) this.queueUpgradePick(`KILL STREAK x${k} — PICK AN UPGRADE`);
  }

  hostEndMatch(outcome, detail) {
    if (this.ended || !this.matchActive) return;
    this.outEvents.push(['mission', outcome, detail]);
    this.endMatchLocal(outcome, detail, detail);
    this.sendBatch(true);
  }

  endMatchLocal(outcome, detail, actorPid) {
    if (this.ended || this.spectating) return;
    this.ended = true; this.matchActive = false;
    try { this.audio.setAlarm(false); this.audio.updateEngine(0, false, false); } catch { /* audio is optional */ }
    this.mouse.left = false; this.mouse.right = false; this.keys.clear();
    this.closeUpgradePick();
    this.missileWarn = null;
    this.finishReplay();
    this.summary = this.buildSummary(outcome, detail, actorPid);
    this.setVisible('respawn-overlay', false);
    this.setVisible('lock-prompt', false);
    this.setVisible('waiting-overlay', false);
    this.setVisible('map-overlay', false);
    this.opts.onRequestUnlock?.();
    this.clearMineEvent();
    clearTimeout(this.finisherTimer); this.finisherTimer = null; this.finisherPending = false;
    if (this.isPvp()) {
      // Finisher cam: hold the results for one short slow-motion beat on the deciding kill.
      this.triggerFinisher('FINAL BLOW');
      this.finisherPending = true;
      const summary = this.summary;
      this.finisherTimer = setTimeout(() => {
        this.finisherTimer = null;
        if (!this.finisherPending) return;
        this.finisherPending = false;
        this.opts.onMissionEnd?.(summary);
      }, FINISHER.durationMs);
    } else {
      this.clearFinisher();
      this.opts.onMissionEnd?.(this.summary);
    }
  }

  buildSummary(outcome, detail, actorPid) {
    const coopMode = this.matchMode === 'coop' || this.matchMode === 'raid';
    const coopWin = coopMode && outcome === 'complete';
    const escapedSet = this.hostSim?.escaped || new Set();
    const entries = this.boardEntries(true);
    const players = entries.map((e) => ({
      callsign: e.name.slice(0, 16), pid: e.pid, team: this.teamOf(e.pid),
      score: Math.max(0, Math.round(e.score || 0)),
      kills: Math.max(0, Math.round(e.kills || 0)), deaths: Math.max(0, Math.round(e.deaths || 0)),
      escaped: coopWin && (escapedSet.has(e.pid) || e.pid === actorPid || (e.pid === this.pid && this.extracted)) ? 1 : 0,
    }));
    const selfScore = this.ensureScore(this.pid);
    const winnerStr = outcome === 'anarchy' ? String(detail || '') : '';
    const wm = this.matchMode === 'team' ? winnerStr.match(/^team:([01])$/) : null;
    // Offline pilot bots leave a named rival for the results screen.
    let rival = null;
    if (this.offline && this.offlineBots.length) {
      for (const pid of this.offlineBots) {
        const pl = this.players.get(pid);
        if (!pl) continue;
        const sc = this.scores.get(pid) || {};
        const cand = {
          name: String(pl.name || 'Pilot').slice(0, 16), taunt: pl.botAi?.taunt || '', skill: pl.botAi?.skill || 'pilot',
          kills: Math.max(0, Math.round(sc.kills || 0)), score: Math.max(0, Math.round(sc.score || 0)),
        };
        if (!rival || cand.score > rival.score || (cand.score === rival.score && cand.kills > rival.kills)) rival = cand;
      }
    }
    return {
      matchId: this.matchId, mode: this.matchMode, mapId: this.world?.mapId || 'abyss', mapName: this.world?.mapName || 'Abyss Mine',
      seed: this.worldSeed, outcome, detail: detail || '',
      winner: winnerStr, winnerTeam: wm ? +wm[1] : -1,
      escapedPid: coopWin ? String(detail || '') : '',
      duration: Math.max(0, Math.round(this.elapsed)), score: Math.max(0, Math.round(selfScore.score)),
      difficulty: this.matchDifficulty || 'pilot', finishedAt: Date.now(),
      killLimit: this.world?.killLimit || 0,
      objective: this.world?.objective || 'core', boss: !!this.world?.bossEnabled, hazards: !!this.world?.hazardsEnabled,
      modifier: this.world?.modifier || 'none',
      players,
      rival,
    };
  }

  boardEntries(includeOffline = false) {
    const out = [];
    const selfScore = this.ensureScore(this.pid);
    out.push({ pid: this.pid, name: this.name, color: this.color, team: this.team || 0, online: true, self: true, score: selfScore.score, kills: selfScore.kills, deaths: selfScore.deaths, scoreObj: selfScore });
    for (const pl of this.players.values()) {
      const sc = this.ensureScore(pl.pid);
      const active = pl.joined || sc.score > 0 || sc.kills > 0 || sc.deaths > 0;
      if (!active) continue;
      if (!includeOffline && !pl.online && !pl.joined) continue;
      out.push({ pid: pl.pid, name: pl.name, color: pl.color, team: pl.team ?? 0, online: pl.online, self: false, score: sc.score, kills: sc.kills, deaths: sc.deaths, scoreObj: sc });
    }
    const mode = this.matchMode;
    out.sort((a, b) => (mode === 'anarchy' || mode === 'team')
      ? (b.kills - a.kills || a.deaths - b.deaths || b.score - a.score)
      : (b.score - a.score || a.deaths - b.deaths || a.name.localeCompare(b.name)));
    return out;
  }

  // -------------------------------------------------------------------------
  // Replay recorder, guided run state and accessibility helpers
  // -------------------------------------------------------------------------
  replayOnRoster(pid) {
    return !!pid && (pid === this.pid || this.players.has(pid));
  }

  replayNameOf(pid) {
    if (!pid) return '';
    if (pid === this.pid) return String(this.name || 'PILOT').slice(0, 16);
    const pl = this.players.get(pid);
    if (pl?.name) return String(pl.name).slice(0, 16);
    if (pid === 'ally') return 'WINGMAN';
    return String(this.nameOf(pid) || 'PILOT').slice(0, 16);
  }

  // Keep the replay roster stable: self first, then remote players in the order they first appeared.
  replaySyncRoster() {
    const rec = this.replayRecorder;
    if (!rec) return;
    if (!Array.isArray(rec.roster)) rec.roster = [];
    for (const pid of [this.pid, ...this.players.keys()]) {
      if (pid && !rec.roster.includes(pid) && rec.roster.length < 8) rec.roster.push(pid);
    }
  }

  // Current XYZ snapshot of the replay roster: self first, then remote players in join order.
  replayPositions(roster = null) {
    const pids = (Array.isArray(roster) && roster.length ? roster : [this.pid, ...this.players.keys()]).filter(Boolean).slice(0, 8);
    return pids.map((pid) => {
      let pos = null;
      if (pid === this.pid) pos = this.me ? [this.me.p.x, this.me.p.y, this.me.p.z] : null;
      else {
        const pl = this.players.get(pid);
        if (pl) pos = pl.pos ? [pl.pos.x, pl.pos.y, pl.pos.z] : (pl.targetPos ? [pl.targetPos.x, pl.targetPos.y, pl.targetPos.z] : null);
      }
      return pos ? [r1(pos[0]), r1(pos[1]), r1(pos[2])] : [0, 0, 0];
    });
  }

  createReplayRecorder() {
    const cells = [];
    for (const c of (this.world?.cells || []).slice(0, 40)) {
      if (!c || !Array.isArray(c.c) || !Array.isArray(c.h)) continue;
      cells.push([r1(c.c[0] - c.h[0]), r1(c.c[2] - c.h[2]), r1(c.h[0] * 2), r1(c.h[2] * 2)]);
    }
    const spawn = this.me ? [this.me.p.x, this.me.p.y, this.me.p.z] : null;
    this.replayRecorder = {
      mode: this.matchMode, mapId: this.world?.mapId || 'abyss', elapsed: 0, sampleAcc: 0,
      samples: [], events: [], cells, names: [], escaped: new Set(), roster: [], finished: false, finalDur: 0,
      tutorial: { spawn, moved: false },
    };
    this.replaySyncRoster();
    this.replayRecorder.samples.push({ t: 0, p: this.replayPositions(this.replayRecorder.roster) });
  }

  recordReplayFrame(dt) {
    const rec = this.replayRecorder;
    if (!rec || rec.finished) return;
    rec.elapsed = this.elapsed;
    const tut = rec.tutorial;
    if (tut && !tut.moved && this.me && tut.spawn) {
      if (Math.hypot(this.me.p.x - tut.spawn[0], this.me.p.y - tut.spawn[1], this.me.p.z - tut.spawn[2]) > 8) tut.moved = true;
    }
    rec.sampleAcc += dt;
    const step = Math.max(0.25, REPLAY_SAMPLE_MS / 1000);
    if (rec.sampleAcc < step) return;
    rec.sampleAcc %= step;
    if (rec.samples.length >= REPLAY_MAX_SAMPLES) return;
    this.replaySyncRoster();
    rec.samples.push({ t: r1(this.elapsed), p: this.replayPositions(rec.roster) });
  }

  // Kills/deaths/escapes are recorded where the score counters change, so the replay
  // timeline always agrees with the summary rows the server checks.
  recordReplayEvent(kind, data = {}) {
    const rec = this.replayRecorder;
    if (!rec || rec.finished || !kind) return;
    const ev = { t: r1(rec.elapsed || this.elapsed || 0), kind: String(kind).slice(0, 16) };
    if (data.by) ev.by = String(data.by).slice(0, 24);
    if (data.target) ev.target = String(data.target).slice(0, 24);
    if (ev.kind === 'escape' && ev.by) {
      const key = ev.by.toLowerCase();
      if (rec.escaped.has(key)) return;
      rec.escaped.add(key);
    }
    if (rec.events.length >= REPLAY_MAX_EVENTS) return;
    rec.events.push(ev);
    for (const n of [ev.by, ev.target]) if (n && !rec.names.includes(n)) rec.names.push(n);
  }

  finishReplay() {
    const rec = this.replayRecorder;
    if (!rec || rec.finished) return;
    rec.elapsed = this.elapsed;
    rec.finalDur = Math.max(0, Math.round(this.elapsed));
    if (rec.events.length < REPLAY_MAX_EVENTS) rec.events.push({ t: r1(this.elapsed), kind: 'finish' });
    rec.finished = true;
  }

  getReplayPayload() {
    const rec = this.replayRecorder;
    // A client that took a host sync has counters that local events cannot explain.
    if (!rec || rec.synced) return null;
    // Players must be in the same order as replayPositions(): use the roster frozen by the recorder.
    const names = [];
    const add = (name) => {
      const n = String(name || '').slice(0, 16);
      if (n && names.length < 8 && !names.includes(n)) names.push(n);
    };
    this.replaySyncRoster();
    for (const pid of rec.roster) add(this.replayNameOf(pid));
    if (!names.length) {
      for (const e of this.boardEntries(true)) add(e.name);
      for (const n of rec.names) add(n);
    }
    if (!names.length) add(this.name);
    const out = {
      v: 1, mapId: this.world?.mapId || rec.mapId || 'abyss', mode: this.matchMode || rec.mode,
      dur: rec.finished ? rec.finalDur : Math.max(0, Math.round(this.elapsed)),
      players: names.map((name) => ({ name })),
      cells: rec.cells,
      samples: rec.samples.slice(0, REPLAY_MAX_SAMPLES),
      events: rec.events.slice(0, REPLAY_MAX_EVENTS),
    };
    // Keep the JSON under the server's row cap: thin the samples evenly (first and last stay), then events.
    let guard = 0;
    while (JSON.stringify(out).length > REPLAY_MAX_CHARS && out.samples.length > 2 && guard++ < 40) {
      const n = out.samples.length;
      out.samples = out.samples.filter((_, i) => i === 0 || i === n - 1 || i % 2 === 0);
    }
    guard = 0;
    while (JSON.stringify(out).length > REPLAY_MAX_CHARS && out.events.length > 2 && guard++ < 40) {
      out.events = out.events.slice(0, Math.max(1, Math.floor(out.events.length * 0.9)));
    }
    return out;
  }

  // Guided first Mine Run: live checklist values for the co-op tutorial.
  getCoopTutorialState() {
    const off = { moved: false, kills: 0, relaysBroken: 0, relaysTotal: 0, reactorHpFrac: 1, exitUnlocked: false, escaped: false, nearExit: false };
    if (this.matchMode !== 'coop' || !this.hostSim || !this.me) return off;
    const relays = this.hostSim.relays || [];
    const reactorHpFrac = clamp(Number(this.hostSim.reactorHp || 0) / Math.max(1, Number(this.hostSim.reactorMax || this.reactorMax || 1)), 0, 1);
    let nearExit = false;
    const ep = this.world?.exitPos;
    if (ep) nearExit = Math.hypot(this.me.p.x - ep[0], this.me.p.y - ep[1], this.me.p.z - ep[2]) < 25;
    return {
      moved: !!this.replayRecorder?.tutorial?.moved,
      kills: Math.max(0, Math.round(this.ensureScore(this.pid).kills || 0)),
      relaysBroken: relays.filter((r) => !r.alive).length,
      relaysTotal: relays.length,
      reactorHpFrac,
      exitUnlocked: this.hostSim.reactorHp <= 0 && !!this.hostSim.escapeActive,
      escaped: !!this.extracted || !!this.hostSim.escaped?.has(this.pid),
      nearExit,
    };
  }

  getGamepadInfo() {
    let pads = [];
    try { pads = navigator.getGamepads ? navigator.getGamepads() : []; } catch { pads = []; }
    for (const p of pads) {
      if (p && p.connected) {
        return { connected: true, id: String(p.id || 'Gamepad'), mapping: String(p.mapping || ''), buttons: p.buttons?.length || 0, axes: p.axes?.length || 0 };
      }
    }
    return { connected: false, id: '', mapping: '', buttons: 0, axes: 0 };
  }

  nameOf(pid) {
    if (pid === this.pid) return this.name;
    if (pid === 'ally') return 'WINGMAN';
    return this.players.get(pid)?.name || (pid ? 'PILOT' : 'MINE');
  }

  colorOf(pid) {
    if (this.matchMode === 'team') return TEAM_COLORS[this.teamOf(pid)] || TEAM_COLORS[0];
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
    const sender = String(data.n || 'PILOT').slice(0, 16);
    if (this.opts.isMuted?.(sender)) return;
    const row = document.createElement('div');
    row.className = 'chat-line';
    const teamMsg = data.ch === 'team';
    const nm = document.createElement('span'); nm.className = 'chat-name';
    nm.style.color = teamMsg ? TEAM_COLORS[Number(data.tm) === 1 ? 1 : 0]
      : (/^#[0-9a-fA-F]{6}$/.test(data.c || '') ? data.c : '#7fe6ff');
    nm.textContent = `${teamMsg ? '[TEAM] ' : ''}${String(data.n || 'PILOT').slice(0, 16)}:`;
    const tx = document.createElement('span'); tx.className = 'chat-text'; tx.textContent = cleanChat(data.t, 160);
    row.append(nm, tx); root.append(row);
    while (root.children.length > 5) root.firstChild.remove();
    setTimeout(() => row.classList.add('feed-out'), 9000);
    setTimeout(() => row.remove(), 9800);
  }

  sendChat(text, channel = 'all') {
    const clean = cleanChat(text, 140);
    if (!clean || !this.transport) return;
    const now = performance.now();
    if (this.lastChatAt && now - this.lastChatAt < 650) return;
    this.lastChatAt = now;
    const ch = channel === 'team' ? 'team' : 'all';
    const payload = { i: this.pid, n: this.name, c: this.color, t: clean, ch, tm: this.team || 0 };
    this.transport.broadcast('chat', payload);
    this.addChat(payload);
  }

  // -------------------------------------------------------------------------
  // Local ship, weapons, flares and pickups
  // -------------------------------------------------------------------------
  resetMe(spawn, now, keepWeapons = false) {
    const lo = this.loadoutDef();
    const railOnly = this.world?.modifier === 'rail';
    const allowedWeapons = modifierPrimaryWeapons(this.world?.modifier || 'none', lo.primaries);
    let primaryAllowed = allowedWeapons.includes(0) ? allowedWeapons : [0, ...allowedWeapons];
    if (railOnly) primaryAllowed = [RAIL_WEAPON];
    const prevWeapon = keepWeapons && this.me ? this.me.weapon : primaryAllowed[0];
    const startPrimary = primaryAllowed.includes(prevWeapon) ? prevWeapon : primaryAllowed[0];
    const secAllowed = this.allowedSecondarySlots();
    const safeSec = secAllowed.length ? secAllowed : [0];
    const prevSec = keepWeapons && this.me ? clamp(this.me.secondary | 0, 0, SECONDARY_WEAPONS.length - 1) : safeSec[0];
    const startSec = safeSec.includes(prevSec) ? prevSec : safeSec[0];
    this.me = {
      p: new THREE.Vector3(spawn.p[0], spawn.p[1], spawn.p[2]),
      q: new THREE.Quaternion(spawn.q[0], spawn.q[1], spawn.q[2], spawn.q[3]).normalize(),
      v: new THREE.Vector3(),
      shield: this.maxShield(), energy: SHIP_MAX_ENERGY, boost: SHIP_MAX_BOOST,
      alive: true, flags: 0, invulnUntil: now + 2600, lastDamageAt: -99999,
      weapon: railOnly ? RAIL_WEAPON : (primaryAllowed.includes(startPrimary) ? startPrimary : 0), secondary: clamp(startSec, 0, SECONDARY_WEAPONS.length - 1),
      ammo: SECONDARY_WEAPONS.map((w) => this.ammoCap(w)), flares: FLARE.max, flareCharge: 0,
      fireCd: 0, secondaryCd: 0, flareCd: 0, energyDelay: 0, respawnAt: 0,
      ultCharge: keepWeapons && this.me && Number.isFinite(Number(this.me.ultCharge)) ? Number(this.me.ultCharge) : 0,
      domeUntil: 0, domeAbsorb: 0,
    };
    if (!this.deathPos) { this.deathPos = new THREE.Vector3(); this.deathQuat = new THREE.Quaternion(); }
    this.deathPos.copy(this.me.p); this.deathQuat.copy(this.me.q);
    this.currentCellId = cellAtPoint([spawn.p[0], spawn.p[1], spawn.p[2]], this.cells).id;
    this.damageFlash = 0; this.shake = 0; this.escapeSentAt = 0;
    this.ensureScore(this.pid);
  }

  respawnLocal(now) {
    const ffa = this.matchMode === 'anarchy' || this.matchMode === 'team';
    const spawn = ffa ? this.pickSpawnFar() : this.world.startSpawns[this.joinOrder % this.world.startSpawns.length];
    this.resetMe(spawn, now, true);
    this.me.invulnUntil = now + 3000;
    this.extracted = false;
    this.setVisible('respawn-overlay', false);
    this.spawnSparkBurst(this.me.p, this.color, 16, 5);
    this.addToast('SHIP REBUILT — SHIELDS ONLINE', 'good');
    this.audio.escape();
    this.netAcc = NET_TICK;
  }

  addAmmo(c, s) {
    if (!this.me) return;
    for (let slot = 0; slot < SECONDARY_WEAPONS.length; slot++) {
      const w = SECONDARY_WEAPONS[slot];
      const cap = this.ammoCap(w);
      const add = slot === 0 ? (c || 0) : (s || 0);
      this.me.ammo[slot] = clamp((this.me.ammo[slot] || 0) + add, 0, cap);
    }
  }

  ammoNeedsResupply() {
    if (!this.me) return false;
    return SECONDARY_WEAPONS.some((w, slot) => (this.me.ammo[slot] || 0) < this.ammoCap(w));
  }

  allowedSecondarySlots() {
    const list = this.loadoutDef().secondaries.length ? this.loadoutDef().secondaries : [3];
    return list.map((w) => secondarySlot(w)).filter((s) => s >= 0);
  }

  // Primary weapon indexes this pilot may fire under the active modifier.
  allowedPrimaryWeapons() {
    const list = modifierPrimaryWeapons(this.world?.modifier || 'none', this.loadoutDef().primaries);
    return list.length ? list : [0];
  }

  railOnlyDenied() {
    this.me.weapon = RAIL_WEAPON;
    const now = performance.now();
    if (now > (this.nextDenyAt || 0)) {
      this.nextDenyAt = now + 1100;
      this.addToast('RAILGUNS ONLY — MODIFIER ACTIVE', 'warn');
      this.audio.denied();
    }
  }

  cyclePrimary(dir) {
    if (!this.me) return;
    if (this.world?.modifier === 'rail') { this.railOnlyDenied(); return; }
    const allowed = this.allowedPrimaryWeapons();
    if (!allowed.length) return;
    const cur = Math.max(0, allowed.indexOf(this.me.weapon));
    const next = allowed[(cur + (dir > 0 ? 1 : allowed.length - 1)) % allowed.length];
    if (next === this.me.weapon) { this.audio.ui(); return; }
    this.me.weapon = next;
    this.audio.ui();
    this.addToast(t('game.toast.weaponReady', { name: WEAPONS[next].name.toUpperCase() }), 'info');
  }

  selectPrimary(slot) {
    if (!this.me || slot < 0 || slot >= PRIMARY_WEAPONS.length) return;
    const w = PRIMARY_WEAPONS[slot];
    if (!this.allowedPrimaryWeapons().includes(w)) {
      if (this.world?.modifier === 'rail') { this.railOnlyDenied(); return; }
      if (performance.now() > (this.nextDenyAt || 0)) {
        this.nextDenyAt = performance.now() + 1100;
        this.addToast(t('game.toast.weaponNotInLoadout', { name: WEAPONS[w].name.toUpperCase(), loadout: this.loadoutDef().name.toUpperCase() }), 'warn');
        this.audio.denied();
      }
      return;
    }
    this.me.weapon = w; this.audio.ui();
  }

  cycleSecondary() {
    if (!this.me) return;
    const allowed = this.allowedSecondarySlots();
    if (!allowed.length) return;
    if (allowed.length < 2) { this.audio.ui(); this.addToast('LOADOUT HAS ONE SECONDARY WEAPON', 'info'); return; }
    const cur = allowed.indexOf(clamp(this.me.secondary | 0, 0, SECONDARY_WEAPONS.length - 1));
    this.me.secondary = allowed[(Math.max(0, cur) + 1) % allowed.length];
    this.audio.ui();
    this.addToast(t('game.toast.weaponReady', { name: WEAPONS[secondaryWeaponAt(this.me.secondary)].name.toUpperCase() }), 'info');
  }

  selectSecondary(slot) {
    if (!this.me || slot < 0 || slot >= SECONDARY_WEAPONS.length) return;
    const allowed = this.allowedSecondarySlots();
    if (!allowed.includes(slot)) { this.audio.denied(); return; }
    this.me.secondary = slot; this.audio.ui();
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
    if (this.isPve()) {
      const fwd = _v1.set(0, 0, -1).applyQuaternion(this.me.q);
      for (const h of this.botRender) {
        if (!h) continue;
        const b = this.hostSim?.bots[h.id];
        if (!b || !b.alive || b.ally) continue;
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
        if (this.matchMode === 'team' && this.teamOf(pl.pid) === this.teamOf(this.pid)) continue;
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
    let w = this.me.weapon;
    if (this.world?.modifier === 'rail') { w = RAIL_WEAPON; this.me.weapon = RAIL_WEAPON; }
    const baseSpec = WEAPONS[w] || WEAPONS[0];
    const spec = evolvedWeapon(baseSpec, baseSpec.id, this.weaponLevel(w));
    const cost = baseSpec.cost * this.weaponEnergyMult();
    if (this.me.energy < cost) {
      const now = performance.now();
      if (now > (this.nextDenyAt || 0)) { this.nextDenyAt = now + 900; this.addToast('ENERGY LOW', 'warn'); this.audio.denied(); }
      return;
    }
    this.me.fireCd = 1 / Math.max(0.1, spec.rate * this.weaponCooldownMult(w));
    this.me.energy = Math.max(0, this.me.energy - cost);
    this.me.energyDelay = 0.42;
    const { fwd, right, up } = this.shipBasis();
    const origin = this.me.p.clone().addScaledVector(fwd, 2.15).addScaledVector(right, 0.55).addScaledVector(up, -0.28);
    const count = Math.max(1, Math.floor(Math.max(Number(spec.shots) || 1, Number(spec.volley) || 1)));
    const spread = Number(spec.spread) || 0;
    // Projectile count = max(shots, volley), with offsets spread evenly across ±spread.
    const offsets = count <= 1 ? [0] : Array.from({ length: count }, (_, i) => -spread + (2 * spread * i) / (count - 1));
    const mult = this.buffMult() * this.identityClass().damage * this.weaponDamageMult(w);
    for (const ang of offsets) {
      const dir = fwd.clone();
      if (ang) dir.applyAxisAngle(up, ang).normalize();
      this.addLocalProjectile(spec.w, origin, dir, null, mult);
    }
    this.spawnSparkBurst(origin, spec.color, w === 2 || w === 5 ? 5 : 2, 2.2);
    if (w === 5) this.audio.rail?.(); else this.audio.laser(spec.w);
    if (w === 2 || w === 5) this.shake = Math.min(1.2, this.shake + (w === 5 ? 0.14 : 0.1));
  }

  fireSecondary() {
    if (!this.matchActive || this.ended || !this.me || !this.me.alive) return;
    if (this.me.secondaryCd > 0) return;
    const slot = clamp(this.me.secondary | 0, 0, SECONDARY_WEAPONS.length - 1);
        const w = secondaryWeaponAt(slot);
    const baseSpec = WEAPONS[w];
    if (!baseSpec) return;
    const spec = evolvedWeapon(baseSpec, baseSpec.id, this.weaponLevel(w));
    if ((this.me.ammo[slot] || 0) <= 0) {
      const now = performance.now();
      if (now > (this.nextDenyAt || 0)) { this.nextDenyAt = now + 900; this.addToast(t('game.toast.weaponEmpty', { name: baseSpec.name.toUpperCase() }), 'warn'); this.audio.denied(); }
      return;
    }
    this.me.ammo[slot] = Math.max(0, (this.me.ammo[slot] || 0) - 1);
    this.me.secondaryCd = 1 / Math.max(0.1, spec.rate * this.weaponCooldownMult(w));

    const { fwd, right, up } = this.shipBasis();
    const mult = this.buffMult() * this.identityClass().damage * this.weaponDamageMult(w);
    if (spec.mine) {
      // Proximity mine: drop it behind the ship. It slows to a stop and waits for a target.
      const origin = this.me.p.clone().addScaledVector(fwd, -1.8).addScaledVector(up, -0.4);
      const dir = fwd.clone().multiplyScalar(-1).addScaledVector(this.me.v, 0.12);
      if (dir.lengthSq() < 1e-4) dir.copy(fwd).multiplyScalar(-1);
      dir.normalize();
      this.addLocalProjectile(w, origin, dir, null, mult);
      this.spawnSparkBurst(origin, spec.color, 6, 3.2);
      this.audio.missile();
      this.shake = Math.min(1.4, this.shake + 0.08);
      return;
    }
    const origin = this.me.p.clone().addScaledVector(fwd, 2.5).addScaledVector(up, -0.35);
    const count = Math.max(1, Math.floor(Math.max(Number(spec.shots) || 1, Number(spec.volley) || 1)));
    const spread = Number(spec.spread) || 0;
    const offsets = count <= 1 ? [0] : Array.from({ length: count }, (_, i) => -spread + (2 * spread * i) / (count - 1));
    const targetKey = spec.homing ? this.findSeekerTargetKey() : null;
    for (const ang of offsets) {
      const dir = fwd.clone();
      if (ang) dir.applyAxisAngle(up, ang).normalize();
      const org = count > 1 ? origin.clone().addScaledVector(right, ang * 16) : origin;
      this.addLocalProjectile(w, org, dir, targetKey, mult);
    }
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
      const shieldCap = this.maxShield();
      if (p.type === 'shield' && this.me.shield < shieldCap - 0.5) { this.me.shield = Math.min(shieldCap, this.me.shield + 45); apply = true; label = 'SHIELD +45'; color = 0x58f0d5; }
      else if (p.type === 'energy' && this.me.energy < 98) { this.me.energy = 100; apply = true; label = 'ENERGY RESTORED'; color = 0xffe066; }
      else if (p.type === 'ammo' && this.ammoNeedsResupply()) { this.addAmmo(3, 1); apply = true; label = 'ORDNANCE RESUPPLIED'; color = 0xff9a4d; }
      else if (p.type === 'quad') {
        this.buffs.quadUntil = now + POWERUP_TYPES.quad.duration; apply = true;
        label = 'OVERDRIVE — DAMAGE x1.75 FOR 14s'; color = POWERUP_TYPES.quad.hex;
      } else if (p.type === 'haste') {
        this.buffs.hasteUntil = now + POWERUP_TYPES.haste.duration; apply = true;
        label = 'AFTERBURNER — FLIGHT SPEED UP FOR 14s'; color = POWERUP_TYPES.haste.hex;
      } else if (p.type === 'repair' && (this.me.shield < shieldCap - 0.5 || this.me.energy < 98 || this.ammoNeedsResupply())) {
        this.me.shield = shieldCap; this.me.energy = 100; this.addAmmo(4, 2); apply = true;
        label = 'REPAIR KIT — FULL RESTORE'; color = POWERUP_TYPES.repair.hex;
      }
      if (!apply) continue;
      const delay = p.power ? 45000 : 35000;
      st.active = false; st.respawnAt = now + delay;
      this.outEvents.push(['pickup', p.id, this.pid]);
      this.audio.pickup(p.pos);
      this.addToast(label, 'good');
      this.addFeed(`${this.name} grabbed ${p.power ? (POWERUP_TYPES[p.type]?.name || 'POWER-UP') : 'a supply pod'}`, 'info');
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
  addLocalProjectile(w, origin, dir, targetKey, dmgMult = 1) {
    const baseSpec = WEAPONS[w] || WEAPONS[0];
    const spec = evolvedWeapon(baseSpec, baseSpec.id, this.weaponLevel(w));
    const visual = this.effects.createPlayerShotVisual(w, spec.evolved ? spec.color : undefined);
    this.effects.shotRoot.add(visual);
    visual.position.copy(origin);
    if (isSecondaryWeapon(w) || w === 5) visual.quaternion.setFromUnitVectors(_fwdZ, dir);
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const nd = new THREE.Vector3(dir.x / len, dir.y / len, dir.z / len);
    this.localShots.push({
      w, pos: origin.clone(), dir: nd, visual, local: true, homing: !!spec.homing, mine: !!spec.mine,
      targetKey: targetKey || null, life: spec.life, radius: spec.radius, splash: spec.splash || 0,
      dmg: spec.dmg * dmgMult, pierce: Math.max(0, spec.pierce | 0), hitIds: new Set(), age: 0,
      speed: spec.speed, color: spec.color,
    });
    const entry = [r2(origin.x), r2(origin.y), r2(origin.z), r3(nd.x), r3(nd.y), r3(nd.z), w];
    if (targetKey) entry.push(String(targetKey).slice(0, 28));
    this.outShots.push(entry);
  }

  spawnRemoteShots(list, owner = '') {
    for (const entry of list) {
      if (!Array.isArray(entry) || entry.length < 7) continue;
      const w = entry[6] | 0;
      if (!Number.isInteger(w) || !WEAPONS[w]) continue;
      const spec = WEAPONS[w];
      const ox = +entry[0], oy = +entry[1], oz = +entry[2], dx = +entry[3], dy = +entry[4], dz = +entry[5];
      if (![ox, oy, oz, dx, dy, dz].every(Number.isFinite)) continue;
      const dl = Math.hypot(dx, dy, dz); if (dl < 1e-4) continue;
      const dir = new THREE.Vector3(dx / dl, dy / dl, dz / dl);
      const visual = this.effects.createPlayerShotVisual(w);
      this.effects.shotRoot.add(visual);
      const pos = new THREE.Vector3(ox, oy, oz);
      visual.position.copy(pos);
      if (isSecondaryWeapon(w) || w === 5) visual.quaternion.setFromUnitVectors(_fwdZ, dir);
      this.remoteShots.push({
        w, pos, dir, visual, local: false, life: clamp(spec.life, 0.4, 20), homing: isHomingWeapon(w), mine: !!spec.mine,
        owner: String(owner || ''),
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
      return h && b && b.alive && !b.ally ? h.pos : null;
    }
    if (key[0] === 'p') {
      const pid = key.slice(1);
      if (pid === this.pid) return null;
      const pl = this.players.get(pid);
      return pl && pl.joined && pl.online && pl.alive ? pl.pos : null;
    }
    return null;
  }

  nearestFlare(pos, range = 26) {
    let best = null, bestD = range * range;
    for (const f of this.flares) {
      if (!f || f.life <= 0) continue;
      const d = pos.distanceToSquared(f.pos);
      if (d < bestD) { bestD = d; best = f.pos; }
    }
    return best;
  }

  mineTrigger(s) {
    const trig = 6.5 + s.radius;
    const t2 = trig * trig;
    if (this.isPve() && this.hostSim) {
      for (const h of this.botRender) {
        if (!h) continue;
        const b = this.hostSim.bots[h.id];
        if (!b || !b.alive || b.ally) continue;
        const dx = h.pos.x - s.pos.x, dy = h.pos.y - s.pos.y, dz = h.pos.z - s.pos.z;
        if (dx * dx + dy * dy + dz * dz <= t2) return true;
      }
      return false;
    }
    for (const pl of this.players.values()) {
      if (!pl.joined || !pl.alive || !pl.online) continue;
      if (this.matchMode === 'team' && this.teamOf(pl.pid) === this.teamOf(this.pid)) continue;
      if (pl.pos.distanceToSquared(s.pos) <= t2) return true;
    }
    return false;
  }

  detonateMine(s, now) {
    const pos = s.pos;
    const spec = WEAPONS[s.w] || WEAPONS[0];
    const mineColor = s.color ?? spec.color;
    const pArr = [pos.x, pos.y, pos.z];
    const r = s.splash || 8.5;
    this.effects.explosion(pArr, 1.0, mineColor, this.camera);
    this.effects.spawnBurst(pArr, mineColor, 14, 12, 0.4);
    const d = this.me ? this.me.p.distanceTo(pos) : 25;
    if (d < 70) this.audio.explosion(0.9, d * 1.8, pArr);
    let first = true;
    if (this.isPve() && this.hostSim) {
      for (const h of this.botRender) {
        if (!h) continue;
        const b = this.hostSim.bots[h.id];
        if (!b || !b.alive || b.ally) continue;
        const dx = h.pos.x - pos.x, dy = h.pos.y - pos.y, dz = h.pos.z - pos.z;
        const rr = r + (b.radius || 2);
        if (dx * dx + dy * dy + dz * dz > rr * rr) continue;
        const dmg = first ? s.dmg : s.dmg * 0.6;
        first = false;
        this.dealBotDamage(h.id, dmg, [h.pos.x, h.pos.y, h.pos.z], s.w, true);
      }
      return;
    }
    if (this.isPvp()) {
      for (const pl of this.players.values()) {
        if (!pl.joined || !pl.alive || !pl.online) continue;
        if (this.matchMode === 'team' && this.teamOf(pl.pid) === this.teamOf(this.pid)) continue;
        if (pl.pos.distanceTo(pos) > r + 2.2) continue;
        const dmg = Math.max(1, Math.round(first ? s.dmg : s.dmg * 0.6));
        first = false;
        if (this.offline && pl.bot) this.damageOfflineBot(pl, dmg, this.pid, now);
        else { this.outEvents.push(['p_hit', pl.pid, dmg, this.pid, s.w]); grantUltCharge(this, ultChargeForDamage(dmg)); }
        this.addWeaponXp(s.w, dmg);
      }
    }
  }

  updateLocalShots(dt, now) {
    // Shots stop moving and stop hitting once the match is over.
    if (!this.matchActive || this.ended) return;
    for (let i = this.localShots.length - 1; i >= 0; i--) {
      const s = this.localShots[i];
      const spec = WEAPONS[s.w] || WEAPONS[0];
      s.life -= dt;
      s.age = (s.age || 0) + dt;
      if (s.mine) {
        // Drifting proximity mine: slows to a stop, then waits for a hostile target.
        const speed = (s.speed || spec.speed) * Math.exp(-3.2 * s.age);
        s.pos.addScaledVector(s.dir, speed * dt);
        if (!insideBoxes(this.shotBoxes, s.pos.x, s.pos.y, s.pos.z)) {
          s.pos.addScaledVector(s.dir, -speed * dt);
          s.dir.multiplyScalar(-0.2);
          s.age += 0.4;
        }
        const boom = s.life <= 0 || this.mineTrigger(s);
        if (boom) {
          this.detonateMine(s, now);
          this.effects.shotRoot.remove(s.visual);
          this.localShots.splice(i, 1);
          continue;
        }
        s.visual.position.copy(s.pos);
        s.visual.scale.setScalar(1 + 0.12 * Math.sin(this.time * 9 + i));
        continue;
      }
      if (s.homing) {
        if (s.scaleReset !== true) { s.scaleReset = true; s.visual.scale.setScalar(1); }
        let tgt = this.resolveSeekTarget(s.targetKey);
        // Decoy flares pull homing shots away from their target (not right after launch).
        const flare = s.age > 0.6 ? this.nearestFlare(s.pos, 22) : null;
        if (flare) { tgt = flare; s.decoy = true; }
        else {
          s.decoy = false;
          if (!tgt) {
            const nk = this.findSeekerTargetKey();
            if (nk) { s.targetKey = nk; tgt = this.resolveSeekTarget(nk); }
          }
        }
        if (tgt) {
          _v1.copy(tgt).sub(s.pos);
          const len = _v1.length();
          if (len > 0.05) { _v1.multiplyScalar(1 / len); s.dir.lerp(_v1, Math.min(1, 3.5 * dt)).normalize(); }
        }
      }
      const speed = s.speed || spec.speed;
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
          if (isSecondaryWeapon(s.w) || s.w === 5) s.visual.quaternion.setFromUnitVectors(_fwdZ, s.dir);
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
    // The raid reactor stays sealed (the Leviathan is the target), so shots pass through it.
    if (this.matchMode === 'coop' && this.hostSim && this.hostSim.reactorHp > 0) {
      const rp = this.world.reactorPos;
      const dx = pos.x - rp[0], dy = pos.y - rp[1], dz = pos.z - rp[2];
      const rr = (this.world.reactorRadius || REACTOR_RADIUS) + s.radius;
      if (dx * dx + dy * dy + dz * dz <= rr * rr) {
        this.impactLocalShot(s, pos, 'reactor', null, now);
        return true;
      }
    }
    const pA = [prev.x, prev.y, prev.z], pB = [pos.x, pos.y, pos.z];
    // Destructible props: fuel tanks and supply crates take direct hits.
    if (this.propState && this.propState.size && !s.mine) {
      for (const [id, st] of this.propState) {
        if (!st.alive) continue;
        const def = PROPS[st.type];
        if (!def) continue;
        const rr = (Number(def.radius) || 2) + s.radius;
        if (segmentDistanceSq(pA, pB, st.pos) <= rr * rr) {
          this.impactLocalShot(s, pos, 'prop', id, now);
          return true;
        }
      }
    }
    if ((this.matchMode === 'coop' || this.matchMode === 'raid') && this.hostSim) {
      for (const r of this.hostSim.relays) {
        if (!r.alive) continue;
        const rr = 2.5 + s.radius;
        if (segmentDistanceSq(pA, pB, r.pos) <= rr * rr) {
          this.impactLocalShot(s, pos, 'relay', r.id, now);
          return true;
        }
      }
    }
    if (this.isPve() && this.hostSim) {
      for (const h of this.botRender) {
        if (!h) continue;
        const b = this.hostSim.bots[h.id];
        if (!b || !b.alive || b.ally) continue;
        if (s.hitIds && s.hitIds.has('b' + h.id)) continue;
        const rr = b.radius + s.radius;
        if (segmentDistanceSq(pA, pB, [h.pos.x, h.pos.y, h.pos.z]) <= rr * rr) {
          this.impactLocalShot(s, pos, 'bot', h.id, now);
          // Railgun slugs pierce through a few targets and keep flying.
          if (s.pierce > 0) {
            s.pierce--;
            if (s.hitIds) s.hitIds.add('b' + h.id);
            return false;
          }
          return true;
        }
      }
    }
    if (this.isPvp()) {
      for (const pl of this.players.values()) {
        if (!pl.joined || !pl.alive || !pl.online) continue;
        if (this.matchMode === 'team' && this.teamOf(pl.pid) === this.teamOf(this.pid)) continue;
        if (s.hitIds && s.hitIds.has('p' + pl.pid)) continue;
        const rr = 2.2 + s.radius;
        if (segmentDistanceSq(pA, pB, [pl.pos.x, pl.pos.y, pl.pos.z]) <= rr * rr) {
          this.impactLocalShot(s, pos, 'player', pl.pid, now);
          if (s.pierce > 0) {
            s.pierce--;
            if (s.hitIds) s.hitIds.add('p' + pl.pid);
            return false;
          }
          return true;
        }
      }
    }
    return false;
  }

  impactLocalShot(s, pos, kind, targetId, now) {
    const spec = WEAPONS[s.w] || WEAPONS[0];
    const pArr = [pos.x, pos.y, pos.z];
    const heavy = isHeavyWeapon(s.w);
    const boomSize = isSecondaryWeapon(s.w) ? 0.9 : 0.55;
    const boomLevel = isSecondaryWeapon(s.w) ? 0.9 : 0.5;
    if (kind === 'wall') {
      this.effects.spawnBurst(pArr, spec.color, heavy ? 8 : 3, heavy ? 9 : 4, 0.3);
      if (heavy) {
        this.effects.explosion(pArr, isSecondaryWeapon(s.w) ? 0.8 : 0.5, spec.color, this.camera);
        const d = this.me ? this.me.p.distanceTo(pos) : 30;
        if (d < 40) this.audio.explosion(0.5, d * 2, pArr);
      }
      return;
    }
    if (kind === 'reactor') {
      this.hitReactorDamage(s.dmg, s.w);
      this.effects.spawnBurst(pArr, 0xffd36b, heavy ? 12 : 5, heavy ? 14 : 7, 0.4);
      if (heavy) this.effects.explosion(pArr, 0.8, spec.color, this.camera);
      return;
    }
    if (kind === 'relay') {
      const rid = targetId | 0;
      this.hitMarkerUntil = now + 140;
      this.addWeaponXp(s.w, s.dmg);
      grantUltCharge(this, ultChargeForDamage(s.dmg));
      if (this.isHost && this.hostSim) {
        this.applyHostEvents(this.hostSim.applyRelayHit(rid, s.dmg, this.pid));
      } else {
        this.outEvents.push(['relay_hit_req', rid, Math.round(s.dmg), this.pid]);
      }
      this.audio.hit();
      this.effects.spawnBurst(pArr, 0x58e9ff, heavy ? 12 : 5, heavy ? 12 : 6, 0.35);
      if (heavy) {
        this.effects.explosion(pArr, boomSize, spec.color, this.camera);
        const d = this.me ? this.me.p.distanceTo(pos) : 25;
        this.audio.explosion(boomLevel, d * 1.8, pArr);
      }
      return;
    }
    if (kind === 'prop') {
      const id = String(targetId || '');
      const st = this.propState?.get(id);
      const def = st ? PROPS[st.type] : null;
      if (!st || !st.alive || !def) return;
      const dmg = Math.max(1, Math.round(s.dmg));
      this.hitMarkerUntil = now + 140;
      this.audio.hit();
      this.effects.spawnBurst(pArr, def.color, 6, 8, 0.3);
      if ((this.isHost || this.offline) && this.hostSim && typeof this.hostSim.applyPropHit === 'function') {
        // applyPropHit returns the drained host events: apply them locally and relay them to guests.
        const propEvents = this.hostSim.applyPropHit(id, dmg, this.pid, now);
        if (Array.isArray(propEvents) && propEvents.length) this.applyHostEvents(propEvents);
      } else {
        this.outEvents.push(['prop_hit_req', id, dmg, this.pid]);
      }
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
          if (!ob || !ob.alive || ob.ally) continue;
          const dx = other.pos.x - pos.x, dy = other.pos.y - pos.y, dz = other.pos.z - pos.z;
          const rr = s.splash + ob.radius;
          if (dx * dx + dy * dy + dz * dz <= rr * rr) {
            this.dealBotDamage(other.id, s.dmg * 0.55, [other.pos.x, other.pos.y, other.pos.z], s.w, false);
          }
        }
      }
      this.effects.spawnBurst(targetPos, spec.color, heavy ? 12 : 5, heavy ? 12 : 6, 0.35);
      if (heavy) {
        this.effects.explosion(pArr, boomSize, spec.color, this.camera);
        const d = this.me ? this.me.p.distanceTo(pos) : 25;
        this.audio.explosion(boomLevel, d * 1.8, pArr);
      }
      void b;
      return;
    }
    if (kind === 'player') {
      const target = this.players.get(targetId);
      if (!target) return;
      const dmg = Math.max(1, Math.round(s.dmg));
      if (this.offline && target.bot) this.damageOfflineBot(target, dmg, this.pid, now);
      else { this.outEvents.push(['p_hit', target.pid, dmg, this.pid, s.w]); grantUltCharge(this, ultChargeForDamage(dmg)); }
      this.addWeaponXp(s.w, dmg);
      this.hitMarkerUntil = now + 140;
      this.audio.hit();
      const tp = [target.pos.x, target.pos.y, target.pos.z];
      this.effects.spawnBurst(tp, target.color, heavy ? 12 : 5, heavy ? 12 : 6, 0.35);
      if (s.splash > 0) {
        for (const other of this.players.values()) {
          if (other.pid === target.pid || !other.online || !other.alive || !other.joined) continue;
          if (this.matchMode === 'team' && this.teamOf(other.pid) === this.teamOf(this.pid)) continue;
          const dd = other.pos.distanceTo(target.pos);
          if (dd <= s.splash + 2.2) {
            const sd = Math.max(1, Math.round(s.dmg * 0.55));
            if (this.offline && other.bot) this.damageOfflineBot(other, sd, this.pid, now);
            else { this.outEvents.push(['p_hit', other.pid, sd, this.pid, s.w]); grantUltCharge(this, ultChargeForDamage(sd)); }
            this.addWeaponXp(s.w, sd);
          }
        }
      }
      if (heavy) {
        this.effects.explosion(tp, boomSize, spec.color, this.camera);
        const d = this.me ? this.me.p.distanceTo(pos) : 25;
        this.audio.explosion(boomLevel, d * 1.8, tp);
      }
    }
  }

  dealBotDamage(botId, dmg, pos, w, direct) {
    if (!this.matchActive || this.ended) return;
    if (this.hostSim?.bots[botId]?.ally) return;
    const amount = Math.max(0.1, Math.round(dmg * 10) / 10);
    if (w !== null && w !== undefined) this.addWeaponXp(w, amount);
    grantUltCharge(this, ultChargeForDamage(amount));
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

  hitReactorDamage(dmg, w = null) {
    if (!this.matchActive || this.ended) return;
    // Core Heist: the reactor cannot be destroyed; the crew must deliver the core instead.
    if (this.matchMode !== 'coop' || isHeistObjective(this.world?.objective) || !this.hostSim || this.hostSim.reactorHp <= 0) return;
    const amount = Math.max(0.1, Math.round(dmg * 10) / 10);
    if (w !== null && w !== undefined) this.addWeaponXp(w, amount);
    grantUltCharge(this, ultChargeForDamage(amount));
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
      const spec = WEAPONS[s.w] || WEAPONS[0];
      s.life -= dt;
      if (s.mine) {
        // Remote mines stay where they were dropped and just pulse until they expire.
        if (s.life <= 0) { this.effects.shotRoot.remove(s.visual); this.remoteShots.splice(i, 1); continue; }
        s.visual.position.copy(s.pos);
        s.visual.scale.setScalar(1 + 0.12 * Math.sin(this.time * 9 + i));
        continue;
      }
      if (s.homing) {
        const flare = this.nearestFlare(s.pos, 26);
        const tgt = flare || this.resolveSeekTarget(s.targetKey);
        if (tgt) {
          _v1.copy(tgt).sub(s.pos);
          if (_v1.lengthSq() > 0.01) { _v1.normalize(); s.dir.lerp(_v1, Math.min(1, 3.5 * dt)).normalize(); }
        }
      }
      s.pos.addScaledVector(s.dir, spec.speed * dt);
      let remove = false;
      if (!insideBoxes(this.shotBoxes, s.pos.x, s.pos.y, s.pos.z)) {
        if (this.me && s.pos.distanceToSquared(this.me.p) < 6400) this.effects.spawnBurst([s.pos.x, s.pos.y, s.pos.z], spec.color, 4, 5, 0.3);
        remove = true;
      } else if (s.life <= 0) remove = true;
      if (remove) { this.effects.shotRoot.remove(s.visual); this.remoteShots.splice(i, 1); continue; }
      s.visual.position.copy(s.pos);
      if (isSecondaryWeapon(s.w) || s.w === 5) s.visual.quaternion.setFromUnitVectors(_fwdZ, s.dir);
    }
  }

  spawnEnemyShots(list) {
    const styles = [
      { color: 0xff5a45, rad: 0.28, css: '#ff5a45' }, { color: 0xffe066, rad: 0.2, css: '#ffe066' },
      { color: 0xb58cff, rad: 0.3, css: '#b58cff' }, { color: 0xff9a3d, rad: 0.38, css: '#ff9a3d' },
      { color: 0xff5fb2, rad: 0.32, css: '#ff5fb2' }, { color: 0x9dff6a, rad: 0.42, css: '#9dff6a' },
    ];
    let played = 0;
    if (list.length) this.lastHitByEnemyAt = performance.now();
    for (const e of list) {
      if (!Array.isArray(e) || e.length < 9) continue;
      const ox = +e[0], oy = +e[1], oz = +e[2], dx = +e[3], dy = +e[4], dz = +e[5];
      if (![ox, oy, oz, dx, dy, dz].every(Number.isFinite)) continue;
      const dl = Math.hypot(dx, dy, dz); if (dl < 1e-4) continue;
      const style = clamp(e[8] | 0, 0, 5); const st = styles[style] || styles[0];
      const dir = new THREE.Vector3(dx / dl, dy / dl, dz / dl);
      const pos = new THREE.Vector3(ox, oy, oz);
      const visual = this.effects.createEnemyShotVisual(style);
      this.effects.shotRoot.add(visual); visual.position.copy(pos);
      this.enemyShots.push({ pos, dir, speed: clamp(+e[7] || 50, 10, 140), dmg: clamp(+e[6] || 5, 0.5, 80), style, color: st.color, css: st.css, rad: st.rad, life: 4.4, visual });
      if (played < 2 && this.me) { this.audio.enemyShot(pos.distanceTo(this.me.p), [pos.x, pos.y, pos.z]); played++; }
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
              this.applyLocalDamage(s.dmg, null, null, now, s.pos);
              dead = true; break;
            }
          }
        }
      }
      if (dead) { this.effects.shotRoot.remove(s.visual); this.enemyShots.splice(i, 1); }
      else s.visual.position.copy(s.pos);
    }
  }

  applyLocalDamage(amount, attackerPid, w, now, srcPos = null) {
    if (!this.me || !this.me.alive || this.ended) return;
    if (now < this.me.invulnUntil) return;
    if (this.matchMode === 'team' && attackerPid && attackerPid !== this.pid && this.teamOf(attackerPid) === this.teamOf(this.pid)) return;
    this.lastHitByEnemyAt = now;
    let raw = clamp(Number(amount) || 0, 0, 200);
    // Aegis Dome absorbs incoming damage before the shield.
    if (this.me.domeUntil && now < this.me.domeUntil && (this.me.domeAbsorb || 0) > 0 && raw > 0) {
      const absorbed = Math.min(this.me.domeAbsorb, raw);
      this.me.domeAbsorb = Math.max(0, this.me.domeAbsorb - absorbed);
      if (this.me.domeAbsorb <= 0) this.me.domeUntil = 0;
      raw -= absorbed;
      this.effects.spawnShockwave?.([this.me.p.x, this.me.p.y, this.me.p.z], 0x7fe6ff, 3.2, 0.35);
      if (raw <= 0.01) { this.addToast('AEGIS DOME ABSORBED THE HIT', 'good'); return; }
    }
    const dmg = Math.round((raw / Math.max(0.5, this.identityClass().shield || 1)) * 10) / 10;
    if (dmg <= 0) return;

    this.me.shield = Math.max(0, this.me.shield - dmg);
    this.me.lastDamageAt = now;
    this.damageFlash = Math.min(1.3, this.damageFlash + 0.32 + dmg / 85);
    this.shake = Math.min(2.3, this.shake + 0.24 + dmg / 85);
    this.audio.damage();
    this.recordThreat(attackerPid, srcPos, now, dmg);
    if (this.me.shield <= 0) this.handleLocalDeath(attackerPid, w);
  }

  // Remember where a hit came from so the HUD can point a red arc at the attacker.
  recordThreat(attackerPid, srcPos, now, dmg) {
    let sx = null, sy = null, sz = null;
    if (srcPos) {
      if (srcPos.isVector3) { sx = srcPos.x; sy = srcPos.y; sz = srcPos.z; }
      else { sx = Number(srcPos[0]); sy = Number(srcPos[1]); sz = Number(srcPos[2]); }
      if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz)) { sx = null; sy = null; sz = null; }
    }
    if (sx === null && attackerPid) {
      const pl = this.players.get(attackerPid);
      const p = pl ? (pl.pos || pl.targetPos) : null;
      if (p) { sx = p.x; sy = p.y; sz = p.z; }
    }
    if (sx === null || !this.me) return;
    const dx = sx - this.me.p.x, dy = sy - this.me.p.y, dz = sz - this.me.p.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.01) return;
    this.threatDirs.push({ dx: dx / len, dy: dy / len, dz: dz / len, at: now, power: clamp(dmg / 28, 0.45, 1.6) });
    if (this.threatDirs.length > 8) this.threatDirs.splice(0, this.threatDirs.length - 8);
  }

  // Track incoming homing missiles so the HUD and audio can warn the pilot.
  updateThreats(dt, now) {
    const me = this.me;
    if (this.threatDirs.length) this.threatDirs = this.threatDirs.filter((t) => now - t.at < 1800);
    if (!me || !me.alive || !this.matchActive || this.ended) { this.missileWarn = null; return; }
    let best = null, bestD = Infinity;
    for (const s of this.remoteShots) {
      if (!isHomingWeapon(s.w) || s.mine) continue;
      // Co-op has no enemy homing weapons, and team-mates' missiles are never a threat.
      if (this.matchMode === 'coop') continue;
      if (this.matchMode === 'team' && s.owner && s.owner !== this.pid && this.teamOf(s.owner) === this.teamOf(this.pid)) continue;
      let locked = s.targetKey === `p${this.pid}`;
      const dx = me.p.x - s.pos.x, dy = me.p.y - s.pos.y, dz = me.p.z - s.pos.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (!locked && d2 < 80 * 80) {
        const d = Math.sqrt(d2) || 1;
        if ((dx * s.dir.x + dy * s.dir.y + dz * s.dir.z) / d > 0.9) locked = true;
      }
      if (!locked) continue;
      if (d2 < bestD) { bestD = d2; best = { dx: -dx, dy: -dy, dz: -dz, dist: Math.sqrt(d2) }; }
    }
    if (!best) { this.missileWarn = null; return; }
    const len = best.dist || 1;
    this.missileWarn = { dx: best.dx / len, dy: best.dy / len, dz: best.dz / len, dist: best.dist };
    if (now >= (this.nextLockBeepAt || 0)) {
      this.audio.lockBeep?.();
      this.nextLockBeepAt = now + (best.dist < 35 ? 160 : 300);
    }
  }

  drawThreatOverlay(now) {
    const canvas = this.dom.threatCanvas;
    if (!canvas) return;
    const show = this.screenMode === 'match' && this.matchActive && !this.ended && !!this.me && !this.pendingJoin && this.settings.visualAlerts !== false;
    const dirs = show ? this.threatDirs.filter((t) => now - t.at < 1800) : [];
    const missile = show ? this.missileWarn : null;
    let camDirs = [];
    let m = null;
    if (dirs.length || missile) {
      const inv = _q1.copy(this.camera.quaternion).invert();
      const toAngle = (dx, dy, dz) => {
        _v1.set(dx, dy, dz).applyQuaternion(inv);
        if (_v1.lengthSq() < 1e-6) return Math.PI;
        return Math.atan2(_v1.x, _v1.y);
      };
      camDirs = dirs.map((t) => ({ angle: toAngle(t.dx, t.dy, t.dz), age: now - t.at, power: t.power || 1 }));
      if (missile) m = { angle: toAngle(missile.dx, missile.dy, missile.dz), dist: missile.dist, pulse: 0.5 + 0.5 * Math.sin(now / 90) };
    }
    drawThreats(canvas, { dirs: camDirs, missile: m });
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
      const baseScale = h.baseScale || (h.boss ? 1.85 : h.ally ? 0.82 : 1);
      if (h.flash > 0) {
        h.flash = Math.max(0, h.flash - dt * 5);
        h.group.scale.setScalar(baseScale * (1 + h.flash * 0.09));
      } else if (Math.abs(h.group.scale.x - baseScale) > 0.01) h.group.scale.setScalar(baseScale);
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
      if (!this.locked && !this.touchEnabled) { if (e.button === 0) this.requestLock(); return; }
      if (this.chatOpen) return;
      const act = this.actionForCode('Mouse' + e.button);
      if (act === 'primary' || (!act && e.button === 0)) { this.mouse.left = true; this.firePrimary(); }
      else if (act === 'secondary' || (!act && e.button === 2)) { this.mouse.right = true; this.fireSecondary(); }
      e.preventDefault();
    });
    window.addEventListener('mouseup', (e) => {
      const act = this.actionForCode('Mouse' + e.button);
      if (e.button === 0 || act === 'primary') this.mouse.left = false;
      if (e.button === 2 || act === 'secondary') this.mouse.right = false;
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

  actionForCode(code) {
    const kb = this.settings.keybinds || DEFAULT_KEYBINDS;
    for (const id of KEY_ACTION_IDS) if (kb[id] === code) return id;
    if (code === 'ShiftRight' && kb.boosting === 'ShiftLeft') return 'boosting';
    if (code === 'ControlRight' && kb.down === 'KeyC') return 'down';
    return null;
  }

  isDown(action, fallbackCode) {
    const kb = this.settings.keybinds || DEFAULT_KEYBINDS;
    const code = kb[action] || fallbackCode;
    if (!code) return false;
    if (code.startsWith('Mouse')) {
      if (code === 'Mouse0') return this.mouse.left;
      if (code === 'Mouse2') return this.mouse.right;
      return !!this.mouse.middle;
    }
    if (this.keys.has(code)) return true;
    if (code === 'ShiftLeft' && this.keys.has('ShiftRight')) return true;
    if (code === 'KeyC' && (this.keys.has('ControlLeft') || this.keys.has('ControlRight'))) return true;
    return false;
  }

  onKeyDown(e) {
    const t = e.target;
    const tag = (t?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || t?.isContentEditable) return;
    if (this.screenMode !== 'match') return;
    if (this.spectating) {
      if (e.code === 'ArrowLeft' || e.code === 'ArrowRight' || e.code === 'Tab' || e.code === 'KeyQ' || e.code === 'KeyE') {
        e.preventDefault();
        if (!e.repeat) {
          const back = e.code === 'ArrowLeft' || e.code === 'KeyQ' || (e.code === 'Tab' && e.shiftKey);
          this.cycleSpectateTarget(back ? -1 : 1);
        }
      }
      return;
    }
    const action = this.actionForCode(e.code);
    if (e.code === 'Enter' || action === 'chat') {
      if (!this.ended && !this.chatOpen) { e.preventDefault(); this.opts.onRequestChat?.(); }
      return;
    }
    if (this.chatOpen || this.ended) return;
    if (this.upgradeOpen) {
      if (e.repeat) { e.preventDefault(); return; }
      const pauseEl = document.getElementById('pause-overlay');
      if (pauseEl && !pauseEl.classList.contains('hidden')) return;
      const pick = e.code === 'Digit1' || e.code === 'Numpad1' ? 0 : e.code === 'Digit2' || e.code === 'Numpad2' ? 1 : e.code === 'Digit3' || e.code === 'Numpad3' ? 2 : -1;
      if (pick >= 0) { e.preventDefault(); this.pickUpgrade(pick); }
      return;
    }
    this.keys.add(e.code);
    if (action === 'ultimate' || (action === null && e.code === 'KeyB' && !this.settings?.keybinds?.ultimate)) {
      e.preventDefault();
      if (!e.repeat) this.activateUltimate();
      return;
    }
    if (action === 'flare') { e.preventDefault(); this.fireFlare(); return; }
    if (action === 'nextWeapon') { this.cycleSecondary(); return; }
    if (action === 'mapHold') { e.preventDefault(); this.mapHeld = true; return; }
    if (action === 'map') { e.preventDefault(); this.toggleMap(); return; }
    if (action === 'ping') { e.preventDefault(); this.sendPing(); return; }
    switch (e.code) {
      case 'Digit1': this.selectPrimary(0); break;
      case 'Digit2': this.selectPrimary(1); break;
      case 'Digit3': this.selectPrimary(2); break;
      case 'Digit4': this.selectPrimary(3); break;
      case 'KeyZ': this.sendRadio('attack'); break;
      case 'KeyG': this.sendRadio('defend'); break;
      case 'KeyH': this.sendRadio('help'); break;
      case 'KeyJ': this.sendRadio('nice'); break;
      case 'Tab': case 'Space': case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight': e.preventDefault(); break;
      default: break;
    }
  }

  onKeyUp(e) {
    this.keys.delete(e.code);
    const kb = this.settings.keybinds || DEFAULT_KEYBINDS;
    if (e.code === 'Tab' || e.code === kb.mapHold) this.mapHeld = false;
  }

  toggleMap() {
    this.mapOpen = !this.mapOpen;
    this.opts.onTutorialAction?.('map');
    return this.mapOpen;
  }

  setChatOpen(open) {
    this.chatOpen = !!open;
    if (open) {
      this.keys.clear(); this.mouse.left = false; this.mouse.right = false; this.mapHeld = false;
      if (this.locked && document.exitPointerLock) document.exitPointerLock();
    }
  }

  requestLock() {
    if (this.touchEnabled) { this.locked = false; return; }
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
    const s = this.settings;
    s.sensitivity = clamp(Number(s.sensitivity) || 1, 0.3, 2.5);
    s.volume = clamp(Number(s.volume) || 0, 0, 1);
    const music = Number(s.musicVolume);
    s.musicVolume = clamp(Number.isFinite(music) ? music : 0.5, 0, 1);
    s.fov = clamp(Number(s.fov) || 78, 60, 110);
    s.keybinds = normalizeKeybinds(s.keybinds);
    s.palette = PALETTES.includes(s.palette) ? s.palette : 'default';
    s.hudScale = clamp(Number.isFinite(Number(s.hudScale)) ? Number(s.hudScale) : 1, 0.8, 1.3);
    s.visualAlerts = s.visualAlerts !== false;
    s.renderScale = clamp(Number.isFinite(Number(s.renderScale)) ? Number(s.renderScale) : 1, 0.5, 1);
    s.bloom = s.bloom !== false;
    s.effectsQuality = s.effectsQuality === 'low' ? 'low' : 'high';
    s.touchMode = ['auto', 'on', 'off'].includes(s.touchMode) ? s.touchMode : 'auto';
    s.autoQuality = s.autoQuality !== false;
    s.screenShake = s.screenShake !== false;
    s.textSize = s.textSize === 'large' ? 'large' : 'normal';
    const nextKeys = next || {};
    if ('autoQuality' in nextKeys || 'renderScale' in nextKeys || 'bloom' in nextKeys || 'effectsQuality' in nextKeys) this.resetAutoPerf();
    try { localStorage.setItem('dd_settings', JSON.stringify(s)); } catch { /* ignore */ }
    this.audio.setVolume(s.volume);
    this.audio.setMusicVolume(s.musicVolume);
    this.audio.setMuted(s.muted);
    if (this.camera) { this.camera.fov = s.fov; this.camera.updateProjectionMatrix(); }
    this.applyAccessibility();
    this.applyGraphics();
  }

  leaveSession() {
    this.releaseLock();
    this.transport = null; this.roomCode = ''; this.pid = ''; this.pendingInfo = null; this.matchId = 0;
    clearTimeout(this.rejoinTimer); this.rejoinTimer = null; this.rejoinHoldUntil = 0; this.socketLost = false;
    this.resetAutoPerf(false);
    this.offline = false; this.offlineBots = [];
    this.me = null; this.hostSim = null; this.matchActive = false; this.ended = false; this.pendingJoin = false;
    this.joinedActive = false; this.isHost = false; this.hostPid = null; this.summary = null;
    this.chatOpen = false; this.mapOpen = false; this.mapHeld = false; this.keys.clear();
    this.scores.clear(); this.online.clear();
    this.enterHero();
  }

  readGamepad() {
    let pads = [];
    try { pads = navigator.getGamepads ? navigator.getGamepads() : []; } catch { pads = []; }
    let gp = null;
    for (const p of pads) if (p && p.connected) { gp = p; break; }
    if (!gp) return null;
    const dz = (v) => (Math.abs(v || 0) < 0.18 ? 0 : clamp(v, -1, 1));
    const ax = gp.axes || [];
    const btn = (i) => !!(gp.buttons?.[i] && (gp.buttons[i].pressed || (gp.buttons[i].value ?? 0) > 0.4));
    return {
      lx: dz(ax[0]), ly: dz(ax[1]), rx: dz(ax[2]), ry: dz(ax[3]),
      a: btn(0), b: btn(1), x: btn(2), y: btn(3), lb: btn(4), rb: btn(5), lt: btn(6), rt: btn(7),
      up: btn(12), down: btn(13), left: btn(14), right: btn(15),
    };
  }

  updateLocalControls(dt, now) {
    const me = this.me;
    if (!me || !me.alive) return;
    const gp = this.readGamepad();
    const cls = this.identityClass();
    const T = this.touch || {};
    const touchOn = !!T.active;
    // orientation: yaw/pitch around the ship's local axes for true 6DOF flight
    if (gp) {
      if (gp.lx) me.q.multiply(_q1.setFromAxisAngle(_axY, -gp.lx * 2.3 * cls.turn * dt));
      if (gp.ly) me.q.multiply(_q2.setFromAxisAngle(_axX, -gp.ly * 1.85 * cls.turn * dt));
    }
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
    if (touchOn) {
      const tdx = T.lookDx || 0, tdy = T.lookDy || 0;
      T.lookDx = 0; T.lookDy = 0;
      if (tdx || tdy) {
        const sens = 0.0044 * this.settings.sensitivity;
        const yaw = clamp(-tdx * sens, -0.3, 0.3);
        const myAdj = this.settings.invertY ? -tdy : tdy;
        const pitch = clamp(-myAdj * sens, -0.26, 0.26);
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
    if (yawRate) me.q.multiply(_q1.setFromAxisAngle(_axY, yawRate * cls.turn * dt));
    if (pitchRate) me.q.multiply(_q2.setFromAxisAngle(_axX, pitchRate * cls.turn * dt));
    let rollRate = ((this.isDown('rollLeft', 'KeyQ') ? 1 : 0) - (this.isDown('rollRight', 'KeyE') ? 1 : 0)) * 2.2 * cls.turn;
    if (touchOn && T.roll) rollRate += (Number(T.roll) || 0) * 2.2 * cls.turn;
    if (gp) rollRate += -gp.rx * 2.4 + (gp.rb ? -1.8 : 0) + (gp.lb ? 1.8 : 0);
    if (rollRate) me.q.multiply(_q1.setFromAxisAngle(_axZ, rollRate * dt));
    me.q.normalize();

    let f = (this.isDown('forward', 'KeyW') ? 1 : 0) - (this.isDown('back', 'KeyS') ? 1 : 0);
    let s = (this.isDown('strafeRight', 'KeyD') ? 1 : 0) - (this.isDown('strafeLeft', 'KeyA') ? 1 : 0);
    let u = (this.isDown('up', 'Space') ? 1 : 0) - (this.isDown('down', 'KeyC') ? 1 : 0);
    let boostHeld = this.isDown('boosting', 'ShiftLeft');
    if (touchOn) {
      f += Number(T.moveY) || 0; s += Number(T.moveX) || 0; u += Number(T.vertical) || 0;
      boostHeld = boostHeld || !!T.boost;
    }
    if (gp) {
      f += gp.ry < 0 ? -gp.ry : gp.ry * 0.75; // right stick Y: forward / reverse
      s += (gp.right ? 1 : 0) - (gp.left ? 1 : 0);
      u += (gp.up ? 1 : 0) - (gp.down ? 1 : 0);
      boostHeld = boostHeld || gp.a;
    }
    f = clamp(f, -1, 1); s = clamp(s, -1, 1); u = clamp(u, -1, 1);

    const haste = now < this.buffs.hasteUntil;
    const tune = lowGravityTuning(this.world?.modifier || 'none');
    const evtId = this.activeMineEvent();
    const evTune = eventFlightTuning(evtId);
    const carrying = this.matchMode === 'coop' && isHeistObjective(this.world?.objective) && this.coreState === 'carried' && this.coreCarrier === this.pid;
    const carryK = carrying ? HEIST.carrySpeedMult : 1;
    const speedK = (haste ? 1.32 : 1) * cls.speed * this.flightSpeedMult() * evTune.speedMult * carryK;
    const boosting = boostHeld && (f !== 0 || s !== 0 || u !== 0) && me.boost > 0.5;
    me.flags = boosting ? 1 : 0;
    if (boosting) me.boost = Math.max(0, me.boost - 30 * dt);
    else me.boost = Math.min(SHIP_MAX_BOOST, me.boost + 19 * dt);

    const { fwd, right, up } = this.shipBasis();
    const acc = cls.accel * tune.accelMult;
    if (f) me.v.addScaledVector(fwd, (f > 0 ? (boosting ? 168 : 94) : 64) * f * speedK * acc * dt);
    if (s) me.v.addScaledVector(right, 76 * s * speedK * acc * dt);
    if (u) me.v.addScaledVector(up, 76 * u * speedK * acc * dt);
    const assist = !!this.settings.flightAssist;
    if (assist) {
      // Flight assist: auto-level the horizon and bleed off drift when thrust is released.
      const rightW = _v1.set(1, 0, 0).applyQuaternion(me.q);
      if (Math.abs(rightW.y) > 0.002) {
        me.q.multiply(_q1.setFromAxisAngle(_axZ, -clamp(rightW.y, -1, 1) * 1.9 * dt));
        me.q.normalize();
      }
    }
    if (evTune.upAccel) me.v.y += evTune.upAccel * dt;
    const drifting = !f && !s && !u;
    me.v.multiplyScalar(Math.exp(-(assist && drifting ? 2.35 : 1.38) * tune.dampingMult * evTune.dampingMult * dt));
    const cap = (boosting ? 56 : 40) * (haste ? 1.2 : 1) * cls.speed * this.flightSpeedMult() * tune.speedMult * evTune.speedMult * carryK;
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
        if (this.isPve() && this.hostSim && this.hostSim.reactorHp > 0) {
          const rp = this.world.reactorPos;
          const dx = me.p.x - rp[0], dy = me.p.y - rp[1], dz = me.p.z - rp[2];
          const d = Math.hypot(dx, dy, dz);
          const keep = 7.6;
          if (d < keep && d > 0.001) {
            const nx = dx / d, ny = dy / d, nz = dz / d;
            const px = rp[0] + nx * keep, py = rp[1] + ny * keep, pz = rp[2] + nz * keep;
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
    if (this.mouse.left || (touchOn && T.fire)) this.firePrimary();
    if (this.mouse.right || (touchOn && T.secondary)) this.fireSecondary();
    if (gp) {
      if (gp.rt) this.firePrimary();
      if (gp.lt) this.fireSecondary();
      if (gp.b && !this.padPrev.b) this.fireFlare();
      if (gp.x && !this.padPrev.x) this.cyclePrimary(1);
      if (gp.y && !this.padPrev.y) this.cycleSecondary();
      this.padPrev = { a: gp.a, b: gp.b, x: gp.x, y: gp.y };
    }
  }

  updateCamera(dt) {
    const me = this.me;
    if (!me) return;
    const baseFov = clamp(Number(this.settings.fov) || 78, 60, 110);
    let targetFov = baseFov;
    const finNow = !!this.finisherUntil && performance.now() < this.finisherUntil;
    const meltNow = this.matchActive && !this.ended && !!this.escapeActive;
    if (me.alive) {
      this.camera.position.copy(me.p);
      const right = _v1.set(1, 0, 0).applyQuaternion(me.q);
      const up = _v2.set(0, 1, 0).applyQuaternion(me.q);
      const sh = this.settings.screenShake === false ? 0 : this.shake + (meltNow ? 0.1 + 0.04 * Math.sin(this.time * 7) : 0);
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
      targetFov = baseFov + (boosting ? 7 : 0) + clamp(me.v.length() / 56, 0, 1) * 2.5 + (finNow ? FINISHER.fovKick : 0);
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
    if (this.spectating) { this.updateSpectate(dt, now); return; }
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
    // Finisher cam: slow the simulation for a short beat, then clear the overlay.
    if (this.finisherUntil) {
      if (now < this.finisherUntil) dt *= FINISHER.slowScale;
      else this.clearFinisher();
    }
    const me = this.me;
    if (me.domeUntil && now >= me.domeUntil) { me.domeUntil = 0; me.domeAbsorb = 0; }
    if (this.matchActive && !this.ended && !this.replayRecorder) this.createReplayRecorder();
    if (this.matchActive && !this.ended && !this.clipMatchStarted) { this.clipMatchStarted = true; this.startClipRecorder(); }
    this.elapsed += dt;
    this.recordReplayFrame(dt);
    this.updateGhost();
    me.fireCd = Math.max(0, me.fireCd - dt);
    me.secondaryCd = Math.max(0, me.secondaryCd - dt);
    me.flareCd = Math.max(0, me.flareCd - dt);
    me.energyDelay = Math.max(0, me.energyDelay - dt);
    if (me.alive && me.energyDelay <= 0 && me.energy < SHIP_MAX_ENERGY) me.energy = Math.min(SHIP_MAX_ENERGY, me.energy + 15 * dt);
    const regenStacks = this.upgradeCount('regen');
    if (regenStacks > 0 && me.alive && this.matchActive && !this.ended && now - (me.lastDamageAt || 0) > 5000 && me.shield < this.maxShield()) {
      me.shield = Math.min(this.maxShield(), me.shield + 3 * regenStacks * dt);
    }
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
      // Host/offline heist: mirror the host-sim core so the visual and HUD track it without a guest batch.
      const hc = this.hostSim.core;
      if (hc) this.applyCoreSnapshot([hc.state, hc.pos?.[0] ?? 0, hc.pos?.[1] ?? 0, hc.pos?.[2] ?? 0, hc.carrier || '']);
      if (this.hostSim.timedOut) { this.hostSim.timedOut = false; this.hostEndMatch('failed', 'MELTDOWN'); }
      else if (this.isPvp() && this.hostSim.roundExpired) {
        this.hostSim.roundExpired = false;
        const detail = this.roundWinnerDetail();
        this.hostEndMatch('anarchy', detail);
      }
      this.serverSyncAcc += dt;
      if (this.serverSyncAcc >= 5 && !this.offline && this.roomCode && this.transport) {
        this.serverSyncAcc = 0;
        this.opts.onMatchState?.(this.snapshotState());
      }
    }

    this.reactorHp = this.isPve() ? this.hostSim.reactorHp : this.reactorMax;
    this.escapeActive = (this.matchMode === 'coop' || this.matchMode === 'raid') && this.hostSim.escapeActive;
    this.escapeRemaining = this.hostSim.escapeRemaining;
    if (this.escapeActive && !this.reactorDownHandled) this.handleReactorDown();
    if (this.escapeActive && !this.ended) {
      for (const mark of [30, 15, 5]) {
        if (this.escapeRemaining > 0 && this.escapeRemaining <= mark && !this.calloutMarks[mark]) {
          this.calloutMarks[mark] = true;
          this.addToast(`MELTDOWN IN ${mark} SECONDS`, 'danger');
          this.addFeed(`MELTDOWN — ${mark} SECONDS LEFT`, 'danger');
          try { this.audio.eventAlert?.('lava'); } catch { /* audio is optional */ }
          this.shake = Math.min(2.2, this.shake + (mark <= 5 ? 0.4 : 0.2));
        }
      }
    }

    this.updateBotsVisual(dt);
    this.updateHazards(dt, now);
    if (this.offline && this.matchActive && !this.ended) this.updateOfflineBots(dt, now);
    this.updateRemotePlayers(dt, now);
    this.updatePickups(dt, now);
    this.updateFlares(dt);
    this.updateLocalShots(dt, now);
    this.updateRemoteShots(dt);
    this.updateEnemyShots(dt, now);
    this.updateThreats(dt, now);

    if (this.matchActive && !this.ended && !me.alive && me.respawnAt && now >= me.respawnAt) this.respawnLocal(now);

    // Co-op and Survival revive: hold R near a downed ally to bring them back.
    this.reviveCooldown = Math.max(0, this.reviveCooldown - dt);
    if (this.isPve() && me.alive && this.matchActive && !this.ended && this.isDown('revive', 'KeyR') && this.reviveCooldown <= 0) {
      for (const pl of this.players.values()) {
        if (!pl.joined || !pl.online || pl.alive) continue;
        if (now - pl.lastRecv > 4500) continue;
        const d = Math.hypot(pl.targetPos.x - me.p.x, pl.targetPos.y - me.p.y, pl.targetPos.z - me.p.z);
        if (d < REVIVE_RANGE) {
          this.reviveCooldown = 1.6;
          this.outEvents.push(['revive_req', pl.pid, this.pid]);
          this.addToast(t('game.toast.reviving', { name: pl.name.toUpperCase() }), 'good');
          this.addFeed(`HOLDING POSITION — REVIVING ${pl.name}`, 'good');
          break;
        }
      }
    }

    // Full-squad extraction: every living pilot must reach the exit.
    if (this.matchActive && !this.ended && (this.matchMode === 'coop' || this.matchMode === 'raid') && me.alive && this.hostSim.reactorHp <= 0 && this.hostSim.escapeActive) {
      const ep = this.world.exitPos; const er = this.world.exitRadius || EXIT_RADIUS;
      const dx = me.p.x - ep[0], dy = me.p.y - ep[1], dz = me.p.z - ep[2];
      if (dx * dx + dy * dy + dz * dz < er * er && this.exitCooldown <= 0 && !this.extracted) {
        this.exitCooldown = 0.65;
        if (this.isHost) {
          this.applyHostEvents(this.hostSim.markEscaped(this.pid));
          this.checkExtractionComplete();
        } else {
          this.extracted = true;
          this.outEvents.push(['exit', this.pid, r2(me.p.x), r2(me.p.y), r2(me.p.z)]);
          this.addToast('EXIT REACHED — HOLD FOR THE CREW', 'good');
        }
      }
    }

    // Black box recovery objective: fly into the data core to unseal the reactor.
    if (this.matchActive && !this.ended && this.matchMode === 'coop' && me.alive && this.hostSim.objective === 'blackbox' && !this.hostSim.blackboxCollected && this.world.blackbox) {
      const bp = this.world.blackbox.pos;
      const bx = me.p.x - bp[0], by = me.p.y - bp[1], bz = me.p.z - bp[2];
      const br = this.world.blackbox.radius || BLACKBOX_RADIUS;
      if (bx * bx + by * by + bz * bz < br * br) {
        if (this.isHost) this.applyHostEvents(this.hostSim.applyBlackboxCollect(this.pid));
        else if (now - (this.lastBlackboxReqAt || 0) > 900) {
          this.lastBlackboxReqAt = now;
          this.outEvents.push(['blackbox_req', this.pid]);
        }
      }
    }

    // Optional bonus objective: fly into the hidden intel core to recover it for score.
    if (this.matchActive && !this.ended && me.alive && this.hostSim && this.isPve() && this.world.intel && !this.hostSim.intelCollected) {
      const ip = this.world.intel.pos;
      const ix = me.p.x - ip[0], iy = me.p.y - ip[1], iz = me.p.z - ip[2];
      const ir = this.world.intel.radius || INTEL.radius;
      if (ix * ix + iy * iy + iz * iz < ir * ir) {
        if (this.isHost) this.applyHostEvents(this.hostSim.applyIntelCollect(this.pid));
        else if (now - (this.lastIntelReqAt || 0) > 900) {
          this.lastIntelReqAt = now;
          this.outEvents.push(['intel_req', this.pid]);
        }
      }
    }

    // Adaptive soundtrack + meltdown/lava embers (throttled).
    this.musicAcc += dt;
    if (this.musicAcc >= 0.5) { this.musicAcc = 0; this.updateMusicIntensity(now); }
    this.emAcc += dt;
    if (this.emAcc >= 0.6 && this.world) {
      this.emAcc = 0;
      if (this.matchActive && !this.ended && this.escapeActive) {
        this.effects.spawnEmbers?.(this.world.reactorPos, 0xff7a3d, 12, 2.6);
      } else if (this.activeMineEvent() === 'lava' && me.alive) {
        this.effects.spawnEmbers?.([me.p.x, me.p.y, me.p.z], 0xff7a3d, 6, 1.6);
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
    this.drawThreatOverlay(now);
  }

  // Local offline practice drill: solo co-op on Foundry Ring, no server or rankings.
  startPractice({ pid, name, color } = {}) {
    this.releaseLock();
    this.roomCode = ''; this.transport = null;
    this.pid = pid || this.pid || 'solo';
    this.name = name || this.name || 'PILOT';
    this.color = color || PLAYER_COLORS[0];
    this.joinOrder = 0; this.team = 0;
    this.matchId = 0; this.matchMode = 'coop'; this.matchDifficulty = 'cadet';
    this.worldSeed = 0x9fa11ce;
    this.screenMode = 'match';
    this.offline = false; this.offlineBots = [];
    const world = createWorld(this.worldSeed, 'coop', 'cadet', { mapId: 'arena', rules: { relays: true, boss: false, hazards: false } });
    this.setupWorldVisuals(world, { hero: false });
    this.scores.clear();
    this.initializeRuntime(); this.resetBotsForNewMatch();
    this.ensureScore(this.pid);
    this.matchActive = true; this.ended = false; this.finishNotified = false; this.summary = null;
    this.joinedActive = true; this.pendingJoin = false;
    this.isHost = true; this.hostPid = this.pid; this.hostGraceUntil = 0;
    this.elapsed = 0; this.currentCellId = 'bay';
    const now = performance.now();
    this.resetMe(spawnPointForMatch(world, 'coop', 0), now);
    this.camera.fov = clamp(this.settings.fov || 78, 60, 110); this.camera.updateProjectionMatrix();
    this.dom.mapOverlay?.classList.add('hidden');
    this.setVisible('waiting-overlay', false);
    this.setVisible('respawn-overlay', false);
    this.opts.onEnterGame?.();
    this.audio.startEngine(); this.audio.init(); this.audio.setAlarm(false);
    this.showBanner('PRACTICE RANGE', 'FOUNDRY RING // SOLO FLIGHT DRILL // ESC TO LEAVE', 3.2);
    this.addFeed('PRACTICE RANGE — NO CREW, NO RANKINGS. PRESS ESC TO LEAVE', 'info');
    this.addFeed('DESTROY THE TWO SHIELD RELAYS, THEN THE REACTOR', 'info');
    this.netAcc = NET_TICK; this.helloCooldown = 999;
  }

  // -------------------------------------------------------------------------
  // Solo / offline play, AI pilot bots, hazards and match snapshots
  // -------------------------------------------------------------------------
  startOffline(opts = {}) {
    this.releaseLock();
    this.roomCode = ''; this.transport = null;
    this.pid = opts.pid || this.pid || 'solo';
    this.name = opts.name || this.name || 'PILOT';
    this.color = opts.color || PLAYER_COLORS[0];
    this.joinOrder = 0; this.team = +opts.team === 1 ? 1 : 0;
    const mode = Object.hasOwn(MODES, opts.mode || '') ? opts.mode : 'coop';
    const difficulty = Object.hasOwn(DIFFICULTIES, opts.difficulty || '') ? opts.difficulty : 'pilot';
    const mapId = MAP_IDS.includes(opts.mapId) ? opts.mapId : (mode === 'coop' ? 'abyss' : 'arena');
    this.matchId = 0; this.matchMode = mode; this.matchDifficulty = difficulty;
    this.worldSeed = (Number.isFinite(+opts.seed) && +opts.seed > 0 ? Math.floor(+opts.seed) : (Math.floor(Math.random() * 0xffffffff) || 7)) >>> 0;
    this.screenMode = 'match';
    this.offline = true;
    const pve = mode === 'coop' || mode === 'survival' || mode === 'raid';
    const raidMode = mode === 'raid';
    const pilotBots = pve ? 0 : clamp(Math.floor(Number(opts.bots ?? 3) || 0), 0, 6);
    const wingmen = pve ? clamp(Math.floor(Number(opts.wingmen) || 0), 0, MAX_WINGMEN) : 0;
    const modifier = normalizeModifier(opts.modifier, mode);
    const rules = {
      relays: raidMode ? true : (mode === 'coop' && opts.relays !== false),
      objective: mode === 'coop' && (opts.objective === 'heist' || OBJECTIVE_IDS.includes(opts.objective)) ? opts.objective : 'core',
      boss: mode === 'coop' && opts.boss !== false,
      hazards: opts.hazards !== false,
      killLimit: pve ? 0 : Math.floor(Number(opts.killLimit) || KILL_LIMIT),
      roundMinutes: pve ? 0 : Math.floor(Number(opts.roundMinutes === undefined ? 6 : opts.roundMinutes) || 0),
      botCount: pve ? wingmen : 0,
      crew: pve ? 1 + wingmen : 1,
      modifier,
    };
    const world = createWorld(this.worldSeed, mode, difficulty, { mapId, rules });
    this.setupWorldVisuals(world, { hero: false });
    this.scores.clear();
    this.initializeRuntime(); this.resetBotsForNewMatch();
    this.ensureScore(this.pid);
    this.matchActive = true; this.ended = false; this.finishNotified = false; this.summary = null;
    this.joinedActive = true; this.pendingJoin = false;
    this.isHost = true; this.hostPid = this.pid; this.hostGraceUntil = 0;
    this.elapsed = 0; this.currentCellId = 'bay';
    this.serverSyncAcc = 0;
    const now = performance.now();
    this.resetMe(spawnPointForMatch(world, mode, 0, this.team), now);
    // Expedition carry: apply upgrade cards from the previous mine, then set the shield as a
    // share of the new shield cap (Hull Plating changes the cap, so compute it after upgrades).
    const carry = opts.carry && typeof opts.carry === 'object' ? opts.carry : null;
    let carryShown = false;
    if (carry) {
      const maxes = Object.fromEntries(UPGRADE_IDS.map((id) => [id, UPGRADES[id]?.max || 1]));
      const carriedUpgrades = normalizeUpgrades(carry.upgrades, UPGRADE_IDS, maxes);
      for (const [id, count] of Object.entries(carriedUpgrades)) this.upgrades[id] = count;
      const carryPct = Number(carry.shieldPct);
      this.me.shield = carriedShield(this.maxShield(), carryPct);
      this.me.energy = SHIP_MAX_ENERGY;
      // Ordnance Rack raises secondary ammo caps; fill the racks for the carried run.
      this.me.ammo = SECONDARY_WEAPONS.map((w) => this.ammoCap(w));
      this.renderUpgradeTraits();
      carryShown = Object.keys(carriedUpgrades).length > 0 || (Number.isFinite(carryPct) && carryPct < 1);
    }
    // Expedition banner text: stage number and mine name replace the generic solo banner.
    const expedition = opts.expedition && typeof opts.expedition === 'object' ? opts.expedition : null;
    const expStage = expedition ? Math.max(1, Math.floor(Number(expedition.stage) || 1)) : 0;
    const expTotal = expedition ? Math.max(expStage, Math.floor(Number(expedition.total) || expStage)) : 0;
    const expTag = expedition ? `MINE ${expStage}/${expTotal}` : '';
    this.camera.fov = clamp(this.settings.fov || 78, 60, 110); this.camera.updateProjectionMatrix();
    this.dom.mapOverlay?.classList.add('hidden');
    this.setVisible('waiting-overlay', false);
    this.setVisible('respawn-overlay', false);
    this.opts.onEnterGame?.();
    this.audio.startEngine(); this.audio.init(); this.audio.setAlarm(false);
    if (pilotBots) this.spawnOfflineBots(pilotBots, mode, this.team);
    this.setupGhost(opts.ghost);
    const modeLabel = mode === 'coop' ? 'MINE RUN' : mode === 'raid' ? 'LEVIATHAN RAID' : mode === 'survival' ? 'SURVIVAL' : mode === 'team' ? 'TEAM ANARCHY' : 'ANARCHY';
    const sub = mode === 'coop' ? `${String(world.mapName || '').toUpperCase()} // OFFLINE SOLO`
      : mode === 'raid' ? `${String(world.mapName || '').toUpperCase()} // LEVIATHAN RAID // OFFLINE SOLO`
        : mode === 'survival' ? `${String(world.mapName || '').toUpperCase()} // DEFEND THE REACTOR FOR ${SURVIVAL.waves} WAVES`
          : `OFFLINE VS ${pilotBots} PILOT BOT${pilotBots === 1 ? '' : 'S'}`;
    const bannerTitle = opts.bannerTitle ? String(opts.bannerTitle) : expedition ? (expedition.title ? String(expedition.title) : 'EXPEDITION') : `SOLO // ${modeLabel}`;
    const expSub = `${String(world.mapName || '').toUpperCase()} // ${expTag}`;
    const bannerSub = opts.bannerSub ? String(opts.bannerSub) : expedition ? expSub : sub;
    this.showBanner(bannerTitle, bannerSub, 3.0);
    this.addFeed(pve ? 'OFFLINE SORTIE — PROGRESS IS SAVED ON THIS DEVICE' : `OFFLINE ${modeLabel} — FIRST TO ${world.killLimit} KILLS`, 'info');
    if (expedition) this.addFeed(`EXPEDITION — ${expTag} — ${String(world.mapName || '').toUpperCase()}`, 'warn');
    if (carryShown) this.addFeed('EXPEDITION CARRY — UPGRADES AND SHIELD DAMAGE CARRIED OVER', 'good');
    if (world.modifier !== 'none') this.addFeed(`MODIFIER — ${MODIFIERS[world.modifier]?.short || world.modifier.toUpperCase()}`, 'warn');
    if (this.ghost) this.addFeed(`GHOST TO BEAT — ${this.ghost.callsign.toUpperCase()} (${this.ghost.score} PTS)`, 'warn');
    if (wingmen > 0) this.addFeed(`${wingmen} WINGMAN DRONE${wingmen === 1 ? '' : 'S'} LAUNCHED — THEY HUNT ROBOTS FOR YOU`, 'good');
    if (mode === 'survival') this.addFeed(`SURVIVAL — KEEP ROBOTS AWAY FROM THE REACTOR FOR ${SURVIVAL.waves} WAVES · UPGRADE CARDS EVERY THIRD WAVE`, 'warn');
    if (pve && world.intel) this.addFeed('OPTIONAL: RECOVER THE HIDDEN INTEL CORE FOR +500 SCORE', 'info');
    if (mode === 'coop' && world.objective === 'blackbox') this.addFeed('RECOVER THE BLACK BOX BEFORE ATTACKING THE REACTOR', 'info');
    if (mode === 'coop' && world.objective === 'drill') this.addFeed('GUARD THE MINING DRILL UNTIL IT CORES THE REACTOR', 'info');
    if (mode === 'coop' && world.bossEnabled) this.addFeed('CORE WARDEN PRIME GUARDS THE REACTOR — THREE PHASES', 'danger');
    if (mode === 'coop' && world.objective === 'heist') this.addFeed('CORE HEIST — BREAK THE RELAYS, CARRY THE CORE TO THE LANDING BAY', 'warn');
    if (raidMode) this.addFeed('LEVIATHAN RAID — BREAK THE RELAYS, KILL THE LEVIATHAN, ESCAPE THE MELTDOWN', 'danger');
    this.netAcc = 0; this.helloCooldown = 999;
  }

  // Snapshot of the current run for the next Expedition mine. Still safe after the match ends.
  getExpeditionCarry() {
    const upgrades = {};
    for (const id of UPGRADE_IDS) {
      const n = this.upgradeCount(id);
      if (n > 0) upgrades[id] = n;
    }
    const max = this.maxShield();
    const shieldPct = this.me ? shieldFraction(this.me.shield, max) : 0;
    return { shieldPct, upgrades };
  }

  spawnOfflineBots(count, mode, playerTeam) {
    const now = performance.now();
    const classIds = Object.keys(SHIP_CLASSES), loadoutIds = Object.keys(LOADOUTS);
    for (let i = 0; i < count; i++) {
      const pid = `bot${i}`;
      const team = mode === 'team' ? (i % 2 === 0 ? 1 - playerTeam : playerTeam) : 0;
      const spawn = spawnPointForMatch(this.world, mode, i + 1, team);
      // Named rival pilots with a skill tier and a ship class (ace bots are tougher).
      const role = BOT_PILOT_ROSTER[i % BOT_PILOT_ROSTER.length] || { name: this.botNames[i % this.botNames.length], skill: 'pilot', shipClass: classIds[i % classIds.length], taunt: '' };
      const skillId = Object.hasOwn(BOT_PILOT_SKILLS, role.skill) ? role.skill : 'pilot';
      const skill = BOT_PILOT_SKILLS[skillId];
      const shipClass = SHIP_CLASSES[role.shipClass] ? role.shipClass : classIds[i % classIds.length];
      const identity = resolveSelection({
        shipClass,
        loadout: loadoutIds[i % loadoutIds.length],
        skin: COSMETICS.skins[(i + 1) % Math.min(3, COSMETICS.skins.length)].id,
        trail: COSMETICS.trails[i % 2].id,
        badge: COSMETICS.badges[Math.min(1, COSMETICS.badges.length - 1)].id,
        decal: COSMETICS.decals[Math.min(1, COSMETICS.decals.length - 1)].id,
      }, MAX_LEVEL);
      const pl = this.ensurePlayer(pid, { joinOrder: 99, name: role.name, color: PLAYER_COLORS[(i + 1) % PLAYER_COLORS.length], team, identity, bot: true });
      if (!pl) continue;
      const clsShield = (SHIP_CLASSES[shipClass] || SHIP_CLASSES.vanguard).shield || 1;
      pl.botMaxShield = Math.max(1, Math.round(this.maxShield() * clsShield * (skillId === 'ace' ? 1.1 : 1)));
      pl.joined = true; pl.online = true; pl.lastRecv = now; pl.metaAt = now;
      pl.alive = 1; pl.shield = pl.botMaxShield; pl.energy = 100; pl.boost = 100; pl.flags = 0; pl.hasRender = false;
      pl.pos.set(spawn.p[0], spawn.p[1], spawn.p[2]); pl.targetPos.copy(pl.pos);
      pl.vel.set(0, 0, 0);
      pl.quat.identity(); pl.targetQuat.identity();
      pl.botAi = {
        think: 0, fireCd: 1.0 + i * 0.35, path: [], pathIdx: 0, strafe: i % 2 ? 1 : -1,
        strafeTimer: 1.2 + i * 0.4, respawnAt: 0, targetPid: null,
        skill: skillId, taunt: role.taunt || '',
        dmgSkill: skill.dmg, rateSkill: skill.rate, speedSkill: skill.speed,
        dmgMult: 1, rateMult: 1, upgradeStacks: 0, kills: 0,
      };
      this.offlineBots.push(pid);
      this.refreshPlayerVisuals(pl);
    }
  }

  // Bots grow stronger every 4 kills, like a pilot picking upgrade cards.
  noteBotKill(botPid) {
    const rec = this.players.get(botPid);
    const ai = rec?.botAi;
    if (!ai || !rec.bot) return;
    ai.kills = (ai.kills || 0) + 1;
    if (ai.kills > 0 && ai.kills % 4 === 0 && (ai.upgradeStacks || 0) < 4) {
      ai.upgradeStacks = (ai.upgradeStacks || 0) + 1;
      ai.dmgMult = Math.round((1 + 0.08 * ai.upgradeStacks) * 100) / 100;
      ai.rateMult = Math.round((1 + 0.06 * ai.upgradeStacks) * 100) / 100;
      this.addFeed(`${String(rec.name || 'PILOT').toUpperCase()} UPGRADED WEAPONS`, 'warn');
    }
  }

  botTargetsFor(rec) {
    const out = [];
    const mode = this.matchMode;
    const sameTeam = mode === 'team' && (this.team || 0) === (rec.team === 1 ? 1 : 0);
    if (this.me && this.me.alive && !sameTeam) out.push({ pid: this.pid, pos: this.me.p, self: true });
    for (const pid of this.offlineBots) {
      if (pid === rec.pid) continue;
      const other = this.players.get(pid);
      if (!other || !other.alive) continue;
      if (mode === 'team' && (other.team === 1 ? 1 : 0) === (rec.team === 1 ? 1 : 0)) continue;
      out.push({ pid, pos: other.pos, self: false, rec: other });
    }
    return out;
  }

  updateOfflineBots(dt, now) {
    if (!this.offline || !this.offlineBots.length) return;
    for (const pid of this.offlineBots) {
      const rec = this.players.get(pid);
      if (!rec || !rec.botAi) continue;
      const ai = rec.botAi;
      if (!rec.alive) {
        if (ai.respawnAt && now >= ai.respawnAt) {
          const idx = this.offlineBots.indexOf(pid);
          let spawn = spawnPointForMatch(this.world, this.matchMode, idx + 1, rec.team);
          if (this.me && this.me.alive) {
            for (let k = 0; k < 5 && Math.hypot(spawn.p[0] - this.me.p.x, spawn.p[1] - this.me.p.y, spawn.p[2] - this.me.p.z) < 24; k++) {
              spawn = spawnPointForMatch(this.world, this.matchMode, idx + 1 + k * 3, rec.team);
            }
          }
          rec.alive = 1; rec.shield = rec.botMaxShield || this.maxShield(); rec.energy = 100; rec.boost = 100; rec.flags = 0;
          rec.pos.set(spawn.p[0], spawn.p[1], spawn.p[2]); rec.targetPos.copy(rec.pos); rec.vel.set(0, 0, 0);
          rec.quat.identity(); rec.targetQuat.identity(); rec.hasRender = false;
          ai.respawnAt = 0; ai.fireCd = 1.3; ai.path = []; ai.pathIdx = 0; ai.think = 0;
          this.addFeed(`${rec.name} REDEPLOYED`, 'info');
        }
        continue;
      }
      rec.lastRecv = now; rec.metaAt = now;
      ai.fireCd -= dt; ai.think -= dt; ai.strafeTimer -= dt;
      if (ai.strafeTimer <= 0) { ai.strafe *= -1; ai.strafeTimer = 1.4 + Math.random() * 1.8; }
      const targets = this.botTargetsFor(rec);
      let target = null, bestD = Infinity;
      for (const t of targets) {
        const d = rec.pos.distanceTo(t.pos);
        if (d < bestD) { bestD = d; target = t; }
      }
      ai.targetPid = target ? target.pid : null;
      if (!target) { rec.flags = 0; continue; }
      const from = [rec.pos.x, rec.pos.y, rec.pos.z];
      const to = [target.pos.x, target.pos.y, target.pos.z];
      const los = bestD < 95 && segmentInsideCells(from, to, this.cells, 0.25);
      const ux = (to[0] - from[0]) / Math.max(0.01, bestD), uy = (to[1] - from[1]) / Math.max(0.01, bestD), uz = (to[2] - from[2]) / Math.max(0.01, bestD);
      let mx = 0, my = 0, mz = 0;
      if (los && bestD < 34) {
        const rx = uz, rz = -ux; const rl = Math.hypot(rx, rz) || 1;
        const radial = clamp((bestD - 20) / 12, -0.9, 0.9);
        mx = ux * radial + (rx / rl) * ai.strafe * 0.9;
        my = uy * radial * 0.6 + Math.sin(this.time * 1.4 + pid.length) * 0.35;
        mz = uz * radial + (rz / rl) * ai.strafe * 0.9;
      } else {
        if (!ai.path.length || ai.pathIdx >= ai.path.length || ai.think <= 0) {
          ai.think = 1.4 + Math.random() * 0.9;
          const fromId = cellAtPoint(from, this.cells).id;
          const toId = cellAtPoint(to, this.cells).id;
          const path = findCellPath(this.nav, fromId, toId);
          ai.path = cellPathToWaypoints(this.nav, path, to).slice(0, 10);
          ai.pathIdx = 0;
        }
        let moved = false;
        while (ai.pathIdx < ai.path.length) {
          const wp = ai.path[ai.pathIdx];
          const wx = wp[0] - from[0], wy = wp[1] - from[1], wz = wp[2] - from[2];
          const wd = Math.hypot(wx, wy, wz);
          if (wd < 3.2) { ai.pathIdx++; continue; }
          mx = wx / wd; my = wy / wd; mz = wz / wd; moved = true; break;
        }
        if (!moved) { mx = ux; my = uy; mz = uz; }
      }
      const ml = Math.hypot(mx, my, mz);
      if (ml > 0.001) {
        const step = 23 * dt * (ai.speedSkill || 1) * lowGravityTuning(this.world?.modifier || 'none').botSpeedMult;
        this.moveBotShip(rec, (mx / ml) * step, (my / ml) * step, (mz / ml) * step);
        if (bestD < 9) {
          const push = (9 - bestD) * 0.5;
          this.moveBotShip(rec, -ux * push, -uy * push, -uz * push);
        }
      }
      _v1.copy(rec.pos); _v2.set(to[0], to[1], to[2]);
      _mat4.lookAt(_v1, _v2, _axY);
      rec.quat.setFromRotationMatrix(_mat4);
      rec.targetQuat.copy(rec.quat); rec.targetPos.copy(rec.pos); rec.flags = 0;
      if (los && bestD < 70 && ai.fireCd <= 0) {
        const fireTune = botFireTuning(this.world?.modifier || 'none');
        ai.fireCd = (0.85 + Math.random() * 0.75) / Math.max(0.1, (ai.rateSkill || 1) * (ai.rateMult || 1) * fireTune.rateMult);
        const hitChance = clamp(0.74 - bestD / 190, 0.28, 0.7);
        const dmg = Math.max(1, Math.round((6 + Math.random() * 6) * (ai.dmgSkill || 1) * (ai.dmgMult || 1) * fireTune.damageMult));
        const col = rec.color || '#ff8a8f';
        if (Math.random() < hitChance) {
          if (target.self) {
            this.applyLocalDamage(dmg, pid, 0, now);
            if (this.me) this.spawnSparkBurst([this.me.p.x, this.me.p.y, this.me.p.z], col, 5, 5);
          } else if (target.rec) {
            this.damageOfflineBot(target.rec, dmg, pid, now);
          }
        } else {
          this.spawnSparkBurst([to[0] + (Math.random() - 0.5) * 3, to[1] + (Math.random() - 0.5) * 3, to[2] + (Math.random() - 0.5) * 3], col, 3, 4);
        }
        if (this.me) this.audio.enemyShot(rec.pos.distanceTo(this.me.p), [rec.pos.x, rec.pos.y, rec.pos.z]);
      }
    }
  }

  moveBotShip(rec, sx, sy, sz) {
    const p = rec.pos;
    if (insideBoxes(this.playerBoxes, p.x + sx, p.y, p.z)) p.x += sx;
    if (insideBoxes(this.playerBoxes, p.x, p.y + sy, p.z)) p.y += sy;
    if (insideBoxes(this.playerBoxes, p.x, p.y, p.z + sz)) p.z += sz;
  }

  damageOfflineBot(target, dmg, attackerPid, now) {
    if (!target || !target.bot || !target.alive || this.ended) return;
    const amount = Math.max(1, Number(dmg) || 0);
    if (attackerPid === this.pid) grantUltCharge(this, ultChargeForDamage(amount));
    target.shield = Math.max(0, target.shield - amount);
    target.lastRecv = now; target.metaAt = now;
    if (target.shield > 0) return;
    if (attackerPid === this.pid) grantUltCharge(this, ultChargeForKill());
    target.alive = 0; target.flags = 0; target.vel.set(0, 0, 0);
    if (target.botAi) { target.botAi.respawnAt = now + 3400; target.botAi.path = []; target.botAi.pathIdx = 0; }
    const pos = [target.pos.x, target.pos.y, target.pos.z];
    const vs = this.ensureScore(target.pid); vs.deaths++;
    this.recordReplayEvent('death', { target: this.replayNameOf(target.pid) });
    const ks = attackerPid ? this.ensureScore(attackerPid) : null;
    if (ks) {
      ks.kills++; ks.score += 100;
      if (attackerPid !== this.pid) this.noteBotKill(attackerPid);
      if (this.replayOnRoster(attackerPid)) this.recordReplayEvent('kill', { by: this.replayNameOf(attackerPid), target: this.replayNameOf(target.pid) });
    }
    this.effects.explosion(pos, 2.0, new THREE.Color(target.color || '#ff8a8f').getHex(), this.camera);
    const dist = this.me ? this.me.p.distanceTo(target.pos) : 40;
    this.audio.explosion(1.8, dist, pos);
    if (attackerPid === this.pid) {
      this.addToast(t('game.toast.targetDestroyed', { name: target.name.toUpperCase() }), 'good');
      this.addFeed(`YOU ▸ ${target.name} +100`, 'self');
      this.killMarkerUntil = performance.now() + 450;
      this.audio.kill();
      this.checkKillStreakUpgrade();
    } else if (attackerPid) {
      this.addFeed(`${this.nameOf(attackerPid)} ▸ ${target.name} +100`, 'kill');
    }
    if (this.isPvp() && attackerPid && !this.ended && ksCheck(this, attackerPid)) {
      const detail = this.winDetailFor(attackerPid);
      this.endMatchLocal('anarchy', detail, detail);
    }
  }

  updateHazards(dt, now) {
    const me = this.me;
    if (!me || !me.alive || !this.matchActive || this.ended || !this.world?.hazards?.length) { this.hazardTick = 0; return; }
    this.hazardTick -= dt;
    const hzTune = eventHazardTuning(this.activeMineEvent());
    for (const h of this.world.hazards) {
      const dx = me.p.x - h.pos[0], dy = me.p.y - h.pos[1], dz = me.p.z - h.pos[2];
      const hzRadius = (Number(h.radius) || 0) * hzTune.radiusMult;
      if (dx * dx + dy * dy + dz * dz > hzRadius * hzRadius) continue;
      if (h.slow) me.v.multiplyScalar(Math.max(0.2, 1 - h.slow * dt));
      if (this.hazardTick <= 0) {
        this.hazardTick = 0.5;
        this.applyLocalDamage(h.dps * 0.5 * (this.world?.hazardDamageMult || 1) * hzTune.dmgMult, null, null, now, h.pos);
        if (now > this.nextHazardToastAt) {
          this.nextHazardToastAt = now + 3600;
          this.addToast(t('game.toast.hazardDamage', { hazard: String(h.name || 'HAZARD').toUpperCase() }), 'warn');
        }
      }
      break;
    }
  }

  flashRadioCue(line, who) {
    const el = this.dom.radioCue;
    if (!el) return;
    el.textContent = `${who}: ${line}`;
    el.classList.remove('hidden');
    clearTimeout(this._radioCueTimer);
    this._radioCueTimer = setTimeout(() => { el.classList.add('hidden'); }, 2200);
  }

  // -------------------------------------------------------------------------
  // Daily rival ghost and rolling clip recorder
  // -------------------------------------------------------------------------
  setupGhost(ghost) {
    this.clearGhost();
    if (!ghost || typeof ghost !== 'object') return;
    const samples = ghost.samples;
    if (!Array.isArray(samples) || samples.length < 2 || !ghostSampleAt(samples, 0)) return;
    const callsign = String(ghost.callsign || 'Pilot').replace(/[<>]/g, '').slice(0, 16).trim() || 'Pilot';
    const score = Math.max(0, Math.round(Number(ghost.score) || 0));
    let ship = null;
    try {
      ship = createShip('#7fe6ff', { hull: '#1d3b4a', dark: '#0a161f', trail: '#7fe6ff', scale: 1 });
      ship.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        o.castShadow = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!m) continue;
          m.transparent = true;
          m.opacity = Math.min(typeof m.opacity === 'number' ? m.opacity : 1, 0.45);
          m.depthWrite = false;
        }
      });
      ship.visible = false;
      (this.worldRoot || this.scene)?.add(ship);
    } catch {
      if (ship) { try { disposeObject(ship); } catch { /* ignore */ } }
      ship = null;
    }
    if (!ship) return;
    this.ghost = { samples, ship, callsign, score };
  }

  updateGhost() {
    const g = this.ghost;
    if (!g || !g.ship) return;
    const active = this.matchActive && !this.ended && !this.pendingJoin && this.screenMode === 'match';
    const pos = active ? ghostSampleAt(g.samples, this.elapsed) : null;
    if (!pos) { g.ship.visible = false; return; }
    g.ship.visible = true;
    g.ship.position.set(pos[0], pos[1], pos[2]);
    const next = ghostSampleAt(g.samples, this.elapsed + 0.5);
    if (next) {
      _v1.set(pos[0], pos[1], pos[2]); _v2.set(next[0], next[1], next[2]);
      if (_v1.distanceToSquared(_v2) > 0.04) {
        _mat4.lookAt(_v1, _v2, _axY);
        g.ship.quaternion.setFromRotationMatrix(_mat4);
      }
    }
  }

  clearGhost() {
    const g = this.ghost;
    this.ghost = null;
    if (!g) return;
    if (g.ship) {
      if (g.ship.parent) g.ship.parent.remove(g.ship);
      try { disposeObject(g.ship); } catch { /* ignore */ }
    }
  }

  startClipRecorder() {
    if (!this.clipSupported && !clipSupported()) return false;
    if (this.clipRecorder) {
      this.clipRecorder.name = this.name || 'Pilot';
      try { this.clipRecorder.start(); } catch { /* ignore */ }
      return true;
    }
    try {
      this.clipRecorder = new ClipRecorder(this.canvas, {
        download: true, name: this.name || 'Pilot', segmentMs: 15000,
        overlay: () => this.clipOverlayInfo(),
      });
      this.clipRecorder.start();
      return true;
    } catch {
      this.clipRecorder = null;
      return false;
    }
  }

  // Caption text burned into saved clips: callsign, mode/map, score and elapsed time.
  clipOverlayInfo() {
    const title = String(this.name || 'Pilot').slice(0, 16);
    try {
      const modeLabel = String(MODES[this.matchMode]?.name || this.matchMode || 'Mine Run').toUpperCase().slice(0, 24);
      const mapLabel = String(this.world?.mapName || this.world?.mapId || 'Abyss Mine').toUpperCase().slice(0, 24);
      const sc = this.pid && typeof this.ensureScore === 'function' ? this.ensureScore(this.pid) : null;
      const score = Math.max(0, Math.round(Number(sc?.score) || 0));
      const kills = Math.max(0, Math.round(Number(sc?.kills) || 0));
      const deaths = Math.max(0, Math.round(Number(sc?.deaths) || 0));
      const secs = Math.max(0, Math.floor(Number(this.elapsed) || 0));
      const mm = String(Math.floor(secs / 60)).padStart(2, '0');
      const ss = String(secs % 60).padStart(2, '0');
      return { title, lines: [`${modeLabel} // ${mapLabel}`, `${score} PTS · ${kills} KILLS · ${deaths} DEATHS`, `TIME ${mm}:${ss}`] };
    } catch {
      return { title, lines: [] };
    }
  }

  stopClipRecorder() {
    try { this.clipRecorder?.stop(); } catch { /* ignore */ }
  }

  clipIsSupported() {
    if (this.clipRecorder && this.clipRecorder.active) return true;
    return !!(this.clipSupported || clipSupported());
  }

  async saveClip() {
    if (!this.clipIsSupported() && !this.startClipRecorder()) return { ok: false, reason: 'unsupported' };
    if (!this.clipRecorder) this.startClipRecorder();
    if (!this.clipRecorder) return { ok: false, reason: 'unsupported' };
    this.clipRecorder.name = this.name || 'Pilot';
    try { return await this.clipRecorder.saveClip(); } catch { return { ok: false, reason: 'error' }; }
  }

  snapshotState() {
    if (!this.hostSim) return null;
    const scores = {};
    for (const [pid, s] of this.scores) scores[pid] = [Math.max(0, Math.round(s.score || 0)), Math.max(0, Math.round(s.kills || 0)), Math.max(0, Math.round(s.deaths || 0))];
    // Compact live-watch snapshot: pilot rows [name, team, score, kills, deaths, x, z] and map cells.
    const pl = [];
    const pushPl = (pid, name, team, pos) => {
      if (pl.length >= 8 || !pos) return;
      const sc = this.scores.get(pid) || {};
      pl.push([
        String(name || 'Pilot').slice(0, 16), team === 1 ? 1 : 0,
        Math.max(0, Math.round(sc.score || 0)), Math.max(0, Math.round(sc.kills || 0)), Math.max(0, Math.round(sc.deaths || 0)),
        r1(pos.x), r1(pos.z),
      ]);
    };
    if (this.me?.p) pushPl(this.pid, this.name, this.team, this.me.p);
    if (this.players && typeof this.players.values === 'function') {
      for (const p of this.players.values()) {
        if (!p || !p.pos || !(p.joined || p.online)) continue;
        pushPl(p.pid, p.name, p.team, p.pos);
      }
    }
    let cells = this._snapshotCells;
    if (!Array.isArray(cells)) {
      cells = [];
      for (const c of (this.world?.cells || []).slice(0, 40)) {
        if (!c || !Array.isArray(c.c) || !Array.isArray(c.h)) continue;
        cells.push([r1(c.c[0] - c.h[0]), r1(c.c[2] - c.h[2]), r1(c.h[0] * 2), r1(c.h[2] * 2)]);
      }
      this._snapshotCells = cells;
    }
    return {
      matchId: this.matchId, reactorHp: Math.round(this.hostSim.reactorHp),
      relays: (this.hostSim.relays || []).map((r) => Math.round(r.hp)),
      escapeRemaining: Math.round(this.hostSim.escapeRemaining || -1),
      blackbox: !!this.hostSim.blackboxCollected, drill: Math.round(this.hostSim.drillProgress || 0),
      elapsed: Math.round(this.elapsed), scores,
      mode: this.matchMode, mapId: this.world?.mapId || 'abyss', difficulty: this.matchDifficulty || 'pilot',
      killLimit: this.world?.killLimit || 0, roundMinutes: this.world?.roundMinutes || 0,
      roundRemaining: Math.max(0, Math.round(this.hostSim.roundRemaining || 0)),
      pl, cells,
    };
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
    const reactorCritical = this.matchMode === 'survival' && this.reactorHp > 0 && this.reactorHp / Math.max(1, this.reactorMax) < 0.3;
    const alarm = (this.escapeActive || reactorCritical) && !ended;
    if (dom.hud) dom.hud.classList.toggle('alarm-on', alarm);
    if (dom.alarmVignette) dom.alarmVignette.style.opacity = alarm ? String(0.3 + 0.18 * Math.sin(this.alarmPulse * 6)) : '0';
    if (dom.hitmarker) {
      const hit = now < this.hitMarkerUntil;
      const kill = now < this.killMarkerUntil;
      dom.hitmarker.style.opacity = hit ? '1' : '0';
      dom.hitmarker.classList.toggle('kill', kill);
    }
    if (dom.crosshair) dom.crosshair.classList.toggle('dim', !me.alive || ended);
    this.setVisible('lock-prompt', active && !this.locked && !this.chatOpen && !this.touchEnabled);
    if (!me.alive && active) {
      this.setVisible('respawn-overlay', true);
      if (dom.respawnCount) dom.respawnCount.textContent = String(Math.max(0, Math.ceil((me.respawnAt - now) / 1000)));
      if (dom.respawnBy) dom.respawnBy.textContent = this.isPve()
        ? 'DOWNED — AN ALLY CAN REVIVE YOU (THEY HOLD R NEAR YOU) · AUTO-REBUILD AT THE BAY'
        : this.matchMode === 'team' ? `REDEPLOYING WITH ${TEAM_SHORT[this.team] || 'YOUR SQUAD'}` : 'REDEPLOYING AT A CLEAR BAY';
      const respTitle = dom.respawnOverlay?.querySelector('span');
      if (respTitle) respTitle.textContent = this.isPve() ? 'SHIP DOWN — WAITING FOR REVIVE' : 'SHIP DESTROYED';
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
    let timerLabel = 'MELTDOWN', timerSecs = -1, timerUrgent = false;
    const world = this.world;
    const rp = world.reactorPos, ep = world.exitPos;
    const limit = world.killLimit || KILL_LIMIT;
    if (this.matchMode === 'survival') {
      const waves = this.world?.survival?.waves || SURVIVAL.waves;
      const wave = Math.max(0, Math.floor(this.hostSim.wave || 0));
      const survived = Math.max(0, Math.floor(this.hostSim.survived || 0));
      targetPos = rp; targetLabel = 'REACTOR'; objColor = '#ff6a75';
      objTitle = 'SURVIVAL — DEFEND THE REACTOR';
      objText = this.hostSim.survivalWon
        ? `All ${waves} waves cleared — reactor secure`
        : this.hostSim.waveActive
          ? `Clear wave ${wave} of ${waves} — keep robots away from the reactor core`
          : `Wave ${Math.min(waves, survived + 1)} incoming — form up around the reactor`;
    } else if (this.matchMode === 'raid') {
      const relaysAlive = this.hostSim.relays.filter((r) => r.alive).length;
      const boss = this.raidBossState();
      if (this.escapeActive || this.reactorHp <= 0) {
        const escaped = this.hostSim.escaped?.size || 0;
        const total = Math.max(1, this.participantCount());
        targetPos = ep; targetLabel = 'EXIT'; objColor = '#9dff7a';
        objTitle = 'EMERGENCY — FULL EXTRACTION';
        objText = this.escapeActive ? `Leviathan down — every living pilot must reach the exit (${Math.min(escaped, total)}/${total} extracted)` : 'Reach the exit pad';
        if (this.escapeActive) { timerLabel = 'MELTDOWN'; timerSecs = Math.max(0, Math.ceil(this.escapeRemaining)); timerUrgent = timerSecs <= 20; }
      } else if (relaysAlive > 0) {
        targetPos = rp; targetLabel = `RELAYS · ${relaysAlive}`; objColor = '#58e9ff';
        objTitle = 'LEVIATHAN RAID — BREACH';
        objText = `Destroy ${relaysAlive} shield relay${relaysAlive > 1 ? 's' : ''} to wake the Leviathan`;
      } else {
        targetPos = boss ? boss.pos : rp; targetLabel = 'LEVIATHAN'; objColor = '#ff4d2e';
        objTitle = 'LEVIATHAN';
        objText = boss && boss.alive
          ? `Bring it down — hull ${Math.ceil(boss.frac * 100)}%`
          : 'The Leviathan is down — hold for the meltdown';
      }
    } else if (this.matchMode === 'coop') {
      const relaysAlive = this.hostSim.relays.filter((r) => r.alive).length;
      const objective = this.world.objective || 'core';
      const sealedBox = objective === 'blackbox' && !this.hostSim.blackboxCollected && this.world.blackbox;
      const sealedDrill = objective === 'drill' && !this.hostSim.drillDone && this.world.drill;
      if (this.reactorHp > 0) {
        if (objective === 'heist') {
          if (this.coreState === 'carried') {
            targetPos = ep; targetLabel = 'EXIT'; objColor = '#ffd166';
            objTitle = 'CORE HEIST';
            objText = this.coreCarrier === this.pid
              ? 'You carry the core — protect it and reach the landing bay'
              : `${this.nameOf(this.coreCarrier)} carries the core — escort them to the landing bay`;
          } else if (this.coreState === 'loose' && this.corePos) {
            targetPos = this.corePos; targetLabel = 'CORE'; objColor = '#ffd166';
            objTitle = 'CORE HEIST';
            objText = 'The core is loose — grab it and run it to the landing bay';
          } else {
            targetPos = relaysAlive ? rp : (this.corePos || rp);
            targetLabel = relaysAlive ? `RELAYS · ${relaysAlive}` : 'CORE'; objColor = '#ffd166';
            objTitle = 'CORE HEIST';
            objText = relaysAlive
              ? `Break ${relaysAlive} shield relay${relaysAlive > 1 ? 's' : ''} to unseal the reactor core`
              : 'The core is unsealed — pull it loose and carry it to the landing bay';
          }
        } else if (sealedBox) {
          targetPos = this.world.blackbox.pos; targetLabel = 'BLACK BOX'; objColor = '#ffe066';
          objTitle = 'PRIMARY OBJECTIVE';
          objText = 'Recover the black box data core — the reactor stays sealed until it is aboard';
        } else if (sealedDrill) {
          targetPos = this.world.drill.pos; targetLabel = 'DRILL'; objColor = '#ffb347';
          objTitle = 'PRIMARY OBJECTIVE';
          objText = `Guard the mining drill — ${Math.round(this.hostSim.drillProgress || 0)}% complete (stay within ${Math.round(this.world.drill.radius || 30)}m)`;
        } else {
          targetPos = rp; targetLabel = relaysAlive ? `REACTOR · ${relaysAlive} RELAY${relaysAlive > 1 ? 'S' : ''}` : 'REACTOR'; objColor = '#ff6a75';
          objTitle = 'PRIMARY OBJECTIVE';
          objText = relaysAlive
            ? `Destroy the reactor core — ${relaysAlive} shield relay${relaysAlive > 1 ? 's' : ''} up (reactor takes 35% damage)`
            : 'Destroy the reactor core — shield relays down';
        }
      } else {
        targetPos = ep; targetLabel = 'EXIT'; objColor = '#9dff7a';
        const escaped = this.hostSim.escaped?.size || 0;
        const total = Math.max(1, this.participantCount());
        objTitle = this.escapeActive ? 'EMERGENCY — FULL EXTRACTION' : 'REACTOR DOWN';
        objText = this.escapeActive
          ? `Every living pilot must reach the exit (${Math.min(escaped, total)}/${total} extracted)`
          : 'Reach the exit pad';
      }
      if (this.escapeActive) { timerLabel = 'MELTDOWN'; timerSecs = Math.max(0, Math.ceil(this.escapeRemaining)); timerUrgent = timerSecs <= 20; }
    } else {
      let nearest = null, nd = Infinity;
      for (const pl of this.players.values()) {
        if (!pl.online || !pl.alive || !pl.joined) continue;
        if (this.matchMode === 'team' && this.teamOf(pl.pid) === this.team) continue;
        const d = pl.pos.distanceToSquared(me.p);
        if (d < nd) { nd = d; nearest = pl; }
      }
      if (nearest) { targetPos = [nearest.pos.x, nearest.pos.y, nearest.pos.z]; targetLabel = 'HOSTILE'; objColor = '#ff6a75'; }
      if (this.matchMode === 'team') {
        const mine = teamKills(this, this.team), theirs = teamKills(this, 1 - this.team);
        objTitle = `${TEAM_NAMES[this.team] || 'TEAM ANARCHY'} — ${mine} : ${theirs}`;
        objText = `Your squad ${mine} — enemy squad ${theirs}. First squad to ${limit} team kills wins. No friendly fire.`;
      } else {
        objTitle = 'ANARCHY';
        objText = `First pilot to ${limit} kills wins — you have ${Math.round(this.ensureScore(this.pid).kills || 0)}`;
      }
      if (this.hostSim.roundRemaining > 0) { timerLabel = 'ROUND TIMER'; timerSecs = Math.max(0, Math.ceil(this.hostSim.roundRemaining)); timerUrgent = timerSecs <= 20; }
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

    const showReactor = this.isPve();
    if (dom.reactorPanel) dom.reactorPanel.classList.toggle('hidden', !showReactor);
    if (showReactor) {
      const raidBoss = this.matchMode === 'raid' ? this.raidBossState() : null;
      if (raidBoss) {
        const live = !!raidBoss.alive && this.reactorHp > 0;
        const frac = live ? raidBoss.frac : 0;
        if (dom.reactorFill) {
          dom.reactorFill.style.width = `${(frac * 100).toFixed(1)}%`;
          dom.reactorFill.classList.toggle('empty', frac <= 0);
        }
        if (dom.reactorValue) dom.reactorValue.textContent = live ? `${Math.ceil(raidBoss.hp)} / ${raidBoss.maxHp}` : (this.reactorHp <= 0 ? 'OFFLINE' : 'DORMANT');
      } else {
        const frac = clamp(this.reactorHp / Math.max(1, this.reactorMax), 0, 1);
        if (dom.reactorFill) {
          dom.reactorFill.style.width = `${(frac * 100).toFixed(1)}%`;
          dom.reactorFill.classList.toggle('empty', frac <= 0);
        }
        if (dom.reactorValue) dom.reactorValue.textContent = this.reactorHp > 0 ? `${Math.ceil(this.reactorHp)} / ${this.reactorMax}` : (this.matchMode === 'survival' ? 'DESTROYED' : 'OFFLINE');
      }
    }
    if (dom.waveLine) {
      const isSurv = this.matchMode === 'survival' && !!this.hostSim;
      dom.waveLine.classList.toggle('hidden', !isSurv);
      if (isSurv && dom.waveValue) {
        const waves = this.world?.survival?.waves || SURVIVAL.waves;
        const wave = Math.max(1, Math.min(waves, Math.floor(this.hostSim.wave || 1)));
        const survived = Math.max(0, Math.floor(this.hostSim.survived || 0));
        if (this.hostSim.survivalWon) dom.waveValue.textContent = `COMPLETE — ${waves} / ${waves}`;
        else if (this.hostSim.waveActive && wave >= SUDDEN_DEATH.wave) dom.waveValue.textContent = `WAVE ${wave} / ${waves} · ${SUDDEN_DEATH.label}`;
        else if (this.hostSim.waveActive) dom.waveValue.textContent = `WAVE ${wave} / ${waves}`;
        else if (survived > 0) dom.waveValue.textContent = `WAVE ${Math.min(waves, survived + 1)} / ${waves} · NEXT WAVE`;
        else dom.waveValue.textContent = `WAVE 1 / ${waves} · GET READY`;
      }
    }
    if (dom.intelLine) {
      const hasIntel = !!this.world?.intel && this.isPve() && active;
      dom.intelLine.classList.toggle('hidden', !hasIntel);
      if (hasIntel && dom.intelStatus) dom.intelStatus.textContent = this.hostSim?.intelCollected ? 'RECOVERED' : `NOT FOUND · +${INTEL.score}`;
    }
    if (dom.coreLine) {
      const heist = this.matchMode === 'coop' && isHeistObjective(this.world?.objective);
      dom.coreLine.classList.toggle('hidden', !heist);
      if (heist && dom.coreCarrier) {
        let coreMsg = 'CORE SEALED — BREAK THE RELAYS';
        if (this.coreState === 'delivered') coreMsg = 'CORE DELIVERED — ESCAPE!';
        else if (this.coreState === 'carried') coreMsg = this.coreCarrier === this.pid ? 'YOU CARRY THE CORE — GET TO THE LANDING BAY' : `${this.nameOf(this.coreCarrier).toUpperCase()} CARRIES THE CORE`;
        else if (this.coreState === 'loose') coreMsg = 'CORE LOOSE — GRAB IT AND RUN IT TO THE LANDING BAY';
        dom.coreCarrier.textContent = coreMsg;
      }
    }
    const showTimer = timerSecs >= 0;
    if (dom.escapeTimer) dom.escapeTimer.classList.toggle('hidden', !showTimer);
    if (showTimer) {
      const escLabel = dom.escapeTimer.querySelector('.escape-label');
      if (escLabel) escLabel.textContent = timerLabel;
      if (dom.timerValue) dom.timerValue.textContent = `${Math.floor(timerSecs / 60)}:${String(timerSecs % 60).padStart(2, '0')}`;
      dom.escapeTimer.classList.toggle('urgent', timerUrgent);
    }

    if (dom.buffLine) {
      const q = Math.max(0, this.buffs.quadUntil - now), h = Math.max(0, this.buffs.hasteUntil - now);
      const parts = [];
      if (q > 0) parts.push(`OVERDRIVE x1.75 · ${Math.ceil(q / 1000)}s`);
      if (h > 0) parts.push(`AFTERBURNER · ${Math.ceil(h / 1000)}s`);
      dom.buffLine.textContent = parts.join('   |   ');
      dom.buffLine.classList.toggle('hidden', !parts.length);
    }
    if (dom.reviveHint) {
      let near = '';
      if (this.isPve() && active && me.alive) {
        for (const pl of this.players.values()) {
          if (!pl.joined || !pl.online || pl.alive || now - pl.lastRecv > 4500) continue;
          const d = Math.hypot(pl.targetPos.x - me.p.x, pl.targetPos.y - me.p.y, pl.targetPos.z - me.p.z);
          if (d < REVIVE_RANGE) { near = `HOLD [R] TO REVIVE ${pl.name.toUpperCase()}`; break; }
        }
      }
      dom.reviveHint.textContent = near;
      dom.reviveHint.classList.toggle('hidden', !near);
    }
    this.updatePingMarkers(now);

    const shieldCap = Math.max(1, this.maxShield());
    if (dom.shieldFill) dom.shieldFill.style.width = `${clamp((me.shield / shieldCap) * 100, 0, 100)}%`;
    if (dom.energyFill) dom.energyFill.style.width = `${clamp(me.energy, 0, 100)}%`;
    if (dom.boostFill) dom.boostFill.style.width = `${clamp(me.boost, 0, 100)}%`;
    if (dom.shieldValue) dom.shieldValue.textContent = String(Math.round(me.shield));
    if (dom.energyValue) dom.energyValue.textContent = String(Math.round(me.energy));
    if (dom.boostValue) dom.boostValue.textContent = String(Math.round(me.boost));
    if (dom.shieldFill) dom.shieldFill.classList.toggle('low', me.shield < shieldCap * 0.3);
    if (dom.ultPanel || dom.ultFill || dom.ultName || dom.ultKey) {
      const ult = ultimateOf(this);
      const ultMax = ult.chargeMax || 100;
      const charge = clamp(Number(me.ultCharge) || 0, 0, ultMax);
      const ready = charge >= ultMax;
      if (dom.ultFill) dom.ultFill.style.width = `${((charge / ultMax) * 100).toFixed(1)}%`;
      if (dom.ultName) dom.ultName.textContent = ult.name.toUpperCase();
      if (dom.ultKey) dom.ultKey.textContent = ultKeyOf(this);
      if (dom.ultPanel) dom.ultPanel.classList.toggle('ready', ready && me.alive && active);
    }

    if (this.world?.modifier === 'rail') me.weapon = RAIL_WEAPON;
    const pSpec = WEAPONS[me.weapon] || WEAPONS[0];
    const secSlot = clamp(me.secondary | 0, 0, SECONDARY_WEAPONS.length - 1);
    const sSpec = WEAPONS[secondaryWeaponAt(secSlot)] || WEAPONS[3];
    const pLvl = this.weaponLevel(me.weapon), sLvl = this.weaponLevel(sSpec.w);
    const pEvo = isEvolvedWeapon(pLvl) ? evolutionFor(pSpec.id) : null;
    const sEvo = isEvolvedWeapon(sLvl) ? evolutionFor(sSpec.id) : null;
    if (dom.primaryName) dom.primaryName.textContent = weaponDisplayName(pSpec.name, pSpec.id, pLvl);
    if (dom.secondaryName) dom.secondaryName.textContent = weaponDisplayName(sSpec.name, sSpec.id, sLvl);
    if (dom.primaryEvo) { dom.primaryEvo.textContent = pEvo ? `EVOLVED · ${pEvo.name.toUpperCase()}` : ''; dom.primaryEvo.classList.toggle('hidden', !pEvo); }
    if (dom.secondaryEvo) { dom.secondaryEvo.textContent = sEvo ? `EVOLVED · ${sEvo.name.toUpperCase()}` : ''; dom.secondaryEvo.classList.toggle('hidden', !sEvo); }
    if (dom.primaryLevel) { dom.primaryLevel.textContent = `LV ${pLvl}`; dom.primaryLevel.classList.toggle('up', pLvl > 1); }
    if (dom.secondaryLevel) { dom.secondaryLevel.textContent = `LV ${sLvl}`; dom.secondaryLevel.classList.toggle('up', sLvl > 1); }
    if (dom.ammoValue) dom.ammoValue.textContent = String(me.ammo[secSlot] ?? 0);
    if (dom.ammoLabel) dom.ammoLabel.textContent = sSpec.short;
    if (dom.flareValue) dom.flareValue.textContent = String(me.flares);
    const lo = this.loadoutDef();
    const allowedPrim = this.allowedPrimaryWeapons();
    dom.primarySlots?.querySelectorAll('[data-w]').forEach((el) => {
      const w = PRIMARY_WEAPONS[+el.dataset.w];
      el.classList.toggle('active', w === me.weapon);
      el.classList.toggle('locked', w === undefined || !allowedPrim.includes(w));
    });
    dom.secondarySlots?.querySelectorAll('[data-w]').forEach((el) => {
      const slot = +el.dataset.w;
      const w = SECONDARY_WEAPONS[slot];
      el.classList.toggle('active', slot === secSlot);
      el.classList.toggle('locked', w === undefined || !lo.secondaries.includes(w));
    });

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
    const limit = this.world?.killLimit || KILL_LIMIT;
    if (this.dom.hudBoardTitle) this.dom.hudBoardTitle.textContent = this.matchMode === 'anarchy' ? `ANARCHY — ${limit} KILLS` : this.matchMode === 'team' ? `TEAM ANARCHY — ${limit} KILLS` : this.matchMode === 'survival' ? 'SURVIVAL — CREW SCORE' : this.matchMode === 'raid' ? 'LEVIATHAN RAID — CREW SCORE' : 'CREW SCORE';
    root.replaceChildren();
    for (const e of entries) {
      const row = document.createElement('div');
      row.className = `pilot-row${e.self ? ' self' : ''}${e.online ? '' : ' offline'}`;
      row.style.setProperty('--c', this.matchMode === 'team' ? TEAM_COLORS[e.team] : e.color);
      const dot = document.createElement('span'); dot.className = 'pilot-dot';
      const nm = document.createElement('span'); nm.className = 'pilot-name';
      nm.textContent = this.matchMode === 'team' ? `[${TEAM_SHORT[e.team] || 'T'}] ${e.name}${e.self ? ' (YOU)' : ''}` : (e.self ? `${e.name} (YOU)` : e.name);
      const val = document.createElement('span'); val.className = 'pilot-val';
      val.textContent = (this.matchMode === 'anarchy' || this.matchMode === 'team') ? `${e.kills} K` : String(Math.round(e.score)).padStart(5, '0');
      const sub = document.createElement('span'); sub.className = 'pilot-sub';
      sub.textContent = this.matchMode === 'team' ? `${TEAM_NAMES[e.team] || ''} · ${e.kills}K · ${e.deaths}D` : `${e.kills}K · ${e.deaths}D`;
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
    for (const h of this.botRender) {
      if (!h) continue;
      const b = this.hostSim.bots[h.id];
      if (!b || !b.alive) continue;
      const bt = BOT_TYPES[h.kind] || (h.kind === LEVIATHAN.kind ? { color: LEVIATHAN.eyeColor } : { color: 0xff5a45 });
      const big = h.kind === 'bomber' || h.kind === 'warden' || h.kind === 'bulwark' || h.kind === LEVIATHAN.kind;
      if (b.ally) add([h.pos.x, h.pos.y, h.pos.z], '#42f5e6', 'ally');
      else add([h.pos.x, h.pos.y, h.pos.z], cssColor(bt.color), 'enemy', big);
    }
    if (this.matchMode === 'survival') {
      add(this.world.reactorPos, '#ff5a65', 'objective', true);
    } else if (this.matchMode === 'coop' || this.matchMode === 'raid') {
      const rp = this.world.reactorPos, ep = this.world.exitPos;
      if (this.hostSim.reactorHp > 0 && !this.hostSim.escapeActive) {
        add(rp, '#ff5a65', 'objective', true);
        for (const r of this.hostSim.relays) if (r.alive) add(r.pos, '#58e9ff', 'ally');
      } else if (this.hostSim.escapeActive) add(ep, '#9dff7a', 'objective', true);
      if (this.matchMode === 'coop' && isHeistObjective(this.world.objective) && this.corePos && this.coreState !== 'delivered' && this.coreState !== 'sealed') {
        add(this.corePos, '#ffd166', 'core', true);
      }
    }
    if (this.isPve() && this.world.intel && !this.hostSim.intelCollected) add(this.world.intel.pos, '#ffd24a', 'bonus');
    for (const pl of this.players.values()) {
      if (!pl.joined || !pl.online || !pl.alive) continue;
      let color = '#58e9ff';
      if (this.matchMode === 'team') color = this.teamOf(pl.pid) === this.team ? '#58e9ff' : '#ff6a75';
      else if (this.matchMode === 'anarchy') color = '#ff6a75';
      add([pl.pos.x, pl.pos.y, pl.pos.z], color, 'ally');
    }
    const PCOL = { shield: '#58f0d5', energy: '#ffe066', ammo: '#ff9a4d', quad: '#ff4fa3', haste: '#7dff7a', repair: '#8fd3ff' };
    for (let i = 0; i < this.world.pickups.length; i++) {
      const st = this.pickupState[i];
      if (!st || !st.active) continue;
      const p = this.world.pickups[i];
      add(p.pos, PCOL[p.type] || '#ff9a4d', 'pickup');
    }
    for (const pg of this.pings) add(pg.pos, pg.color, 'ping');
    drawRadar(canvas, blips, this.time, 0.5 + 0.5 * Math.sin(this.time * 5));
  }

  drawMatchMap() {
    const canvas = this.dom.mapCanvas;
    if (!canvas || !this.me || !this.world) return;
    const me = this.me;
    const fwd = _v1.set(0, 0, -1).applyQuaternion(me.q);
    const bots = this.world.bots.length ? this.hostSim.bots.map((b, i) => ({
      alive: b.alive, pos: b.pos, cell: this.world.bots[i]?.cell || this.world.cells[0].id, big: b.kind === 'bomber' || b.kind === 'warden' || b.kind === 'bulwark' || b.kind === LEVIATHAN.kind, ally: !!this.world.bots[i]?.ally,
    })) : [];
    const players = [];
    for (const pl of this.players.values()) {
      if (!pl.joined) continue;
      const p = [pl.pos.x, pl.pos.y, pl.pos.z];
      let color = pl.color;
      if (this.matchMode === 'team') color = this.teamOf(pl.pid) === this.team ? '#42f5e6' : '#ff6a75';
      else if (this.matchMode === 'anarchy') color = '#ff6a75';
      players.push({ pos: p, cell: cellAtPoint(p, this.cells).id, color, online: pl.online, alive: !!pl.alive });
    }
    const pickups = this.world.pickups.map((p, i) => ({ ...p, active: !!this.pickupState[i]?.active }));
    let target = null;
    if (this.matchMode === 'survival') {
      target = { cell: this.world.reactorCellId, pos: this.world.reactorPos };
    } else if (this.matchMode === 'coop' || this.matchMode === 'raid') {
      if (this.matchMode === 'coop' && isHeistObjective(this.world.objective) && this.coreState === 'loose' && this.corePos) {
        target = { cell: cellAtPoint(this.corePos, this.cells).id, pos: this.corePos };
      } else {
        target = this.hostSim.reactorHp > 0 && !this.hostSim.escapeActive ? { cell: this.world.reactorCellId, pos: this.world.reactorPos } : { cell: this.world.exitCellId, pos: this.world.exitPos };
      }
    }
    drawMap(canvas, {
      cells: this.cells, cellById: this.world.cellById, mapName: this.world.mapName, mode: this.matchMode,
      reactorPos: this.world.reactorPos, exitPos: this.world.exitPos, reactorCellId: this.world.reactorCellId, exitCellId: this.world.exitCellId,
      self: { pos: [me.p.x, me.p.y, me.p.z], cell: cellAtPoint([me.p.x, me.p.y, me.p.z], this.cells).id, fwd: [fwd.x, fwd.y, fwd.z] },
      bots, players, pickups,
      relays: this.hostSim.relays.map((r) => ({ pos: r.pos, alive: r.alive, cell: this.world.reactorCellId })),
      pings: this.pings.map((p) => ({ pos: p.pos, color: p.color, cell: cellAtPoint(p.pos, this.cells).id })),
      reactorAlive: this.hostSim.reactorHp > 0,
      intel: this.isPve() && this.world.intel && !this.hostSim.intelCollected ? { pos: this.world.intel.pos, cell: this.world.intel.cell } : null,
      exitUnlocked: (this.matchMode === 'coop' || this.matchMode === 'raid') && (this.hostSim.reactorHp <= 0 || this.hostSim.escapeActive) && this.hostSim.escapeActive,
      target,
      core: this.matchMode === 'coop' && isHeistObjective(this.world.objective) && this.corePos && this.coreState !== 'delivered' && this.coreState !== 'sealed'
        ? { x: this.corePos[0], z: this.corePos[2], state: this.coreState } : null,
      props: this.propState && this.propState.size
        ? [...this.propState.values()].filter((st) => st.alive).map((st) => ({ x: st.pos[0], z: st.pos[2], type: st.type })) : null,
    });
  }
}
