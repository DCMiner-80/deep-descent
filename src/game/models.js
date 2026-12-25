// Procedural art: mine shell, ships, robots, reactor, pickups and glow helpers.
// Everything is generated from geometry and canvas textures, so there are no
// external model or image downloads at runtime.
import * as THREE from 'three';
import {
  CELLS, CELL_BY_ID, FACE_KEYS, EXIT_POS, REACTOR_POS, LIGHT_COLORS, makeRng, hashString,
} from './level.js';
import { PROPS, LEVIATHAN } from '../shared/epic.js';

const TAU = Math.PI * 2;
const texCache = new Map();
const matCache = new Map();

export function glowTexture(color = '#ffffff') {
  const key = `glow:${color}`;
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.42, color);
  grad.addColorStop(0.72, hexA(color, 0.25));
  grad.addColorStop(1, hexA(color, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData.shared = true; // cached and reused by many materials
  texCache.set(key, tex);
  return tex;
}

function hexA(hex, alpha) {
  if (hex.startsWith('#')) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  if (hex.startsWith('rgb')) return hex.replace(/rgba?\(([^)]+)\)/, (_, body) => {
    const parts = body.split(',').map((s) => s.trim());
    return `rgba(${parts[0]},${parts[1]},${parts[2]},${alpha})`;
  });
  return `rgba(255,255,255,${alpha})`;
}

export function cssColor(color) {
  return '#' + new THREE.Color(color).getHexString();
}

export function makeGlowSprite(color, size = 4, opacity = 0.9) {
  const css = typeof color === 'number' ? cssColor(color) : color;
  const mat = new THREE.SpriteMaterial({
    map: glowTexture(css), color: 0xffffff, transparent: true, opacity,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.setScalar(size);
  return sprite;
}

export function disposeObject(obj) {
  obj.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m && m.userData && m.userData.shared) continue;
        if (m && m.dispose) {
          // Free a texture that belongs only to this object (bot bars, exit signs, glow sprites).
          const map = m.map;
          if (map && map.dispose && !(map.userData && map.userData.shared)) map.dispose();
          m.dispose();
        }
      }
    }
  });
  if (obj.parent) obj.parent.remove(obj);
}

// ---------------------------------------------------------------------------
// Canvas textures & wall palettes
// ---------------------------------------------------------------------------

const PALETTES = {
  start: { base: '#1a3442', dark: '#0b1822', light: '#2d5f70', accent: '#4be8ff', steel: '#6a8a99', stripe: '#f4b63f' },
  tunnel: { base: '#33271f', dark: '#130e0b', light: '#594235', accent: '#ff9a4d', steel: '#7d6a5e', stripe: '#e6a23c' },
  hall: { base: '#1c2d3e', dark: '#0b131c', light: '#335472', accent: '#ffb14a', steel: '#8b9cad', stripe: '#ffc857' },
  workshop: { base: '#1e3028', dark: '#0b1511', light: '#38594a', accent: '#8df06f', steel: '#8ea69a', stripe: '#f0cf4a' },
  pump: { base: '#3a2420', dark: '#170b09', light: '#643c33', accent: '#ff7b42', steel: '#a48274', stripe: '#ffb347' },
  gallery: { base: '#1d2b3b', dark: '#0a111a', light: '#385270', accent: '#6fc7ff', steel: '#91a7bd', stripe: '#9fd8ff' },
  armory: { base: '#351b22', dark: '#16080c', light: '#5e2d38', accent: '#ff4f5e', steel: '#a9848a', stripe: '#ffcc57' },
  vault: { base: '#16312f', dark: '#071413', light: '#2c5c56', accent: '#58f0d5', steel: '#86aaa4', stripe: '#f3c24c' },
  ante: { base: '#241f3d', dark: '#0d0a1a', light: '#42386c', accent: '#b58cff', steel: '#9e94bd', stripe: '#ffce5c' },
  reactor: { base: '#3a1720', dark: '#16060a', light: '#662633', accent: '#ff3d56', steel: '#a77d85', stripe: '#ffb347' },
};

function textureCanvas(key, draw, { linear = false } = {}) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  draw(g, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  // Colour maps are sRGB; bump/roughness data maps stay linear.
  tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  if (!linear) tex.anisotropy = 8;
  tex.userData.shared = true; // used by cached, shared room materials
  return tex;
}

function panelArt(g, pal, rng, mode) {
  const S = 256;
  g.fillStyle = mode === 'ceil' ? shade(pal.dark, -8) : mode === 'floor' ? shade(pal.dark, 8) : pal.base;
  g.fillRect(0, 0, S, S);
  // subtle noise mottling
  for (let i = 0; i < 900; i++) {
    const x = rng() * S, y = rng() * S;
    g.fillStyle = rng() > 0.5 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.055)';
    g.fillRect(x, y, 1 + rng() * 5, 1 + rng() * 3);
  }
  const cols = 2, rows = 2, cw = S / cols, ch = S / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * cw, y = r * ch;
      const grad = g.createLinearGradient(x, y, x + cw, y + ch);
      const base = mode === 'ceil' ? shade(pal.dark, 12) : mode === 'floor' ? shade(pal.base, -10) : pal.base;
      grad.addColorStop(0, shade(base, 18));
      grad.addColorStop(0.5, base);
      grad.addColorStop(1, shade(base, -14));
      g.fillStyle = grad;
      g.fillRect(x + 4, y + 4, cw - 8, ch - 8);
      // bevel
      g.strokeStyle = 'rgba(255,255,255,0.17)';
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(x + 5, y + ch - 5); g.lineTo(x + 5, y + 5); g.lineTo(x + cw - 5, y + 5); g.stroke();
      g.strokeStyle = 'rgba(0,0,0,0.55)';
      g.beginPath(); g.moveTo(x + cw - 5, y + 5); g.lineTo(x + cw - 5, y + ch - 5); g.lineTo(x + 5, y + ch - 5); g.stroke();
      // rivets
      g.fillStyle = pal.steel;
      for (const [rx, ry] of [[12, 12], [cw - 14, 12], [12, ch - 14], [cw - 14, ch - 14]]) {
        g.beginPath(); g.arc(x + rx, y + ry, 2, 0, TAU); g.fill();
        g.fillStyle = 'rgba(0,0,0,0.45)'; g.beginPath(); g.arc(x + rx + 1, y + ry + 1, 1, 0, TAU); g.fill();
        g.fillStyle = pal.steel;
      }
    }
  }
  // seams
  g.strokeStyle = pal.dark; g.lineWidth = 6;
  g.beginPath(); g.moveTo(0, ch); g.lineTo(S, ch); g.moveTo(cw, 0); g.lineTo(cw, S); g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.09)'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, ch + 4); g.lineTo(S, ch + 4); g.moveTo(cw + 4, 0); g.lineTo(cw + 4, S); g.stroke();

  if (mode === 'wall') {
    // industrial details: vents, access hatch, hazard marks, color bands
    const style = Math.floor(rng() * 4);
    if (style === 0) {
      // vent grille
      g.fillStyle = pal.dark; g.fillRect(24, 168, 84, 46);
      g.fillStyle = 'rgba(255,255,255,0.12)';
      for (let i = 0; i < 5; i++) g.fillRect(30, 176 + i * 7, 72, 2);
      g.strokeStyle = pal.steel; g.lineWidth = 3; g.strokeRect(24, 168, 84, 46);
    } else if (style === 1) {
      // hazard stripe panel
      g.save(); g.beginPath(); g.rect(150, 144, 86, 22); g.clip();
      g.fillStyle = pal.accent; g.fillRect(150, 144, 86, 22);
      g.fillStyle = pal.dark;
      for (let i = -30; i < 120; i += 18) {
        g.beginPath(); g.moveTo(150 + i, 166); g.lineTo(150 + i + 9, 166); g.lineTo(150 + i + 26, 144); g.lineTo(150 + i + 17, 144); g.closePath(); g.fill();
      }
      g.restore();
      g.strokeStyle = pal.steel; g.lineWidth = 2; g.strokeRect(150, 144, 86, 22);
    } else if (style === 2) {
      // inset terminal with glowing bars
      g.fillStyle = pal.dark; g.fillRect(152, 156, 78, 50);
      g.strokeStyle = pal.steel; g.lineWidth = 2; g.strokeRect(152, 156, 78, 50);
      for (let i = 0; i < 4; i++) {
        g.fillStyle = i === 2 ? '#ffcf5a' : pal.accent;
        g.globalAlpha = 0.65 + rng() * 0.3;
        g.fillRect(160, 164 + i * 9, 20 + rng() * 40, 4);
      }
      g.globalAlpha = 1;
    } else {
      // pipes
      g.strokeStyle = shade(pal.dark, 24); g.lineWidth = 8;
      g.beginPath(); g.moveTo(40, 256); g.lineTo(40, 196); g.quadraticCurveTo(40, 182, 56, 182); g.lineTo(112, 182); g.stroke();
      g.strokeStyle = 'rgba(255,255,255,0.14)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(37, 256); g.lineTo(37, 198); g.stroke();
    }
    // color ID band
    g.fillStyle = pal.accent;
    g.globalAlpha = 0.8;
    g.fillRect(16, 42, 6, 66);
    g.globalAlpha = 1;
    g.fillStyle = shade(pal.dark, 14);
    g.fillRect(28, 42, 4, 66);
  } else if (mode === 'floor') {
    // floor chevrons / tread plates
    g.strokeStyle = 'rgba(255,255,255,0.08)'; g.lineWidth = 2;
    for (let i = 0; i < 8; i++) {
      for (let j = 0; j < 8; j++) g.strokeRect(14 + i * 30, 14 + j * 30, 20, 20);
    }
    g.fillStyle = pal.accent; g.globalAlpha = 0.55;
    g.fillRect(0, 120, 8, 16); g.fillRect(248, 120, 8, 16);
    g.globalAlpha = 1;
  } else {
    // ceiling light panels
    g.fillStyle = shade(pal.dark, -2); g.fillRect(66, 66, 124, 124);
    g.strokeStyle = pal.steel; g.lineWidth = 4; g.strokeRect(66, 66, 124, 124);
    g.fillStyle = pal.accent; g.globalAlpha = 0.34;
    g.fillRect(82, 82, 92, 92);
    g.globalAlpha = 0.7; g.fillStyle = '#ffffff';
    g.fillRect(94, 94, 68, 8); g.fillRect(94, 158, 68, 8);
    g.globalAlpha = 1;
  }
  // scratches
  g.strokeStyle = 'rgba(255,255,255,0.07)'; g.lineWidth = 1;
  for (let i = 0; i < 10; i++) {
    const x = rng() * S, y = rng() * S;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rng() - 0.5) * 34, y + (rng() - 0.5) * 20); g.stroke();
  }
}

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.max(0, Math.min(255, ((n >> 16) & 255) + amt));
  const g = Math.max(0, Math.min(255, ((n >> 8) & 255) + amt));
  const b = Math.max(0, Math.min(255, (n & 255) + amt));
  return `rgb(${r},${g},${b})`;
}

