// Shared rules for the epic expansion: ship ultimates, weapon evolutions, the finisher cam,
// Leviathan Raid, Core Heist, Sudden Death, mine events, destructible props, the weekly
// community raid and adaptive music. Pure data and helpers only: no three.js, DOM or imports.

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function hashSeed(text) {
  const s = String(text || '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rngFrom(seed) {
  let a = (Number(seed) || 1) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Ship ultimates: one charged ability per ship class, fired with the ultimate key.
// ---------------------------------------------------------------------------
export const ULTIMATES = {
  scout: {
    id: 'dash', name: 'Phase Dash', keyHint: 'B',
    desc: 'Blink forward through danger and ignore damage for a moment.',
    chargeMax: 100, dist: 22, invulnMs: 1200,
  },
  vanguard: {
    id: 'aegis', name: 'Aegis Dome', keyHint: 'B',
    desc: 'A dome absorbs damage for you and nearby allies.',
    chargeMax: 100, radius: 26, durationMs: 6000, absorb: 80,
  },
  juggernaut: {
    id: 'quake', name: 'Quake Slam', keyHint: 'B',
    desc: 'A shockwave blasts robots and ships around you.',
    chargeMax: 100, radius: 24, dmg: 70, knockback: 30,
  },
};
export const ULT_CHARGE_PER_DAMAGE = 0.45;
export const ULT_CHARGE_PER_KILL = 18;
export function ultimateFor(shipClass) { return ULTIMATES[shipClass] || ULTIMATES.vanguard; }
export function ultChargeForDamage(dmg) {
  const n = Number(dmg);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n * ULT_CHARGE_PER_DAMAGE;
}
export function ultChargeForKill() { return ULT_CHARGE_PER_KILL; }
export function ultChargeAdd(charge, gain, max = 100) {
  const cur = Number.isFinite(Number(charge)) ? Number(charge) : 0;
  const g = Number.isFinite(Number(gain)) ? Number(gain) : 0;
  const top = Number.isFinite(Number(max)) && Number(max) > 0 ? Number(max) : 100;
  return clamp(cur + g, 0, top);
}
export function isUltReady(charge, max = 100) { return (Number(charge) || 0) >= max; }

// ---------------------------------------------------------------------------
// Weapon evolutions: a weapon that reaches level 5 evolves for the rest of the run.
// tuning keys: multipliers for dmg/rate/speed/life/radius/splash, additive splashAdd,
// absolute overrides for pierce/shots/spread/volley, and a projectile color.
// ---------------------------------------------------------------------------
export const EVOLUTION_LEVEL = 5;
export const EVOLUTIONS = {
  pulse: {
    name: 'Twin Storm', desc: 'Two bolts per shot with a faster cycle.',
    tuning: { dmg: 1.1, rate: 1.15, shots: 2, spread: 0.045, color: 0x9dfcff },
  },
  spread: {
    name: 'Nova Fan', desc: 'A five-shot fan with a wider arc.',
    tuning: { dmg: 1.08, rate: 1.15, shots: 5, spread: 0.17, splashAdd: 2.0, color: 0xffc24d },
  },
  plasma: {
    name: 'Solar Flare', desc: 'A larger blast that hits harder and reaches further.',
    tuning: { dmg: 1.2, rate: 1.1, speed: 1.15, splash: 1.45, radius: 1.25, color: 0xffb23f },
  },
  railgun: {
    name: 'Nova Lance', desc: 'A lance that pierces five targets.',
    tuning: { dmg: 1.25, rate: 1.08, pierce: 5, life: 1.15, radius: 1.25, color: 0xd7a8ff },
  },
  concussion: {
    name: 'Siege Breaker', desc: 'A heavier warhead with a wider blast.',
    tuning: { dmg: 1.2, rate: 1.1, splash: 1.35, radius: 1.2, color: 0xffd166 },
  },
  seeker: {
    name: 'Hunter Swarm', desc: 'Fires two seekers per shot.',
    tuning: { dmg: 1.12, volley: 2, speed: 1.1, color: 0xff8ad1 },
  },
  mine: {
    name: 'Nova Mine', desc: 'A bigger mine with a larger blast.',
    tuning: { dmg: 1.2, splash: 1.4, radius: 1.25, color: 0xff9f43 },
  },
  swarm: {
    name: 'Hive Storm', desc: 'Four homing bolts per volley.',
    tuning: { dmg: 1.1, shots: 4, spread: 0.17, color: 0xffd6f2 },
  },
};
export const EVOLUTION_IDS = Object.keys(EVOLUTIONS);
export function evolutionFor(weaponId) { return EVOLUTIONS[weaponId] || null; }
export function isEvolvedWeapon(level) { return (Number(level) || 0) >= EVOLUTION_LEVEL; }
export function evolvedWeapon(baseSpec, weaponId, level) {
  const base = baseSpec && typeof baseSpec === 'object' ? baseSpec : {};
  const evo = evolutionFor(weaponId);
  if (!isEvolvedWeapon(level) || !evo) return { ...base, evolved: false };
  const t = evo.tuning || {};
  return {
    ...base,
    dmg: (Number(base.dmg) || 0) * (t.dmg ?? 1),
    rate: (Number(base.rate) || 0) * (t.rate ?? 1),
    speed: (Number(base.speed) || 0) * (t.speed ?? 1),
    life: (Number(base.life) || 0) * (t.life ?? 1),
    radius: (Number(base.radius) || 0) * (t.radius ?? 1),
    splash: (Number(base.splash) || 0) * (t.splash ?? 1) + (t.splashAdd ?? 0),
    pierce: t.pierce ?? base.pierce,
    shots: t.shots ?? base.shots,
    spread: t.spread ?? base.spread,
    volley: t.volley ?? base.volley,
    color: t.color ?? base.color,
    evolved: true,
    evoName: evo.name,
    evoDesc: evo.desc,
  };
}
export function weaponDisplayName(baseName, weaponId, level) {
  const evo = evolutionFor(weaponId);
  if (isEvolvedWeapon(level) && evo) return evo.name;
  return baseName;
}

// ---------------------------------------------------------------------------
// Finisher cam: short slow motion on the deciding blow.
// ---------------------------------------------------------------------------
export const FINISHER = { slowScale: 0.3, durationMs: 1500, fovKick: -9 };

// ---------------------------------------------------------------------------
// Leviathan Raid: break the relays, kill the Leviathan, escape the meltdown.
// ---------------------------------------------------------------------------
export const RAID = {
  modeId: 'raid', name: 'Leviathan Raid', relays: 2, escapeSeconds: 90,
  xpComplete: 130, xpFailed: 25, scoreBonus: 2000,
  stages: [
    { id: 'breach', name: 'Breach', desc: 'Break the shield relays to wake the Leviathan.' },
    { id: 'kill', name: 'Kill the Leviathan', desc: 'Bring down the Leviathan and its escorts.' },
    { id: 'escape', name: 'Escape', desc: 'Reach the landing bay before the mine blows.' },
  ],
};
export const LEVIATHAN = {
  kind: 'leviathan', name: 'Leviathan', baseHp: 2600, hpPerCrew: 450, radius: 8.2, speed: 5.6,
  fireRate: 1.05, dmg: 20, shotSpeed: 50, spread: 6, score: 5000, preferred: 36, strafe: 0.5,
  scale: 2.6, eyeColor: 0xff4d2e,
  phases: [
    { at: 0.67, label: 'PHASE II — FURNACE', fireRate: 1.25, speed: 1.12, spread: 7, adds: 2 },
    { at: 0.34, label: 'PHASE III — RAGING CORE', fireRate: 1.5, speed: 1.28, spread: 9, adds: 3 },
  ],
  adds: { escorts: 5, maxAlive: 6 },
};
export function isRaidMode(mode) { return mode === RAID.modeId; }
export function leviathanHp(crew = 1) {
  const n = clamp(Math.floor(Number(crew) || 1), 1, 8);
  return LEVIATHAN.baseHp + LEVIATHAN.hpPerCrew * (n - 1);
}

// ---------------------------------------------------------------------------
// Sudden Death: the last Survival wave wakes a Core Warden Prime boss.
// ---------------------------------------------------------------------------
export const SUDDEN_DEATH = { wave: 10, bossKind: 'warden', bossHpMult: 5, escorts: 4, label: 'SUDDEN DEATH' };

// ---------------------------------------------------------------------------
// Core Heist: break the relays, pull the core loose, carry it to the landing bay.
// ---------------------------------------------------------------------------
export const HEIST = {
  id: 'heist', name: 'Core Heist',
  pickupRadius: 7, carrySpeedMult: 0.84, breachSeconds: 45,
};
export function isHeistObjective(objective) { return objective === HEIST.id; }

// ---------------------------------------------------------------------------
// Mine events: timed hazards the host starts during PvE matches.
// ---------------------------------------------------------------------------
export const MINE_EVENTS = {
  blackout: {
    id: 'blackout', name: 'Blackout', desc: 'Mine lights are down. Emergency strobes on.',
    durationMs: 14000, botSpeed: 0.7, botRate: 0.75,
  },
  cavein: {
    id: 'cavein', name: 'Cave-in', desc: 'Rock bursts hammer the rooms. Keep moving.',
    durationMs: 10000, impacts: 4, impactGapMs: 2000, radius: 9, dmg: 20, botRadius: 12, botDmg: 30,
  },
  grav: {
    id: 'grav', name: 'Gravity Surge', desc: 'The mine pulls you upward. Watch your drift.',
    durationMs: 12000, upAccel: 7, speedMult: 1.12, dampingMult: 0.6,
  },
  lava: {
    id: 'lava', name: 'Lava Surge', desc: 'Plasma vents burn twice as hot.',
    durationMs: 12000, hazardMult: 2, radiusMult: 1.25,
  },
};
export const MINE_EVENT_IDS = ['blackout', 'cavein', 'grav', 'lava'];
export const MINE_EVENT_TIMING = { firstDelayMs: 45000, gapMinMs: 45000, gapMaxMs: 65000 };
export function mineEventById(id) { return MINE_EVENTS[id] || null; }
export function pickMineEvent(seed, index, prevId = '') {
  const pool = MINE_EVENT_IDS.filter((id) => id !== prevId);
  if (!pool.length) return 'blackout';
  const rng = rngFrom(hashSeed(`event|${seed}|${index}`));
  return pool[Math.floor(rng() * pool.length) % pool.length];
}
// Deterministic cave-in impact points around existing room centers.
export function caveInImpacts(cellCenters, seed, count = MINE_EVENTS.cavein.impacts) {
  const pts = (Array.isArray(cellCenters) ? cellCenters : [])
    .filter((c) => Array.isArray(c) && c.length >= 3 && c.slice(0, 3).every((n) => Number.isFinite(Number(n))))
    .map((c) => [Number(c[0]), Number(c[1]), Number(c[2])]);
  if (!pts.length) return [];
  const rng = rngFrom(hashSeed(`cavein|${seed}`));
  const order = pts.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  // An explicit 0 (or a negative count) means no impacts; only a missing/non-numeric count uses the default.
  const rawCount = count === null || count === undefined || count === '' ? NaN : Number(count);
  const n = Number.isFinite(rawCount) ? Math.max(0, Math.floor(rawCount)) : MINE_EVENTS.cavein.impacts;
  if (n === 0) return [];
  const out = [];
  for (let i = 0; i < n; i++) {
    const c = pts[order[i % pts.length]];
    out.push([c[0] + (rng() * 6 - 3), c[1] + (rng() * 2 - 1), c[2] + (rng() * 6 - 3)]);
  }
  return out;
}
// Flight tuning for the local ship while a mine event is active.
export function eventFlightTuning(eventId) {
  if (eventId === 'grav') {
    const e = MINE_EVENTS.grav;
    return { upAccel: e.upAccel, speedMult: e.speedMult, dampingMult: e.dampingMult };
  }
  return { upAccel: 0, speedMult: 1, dampingMult: 1 };
}
export function eventBotTuning(eventId) {
  if (eventId === 'blackout') return { speedMult: MINE_EVENTS.blackout.botSpeed, rateMult: MINE_EVENTS.blackout.botRate };
  return { speedMult: 1, rateMult: 1 };
}
export function eventHazardTuning(eventId) {
  if (eventId === 'lava') return { dmgMult: MINE_EVENTS.lava.hazardMult, radiusMult: MINE_EVENTS.lava.radiusMult };
  return { dmgMult: 1, radiusMult: 1 };
}

// ---------------------------------------------------------------------------
// Destructible props: fuel tanks explode, supply crates pay score.
// blastDmg hits robots (host), shipDmg hits ships (clients).
// ---------------------------------------------------------------------------
export const PROPS = {
  fuel: {
    id: 'fuel', name: 'Fuel Tank', hp: 35, radius: 2.2,
    blastRadius: 11, blastDmg: 55, shipDmg: 34, score: 50, color: 0xff8a3d,
  },
  crate: {
    id: 'crate', name: 'Supply Crate', hp: 25, radius: 1.8,
    blastRadius: 0, blastDmg: 0, shipDmg: 0, score: 150, color: 0xffd166,
  },
  count: 8, fuelShare: 0.625,
};
export const PROP_IDS = ['fuel', 'crate'];

// ---------------------------------------------------------------------------
// Weekly community raid: one shared boss HP pool for every pilot.
// ---------------------------------------------------------------------------
export const COMMUNITY_RAID = {
  bossName: 'World Eater', maxHp: 100000, rewardBadge: 'eater', rewardThreshold: 2500, topCount: 10,
};
export function communityRaidDamage(run = {}) {
  const r = run && typeof run === 'object' ? run : {};
  const score = clamp(Number(r.score) || 0, 0, 10000000);
  const kills = clamp(Number(r.kills) || 0, 0, 999);
  let dmg = score * 0.04 + kills * 20;
  if (r.escaped) dmg += 150;
  if (r.won) dmg += 150;
  if (r.mode === 'raid') dmg += 400;
  return Math.max(0, Math.min(3000, Math.round(dmg)));
}
export function communityRaidPct(hp, maxHp) {
  const max = Math.max(1, Number(maxHp) || 0);
  const cur = clamp(Number(hp) || 0, 0, max);
  return Math.round((1 - cur / max) * 100);
}

// ---------------------------------------------------------------------------
// Adaptive soundtrack: 0 calm, 1 combat, 2 critical.
// ---------------------------------------------------------------------------
export function musicIntensityFor(state = {}) {
  const s = state && typeof state === 'object' ? state : {};
  if (s.escapeActive || (Number(s.bossPhase) || 0) >= 2) return 2;
  if (s.botsNear || s.enemiesFiring || s.lowShield) return 1;
  return 0;
}
