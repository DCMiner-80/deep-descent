// Shared v3 feature rules: ship classes, loadouts, cosmetics, progression,
// challenges, objectives, hazards, run validation and chat safety.
// Imported by both the browser client and the Cloudflare Worker.
import { ESCAPE_SECONDS, MODIFIERS, REPLAY_MAX_CHARS } from './config.js';
import { RAID } from './epic.js';

// ---------------------------------------------------------------------------
// Ship classes and loadouts
// ---------------------------------------------------------------------------
export const SHIP_CLASSES = {
  scout: {
    id: 'scout', name: 'Scout', tag: 'FAST · LIGHT',
    desc: 'High speed and turn rate, lighter shield. Built for hit-and-run pilots.',
    speed: 1.18, accel: 1.22, turn: 1.16, shield: 0.8, damage: 0.95, scale: 0.92,
  },
  vanguard: {
    id: 'vanguard', name: 'Vanguard', tag: 'BALANCED',
    desc: 'Balanced hull, shield and handling. A reliable ship for every mission.',
    speed: 1, accel: 1, turn: 1, shield: 1, damage: 1, scale: 1,
  },
  juggernaut: {
    id: 'juggernaut', name: 'Juggernaut', tag: 'HEAVY',
    desc: 'Extra shield and cannon damage, slower engines and wider turns.',
    speed: 0.86, accel: 0.88, turn: 0.86, shield: 1.35, damage: 1.12, scale: 1.12,
  },
};
// Primaries are weapon indexes 0, 1, 2 and 5 (pulse, spread, plasma, railgun).
// Secondaries are weapon indexes 3, 4, 6 and 7 (concussion, seeker, mine, swarm).
export const LOADOUTS = {
  skirmisher: {
    id: 'skirmisher', name: 'Skirmisher', tag: 'PULSE + SPREAD + RAILGUN / CONCUSSION + MINE',
    desc: 'Fast-firing pulse laser, spreadfire and a railgun, with concussion missiles and proximity mines.',
    primaries: [0, 1, 5], secondaries: [3, 6],
  },
  breacher: {
    id: 'breacher', name: 'Breacher', tag: 'SPREAD + PLASMA / CONCUSSION + SWARM',
    desc: 'Heavy close-range firepower with concussion missiles and a swarm pod. No pulse laser.',
    primaries: [1, 2], secondaries: [3, 7],
  },
  lancer: {
    id: 'lancer', name: 'Lancer', tag: 'PULSE + PLASMA + RAILGUN / SEEKER + SWARM',
    desc: 'Precise pulse, plasma and railgun with homing seekers and a swarm pod.',
    primaries: [0, 2, 5], secondaries: [4, 7],
  },
};

// ---------------------------------------------------------------------------
// In-run upgrades, weapon levels and the optional intel objective
// ---------------------------------------------------------------------------
export const MAX_WEAPON_LEVEL = 5;
// Cumulative weapon damage needed for level 2, 3, 4 and 5. Level 1 starts at 0.
export const WEAPON_LEVEL_THRESHOLDS = [0, 140, 380, 760, 1300];
export const WEAPON_LEVEL_DAMAGE_STEP = 0.15;
export const WEAPON_LEVEL_RATE_STEP = 0.04;
export function weaponLevelForXp(xp) {
  const v = Math.max(0, Number(xp) || 0);
  let level = 1;
  for (let i = 1; i < WEAPON_LEVEL_THRESHOLDS.length; i++) if (v >= WEAPON_LEVEL_THRESHOLDS[i]) level = i + 1;
  return Math.min(MAX_WEAPON_LEVEL, level);
}
export function weaponLevelMult(level) {
  const l = Math.max(1, Math.min(MAX_WEAPON_LEVEL, Math.floor(Number(level) || 1)));
  return 1 + WEAPON_LEVEL_DAMAGE_STEP * (l - 1);
}
export function weaponRateMult(level) {
  const l = Math.max(1, Math.min(MAX_WEAPON_LEVEL, Math.floor(Number(level) || 1)));
  return 1 + WEAPON_LEVEL_RATE_STEP * (l - 1);
}

// Upgrade cards: pick one of three after a shield relay falls, every third survival wave,
// or every fourth PvP kill. Each card stacks up to its max.
export const UPGRADES = {
  damage: { id: 'damage', name: 'High-Yield Rounds', short: '+18% weapon damage', glyph: '✦', max: 4 },
  firerate: { id: 'firerate', name: 'Rapid Cyclers', short: '+12% fire rate', glyph: '⚡', max: 3 },
  shield: { id: 'shield', name: 'Hull Plating', short: '+25 max shield and restore 25', glyph: '⬢', max: 3 },
  regen: { id: 'regen', name: 'Shield Regen', short: 'Repair 3 shield per second out of combat', glyph: '✚', max: 3 },
  speed: { id: 'speed', name: 'Thruster Tune', short: '+10% flight speed', glyph: '▲', max: 3 },
  energy: { id: 'energy', name: 'Capacitor Bank', short: '-20% weapon energy cost', glyph: '◉', max: 3 },
  ammo: { id: 'ammo', name: 'Ordnance Rack', short: '+1 secondary ammo cap and refill', glyph: '▮', max: 3 },
  overclock: { id: 'overclock', name: 'Weapon Overclock', short: '+1 level to every weapon', glyph: '★', max: 4 },
};
export const UPGRADE_IDS = Object.keys(UPGRADES);
// Deterministic upgrade card offer: 3 distinct cards that are not maxed out yet.
export function rollUpgrades(seed, excluded = [], count = 3) {
  const skip = new Set(Array.isArray(excluded) ? excluded : []);
  const pool = UPGRADE_IDS.filter((id) => !skip.has(id));
  const rng = seededRandom(hashString(String(seed || 'upgrade')));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, Math.max(0, Math.min(count, pool.length)));
}

