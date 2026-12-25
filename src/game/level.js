// Hand-built mine layouts plus deterministic helpers used by every peer.
import {
  BOT_TYPES, DIFFICULTIES, ESCAPE_SECONDS, SHIP_MAX_ENERGY, SHIP_MAX_SHIELD, WEAPONS,
  KILL_LIMIT, KILL_LIMIT_MIN, KILL_LIMIT_MAX, MAX_BOTS, MAX_WINGMEN, SURVIVAL,
} from '../shared/config.js';
import {
  OBJECTIVE_IDS, BOSS, HAZARD_TYPES, DRILL_SECONDS, BLACKBOX_RADIUS, INTEL, normalizeModifier, crewScale,
} from '../shared/features.js';
import { PROPS, HEIST, LEVIATHAN, SUDDEN_DEATH, leviathanHp } from '../shared/epic.js';

// PvE modes share crew scaling, robot respawns and the optional intel objective.
export function isPveMode(mode) { return mode === 'coop' || mode === 'survival' || mode === 'raid'; }

// ---------------------------------------------------------------------------
// Abyss Mine (classic 17-room expedition)
// ---------------------------------------------------------------------------
export const CELLS = [
  { id: 'bay', name: 'Landing Bay', kind: 'start', c: [0, 0, 0], h: [18, 12, 18], portals: { px: 'entry' } },
  { id: 'entry', name: 'Entry Shaft', kind: 'tunnel', c: [38, 0, 0], h: [20, 6, 6], portals: { nx: 'bay', px: 'hall' } },
  { id: 'hall', name: 'Excavation Hall', kind: 'hall', c: [82, 0, 0], h: [24, 15, 24], portals: { nx: 'entry', py: 'shaft', pz: 'south1' } },
  { id: 'south1', name: 'Ore Run', kind: 'tunnel', c: [82, 0, 43.5], h: [6, 6, 19.5], portals: { nz: 'hall', pz: 'machine' } },
  { id: 'machine', name: 'Machine Shop', kind: 'workshop', c: [82, 0, 87], h: [23, 14, 24], portals: { nz: 'south1', px: 'east1' } },
  { id: 'east1', name: 'Tooling Line', kind: 'tunnel', c: [122, 0, 87], h: [17, 6, 6], portals: { nx: 'machine', px: 'pump' } },
  { id: 'pump', name: 'Pump Foundry', kind: 'pump', c: [164, 0, 87], h: [25, 14, 24], portals: { nx: 'east1' } },
  { id: 'shaft', name: 'Updraft Shaft', kind: 'tunnel', c: [82, 43, 0], h: [6, 28, 6], portals: { ny: 'hall', py: 'gallery' } },
  { id: 'gallery', name: 'Upper Gallery', kind: 'gallery', c: [82, 86, 0], h: [22, 15, 20], portals: { ny: 'shaft', px: 'east2', nz: 'north1' } },
  { id: 'north1', name: 'Cold Bore', kind: 'tunnel', c: [82, 86, -39], h: [6, 6, 19], portals: { pz: 'gallery', nz: 'storeroom' } },
  { id: 'storeroom', name: 'Crimson Stores', kind: 'armory', c: [82, 86, -82], h: [22, 14, 24], portals: { pz: 'north1' } },
  { id: 'east2', name: 'Vent Line', kind: 'tunnel', c: [122, 86, 0], h: [18, 6, 6], portals: { nx: 'gallery', px: 'vault' } },
  { id: 'vault', name: 'Coolant Vault', kind: 'vault', c: [164, 86, 0], h: [24, 16, 24], portals: { nx: 'east2', pz: 'south2' } },
  { id: 'south2', name: 'Hot Runner', kind: 'tunnel', c: [164, 86, 44], h: [6, 6, 20], portals: { nz: 'vault', pz: 'ante' } },
  { id: 'ante', name: 'Reactor Anteroom', kind: 'ante', c: [164, 86, 88], h: [22, 17, 24], portals: { nz: 'south2', px: 'east3' } },
  { id: 'east3', name: 'Core Bridge', kind: 'tunnel', c: [202, 86, 88], h: [16, 6, 6], portals: { nx: 'ante', px: 'reactor' } },
  { id: 'reactor', name: 'Reactor Core', kind: 'reactor', c: [242, 86, 88], h: [24, 19, 24], portals: { nx: 'east3' } },
];

// ---------------------------------------------------------------------------
// Foundry Ring (compact PvP / quick raid map)
// ---------------------------------------------------------------------------
const ARENA_CELLS = [
  { id: 'bay', name: 'Landing Bay', kind: 'start', c: [0, 0, 0], h: [18, 12, 18], portals: { px: 'hub' } },
  { id: 'hub', name: 'Foundry Hub', kind: 'hall', c: [40, 0, 0], h: [22, 14, 22], portals: { nx: 'bay', px: 'vault', pz: 'dock' } },
  { id: 'vault', name: 'Smelter Vault', kind: 'vault', c: [84, 0, 0], h: [22, 14, 22], portals: { nx: 'hub' } },
  { id: 'dock', name: 'Loading Dock', kind: 'workshop', c: [40, 0, 40], h: [18, 12, 18], portals: { nz: 'hub', py: 'gallery' } },
  { id: 'gallery', name: 'Gantry', kind: 'gallery', c: [40, 20, 40], h: [18, 8, 18], portals: { ny: 'dock' } },
];

// ---------------------------------------------------------------------------
// Crossfire (compact four-arm cross with a reactor chapel)
// ---------------------------------------------------------------------------
const CIRCUIT_CELLS = [
  { id: 'bay', name: 'West Dock', kind: 'start', c: [-40, 0, 0], h: [18, 12, 18], portals: { px: 'hub' } },
  { id: 'hub', name: 'Crossfire Hub', kind: 'hall', c: [0, 0, 0], h: [22, 14, 22], portals: { nx: 'bay', px: 'east', nz: 'north', pz: 'south' } },
  { id: 'east', name: 'Core Chapel', kind: 'reactor', c: [38, 0, 0], h: [16, 12, 16], portals: { nx: 'hub' } },
  { id: 'north', name: 'Cryo Gallery', kind: 'gallery', c: [0, 0, -38], h: [16, 10, 16], portals: { pz: 'hub' } },
  { id: 'south', name: 'Ore Works', kind: 'workshop', c: [0, 0, 38], h: [16, 12, 16], portals: { nz: 'hub' } },
];