// Greyscale bump art that matches panelArt's 2x2 plate layout. Seams sink in, plates bulge a
// little, rivets and vents catch the light. Used as a bumpMap on the shared room materials.
function bumpArt(g, rng, mode) {
  const S = 256;
  g.fillStyle = '#808080';
  g.fillRect(0, 0, S, S);
  // fine grain noise
  for (let i = 0; i < 1400; i++) {
    const v = 112 + Math.floor(rng() * 34);
    g.fillStyle = `rgb(${v},${v},${v})`;
    g.fillRect(rng() * S, rng() * S, 1 + rng() * 4, 1 + rng() * 3);
  }
  const cw = S / 2, ch = S / 2;
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 2; c++) {
      const x = c * cw, y = r * ch;
      // plate face: slightly raised in the middle, darker toward the edges
      const grad = g.createRadialGradient(x + cw / 2, y + ch / 2, 8, x + cw / 2, y + ch / 2, cw * 0.72);
      grad.addColorStop(0, 'rgba(255,255,255,0.22)');
      grad.addColorStop(0.65, 'rgba(255,255,255,0.04)');
      grad.addColorStop(1, 'rgba(0,0,0,0.28)');
      g.fillStyle = grad;
      g.fillRect(x + 5, y + 5, cw - 10, ch - 10);
      // bevel: top/left catch light, bottom/right sit in shadow
      g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(x + 5, y + ch - 6); g.lineTo(x + 5, y + 5); g.lineTo(x + cw - 6, y + 5); g.stroke();
      g.strokeStyle = 'rgba(0,0,0,0.6)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(x + cw - 5, y + 5); g.lineTo(x + cw - 5, y + ch - 5); g.lineTo(x + 5, y + ch - 5); g.stroke();
      // rivets: dark dimples with a bright lip
      for (const [rx, ry] of [[12, 12], [cw - 14, 12], [12, ch - 14], [cw - 14, ch - 14]]) {
        g.fillStyle = 'rgba(0,0,0,0.65)'; g.beginPath(); g.arc(x + rx, y + ry, 3, 0, TAU); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.55)'; g.beginPath(); g.arc(x + rx - 1, y + ry - 1, 1.3, 0, TAU); g.fill();
      }
      if (mode === 'wall' && rng() < 0.55) {
        // recessed vent grille or hatch
        const gx = x + 22, gy = y + 24;
        g.fillStyle = 'rgba(0,0,0,0.5)'; g.fillRect(gx, gy, 76, 40);
        g.strokeStyle = 'rgba(255,255,255,0.4)'; g.lineWidth = 2; g.strokeRect(gx - 1, gy - 1, 78, 42);
      } else if (mode === 'floor') {
        // tread plate squares
        g.strokeStyle = 'rgba(0,0,0,0.42)'; g.lineWidth = 2;
        for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) g.strokeRect(x + 12 + i * 28, y + 12 + j * 28, 19, 19);
      }
    }
  }
  // deep seams between plates
  g.strokeStyle = 'rgba(0,0,0,0.85)'; g.lineWidth = 7;
  g.beginPath(); g.moveTo(0, ch); g.lineTo(S, ch); g.moveTo(cw, 0); g.lineTo(cw, S); g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1.5;
  g.beginPath(); g.moveTo(0, ch + 5); g.lineTo(S, ch + 5); g.moveTo(cw + 5, 0); g.lineTo(cw + 5, S); g.stroke();
}

// Shared plating relief for ship hulls (reused by every ship).
function hullBumpTexture() {
  const key = 'ship:hullBump';
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const rng = makeRng(0x51f7);
  g.fillStyle = '#808080'; g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 500; i++) {
    const v = 114 + Math.floor(rng() * 30);
    g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(rng() * 128, rng() * 128, 1 + rng() * 3, 1 + rng() * 2);
  }
  g.strokeStyle = 'rgba(0,0,0,0.72)'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(0, 44); g.lineTo(128, 44); g.moveTo(0, 92); g.lineTo(128, 92); g.moveTo(64, 0); g.lineTo(64, 128); g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.45)'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, 46); g.lineTo(128, 46); g.moveTo(0, 94); g.lineTo(128, 94); g.moveTo(66, 0); g.lineTo(66, 128); g.stroke();
  g.fillStyle = 'rgba(0,0,0,0.55)';
  for (let x = 8; x < 128; x += 16) { g.beginPath(); g.arc(x, 40, 1.4, 0, TAU); g.fill(); g.beginPath(); g.arc(x, 88, 1.4, 0, TAU); g.fill(); }
  for (let i = 0; i < 4; i++) { g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect(10, 54 + i * 6, 30, 2); }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.repeat.set(2, 2);
  tex.userData.shared = true;
  texCache.set(key, tex);
  return tex;
}

export function kindMaterials(kind) {
  if (matCache.has(kind)) return matCache.get(kind);
  const pal = PALETTES[kind] || PALETTES.start;
  const seed = hashString(kind);
  const wallTex = textureCanvas(`${kind}:wall`, (g) => panelArt(g, pal, makeRng(seed + 11), 'wall'));
  const floorTex = textureCanvas(`${kind}:floor`, (g) => panelArt(g, pal, makeRng(seed + 23), 'floor'));
  const ceilTex = textureCanvas(`${kind}:ceil`, (g) => panelArt(g, pal, makeRng(seed + 37), 'ceil'));
  // Matching linear bump maps give the plates, seams and rivets real light relief.
  const wallBump = textureCanvas(`${kind}:wallBump`, (g) => bumpArt(g, makeRng(seed + 51), 'wall'), { linear: true });
  const floorBump = textureCanvas(`${kind}:floorBump`, (g) => bumpArt(g, makeRng(seed + 67), 'floor'), { linear: true });
  const ceilBump = textureCanvas(`${kind}:ceilBump`, (g) => bumpArt(g, makeRng(seed + 83), 'ceil'), { linear: true });
  const tile = kind === 'tunnel' ? 6.5 : 7.5;
  for (const t of [wallTex, floorTex, ceilTex, wallBump, floorBump, ceilBump]) t.repeat.set(1 / tile, 1 / tile);
  const std = (map, extra = {}) => {
    const m = new THREE.MeshStandardMaterial({
      map, roughness: 0.74, metalness: 0.38, side: THREE.DoubleSide,
      color: 0xffffff, emissive: 0x000000, ...extra,
    });
    m.userData.shared = true; // materials are cached per kind and reused across matches
    return m;
  };
  const set = {
    pal, accentColor: new THREE.Color(pal.accent),
    wall: std(wallTex, { bumpMap: wallBump, bumpScale: 0.85 }),
    floor: std(floorTex, { roughness: 0.82, metalness: 0.3, color: 0xd7dde2, bumpMap: floorBump, bumpScale: 1.0 }),
    ceil: std(ceilTex, { roughness: 0.8, metalness: 0.25, color: 0xc2c9d2, bumpMap: ceilBump, bumpScale: 0.7 }),
  };
  matCache.set(kind, set);
  return set;
}

function sharedMat(color, opts = {}) {
  const key = `${color}:${JSON.stringify(opts)}`;
  if (matCache.has(key)) return matCache.get(key);
  const mat = new THREE.MeshStandardMaterial({
    color, roughness: 0.55, metalness: 0.65, ...opts,
  });
  mat.userData.shared = true;
  matCache.set(key, mat);
  return mat;
}

function emissiveMat(color, intensity = 1.4, opts = {}) {
  const key = `em:${color}:${intensity}:${JSON.stringify(opts)}`;
  if (matCache.has(key)) return matCache.get(key);
  const col = new THREE.Color(color);
  const mat = new THREE.MeshBasicMaterial({ color: col, toneMapped: false, ...opts });
  mat.userData.shared = true;
  matCache.set(key, mat);
  return mat;
}

// ---------------------------------------------------------------------------
// Mine shell
// ---------------------------------------------------------------------------

const FACE_BASIS = {
  px: { u: [0, 0, 1], v: [0, 1, 0], n: [-1, 0, 0], center: (c, h) => [c[0] + h[0], c[1], c[2]], W: (h) => h[2] * 2, H: (h) => h[1] * 2 },
  nx: { u: [0, 0, -1], v: [0, 1, 0], n: [1, 0, 0], center: (c, h) => [c[0] - h[0], c[1], c[2]], W: (h) => h[2] * 2, H: (h) => h[1] * 2 },
  py: { u: [1, 0, 0], v: [0, 0, 1], n: [0, -1, 0], center: (c, h) => [c[0], c[1] + h[1], c[2]], W: (h) => h[0] * 2, H: (h) => h[2] * 2 },
  ny: { u: [1, 0, 0], v: [0, 0, -1], n: [0, 1, 0], center: (c, h) => [c[0], c[1] - h[1], c[2]], W: (h) => h[0] * 2, H: (h) => h[2] * 2 },
  pz: { u: [-1, 0, 0], v: [0, 1, 0], n: [0, 0, -1], center: (c, h) => [c[0], c[1], c[2] + h[2]], W: (h) => h[0] * 2, H: (h) => h[1] * 2 },
  nz: { u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1], center: (c, h) => [c[0], c[1], c[2] - h[2]], W: (h) => h[0] * 2, H: (h) => h[1] * 2 },
};

function basisMatrix(u, v, n, origin) {
  return new THREE.Matrix4().makeBasis(
    new THREE.Vector3(...u), new THREE.Vector3(...v), new THREE.Vector3(...n),
  ).setPosition(...origin);
}

function wallShape(W, H, portal) {
  const s = new THREE.Shape();
  s.moveTo(-W / 2, -H / 2); s.lineTo(W / 2, -H / 2); s.lineTo(W / 2, H / 2); s.lineTo(-W / 2, H / 2); s.closePath();
  if (portal) {
    const w = portal.w || 12, h = portal.h || 12;
    // open when the whole face is a doorway (tunnels)
    if (W - w < 0.2 && H - h < 0.2) return null;
    const hole = new THREE.Path();
    const hw = Math.min(w, W - 0.2) / 2, hh = Math.min(h, H - 0.4) / 2;
    hole.moveTo(-hw, -hh); hole.lineTo(-hw, hh); hole.lineTo(hw, hh); hole.lineTo(hw, -hh); hole.closePath();
    s.holes.push(hole);
  }
  return s;
}

function makeBox(w, h, d, mat) {
  return new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
}

