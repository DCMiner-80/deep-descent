// Host-authoritative robot, relay and objective simulation. One peer (the lowest
// join order in the room) runs this and broadcasts compact snapshots. If that peer
// drops, the next peer adopts the latest snapshot and continues the same simulation.
import * as THREE from 'three';
import { BOT_TYPES, SURVIVAL } from '../shared/config.js';
import { BOSS, DRILL_SECONDS } from '../shared/features.js';
import {
  LEVIATHAN, RAID, HEIST, PROPS, MINE_EVENTS, MINE_EVENT_TIMING, SUDDEN_DEATH,
  pickMineEvent, caveInImpacts, eventBotTuning,
} from '../shared/epic.js';
import {
  BOT_MARGIN, makeCollisionBoxes, insideBoxes, cellAtPoint, findCellPath,
  cellPathToWaypoints, segmentInsideCells, makeRng, isPveMode, EXIT_RADIUS,
} from './level.js';

const TAU = Math.PI * 2;
const SHOT_STYLE = { drone: 0, wasp: 1, driller: 2, sentry: 0, bomber: 3, warden: 4, stinger: 1, bulwark: 2, seeder: 5, leviathan: 4 };
const RELAY_SHIELD_SCALE = 0.35;
const HOST_PVE_MODES = new Set(['coop', 'survival', 'raid']);
// Synthetic robot stats for the Leviathan raid boss (it has no BOT_TYPES entry).
const LEVIATHAN_TYPE = {
  id: LEVIATHAN.kind, name: LEVIATHAN.name, hp: LEVIATHAN.baseHp, speed: LEVIATHAN.speed,
  radius: LEVIATHAN.radius, score: LEVIATHAN.score, color: LEVIATHAN.eyeColor || 0xff4d2e,
  accent: 0xffd08a, range: 68, fireRate: LEVIATHAN.fireRate, dmg: LEVIATHAN.dmg,
  shotSpeed: LEVIATHAN.shotSpeed, spread: LEVIATHAN.spread, preferred: LEVIATHAN.preferred,
  strafe: LEVIATHAN.strafe, scale: LEVIATHAN.scale,
};
const _eye = new THREE.Vector3(), _tar = new THREE.Vector3(), _up = new THREE.Vector3(), _mat = new THREE.Matrix4(), _quat = new THREE.Quaternion();

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
export const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function quatLookAt(from, to, out) {
  _eye.set(from[0], from[1], from[2]);
  _tar.set(to[0], to[1], to[2]);
  const dx = _tar.x - _eye.x, dy = _tar.y - _eye.y, dz = _tar.z - _eye.z;
  if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) < 1e-5) return out;
  if (Math.abs(dx) < 0.01 && Math.abs(dz) < 0.01) _up.set(0, 0, 1); else _up.set(0, 1, 0);
  _mat.lookAt(_eye, _tar, _up);
  _quat.setFromRotationMatrix(_mat);
  out[0] = _quat.x; out[1] = _quat.y; out[2] = _quat.z; out[3] = _quat.w;
  return out;
}