// ---------------------------------------------------------------------------
// Glass Trench (compact six-room loop with a tall prism gallery and core)
// ---------------------------------------------------------------------------
const TRENCH_CELLS = [
  { id: 'bay', name: 'Landing Bay', kind: 'start', c: [-40, 0, 0], h: [18, 12, 18], portals: { px: 'hub' } },
  { id: 'hub', name: 'Trench Hub', kind: 'hall', c: [0, 0, 0], h: [22, 14, 22], portals: { nx: 'bay', px: 'vault', pz: 'works' } },
  { id: 'vault', name: 'Glass Vault', kind: 'vault', c: [44, 0, 0], h: [22, 14, 22], portals: { nx: 'hub', pz: 'glass' } },
  { id: 'works', name: 'Mirror Works', kind: 'workshop', c: [0, 0, 44], h: [22, 14, 22], portals: { nz: 'hub', px: 'glass' } },
  { id: 'glass', name: 'Prism Gallery', kind: 'gallery', c: [44, 0, 44], h: [22, 15, 22], portals: { nx: 'works', nz: 'vault', pz: 'reactor' } },
  { id: 'reactor', name: 'Glass Core', kind: 'reactor', c: [44, 0, 86], h: [20, 16, 20], portals: { nz: 'glass' } },
];

// ---------------------------------------------------------------------------
// Cinder Spire (eight-room ring with a vault, workshop wing and bright core)
// ---------------------------------------------------------------------------
const SPIRE_CELLS = [
  { id: 'bay', name: 'Landing Bay', kind: 'start', c: [-40, 0, 0], h: [18, 12, 18], portals: { px: 'run' } },
  { id: 'run', name: 'Ash Run', kind: 'tunnel', c: [-8, 0, 0], h: [14, 6, 6], portals: { nx: 'bay', px: 'hall' } },
  { id: 'hall', name: 'Smelter Hall', kind: 'hall', c: [28, 0, 0], h: [22, 15, 20], portals: { nx: 'run', px: 'vault', pz: 'works' } },
  { id: 'vault', name: 'Slag Vault', kind: 'vault', c: [68, 0, 0], h: [18, 14, 20], portals: { nx: 'hall', pz: 'glass' } },
  { id: 'works', name: 'Cinder Works', kind: 'workshop', c: [28, 0, 40], h: [20, 14, 20], portals: { nz: 'hall', px: 'glass' } },
  { id: 'glass', name: 'Crown Gallery', kind: 'gallery', c: [68, 0, 40], h: [20, 15, 20], portals: { nx: 'works', nz: 'vault', px: 'ante' } },
  { id: 'ante', name: 'Core Anteroom', kind: 'ante', c: [108, 0, 40], h: [20, 16, 20], portals: { nx: 'glass', px: 'reactor' } },
  { id: 'reactor', name: 'Core Forge', kind: 'reactor', c: [150, 0, 40], h: [22, 18, 22], portals: { nx: 'ante' } },
];

export const CELL_BY_ID = Object.fromEntries(CELLS.map((c) => [c.id, c]));
export const PLAYER_RADIUS = 1.45;
export const BOT_MARGIN = 1.9;
export const REACTOR_POS = [242, 86, 88];
export const REACTOR_RADIUS = 5.6;
export const REACTOR_BLOCK_RADIUS = 7.2;
export const EXIT_POS = [-4, -8.4, -13];
export const EXIT_RADIUS = 5.2;
export const START_POS = [-10, 0, 0];

export const FACE_KEYS = ['px', 'nx', 'py', 'ny', 'pz', 'nz'];
export const FACE_NORMALS = {
  px: [1, 0, 0], nx: [-1, 0, 0], py: [0, 1, 0], ny: [0, -1, 0], pz: [0, 0, 1], nz: [0, 0, -1],
};

export function facePoint(cell, face) {
  const [x, y, z] = cell.c;
  const [hx, hy, hz] = cell.h;
  switch (face) {
    case 'px': return [x + hx, y, z];
    case 'nx': return [x - hx, y, z];
    case 'py': return [x, y + hy, z];
    case 'ny': return [x, y - hy, z];
    case 'pz': return [x, y, z + hz];
    case 'nz': return [x, y, z - hz];
    default: return [x, y, z];
  }
}

export const START_SPAWNS = [
  [-11, -1, -2], [-11, -1, 3], [-13, 3, -5], [-13, 3, 5],
  [-7, -4, 0], [-7, 4, 0], [-14, 0, 0], [-9, 5, -3],
].map((p) => ({ p, q: [0, -Math.SQRT1_2, 0, Math.SQRT1_2] })); // facing +X

export const ARENA_SPAWNS = [
  ...START_SPAWNS.map((s) => s.p),
  [66, -6, -12], [66, 6, 12], [98, -5, 10], [98, 5, -10], [82, 8, 0],
  [70, 6, 100], [94, -6, 74], [72, -7, 72], [94, 6, 100],
  [152, 5, 98], [176, -5, 74], [166, 8, 88], [150, -6, 78],
  [156, 90, -12], [172, 80, 12], [164, 92, 0],
  [70, 90, 12], [94, 80, -12], [82, 92, -8],
  [70, 90, -90], [94, 78, -74], [80, 88, -82],
  [152, 92, 80], [176, 80, 96], [152, 78, 100], [176, 94, 80],
];

const PICKUP_DEFS = [
  ['bay', 'shield', 12, 5, -10],
  ['hall', 'energy', 73, 8, 14],
  ['hall', 'shield', 94, -8, -14],
  ['shaft', 'energy', 82, 38, 4],
  ['machine', 'ammo', 68, 8, 102],
  ['machine', 'shield', 96, -8, 70],
  ['pump', 'energy', 176, 8, 98],
  ['pump', 'shield', 150, -8, 74],
  ['pump', 'ammo', 176, -6, 72],
  ['gallery', 'shield', 68, 94, 12],
  ['storeroom', 'ammo', 72, 92, -92],
  ['storeroom', 'ammo', 94, 80, -72],
  ['vault', 'energy', 176, 92, 14],
  ['vault', 'shield', 150, 78, -14],
  ['ante', 'ammo', 176, 94, 78],
  ['ante', 'shield', 152, 78, 100],
  ['ante', 'energy', 178, 76, 102],
  ['reactor', 'shield', 227, 96, 104],
];

// Home positions are relative to each room's center. They keep clear of door lanes.
const BOT_SPAWNS = [
  ['entry', 'wasp', 0, 1, -2],
  ['entry', 'drone', 1, -1, 2],
  ['hall', 'drone', -13, 7, 12],
  ['hall', 'drone', 12, -7, -12],
  ['hall', 'driller', 4, 5, 0],
  ['hall', 'wasp', -4, -9, 13],
  ['shaft', 'wasp', 0, 0, 0],
  ['machine', 'wasp', -12, 6, -10],
  ['machine', 'drone', 12, -5, -8],
  ['machine', 'seeder', -11, 6, 12],
  ['gallery', 'bulwark', 12, -5, -11],
  ['pump', 'stinger', -12, 5, 9],
  ['pump', 'driller', 13, 2, 11],
  ['pump', 'wasp', -9, -7, -11],
  ['pump', 'sentry', 16, 7, 1],
  ['gallery', 'wasp', -8, 4, -11],
  ['gallery', 'drone', 9, -5, 11],
  ['storeroom', 'sentry', -12, 3, -16],
  ['storeroom', 'bomber', 11, -2, 12],
  ['storeroom', 'wasp', 12, 6, 2],
  ['vault', 'driller', 0, 5, 12],
  ['vault', 'wasp', -13, -6, -10],
  ['vault', 'drone', 13, 4, 10],
  ['ante', 'warden', 12, 6, 0],
  ['ante', 'driller', -12, -4, 12],
  ['ante', 'bomber', 8, -8, 12],
  ['ante', 'sentry', 16, 10, -11],
  ['reactor', 'warden', -7, 7, -8],
  ['reactor', 'warden', 10, -6, 8],
  ['reactor', 'sentry', 16, 10, 14],
  ['reactor', 'bomber', -8, -10, 13],
];