function addPortalTrim(parent, face, basis, cell, destKind) {
  const { u, v, n, center } = basis;
  const h = cell.h;
  const W = basis.W(h), H = basis.H(h);
  const w = 12, hh = 12;
  const accent = (PALETTES[destKind] || PALETTES.start).accent;
  const frameMat = sharedMat(0x10151b, { roughness: 0.45, metalness: 0.8 });
  const glowMat = emissiveMat(accent, 1);
  const group = new THREE.Group();
  const origin = center(cell.c, h).map((x, i) => x + n[i] * 0.12);
  group.applyMatrix4(basisMatrix(u, v, n, origin));
  // Frame rails are only added where there is wall around the opening.
  const addRail = (sx, sy, px, py, mat) => {
    if (px - sx / 2 < -W / 2 - 0.05 && sx > W) return;
    const box = makeBox(sx, sy, 0.42, mat);
    box.position.set(px, py, 0.08);
    group.add(box);
  };
  const railT = 0.46;
  addRail(w + 1.1, railT, 0, hh / 2 + railT / 2, frameMat);
  addRail(w + 1.1, railT, 0, -hh / 2 - railT / 2, frameMat);
  addRail(railT, hh + 0.4, -w / 2 - railT / 2, 0, frameMat);
  addRail(railT, hh + 0.4, w / 2 + railT / 2, 0, frameMat);
  // Glowing inner trim
  const glow = 0.16;
  const g1 = makeBox(w - 0.5, glow, 0.5, glowMat); g1.position.set(0, hh / 2 - 0.12, 0.14); group.add(g1);
  const g2 = makeBox(w - 0.5, glow, 0.5, glowMat); g2.position.set(0, -hh / 2 + 0.12, 0.14); group.add(g2);
  const g3 = makeBox(glow, hh - 0.3, 0.5, glowMat); g3.position.set(-w / 2 + 0.12, 0, 0.14); group.add(g3);
  const g4 = makeBox(glow, hh - 0.3, 0.5, glowMat); g4.position.set(w / 2 - 0.12, 0, 0.14); group.add(g4);
  // Hazard corner blocks
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const block = makeBox(1.1, 1.1, 0.55, frameMat);
    block.position.set(sx * (w / 2 + 0.24), sy * (hh / 2 + 0.24), 0.16); group.add(block);
    const lamp = makeBox(0.42, 0.2, 0.58, emissiveMat(0xffc857, 1));
    lamp.position.set(sx * (w / 2 + 0.24), sy * (hh / 2 + 0.24), 0.22); group.add(lamp);
  }
  parent.add(group);
}

function addTunnelStrip(parent, cell, mats) {
  const [cx, cy, cz] = cell.c; const [hx, hy, hz] = cell.h;
  const isX = hx > hy && hx > hz, isY = hy > hx && hy > hz;
  const len = isX ? hx * 2 : isY ? hy * 2 : hz * 2;
  const col = mats.accentColor;
  const mat = emissiveMat(col.getHex(), 1, { transparent: true, opacity: 0.85 });
  const d = 0.36;
  if (isY) {
    // shaft: four corner light rails
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const m = makeBox(0.12, len - 1.5, 0.12, mat);
      m.position.set(cx + sx * (hx - 0.5), cy, cz + sz * (hz - 0.5));
      parent.add(m);
    }
    for (let y = cy - hy + 5; y < cy + hy - 3; y += 9) {
      const ring = new THREE.Mesh(new THREE.BoxGeometry(hx * 2 - 1.2, 0.28, hz * 2 - 1.2), sharedMat(0x141a20));
      ring.position.set(cx, y, cz);
      // render as four bars rather than a solid block
      ring.visible = false;
      for (const [ax, az, bw, bd] of [[0, hz - 0.35, hx * 2 - 0.5, 0.26], [0, -hz + 0.35, hx * 2 - 0.5, 0.26], [hx - 0.35, 0, 0.26, hz * 2 - 0.5], [-hx + 0.35, 0, 0.26, hz * 2 - 0.5]]) {
        const b = makeBox(bw, 0.34, bd, sharedMat(0x1a222b));
        b.position.set(cx + ax, y, cz + az); parent.add(b);
      }
    }
  } else {
    const alongX = isX;
    // center floor guide strip with gaps
    for (let o = -len / 2 + 2.5; o < len / 2 - 2; o += 5.5) {
      const seg = alongX ? makeBox(2.8, 0.06, 0.42, mat) : makeBox(0.42, 0.06, 2.8, mat);
      seg.position.set(alongX ? cx + o : cx, cy - hy + 0.07, alongX ? cz : cz + o);
      parent.add(seg);
    }
    // ceiling edge strips
    const edgeMat = emissiveMat(0x9fd5ff, 1, { transparent: true, opacity: 0.35 });
    for (const s of [-1, 1]) {
      const e = alongX ? makeBox(len - 2, 0.05, 0.14, edgeMat) : makeBox(0.14, 0.05, len - 2, edgeMat);
      e.position.set(alongX ? cx : cx + s * (hx - 0.65), cy + hy - 0.09, alongX ? cz + s * (hz - 0.65) : cz);
      parent.add(e);
    }
    // ribs for speed cues
    const ribMat = sharedMat(0x1a2128, { roughness: 0.6, metalness: 0.7 });
    for (let o = -len / 2 + 6; o < len / 2 - 4; o += 11) {
      for (const s of [-1, 1]) {
        const rb = alongX ? makeBox(0.55, 12, 0.3, ribMat) : makeBox(0.3, 12, 0.55, ribMat);
        rb.position.set(alongX ? cx + o : cx + s * (hx - 0.4), cy, alongX ? cz + s * (hz - 0.4) : cz + o);
        parent.add(rb);
      }
    }
  }
}

function addCrate(parent, pos, w = 2.2, h = 2.0, d = 2.2, color = 0x374452, accent = 0xffb347) {
  const g = new THREE.Group();
  const body = makeBox(w, h, d, sharedMat(color, { roughness: 0.65, metalness: 0.5 }));
  g.add(body);
  const trim = emissiveMat(accent, 1, { transparent: true, opacity: 0.85 });
  const bar = makeBox(w * 0.72, 0.12, d + 0.04, trim); bar.position.y = h * 0.22; g.add(bar);
  const bar2 = makeBox(w + 0.04, 0.12, d * 0.72, trim); bar2.position.y = -h * 0.26; g.add(bar2);
  g.position.set(...pos);
  parent.add(g);
  return g;
}

function addPipe(parent, a, b, radius = 0.45, color = 0x2f3b46) {
  const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
  const len = va.distanceTo(vb);
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, len, 8), sharedMat(color, { roughness: 0.45, metalness: 0.75 }));
  mesh.position.copy(va).add(vb).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize());
  parent.add(mesh);
}

function addRoomProps(parent, cell, mats) {
  const [cx, cy, cz] = cell.c; const [hx, hy, hz] = cell.h;
  const floor = cy - hy;
  const accent = mats.pal.accent;
  const c = (dx, dy, dz) => [cx + dx, floor + dy, cz + dz];
  switch (cell.kind) {
    case 'start': {
      addCrate(parent, c(-14, 1.5, 13), 3, 3, 3, 0x2e3e4b, accent);
      addCrate(parent, c(-10.5, 1.1, 14.6), 2.2, 2.2, 2.2, 0x334552, accent);
      addCrate(parent, c(13.5, 1.3, -13.5), 2.6, 2.6, 2.6, 0x2e3e4b, accent);
      addPipe(parent, c(15, 8, -18), c(15, 8, 18), 0.42);
      addPipe(parent, c(13.8, 8.8, -18), c(13.8, 8.8, 18), 0.28, 0x3b4d59);
      break;
    }
    case 'hall': {
      for (const [sx, sz] of [[-19, -19], [19, -19], [-19, 19], [19, 19]]) {
        const colM = makeBox(3, hy * 2, 3, sharedMat(0x273542, { roughness: 0.6 }));
        colM.position.set(cx + sx, cy, cz + sz); parent.add(colM);
        const strip = makeBox(0.35, hy * 2 - 2, 0.12, emissiveMat(accent, 1, { transparent: true, opacity: 0.8 }));
        strip.position.set(cx + sx + (sx > 0 ? -1.55 : 1.55), cy, cz + sz); parent.add(strip);
      }
      addPipe(parent, c(-21, 12, -22), c(21, 12, -22), 0.55, 0x3a4652);
      addPipe(parent, c(-21, 10.7, -22), c(21, 10.7, -22), 0.35, 0x3e4a55);
      addCrate(parent, c(-19, 1.6, 8), 3.2, 3.2, 3.2, 0x33424f, accent);
      addCrate(parent, c(19, 1.3, 8), 2.6, 2.6, 2.6, 0x33424f, accent);
      break;
    }
    case 'workshop': {
      // workbenches and serviced machinery near the walls
      for (const sz of [-1, 1]) {
        const bench = makeBox(13, 1.2, 2.2, sharedMat(0x2c3b36));
        bench.position.set(cx - 13, floor + 1.6, cz + sz * 20.5); parent.add(bench);
        const screen = makeBox(3.2, 1.7, 0.2, emissiveMat(sz > 0 ? accent : 0xffcf5a, 1, { transparent: true, opacity: 0.8 }));
        screen.position.set(cx - 13, floor + 3.4, cz + sz * 21.2); parent.add(screen);
        addPipe(parent, [cx - 21, floor + 4.2, cz + sz * 21.4], [cx - 5, floor + 4.2, cz + sz * 21.4], 0.22, 0x44554d);
      }
      const arm = makeBox(4, 2.6, 4, sharedMat(0x394b42));
      arm.position.set(cx + 17, floor + 5, cz - 18); parent.add(arm);
      const armGlow = makeBox(2.2, 0.4, 2.3, emissiveMat(0xffcf5a, 1, { transparent: true, opacity: 0.8 }));
      armGlow.position.set(cx + 17, floor + 6.5, cz - 18); parent.add(armGlow);
      break;
    }
    case 'pump': {
      for (const [sx, sz] of [[-20, -17], [20, -17], [-20, 17], [20, 17]]) {
        const tank = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.6, 11, 12), sharedMat(0x53332d, { roughness: 0.52, metalness: 0.62 }));
        tank.position.set(cx + sx, floor + 5.5, cz + sz); parent.add(tank);
        for (const yy of [2, 5.5, 9]) {
          const band = new THREE.Mesh(new THREE.TorusGeometry(2.64, 0.16, 6, 18), emissiveMat(yy === 5.5 ? accent : 0x1b1412, 1));
          band.rotation.x = Math.PI / 2; band.position.set(cx + sx, floor + yy, cz + sz); parent.add(band);
        }
      }
      addPipe(parent, [cx - 20, floor + 11, cz - 17], [cx - 20, cy + hy - 0.5, cz - 17], 0.42, 0x503831);
      addPipe(parent, [cx + 20, floor + 11, cz + 17], [cx + 20, cy + hy - 0.5, cz + 17], 0.42, 0x503831);
      break;
    }
    case 'gallery': {
      for (const s of [-1, 1]) {
        const consoleM = makeBox(5, 2.6, 1.4, sharedMat(0x24394c));
        consoleM.position.set(cx - 12, floor + 2, cz + s * 18.5); parent.add(consoleM);
        const glow = makeBox(3.6, 1.1, 0.12, emissiveMat(accent, 1, { transparent: true, opacity: 0.8 }));
        glow.position.set(cx - 12, floor + 2.5, cz + s * 17.75); parent.add(glow);
      }
      const holo = new THREE.Mesh(new THREE.TorusGeometry(4.6, 0.14, 6, 48), emissiveMat(accent, 1, { transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending }));
      holo.position.set(cx, cy + 2, cz); holo.rotation.x = Math.PI / 2; parent.add(holo);
      break;
    }
    case 'armory': {
      for (const [sx, sz] of [[-17, -19], [-12, -19.5], [17, -19], [17, 19]]) {
        addCrate(parent, [cx + sx, floor + 1.4, cz + sz], 2.6, 2.6, 2.4, 0x47232b, accent);
      }
      for (let i = 0; i < 4; i++) {
        const tube = makeBox(1.2, 4.4, 1.2, sharedMat(0x3d2a2e, { metalness: 0.8 }));
        tube.position.set(cx - 18 + i * 2, floor + 3.2, cz + 20.5); parent.add(tube);
        const tip = makeBox(0.7, 0.4, 0.7, emissiveMat(accent, 1));
        tip.position.set(cx - 18 + i * 2, floor + 5.6, cz + 20.5); parent.add(tip);
      }
      break;
    }
    case 'vault': {
      for (const [sx, sz] of [[-19, -18], [19, 18]]) {
        const tank = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 12, 14), sharedMat(0x214744, { roughness: 0.5, metalness: 0.65 }));
        tank.position.set(cx + sx, floor + 6, cz + sz); parent.add(tank);
        const ring = new THREE.Mesh(new THREE.TorusGeometry(3.26, 0.18, 6, 20), emissiveMat(accent, 1));
        ring.rotation.x = Math.PI / 2; ring.position.set(cx + sx, floor + 7, cz + sz); parent.add(ring);
      }
      addPipe(parent, [cx - 19, floor + 12, cz - 18], [cx - 19, cy + hy - 0.5, cz - 18], 0.4, 0x244b47);
      addPipe(parent, [cx + 19, floor + 12, cz + 18], [cx + 19, cy + hy - 0.5, cz + 18], 0.4, 0x244b47);
      break;
    }
    case 'ante': {
      for (const sz of [-1, 1]) {
        const pylon = makeBox(2.4, 14, 2.4, sharedMat(0x2c2648, { metalness: 0.7 }));
        pylon.position.set(cx - 19, floor + 7, cz + sz * 13); parent.add(pylon);
        for (let i = 0; i < 3; i++) {
          const light = makeBox(2.5, 0.3, 2.5, emissiveMat(accent, 1, { transparent: true, opacity: 0.9 }));
          light.position.set(cx - 19, floor + 4 + i * 4, cz + sz * 13); parent.add(light);
        }
      }
      const beam = makeBox(12, 0.4, 0.5, emissiveMat(accent, 1, { transparent: true, opacity: 0.6 }));
      beam.position.set(cx - 19, cy + hy - 1.2, cz); parent.add(beam);
      break;
    }
    case 'reactor': {
      // wall conduits feeding the core
      for (const s of [-1, 1]) {
        addPipe(parent, [cx, floor + 1, cz + s * 23], [cx, cy + 2, cz + s * 8], 0.7, 0x3d1e24);
        addPipe(parent, [cx - 23, floor + 1, cz + s * 12], [cx - 9, cy - 2, cz + s * 5], 0.6, 0x3d1e24);
        addPipe(parent, [cx + 23, floor + 1, cz + s * 12], [cx + 9, cy - 2, cz + s * 5], 0.6, 0x3d1e24);
      }
      break;
    }
    default: break;
  }
}