// Optional bonus objective: a hidden intel core in a side room. Picking it up awards score.
export const INTEL = { id: 'intel', name: 'Intel Core', score: 500, radius: 4.5 };
// ---------------------------------------------------------------------------
// Cosmetics and progression
// ---------------------------------------------------------------------------
export const COSMETICS = {
  skins: [
    { id: 'standard', name: 'Factory Steel', hull: '#27323f', dark: '#111820', unlockLevel: 1 },
    { id: 'ember', name: 'Ember Patrol', hull: '#3d2a22', dark: '#1d110d', unlockLevel: 2 },
    { id: 'glacier', name: 'Glacier Run', hull: '#23394a', dark: '#0e1b26', unlockLevel: 3 },
    { id: 'violet', name: 'Void Violet', hull: '#31264a', dark: '#150f24', unlockLevel: 4 },
    { id: 'gilded', name: 'Gilded Mine', hull: '#463a20', dark: '#20190b', unlockLevel: 5 },
    { id: 'obsidian', name: 'Obsidian Ace', hull: '#15171d', dark: '#06070a', unlockLevel: 7 },
    // Mine Night reward: granted by finishing a run inside the Saturday window, not by level.
    { id: 'minenight', name: 'Mine Night', hull: '#2b2350', dark: '#110c26', unlockLevel: 9999, special: 'mineNight' },
  ],
  trails: [
    { id: 'ion', name: 'Ion Blue', color: '#7fe6ff', unlockLevel: 1 },
    { id: 'solar', name: 'Solar Flare', color: '#ffb347', unlockLevel: 3 },
    { id: 'toxic', name: 'Toxic Lime', color: '#8dff6a', unlockLevel: 5 },
    { id: 'nova', name: 'Nova Pink', color: '#ff6ac8', unlockLevel: 8 },
  ],
  badges: [
    { id: 'rookie', name: 'Rookie', glyph: '◆', unlockLevel: 1 },
    { id: 'ace', name: 'Ace', glyph: '✦', unlockLevel: 2 },
    { id: 'veteran', name: 'Veteran', glyph: '★', unlockLevel: 4 },
    { id: 'elite', name: 'Elite', glyph: '✹', unlockLevel: 6 },
    { id: 'legend', name: 'Legend', glyph: '♛', unlockLevel: 10 },
    // Community raid reward: granted through cosmetic_grants for weekly World Eater damage.
    { id: 'eater', name: 'World Eater', glyph: '☠', unlockLevel: 9999, special: 'communityRaid' },
  ],
  decals: [
    { id: 'none', name: 'Clean Hull', glyph: '', unlockLevel: 1 },
    { id: 'stripe', name: 'Wing Stripe', glyph: '〓', unlockLevel: 2 },
    { id: 'chevron', name: 'Chevron', glyph: '︽', unlockLevel: 4 },
    { id: 'skull', name: 'Skull Mark', glyph: '☠', unlockLevel: 6 },
    { id: 'crown', name: 'Crown Mark', glyph: '♕', unlockLevel: 9 },
  ],
};
export const COSMETIC_KINDS = ['skins', 'trails', 'badges', 'decals'];
export const DEFAULT_COSMETICS = { skin: 'standard', trail: 'ion', badge: 'rookie', decal: 'none' };
const COSMETIC_FIELDS = { skins: 'skin', trails: 'trail', badges: 'badge', decals: 'decal' };

export function xpToReachLevel(level) {
  const n = Math.max(1, Math.floor(Number(level) || 1));
  return 250 * (n - 1) * n; // level 2 at 500 xp, level 3 at 1500, level 4 at 3000 ...
}
export const MAX_LEVEL = 50;
const LEVEL_TITLES = ['ROOKIE', 'ROOKIE', 'PILOT', 'ACE', 'VETERAN', 'ELITE', 'ELITE', 'MASTER', 'MASTER', 'LEGEND'];

export function levelFromXp(xp) {
  const value = Math.max(0, Math.floor(Number(xp) || 0));
  let level = 1;
  while (level < MAX_LEVEL && value >= xpToReachLevel(level + 1)) level++;
  return level;
}
export function levelTitle(level) {
  const l = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(level) || 1)));
  return LEVEL_TITLES[Math.min(LEVEL_TITLES.length - 1, l - 1)];
}
export function xpProgress(xp) {
  const value = Math.max(0, Math.floor(Number(xp) || 0));
  const level = levelFromXp(value);
  const base = xpToReachLevel(level);
  const next = level >= MAX_LEVEL ? base : xpToReachLevel(level + 1);
  const span = Math.max(1, next - base);
  const into = level >= MAX_LEVEL ? 0 : clampNum(value - base, 0, span);
  return {
    xp: value, level, title: levelTitle(level), into, need: level >= MAX_LEVEL ? 0 : span,
    nextAt: level >= MAX_LEVEL ? base : next, pct: level >= MAX_LEVEL ? 100 : Math.round((into / span) * 100),
  };
}

export function unlockedCosmetics(level, bonus = []) {
  const l = Math.max(1, Math.floor(Number(level) || 1));
  const extra = new Set(Array.isArray(bonus) ? bonus.map(String) : []);
  const out = {};
  for (const kind of COSMETIC_KINDS) {
    out[fieldName(kind)] = COSMETICS[kind].filter((c) => c.unlockLevel <= l || extra.has(c.id)).map((c) => c.id);
  }
  return out;
}

function fieldName(kind) { return COSMETIC_FIELDS[kind]; }

export function cosmeticById(kind, id) {
  const list = COSMETICS[kind] || [];
  return list.find((c) => c.id === id) || list[0] || null;
}

// Resolve any selection to valid ids. Locked items fall back to the default pick.
// bonus lists cosmetic ids granted outside the level path (for example the Mine Night skin).
export function resolveSelection(selection = {}, level = MAX_LEVEL, bonus = []) {
  const l = Math.max(1, Math.floor(Number(level) || 1));
  const extra = new Set(Array.isArray(bonus) ? bonus.map(String) : []);
  const out = {};
  for (const kind of COSMETIC_KINDS) {
    const field = fieldName(kind);
    const def = cosmeticById(kind, DEFAULT_COSMETICS[field]);
    const pick = (COSMETICS[kind] || []).find((c) => c.id === selection[field] && (c.unlockLevel <= l || extra.has(c.id)));
    out[field] = (pick || def || {}).id || DEFAULT_COSMETICS[field];
  }
  const ship = SHIP_CLASSES[selection.shipClass] || SHIP_CLASSES.vanguard;
  out.shipClass = ship.id;
  const lo = LOADOUTS[selection.loadout] || LOADOUTS.skirmisher;
  out.loadout = lo.id;
  out.level = l;
  return out;
}

// XP for one logged run. Deliberately generous but bounded.
export function runXp(run = {}) {
  const mode = ['coop', 'anarchy', 'team', 'survival', 'raid'].includes(run.mode) ? run.mode : 'coop';
  const diff = ['cadet', 'pilot', 'ace'].includes(run.difficulty) ? run.difficulty : 'pilot';
  const diffMult = { cadet: 0.85, pilot: 1, ace: 1.25 }[diff];
  const score = clampNum(Number(run.score) || 0, 0, 1e7);
  const kills = clampNum(Number(run.kills) || 0, 0, 999);
  const escaped = !!run.escaped;
  const won = !!run.won;
  let xp = 40 + score / 25 + kills * 8 + (escaped ? 60 : 0) + (won ? 50 : 0);
  if (mode === 'coop') xp += run.outcome === 'complete' ? 80 : 20;
  else if (mode === 'raid') xp += run.outcome === 'complete' ? RAID.xpComplete : RAID.xpFailed;
  else if (mode === 'survival') xp += run.outcome === 'complete' ? 100 : 25;
  else if (won) xp += 40;
  if (Number(run.duration) > 0) xp += Math.min(40, Math.floor(Number(run.duration) / 15));
  xp = Math.round(xp * diffMult);
  return Math.max(0, Math.min(2500, xp));
}

export function newUnlocks(levelBefore, levelAfter) {
  const a = Math.max(1, Math.floor(Number(levelBefore) || 1));
  const b = Math.max(a, Math.floor(Number(levelAfter) || a));
  const out = [];
  for (const kind of COSMETIC_KINDS) {
    for (const c of COSMETICS[kind]) {
      if (c.unlockLevel > a && c.unlockLevel <= b) out.push({ kind: fieldName(kind), id: c.id, name: c.name, glyph: c.glyph || '' });
    }
  }
  return out;
}