const COMPACT_START = [[-10, -2, -4], [-10, -2, 4], [-12, 3, 0], [-8, 4, 2], [-8, 3, -3], [-6, -4, 3], [-13, 0, 5], [-13, 0, -5]];

const MAP_DEFS = {
  abyss: {
    id: 'abyss', name: 'Abyss Mine', desc: 'Full 17-room expedition with two decks, long routes and heavy robot guards.',
    cells: CELLS, reactorCell: 'reactor', exitCell: 'bay', reactorPos: [242, 86, 88], exitPos: [-4, -8.4, -13],
    startSpawns: START_SPAWNS.map((s) => ({ p: [...s.p], q: [...s.q] })),
    arenaSpawns: ARENA_SPAWNS.map((p) => [...p]),
    // Orange Squad deploys in the Excavation Hall / Machine Shop, away from the Landing Bay.
    teamSpawns: ARENA_SPAWNS.slice(8, 16),
    pickups: PICKUP_DEFS,
    powerups: [
      { type: 'quad', cell: 'hall', pos: [70, -4, -16] },
      { type: 'haste', cell: 'vault', pos: [164, 86, -16] },
      { type: 'repair', cell: 'ante', pos: [150, 96, 74] },
    ],
    botSpawns: BOT_SPAWNS,
  },
  arena: {
    id: 'arena', name: 'Foundry Ring', desc: 'Compact five-room ring. Fast fights and short runs to the core.',
    cells: ARENA_CELLS, reactorCell: 'vault', exitCell: 'bay', reactorPos: [84, 2, 0], exitPos: [-6, -8.4, -8],
    startSpawns: COMPACT_START.map((p) => ({ p: [...p], q: [0, -Math.SQRT1_2, 0, Math.SQRT1_2] })),
    arenaSpawns: [
      [40, -8, 0], [40, 8, 0], [28, 0, -14], [52, 0, 14], [30, 8, 12], [50, -8, -12], [40, 0, 14], [40, 0, -14],
      [72, -6, -10], [96, 6, 10], [74, 6, 12], [94, -6, -10],
      [30, -6, 32], [50, 6, 48], [50, -4, 34], [30, 6, 46],
      [28, 22, 32], [52, 24, 48], [32, 20, 46], [50, 23, 30],
    ],
    pickups: [
      ['bay', 'shield', 10, 6, -10], ['hub', 'energy', 24, -6, -14], ['hub', 'shield', 55, 8, 12],
      ['vault', 'shield', 72, -8, 12], ['vault', 'energy', 96, 8, -12], ['dock', 'ammo', 52, 6, 50],
      ['gallery', 'ammo', 50, 22, 48], ['hub', 'ammo', 28, -8, 14],
    ],
    powerups: [
      { type: 'quad', cell: 'hub', pos: [40, 10, 16] },
      { type: 'haste', cell: 'vault', pos: [84, -8, -14] },
      { type: 'repair', cell: 'gallery', pos: [24, 22, 34] },
    ],
    botSpawns: [
      ['hub', 'drone', -12, 6, 10], ['hub', 'wasp', 10, -7, -12], ['vault', 'driller', 8, 4, 10],
      ['dock', 'wasp', -8, 5, -10], ['gallery', 'drone', 8, 4, 10], ['vault', 'warden', -10, -5, -9],
      ['hub', 'bomber', 12, 7, -6],
      ['hub', 'stinger', 12, 6, 12], ['dock', 'bulwark', 8, 4, -10], ['dock', 'seeder', -8, -4, 10],
    ],
  },
  circuit: {
    id: 'circuit', name: 'Crossfire', desc: 'Compact four-arm cross. One hub, one reactor chapel and no place to hide.',
    cells: CIRCUIT_CELLS, reactorCell: 'east', exitCell: 'bay', reactorPos: [38, 2, 0], exitPos: [-44, -8.4, -8],
    startSpawns: [[-50, -2, -4], [-50, -2, 4], [-52, 3, 0], [-48, 4, 2], [-48, 3, -3], [-46, -4, 3], [-53, 0, 5], [-53, 0, -5]]
      .map((p) => ({ p, q: [0, -Math.SQRT1_2, 0, Math.SQRT1_2] })),
    arenaSpawns: [
      [0, -8, -12], [0, 8, 12], [-12, 0, 0], [12, 0, -10], [-12, 8, 14], [12, -8, -14], [0, 0, 14], [-14, 0, -14],
      [-6, 4, -44], [6, -4, -34], [4, 2, -46], [-6, -2, -34],
      [-6, -4, 44], [6, 4, 34], [4, -4, 46], [-6, 4, 34],
      [30, 4, 8], [46, -4, -8], [34, -6, 6], [44, 6, -6],
      [-50, 0, 10], [-32, 4, -10], [-46, -4, 6], [-34, -2, 10],
    ],
    pickups: [
      ['hub', 'shield', -14, -8, -14], ['hub', 'energy', 14, 8, 14], ['north', 'ammo', 0, 2, -42],
      ['south', 'energy', 0, -4, 42], ['east', 'shield', 30, -6, 8], ['bay', 'ammo', -30, 6, 10],
      ['hub', 'shield', 10, -8, 14],
    ],
    powerups: [
      { type: 'quad', cell: 'hub', pos: [0, 10, 0] },
      { type: 'haste', cell: 'east', pos: [46, 6, 8] },
      { type: 'repair', cell: 'bay', pos: [-40, 6, 0] },
    ],
    botSpawns: [
      ['hub', 'drone', -10, 6, -10], ['hub', 'wasp', 10, -6, 10], ['north', 'sentry', 0, 3, -6],
      ['south', 'driller', 0, -4, 4], ['east', 'warden', -6, 4, 8], ['hub', 'bomber', 8, 6, 14],
      ['north', 'stinger', 6, 5, 6], ['south', 'seeder', 6, 4, -8],
    ],
  },
  trench: {
    id: 'trench', name: 'Glass Trench', desc: 'Compact six-room loop around a tall prism gallery. Fast rotation and a bright, open core.',
    cells: TRENCH_CELLS, reactorCell: 'reactor', exitCell: 'bay', reactorPos: [44, 2, 86], exitPos: [-44, -8.4, -8],
    startSpawns: [
      [-50, -2, -4], [-50, -2, 4], [-52, 3, 0], [-48, 4, 2], [-48, 3, -3], [-46, -4, 3], [-53, 0, 5], [-53, 0, -5],
    ].map((p) => ({ p, q: [0, -Math.SQRT1_2, 0, Math.SQRT1_2] })),
    arenaSpawns: [
      [0, -8, -12], [0, 8, 12], [-12, 0, 0], [12, 0, -10], [-12, 8, 14], [12, -8, -14], [0, 0, 14], [-14, 0, -14],
      [34, 4, 10], [54, -4, -10], [38, -6, -12], [50, 6, 12],
      [-12, -4, 34], [12, 4, 54], [-6, 6, 50], [8, -6, 36],
      [34, 6, 34], [54, -6, 54], [40, -8, 52], [48, 8, 36],
      [30, -6, 74], [58, 6, 98],
    ],
    teamSpawns: [
      [34, 4, 10], [54, -4, -10], [38, -6, -12], [50, 6, 12],
      [-12, -4, 34], [12, 4, 54], [-6, 6, 50], [8, -6, 36],
    ],
    pickups: [
      ['bay', 'shield', -32, 5, -10], ['hub', 'energy', 14, 8, 14], ['hub', 'ammo', -14, -8, -14],
      ['vault', 'shield', 58, -8, 10], ['vault', 'energy', 28, 6, -12],
      ['works', 'ammo', 12, 6, 56], ['works', 'shield', -14, -6, 30],
      ['glass', 'energy', 58, 8, 34], ['glass', 'ammo', 30, -8, 58],
      ['reactor', 'shield', 28, 8, 100],
    ],
    powerups: [
      { type: 'quad', cell: 'hub', pos: [0, 10, 0] },
      { type: 'haste', cell: 'glass', pos: [44, 10, 44] },
      { type: 'repair', cell: 'works', pos: [-10, 8, 44] },
    ],
    botSpawns: [
      ['hub', 'drone', -12, 6, 12], ['hub', 'wasp', 12, -6, -12], ['hub', 'driller', 6, 4, 2],
      ['hub', 'stinger', -12, 5, -12],
      ['vault', 'wasp', -10, 4, 12], ['vault', 'sentry', 14, 8, -10], ['vault', 'warden', 4, -6, -10],
      ['vault', 'bulwark', -12, 6, -12],
      ['works', 'drone', 10, -5, -8], ['works', 'bomber', -10, 4, 10],
      ['glass', 'wasp', 8, 6, -8], ['glass', 'driller', -10, -4, 8], ['glass', 'seeder', 12, 6, 12],
      ['reactor', 'warden', 12, 6, 12], ['reactor', 'sentry', 12, 8, -12],
    ],
  },
  spire: {
    id: 'spire', name: 'Cinder Spire', desc: 'Eight-room ring with a slag vault, a workshop wing and a bright forge core. Loops reward fast flanking.',
    cells: SPIRE_CELLS, reactorCell: 'reactor', exitCell: 'bay', reactorPos: [150, 2, 40], exitPos: [-44, -8.4, -8],
    startSpawns: [
      [-50, -2, -4], [-50, -2, 4], [-52, 3, 0], [-48, 4, 2], [-48, 3, -3], [-46, -4, 3], [-53, 0, 5], [-53, 0, -5],
    ].map((p) => ({ p, q: [0, -Math.SQRT1_2, 0, Math.SQRT1_2] })),
    arenaSpawns: [
      [-40, -6, -10], [-40, 6, 10], [-30, -4, 8], [-46, 5, -6],
      [-8, 2, 0], [-4, -2, 2],
      [28, -9, -12], [28, 9, 12], [14, 0, 0], [42, 4, -10], [16, 8, 14], [40, -8, 14],
      [56, 5, -12], [80, -5, 12], [68, 8, 0],
      [16, 6, 30], [40, -6, 50], [28, -8, 52],
      [56, 8, 30], [80, -8, 50], [68, 10, 28], [68, -10, 52],
      [96, 6, 30], [120, -6, 50], [108, 8, 40],
      [136, 6, 30], [164, -6, 50], [150, 10, 40],
    ],
    teamSpawns: [
      [28, -9, -12], [28, 9, 12], [40, -8, 14], [16, 8, 14],
      [56, 8, 30], [80, -8, 50], [68, 10, 28], [40, -6, 50],
    ],
    pickups: [
      ['bay', 'shield', -32, 5, -10], ['run', 'ammo', -8, 2, 2],
      ['hall', 'energy', 14, 8, 14], ['hall', 'shield', 42, -8, -14],
      ['vault', 'energy', 80, 8, -12], ['vault', 'ammo', 56, -6, 12],
      ['works', 'ammo', 12, 6, 50], ['works', 'shield', 40, -8, 30],
      ['glass', 'energy', 80, 10, 32], ['glass', 'ammo', 56, -8, 52],
      ['ante', 'shield', 120, 8, 50], ['reactor', 'shield', 138, 10, 54],
    ],
    powerups: [
      { type: 'quad', cell: 'hall', pos: [28, 10, -14] },
      { type: 'haste', cell: 'glass', pos: [68, 10, 40] },
      { type: 'repair', cell: 'works', pos: [16, 8, 28] },
    ],
    botSpawns: [
      ['run', 'wasp', 0, 1, -2],
      ['hall', 'drone', -12, 6, 12], ['hall', 'driller', 8, 5, -10], ['hall', 'wasp', -6, -9, 14],
      ['hall', 'bulwark', 12, -6, 10],
      ['vault', 'wasp', 10, -5, -10], ['vault', 'sentry', -10, 6, 12], ['vault', 'stinger', 10, 6, 10],
      ['works', 'drone', 10, -6, 8], ['works', 'bomber', -10, 4, 10],
      ['glass', 'wasp', 10, 6, -8], ['glass', 'driller', -10, -5, 8], ['glass', 'seeder', -12, 6, -12],
      ['ante', 'warden', -10, 6, 10],
      ['reactor', 'warden', 12, 6, 12], ['reactor', 'sentry', 12, 8, -12],
    ],
  },
};