export function buildMine(world) {
  const group = new THREE.Group();
  const cells = world.cells || CELLS;
  const cellById = world.cellById || CELL_BY_ID;
  const accentMats = new Map();
  const glowStripMat = (hex, opacity = 0.85) => {
    const key = `${hex}:${opacity}`;
    if (!accentMats.has(key)) {
      accentMats.set(key, new THREE.MeshBasicMaterial({ color: hex, toneMapped: false, transparent: true, opacity, side: THREE.DoubleSide }));
    }
    return accentMats.get(key);
  };

  for (const cell of cells) {
    const mats = kindMaterials(cell.kind);
    const [cx, cy, cz] = cell.c; const [hx, hy, hz] = cell.h;
    for (const face of FACE_KEYS) {
      const basis = FACE_BASIS[face];
      const W = basis.W(cell.h), H = basis.H(cell.h);
      const portal = cell.portals[face] ? { w: 12, h: 12 } : null;
      const shape = wallShape(W, H, portal);
      const origin = basis.center(cell.c, cell.h);
      if (shape) {
        const geo = new THREE.ShapeGeometry(shape, 1);
        geo.applyMatrix4(basisMatrix(basis.u, basis.v, basis.n, origin));
        const mat = face === 'py' ? mats.ceil : face === 'ny' ? mats.floor : mats.wall;
        const mesh = new THREE.Mesh(geo, mat);
        group.add(mesh);
      }
      if (cell.portals[face]) {
        const dest = cellById[cell.portals[face]];
        addPortalTrim(group, face, basis, cell, dest ? dest.kind : 'start');
      }
    }
    if (cell.kind === 'tunnel') addTunnelStrip(group, cell, mats);
    else {
      // floor ring
      const ringMat = glowStripMat(mats.accentColor.getHex(), 0.42);
      const ring = new THREE.Mesh(new THREE.RingGeometry(Math.min(hx, hz) * 0.34, Math.min(hx, hz) * 0.34 + 0.22, 48), ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(cx, cy - hy + 0.035, cz);
      group.add(ring);
      // corner floor tick marks
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        const tick = makeBox(1.8, 0.04, 0.22, ringMat);
        tick.position.set(cx + sx * (hx - 3.2), cy - hy + 0.04, cz + sz * (hz - 3.2));
        tick.rotation.y = sx * sz > 0 ? Math.PI / 4 : -Math.PI / 4;
        group.add(tick);
      }
      // ceiling light bars
      const barMat = emissiveMat(mats.accentColor.getHex(), 1, { transparent: true, opacity: 0.75 });
      for (const s of [-1, 1]) {
        const b = makeBox(Math.min(hx * 0.55, 10), 0.12, 0.5, barMat);
        b.position.set(cx, cy + hy - 0.18, cz + s * Math.min(hz * 0.5, 9));
        group.add(b);
      }
      addRoomProps(group, cell, mats);
    }
  }
  return group;
}

// ---------------------------------------------------------------------------
// Ship
// ---------------------------------------------------------------------------

export function createShip(colorCss = '#42f5e6', opts = {}) {
  const group = new THREE.Group();
  const hex6 = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
  const customHull = hex6(opts.hull) && opts.hull.toLowerCase() !== '#27323f';
  const customDark = hex6(opts.dark) && opts.dark.toLowerCase() !== '#111820';
  const hull = customHull
    ? Object.assign(new THREE.MeshStandardMaterial({ color: new THREE.Color(opts.hull), roughness: 0.42, metalness: 0.82 }), { userData: { shared: false } })
    : sharedMat(0x27323f, { roughness: 0.42, metalness: 0.82 });
  const dark = customDark
    ? Object.assign(new THREE.MeshStandardMaterial({ color: new THREE.Color(opts.dark), roughness: 0.55, metalness: 0.7 }), { userData: { shared: false } })
    : sharedMat(0x111820, { roughness: 0.55, metalness: 0.7 });
  // Plating relief on the hull so ships catch highlights instead of looking flat.
  const hullBump = hullBumpTexture();
  for (const m of [hull, dark]) {
    if (!m.bumpMap) { m.bumpMap = hullBump; m.bumpScale = 0.32; m.needsUpdate = true; }
  }
  const trailCss = hex6(opts.trail) ? opts.trail : colorCss;
  const trailCol = new THREE.Color(trailCss);
  const accentCol = new THREE.Color(colorCss);
  const accent = new THREE.MeshStandardMaterial({ color: accentCol, emissive: accentCol, emissiveIntensity: 0.75, roughness: 0.35, metalness: 0.6 });
  accent.userData.shared = true;
  const glass = new THREE.MeshStandardMaterial({ color: 0x0b2b3a, emissive: accentCol, emissiveIntensity: 0.55, roughness: 0.15, metalness: 0.9 });
  glass.userData.shared = true;

  // fuselage (nose points -Z)
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.78, 2.9, 6), hull);
  body.rotation.x = -Math.PI / 2; body.scale.set(1.15, 1, 0.72); group.add(body);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.25, 6), dark);
  nose.rotation.x = -Math.PI / 2; nose.scale.set(1.15, 1, 0.72); nose.position.z = -2.07; group.add(nose);
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.52, 12, 8, 0, TAU, 0, Math.PI / 2), glass);
  canopy.scale.set(0.9, 0.65, 1.55); canopy.position.set(0, 0.42, -0.72); group.add(canopy);
  const spine = makeBox(0.32, 0.38, 2.1, accent); spine.position.set(0, 0.36, 0.5); group.add(spine);

  // swept wings
  for (const s of [-1, 1]) {
    const wing = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.14, 1.45), hull);
    wing.position.set(s * 1.22, -0.04, 0.5); wing.rotation.y = s * 0.34; wing.rotation.z = s * -0.08; group.add(wing);
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.22, 1.7), accent);
    tip.position.set(s * 2.12, -0.04, 0.62); tip.rotation.y = s * 0.34; group.add(tip);
    const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.38, 1.65, 8), dark);
    pod.rotation.x = -Math.PI / 2; pod.position.set(s * 1.2, -0.24, 0.95); group.add(pod);
    const gun = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1.1, 6), hull);
    gun.rotation.x = -Math.PI / 2; gun.position.set(s * 0.82, -0.15, -1.55); group.add(gun);
    const fin = makeBox(0.12, 0.95, 0.95, hull); fin.position.set(s * 0.58, 0.45, 1.05); fin.rotation.z = s * -0.3; group.add(fin);
  }
  const engineGlowMat = new THREE.MeshBasicMaterial({ color: trailCol, toneMapped: false });
  engineGlowMat.userData.shared = true;
  const engineGlows = [];
  for (const s of [-1, 1]) {
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.33, 0.35, 8), engineGlowMat);
    nozzle.rotation.x = Math.PI / 2; nozzle.position.set(s * 1.2, -0.24, 1.84); group.add(nozzle);
    const glow = makeGlowSprite(trailCss, 2.4, 0.85);
    glow.position.set(s * 1.2, -0.24, 2.05); group.add(glow); engineGlows.push(glow);
  }
  const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.42, 0.5, 8), engineGlowMat);
  tail.rotation.x = Math.PI / 2; tail.position.set(0, 0, 1.55); group.add(tail);
  const tailGlow = makeGlowSprite(trailCss, 3.2, 0.7); tailGlow.position.set(0, 0, 1.85); group.add(tailGlow); engineGlows.push(tailGlow);
  if (Number.isFinite(+opts.scale) && +opts.scale > 0.1) group.scale.setScalar(clamp01(+opts.scale));

  group.userData = { engineGlows, accent, hull, engineGlowMat, color: colorCss, trail: trailCss };
  return group;
}

