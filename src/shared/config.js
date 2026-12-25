// Shared rules and tuning values for the client and the Worker.

export const MODES = {
  coop: {
    id: 'coop',
    name: 'Mine Run',
    tagline: 'Crew up, break the reactor, escape before the mine blows.',
    description: 'Co-op vs. the machine. Destroy the reactor core, then race back to the Landing Bay before the 90 second meltdown.',
    maxKills: 0,
  },
  anarchy: {
    id: 'anarchy',
    name: 'Anarchy',
    tagline: 'No allies. No reactor. First pilot to the kill target wins.',
    description: 'Free-for-all deathmatch in the mine. All weapons hot. Set the kill target, round timer and optional bots.',
    maxKills: 15,
  },
  team: {
    id: 'team',
    name: 'Team Anarchy',
    tagline: 'Two squads. No friendly fire. Team kills win the sector.',
    description: 'Cyan Squad fights Orange Squad. Pick a team in the lobby. Team kills add to the squad score. No friendly fire.',
  },
  survival: {
    id: 'survival',
    name: 'Survival',
    tagline: 'Hold the mine. Defend the reactor through ten waves of robots.',
    description: 'Ten escalating robot waves assault the reactor. Kill robots before they reach the core. Pick an upgrade card every third wave.',
    maxKills: 0,
  },
  raid: {
    id: 'raid',
    name: 'Leviathan Raid',
    tagline: 'Crew up, break the Leviathan, escape the meltdown.',
    description: 'Break the shield relays to wake the Leviathan, bring it down, then reach the landing bay before the mine blows.',
    maxKills: 0,
  },
};
export const SURVIVAL = {
  waves: 10, maxBots: 8, baseBots: 2, firstDelay: 4, intermission: 6,
  reactorRange: 16, reactorDps: 5, upgradeEvery: 3, killUpgradeEvery: 4, winScore: 300,
};

export const TEAM_COLORS = ['#42f5e6', '#ff7a59'];
export const TEAM_NAMES = ['CYAN SQUAD', 'ORANGE SQUAD'];
export const TEAM_SHORT = ['CYAN', 'ORANGE'];
export const POWERUP_TYPES = {
  quad: { id: 'quad', name: 'Overdrive', short: 'DMG x1.75', css: '#ff4fa3', hex: 0xff4fa3, duration: 14000 },
  haste: { id: 'haste', name: 'Afterburner', short: 'SPEED BOOST', css: '#7dff7a', hex: 0x7dff7a, duration: 14000 },
  repair: { id: 'repair', name: 'Repair Kit', short: 'FULL RESTORE', css: '#8fd3ff', hex: 0x8fd3ff, duration: 0 },
};
export const MAX_BOTS = 6;
export const MAX_WINGMEN = 4;
export const PARTY_MAX = 4;
// Match replays are compact JSON timelines (samples + events) kept well under D1's row limit.
export const REPLAY_MAX_CHARS = 200000;
export const REPLAY_SAMPLE_MS = 1500;
export const DEFAULT_ROUND_MINUTES = 6;
export const KILL_LIMIT_MIN = 3;
export const KILL_LIMIT_MAX = 30;

export const DIFFICULTIES = {
  cadet: { id: 'cadet', name: 'Cadet', hp: 0.78, dmg: 0.7, speed: 0.9, reactor: 420 },
  pilot: { id: 'pilot', name: 'Pilot', hp: 1.0, dmg: 1.0, speed: 1.0, reactor: 560 },
  ace: { id: 'ace', name: 'Ace', hp: 1.28, dmg: 1.22, speed: 1.12, reactor: 760 },
};

// Host-selected match modifiers. One modifier can be active per room or offline sortie.
export const MODIFIERS = {
  none: {
    id: 'none', name: 'Standard rules', short: 'STANDARD',
    desc: 'No modifier. Use the standard mission rules.',
  },
  hazard: {
    id: 'hazard', name: 'Hazard surge', short: 'HAZARD SURGE',
    desc: 'Mine hazards hit 1.5x as hard and appear twice as often.',
  },
  shield: {
    id: 'shield', name: 'Thin shields', short: 'THIN SHIELDS',
    desc: 'Pilot shields start and cap at 55 instead of 100.',
  },
  meltdown: {
    id: 'meltdown', name: 'Fast meltdown', short: 'FAST MELTDOWN',
    desc: 'The meltdown escape timer is 45 seconds instead of 90.', coopOnly: true,
  },
  rail: {
    id: 'rail', name: 'Railgun duel', short: 'RAILGUNS ONLY',
    desc: 'Every pilot fights with railguns only. No other primary weapons.',
  },
  lowg: {
    id: 'lowg', name: 'Low gravity', short: 'LOW GRAVITY',
    desc: 'Ships drift with less drag and move faster.',
  },
};
export const KILL_LIMIT = 15;
export const ESCAPE_SECONDS = 90;
export const MAX_PLAYERS = 8;
export const MIN_PLAYERS = 1;
export const PLAYER_COLORS = ['#42f5e6', '#ffb84d', '#b388ff', '#7cf06a', '#ff6b9d', '#61a8ff', '#ffe066', '#ff7a59'];
export const SHIP_MAX_SHIELD = 100;
export const SHIP_MAX_ENERGY = 100;
export const SHIP_MAX_BOOST = 100;