export const MAP_IDS = Object.keys(MAP_DEFS);
export function getMapDef(mapId) { return MAP_DEFS[mapId] || null; }

export function makeRng(seed) {
  let a = (Number(seed) >>> 0) || 0x9e3779b9;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function cellsAt(level, x, y, z) {
  const out = [];
  for (const cell of level.cells || CELLS) {
    const c = cell.c; const h = cell.h;
    if (x >= c[0] - h[0] && x <= c[0] + h[0] && y >= c[1] - h[1] && y <= c[1] + h[1] && z >= c[2] - h[2] && z <= c[2] + h[2]) out.push(cell);
  }
  return out;
}

export function cellAtPoint(point, cells = CELLS) {
  for (const cell of cells) {
    const c = cell.c; const h = cell.h;
    if (point[0] >= c[0] - h[0] && point[0] <= c[0] + h[0]
      && point[1] >= c[1] - h[1] && point[1] <= c[1] + h[1]
      && point[2] >= c[2] - h[2] && point[2] <= c[2] + h[2]) return cell;
  }
  let best = cells[0]; let bestD = Infinity;
  for (const cell of cells) {
    const dx = Math.max(cell.c[0] - cell.h[0] - point[0], 0, point[0] - cell.c[0] - cell.h[0]);
    const dy = Math.max(cell.c[1] - cell.h[1] - point[1], 0, point[1] - cell.c[1] - cell.h[1]);
    const dz = Math.max(cell.c[2] - cell.h[2] - point[2], 0, point[2] - cell.c[2] - cell.h[2]);
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bestD) { bestD = d; best = cell; }
  }
  return best;
}