function clamp01(v) { return Math.max(0.1, Math.min(3, v)); }

// ---------------------------------------------------------------------------
// Robots
// ---------------------------------------------------------------------------

function addBotBar(group, radius) {
  const c = document.createElement('canvas'); c.width = 96; c.height = 12;
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.userData.shared = false;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, toneMapped: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(3.4, 0.42, 1);
  sprite.position.set(0, radius + 1.6, 0);
  sprite.renderOrder = 20;
  sprite.visible = false;
  group.add(sprite);
  const set = (frac) => {
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 96, 12);
    ctx.fillStyle = 'rgba(4,9,14,0.8)'; ctx.fillRect(0, 0, 96, 12);
    ctx.strokeStyle = 'rgba(160,230,255,0.45)'; ctx.lineWidth = 1; ctx.strokeRect(0.5, 0.5, 95, 11);
    const f = Math.max(0, Math.min(1, frac));
    const grd = ctx.createLinearGradient(0, 0, 96, 0);
    if (f > 0.5) { grd.addColorStop(0, '#9df25f'); grd.addColorStop(1, '#4be8ff'); }
    else if (f > 0.25) { grd.addColorStop(0, '#ffc857'); grd.addColorStop(1, '#ff9f43'); }
    else { grd.addColorStop(0, '#ff3d56'); grd.addColorStop(1, '#ff7a59'); }
    ctx.fillStyle = grd; ctx.fillRect(2, 2, 92 * f, 8);
    tex.needsUpdate = true;
    sprite.visible = frac < 0.999 && frac > 0;
  };
  return { sprite, set };
}