// Full profile view from a users row and optional live stats row.
// bonus lists cosmetic ids granted outside the level path (for example the Mine Night skin).
export function profileFromRow(row = {}, bonus = []) {
  const extra = Array.isArray(bonus) ? bonus.map(String) : [];
  const valid = resolveSelection({
    shipClass: row.ship_class, loadout: row.loadout, skin: row.skin, trail: row.trail, badge: row.badge, decal: row.decal,
  }, levelFromXp(row.xp || 0), extra);
  const prog = xpProgress(row.xp || 0);
  return {
    ...prog,
    shipClass: valid.shipClass,
    loadout: valid.loadout,
    cosmetics: { skin: valid.skin, trail: valid.trail, badge: valid.badge, decal: valid.decal },
    unlocked: unlockedCosmetics(prog.level, extra),
  };
}

// ---------------------------------------------------------------------------
// Objectives, hazards and boss
// ---------------------------------------------------------------------------
export const OBJECTIVES = {
  core: {
    id: 'core', name: 'Core Run', tag: 'CLASSIC',
    desc: 'Break the shield relays, destroy the reactor core, then extract before meltdown.',
  },
  blackbox: {
    id: 'blackbox', name: 'Black Box', tag: 'RECOVERY',
    desc: 'Recover the black box data core first. The reactor stays sealed until the box is aboard.',
  },
  drill: {
    id: 'drill', name: 'Hold the Drill', tag: 'DEFENSE',
    desc: 'Guard the mining drill while it cores the reactor. The reactor is sealed until the drill finishes.',
  },
  heist: {
    id: 'heist', name: 'Core Heist', tag: 'EXTRACTION',
    desc: 'Break the relays, pull the reactor core loose and carry it to the landing bay.',
  },
};
export const OBJECTIVE_IDS = Object.keys(OBJECTIVES);
export const DRILL_SECONDS = 42;
export const BLACKBOX_RADIUS = 5.5;

export const HAZARD_TYPES = {
  plasma: { id: 'plasma', name: 'Plasma Vent', radius: 5.4, dps: 15, color: '#ff7a3d', hex: 0xff7a3d },
  cryo: { id: 'cryo', name: 'Cryo Leak', radius: 5.8, dps: 7, slow: 0.55, color: '#6fdcff', hex: 0x6fdcff },
  shock: { id: 'shock', name: 'Shock Field', radius: 4.8, dps: 11, color: '#c58cff', hex: 0xc58cff },
};

export const BOSS = {
  kind: 'warden', name: 'Core Warden Prime', hpMult: 4.4, radius: 4.4, speedMult: 0.82, score: 1500,
  phases: [
    { at: 0.67, label: 'PHASE II — OVERCLOCKED', fireRate: 1.25, speed: 1.12, spread: 4 },
    { at: 0.34, label: 'PHASE III — MELTDOWN', fireRate: 1.55, speed: 1.3, spread: 5 },
  ],
};

// ---------------------------------------------------------------------------
// Challenges (deterministic UTC daily + weekly pool)
// ---------------------------------------------------------------------------
const DAILY_POOL = [
  { metric: 'missions', title: 'Sortie', desc: 'Play {target} missions', targets: [2, 3] },
  { metric: 'escapes', title: 'Extraction', desc: 'Escape from {target} mine runs', targets: [1, 2] },
  { metric: 'kills', title: 'Clean Sweep', desc: 'Score {target} kills', targets: [12, 18] },
  { metric: 'score', title: 'High Score', desc: 'Earn {target} total score', targets: [1800, 2600] },
  { metric: 'quick_escape', title: 'Quick Exit', desc: 'Escape a mine in under {bound} seconds', targets: [1], bounds: [240, 210] },
  { metric: 'wins', title: 'Victory Run', desc: 'Win {target} mission or arena match', targets: [1, 2] },
];
const WEEKLY_POOL = [
  { metric: 'missions', title: 'Full Rotation', desc: 'Play {target} missions this week', targets: [8, 10] },
  { metric: 'escapes', title: 'Mine Clearer', desc: 'Escape from {target} mine runs this week', targets: [4, 5] },
  { metric: 'kills', title: 'Ace Pilot', desc: 'Score {target} kills this week', targets: [45, 60] },
  { metric: 'score', title: 'Sector Legend', desc: 'Earn {target} total score this week', targets: [7000, 9000] },
  { metric: 'wins', title: 'Champion', desc: 'Win {target} matches this week', targets: [3, 4] },
  { metric: 'quick_escape', title: 'Speed Runner', desc: 'Escape {target} mines in under {bound} seconds', targets: [2], bounds: [210, 200] },
];