// Collision volume union. Linked faces extend into the neighbor so a sphere never
// catches on the seam between two touching rooms.
export function makeCollisionBoxes(cells, margin, labels = false) {
  const boxes = [];
  for (const cell of cells) {
    const [cx, cy, cz] = cell.c; const [hx, hy, hz] = cell.h;
    const p = cell.portals || {};
    const grow = margin + 0.75;
    const minX = cx - hx + (p.nx ? -grow : margin);
    const maxX = cx + hx + (p.px ? grow : -margin);
    const minY = cy - hy + (p.ny ? -grow : margin);
    const maxY = cy + hy + (p.py ? grow : -margin);
    const minZ = cz - hz + (p.nz ? -grow : margin);
    const maxZ = cz + hz + (p.pz ? grow : -margin);
    boxes.push({ min: [minX, minY, minZ], max: [maxX, maxY, maxZ], cell: labels ? cell : undefined });
  }
  return boxes;
}

export function insideBoxes(boxes, x, y, z, pad = 0) {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (x >= b.min[0] - pad && x <= b.max[0] + pad && y >= b.min[1] - pad && y <= b.max[1] + pad && z >= b.min[2] - pad && z <= b.max[2] + pad) return b;
  }
  return null;
}

// Segment vs union-of-boxes test. True only when the full segment stays inside.
export function segmentInsideCells(a, b, cells = CELLS, inset = 0.35) {
  const ax = a[0], ay = a[1], az = a[2];
  const dx = b[0] - ax, dy = b[1] - ay, dz = b[2] - az;
  const spans = [];
  for (const cell of cells) {
    const mn = [cell.c[0] - cell.h[0] + inset, cell.c[1] - cell.h[1] + inset, cell.c[2] - cell.h[2] + inset];
    const mx = [cell.c[0] + cell.h[0] - inset, cell.c[1] + cell.h[1] - inset, cell.c[2] + cell.h[2] - inset];
    let t0 = 0, t1 = 1, ok = true;
    const o = [ax, ay, az]; const d = [dx, dy, dz];
    for (let k = 0; k < 3; k++) {
      if (Math.abs(d[k]) < 1e-7) {
        if (o[k] < mn[k] || o[k] > mx[k]) { ok = false; break; }
      } else {
        let ta = (mn[k] - o[k]) / d[k]; let tb = (mx[k] - o[k]) / d[k];
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
        if (t0 > t1) { ok = false; break; }
      }
    }
    if (ok) spans.push([t0, t1]);
  }
  if (!spans.length) return false;
  spans.sort((p, q) => p[0] - q[0]);
  let reach = 0;
  for (const [t0, t1] of spans) {
    if (t0 > reach + 1e-4) return false;
    if (t1 > reach) reach = t1;
    if (reach >= 1 - 1e-4) return true;
  }
  return reach >= 1 - 1e-4;
}

export function segmentDistanceSq(p0, p1, c) {
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
  const len2 = dx * dx + dy * dy + dz * dz || 1e-9;
  let t = ((c[0] - p0[0]) * dx + (c[1] - p0[1]) * dy + (c[2] - p0[2]) * dz) / len2;
  t = Math.max(0, Math.min(1, t));
  const qx = p0[0] + dx * t - c[0];
  const qy = p0[1] + dy * t - c[1];
  const qz = p0[2] + dz * t - c[2];
  return qx * qx + qy * qy + qz * qz;
}

export function buildNav(cells = CELLS) {
  const cellMap = Object.fromEntries(cells.map((c) => [c.id, c]));
  const edges = {};
  for (const cell of cells) {
    edges[cell.id] = [];
    for (const face of FACE_KEYS) {
      const to = cell.portals[face];
      if (!to) continue;
      const pt = facePoint(cell, face);
      const dist = Math.hypot(pt[0] - cell.c[0], pt[1] - cell.c[1], pt[2] - cell.c[2]);
      edges[cell.id].push({ to, face, pt, dist });
    }
  }
  return { cellMap, edges };
}

export function findCellPath(nav, fromId, toId) {
  if (fromId === toId) return [{ cell: fromId, portal: null }];
  const open = [{ id: fromId, g: 0, f: 0 }];
  const came = new Map();
  const gScore = new Map([[fromId, 0]]);
  const closed = new Set();
  while (open.length) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i;
    const cur = open.splice(bi, 1)[0];
    if (cur.id === toId) {
      const path = [];
      let id = toId;
      while (id !== fromId) {
        const prev = came.get(id);
        path.unshift({ cell: id, portal: prev.pt });
        id = prev.from;
      }
      path.unshift({ cell: fromId, portal: null });
      return path;
    }
    if (closed.has(cur.id)) continue;
    closed.add(cur.id);
    const tc = nav.cellMap[toId];
    for (const e of nav.edges[cur.id] || []) {
      if (closed.has(e.to)) continue;
      const ng = cur.g + e.dist;
      if (ng < (gScore.get(e.to) ?? Infinity)) {
        gScore.set(e.to, ng);
        came.set(e.to, { from: cur.id, pt: e.pt });
        const nc = nav.cellMap[e.to];
        const h = Math.hypot(nc.c[0] - tc.c[0], nc.c[1] - tc.c[1], nc.c[2] - tc.c[2]);
        open.push({ id: e.to, g: ng, f: ng + h * 0.85 });
      }
    }
  }
  return [{ cell: fromId, portal: null }];
}

export function cellPathToWaypoints(nav, path, destPoint) {
  const pts = [];
  for (let i = 1; i < path.length; i++) {
    const from = nav.cellMap[path[i - 1].cell];
    const edge = (nav.edges[from.id] || []).find((e) => e.to === path[i].cell);
    if (edge) pts.push(edge.pt);
    if (i < path.length - 1) {
      const c = nav.cellMap[path[i].cell].c;
      pts.push([c[0], c[1], c[2]]);
    }
  }
  if (destPoint) pts.push(destPoint);
  return pts;
}

const FACE_X = [0, -Math.SQRT1_2, 0, Math.SQRT1_2]; // facing +X