export function createBotVisual(kind) {
  const group = new THREE.Group();
  const spin = [];
  const eye = (color) => new THREE.MeshBasicMaterial({ color, toneMapped: false });
  const hull = sharedMat(0x2b333e, { roughness: 0.42, metalness: 0.8 });
  const dark = sharedMat(0x121820, { roughness: 0.5, metalness: 0.7 });
  const steel = sharedMat(0x5d6a78, { roughness: 0.38, metalness: 0.85 });
  let radius = 2;
  let eyeColor = 0xff5a36;

  if (kind === 'wasp') {
    radius = 1.7; eyeColor = 0xffd23f;
    const body = new THREE.Mesh(new THREE.ConeGeometry(0.72, 3.4, 6), hull);
    body.rotation.x = -Math.PI / 2; group.add(body);
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.72, 0), emissiveMat(0xffd23f, 1, { transparent: true, opacity: 0.9 }));
    core.position.z = -0.4; core.scale.z = 1.5; group.add(core);
    for (const s of [-1, 1]) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.1, 0.95), dark);
      blade.position.set(s * 1.35, 0, 0.4); blade.rotation.y = s * 0.5; group.add(blade);
      const edge = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.14, 0.12), emissiveMat(0xffd23f, 1));
      edge.position.set(s * 1.38, 0, 0.72); edge.rotation.y = s * 0.5; group.add(edge);
      const gun = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.1, 5), steel);
      gun.rotation.x = -Math.PI / 2; gun.position.set(s * 0.45, -0.35, -1.25); group.add(gun);
    }
    const glow = makeGlowSprite('#ffd23f', 2.8, 0.85); glow.position.set(0, 0, 1.9); group.add(glow);
    const eyeS = makeGlowSprite('#fff2a8', 1.4, 0.95); eyeS.position.set(0, 0.1, -1.7); group.add(eyeS);
  } else if (kind === 'drone') {
    radius = 2.0; eyeColor = 0xff6a3a;
    const shell = new THREE.Mesh(new THREE.SphereGeometry(0.95, 10, 8), hull); shell.scale.set(1.2, 0.85, 1.15); group.add(shell);
    const band = new THREE.Mesh(new THREE.TorusGeometry(1.08, 0.14, 6, 18), emissiveMat(0xff6a3a, 1));
    band.rotation.y = Math.PI / 2; group.add(band);
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + Math.PI / 4;
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, 1.8), dark);
      arm.position.set(Math.cos(a) * 1.0, -0.25, Math.sin(a) * 1.0); arm.rotation.y = -a + Math.PI / 2; group.add(arm);
      const claw = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.9, 4), steel);
      claw.position.set(Math.cos(a) * 1.85, -0.45, Math.sin(a) * 1.85); claw.rotation.x = Math.PI; group.add(claw);
    }
    const optic = new THREE.Mesh(new THREE.SphereGeometry(0.36, 10, 8), eye(0xffd36b)); optic.position.set(0, 0.12, -1.05); group.add(optic);
    const eyeS = makeGlowSprite('#ff8a4d', 2.1, 0.9); eyeS.position.set(0, 0.12, -1.25); group.add(eyeS);
    const glow = makeGlowSprite('#ff7a45', 2.2, 0.65); glow.position.set(0, -0.85, 0.45); group.add(glow);
  } else if (kind === 'driller') {
    radius = 2.8; eyeColor = 0x9b7bff;
    const body = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.35, 3.0, 8), hull);
    body.rotation.x = Math.PI / 2; body.scale.set(1.1, 1, 0.9); group.add(body);
    const collar = new THREE.Mesh(new THREE.TorusGeometry(1.42, 0.24, 8, 16), steel); collar.position.z = -0.7; group.add(collar);
    const drill = new THREE.Mesh(new THREE.ConeGeometry(1.08, 2.6, 8), steel);
    drill.rotation.x = -Math.PI / 2; drill.position.z = -2.75; group.add(drill);
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.36, 1.0, 8), emissiveMat(0xc2a8ff, 1)); tip.rotation.x = -Math.PI / 2; tip.position.z = -3.7; group.add(tip);
    for (const s of [-1, 1]) {
      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 2.1, 8), dark);
      pod.rotation.x = Math.PI / 2; pod.position.set(s * 1.65, 0.1, 0.25); group.add(pod);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.13, 6, 14), emissiveMat(0x9b7bff, 1)); ring.position.set(s * 1.65, 0.1, -0.85); group.add(ring);
      const gun = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 1.4, 6), steel); gun.rotation.x = Math.PI / 2; gun.position.set(s * 1.65, 0.1, -1.55); group.add(gun);
      const glow = makeGlowSprite('#a98bff', 2.8, 0.7); glow.position.set(s * 1.65, 0.1, 1.7); group.add(glow);
    }
    const eyeS = makeGlowSprite('#c9b3ff', 1.7, 0.9); eyeS.position.set(0, 1.15, -1.1); group.add(eyeS);
  } else if (kind === 'sentry') {
    radius = 2.6; eyeColor = 0xff3b5c;
    const base = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 2.0, 1.1, 8), dark); base.position.y = -1.2; group.add(base);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.85, 0.9, 8), steel); stem.position.y = -0.35; group.add(stem);
    const head = new THREE.Mesh(new THREE.DodecahedronGeometry(1.35, 0), hull); head.scale.set(1.15, 0.82, 1.1); group.add(head);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.45, 0.16, 6, 20), emissiveMat(0xff3b5c, 1)); ring.rotation.x = Math.PI / 2; group.add(ring);
    for (const s of [-1, 1]) {
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.26, 2.2, 7), steel); barrel.rotation.x = Math.PI / 2; barrel.position.set(s * 0.55, -0.1, -1.65); group.add(barrel);
      const muzzle = new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.08, 5, 12), emissiveMat(0xff8a9b, 1)); muzzle.position.set(s * 0.55, -0.1, -2.75); group.add(muzzle);
    }
    const optic = new THREE.Mesh(new THREE.SphereGeometry(0.34, 10, 8), eye(0xffb3bf)); optic.position.set(0, 0.28, -1.35); group.add(optic);
    const eyeS = makeGlowSprite('#ff5a75', 1.9, 0.9); eyeS.position.set(0, 0.28, -1.55); group.add(eyeS);
  } else if (kind === 'bomber') {
    radius = 3.3; eyeColor = 0xff4d2e;
    const body = new THREE.Mesh(new THREE.BoxGeometry(2.9, 1.9, 3.8), hull); body.scale.set(1.05, 0.9, 1); group.add(body);
    const nose = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.25, 1.6, 8), dark); nose.rotation.x = Math.PI / 2; nose.position.z = -2.45; group.add(nose);
    for (const s of [-1, 1]) {
      const pod = new THREE.Mesh(new THREE.BoxGeometry(1.45, 1.6, 3.0), dark); pod.position.set(s * 2.25, 0.15, 0.2); group.add(pod);
      const vent = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.28, 1.7), emissiveMat(0xff6a3a, 1)); vent.position.set(s * 2.25, 1.0, 0.25); group.add(vent);
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.3, 1.8, 7), steel); barrel.rotation.x = Math.PI / 2; barrel.position.set(s * 2.25, -0.15, -1.85); group.add(barrel);
      const engine = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.52, 0.5, 8), emissiveMat(0xffb347, 1)); engine.rotation.x = Math.PI / 2; engine.position.set(s * 1.35, -0.1, 2.05); group.add(engine);
      const glow = makeGlowSprite('#ff9a3d', 3.2, 0.75); glow.position.set(s * 1.35, -0.1, 2.45); group.add(glow);
    }
    const eyeBar = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.34, 0.2), eye(0xffd08a)); eyeBar.position.set(0, 0.25, -2.15); group.add(eyeBar);
    const eyeS = makeGlowSprite('#ff7a45', 2.8, 0.85); eyeS.position.set(0, 0.25, -2.35); group.add(eyeS);
  } else if (kind === 'stinger') {
    // Stinger: slim kamikaze dart with a glowing nose spike (front = -Z).
    radius = 1.8; eyeColor = 0xffa53d;
    const body = new THREE.Mesh(new THREE.ConeGeometry(0.82, 3.0, 6), hull);
    body.rotation.x = -Math.PI / 2; group.add(body);
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.88, 0.14, 6, 16), emissiveMat(0xffa53d, 1));
    band.rotation.x = Math.PI / 2; band.position.z = 0.35; group.add(band);
    const spike = new THREE.Mesh(new THREE.ConeGeometry(0.3, 1.7, 5), steel);
    spike.rotation.x = -Math.PI / 2; spike.position.z = -2.35; group.add(spike);
    const spikeTip = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.75, 5), emissiveMat(0xfff0c2, 1));
    spikeTip.rotation.x = -Math.PI / 2; spikeTip.position.z = -3.35; group.add(spikeTip);
    for (const s of [-1, 1]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.35, 1.25), dark);
      fin.position.set(s * 0.95, 0, 0.85); fin.rotation.z = s * 0.32; group.add(fin);
      const edge = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, 1.1), emissiveMat(0xffa53d, 1));
      edge.position.set(s * 1.06, 0.62, 0.85); edge.rotation.z = s * 0.32; group.add(edge);
    }
    for (let i = 0; i < 3; i++) {
      const a = i * TAU / 3;
      const petal = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.9, 4), dark);
      petal.position.set(Math.cos(a) * 0.62, Math.sin(a) * 0.62, 1.65);
      petal.rotation.z = -a; petal.rotation.x = 0.3; group.add(petal);
    }
    const engine = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 0.45, 8), emissiveMat(0xfff0c2, 1));
    engine.rotation.x = Math.PI / 2; engine.position.z = 1.7; group.add(engine);
    const glow = makeGlowSprite('#ffb347', 3.0, 0.8); glow.position.set(0, 0, 2.05); group.add(glow);
    const eyeS = makeGlowSprite('#ffd88a', 1.5, 0.95); eyeS.position.set(0, 0.05, -1.9); group.add(eyeS);
  } else if (kind === 'bulwark') {
    // Bulwark: heavy blue hull behind a glowing frontal shield plate (front = -Z).
    radius = 2.9; eyeColor = 0x59d6ff;
    const heavyHull = sharedMat(0x33495e, { roughness: 0.4, metalness: 0.82 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.7, 3.0), heavyHull); group.add(body);
    const back = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.15, 1.2), dark); back.position.z = 1.85; group.add(back);
    const shieldMat = new THREE.MeshBasicMaterial({
      color: 0x59d6ff, transparent: true, opacity: 0.42, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    shieldMat.userData.shared = false;
    const shield = new THREE.Mesh(new THREE.CircleGeometry(2.35, 6), shieldMat);
    shield.position.z = -2.1; group.add(shield);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(2.3, 0.14, 6, 6), emissiveMat(0x59d6ff, 1));
    rim.position.z = -2.1; group.add(rim);
    const plateGlow = makeGlowSprite('#59d6ff', 5.2, 0.55); plateGlow.position.set(0, 0, -2.25); group.add(plateGlow);
    for (const s of [-1, 1]) {
      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.58, 2.2, 8), steel);
      pod.rotation.x = Math.PI / 2; pod.position.set(s * 1.55, -0.1, 0); group.add(pod);
      const vent = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.48, 1.5), emissiveMat(0x59d6ff, 1));
      vent.position.set(s * 1.55, 0.42, 0.1); group.add(vent);
      const gun = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.16, 1.3, 6), dark);
      gun.rotation.x = Math.PI / 2; gun.position.set(s * 1.55, -0.15, -1.55); group.add(gun);
      const engine = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 0.5, 8), emissiveMat(0x59d6ff, 1));
      engine.rotation.x = Math.PI / 2; engine.position.set(s * 0.85, 0, 2.55); group.add(engine);
      const engineGlow = makeGlowSprite('#7fe3ff', 2.8, 0.7); engineGlow.position.set(s * 0.85, 0, 2.95); group.add(engineGlow);
    }
    const eyeS = makeGlowSprite('#b9f0ff', 2.2, 0.95); eyeS.position.set(0, 0.15, -1.75); group.add(eyeS);
  } else if (kind === 'seeder') {
    // Seeder: green mine-layer pod ringed with glowing globes.
    radius = 2.6; eyeColor = 0x9dff6a;
    const body = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.4, 2.6, 8), hull);
    body.rotation.x = Math.PI / 2; group.add(body);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(1.2, 1.2, 8), dark);
    nose.rotation.x = -Math.PI / 2; nose.position.z = -1.8; group.add(nose);
    const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.25, 0.9, 8), dark);
    tail.rotation.x = Math.PI / 2; tail.position.z = 1.65; group.add(tail);
    const band = new THREE.Mesh(new THREE.TorusGeometry(1.36, 0.16, 6, 20), emissiveMat(0x9dff6a, 1));
    band.rotation.x = Math.PI / 2; group.add(band);
    for (let i = 0; i < 4; i++) {
      const a = i * TAU / 4 + Math.PI / 4;
      const globe = new THREE.Mesh(new THREE.SphereGeometry(0.42, 10, 8), emissiveMat(0x9dff6a, 1, { transparent: true, opacity: 0.9 }));
      globe.position.set(Math.cos(a) * 1.65, Math.sin(a) * 1.05, 0.5); group.add(globe);
      const globeGlow = makeGlowSprite('#9dff6a', 2.0, 0.8); globeGlow.position.copy(globe.position); group.add(globeGlow);
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 1.3), steel);
      strut.position.set(Math.cos(a) * 1.35, Math.sin(a) * 0.85, 0.9); group.add(strut);
    }
    const dispenser = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.46, 0.9, 8), steel);
    dispenser.rotation.x = Math.PI / 2; dispenser.position.z = 2.2; group.add(dispenser);
    const eyeS = makeGlowSprite('#d9ffb8', 1.7, 0.9); eyeS.position.set(0, 0.1, -2.15); group.add(eyeS);
    const glow = makeGlowSprite('#9dff6a', 3.0, 0.5); glow.position.set(0, 0, 0.4); group.add(glow);
  } else if (kind === 'leviathan') {
    // Leviathan raid boss: armored serpent-mech with a furnace core (front = -Z). Built at about
    // LEVIATHAN.radius / 1.85 so the game's standard 1.85 boss scale renders it at LEVIATHAN.radius.
    radius = LEVIATHAN.radius / 1.85; eyeColor = LEVIATHAN.eyeColor;
    const armor = sharedMat(0x3a2a30, { roughness: 0.42, metalness: 0.82 });
    const hot = emissiveMat(LEVIATHAN.eyeColor, 1, { transparent: true, opacity: 0.95 });
    const head = new THREE.Mesh(new THREE.DodecahedronGeometry(1.55, 0), armor);
    head.scale.set(1.35, 1.0, 1.5); head.position.z = -3.35; group.add(head);
    const jaw = new THREE.Mesh(new THREE.ConeGeometry(0.95, 1.9, 6), dark);
    jaw.rotation.x = -Math.PI / 2; jaw.position.set(0, -0.45, -4.55); group.add(jaw);
    for (const s of [-1, 1]) {
      const mandible = new THREE.Mesh(new THREE.ConeGeometry(0.34, 2.3, 5), steel);
      mandible.rotation.x = -Math.PI / 2; mandible.rotation.z = s * 0.4;
      mandible.position.set(s * 1.35, -0.15, -4.35); group.add(mandible);
      const horn = new THREE.Mesh(new THREE.ConeGeometry(0.28, 1.7, 5), steel);
      horn.position.set(s * 1.15, 1.1, -2.8); horn.rotation.x = -0.5; horn.rotation.z = s * -0.35; group.add(horn);
      const brow = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), eye(0xfff0d8));
      brow.position.set(s * 0.72, 0.42, -4.65); group.add(brow);
      const browGlow = makeGlowSprite('#ff7a45', 1.9, 0.9); browGlow.position.set(s * 0.72, 0.42, -4.85); group.add(browGlow);
    }
    // Segmented body plates with glowing vents.
    const segs = [[-1.5, 1.9, armor], [0.5, 1.7, hull], [2.25, 1.4, armor], [3.7, 1.05, dark]];
    for (const [z, r, mat] of segs) {
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.92, r, 1.7, 8), mat);
      seg.rotation.x = Math.PI / 2; seg.position.z = z; group.add(seg);
      const vent = new THREE.Mesh(new THREE.TorusGeometry(r * 0.86, 0.13, 6, 20), emissiveMat(LEVIATHAN.eyeColor, 1));
      vent.position.z = z - 0.55; group.add(vent);
    }
    // Furnace core in the chest.
    const chest = new THREE.Mesh(new THREE.IcosahedronGeometry(1.05, 0), hot);
    chest.position.set(0, 0.15, -1.25); chest.scale.set(1.2, 1.1, 1.15); group.add(chest);
    const chestGlow = makeGlowSprite('#ff7a45', 7.5, 0.75); chestGlow.position.set(0, 0.15, -1.7); group.add(chestGlow);
    // Orbiting armor rings.
    for (let i = 0; i < 3; i++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(2.4 + i * 0.55, 0.16, 6, 30), emissiveMat(i === 1 ? 0xffb347 : LEVIATHAN.eyeColor, 1));
      ring.position.z = -1.4 + i * 1.7;
      ring.rotation.set(i === 1 ? 0.4 : 0, i === 2 ? 0.5 : 0.15, 0.1);
      group.add(ring); spin.push({ mesh: ring, ax: i * 0.4, ay: 0.9 + i * 0.3, az: i === 0 ? 0.5 : 0.15 });
    }
    // Dorsal spikes and rear thrust glow.
    for (let i = 0; i < 4; i++) {
      const spike = new THREE.Mesh(new THREE.ConeGeometry(0.34, 1.5, 4), steel);
      spike.position.set(0, 1.75 - i * 0.18, -0.8 + i * 1.35); spike.rotation.x = 0.25; group.add(spike);
    }
    const tailGlow = makeGlowSprite('#ff6a3a', 5.0, 0.6); tailGlow.position.set(0, 0, 4.9); group.add(tailGlow);
    const aura = makeGlowSprite('#ff3d1f', 11.5, 0.32); aura.position.set(0, 0, 0.5); group.add(aura);
  } else {
    // warden
    radius = 2.8; eyeColor = 0xff2f8f;
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(1.3, 0), hull); core.scale.set(1, 1.45, 1); group.add(core);
    const inner = new THREE.Mesh(new THREE.OctahedronGeometry(0.7, 0), eye(0xffb6dc)); inner.scale.set(1, 1.5, 1); group.add(inner);
    for (let i = 0; i < 2; i++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(2.2 + i * 0.35, 0.16, 6, 30), emissiveMat(i ? 0xff2f8f : 0xb788ff, 1));
      ring.rotation.set(i ? 0.9 : 0, i ? 0.4 : 0, i ? 0.2 : 0.7);
      group.add(ring); spin.push({ mesh: ring, ax: i ? 1.5 : 0.9, ay: i ? 1.1 : 0.5, az: i ? 0.7 : 0 });
    }
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2;
      const blade = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.8, 4), steel);
      blade.position.set(Math.cos(a) * 2.0, 0, Math.sin(a) * 2.0);
      blade.rotation.z = Math.PI / 2; blade.rotation.y = -a;
      group.add(blade);
    }
    const eyeS = makeGlowSprite('#ff5fb2', 3.0, 0.85); eyeS.position.set(0, 0, -1.2); group.add(eyeS);
    const glow = makeGlowSprite('#ff2f8f', 3.4, 0.55); glow.position.set(0, 0, 0.7); group.add(glow);
  }
  group.userData = { spin, radius, eyeColor, bar: addBotBar(group, radius), kind };
  return group;
}

// ---------------------------------------------------------------------------
// Reactor, exit pad, pickups
// ---------------------------------------------------------------------------