// w = network weapon index. Primaries: 0 pulse, 1 spread, 2 plasma, 5 railgun.
// Secondaries: 3 concussion, 4 seeker, 6 mine, 7 swarm. The order in each slot list is the key order.
export const WEAPONS = [
  {
    id: 'pulse', slot: 'primary', name: 'Pulse Laser', short: 'PLS', w: 0,
    rate: 7.5, cost: 3.1, dmg: 8, speed: 155, life: 1.05, radius: 0.38,
    color: 0xffe066, css: '#ffe066', shots: 1, spread: 0, splash: 0,
  },
  {
    id: 'spread', slot: 'primary', name: 'Spreadfire', short: 'SPR', w: 1,
    rate: 3.4, cost: 6.2, dmg: 6.5, speed: 122, life: 0.82, radius: 0.34,
    color: 0xff843d, css: '#ff843d', shots: 3, spread: 0.11, splash: 0,
  },
  {
    id: 'plasma', slot: 'primary', name: 'Plasma Cannon', short: 'PLA', w: 2,
    rate: 2.25, cost: 10.5, dmg: 31, speed: 94, life: 1.5, radius: 0.9,
    color: 0x63ff72, css: '#63ff72', shots: 1, spread: 0, splash: 4.8,
  },
  {
    id: 'concussion', slot: 'secondary', name: 'Concussion', short: 'CONC', w: 3,
    rate: 1.15, dmg: 62, speed: 74, life: 2.2, radius: 0.65,
    color: 0xffb347, css: '#ffb347', shots: 1, spread: 0, splash: 6.8, ammoMax: 8,
  },
  {
    id: 'seeker', slot: 'secondary', name: 'Seeker', short: 'SEEK', w: 4,
    rate: 0.72, dmg: 50, speed: 58, life: 4.4, radius: 0.6,
    color: 0xff5fa2, css: '#ff5fa2', shots: 1, spread: 0, splash: 5.4, ammoMax: 3, homing: true,
  },
  {
    id: 'railgun', slot: 'primary', name: 'Railgun', short: 'RAIL', w: 5,
    rate: 0.85, cost: 13, dmg: 58, speed: 260, life: 1.3, radius: 0.32,
    color: 0x9be8ff, css: '#9be8ff', shots: 1, spread: 0, splash: 0, pierce: 2,
  },
  {
    id: 'mine', slot: 'secondary', name: 'Proximity Mine', short: 'MINE', w: 6,
    rate: 0.5, dmg: 85, speed: 7, life: 18, radius: 0.8,
    color: 0xff6b4d, css: '#ff6b4d', shots: 1, spread: 0, splash: 8.5, ammoMax: 3, mine: true,
  },
  {
    id: 'swarm', slot: 'secondary', name: 'Swarm Pod', short: 'SWARM', w: 7,
    rate: 0.55, dmg: 24, speed: 66, life: 3.6, radius: 0.45,
    color: 0xff9de0, css: '#ff9de0', shots: 3, spread: 0.14, splash: 2.4, ammoMax: 2, homing: true, volley: 3,
  },
];
// Key order for primaries (1-4) and secondaries (cycle with X).
export const PRIMARY_WEAPONS = [0, 1, 2, 5];
export const SECONDARY_WEAPONS = [3, 4, 6, 7];
export function isSecondaryWeapon(w) { return WEAPONS[w]?.slot === 'secondary'; }
export function isHomingWeapon(w) { return !!WEAPONS[w]?.homing; }
export function isHeavyWeapon(w) { return w === 2 || isSecondaryWeapon(w); }
export function primarySlot(w) { return PRIMARY_WEAPONS.indexOf(w); }
export function secondarySlot(w) { return SECONDARY_WEAPONS.indexOf(w); }
export function secondaryWeaponAt(slot) {
  const i = Math.max(0, Math.min(SECONDARY_WEAPONS.length - 1, Math.floor(Number(slot) || 0)));
  return SECONDARY_WEAPONS[i];
}