export function spawnPointForMatch(level, mode, index, team = 0) {
  if (mode === 'anarchy') {
    const list = level.arenaSpawns;
    return { p: [...list[index % list.length]], q: [...FACE_X] };
  }
  if (mode === 'team') {
    if (team === 1) {
      const list = level.teamSpawns && level.teamSpawns.length ? level.teamSpawns : level.arenaSpawns;
      return { p: [...list[index % list.length]], q: [...FACE_X] };
    }
    const list = level.startSpawns;
    const s = list[index % list.length];
    return { p: [...s.p], q: [...s.q] };
  }
  return { p: [...level.startSpawns[index % level.startSpawns.length].p], q: [...level.startSpawns[index % level.startSpawns.length].q] };
}

export function buildStartSpawns() {
  return START_SPAWNS.map((s) => ({ p: [...s.p], q: [...s.q] }));
}

export function createWorld(seed, mode = 'coop', difficulty = 'pilot', options = {}) {
  const rng = makeRng(seed);
  const diff = DIFFICULTIES[difficulty] || DIFFICULTIES.pilot;
  const opts = typeof options === 'string' ? { mapId: options } : (options || {});
  const rules = opts.rules || {};
  const map = getMapDef(opts.mapId) || MAP_DEFS[mode === 'coop' || mode === 'raid' ? 'abyss' : 'arena'];
  const cells = map.cells.map((c) => ({ ...c, c: [...c.c], h: [...c.h], portals: { ...c.portals } }));
  const cellById = Object.fromEntries(cells.map((c) => [c.id, c]));
  const nav = buildNav(cells);
  const jitter = (span) => (rng() * 2 - 1) * span;

  const pickups = [];
  for (const [cellId, type, x, y, z] of map.pickups) {
    const cell = cellById[cellId] || cells[0];
    pickups.push({
      id: pickups.length, type, cell: cellId, power: false,
      pos: [x + jitter(cellId === 'bay' ? 0 : 0.8), y, z + jitter(cellId === 'bay' ? 0 : 0.8)],
      active: true, respawnAt: 0,
    });
  }
  for (const pu of map.powerups || []) {
    pickups.push({
      id: pickups.length, type: pu.type, cell: pu.cell, power: true,
      pos: [...pu.pos], active: true, respawnAt: 0,
    });
  }

  // Match modifier (one per run) and crew-size scaling for PvE modes (Mine Run and Survival).
  const modifier = normalizeModifier(rules.modifier, mode);
  const pve = isPveMode(mode);
  const scale = pve ? crewScale(rules.crew || 1) : crewScale(1);
  const crewMul = pve ? scale : { reactor: 1, robotHp: 1, robotDmg: 1 };
  const botCount = Math.max(0, Math.min(MAX_BOTS, Math.floor(Number(rules.botCount) || 0)));
  const wingmen = pve ? Math.max(0, Math.min(MAX_WINGMEN, Math.floor(Number(rules.botCount) || 0))) : 0;
  let botDefs = [];
  if (mode === 'coop') {
    botDefs = map.botSpawns.map(([cellId, kind, ox, oy, oz]) => {
      const cell = cellById[cellId] || cells[0];
      const def = BOT_TYPES[kind];
      return {
        kind, cell: cellId,
        home: [cell.c[0] + ox + jitter(1.2), cell.c[1] + oy + jitter(0.8), cell.c[2] + oz + jitter(1.2)],
        maxHp: Math.round(def.hp * diff.hp * crewMul.robotHp), optional: def.optional,
      };
    }).filter((b) => !(difficulty === 'cadet' && b.optional));
  } else if (mode === 'survival') {
    // Wave robots stay dormant until the host starts their wave. The first wave uses 3 of them,
    // the final wave uses all 8. Homes stay inside rooms and clear of the reactor housing.
    const waveKinds = ['drone', 'wasp', 'drone', 'stinger', 'wasp', 'bulwark', 'driller', 'seeder'];
    const safeBoxes = makeCollisionBoxes(cells, 2.2);
    const homes = [];
    for (const base of map.arenaSpawns) {
      let home = [base[0] + jitter(1.2), base[1] + 2.5 + jitter(0.8), base[2] + jitter(1.2)];
      const rx = home[0] - map.reactorPos[0], ry = home[1] - map.reactorPos[1], rz = home[2] - map.reactorPos[2];
      const rd = Math.hypot(rx, ry, rz);
      if (rd < 13) {
        const shift = 14 / Math.max(1, rd);
        home = [map.reactorPos[0] + rx * shift, map.reactorPos[1] + ry * shift, map.reactorPos[2] + rz * shift];
      }
      if (insideBoxes(safeBoxes, home[0], home[1], home[2])) homes.push(home);
    }
    if (!homes.length) for (const p of map.arenaSpawns) homes.push([...p]);
    for (let i = 0; i < SURVIVAL.maxBots; i++) {
      const kind = waveKinds[i % waveKinds.length];
      const home = homes[(i * 3 + 1) % homes.length];
      botDefs.push({
        kind, cell: cellAtPoint(home, cells).id, home: [...home],
        maxHp: Math.round(BOT_TYPES[kind].hp * diff.hp * crewMul.robotHp),
        optional: false, wave: true, dormant: true,
      });
    }
  } else if (mode === 'raid') {
    // Leviathan Raid: one dormant Leviathan plus dormant escorts, woken by the host.
    const rc = cellById[map.reactorCell] || cells[cells.length - 1];
    const keepIn = (p, pad) => [
      Math.max(rc.c[0] - rc.h[0] + pad, Math.min(rc.c[0] + rc.h[0] - pad, p[0])),
      Math.max(rc.c[1] - rc.h[1] + pad, Math.min(rc.c[1] + rc.h[1] - pad, p[1])),
      Math.max(rc.c[2] - rc.h[2] + pad, Math.min(rc.c[2] + rc.h[2] - pad, p[2])),
    ];
    const ring = Math.min(Math.max(0, Math.min(rc.h[0], rc.h[2]) - 4), Math.max(9.6, Math.min(rc.h[0], rc.h[2]) * 0.52));
    const leviathanHome = keepIn([
      map.reactorPos[0] - ring * 0.65,
      map.reactorPos[1] + Math.min(4, rc.h[1] * 0.25),
      map.reactorPos[2] - ring * 0.75,
    ], 3.5);
    botDefs.push({
      kind: LEVIATHAN.kind, boss: true, dormant: true, raid: true, cell: rc.id, home: leviathanHome,
      maxHp: leviathanHp(rules.crew || 1), optional: false,
    });
    const escortKinds = ['wasp', 'drone'];
    for (let i = 0; i < LEVIATHAN.adds.escorts; i++) {
      const kind = escortKinds[i % escortKinds.length];
      const a = (i / LEVIATHAN.adds.escorts) * Math.PI * 2 + 0.7;
      const home = keepIn([
        map.reactorPos[0] + Math.cos(a) * ring,
        map.reactorPos[1] + (i % 2 ? 3.2 : -2.6),
        map.reactorPos[2] + Math.sin(a) * ring,
      ], 3.5);
      botDefs.push({
        kind, dormant: true, raidAdd: true, cell: rc.id, home,
        maxHp: Math.round(BOT_TYPES[kind].hp * diff.hp * crewMul.robotHp), optional: false,
      });
    }
  } else if (botCount > 0) {
    const kinds = ['drone', 'wasp', 'driller', 'stinger', 'bulwark', 'seeder', 'wasp', 'drone'];
    for (let i = 0; i < botCount; i++) {
      const kind = kinds[i % kinds.length];
      const base = map.arenaSpawns[(i * 3 + 2) % map.arenaSpawns.length];
      const home = [base[0] + jitter(2.5), base[1] + 2.5 + jitter(1.2), base[2] + jitter(2.5)];
      // Keep bots clear of the reactor housing on co-op capable maps.
      const rx = home[0] - map.reactorPos[0], ry = home[1] - map.reactorPos[1], rz = home[2] - map.reactorPos[2];
      const rd = Math.hypot(rx, ry, rz);
      if (rd < 13) {
        const shift = 14 / Math.max(1, rd);
        home[0] = map.reactorPos[0] + rx * shift; home[1] = map.reactorPos[1] + ry * shift; home[2] = map.reactorPos[2] + rz * shift;
      }
      botDefs.push({ kind, cell: cellAtPoint(home, cells).id, home, maxHp: Math.round(BOT_TYPES[kind].hp * diff.hp * 0.8), optional: false });
    }
  }
  // Mission rules: objective, multi-phase boss and environmental hazards.
  const objective = mode === 'coop' && (OBJECTIVE_IDS.includes(rules.objective) || rules.objective === HEIST.id) ? rules.objective : 'core';
  const bossEnabled = mode === 'coop' && rules.boss !== false && rules.boss !== 0;
  const hazardsEnabled = rules.hazards !== false && rules.hazards !== 0;
  if (bossEnabled) {
    const rc = cellById[map.reactorCell] || cells[cells.length - 1];
    const home = [rc.c[0] - rc.h[0] * 0.42, rc.c[1] + rc.h[1] * 0.3, rc.c[2] - rc.h[2] * 0.4];
    botDefs.push({ kind: BOSS.kind, boss: true, cell: rc.id, home, maxHp: Math.round(BOT_TYPES[BOSS.kind].hp * diff.hp * BOSS.hpMult * crewMul.robotHp), optional: false });
  }
  // Sudden Death: Survival's last wave wakes a dormant Core Warden Prime boss (the host wakes it).
  if (mode === 'survival') {
    const rc = cellById[map.reactorCell] || cells[cells.length - 1];
    const home = [rc.c[0] + rc.h[0] * 0.45, rc.c[1] + rc.h[1] * 0.25, rc.c[2] + rc.h[2] * 0.45];
    botDefs.push({
      kind: SUDDEN_DEATH.bossKind, boss: true, dormant: true, suddenDeath: true, cell: rc.id, home,
      maxHp: Math.round(BOT_TYPES[SUDDEN_DEATH.bossKind].hp * diff.hp * SUDDEN_DEATH.bossHpMult * crewMul.robotHp),
      optional: false,
    });
  }
  // Wingman drones: allied escort bots for PvE modes, launched with the crew.
  if (wingmen > 0) {
    const bay = cells.find((c) => c.kind === 'start') || cells[0];
    for (let i = 0; i < wingmen; i++) {
      const off = (i - (wingmen - 1) / 2) * 5;
      botDefs.push({
        kind: 'drone', ally: true, cell: bay.id,
        home: [bay.c[0] + off + jitter(0.6), bay.c[1] + 4, bay.c[2] + 6 + jitter(0.6)],
        maxHp: 60, optional: false,
      });
    }
  }
  botDefs.forEach((b, i) => { b.id = i; });
  const suddenBossDef = botDefs.find((b) => b.suddenDeath);
  const suddenDeathBossId = suddenBossDef ? suddenBossDef.id : null;

  const startSpawns = map.startSpawns.map((s) => ({ p: [...s.p], q: [...s.q] }));
  const arenaSpawns = map.arenaSpawns.map((p) => [...p]);
  const teamSpawns = (map.teamSpawns || map.arenaSpawns.slice(0, 8)).map((p) => [...p]);

  // Shield relays protect the reactor with a damage shield until both are destroyed.
  const reactorCell = cellById[map.reactorCell] || cells[cells.length - 1];
  const relaysEnabled = mode === 'raid' ? true : (mode === 'coop' && rules.relays !== false && objective !== 'drill');
  const relays = relaysEnabled ? [-1, 1].map((s, i) => ({
    id: i, hp: 120, maxHp: 120, alive: true,
    pos: [
      map.reactorPos[0] + s * reactorCell.h[0] * 0.58,
      map.reactorPos[1] + (i === 0 ? 1 : -1) * reactorCell.h[1] * 0.28,
      map.reactorPos[2] + s * reactorCell.h[2] * 0.5,
    ],
  })) : [];

  // Alternate objectives: recover a black box, or guard a mining drill while it cores the reactor.
  const blackbox = objective === 'blackbox' ? (() => {
    const pick = cells.find((c) => ['vault', 'storeroom', 'pump'].includes(c.id)) || cells.find((c) => c.kind !== 'start' && c.kind !== 'tunnel' && c.id !== reactorCell.id) || cells[0];
    return { cell: pick.id, pos: [pick.c[0], pick.c[1] - pick.h[1] * 0.22, pick.c[2]], radius: BLACKBOX_RADIUS };
  })() : null;
  const drill = objective === 'drill' ? (() => {
    const sc = cells.find((c) => c.kind === 'start') || cells[0];
    return { cell: sc.id, pos: [sc.c[0] + sc.h[0] * 0.45, sc.c[1] - sc.h[1] * 0.3, sc.c[2] - sc.h[2] * 0.25], radius: 30, seconds: DRILL_SECONDS };
  })() : null;
  // Core Heist: the loose reactor core a pilot must carry to the landing bay.
  const core = objective === HEIST.id ? {
    pos: [map.reactorPos[0], map.reactorPos[1] - 2, map.reactorPos[2] + Math.min(6, reactorCell.h[2] * 0.3)],
    active: false, radius: HEIST.pickupRadius,
  } : null;

  // Optional bonus objective: a hidden intel core in a side room, away from the main objective.
  let intel = null;
  if (pve) {
    const intelKinds = ['vault', 'storeroom', 'pump', 'gallery', 'armory', 'workshop'];
    const candidates = cells.filter((c) => intelKinds.includes(c.kind) && c.id !== reactorCell.id && (!blackbox || c.id !== blackbox.cell));
    if (candidates.length) {
      const intelRng = makeRng((seed ^ 0x1a7e1) >>> 0);
      const pick = candidates[Math.min(candidates.length - 1, Math.floor(intelRng() * candidates.length))];
      intel = {
        cell: pick.id,
        pos: [pick.c[0] + pick.h[0] * 0.3, pick.c[1] + pick.h[1] * 0.15, pick.c[2] - pick.h[2] * 0.3],
        radius: INTEL.radius,
      };
    }
  }

  // Environmental hazards are deterministic per seed and cell layout.
  // Hazard surge doubles how many zones are placed.
  const hazards = [];
  if (hazardsEnabled) {
    const zoneCells = cells.filter((c) => c.kind !== 'start' && c.kind !== 'tunnel' && c.kind !== 'reactor');
    for (let i = zoneCells.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [zoneCells[i], zoneCells[j]] = [zoneCells[j], zoneCells[i]];
    }
    const types = Object.values(HAZARD_TYPES);
    const count = Math.min(types.length, zoneCells.length);
    const total = modifier === 'hazard' ? Math.min(zoneCells.length * 2, count * 2) : count;
    for (let i = 0; i < total; i++) {
      const cell = zoneCells[i % zoneCells.length];
      const t = types[i % types.length];
      const radius = Math.min(t.radius, Math.min(cell.h[0], cell.h[2]) * 0.5);
      hazards.push({
        id: hazards.length, type: t.id, name: t.name, cell: cell.id,
        pos: [cell.c[0] + jitter(2), cell.c[1] + jitter(1.5), cell.c[2] + jitter(2)],
        radius, dps: t.dps, slow: t.slow || 0, color: t.hex, css: t.color,
      });
    }
  }

  // Destructible props: fuel tanks and supply crates inside rooms, clear of hazards and key points.
  // Placed from a separate seeded RNG so existing modes keep their old layouts exactly.
  const props = [];
  if (mode === 'coop' || mode === 'raid' || mode === 'survival' || mode === 'anarchy' || mode === 'team') {
    const propRng = makeRng((Number(seed) ^ 0x5070c0de) >>> 0);
    const fuelCount = Math.round(PROPS.count * PROPS.fuelShare);
    const propCells = cells.filter((c) => c.kind !== 'start' && c.kind !== 'tunnel' && c.kind !== 'reactor');
    const candidates = (relaxed) => {
      const out = [];
      for (const cell of propCells) {
        const margin = relaxed ? 3.5 : 5;
        for (const fx of [-0.72, -0.36, 0, 0.36, 0.72]) {
          for (const fz of [-0.72, -0.36, 0, 0.36, 0.72]) {
            for (const fy of [-0.25, 0.2]) {
              const x = cell.c[0] + fx * Math.max(0, cell.h[0] - margin);
              const y = cell.c[1] + fy * Math.max(0, cell.h[1] - margin);
              const z = cell.c[2] + fz * Math.max(0, cell.h[2] - margin);
              const dist = (p) => Math.hypot(x - p[0], y - p[1], z - p[2]);
              if (dist(map.reactorPos) <= (relaxed ? 8.5 : 12)) continue;
              if (dist(map.exitPos) <= (relaxed ? 6 : 9)) continue;
              if (relays.some((r) => Math.hypot(x - r.pos[0], y - r.pos[1], z - r.pos[2]) <= (relaxed ? 5.5 : 7))) continue;
              if (hazards.some((h) => h.cell === cell.id && dist(h.pos) <= h.radius + (relaxed ? 3.2 : 5.2))) continue;
              if (core && dist(core.pos) <= 5) continue;
              out.push([x, y, z, cell.id]);
            }
          }
        }
      }
      return out;
    };
    const place = (strictGap) => {
      const pool = candidates(!strictGap);
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(propRng() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      while (props.length < PROPS.count && pool.length) {
        const type = props.length < fuelCount ? 'fuel' : 'crate';
        const def = PROPS[type];
        const gap = strictGap ? def.radius + 4.5 : def.radius + 1.2;
        let idx = -1;
        for (let i = 0; i < pool.length; i++) {
          const c = pool[i];
          if (props.some((p) => Math.hypot(c[0] - p.pos[0], c[1] - p.pos[1], c[2] - p.pos[2]) <= gap)) continue;
          idx = i; break;
        }
        if (idx < 0) break;
        const [x, y, z, cellId] = pool.splice(idx, 1)[0];
        props.push({ id: `prop-${props.length}`, type, cell: cellId, pos: [x, y, z], hp: def.hp, maxHp: def.hp });
      }
    };
    place(true);
    if (props.length < PROPS.count) place(false);
  }

  const roomLights = cells.filter((c) => c.kind !== 'tunnel').map((c) => ({
    cell: c.id, pos: [...c.c], color: LIGHT_COLORS[c.kind] || 0x88bbff,
  }));

  const killLimit = pve ? 0 : Math.max(KILL_LIMIT_MIN, Math.min(KILL_LIMIT_MAX, Math.floor(Number(rules.killLimit) || KILL_LIMIT)));
  const roundMinutes = pve ? 0 : Math.max(0, Math.min(30, Math.floor(rules.roundMinutes === undefined ? 6 : Number(rules.roundMinutes) || 0)));

  return {
    seed, mode, difficulty, mapId: map.id, mapName: map.name, cells, cellById, nav, pickups, bots: botDefs,
    startSpawns, arenaSpawns, teamSpawns, roomLights,
    reactorHp: Math.max(1, Math.round(diff.reactor * crewMul.reactor)),
    reactorPos: [...map.reactorPos], reactorCellId: map.reactorCell,
    exitPos: [...map.exitPos], exitCellId: map.exitCell,
    relays, relaysEnabled,
    objective, bossEnabled, hazardsEnabled, hazards, blackbox, drill, intel,
    raid: mode === 'raid', props, core, suddenDeathBossId,
    modifier, maxShield: modifier === 'shield' ? 55 : SHIP_MAX_SHIELD,
    hazardDamageMult: modifier === 'hazard' ? 1.5 : 1,
    crewScale: scale, wingmen,
    escapeSeconds: modifier === 'meltdown' ? 45 : ESCAPE_SECONDS,
    killLimit, roundSeconds: roundMinutes * 60, roundMinutes, botCount: pve ? 0 : botCount,
    survival: mode === 'survival' ? {
      waves: SURVIVAL.waves, baseBots: SURVIVAL.baseBots, intermission: SURVIVAL.intermission, firstDelay: SURVIVAL.firstDelay,
    } : null,
    diff, startedAt: 0,
  };
}

export const LIGHT_COLORS = {
  start: 0x5ee8ff,
  tunnel: 0x9a8f80,
  hall: 0xffa25e,
  workshop: 0x93f06a,
  pump: 0xff8d4a,
  gallery: 0x76c8ff,
  armory: 0xff5a5a,
  vault: 0x65e6d2,
  ante: 0xb58cff,
  reactor: 0xff4258,
};

export function initialPickupState(world) {
  return world.pickups.map((p) => ({ id: p.id, active: true, respawnAt: 0 }));
}

export function defaultPlayerState(spawn) {
  return {
    p: [...spawn.p],
    q: [...spawn.q],
    v: [0, 0, 0],
    shield: SHIP_MAX_SHIELD,
    energy: SHIP_MAX_ENERGY,
    boost: 100,
    alive: 1,
    flags: 0,
    weapon: 0,
    secondary: 0,
  };
}

export function shotSpec(w) {
  return WEAPONS[w] || WEAPONS[0];
}