export function createReactor(world = null) {
  const group = new THREE.Group();
  const pos = world?.reactorPos || REACTOR_POS;
  const rc = world?.cellById?.[world.reactorCellId] || CELL_BY_ID.reactor;
  group.position.set(...pos);
  const [rx, ry, rz] = pos;
  const floorY = rc.c[1] - rc.h[1];
  const baseH = ry - floorY - 3.2;
  const base = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 5.4, baseH, 10), sharedMat(0x2a1c22, { roughness: 0.48, metalness: 0.75 }));
  base.position.y = -3.2 - baseH / 2; group.add(base);
  const collar = new THREE.Mesh(new THREE.TorusGeometry(4.2, 0.45, 8, 28), sharedMat(0x59616d, { roughness: 0.35, metalness: 0.9 }));
  collar.rotation.x = Math.PI / 2; collar.position.y = -3.1; group.add(collar);
  const collarGlow = new THREE.Mesh(new THREE.TorusGeometry(4.25, 0.15, 6, 28), emissiveMat(0xff3d56, 1));
  collarGlow.rotation.x = Math.PI / 2; collarGlow.position.y = -2.55; group.add(collarGlow);

  const coreMat = new THREE.MeshBasicMaterial({ color: 0xff4a3d, toneMapped: false });
  coreMat.userData.shared = false;
  const core = new THREE.Mesh(new THREE.IcosahedronGeometry(3.4, 1), coreMat); group.add(core);
  const innerMat = new THREE.MeshBasicMaterial({ color: 0xfff1c9, toneMapped: false });
  const inner = new THREE.Mesh(new THREE.IcosahedronGeometry(1.9, 1), innerMat); group.add(inner);
  const coreGlow = makeGlowSprite('#ff5a3a', 19, 0.8); group.add(coreGlow);
  const rings = [];
  for (let i = 0; i < 3; i++) {
    const ringMat = new THREE.MeshBasicMaterial({ color: i === 1 ? 0xffb347 : 0xff5165, toneMapped: false });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(5.6 + i * 0.35, 0.28, 8, 44), ringMat);
    ring.rotation.set(i * 1.05, i * 0.7, i * 0.35);
    group.add(ring); rings.push({ mesh: ring, speed: 0.4 + i * 0.22, phase: i * 2.1 });
  }
  const pylons = [];
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2 + Math.PI / 4;
    const px = Math.cos(a) * 11.2, pz = Math.sin(a) * 11.2;
    const pylon = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.25, 11.5, 6), sharedMat(0x2f242c, { roughness: 0.5, metalness: 0.7 }));
    pylon.position.set(px, floorY + 5.75 - ry, pz); group.add(pylon);
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.75, 2.2, 8), emissiveMat(0xff5a65, 1));
    tip.position.set(px, ry - 0.5 - ry + 0.2, pz); group.add(tip);
    pylons.push({ tip, px, pz, phase: i * 1.3 });
  }
  group.userData = { core, inner, coreMat, innerMat, coreGlow, rings, pylons, collarGlow, alive: true, hpFrac: 1 };
  return group;
}

export function updateReactorVisual(group, t, dt, hpFrac, alive) {
  const u = group.userData;
  if (!alive) {
    u.core.scale.setScalar(Math.max(0.01, u.core.scale.x * (1 - Math.min(1, dt * 6))));
    u.inner.scale.setScalar(Math.max(0.01, u.inner.scale.x * (1 - Math.min(1, dt * 8))));
    u.coreGlow.material.opacity = Math.max(0, u.coreGlow.material.opacity - dt * 1.8);
    u.coreMat.color.setHex(0x43161a); u.innerMat.color.setHex(0x331012);
    for (const p of u.pylons) p.tip.material.color.setHex(0x3a1418);
    for (const r of u.rings) r.mesh.visible = false;
    return;
  }
  u.hpFrac = hpFrac;
  const pulse = 0.72 + 0.28 * Math.sin(t * (2.2 + (1 - hpFrac) * 4.5));
  u.core.rotation.y += dt * 0.5; u.core.rotation.x += dt * 0.23;
  u.inner.rotation.y -= dt * 1.1; u.inner.rotation.z += dt * 0.4;
  u.core.scale.setScalar(pulse);
  u.coreMat.color.setHSL(0.015 + (1 - hpFrac) * 0.035, 1, 0.5 + 0.1 * pulse);
  u.innerMat.color.setHSL(0.1, 1, 0.62 + 0.2 * pulse);
  u.coreGlow.material.opacity = 0.55 + 0.32 * pulse;
  u.coreGlow.scale.setScalar(15 + pulse * 6 + (1 - hpFrac) * 6);
  u.collarGlow.material.color.setHSL(0.97, 1, 0.45 + 0.2 * pulse);
  for (const r of u.rings) {
    r.mesh.rotation.x += dt * r.speed * (0.7 + (1 - hpFrac) * 2.2);
    r.mesh.rotation.y += dt * r.speed * 0.55;
  }
  for (const p of u.pylons) {
    p.tip.scale.y = 1 + 0.25 * Math.sin(t * 4 + p.phase);
  }
}

export function createExitPad(world = null) {
  const group = new THREE.Group();
  const pos = world?.exitPos || EXIT_POS;
  const bc = world?.cellById?.[world.exitCellId] || CELL_BY_ID.bay;
  const ex = pos[0], ez = pos[2];
  const floorY = bc.c[1] - bc.h[1];
  group.position.set(ex, 0, ez);
  const baseMat = sharedMat(0x23313e, { roughness: 0.5, metalness: 0.75 });
  const base = new THREE.Mesh(new THREE.CylinderGeometry(4.7, 5.1, 0.5, 28), baseMat); base.position.y = floorY + 0.25; group.add(base);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xff3d56, toneMapped: false });
  ringMat.userData.shared = false;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(4.25, 0.2, 8, 44), ringMat); ring.rotation.x = Math.PI / 2; ring.position.y = floorY + 0.58; group.add(ring);
  const innerRing = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.12, 6, 36), ringMat); innerRing.rotation.x = Math.PI / 2; innerRing.position.y = floorY + 0.61; group.add(innerRing);
  const discMat = new THREE.MeshBasicMaterial({ color: 0x35d7ff, transparent: true, opacity: 0.15, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
  discMat.userData.shared = false;
  const disc = new THREE.Mesh(new THREE.CircleGeometry(4.15, 40), discMat); disc.rotation.x = -Math.PI / 2; disc.position.y = floorY + 0.63; group.add(disc);
  const beamMat = new THREE.MeshBasicMaterial({ color: 0x35d7ff, transparent: true, opacity: 0.09, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
  beamMat.userData.shared = false;
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 4.1, 8.5, 24, 1, true), beamMat); beam.position.y = floorY + 4.8; group.add(beam);
  const glow = makeGlowSprite('#35d7ff', 13, 0.45); glow.position.y = floorY + 1.2; group.add(glow);
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2 + Math.PI / 4;
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.45, 2.4, 0.45), baseMat);
    post.position.set(Math.cos(a) * 4.9, floorY + 1.2, Math.sin(a) * 4.9); group.add(post);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.25, 0.55), ringMat);
    cap.position.set(Math.cos(a) * 4.9, floorY + 2.5, Math.sin(a) * 4.9); group.add(cap);
  }
  // wall sign facing into the bay (+Z)
  const c = document.createElement('canvas'); c.width = 512; c.height = 128;
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.userData.shared = false;
  const signMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, toneMapped: false });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(8.4, 2.1), signMat);
  const wallLocalZ = (bc.c[2] - bc.h[2]) - ez + 0.45;
  sign.position.set(0, floorY + 9.7, wallLocalZ); group.add(sign);
  const drawSign = (unlocked) => {
    const g = c.getContext('2d');
    g.clearRect(0, 0, 512, 128);
    g.fillStyle = 'rgba(4,10,16,0.88)'; g.fillRect(0, 0, 512, 128);
    g.strokeStyle = unlocked ? '#8df06f' : '#ff4f5e'; g.lineWidth = 6; g.strokeRect(6, 6, 500, 116);
    g.font = 'bold 54px Orbitron, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = unlocked ? '#b9ff7d' : '#ff6a75';
    g.shadowColor = unlocked ? '#7dff55' : '#ff3d56'; g.shadowBlur = 18;
    g.fillText(unlocked ? 'EXIT OPEN' : 'EXIT SEALED', 256, 66);
    tex.needsUpdate = true;
  };
  drawSign(false);
  let unlocked = false;
  const light = new THREE.PointLight(0xff3d56, 45, 42, 1.7);
  light.position.set(0, floorY + 8, 0); group.add(light);
  return {
    group,
    light,
    setUnlocked(v) {
      if (unlocked === v) return;
      unlocked = v;
      ringMat.color.setHex(v ? 0x8df06f : 0xff3d56);
      discMat.color.setHex(v ? 0x9dff7a : 0x35d7ff);
      beamMat.color.setHex(v ? 0x9dff7a : 0x35d7ff);
      glow.material.map = glowTexture(v ? '#9dff7a' : '#35d7ff');
      glow.material.needsUpdate = true;
      light.color.setHex(v ? 0x8df06f : 0xff3d56);
      drawSign(v);
    },
    update(t) {
      const k = unlocked ? 0.75 + 0.25 * Math.sin(t * 5) : 0.55 + 0.2 * Math.sin(t * 2.2);
      discMat.opacity = (unlocked ? 0.24 : 0.13) * k + 0.08;
      beamMat.opacity = unlocked ? 0.1 + 0.06 * Math.sin(t * 3.1) : 0.035;
      glow.material.opacity = unlocked ? 0.55 : 0.3;
      innerRing.rotation.z += 0.004 * (unlocked ? 4 : 1);
      light.intensity = unlocked ? 55 + 18 * Math.sin(t * 5) : 30 + 10 * Math.sin(t * 2.2);
    },
    get unlocked() { return unlocked; },
  };
}

