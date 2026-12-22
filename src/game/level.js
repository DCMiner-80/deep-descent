// The hand-built mine layout plus deterministic helpers used by every peer.
import {
  BOT_TYPES, DIFFICULTIES, ESCAPE_SECONDS, SHIP_MAX_ENERGY, SHIP_MAX_SHIELD, WEAPONS,
} from '../shared/config.js';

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
  // nearest cell by distance to its box (helps at exact seams)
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
    // Cell centres count as safe even for tiny tunnels.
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
      const other = cellMap[to];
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

// Turn a cell path into world waypoints, starting with the portal out of the current cell.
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

export function spawnPointForMatch(level, mode, index) {
  if (mode === 'anarchy') {
    const list = level.arenaSpawns;
    return { p: list[index % list.length], q: [0, -Math.SQRT1_2, 0, Math.SQRT1_2] };
  }
  return level.startSpawns[index % level.startSpawns.length];
}

export function buildStartSpawns() {
  return START_SPAWNS.map((s) => ({ p: [...s.p], q: [...s.q] }));
}

export function createWorld(seed, mode = 'coop', difficulty = 'pilot') {
  const rng = makeRng(seed);
  const diff = DIFFICULTIES[difficulty] || DIFFICULTIES.pilot;
  const cells = CELLS.map((c) => ({ ...c, c: [...c.c], h: [...c.h], portals: { ...c.portals } }));
  const nav = buildNav(cells);
  const jitter = (span) => (rng() * 2 - 1) * span;

  const pickups = PICKUP_DEFS.map(([cellId, type, x, y, z], i) => {
    const cell = CELL_BY_ID[cellId];
    return {
      id: i, type, cell: cellId,
      pos: [x + jitter(cellId === 'bay' ? 0 : 0.8), y, z + jitter(cellId === 'bay' ? 0 : 0.8)],
      active: true, respawnAt: 0,
    };
  });

  let bots = [];
  if (mode === 'coop') {
    bots = BOT_SPAWNS.map(([cellId, kind, ox, oy, oz], index) => {
      const cell = CELL_BY_ID[cellId];
      const def = BOT_TYPES[kind];
      return {
        id: index,
        kind,
        cell: cellId,
        home: [cell.c[0] + ox + jitter(1.2), cell.c[1] + oy + jitter(0.8), cell.c[2] + oz + jitter(1.2)],
        maxHp: Math.round(def.hp * diff.hp),
        optional: def.optional,
      };
    }).filter((b) => !(difficulty === 'cadet' && b.optional));
    // Stable ids after filtering.
    bots.forEach((b, i) => { b.id = i; });
  }

  const startSpawns = buildStartSpawns();
  const arenaSpawns = ARENA_SPAWNS.map((p) => [...p]);

  const roomLights = cells.filter((c) => c.kind !== 'tunnel').map((c) => ({
    cell: c.id, pos: [...c.c], color: LIGHT_COLORS[c.kind] || 0x88bbff,
  }));

  return {
    seed, mode, difficulty, cells, nav, pickups, bots, startSpawns, arenaSpawns, roomLights,
    reactorHp: Math.round(diff.reactor),
    escapeSeconds: ESCAPE_SECONDS,
    killLimit: mode === 'anarchy' ? 15 : 0,
    diff,
    startedAt: 0,
  };
}

export const LIGHT_COLORS = {
  start: 0x5ee8ff,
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