function clampNum(v, a, b) { return Math.max(a, Math.min(b, v)); }
function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function utcDayKey(now = Date.now()) { return new Date(now).toISOString().slice(0, 10); }
export function utcWeekKey(now = Date.now()) {
  const d = new Date(now);
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - dow);
  const year = day.getUTCFullYear();
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil((((day - yearStart) / 86400000) + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}
function utcDayBounds(now = Date.now()) {
  const d = new Date(now);
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return { start, end: start + 86400000 };
}
function utcWeekBounds(now = Date.now()) {
  const d = new Date(now);
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = day.getUTCDay() || 7;
  const start = day.getTime() - (dow - 1) * 86400000;
  return { start, end: start + 7 * 86400000 };
}

function pickChallenges(pool, seed, scope, key) {
  const rng = seededRandom(seed);
  const order = pool.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const out = [];
  for (const idx of order.slice(0, 3)) {
    const p = pool[idx];
    const tIdx = Math.floor(rng() * p.targets.length);
    const target = p.targets[tIdx];
    const ch = { id: `${scope}-${key}-${p.metric}`, scope, metric: p.metric, title: p.title, target };
    if (p.bounds) {
      ch.bound = p.bounds[Math.min(tIdx, p.bounds.length - 1)];
      ch.desc = p.desc.replace('{target}', String(target)).replace('{bound}', String(ch.bound));
    } else {
      ch.desc = p.desc.replace('{target}', String(target));
    }
    out.push(ch);
  }
  return out;
}

export function getChallenges(now = Date.now()) {
  const dayKey = utcDayKey(now), weekKey = utcWeekKey(now);
  const day = utcDayBounds(now), week = utcWeekBounds(now);
  return {
    dayKey, weekKey,
    daily: pickChallenges(DAILY_POOL, hashString('daily|' + dayKey), 'daily', dayKey),
    weekly: pickChallenges(WEEKLY_POOL, hashString('weekly|' + weekKey), 'weekly', weekKey),
    dailyStart: day.start, dailyEnd: day.end, weeklyStart: week.start, weeklyEnd: week.end,
  };
}

// Aggregate one run into challenge metrics. `runs` items: { escaped, kills, score, won, duration }.
export function challengeProgress(challenge, runs = []) {
  const metric = challenge.metric;
  let value = 0;
  for (const r of runs) {
    if (!r) continue;
    if (metric === 'missions') value += 1;
    else if (metric === 'escapes') value += r.escaped ? 1 : 0;
    else if (metric === 'kills') value += Number(r.kills) || 0;
    else if (metric === 'score') value += Number(r.score) || 0;
    else if (metric === 'wins') value += r.won ? 1 : 0;
    else if (metric === 'quick_escape') value += r.escaped && Number(r.duration) <= (challenge.bound || 240) ? 1 : 0;
  }
  const target = Math.max(1, Number(challenge.target) || 1);
  return { value, target, progress: Math.min(value, target), done: value >= target, pct: Math.min(100, Math.round((value / target) * 100)) };
}

// ---------------------------------------------------------------------------
// Run result validation (server-side anti-cheat sanity gate)
// ---------------------------------------------------------------------------
// Runs logged without a verified replay earn at most this much XP.
export const UNVERIFIED_RUN_XP_CAP = 300;

// Upper bounds on what a single pilot's row can plausibly claim in a run of this length.
export function plausibilityCaps(mode, duration) {
  const d = Math.max(0, Number(duration) || 0);
  const kills = mode === 'survival' ? Math.max(8, Math.ceil(d) + 5) : Math.max(6, Math.ceil(d * 0.5) + 3);
  return { kills, score: 8000 + d * 200 + kills * 800 };
}

export function validateRunResult(input = {}, context = {}) {
  const mode = String(input.mode || context.mode || '');
  const outcome = String(input.outcome || '');
  if (!['coop', 'anarchy', 'team', 'survival', 'raid'].includes(mode)) return { ok: false, reason: 'bad_mode' };
  const allowed = mode === 'coop' || mode === 'survival' || mode === 'raid' ? ['complete', 'failed'] : ['anarchy'];
  if (!allowed.includes(outcome)) return { ok: false, reason: 'bad_outcome' };
  const duration = Number(input.duration);
  if (!Number.isFinite(duration) || duration < 0 || duration > 7200) return { ok: false, reason: 'bad_duration' };
  const elapsed = Number(context.elapsedSec);
  if (Number.isFinite(elapsed)) {
    if (duration > Math.max(5, elapsed) + 60) return { ok: false, reason: 'duration_exceeds_match_clock' };
  }
  const players = Array.isArray(input.players) ? input.players : [];
  if (!players.length) return { ok: false, reason: 'no_players' };
  if (players.length > 8) return { ok: false, reason: 'too_many_players' };
  const killLimit = clampNum(Math.floor(Number(context.killLimit ?? input.killLimit) || 15), 3, 30);
  const roundMinutes = clampNum(Math.floor(Number(context.roundMinutes ?? 0) || 0), 0, 30);
  const timerLikelyExpired = roundMinutes > 0 && duration >= roundMinutes * 60 - 8;
  let totalKills = 0;
  let totalDeaths = 0;
  const killsPerPlayerCap = mode === 'survival'
    ? Math.max(8, Math.ceil(duration) + 5)
    : Math.max(6, Math.ceil(duration * 0.5) + 3);
  for (const p of players) {
    const kills = Math.floor(Number(p?.kills) || 0);
    const deaths = Math.floor(Number(p?.deaths) || 0);
    const score = Math.floor(Number(p?.score) || 0);
    if (kills < 0 || deaths < 0 || score < 0) return { ok: false, reason: 'negative_stat' };
    if (kills > killsPerPlayerCap) return { ok: false, reason: 'impossible_kills' };
    if (score > 8000 + duration * 200 + kills * 800) return { ok: false, reason: 'impossible_score' };
    totalKills += kills;
    totalDeaths += deaths;
  }
  if (totalKills > Math.max(12, Math.ceil(duration * 1.2) + 8)) return { ok: false, reason: 'impossible_total_kills' };
  // PvP cross-check: every pilot kill comes from a pilot death in the same match.
  // Deaths can be higher (hazards, crashes), but kills can never be higher than deaths.
  if (mode !== 'coop' && mode !== 'survival' && mode !== 'raid' && totalKills > totalDeaths) return { ok: false, reason: 'kills_exceed_deaths' };
  // Raid runs follow the Mine Run escape rules: break the relays, kill the Leviathan, escape.
  if (mode === 'coop' || mode === 'raid') {
    const escaped = players.filter((p) => p?.escaped).length;
    if (outcome === 'complete' && escaped < 1) return { ok: false, reason: 'complete_without_escape' };
    if (outcome === 'complete' && duration < 8) return { ok: false, reason: 'too_fast_to_escape' };
    if (outcome === 'failed' && escaped >= players.length && duration < 5) return { ok: false, reason: 'bad_outcome' };
    return { ok: true, escaped, totalKills };
  }
  // Survival: winning means clearing all waves. No pilot has to escape.
  if (mode === 'survival') {
    if (outcome === 'complete' && duration < 20) return { ok: false, reason: 'too_fast_to_escape' };
    return { ok: true, escaped: 0, totalKills };
  }
  if (mode === 'anarchy') {
    const winner = String(input.winner || '');
    const win = players.find((p) => p?.pid && p.pid === winner) || null;
    if (!win) return { ok: false, reason: 'missing_winner' };
    const winKills = Math.floor(Number(win.kills) || 0);
    const validFinish = winKills >= killLimit || timerLikelyExpired;
    if (!validFinish) return { ok: false, reason: 'winner_below_kill_limit' };
    return { ok: true, totalKills };
  }
  // team anarchy
  const winnerTeam = Number(input.winnerTeam);
  if (winnerTeam !== 0 && winnerTeam !== 1) return { ok: false, reason: 'missing_winner_team' };
  const teamKills = players.filter((p) => (Number(p?.team) === 1 ? 1 : 0) === winnerTeam).reduce((s, p) => s + Math.max(0, Math.floor(Number(p?.kills) || 0)), 0);
  if (teamKills < killLimit && !timerLikelyExpired) return { ok: false, reason: 'winner_below_kill_limit' };
  return { ok: true, totalKills, winnerTeam };
}

// ---------------------------------------------------------------------------
// Chat safety
// ---------------------------------------------------------------------------
const BLOCKED_WORDS = ['fuck', 'shit', 'bitch', 'asshole', 'cunt', 'dick', 'slut', 'whore', 'nigger', 'faggot', 'retard', 'motherfucker', 'bullshit'];
const BLOCKED_RE = new RegExp(`\\b(${BLOCKED_WORDS.join('|')})\\b`, 'gi');

export function cleanChat(value, max = 140) {
  const text = String(value || '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .replace(BLOCKED_RE, (m) => '*'.repeat(m.length));
  return text;
}

// ---------------------------------------------------------------------------
// Rebindable actions
// ---------------------------------------------------------------------------
export const KEY_ACTIONS = [
  { id: 'forward', label: 'Thrust forward', def: 'KeyW' },
  { id: 'back', label: 'Thrust reverse', def: 'KeyS' },
  { id: 'strafeLeft', label: 'Strafe left', def: 'KeyA' },
  { id: 'strafeRight', label: 'Strafe right', def: 'KeyD' },
  { id: 'up', label: 'Ascend', def: 'Space' },
  { id: 'down', label: 'Descend', def: 'KeyC' },
  { id: 'rollLeft', label: 'Roll left', def: 'KeyQ' },
  { id: 'rollRight', label: 'Roll right', def: 'KeyE' },
  { id: 'boosting', label: 'Afterburner', def: 'ShiftLeft' },
  { id: 'flare', label: 'Deploy flare', def: 'KeyF' },
  { id: 'primary', label: 'Fire primary', def: 'Mouse0' },
  { id: 'secondary', label: 'Fire secondary', def: 'Mouse2' },
  { id: 'nextWeapon', label: 'Cycle secondary weapon', def: 'KeyX' },
  { id: 'map', label: 'Tactical map', def: 'KeyM' },
  { id: 'mapHold', label: 'Hold map', def: 'Tab' },
  { id: 'revive', label: 'Revive ally', def: 'KeyR' },
  { id: 'ping', label: 'Ping location', def: 'KeyV' },
  { id: 'ultimate', label: 'Ship ultimate', def: 'KeyB' },
  { id: 'chat', label: 'Open chat', def: 'Enter' },
];
export const KEY_ACTION_IDS = KEY_ACTIONS.map((a) => a.id);
export const DEFAULT_KEYBINDS = Object.fromEntries(KEY_ACTIONS.map((a) => [a.id, a.def]));

const KEY_CODE_RE = /^(Key[A-Z]|Digit[0-9]|F[0-9]{1,2}|Arrow(Up|Down|Left|Right)|Shift(Left|Right)|Control(Left|Right)|Alt(Left|Right)|Space|Enter|Tab|Backspace|CapsLock|Comma|Period|Slash|Semicolon|Quote|BracketLeft|BracketRight|Backslash|Minus|Equal|Backquote|Mouse[0-2])$/;
export function isKeyCode(code) { return KEY_CODE_RE.test(String(code || '')); }

export function normalizeKeybinds(raw) {
  const out = { ...DEFAULT_KEYBINDS };
  if (raw && typeof raw === 'object') {
    for (const id of KEY_ACTION_IDS) {
      if (isKeyCode(raw[id])) out[id] = raw[id];
    }
  }
  return out;
}

export function keyLabel(code) {
  const s = String(code || '');
  if (s === 'Mouse0') return 'LMB';
  if (s === 'Mouse1') return 'MMB';
  if (s === 'Mouse2') return 'RMB';
  if (s === 'ShiftLeft') return 'L-Shift';
  if (s === 'ShiftRight') return 'R-Shift';
  if (s === 'ControlLeft') return 'L-Ctrl';
  if (s === 'ControlRight') return 'R-Ctrl';
  if (s === 'AltLeft') return 'L-Alt';
  if (s === 'AltRight') return 'R-Alt';
  if (s === 'Space') return 'Space';
  if (s.startsWith('Key')) return s.slice(3);
  if (s.startsWith('Digit')) return s.slice(5);
  if (s.startsWith('Arrow')) return s.slice(5);
  return s || '—';
}

export const PALETTES = ['default', 'deuteranopia', 'protanopia', 'tritanopia', 'high-contrast'];

export const SAFETY_REASONS = ['abuse', 'cheating', 'spam', 'other'];
export const FRIEND_CODE_RE = /^[A-Z0-9]{6}$/;

export function normalizeFriendCode(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

// Pick the best open room for "Find a game": a lobby with the most pilots first.
export function pickOpenRoom(rooms) {
  const list = (Array.isArray(rooms) ? rooms : []).filter((r) => r && typeof r.code === 'string'
    && ['lobby', 'playing'].includes(r.status)
    && Number(r.members || 0) < Number(r.maxPlayers || 8));
  const score = (r) => (r.status === 'lobby' ? 1000 : 0) + (Number(r.members) || 0) * 10;
  list.sort((a, b) => (score(b) - score(a)) || String(a.code).localeCompare(String(b.code)));
  return list[0] || null;
}

// Build the offline progress import payload from local runs (max 30).
// The server recomputes XP from these fields with runXp().
export function offlineImportRuns(runs, pid = '') {
  const modes = ['coop', 'anarchy', 'team', 'survival', 'raid'];
  const out = [];
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run || typeof run !== 'object') continue;
    const mode = modes.includes(run.mode) ? run.mode : '';
    const src = run.importRun && typeof run.importRun === 'object' ? run.importRun : null;
    if (!mode && !src) continue;
    const me = Array.isArray(run.players) ? run.players.find((p) => p && p.pid && p.pid === pid) || {} : {};
    const entry = src || {
      mode, mapId: run.mapId, difficulty: run.difficulty || 'pilot', outcome: run.outcome,
      score: me.score ?? run.score, kills: me.kills ?? 0, duration: run.duration,
      escaped: me.escaped, won: run.won,
    };
    if (!modes.includes(entry.mode)) continue;
    const pve = entry.mode === 'coop' || entry.mode === 'survival' || entry.mode === 'raid';
    // Expedition runs carry the cleared-mine count so the server can award the same bonus XP.
    const exp = entry.expedition && typeof entry.expedition === 'object' && !Array.isArray(entry.expedition) ? entry.expedition : null;
    const expLen = exp ? Number(exp.length) : 0;
    const expCleared = exp ? Math.floor(Number(exp.cleared)) : 0;
    const expedition = entry.mode === 'coop' && (expLen === 3 || expLen === 5) && Number.isFinite(expCleared) && expCleared >= 0 && expCleared <= expLen
      ? { length: expLen, cleared: expCleared } : null;
    out.push({
      mode: entry.mode,
      mapId: String(entry.mapId || ''),
      difficulty: ['cadet', 'pilot', 'ace'].includes(entry.difficulty) ? entry.difficulty : 'pilot',
      outcome: pve ? (entry.outcome === 'complete' ? 'complete' : 'failed') : 'anarchy',
      score: clampNum(Math.floor(Number(entry.score) || 0), 0, 10000000),
      kills: clampNum(Math.floor(Number(entry.kills) || 0), 0, 999),
      duration: clampNum(Math.floor(Number(entry.duration) || 0), 0, 7200),
      escaped: (entry.mode === 'coop' || entry.mode === 'raid') && !!entry.escaped,
      won: !pve && !!entry.won,
      ...(expedition ? { expedition } : {}),
    });
    if (out.length >= 30) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Crew scaling, match modifiers, daily seeded run and leaderboard seasons
// ---------------------------------------------------------------------------
// Co-op scales with every crew member (human pilots plus wingman bots).
export function crewScale(crew) {
  const n = Math.max(1, Math.min(8, Math.floor(Number(crew) || 1)));
  return { crew: n, reactor: 1 + 0.35 * (n - 1), robotHp: 1 + 0.1 * (n - 1), robotDmg: 1 + 0.06 * (n - 1) };
}

// Unknown modifiers fall back to none. Meltdown only applies to Mine Run.
export function normalizeModifier(value, mode = 'coop') {
  const v = String(value || '');
  if (!Object.hasOwn(MODIFIERS, v)) return 'none';
  if (v === 'meltdown' && mode !== 'coop') return 'none';
  return v;
}

// Mine of the Day: same seed, map and rules for every pilot in a UTC day.
export const DAILY_MAPS = ['abyss', 'arena', 'circuit', 'trench', 'spire'];
export const DAILY_OBJECTIVES = ['core', 'blackbox', 'drill'];
export const DAILY_DIFFICULTIES = ['pilot', 'ace', 'pilot', 'cadet'];
export const DAILY_MODIFIERS = ['none', 'none', 'hazard', 'shield', 'meltdown'];
const DAY_MS = 24 * 60 * 60 * 1000;

export function dailyKey(now = Date.now()) { return new Date(now).toISOString().slice(0, 10); }
export function dayNumber(dayKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayKey || ''));
  if (!m) return 0;
  return Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS);
}
export function dailyEndsAt(now = Date.now()) {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}
export function dailyConfig(now = Date.now()) {
  const dayKey = dailyKey(now);
  const n = dayNumber(dayKey);
  const idx = ((n % 5000) + 5000) % 5000;
  const modifier = normalizeModifier(DAILY_MODIFIERS[idx % DAILY_MODIFIERS.length], 'coop');
  return {
    dayKey,
    mode: 'coop',
    mapId: DAILY_MAPS[idx % DAILY_MAPS.length],
    difficulty: DAILY_DIFFICULTIES[idx % DAILY_DIFFICULTIES.length],
    objective: DAILY_OBJECTIVES[idx % DAILY_OBJECTIVES.length],
    modifier,
    seed: (hashString(`dd-daily-v1|${dayKey}`) || 1) >>> 0,
    relays: true, boss: true, hazards: true,
    escapeSeconds: modifier === 'meltdown' ? 45 : ESCAPE_SECONDS,
    endsAt: dailyEndsAt(now),
  };
}