export function createPickupVisual(type) {
  const group = new THREE.Group();
  const conf = {
    shield: { color: '#58f0d5', hex: 0x58f0d5, shape: 'octa' },
    energy: { color: '#ffe066', hex: 0xffe066, shape: 'ico' },
    ammo: { color: '#ff9a4d', hex: 0xff9a4d, shape: 'missile' },
    quad: { color: '#ff4fa3', hex: 0xff4fa3, shape: 'ico' },
    haste: { color: '#7dff7a', hex: 0x7dff7a, shape: 'octa' },
    repair: { color: '#8fd3ff', hex: 0x8fd3ff, shape: 'octa' },
  }[type] || { color: '#58f0d5', hex: 0x58f0d5, shape: 'octa' };
  const base = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.5, 0.35, 6), sharedMat(0x24313c, { roughness: 0.45, metalness: 0.8 }));
  base.position.y = -1.6; group.add(base);
  const ringMat = new THREE.MeshBasicMaterial({ color: conf.hex, transparent: true, opacity: 0.75, toneMapped: false });
  ringMat.userData.shared = false;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.25, 0.09, 6, 24), ringMat);
  ring.rotation.x = Math.PI / 2; ring.position.y = -1.35; group.add(ring);
  const orb = new THREE.Group(); group.add(orb);
  if (conf.shape === 'missile') {
    const bodyM = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 1.5, 8), sharedMat(0xd9e2ea, { metalness: 0.8, roughness: 0.3 }));
    bodyM.rotation.z = Math.PI / 2; orb.add(bodyM);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.65, 8), new THREE.MeshBasicMaterial({ color: conf.hex, toneMapped: false }));
    nose.rotation.z = -Math.PI / 2; nose.position.x = 1.05; orb.add(nose);
    for (const s of [-1, 1]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.08, 0.65), sharedMat(0x75828f));
      fin.position.set(-0.55, s * 0.36, 0); orb.add(fin);
    }
  } else {
    const geo = conf.shape === 'ico' ? new THREE.IcosahedronGeometry(0.72, 0) : new THREE.OctahedronGeometry(0.8, 0);
    const coreM = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: conf.hex, toneMapped: false }));
    orb.add(coreM);
    const cage = new THREE.Mesh(new THREE.IcosahedronGeometry(1.02, 0), new THREE.MeshBasicMaterial({ color: conf.hex, wireframe: true, transparent: true, opacity: 0.55, toneMapped: false }));
    orb.add(cage); orb.userData.cage = cage;
  }
  const glow = makeGlowSprite(conf.color, 4.4, 0.8); orb.add(glow);
  group.userData = { orb, ring, ringMat, glow, type, baseColor: conf.hex };
  if (type === 'quad' || type === 'haste' || type === 'repair') {
    // Power pickups get a larger beacon ring so they read as high-value targets.
    ring.scale.setScalar(1.35);
    glow.scale.setScalar(1.25);
  }
  return group;
}

// Optional bonus objective: a floating intel data core. Centered at the origin.
export function createIntelVisual() {
  const group = new THREE.Group();
  const coreMat = new THREE.MeshBasicMaterial({ color: 0xffd36b, toneMapped: false });
  coreMat.userData.shared = false;
  const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.95, 0), coreMat);
  core.scale.set(0.85, 1.35, 0.85); group.add(core);
  const shellMat = new THREE.MeshBasicMaterial({ color: 0x58f0d5, wireframe: true, transparent: true, opacity: 0.6, toneMapped: false });
  shellMat.userData.shared = false;
  const shell = new THREE.Mesh(new THREE.IcosahedronGeometry(1.3, 1), shellMat);
  group.add(shell);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x58f0d5, toneMapped: false });
  ringMat.userData.shared = false;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.85, 0.11, 8, 36), ringMat);
  ring.rotation.set(Math.PI / 2.4, 0.4, 0); group.add(ring);
  const ring2 = new THREE.Mesh(new THREE.TorusGeometry(1.45, 0.07, 6, 28), ringMat);
  ring2.rotation.set(-Math.PI / 3, 0, 0.6); group.add(ring2);
  const glow = makeGlowSprite('#ffd36b', 6.8, 0.75); group.add(glow);
  const halo = makeGlowSprite('#58f0d5', 4.2, 0.5); group.add(halo);
  const beacons = [];
  for (let i = 0; i < 3; i++) {
    const a = i * TAU / 3;
    const bitMat = new THREE.MeshBasicMaterial({ color: 0x58f0d5, toneMapped: false });
    bitMat.userData.shared = false;
    const bit = new THREE.Mesh(new THREE.OctahedronGeometry(0.18, 0), bitMat);
    bit.position.set(Math.cos(a) * 2.15, Math.sin(a) * 0.5, Math.sin(a) * 2.15);
    group.add(bit); beacons.push(bit);
  }
  group.userData = { core, coreMat, shell, ring, ring2, glow, halo, beacons, radius: 4.5, kind: 'intel' };
  return group;
}

export function createRelayVisual(pos) {
  const group = new THREE.Group();
  group.position.set(pos[0], pos[1], pos[2]);
  const hullMat = sharedMat(0x2a3442, { roughness: 0.42, metalness: 0.82 });
  const pylon = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 1.35, 2.6, 6), hullMat);
  group.add(pylon);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x58e9ff, toneMapped: false });
  ringMat.userData.shared = false;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(2.5, 0.16, 6, 28), ringMat);
  ring.rotation.x = Math.PI / 2; group.add(ring);
  const ring2 = new THREE.Mesh(new THREE.TorusGeometry(2.0, 0.1, 6, 24), ringMat);
  ring2.rotation.y = Math.PI / 2; group.add(ring2);
  const coreMat = new THREE.MeshBasicMaterial({ color: 0x9df6ff, toneMapped: false });
  coreMat.userData.shared = false;
  const core = new THREE.Mesh(new THREE.OctahedronGeometry(1.15, 0), coreMat);
  core.position.y = 0.4; group.add(core);
  const glow = makeGlowSprite('#58e9ff', 6.5, 0.7); group.add(glow);
  group.userData = { ring, ring2, core, coreMat, ringMat, glow, alive: true, hpFrac: 1 };
  return group;
}

export function setPickupActive(visual, active) {
  visual.visible = active;
}

export function createFlareVisual() {
  const g = new THREE.Group();
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.26, 8, 6), new THREE.MeshBasicMaterial({ color: 0xfff3c4, toneMapped: false }));
  g.add(core);
  const glow = makeGlowSprite('#ffd27a', 4.2, 0.95); g.add(glow);
  return g;
}

// Destructible prop: a pressure fuel tank or a banded supply crate. Centered at the origin.
export function createPropVisual(type = 'fuel') {
  const def = PROPS[type] || PROPS.fuel;
  const group = new THREE.Group();
  if (def.id === 'crate') {
    const boxMat = sharedMat(0x6b5a33, { roughness: 0.55, metalness: 0.55 });
    // Kept inside PROPS.crate.radius (1.8): box ±1.1, straps ±1.15, marker top 1.77.
    const box = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.2, 2.2), boxMat);
    group.add(box);
    const trim = emissiveMat(def.color, 0.9);
    const strapA = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.3, 2.3), trim); group.add(strapA);
    const strapB = new THREE.Mesh(new THREE.BoxGeometry(0.3, 2.3, 2.3), trim); group.add(strapB);
    const cluster = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.36, 1.2), sharedMat(0x3a3340, { roughness: 0.5, metalness: 0.7 }));
    cluster.position.y = 1.22; group.add(cluster);
    const marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 0), emissiveMat(0xffe066, 1));
    marker.position.set(0, 1.55, 0); group.add(marker);
    const glow = makeGlowSprite('#ffd166', 4.2, 0.4); glow.position.y = 0.3; group.add(glow);
  } else {
    const tankMat = sharedMat(0x4a3a36, { roughness: 0.42, metalness: 0.8 });
    const steel = sharedMat(0x77828d, { roughness: 0.35, metalness: 0.88 });
    // Kept inside PROPS.fuel.radius (2.2): tank ends at y ±1.875, valve top 2.16, bands radius 1.16.
    const body = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, 2.7, 12), tankMat);
    group.add(body);
    const capGeo = new THREE.SphereGeometry(1.05, 12, 8);
    const top = new THREE.Mesh(capGeo, steel); top.scale.y = 0.5; top.position.y = 1.35; group.add(top);
    const bottom = new THREE.Mesh(capGeo, steel); bottom.scale.y = 0.5; bottom.position.y = -1.35; group.add(bottom);
    const bandMat = emissiveMat(def.color, 1);
    for (const y of [-0.85, 0, 0.85]) {
      const band = new THREE.Mesh(new THREE.TorusGeometry(1.07, 0.09, 6, 20), bandMat);
      band.rotation.x = Math.PI / 2; band.position.y = y; group.add(band);
    }
    const valve = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.34, 0.42, 8), steel); valve.position.y = 1.95; group.add(valve);
    const warn = new THREE.Mesh(new THREE.OctahedronGeometry(0.3, 0), emissiveMat(0xffe066, 1)); warn.position.set(0, 0, 1.1); group.add(warn);
    const glow = makeGlowSprite('#ff8a3d', 4.6, 0.42); glow.position.y = 0.2; group.add(glow);
  }
  group.userData = { type: def.id, radius: def.radius };
  return group;
}

// Core Heist: the reactor core torn loose from the reactor, carried by a pilot. Centered at the origin.
export function createCoreVisual() {
  const group = new THREE.Group();
  const coreMat = new THREE.MeshBasicMaterial({ color: 0xff5a3a, toneMapped: false }); coreMat.userData.shared = false;
  const core = new THREE.Mesh(new THREE.IcosahedronGeometry(1.25, 1), coreMat); group.add(core);
  const innerMat = new THREE.MeshBasicMaterial({ color: 0xfff1c9, toneMapped: false }); innerMat.userData.shared = false;
  const inner = new THREE.Mesh(new THREE.IcosahedronGeometry(0.62, 1), innerMat); group.add(inner);
  const cageMat = new THREE.MeshBasicMaterial({ color: 0xffb347, wireframe: true, transparent: true, opacity: 0.7, toneMapped: false }); cageMat.userData.shared = false;
  const cage = new THREE.Mesh(new THREE.IcosahedronGeometry(1.7, 1), cageMat); group.add(cage);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xffd166, toneMapped: false }); ringMat.userData.shared = false;
  const rings = [];
  for (let i = 0; i < 2; i++) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.1 + i * 0.35, 0.12, 8, 34), ringMat);
    ring.rotation.set(i ? 1.1 : Math.PI / 2.2, i ? 0.5 : 0, 0.3);
    group.add(ring); rings.push(ring);
  }
  const glow = makeGlowSprite('#ff7a3d', 9.5, 0.75); group.add(glow);
  const halo = makeGlowSprite('#ffd166', 5.6, 0.55); group.add(halo);
  group.userData = { core, inner, cage, rings, glow, halo, radius: 2.4, kind: 'core' };
  return group;
}

// Animated pickup bob + rotation, called per frame.
export function updatePickupVisual(visual, t, phase = 0) {
  const u = visual.userData;
  u.orb.position.y = 0.15 + Math.sin(t * 2.2 + phase) * 0.35;
  u.orb.rotation.y = t * 0.9 + phase;
  u.ring.rotation.z = t * 0.4 + phase;
  u.ringMat.opacity = 0.55 + 0.25 * Math.sin(t * 3 + phase);
  if (u.orb.userData.cage) u.orb.userData.cage.rotation.x = t * 0.5;
}

export function createDustField(count = 700) {
  const geo = new THREE.BufferGeometry();
  const positions = new Float32Array(count * 3);
  const rng = makeRng(771);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (rng() - 0.5) * 520;
    positions[i * 3 + 1] = -10 + rng() * 110;
    positions[i * 3 + 2] = -110 + rng() * 220;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({
    map: glowTexture('#8fc8ff'), color: 0x7bb8e8, size: 0.5, sizeAttenuation: true,
    transparent: true, opacity: 0.42, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  return points;
}