export const FLARE = { speed: 68, life: 9, cooldown: 1.6, max: 4, recharge: 4.5 }; 

// Survival mode rules: ten waves, a reactor that robots damage when they reach it.
export const SURVIVAL_WAVES = SURVIVAL.waves;

export const BOT_TYPES = {
  drone: {
    id: 'drone', name: 'Spider Drone', hp: 36, speed: 13, radius: 2.0, score: 100,
    color: 0xff6a3a, accent: 0xffd36b, range: 48, fireRate: 1.25, dmg: 7, shotSpeed: 58,
    spread: 1, preferred: 25, strafe: 0.7, scale: 1, optional: false,
  },
  wasp: {
    id: 'wasp', name: 'Wasp Interceptor', hp: 26, speed: 20, radius: 1.7, score: 130,
    color: 0xffd23f, accent: 0xfff2a8, range: 42, fireRate: 0.62, dmg: 3.6, shotSpeed: 88,
    spread: 1, preferred: 22, strafe: 1.15, scale: 0.86, optional: false,
  },
  driller: {
    id: 'driller', name: 'Driller', hp: 84, speed: 8.2, radius: 2.8, score: 190,
    color: 0x9b7bff, accent: 0xd7c8ff, range: 46, fireRate: 1.8, dmg: 9, shotSpeed: 52,
    spread: 3, preferred: 28, strafe: 0.35, scale: 1.15, optional: false,
  },
  sentry: {
    id: 'sentry', name: 'Sentry Turret', hp: 105, speed: 0, radius: 2.6, score: 160,
    color: 0xff3b5c, accent: 0xffb3bf, range: 72, fireRate: 1.3, dmg: 10, shotSpeed: 66,
    spread: 2, preferred: 0, strafe: 0, scale: 1.1, optional: false,
  },
  bomber: {
    id: 'bomber', name: 'War Monger', hp: 180, speed: 7, radius: 3.3, score: 320,
    color: 0xff4d2e, accent: 0xffd08a, range: 55, fireRate: 2.0, dmg: 14, shotSpeed: 46,
    spread: 3, preferred: 32, strafe: 0.25, scale: 1.35, optional: true,
  },
  warden: {
    id: 'warden', name: 'Core Warden', hp: 155, speed: 9.5, radius: 2.8, score: 260,
    color: 0xff2f8f, accent: 0xffb6dc, range: 54, fireRate: 1.45, dmg: 11, shotSpeed: 60,
    spread: 3, preferred: 26, strafe: 0.8, scale: 1.2, optional: true,
  },
  // Stinger: fast kamikaze. It charges the pilot and explodes on contact.
  stinger: {
    id: 'stinger', name: 'Stinger', hp: 30, speed: 24, radius: 1.8, score: 170,
    color: 0xffa53d, accent: 0xfff0c2, range: 0, fireRate: 9, dmg: 0, shotSpeed: 0,
    spread: 0, preferred: 0, strafe: 0, scale: 0.95, optional: true,
    kamikaze: true, boomRadius: 9, boomDmg: 26,
  },
  // Bulwark: a frontal shield turns aside shots from the front. Flank it or hit it from behind.
  bulwark: {
    id: 'bulwark', name: 'Bulwark', hp: 120, speed: 7.5, radius: 2.9, score: 280,
    color: 0x59d6ff, accent: 0xd7f6ff, range: 42, fireRate: 1.9, dmg: 10, shotSpeed: 56,
    spread: 2, preferred: 30, strafe: 0.3, scale: 1.2, optional: true, frontalArmor: 0.3,
  },
  // Seeder: hangs back and lays slow drifting mines while it shoots.
  seeder: {
    id: 'seeder', name: 'Seeder', hp: 95, speed: 9, radius: 2.6, score: 240,
    color: 0x9dff6a, accent: 0xe6ffd0, range: 54, fireRate: 1.5, dmg: 8, shotSpeed: 48,
    spread: 2, preferred: 34, strafe: 0.5, scale: 1.1, optional: true, minelayer: true,
  },
};

export function weaponByIndex(w) {
  return WEAPONS[w] || WEAPONS[0];
}

export function cleanCallsign(value) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 16);
}

export function cleanRoomName(value) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 28);
}