// Leaderboard seasons are UTC calendar months: YYYY-MM.
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function seasonKey(now = Date.now()) {
  const d = new Date(now);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
export function isSeasonKey(value) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value || '')); }
export function seasonRange(key) {
  if (!isSeasonKey(key)) return null;
  const [y, m] = String(key).split('-').map(Number);
  return { key, start: Date.UTC(y, m - 1, 1), end: Date.UTC(y, m, 1), label: `${MONTH_NAMES[m - 1]} ${y}` };
}
export function seasonLabel(key) { return seasonRange(key)?.label || String(key || ''); }
export function recentSeasonKeys(now = Date.now(), count = 6) {
  const d = new Date(now);
  const out = [];
  for (let i = 1; i <= Math.max(0, Math.floor(count)); i++) {
    const dt = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
    out.push(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Weekly community seed, share-a-seed challenges, match replays and share codes
// ---------------------------------------------------------------------------
// Weekly mine: deterministic per ISO week (UTC, Monday 00:00 to next Monday).
export function isWeeklyKey(value) { return /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/.test(String(value || '')); }
export function weeklyRange(now = Date.now()) {
  const d = new Date(now);
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = day.getUTCDay() || 7;
  const start = day.getTime() - (dow - 1) * DAY_MS;
  return { key: utcWeekKey(now), start, end: start + 7 * DAY_MS };
}
export function weeklyLabel(now = Date.now()) {
  const [y, w] = utcWeekKey(now).split('-W');
  return `Week ${Number(w)}, ${y}`;
}
export function weeklyConfig(now = Date.now()) {
  const range = weeklyRange(now);
  const seed = (hashString(`dd-weekly-v1|${range.key}`) || 1) >>> 0;
  const rng = seededRandom(seed);
  const mapId = DAILY_MAPS[Math.floor(rng() * DAILY_MAPS.length)];
  const difficulty = DAILY_DIFFICULTIES[Math.floor(rng() * DAILY_DIFFICULTIES.length)];
  const objective = DAILY_OBJECTIVES[Math.floor(rng() * DAILY_OBJECTIVES.length)];
  const modifier = normalizeModifier(DAILY_MODIFIERS[Math.floor(rng() * DAILY_MODIFIERS.length)], 'coop');
  return {
    weekKey: range.key, label: weeklyLabel(now), mode: 'coop', mapId, difficulty, objective, modifier, seed,
    relays: true, boss: true, hazards: true,
    escapeSeconds: modifier === 'meltdown' ? 45 : ESCAPE_SECONDS,
    startsAt: range.start, endsAt: range.end,
  };
}

// Share-a-seed challenge rules. A creator picks map/difficulty/objective/modifier and an optional seed.
export const SEED_TITLE_MAX = 32;
export function cleanSeedTitle(value) {
  return String(value || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, SEED_TITLE_MAX);
}
export function cleanSeed(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1 || n > 4294967295) return 0;
  return n >>> 0;
}
export function normalizeSeedRules(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  // Accept both API fields (mapId) and stored database rows (map_id).
  const rawMap = src.mapId ?? src.map_id;
  const mapId = DAILY_MAPS.includes(rawMap) ? rawMap : '';
  if (!mapId) return null;
  const difficulty = ['cadet', 'pilot', 'ace'].includes(src.difficulty) ? src.difficulty : 'pilot';
  const objective = DAILY_OBJECTIVES.includes(src.objective) ? src.objective : 'core';
  const modifier = normalizeModifier(src.modifier, 'coop');
  return { mapId, difficulty, objective, modifier };
}
export function seedConfig(challenge = {}, seed) {
  const rules = normalizeSeedRules(challenge) || { mapId: 'abyss', difficulty: 'pilot', objective: 'core', modifier: 'none' };
  const s = cleanSeed(seed);
  return {
    code: challenge.code || '', title: challenge.title || '', mode: 'coop', ...rules, seed: s,
    relays: true, boss: true, hazards: true,
    escapeSeconds: rules.modifier === 'meltdown' ? 45 : ESCAPE_SECONDS,
  };
}
export const SHARE_CODE_RE = /^[A-Z0-9]{6}$/;
export const PARTY_CODE_RE = /^[A-Z0-9]{6}$/;

// Replay format v1 (compact enough for one D1 row, up to REPLAY_MAX_CHARS):
// { v:1, mapId, mode, dur, players:[{name}], cells:[[x,z,w,d],...],
//   samples:[{t, p:[[x,y,z],...]}], events:[{t, kind, by?, target?}] }.
// Kinds: kill (by), death (target), escape (by), relay (by?), pickup, hazard, reactor, down (target), revive (by, target), objective, finish.
export const REPLAY_VERSION = 1;
export const REPLAY_MAX_EVENTS = 1500;
export const REPLAY_MAX_SAMPLES = 2000;
export const REPLAY_KINDS = ['kill', 'death', 'escape', 'relay', 'pickup', 'hazard', 'reactor', 'down', 'revive', 'objective', 'finish', 'core', 'prop'];
function finiteNum(v) { return typeof v === 'number' && Number.isFinite(v); }
export function validateReplayShape(replay) {
  if (!replay || typeof replay !== 'object' || Array.isArray(replay)) return { ok: false, reason: 'replay_invalid' };
  if (replay.v !== REPLAY_VERSION) return { ok: false, reason: 'replay_invalid' };
  if (!DAILY_MAPS.includes(replay.mapId)) return { ok: false, reason: 'replay_invalid' };
  if (!['coop', 'anarchy', 'team', 'survival', 'raid'].includes(replay.mode)) return { ok: false, reason: 'replay_invalid' };
  const dur = Number(replay.dur);
  if (!Number.isFinite(dur) || dur < 0 || dur > 7200) return { ok: false, reason: 'replay_invalid' };
  if (!Array.isArray(replay.players) || replay.players.length < 1 || replay.players.length > 8) return { ok: false, reason: 'replay_invalid' };
  if (replay.players.some((p) => !p || typeof p.name !== 'string' || !p.name.trim() || p.name.length > 24)) return { ok: false, reason: 'replay_invalid' };
  if (replay.cells !== undefined) {
    if (!Array.isArray(replay.cells) || replay.cells.length > 40) return { ok: false, reason: 'replay_invalid' };
    if (replay.cells.some((c) => !Array.isArray(c) || c.length < 4 || c.slice(0, 4).some((n) => !finiteNum(n) || Math.abs(n) > 5000))) return { ok: false, reason: 'replay_invalid' };
  }
  if (!Array.isArray(replay.samples) || replay.samples.length > REPLAY_MAX_SAMPLES) return { ok: false, reason: 'replay_invalid' };
  for (const s of replay.samples) {
    if (!s || !finiteNum(s.t) || s.t < 0 || s.t > 7300) return { ok: false, reason: 'replay_invalid' };
    if (!Array.isArray(s.p) || s.p.length > 8) return { ok: false, reason: 'replay_invalid' };
    if (s.p.some((pt) => !Array.isArray(pt) || pt.length !== 3 || pt.some((n) => !finiteNum(n) || Math.abs(n) > 5000))) return { ok: false, reason: 'replay_invalid' };
  }
  if (!Array.isArray(replay.events) || replay.events.length > REPLAY_MAX_EVENTS) return { ok: false, reason: 'replay_invalid' };
  for (const e of replay.events) {
    if (!e || !finiteNum(e.t) || e.t < 0 || e.t > 7300 || !REPLAY_KINDS.includes(e.kind)) return { ok: false, reason: 'replay_invalid' };
    for (const k of ['by', 'target']) {
      if (e[k] !== undefined && (typeof e[k] !== 'string' || e[k].length > 24)) return { ok: false, reason: 'replay_invalid' };
    }
  }
  let size = 0;
  try { size = JSON.stringify(replay).length; } catch { return { ok: false, reason: 'replay_invalid' }; }
  if (size > REPLAY_MAX_CHARS) return { ok: false, reason: 'replay_too_large' };
  return { ok: true };
}
// Cross-check: the replay's kill/death/escape events must agree with the reported result rows.
export function checkReplayAgainstResult(replay, result = {}) {
  const shape = validateReplayShape(replay);
  if (!shape.ok) return shape;
  if (replay.mode !== result.mode) return { ok: false, reason: 'replay_mismatch' };
  const duration = Number(result.duration) || 0;
  if (Math.abs(Number(replay.dur) - duration) > 20) return { ok: false, reason: 'replay_mismatch' };
  const players = Array.isArray(result.players) ? result.players : [];
  const events = replay.events || [];
  const low = (v) => String(v || '').toLowerCase();
  for (const p of players) {
    const name = low(p?.callsign);
    if (!replay.players.some((x) => low(x?.name) === name)) return { ok: false, reason: 'replay_mismatch' };
    const kills = events.filter((e) => e.kind === 'kill' && low(e.by) === name).length;
    const deaths = events.filter((e) => e.kind === 'death' && low(e.target) === name).length;
    if (kills !== (Number(p.kills) || 0) || deaths !== (Number(p.deaths) || 0)) return { ok: false, reason: 'replay_mismatch' };
    if (p.escaped && !events.some((e) => e.kind === 'escape' && low(e.by) === name)) return { ok: false, reason: 'replay_mismatch' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Expedition: an offline solo chain of 3 or 5 mines with carried progress
// ---------------------------------------------------------------------------
export const EXPEDITION_LENGTHS = [3, 5];
export const EXPEDITION_TITLES = { 3: 'Descent', 5: 'Deep Descent' };
export const EXPEDITION_MIN_SHIELD_PCT = 0.25;
// The short route goes deeper into the larger mines; the full route visits all five layouts.
const EXPEDITION_MAPS_3 = ['trench', 'spire', 'abyss'];
const EXPEDITION_MAPS_5 = ['arena', 'circuit', 'trench', 'spire', 'abyss'];

function normalizeExpeditionLength(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return 3;
  return n >= 4 ? 5 : 3;
}

// Deterministic plan for an offline expedition. Every stage is a co-op Mine Run.
// stages[i] = { index, mapId, difficulty, objective, modifier, boss, hazards }.
export function buildExpedition({ length = 3, seed = 1 } = {}) {
  const len = normalizeExpeditionLength(length);
  const seedNum = Number(seed);
  const s = Number.isFinite(seedNum) && seedNum > 0 ? (Math.floor(seedNum) >>> 0) || 1 : 1;
  const rng = seededRandom(hashString(`dd-expedition-v1|${len}|${s}`));
  const maps = (len === 5 ? EXPEDITION_MAPS_5 : EXPEDITION_MAPS_3).slice();
  for (let i = maps.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [maps[i], maps[j]] = [maps[j], maps[i]];
  }
  const difficulties = len === 5 ? ['cadet', 'pilot', 'pilot', 'ace', 'ace'] : ['cadet', 'pilot', 'ace'];
  const objectiveOffset = Math.floor(rng() * OBJECTIVE_IDS.length);
  const modPool = Object.keys(MODIFIERS);
  const modOffset = Math.floor(rng() * modPool.length);
  const stages = maps.map((mapId, index) => ({
    index,
    mapId,
    difficulty: difficulties[index],
    objective: OBJECTIVE_IDS[(objectiveOffset + index) % OBJECTIVE_IDS.length],
    modifier: modPool[(modOffset + index) % modPool.length],
    boss: index === len - 1,
    hazards: true,
  }));
  return { length: len, label: EXPEDITION_TITLES[len], seed: s, stages };
}

// XP multiplier for the final expedition run: +10% for each stage reached, capped at 1.5.
// stageIndex is the zero-based index of the last stage reached (0 = first mine only).
export function expeditionXpMultiplier(stageIndex, length = 3) {
  const len = normalizeExpeditionLength(length);
  const idx = Math.floor(Number(stageIndex));
  // No cleared stage (negative or bad index) earns no bonus.
  if (!Number.isFinite(idx) || idx < 0) return 1;
  const cleared = Math.min(len, idx + 1);
  return Math.round(Math.min(1.5, 1 + 0.1 * cleared) * 100) / 100;
}
export const expeditionBonus = expeditionXpMultiplier;

// Validate carried progress between stages: shield fraction and upgrade card counts.
export function sanitizeExpeditionCarry(carry) {
  const src = carry && typeof carry === 'object' && !Array.isArray(carry) ? carry : {};
  const rawPct = src.shieldPct === null || src.shieldPct === undefined || src.shieldPct === '' ? NaN : Number(src.shieldPct);
  const shieldPct = Number.isFinite(rawPct) ? clampNum(rawPct, EXPEDITION_MIN_SHIELD_PCT, 1) : 1;
  const upgrades = {};
  if (src.upgrades && typeof src.upgrades === 'object' && !Array.isArray(src.upgrades)) {
    for (const id of UPGRADE_IDS) {
      if (!Object.hasOwn(src.upgrades, id)) continue;
      const n = Math.floor(Number(src.upgrades[id]));
      if (!Number.isFinite(n) || n <= 0) continue;
      upgrades[id] = clampNum(n, 0, UPGRADES[id].max);
    }
  }
  return { shieldPct, upgrades };
}

// ---------------------------------------------------------------------------
// Mine Night: weekly community window, Saturday 19:00-21:00 UTC
// ---------------------------------------------------------------------------
// Tied to the weekly community mine: the window starts after the weekly seed
// goes live on Monday 00:00 UTC and ends before the next weekly seed.
export const MINE_NIGHT = { weekday: 6, startHourUtc: 19, durationMs: 2 * 60 * 60 * 1000 };
const HOUR_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

// start/end: the current window when active, otherwise the upcoming window.
// nextStart/nextEnd: always the next window strictly after now.
export function mineNightRange(now = Date.now()) {
  const raw = Number(now);
  const t = Number.isFinite(raw) ? raw : Date.now();
  const d = new Date(t);
  const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const delta = (MINE_NIGHT.weekday - d.getUTCDay() + 7) % 7;
  let start = dayStart + delta * DAY_MS + MINE_NIGHT.startHourUtc * HOUR_MS;
  const end = start + MINE_NIGHT.durationMs;
  if (t >= end) start += WEEK_MS;
  const active = t >= start && t < start + MINE_NIGHT.durationMs;
  const nextStart = active ? start + WEEK_MS : start;
  return { start, end: start + MINE_NIGHT.durationMs, active, nextStart, nextEnd: nextStart + MINE_NIGHT.durationMs };
}

// Mine Night rewards: double XP while the window is live, and a one-time skin grant
export const MINE_NIGHT_SKIN = 'minenight';
export const MINE_NIGHT_XP_MULT = 2;
export function mineNightActive(now = Date.now()) { return mineNightRange(now).active; }
export function mineNightXp(xp, now = Date.now()) {
  const n = Math.max(0, Math.round(Number(xp) || 0));
  return mineNightActive(now) ? Math.min(5000, n * MINE_NIGHT_XP_MULT) : n;
}

// ---------------------------------------------------------------------------
// Chaos rule of the week: one rotating rule and map for every pilot
// ---------------------------------------------------------------------------
export const CHAOS_RULES = [
  { id: 'rail', modifier: 'rail', name: 'Railgun Duel', desc: 'Every pilot fires railguns only. No other primaries.' },
  { id: 'lowg', modifier: 'lowg', name: 'Low Gravity', desc: 'Light drift and faster thrust for every pilot.' },
  { id: 'hazard', modifier: 'hazard', name: 'Hazard Storm', desc: 'Twice as many hazards and 1.5x hazard damage.' },
  { id: 'shield', modifier: 'shield', name: 'Thin Shields', desc: 'Shields cap at 55 for every pilot.' },
];
const CHAOS_MAPS = ['arena', 'circuit', 'trench', 'spire', 'abyss'];
export function chaosConfig(now = Date.now()) {
  const range = weeklyRange(now);
  const weekNum = Number(String(range.key || '').split('-W')[1]) || 1;
  const idx = ((weekNum - 1) % CHAOS_RULES.length + CHAOS_RULES.length) % CHAOS_RULES.length;
  const rule = CHAOS_RULES[idx];
  return {
    weekKey: range.key, id: rule.id, modifier: rule.modifier, name: rule.name, desc: rule.desc,
    mode: 'anarchy', mapId: CHAOS_MAPS[(weekNum - 1 + CHAOS_MAPS.length) % CHAOS_MAPS.length],
    difficulty: 'pilot', bots: 5, killLimit: 15, roundMinutes: 6,
    seed: (hashString(`dd-chaos-v1|${range.key}`) || 1) >>> 0,
    startsAt: range.start, endsAt: range.end,
  };
}

// ---------------------------------------------------------------------------
// Season reward track: visible cosmetic unlocks by level for the current month
// ---------------------------------------------------------------------------
export const SEASON_TRACK = [
  { level: 2, kind: 'skins', id: 'ember' },
  { level: 3, kind: 'trails', id: 'solar' },
  { level: 4, kind: 'decals', id: 'chevron' },
  { level: 5, kind: 'skins', id: 'gilded' },
  { level: 6, kind: 'badges', id: 'elite' },
  { level: 7, kind: 'skins', id: 'obsidian' },
  { level: 8, kind: 'trails', id: 'nova' },
  { level: 9, kind: 'decals', id: 'crown' },
  { level: 10, kind: 'badges', id: 'legend' },
];
export function seasonTrack(now = Date.now(), level = 1, bonus = []) {
  const l = Math.max(1, Math.floor(Number(level) || 1));
  const key = seasonKey(now);
  const range = seasonRange(key);
  const extra = new Set(Array.isArray(bonus) ? bonus.map(String) : []);
  const items = SEASON_TRACK.map((t, i) => {
    const c = cosmeticById(t.kind, t.id) || { name: t.id, glyph: '' };
    return {
      tier: i + 1, level: t.level, kind: t.kind, field: fieldName(t.kind), id: t.id,
      name: c.name || t.id, glyph: c.glyph || '', unlocked: l >= t.level || extra.has(t.id),
    };
  });
  const unlockedCount = items.filter((i) => i.unlocked).length;
  return {
    season: key, label: seasonLabel(key), startsAt: range.start, endsAt: range.end, level: l,
    items, unlockedCount, total: items.length, next: items.find((i) => !i.unlocked) || null,
  };
}

// ---------------------------------------------------------------------------
// Named bot pilots: each has a skill tier and a ship class
// ---------------------------------------------------------------------------
export const BOT_PILOT_ROSTER = [
  { name: 'Rook', skill: 'ace', shipClass: 'juggernaut', taunt: 'Heavy hull, heavy hands.' },
  { name: 'Vega', skill: 'pilot', shipClass: 'vanguard', taunt: 'I learn your moves fast.' },
  { name: 'Nyx', skill: 'ace', shipClass: 'scout', taunt: 'You will never see me coming.' },
  { name: 'Talon', skill: 'pilot', shipClass: 'scout', taunt: 'Stay still. This will be quick.' },
  { name: 'Kestrel', skill: 'pilot', shipClass: 'vanguard', taunt: 'Let us make this interesting.' },
  { name: 'Mako', skill: 'cadet', shipClass: 'juggernaut', taunt: 'New to the mine. Let us fly.' },
];
export const BOT_PILOT_SKILLS = {
  cadet: { dmg: 0.8, rate: 0.9, speed: 0.92 },
  pilot: { dmg: 1, rate: 1, speed: 1 },
  ace: { dmg: 1.2, rate: 1.12, speed: 1.06 },
};

// ---------------------------------------------------------------------------
// Daily ghost: the day's best run path, stored as [t, x, y, z] samples
// ---------------------------------------------------------------------------
export const GHOST_MAX_POINTS = 400;
export function normalizeGhostSamples(raw) {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > GHOST_MAX_POINTS) return null;
  const out = [];
  let lastT = -1;
  for (const s of raw) {
    if (!Array.isArray(s) || s.length !== 4) return null;
    const nums = s.map(Number);
    if (nums.some((n) => !Number.isFinite(n))) return null;
    const [t, x, y, z] = nums;
    if (t < 0 || t > 7300 || t < lastT) return null;
    if (Math.abs(x) > 5000 || Math.abs(y) > 5000 || Math.abs(z) > 5000) return null;
    lastT = t;
    out.push([Math.round(t * 10) / 10, Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(z * 10) / 10]);
  }
  return out;
}
export function ghostFromReplay(replay, maxPoints = GHOST_MAX_POINTS) {
  const samples = Array.isArray(replay?.samples) ? replay.samples : [];
  const pts = [];
  let lastT = -1;
  for (const s of samples) {
    if (!s || !Number.isFinite(Number(s.t)) || !Array.isArray(s.p) || !Array.isArray(s.p[0])) continue;
    const pt = s.p[0].map(Number);
    if (pt.length !== 3 || pt.some((n) => !Number.isFinite(n))) continue;
    const t = Number(s.t);
    if (t < lastT) continue;
    lastT = t;
    pts.push([t, pt[0], pt[1], pt[2]]);
  }
  if (pts.length < 2) return null;
  const cap = Math.max(2, Math.min(GHOST_MAX_POINTS, Math.floor(Number(maxPoints) || GHOST_MAX_POINTS)));
  let picked = pts;
  if (pts.length > cap) {
    picked = [];
    for (let i = 0; i < cap; i++) picked.push(pts[Math.round((i * (pts.length - 1)) / (cap - 1))]);
  }
  return normalizeGhostSamples(picked.map((p) => p.map((n) => Math.round(n * 10) / 10)));
}