// True when the attacker sits in the robot's forward cone (same -Z facing quatLookAt uses).
export function isFrontalHit(bot, attackerPos) {
  if (!bot || !attackerPos) return false;
  const q = bot.quat || [0, 0, 0, 1];
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const fx = -(2 * (x * z + w * y));
  const fy = -(2 * (y * z - w * x));
  const fz = -(1 - 2 * (x * x + y * y));
  const dx = attackerPos[0] - bot.pos[0], dy = attackerPos[1] - bot.pos[1], dz = attackerPos[2] - bot.pos[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return false;
  return (fx * dx + fy * dy + fz * dz) / len > 0.35;
}

export class HostSim {
  constructor(world) {
    this.world = world;
    this.cells = world.cells;
    this.nav = world.nav;
    this.rng = makeRng((world.seed ^ 0x51f1583d) >>> 0);
    this.boxes = makeCollisionBoxes(this.cells, BOT_MARGIN);
    this.diff = world.diff;
    this.reactorMax = world.reactorHp;
    this.reactorHp = world.reactorHp;
    this.escapeRemaining = -1;
    this.escapeActive = false;
    this.timedOut = false;
    this.roundRemaining = world.roundSeconds || 0;
    this.roundExpired = false;
    this.escaped = new Set();
    this.relays = (world.relays || []).map((r) => ({ id: r.id, pos: [...r.pos], hp: r.maxHp, maxHp: r.maxHp, alive: true }));
    this.objective = world.objective || 'core';
    this.blackboxCollected = this.objective !== 'blackbox';
    this.drillSeconds = world.drill?.seconds || DRILL_SECONDS;
    this.drillRadius = world.drill?.radius || 30;
    this.drillProgress = this.objective === 'drill' ? 0 : 100;
    this.drillDone = this.objective !== 'drill';
    this.bossDefeated = false;
    this.time = 0;
    this.players = new Map();
    this.newEnemyShots = [];
    this.pendingEvents = [];
    this.bots = world.bots.map((def) => this.makeBot(def));
    // Survival waves and the optional intel core. Non-host peers receive these through meta().
    this.wave = 0;
    this.survived = 0;
    this.waveActive = false;
    this.waveTimer = SURVIVAL.firstDelay;
    this.waveCount = world.survival?.waves || SURVIVAL.waves;
    this.survivalWon = false;
    this.survivalLost = false;
    this.intelCollected = !world.intel;
    // Epic expansion state: destructible props, the heist core, mine events and raid flags.
    this.simNow = 0;
    this.isRaid = world.mode === RAID.modeId;
    this.props = (world.props || []).map((p) => ({
      id: p.id, type: p.type, pos: [...p.pos],
      hp: Math.max(0, Number(p.hp ?? p.maxHp) || 0),
      maxHp: Math.max(0, Number(p.maxHp ?? p.hp) || 0),
      alive: (Number(p.hp ?? p.maxHp) || 0) > 0,
    }));
    this.core = world.objective === HEIST.id && world.core
      ? { state: 'sealed', pos: [...world.core.pos], carrier: null } : null;
    this.event = null;
    this.eventCooldown = MINE_EVENT_TIMING.firstDelayMs / 1000;
    this.eventIndex = 0;
    this.eventPrev = '';
    this.raidAwake = false;
    this.raidBossId = -1;
    this.raidAddsWoken = 0;
    // Only hostile robots count toward the live enemy total; wingmen are allies.
    this.aliveCount = this.bots.filter((b) => !b.ally && b.alive).length;
  }

  makeBot(def) {
    const isLev = def.kind === LEVIATHAN.kind;
    const bt = BOT_TYPES[def.kind] || (isLev ? LEVIATHAN_TYPE : BOT_TYPES.drone);
    const modeScale = isPveMode(this.world.mode) ? 1 : 0.88;
    const boss = !!def.boss;
    const ally = !!def.ally;
    const wave = !!def.wave || !!def.suddenDeath;
    const dormant = !!def.dormant;
    let maxHp = def.maxHp;
    if (def.suddenDeath) {
      const base = BOT_TYPES[def.kind]?.hp || 100;
      const diffHp = Math.max(0.1, Number(this.diff?.hp) || 1);
      const crewHp = Math.max(0.1, Number(this.world.crewScale?.robotHp) || 1);
      maxHp = Math.round(base * SUDDEN_DEATH.bossHpMult * diffHp * crewHp);
    }
    if (!(Number(maxHp) > 0)) maxHp = isLev ? LEVIATHAN.baseHp : bt.hp;
    const bot = {
      id: def.id, def, kind: def.kind, home: [...def.home], pos: [...def.home],
      quat: [0, 0, 0, 1], hp: maxHp, maxHp, alive: !dormant, everAwake: !dormant,
      radius: isLev ? LEVIATHAN.radius : boss ? BOSS.radius : bt.radius,
      speed: ally ? 20 : bt.speed * this.diff.speed * modeScale * (boss && !isLev ? BOSS.speedMult : 1),
      boss, ally, wave, dormant, mineTick: 0, bossPhase: 0, target: null,
      path: [], pathIdx: 0, think: this.rng() * 0.7, fireCd: 0.6 + this.rng() * 1.2,
      strafeSign: this.rng() < 0.5 ? -1 : 1, strafeTimer: 1.5 + this.rng() * 2.8,
      phase: this.rng() * TAU, respawnAt: 0, flash: 0, los: false, dist: 999, aggroUntil: 0,
    };
    return bot;
  }

  botType(b) { return BOT_TYPES[b.kind] || (b.kind === LEVIATHAN.kind ? LEVIATHAN_TYPE : BOT_TYPES.drone); }
  bossPhases(b) { return b && b.kind === LEVIATHAN.kind ? LEVIATHAN.phases : BOSS.phases; }
  // Boss phase and defeat slots ride in meta only for real bosses, never the dormant Sudden Death boss.
  metaBoss() { return this.bots.find((b) => b.boss && !b.def?.suddenDeath) || null; }

  relayShieldUp() {
    if (this.objective === 'drill') return false;
    return this.relays.some((r) => r.alive);
  }

  // The reactor stays sealed until the objective item is collected or the drill finishes.
  reactorSealed() {
    if (this.isRaid) return true;
    if (this.objective === HEIST.id) return true;
    if (this.objective === 'blackbox' && !this.blackboxCollected) return true;
    if (this.objective === 'drill' && !this.drillDone) return true;
    return false;
  }

  meta() {
    const out = [
      Math.round(this.reactorHp),
      this.escapeActive ? Math.max(0, Math.ceil(this.escapeRemaining)) : -1,
      [...this.escaped].join('|'),
      this.relays.map((r) => Math.round(r.hp)).join(','),
      isPveMode(this.world.mode) ? -1 : Math.max(0, Math.ceil(this.roundRemaining)),
      this.blackboxCollected ? 1 : 0,
      this.objective === 'drill' ? Math.round(this.drillProgress) : -1,
      this.wave,
      this.survived,
      this.waveActive ? 1 : 0,
      this.intelCollected ? 1 : 0,
      Math.ceil(Math.max(0, this.waveTimer)),
    ];
    // Boss phase and defeat flag ride at the end (only for worlds with a boss) so a promoted
    // host does not replay phase events or reset the boss to phase 0.
    const boss = this.metaBoss();
    if (boss) out.push(boss.bossPhase, this.bossDefeated ? 1 : 0);
    return out;
  }

  botSnapshot(onlyAlive = true) {
    const out = [];
    for (const b of this.bots) {
      if (onlyAlive && !b.alive) continue;
      out.push([
        b.id, r2(b.pos[0]), r2(b.pos[1]), r2(b.pos[2]),
        r3(b.quat[0]), r3(b.quat[1]), r3(b.quat[2]), r3(b.quat[3]),
        r2(b.hp),
      ]);
    }
    return out;
  }

  fullSnapshot() {
    return this.bots.map((b) => [
      b.id, r2(b.pos[0]), r2(b.pos[1]), r2(b.pos[2]),
      r3(b.quat[0]), r3(b.quat[1]), r3(b.quat[2]), r3(b.quat[3]),
      b.alive ? r2(b.hp) : 0,
    ]);
  }

  // Apply snapshots from another (or new) host. Called on all non-host peers.
  // `now` is optional and uses the same millisecond clock as update(); a dead co-op robot without a
  // respawn time gets a default one so a peer promoted to host still respawns it.
  applySnapshots(snaps, full = false, now = performance.now()) {
    if (!Array.isArray(snaps)) return;
    const seen = full ? new Set() : null;
    const markDead = (b) => {
      b.alive = false; b.hp = 0;
      if (this.world.mode === 'coop' && !b.boss && !b.wave && !b.respawnAt) b.respawnAt = now + 30000;
    };
    for (const s of snaps) {
      const b = this.bots[s[0]];
      if (!b) continue;
      if (seen) seen.add(s[0]);
      const hp = s[8];
      if (!(hp > 0)) { markDead(b); continue; }
      b.alive = true; b.hp = hp; b.everAwake = true;
      b.pos[0] = s[1]; b.pos[1] = s[2]; b.pos[2] = s[3];
      b.quat[0] = s[4]; b.quat[1] = s[5]; b.quat[2] = s[6]; b.quat[3] = s[7];
      b.think = 999;
    }
    if (seen) {
      for (const b of this.bots) if (!seen.has(b.id)) markDead(b);
    }
    this.aliveCount = this.bots.filter((b) => !b.ally && b.alive).length;
  }

  applyMeta(meta) {
    if (!Array.isArray(meta)) return;
    this.reactorHp = Math.max(0, Number(meta[0]) || 0);
    if (meta[1] >= 0) { this.escapeActive = true; this.escapeRemaining = meta[1]; }
    else if (!this.escapeActive) this.escapeRemaining = -1;
    if (typeof meta[2] === 'string') {
      this.escaped = new Set(meta[2].split('|').filter(Boolean));
    }
    if (typeof meta[3] === 'string') {
      const parts = meta[3].split(',');
      this.relays.forEach((r, i) => {
        const hp = Math.max(0, Math.round(Number(parts[i]) || 0));
        r.hp = hp; r.alive = hp > 0;
      });
    }
    if (meta.length > 4 && !isPveMode(this.world.mode) && Number.isFinite(Number(meta[4]))) {
      this.roundRemaining = Math.max(0, Number(meta[4]));
      if (this.roundRemaining <= 0) this.roundExpired = true;
    }
    if (meta.length > 5) {
      this.blackboxCollected = (this.objective !== 'blackbox') || !!Number(meta[5]);
    }
    if (meta.length > 6 && this.objective === 'drill') {
      const p = Math.max(0, Math.min(100, Number(meta[6]) || 0));
      this.drillProgress = p;
      this.drillDone = p >= 100;
    }
    if (meta.length > 10) {
      this.wave = Math.max(0, Math.floor(Number(meta[7]) || 0));
      this.survived = Math.max(0, Math.floor(Number(meta[8]) || 0));
      this.waveActive = !!Number(meta[9]);
      this.intelCollected = !!Number(meta[10]);
      if (meta.length > 11 && Number.isFinite(Number(meta[11]))) this.waveTimer = Math.max(0, Number(meta[11]));
      if (this.world.mode === 'survival') {
        if (this.reactorHp <= 0) this.survivalLost = true;
        this.survivalWon = this.survivalWon || (this.waveCount > 0 && this.survived >= this.waveCount && !this.waveActive);
      }
    }
    if (meta.length > 12) {
      const boss = this.metaBoss();
      if (boss && Number.isFinite(Number(meta[12]))) boss.bossPhase = Math.max(0, Math.floor(Number(meta[12])) || 0);
      if (meta.length > 13 && Number.isFinite(Number(meta[13]))) this.bossDefeated = !!Number(meta[13]);
    }
  }

  applyHit(botId, dmg, byPid, now) {
    if (!this.damageBot(botId, dmg, byPid, now)) return [];
    return this.pendingEvents.splice(0);
  }

  // Damage one hostile robot and queue its events without draining them. Nested callers
  // (prop blasts, area damage) use this so their own events are not stolen mid-way.
  // Returns true when the damage landed.
  damageBot(botId, dmg, byPid, now) {
    const b = this.bots[botId];
    if (!b || !b.alive || b.ally) return false;
    const bt = this.botType(b);
    const src = byPid || '';
    let amount = Math.max(0, Math.min(200, Number(dmg) || 0));
    if (!amount) return false;
    // Bulwark: a frontal shield turns aside most damage from the front. Flank it.
    if (bt?.frontalArmor && src && src !== 'ally') {
      const attacker = this.players.get(src);
      if (attacker && attacker.p && isFrontalHit(b, attacker.p)) amount *= bt.frontalArmor;
    }
    b.hp = Math.max(0, b.hp - amount);
    b.flash = 1;
    if (src) b.aggroUntil = (Number(now) || 0) + 22000;
    this.pendingEvents.push(['r_hit', botId, r2(b.hp), src, Math.round(amount)]);
    if (b.boss) {
      const phases = this.bossPhases(b);
      const frac = b.hp / Math.max(1, b.maxHp);
      while (b.bossPhase < phases.length && frac > 0 && frac <= phases[b.bossPhase].at) {
        const next = ++b.bossPhase;
        this.pendingEvents.push(['boss_phase', botId, next, phases[next - 1].label]);
        if (b.kind === LEVIATHAN.kind) this.wakeRaidAdds(phases[next - 1]);
      }
    }
    if (b.hp <= 0) {
      b.alive = false;
      if (b.boss) {
        b.respawnAt = 0;
        this.bossDefeated = true;
        this.pendingEvents.push(['boss_down', src, botId]);
        if (b.kind === LEVIATHAN.kind && this.isRaid) this.startRaidMeltdown();
      } else if (isPveMode(this.world.mode) && !b.wave && !b.def?.raidAdd && !b.def?.suddenDeath) {
        const delay = 26 + this.rng() * 16;
        b.respawnAt = (Number(now) || 0) + delay * 1000;
      } else b.respawnAt = 0;
      const score = b.boss ? (b.kind === LEVIATHAN.kind ? LEVIATHAN.score : BOSS.score) : bt.score;
      this.pendingEvents.push(['r_kill', botId, src, b.kind, score, Math.round(b.pos[0]), Math.round(b.pos[1]), Math.round(b.pos[2])]);
      this.recountAlive();
    }
    return true;
  }

  applyBlackboxCollect(byPid) {
    if (this.objective !== 'blackbox' || this.blackboxCollected) return [];
    this.blackboxCollected = true;
    this.pendingEvents.push(['blackbox', byPid || '']);
    return this.pendingEvents.splice(0);
  }

  applyIntelCollect(byPid) {
    if (this.intelCollected || !this.world.intel) return [];
    this.intelCollected = true;
    this.pendingEvents.push(['intel', byPid || '']);
    return this.pendingEvents.splice(0);
  }

  applyReactorHit(dmg, now) {
    if (this.world.mode === 'survival') return [];
    if (this.isRaid) return [];
    // Core Heist: the reactor can never be destroyed; the only way out is delivering the core.
    if (this.objective === HEIST.id) return [];
    if (this.reactorHp <= 0) return [];
    if (this.reactorSealed()) {
      this.pendingEvents.push(['reactor_sealed', this.objective]);
      return this.pendingEvents.splice(0);
    }
    const raw = Math.max(0, Math.min(300, Number(dmg) || 0));
    const amount = raw * (this.relayShieldUp() ? RELAY_SHIELD_SCALE : 1);
    this.reactorHp = Math.max(0, this.reactorHp - amount);
    if (this.reactorHp <= 0) {
      this.escapeActive = true;
      this.escapeRemaining = this.world.escapeSeconds;
      this.timedOut = false;
      this.pendingEvents.push(['reactor_down']);
    }
    return this.pendingEvents.splice(0);
  }

  applyRelayHit(relayId, dmg, byPid) {
    const r = this.relays[relayId | 0];
    if (!r || !r.alive) return [];
    const amount = Math.max(0, Math.min(200, Number(dmg) || 0));
    if (!amount) return [];
    r.hp = Math.max(0, r.hp - amount);
    this.pendingEvents.push(['relay_hit', r.id, r2(r.hp), byPid || '']);
    if (r.hp <= 0) {
      r.alive = false;
      this.pendingEvents.push(['relay_down', r.id, byPid || '']);
      if (this.isRaid) this.checkRaidWake();
    }
    return this.pendingEvents.splice(0);
  }

  markEscaped(pid) {
    if (!pid || this.escaped.has(pid)) return [];
    this.escaped.add(pid);
    this.pendingEvents.push(['escaped', pid]);
    return this.pendingEvents.splice(0);
  }

  // Optional extras sent with host batches and join sync: props, heist core, mine event.
  batchExtra() {
    const out = {};
    if (this.props.length) out.pr = this.props.map((p) => [p.id, Math.round(p.alive ? Math.max(0, p.hp) : 0)]);
    if (this.core) out.cr = [this.core.state, r2(this.core.pos[0]), r2(this.core.pos[1]), r2(this.core.pos[2]), this.core.carrier || ''];
    if (this.event) out.mx = [this.event.type, this.event.seed, Math.max(0, Math.round(this.event.remainingMs))];
    return out;
  }

  applyPropHit(id, dmg, byPid, now) {
    this.hitProp(id, dmg, byPid, now, new Set());
    return this.pendingEvents.splice(0);
  }

  // Damage one prop and, on death, run its blast (robots, chained props). Queues events, never drains.
  hitProp(id, dmg, byPid, now, seen) {
    const p = this.props.find((x) => x.id === id);
    if (!p || !p.alive || seen.has(id)) return;
    const amount = Math.max(0, Math.min(120, Number(dmg) || 0));
    if (!amount) return;
    const def = PROPS[p.type] || PROPS.crate;
    p.hp = Math.max(0, p.hp - amount);
    this.pendingEvents.push(['prop_hit', p.id, r2(p.hp)]);
    if (p.hp > 0) return;
    p.alive = false;
    seen.add(id);
    this.pendingEvents.push([
      'prop_down', p.id, p.type, r2(p.pos[0]), r2(p.pos[1]), r2(p.pos[2]), byPid || '',
      def.blastRadius || 0, def.blastDmg || 0, def.shipDmg || 0, def.score || 0,
    ]);
    if (!(def.blastRadius > 0)) return;
    this.applyAreaDamage(p.pos, def.blastRadius, def.blastDmg, byPid || '', now);
    for (const o of this.props) {
      if (o === p || !o.alive || seen.has(o.id)) continue;
      if (dist3(o.pos, p.pos) <= def.blastRadius) this.hitProp(o.id, def.blastDmg, byPid || '', now, seen);
    }
  }

  // Area damage to hostile robots only (never wingmen). Returns the number of robots hit.
  applyAreaDamage(pos, radius, dmg, byPid, now) {
    if (!pos || !(Number(radius) > 0) || !(Number(dmg) > 0)) return 0;
    const center = Array.isArray(pos) ? pos : [pos.x, pos.y, pos.z];
    const r = Number(radius), d = Number(dmg);
    const at = now === undefined ? this.simNow : now;
    let hits = 0;
    for (const b of this.bots) {
      if (!b.alive || b.ally) continue;
      if (dist3(center, b.pos) <= r && this.damageBot(b.id, d, byPid || '', at)) hits++;
    }
    return hits;
  }

  wakeBot(b, full = false) {
    if (!b) return;
    b.alive = true;
    b.hp = full || !(b.hp > 0) ? b.maxHp : b.hp;
    b.pos = [...b.home];
    b.quat = [0, 0, 0, 1];
    b.path = []; b.pathIdx = 0; b.think = 0; b.target = null; b.flash = 0; b.dist = 999; b.los = false;
    b.fireCd = 0.8 + this.rng() * 1.4; b.mineTick = 0; b.aggroUntil = 0; b.respawnAt = 0;
    b.bossPhase = 0; b.everAwake = true;
  }

  // Raid: the Leviathan sleeps until the shield relays are down, then wakes with a roar.
  checkRaidWake() {
    if (!this.isRaid || this.raidAwake || this.bossDefeated) return;
    if (this.relays.some((r) => r.alive)) return;
    const boss = this.bots.find((b) => b.kind === LEVIATHAN.kind && b.boss);
    if (!boss) return;
    this.raidAwake = true;
    this.raidBossId = boss.id;
    if (boss.alive) return; // promoted host already has the living boss from snapshots
    this.wakeBot(boss, true);
    this.recountAlive();
    this.pendingEvents.push(['boss_awake', boss.id]);
  }

  // Leviathan phase change: wake the next dormant escorts. Each raid escort wakes only once.
  wakeRaidAdds(cfg) {
    let want = Math.max(0, Math.floor(Number(cfg?.adds) || 0));
    if (!want) return;
    let woke = 0;
    for (const b of this.bots) {
      if (want <= 0) break;
      if (!b.def?.raidAdd || b.everAwake || b.alive) continue;
      this.wakeBot(b, true);
      this.raidAddsWoken += 1;
      woke += 1; want -= 1;
    }
    if (woke) this.recountAlive();
  }

  startRaidMeltdown() {
    if (this.escapeActive) return;
    this.reactorHp = 0;
    this.escapeActive = true;
    this.escapeRemaining = Math.max(1, Number(this.world.escapeSeconds) || RAID.escapeSeconds);
    this.timedOut = false;
    this.pendingEvents.push(['reactor_down']);
  }

  wakeSuddenDeathBoss() {
    const boss = this.bots.find((b) => b.def?.suddenDeath) || this.bots.find((b) => b.boss && b.wave);
    if (!boss || boss.alive) return;
    this.wakeBot(boss, true);
    this.recountAlive();
  }

  // Core Heist: break the relays to free the core, carry it to the landing bay, start the breach.
  updateCore(dt, players, now) {
    const core = this.core;
    if (!core || core.state === 'delivered') return;
    if (core.state === 'sealed') {
      if (this.relays.some((r) => r.alive)) return;
      core.state = 'loose';
      core.pos = [...(this.world.core?.pos || this.world.reactorPos)];
      core.carrier = null;
    }
    if (core.state === 'loose') {
      let pick = null, best = Infinity;
      for (const [pid, pl] of players) {
        if (!pl || !pl.alive) continue;
        const d = dist3(pl.p, core.pos);
        if (d <= HEIST.pickupRadius && d < best) { best = d; pick = pid; }
      }
      if (pick) {
        core.state = 'carried'; core.carrier = pick;
        this.pendingEvents.push(['core_take', pick]);
      }
    }
    if (core.state === 'carried') {
      const pl = core.carrier ? players.get(core.carrier) : null;
      if (!pl || !pl.alive) {
        core.state = 'loose'; core.carrier = null;
        this.pendingEvents.push(['core_drop', r2(core.pos[0]), r2(core.pos[1]), r2(core.pos[2])]);
        return;
      }
      core.pos = [pl.p[0], pl.p[1], pl.p[2]];
      const ex = this.world.exitPos;
      const er = Math.max(1, Number(this.world.exitRadius) || EXIT_RADIUS);
      if (ex && dist3(pl.p, ex) <= er) {
        const pid = core.carrier;
        core.state = 'delivered'; core.carrier = null;
        this.escaped.add(pid);
        this.reactorHp = 0;
        this.escapeActive = true;
        this.escapeRemaining = HEIST.breachSeconds;
        this.timedOut = false;
        this.pendingEvents.push(['core_done', pid, r2(core.pos[0]), r2(core.pos[1]), r2(core.pos[2])]);
        this.pendingEvents.push(['escaped', pid]);
      }
    }
  }

  // Host-timed mine events for PvE: blackout, cave-in, gravity surge and lava surge.
  updateMineEvents(dt) {
    const pve = HOST_PVE_MODES.has(this.world.mode);
    const halted = !pve || this.escapeActive || this.timedOut || this.survivalWon || this.survivalLost;
    if (this.event) {
      const ev = this.event;
      ev.remainingMs -= dt * 1000;
      if (ev.type === 'cavein') {
        const def = MINE_EVENTS.cavein;
        ev.impactCdMs -= dt * 1000;
        while (ev.impactCdMs <= 0 && ev.impactsDone < def.impacts) {
          this.applyCaveInImpact(ev);
          ev.impactsDone += 1;
          ev.impactCdMs += def.impactGapMs;
        }
      }
      if (ev.remainingMs <= 0 || halted) {
        this.pendingEvents.push(['mine_event_end', ev.type]);
        this.event = null;
        this.eventCooldown = (MINE_EVENT_TIMING.gapMinMs + this.rng() * (MINE_EVENT_TIMING.gapMaxMs - MINE_EVENT_TIMING.gapMinMs)) / 1000;
      }
      return;
    }
    if (halted) return;
    this.eventCooldown -= dt;
    if (this.eventCooldown > 0) return;
    const index = this.eventIndex++;
    const type = pickMineEvent(this.world.seed, index, this.eventPrev);
    this.eventPrev = type;
    const def = MINE_EVENTS[type];
    const seed = ((Number(this.world.seed) || 1) + (index + 1) * 7919) >>> 0;
    this.event = { type, seed, durMs: def.durationMs, remainingMs: def.durationMs, impactCdMs: 0, impactsDone: 0 };
    this.pendingEvents.push(['mine_event', type, seed, def.durationMs]);
  }

  applyCaveInImpact(ev) {
    const def = MINE_EVENTS.cavein;
    const pts = caveInImpacts(this.cells.map((c) => c.c), ev.seed, def.impacts);
    const p = pts[ev.impactsDone];
    if (!p) return;
    this.lastCaveIn = p;
    this.applyAreaDamage(p, def.botRadius, def.botDmg, '', this.simNow);
  }

  drainEvents() { return this.pendingEvents.splice(0); }
  drainEnemyShots() { const s = this.newEnemyShots; this.newEnemyShots = []; return s; }

  update(dt, players, now) {
    this.players = players;
    this.simNow = Number(now) || 0;
    this.time += dt;
    if (!isPveMode(this.world.mode) && this.roundRemaining > 0 && !this.roundExpired) {
      this.roundRemaining = Math.max(0, this.roundRemaining - dt);
      if (this.roundRemaining <= 0) this.roundExpired = true;
    }
    if (this.escapeActive && this.escapeRemaining > 0) {
      this.escapeRemaining -= dt;
      if (this.escapeRemaining <= 0) { this.escapeRemaining = 0; this.timedOut = true; }
    }
    if (this.isRaid) this.checkRaidWake();
    if (this.core) this.updateCore(dt, players, now);
    this.updateMineEvents(dt);
    // Drill defense objective: a living pilot must stay near the rig to keep it coring.
    if (this.objective === 'drill' && !this.drillDone && this.world.drill) {
      const dp = this.world.drill.pos;
      let guarded = false;
      for (const pl of players.values()) {
        if (!pl.alive) continue;
        if (dist3(pl.p, dp) <= this.drillRadius) { guarded = true; break; }
      }
      if (guarded) {
        this.drillProgress = Math.min(100, this.drillProgress + (dt / Math.max(1, this.drillSeconds)) * 100);
        if (this.drillProgress >= 100) {
          this.drillDone = true;
          this.pendingEvents.push(['drill_done']);
        }
      }
    }
    if (this.world.mode === 'survival') this.updateSurvival(dt);
    for (const b of this.bots) {
      if (!b.alive) {
        if (this.world.mode === 'coop' && !b.boss && !b.wave) {
          if (!b.respawnAt) b.respawnAt = now + 30000;
          if (now >= b.respawnAt) {
            let nearest = Infinity;
            for (const pl of players.values()) {
              if (!pl.alive) continue;
              nearest = Math.min(nearest, dist3(pl.p, b.home));
            }
            const alivePlayers = [...players.values()].some((pl) => pl.alive);
            if (nearest > 26 || !alivePlayers) {
              b.alive = true; b.hp = b.maxHp; b.pos = [...b.home]; b.quat = [0, 0, 0, 1];
              b.path = []; b.pathIdx = 0; b.think = 0; b.fireCd = 1.4 + this.rng() * 1.2;
              b.respawnAt = 0; b.target = null; b.flash = 0;
              this.pendingEvents.push(['r_spawn', b.id]);
            }
          }
        }
        continue;
      }
      b.flash = Math.max(0, b.flash - dt * 4);
      if (b.ally) this.updateAlly(b, dt, now);
      else this.updateBot(b, dt, now);
    }
    this.recountAlive();
    return this.pendingEvents.splice(0);
  }

  recountAlive() {
    let n = 0;
    for (const b of this.bots) if (b.alive && !b.ally) n++;
    this.aliveCount = n;
    return n;
  }

  damageReactor(amount) {
    if (this.world.mode !== 'survival' || this.survivalLost || this.reactorHp <= 0) return;
    this.reactorHp = Math.max(0, this.reactorHp - Math.max(0, Number(amount) || 0));
    if (this.reactorHp <= 0) {
      this.reactorHp = 0;
      this.survivalLost = true;
      this.pendingEvents.push(['reactor_down']);
    }
  }

  // Survival waves: 3..8 robots per wave, a short pause between waves, win after the last wave.
  updateSurvival(dt) {
    if (this.survivalWon || this.survivalLost) return;
    const waves = this.waveCount;
    if (!this.waveActive) {
      if (this.wave >= waves) return;
      this.waveTimer -= dt;
      if (this.waveTimer <= 0) {
        this.wave += 1;
        this.waveActive = true;
        const sudden = this.wave === SUDDEN_DEATH.wave;
        // Wave 10 (Sudden Death) sends the Core Warden Prime boss plus a small escort.
        const size = sudden ? SUDDEN_DEATH.escorts : Math.min(SURVIVAL.maxBots, SURVIVAL.baseBots + this.wave);
        let started = 0;
        for (const b of this.bots) {
          if (!b.wave || b.def?.suddenDeath) continue;
          if (started >= size) break;
          this.wakeBot(b, true);
          started++;
        }
        if (sudden) this.wakeSuddenDeathBoss();
        this.recountAlive();
        this.pendingEvents.push(['wave_start', this.wave]);
      }
    } else {
      let alive = 0;
      for (const b of this.bots) if (b.wave && b.alive) alive++;
      if (alive === 0) {
        this.waveActive = false;
        this.survived = this.wave;
        this.pendingEvents.push(['wave_clear', this.wave]);
        if (this.wave >= waves) {
          this.survivalWon = true;
          this.pendingEvents.push(['survival_win']);
        } else {
          this.waveTimer = SURVIVAL.intermission;
        }
      }
    }
    // Robots that reach the reactor core drain its health.
    let drain = 0;
    for (const b of this.bots) {
      if (!b.alive || b.ally) continue;
      if (dist3(b.pos, this.world.reactorPos) <= SURVIVAL.reactorRange) drain += SURVIVAL.reactorDps * dt;
    }
    if (drain > 0) this.damageReactor(drain);
  }

  // Wingman drone: hunts the nearest hostile robot and supports the crew. It cannot be hurt.
  updateAlly(b, dt, now) {
    let targetId = -1, target = null, bestD = Infinity;
    for (let i = 0; i < this.bots.length; i++) {
      const o = this.bots[i];
      if (!o || !o.alive || o.ally) continue;
      const d = dist3(b.pos, o.pos);
      // Stay with the crew: only engage robots within 110 m; otherwise escort a pilot.
      if (d <= 110 && d < bestD) { bestD = d; targetId = i; target = o; }
    }
    b.fireCd -= dt;
    if (!target) {
      // No robots left nearby: escort the nearest living pilot (or hold near home).
      let nearPid = null, nearPos = null, nearD = Infinity;
      for (const [pid, pl] of this.players) {
        if (!pl.alive) continue;
        const d = dist3(b.pos, pl.p);
        if (d < nearD) { nearD = d; nearPid = pid; nearPos = pl.p; }
      }
      b.target = nearPid;
      b.los = false;
      if (nearPos && nearD > 14) this.moveAllyToward(b, nearPos, dt, 12);
      if (nearPos) quatLookAt(b.pos, nearPos, b.quat);
      return;
    }
    b.target = targetId;
    const dist = bestD;
    const los = dist < 105 && segmentInsideCells(b.pos, target.pos, this.cells, 0.28);
    b.los = los;
    if (los && dist < 38) {
      b.strafeTimer -= dt;
      if (b.strafeTimer <= 0) { b.strafeSign *= -1; b.strafeTimer = 1.4 + this.rng() * 2.2; }
      const dx = target.pos[0] - b.pos[0], dy = target.pos[1] - b.pos[1], dz = target.pos[2] - b.pos[2];
      const inv = 1 / Math.max(0.001, dist);
      const ux = dx * inv, uy = dy * inv, uz = dz * inv;
      let rx = uz, rz = -ux; const rl = Math.hypot(rx, rz) || 1; rx /= rl; rz /= rl;
      const radial = Math.max(-0.8, Math.min(1, (dist - 26) / 10));
      const amp = 0.7 + 0.3 * Math.sin(this.time * 0.9 + b.phase);
      let mx = ux * radial + rx * b.strafeSign * amp;
      let my = uy * radial * 0.6 + Math.sin(this.time * 1.3 + b.phase) * 0.3;
      let mz = uz * radial + rz * b.strafeSign * amp;
      const ml = Math.hypot(mx, my, mz) || 1;
      const step = b.speed * dt;
      this.moveBot(b, (mx / ml) * step, (my / ml) * step, (mz / ml) * step);
      this.keepAllyOffReactor(b);
      quatLookAt(b.pos, target.pos, b.quat);
      if (b.fireCd <= 0) {
        b.fireCd = 1.1 + this.rng() * 0.6;
        // applyHit drains pendingEvents, so put its events back for update() to return.
        const fired = this.applyHit(targetId, Math.round(14 + this.rng() * 8), 'ally', now);
        if (fired.length) this.pendingEvents.push(...fired);
      }
    } else {
      b.think -= dt;
      if (b.think <= 0 || b.pathIdx >= b.path.length) {
        b.think = 0.6 + this.rng() * 0.5;
        const fromId = cellAtPoint(b.pos, this.cells).id;
        const toId = cellAtPoint(target.pos, this.cells).id;
        const cp = findCellPath(this.nav, fromId, toId);
        b.path = cellPathToWaypoints(this.nav, cp, target.pos).slice(0, 9);
        b.pathIdx = 0;
      }
      let moved = false;
      while (b.pathIdx < b.path.length) {
        const wp = b.path[b.pathIdx];
        const wx = wp[0] - b.pos[0], wy = wp[1] - b.pos[1], wz = wp[2] - b.pos[2];
        const wd = Math.hypot(wx, wy, wz);
        if (wd < 2.7) { b.pathIdx++; continue; }
        const step = b.speed * dt;
        this.moveBot(b, (wx / wd) * step, (wy / wd) * step, (wz / wd) * step);
        this.keepAllyOffReactor(b);
        quatLookAt(b.pos, wp, b.quat);
        moved = true;
        break;
      }
      if (!moved) quatLookAt(b.pos, target.pos, b.quat);
    }
  }

  // Walk a wingman toward a point, using room paths when the target is not in sight.
  moveAllyToward(b, point, dt, stopDist = 12) {
    const dist = dist3(b.pos, point);
    if (dist <= stopDist) return;
    if (dist < 60 && segmentInsideCells(b.pos, point, this.cells, 0.28)) {
      const step = Math.min(b.speed * dt, dist - stopDist + 1.5);
      const k = step / Math.max(0.001, dist);
      this.moveBot(b, (point[0] - b.pos[0]) * k, (point[1] - b.pos[1]) * k, (point[2] - b.pos[2]) * k);
      this.keepAllyOffReactor(b);
      return;
    }
    b.think -= dt;
    if (b.think <= 0 || b.pathIdx >= b.path.length) {
      b.think = 0.6 + this.rng() * 0.5;
      const fromId = cellAtPoint(b.pos, this.cells).id;
      const toId = cellAtPoint(point, this.cells).id;
      const cp = findCellPath(this.nav, fromId, toId);
      b.path = cellPathToWaypoints(this.nav, cp, point).slice(0, 9);
      b.pathIdx = 0;
    }
    while (b.pathIdx < b.path.length) {
      const wp = b.path[b.pathIdx];
      const wx = wp[0] - b.pos[0], wy = wp[1] - b.pos[1], wz = wp[2] - b.pos[2];
      const wd = Math.hypot(wx, wy, wz);
      if (wd < 2.7) { b.pathIdx++; continue; }
      const step = b.speed * dt;
      this.moveBot(b, (wx / wd) * step, (wy / wd) * step, (wz / wd) * step);
      this.keepAllyOffReactor(b);
      break;
    }
  }

  keepAllyOffReactor(b) {
    if (!isPveMode(this.world.mode)) return;
    const rp = this.world.reactorPos;
    const rx = b.pos[0] - rp[0], ry = b.pos[1] - rp[1], rz = b.pos[2] - rp[2];
    const rd = Math.hypot(rx, ry, rz);
    const keep = 9.8 + b.radius;
    if (rd < keep && rd > 0.01) {
      const s = keep / rd;
      const np = [rp[0] + rx * s, rp[1] + ry * s, rp[2] + rz * s];
      if (insideBoxes(this.boxes, np[0], np[1], np[2])) b.pos = np;
    }
  }

  chooseTarget(b, now) {
    let best = null, bestD = Infinity;
    const aggro = b.aggroUntil && now < b.aggroUntil;
    const maxD = aggro ? 120 : 64;
    for (const [pid, pl] of this.players) {
      if (!pl.alive) continue;
      // In co-op and raids the Landing Bay is a safe zone: robots never target pilots inside it.
      if ((this.world.mode === 'coop' || this.isRaid) && cellAtPoint(pl.p, this.cells).id === 'bay') continue;
      const d = dist3(b.pos, pl.p);
      if (d > maxD) continue;
      if (d < bestD) { bestD = d; best = pid; }
    }
    if (best && b.target && this.players.has(b.target)) {
      const cur = this.players.get(b.target);
      if (cur && cur.alive) {
        const cd = dist3(b.pos, cur.p);
        if (cd < bestD * 1.35 + 4) return b.target;
      }
    }
    return best;
  }

  updateBot(b, dt, now) {
    const bt = this.botType(b);
    const phaseCfg = b.boss && b.bossPhase > 0 ? this.bossPhases(b)[b.bossPhase - 1] : null;
    const botTune = eventBotTuning(this.event?.type || '');
    const targetPid = this.chooseTarget(b, now);
    b.target = targetPid;
    if (!targetPid) {
      b.los = false;
      // In Survival, robots with no pilot nearby head for the reactor core.
      if (this.world.mode === 'survival') {
        if (bt.kamikaze) this.updateStingerReactor(b, bt, dt, now);
        else this.moveBotTowardReactor(b, dt);
      }
      return;
    }
    const tgt = this.players.get(targetPid);
    if (!tgt) return;
    const tp = tgt.p;
    const dx = tp[0] - b.pos[0], dy = tp[1] - b.pos[1], dz = tp[2] - b.pos[2];
    const dist = Math.hypot(dx, dy, dz) || 0.001;
    b.dist = dist;
    const los = dist < 105 && segmentInsideCells(b.pos, tp, this.cells, 0.28);
    b.los = los;
    let face = null;
    if (los || dist < 22) face = tp;

    // Stinger: fast kamikaze. It follows the tunnels to the pilot, then charges when in sight.
    if (bt.kamikaze) {
      let mx = 0, my = 0, mz = 0;
      const close = los || dist < 22;
      if (close) {
        mx = dx / dist; my = dy / dist; mz = dz / dist;
        b.path = []; b.pathIdx = 0; b.think = Math.max(b.think, 0.2);
        quatLookAt(b.pos, tp, b.quat);
      } else {
        b.think -= dt;
        if (b.think <= 0 || b.pathIdx >= b.path.length) {
          b.think = 0.5 + this.rng() * 0.4;
          const fromId = cellAtPoint(b.pos, this.cells).id;
          const toId = cellAtPoint(tp, this.cells).id;
          const cp = findCellPath(this.nav, fromId, toId);
          b.path = cellPathToWaypoints(this.nav, cp, tp).slice(0, 9);
          b.pathIdx = 0;
        }
        let moved = false;
        while (b.pathIdx < b.path.length) {
          const wp = b.path[b.pathIdx];
          const wx = wp[0] - b.pos[0], wy = wp[1] - b.pos[1], wz = wp[2] - b.pos[2];
          const wd = Math.hypot(wx, wy, wz);
          if (wd < 2.7) { b.pathIdx++; continue; }
          mx = wx / wd; my = wy / wd; mz = wz / wd; moved = true; break;
        }
        if (!moved) { mx = dx / dist; my = dy / dist; mz = dz / dist; }
        quatLookAt(b.pos, [b.pos[0] + mx * 5, b.pos[1] + my * 5, b.pos[2] + mz * 5], b.quat);
      }
      const step = b.speed * dt * botTune.speedMult;
      if (dist > 0.01) this.moveBot(b, mx * step, my * step, mz * step);
      // The pilot takes no kill credit for a ram: no pilot destroyed this robot.
      if (dist <= b.radius + 3.4) this.detonateStinger(b, bt, '', now, false);
      return;
    }

    if (b.speed > 0) {
      b.think -= dt;
      b.strafeTimer -= dt;
      if (b.strafeTimer <= 0) { b.strafeSign *= -1; b.strafeTimer = 1.5 + this.rng() * 2.6; }
      const engage = los && dist < bt.range * 1.25;
      let mx = 0, my = 0, mz = 0;
      if (engage) {
        const inv = 1 / dist;
        const ux = dx * inv, uy = dy * inv, uz = dz * inv;
        let rx = uz, rz = -ux; const rl = Math.hypot(rx, rz) || 1; rx /= rl; rz /= rl;
        const radial = Math.max(-0.8, Math.min(1, (dist - bt.preferred) / 11));
        const strafeAmp = bt.strafe * (0.72 + 0.28 * Math.sin(this.time * 0.7 + b.phase));
        const sy = Math.sin(this.time * 1.15 + b.phase) * 0.3 * Math.min(1, bt.strafe * 1.4);
        mx = ux * radial + rx * b.strafeSign * strafeAmp;
        my = uy * radial + sy;
        mz = uz * radial + rz * b.strafeSign * strafeAmp;
        if (dist < b.radius + 4.5) { mx -= ux * 1.8; my -= uy * 1.8; mz -= uz * 1.8; }
        b.path = []; b.pathIdx = 0; b.think = Math.max(b.think, 0.2);
      } else {
        if (b.think <= 0 || b.pathIdx >= b.path.length) {
          b.think = 0.7 + this.rng() * 0.55;
          const fromId = cellAtPoint(b.pos, this.cells).id;
          const toId = cellAtPoint(tp, this.cells).id;
          const cp = findCellPath(this.nav, fromId, toId);
          b.path = cellPathToWaypoints(this.nav, cp, tp).slice(0, 9);
          b.pathIdx = 0;
        }
        let moved = false;
        while (b.pathIdx < b.path.length) {
          const wp = b.path[b.pathIdx];
          const wx = wp[0] - b.pos[0], wy = wp[1] - b.pos[1], wz = wp[2] - b.pos[2];
          const wd = Math.hypot(wx, wy, wz);
          if (wd < 2.7) { b.pathIdx++; continue; }
          mx = wx / wd; my = wy / wd; mz = wz / wd; moved = true; break;
        }
        if (!moved) { mx = dx / dist; my = dy / dist; mz = dz / dist; }
      }
      const ml = Math.hypot(mx, my, mz);
      if (ml > 0.001) {
        mx /= ml; my /= ml; mz /= ml;
        const step = b.speed * (phaseCfg?.speed || 1) * botTune.speedMult * (engage ? 0.9 : 1.06) * dt;
        this.moveBot(b, mx * step, my * step, mz * step);
        if (!face) face = [b.pos[0] + mx * 5, b.pos[1] + my * 5, b.pos[2] + mz * 5];
      }
    }

    // Keep a respectful distance from the reactor housing.
    if (this.world.mode === 'coop' || this.isRaid) {
      const rp = this.world.reactorPos;
      const rx = b.pos[0] - rp[0], ry = b.pos[1] - rp[1], rz = b.pos[2] - rp[2];
      const rd = Math.hypot(rx, ry, rz);
      const keep = 9.8 + b.radius;
      if (rd < keep && rd > 0.01) {
        const s = keep / rd;
        const np = [rp[0] + rx * s, rp[1] + ry * s, rp[2] + rz * s];
        if (insideBoxes(this.boxes, np[0], np[1], np[2])) b.pos = np;
      }
    }

    if (face) quatLookAt(b.pos, face, b.quat);

    b.fireCd -= dt;
    if (tgt.alive && los && dist < bt.range && b.fireCd <= 0) {
      const rateUp = phaseCfg?.fireRate || 1;
      b.fireCd = (bt.fireRate / (rateUp * botTune.rateMult)) * (0.82 + this.rng() * 0.36);
      const bossSpread = b.boss
        ? (b.kind === LEVIATHAN.kind ? (phaseCfg?.spread ?? LEVIATHAN.spread) : (b.bossPhase >= 2 ? 5 : b.bossPhase === 1 ? 4 : 3))
        : null;
      this.fireBot(b, bt, tp, dist, bossSpread);
    }
  }

  // Stinger with no pilot target in Survival: follow the tunnels to the reactor and detonate at the core.
  updateStingerReactor(b, bt, dt, now) {
    const rp = this.world.reactorPos;
    const dist = dist3(b.pos, rp);
    if (dist <= 12) { quatLookAt(b.pos, rp, b.quat); this.detonateStinger(b, bt, '', now, true); return; }
    // moveBotTowardReactor paths through rooms and stops at 11 m, inside the 12 m fuse range.
    this.moveBotTowardReactor(b, dt);
  }

  // `hitsReactor` is true only when the robot reached the reactor core; a ram on a pilot never drains it.
  detonateStinger(b, bt, byPid, now, hitsReactor = false) {
    if (!b || !b.alive) return;
    const pve = isPveMode(this.world.mode);
    const crewDmg = pve ? (this.world.crewScale?.robotDmg || 1) : 1;
    const modeDmg = pve ? 1 : 0.82;
    const dmg = r1(bt.boomDmg * this.diff.dmg * modeDmg * crewDmg);
    const x = Math.round(b.pos[0]), y = Math.round(b.pos[1]), z = Math.round(b.pos[2]);
    b.alive = false; b.hp = 0;
    if (this.world.mode === 'coop' && !b.wave) {
      const delay = 26 + this.rng() * 16;
      b.respawnAt = now + delay * 1000;
    } else b.respawnAt = 0;
    this.pendingEvents.push(['bot_boom', x, y, z, bt.boomRadius, dmg, b.id]);
    this.pendingEvents.push(['r_kill', b.id, byPid || '', b.kind, bt.score, x, y, z]);
    if (hitsReactor && this.world.mode === 'survival') this.damageReactor(12);
    this.recountAlive();
  }

  // Survival robots with no pilot nearby walk to the reactor core and stop in reach.
  moveBotTowardReactor(b, dt) {
    if (!(b.speed > 0)) return;
    const rp = this.world.reactorPos;
    const dx = rp[0] - b.pos[0], dy = rp[1] - b.pos[1], dz = rp[2] - b.pos[2];
    const dist = Math.hypot(dx, dy, dz) || 0.001;
    const stop = 11;
    let mx = 0, my = 0, mz = 0;
    b.think -= dt;
    if (dist > stop + 2 && segmentInsideCells(b.pos, rp, this.cells, 0.28)) {
      mx = dx / dist; my = dy / dist; mz = dz / dist;
      b.path = []; b.pathIdx = 0; b.think = Math.max(b.think, 0.2);
    } else {
      if (b.think <= 0 || b.pathIdx >= b.path.length) {
        b.think = 0.7 + this.rng() * 0.55;
        const fromId = cellAtPoint(b.pos, this.cells).id;
        const toId = cellAtPoint(rp, this.cells).id;
        const cp = findCellPath(this.nav, fromId, toId);
        b.path = cellPathToWaypoints(this.nav, cp, rp).slice(0, 9);
        b.pathIdx = 0;
      }
      let moved = false;
      while (b.pathIdx < b.path.length) {
        const wp = b.path[b.pathIdx];
        const wx = wp[0] - b.pos[0], wy = wp[1] - b.pos[1], wz = wp[2] - b.pos[2];
        const wd = Math.hypot(wx, wy, wz);
        if (wd < 2.7) { b.pathIdx++; continue; }
        mx = wx / wd; my = wy / wd; mz = wz / wd; moved = true; break;
      }
      if (!moved) { mx = dx / dist; my = dy / dist; mz = dz / dist; }
    }
    if (dist > stop) {
      const step = b.speed * dt * (dist > stop + 4 ? 1 : Math.max(0.25, (dist - stop) / 4));
      this.moveBot(b, mx * step, my * step, mz * step);
    }
    quatLookAt(b.pos, rp, b.quat);
  }

  moveBot(b, sx, sy, sz) {
    const p = b.pos;
    if (insideBoxes(this.boxes, p[0] + sx, p[1], p[2])) p[0] += sx;
    else if (b.path.length) b.think = 0;
    if (insideBoxes(this.boxes, p[0], p[1] + sy, p[2])) p[1] += sy;
    if (insideBoxes(this.boxes, p[0], p[1], p[2] + sz)) p[2] += sz;
  }

  fireBot(b, bt, tp, dist, spreadOverride = null) {
    const ox = b.pos[0], oy = b.pos[1], oz = b.pos[2];
    let dx = tp[0] - ox, dy = tp[1] - oy, dz = tp[2] - oz;
    const inv = 1 / (Math.hypot(dx, dy, dz) || 1);
    dx *= inv; dy *= inv; dz *= inv;
    let rx = dz, rz = -dx; const rl = Math.hypot(rx, rz);
    if (rl > 1e-4) { rx /= rl; rz /= rl; } else { rx = 1; rz = 0; }
    const spread = spreadOverride ?? bt.spread;
    const offsets = spread >= 8 ? [-4, -3, -2, -1, 0, 1, 2, 3, 4]
      : spread >= 6 ? [-3, -2, -1, 0, 1, 2, 3]
        : spread >= 5 ? [-2, -1, 0, 1, 2]
          : spread === 4 ? [-1.5, -0.5, 0.5, 1.5]
            : spread === 3 ? [-1, 0, 1] : spread === 2 ? [-1, 1] : [0];
    const speed = bt.shotSpeed;
    const pve = isPveMode(this.world.mode);
    const modeDmg = pve ? 1 : 0.82;
    const crewDmg = pve ? (this.world.crewScale?.robotDmg || 1) : 1;
    const dmg = Math.round(bt.dmg * this.diff.dmg * modeDmg * crewDmg * 10) / 10;
    const style = SHOT_STYLE[b.kind] ?? 0;
    for (const off of offsets) {
      const ang = off * 0.075;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      let sx = dx * ca + rx * sa, sz = dz * ca + rz * sa;
      let sy = dy + off * 0.018;
      const l = Math.hypot(sx, sy, sz) || 1; sx /= l; sy /= l; sz /= l;
      const mz = b.radius * 0.75;
      this.newEnemyShots.push([
        r2(ox + dx * mz + rx * off * 0.5), r2(oy + dy * mz), r2(oz + dz * mz + rz * off * 0.5),
        r3(sx), r3(sy), r3(sz), dmg, speed, style,
      ]);
    }
    // Seeder: every third shot also lays two slow drifting orbs (style 5) to either side.
    if (bt.minelayer) {
      b.mineTick = (b.mineTick || 0) + 1;
      if (b.mineTick % 3 === 0) {
        const mz = b.radius * 0.75;
        const orbDmg = r1(dmg * 0.6);
        for (const side of [-1, 1]) {
          const ang = side * 0.6;
          const ca = Math.cos(ang), sa = Math.sin(ang);
          let mx = dx * ca + dz * sa, my = dy * 0.4, mzz = -dx * sa + dz * ca;
          const ml = Math.hypot(mx, my, mzz) || 1; mx /= ml; my /= ml; mzz /= ml;
          this.newEnemyShots.push([
            r2(ox + dx * mz), r2(oy + dy * mz), r2(oz + dz * mz),
            r3(mx), r3(my), r3(mzz), orbDmg, 10, 5,
          ]);
        }
      }
    }
    if (this.newEnemyShots.length > 120) this.newEnemyShots.splice(0, this.newEnemyShots.length - 120);
  }
}
