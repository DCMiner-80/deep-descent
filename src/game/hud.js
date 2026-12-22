// Canvas HUD widgets: spherical radar and the two-level tactical map.
import { CELLS, CELL_BY_ID, FACE_KEYS, facePoint, REACTOR_POS, EXIT_POS } from './level.js';

const RADAR_RANGE = 105;
const KIND_COLORS = {
  start: '#4be8ff', tunnel: '#ff9a4d', hall: '#ffb14a', workshop: '#8df06f', pump: '#ff7b42',
  gallery: '#6fc7ff', armory: '#ff4f5e', vault: '#58f0d5', ante: '#b58cff', reactor: '#ff3d56',
};

export function drawRadar(canvas, blips, t, pulse = 0) {
  const g = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height, k = W / 150;
  g.clearRect(0, 0, W, H);
  g.save();
  g.scale(k, k);
  const cx = 75, cy = 75, R = 66;
  const bg = g.createRadialGradient(cx, cy, 4, cx, cy, R);
  bg.addColorStop(0, 'rgba(8,26,38,0.86)');
  bg.addColorStop(0.72, 'rgba(5,15,24,0.88)');
  bg.addColorStop(1, 'rgba(2,8,14,0.94)');
  g.fillStyle = bg;
  g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
  // clip circle
  g.save();
  g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.clip();
  // range rings
  g.strokeStyle = 'rgba(90,200,230,0.25)'; g.lineWidth = 0.8;
  for (const r of [R * 0.34, R * 0.67, R]) {
    g.beginPath(); g.ellipse(cx, cy, r, r, 0, 0, Math.PI * 2); g.stroke();
  }
  // horizontal/vertical guides with slight perspective ellipses
  g.strokeStyle = 'rgba(90,200,230,0.14)';
  g.beginPath(); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.stroke();
  // sweep wedge
  const ang = (t * 1.7) % (Math.PI * 2) - Math.PI / 2;
  const sweepG = g.createConicGradient ? null : null;
  g.save();
  g.translate(cx, cy);
  g.rotate(ang);
  const grad = g.createLinearGradient(0, 0, 0, -R);
  grad.addColorStop(0, 'rgba(80,240,255,0.0)');
  grad.addColorStop(1, 'rgba(80,240,255,0.18)');
  g.fillStyle = grad;
  g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, R, -Math.PI / 2 - 0.5, -Math.PI / 2); g.closePath(); g.fill();
  g.strokeStyle = 'rgba(120,245,255,0.55)'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -R); g.stroke();
  g.restore();
  // blips
  for (const b of blips) {
    let x = (b.rx / RADAR_RANGE) * R, y = (b.ry / RADAR_RANGE) * R;
    const d = Math.hypot(x, y);
    const clamped = d > R - 5;
    if (clamped) { x *= (R - 5) / d; y *= (R - 5) / d; }
    const px = cx + x, py = cy - y;
    g.fillStyle = b.color;
    g.strokeStyle = b.color;
    if (b.kind === 'enemy') {
      const s = (b.big ? 3.6 : 2.8);
      g.beginPath(); g.moveTo(px, py - s); g.lineTo(px + s, py + s * 0.8); g.lineTo(px - s, py + s * 0.8); g.closePath(); g.fill();
    } else if (b.kind === 'objective') {
      const s = 4.4 + pulse * 1.2;
      g.lineWidth = 1.4;
      g.beginPath(); g.moveTo(px, py - s); g.lineTo(px + s, py); g.lineTo(px, py + s); g.lineTo(px - s, py); g.closePath(); g.fill();
      g.globalAlpha = 0.5; g.beginPath(); g.arc(px, py, s + 2.5 + pulse * 2, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1;
    } else if (b.kind === 'ally') {
      g.beginPath(); g.arc(px, py, 2.5, 0, Math.PI * 2); g.fill();
    } else if (b.kind === 'pickup') {
      g.globalAlpha = 0.75;
      g.fillRect(px - 1.4, py - 1.4, 2.8, 2.8);
      g.globalAlpha = 1;
    }
  }
  g.restore();
  // outer ring + ticks
  g.strokeStyle = 'rgba(130,235,255,0.62)'; g.lineWidth = 1.4;
  g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke();
  g.strokeStyle = 'rgba(130,235,255,0.4)'; g.lineWidth = 1;
  for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12;
    const r1 = i % 6 === 0 ? R - 5 : R - 2.5;
    g.beginPath(); g.moveTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); g.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); g.stroke();
  }
  // self chevron
  g.fillStyle = '#d8fbff';
  g.beginPath(); g.moveTo(cx, cy - 5.5); g.lineTo(cx + 4, cy + 4.2); g.lineTo(cx, cy + 2.2); g.lineTo(cx - 4, cy + 4.2); g.closePath(); g.fill();
  g.restore();
}

const SUBS = [
  { name: 'LOWER DECK', match: (c) => c.c[1] < 40 },
  { name: 'UPPER DECK', match: (c) => c.c[1] >= 40 },
];

export function drawMap(canvas, data) {
  const g = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height, k = W / 760;
  g.clearRect(0, 0, W, H);
  g.save();
  g.scale(k, k);
  // backdrop
  const bg = g.createLinearGradient(0, 0, 0, 520);
  bg.addColorStop(0, 'rgba(6,16,26,0.97)'); bg.addColorStop(1, 'rgba(3,9,15,0.97)');
  g.fillStyle = bg; g.fillRect(0, 0, 760, 520);
  g.strokeStyle = 'rgba(100,225,255,0.35)'; g.lineWidth = 1; g.strokeRect(0.5, 0.5, 759, 519);
  // grid
  g.strokeStyle = 'rgba(90,180,210,0.07)'; g.lineWidth = 1;
  for (let x = 0; x < 760; x += 38) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 520); g.stroke(); }
  for (let y = 0; y < 520; y += 38) { g.beginPath(); g.moveTo(0, y); g.lineTo(760, y); g.stroke(); }

  const cells = data.cells || CELLS;
  const panels = [{ x: 22, y: 58, w: 350, h: 420 }, { x: 388, y: 58, w: 350, h: 420 }];
  SUBS.forEach((sub, si) => {
    const panel = panels[si];
    const list = cells.filter(sub.match);
    if (!list.length) return;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const c of list) {
      minX = Math.min(minX, c.c[0] - c.h[0]); maxX = Math.max(maxX, c.c[0] + c.h[0]);
      minZ = Math.min(minZ, c.c[2] - c.h[2]); maxZ = Math.max(maxZ, c.c[2] + c.h[2]);
    }
    const pad = 18;
    const sx = (panel.w - pad * 2) / (maxX - minX);
    const sy = (panel.h - pad * 2 - 26) / (maxZ - minZ);
    const s = Math.min(sx, sy);
    const ox = panel.x + (panel.w - (maxX - minX) * s) / 2 - minX * s;
    const oy = panel.y + 30 + (panel.h - 30 - (maxZ - minZ) * s) / 2 - minZ * s;
    const P = (x, z) => [ox + x * s, oy + z * s];
    // panel title
    g.fillStyle = 'rgba(120,235,255,0.85)';
    g.font = '700 11px Orbitron, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText(sub.name, panel.x + 8, panel.y + 12);
    g.fillStyle = 'rgba(120,200,225,0.45)'; g.font = '600 9px Rajdhani, sans-serif';
    g.fillText(si === 0 ? 'LANDING BAY → PUMP FOUNDRY' : 'UPPER GALLERY → REACTOR CORE', panel.x + 110, panel.y + 12);
    g.strokeStyle = 'rgba(90,180,210,0.22)'; g.lineWidth = 1; g.strokeRect(panel.x, panel.y, panel.w, panel.h);
    // cells
    for (const c of list) {
      const [x0, y0] = P(c.c[0] - c.h[0], c.c[2] - c.h[2]);
      const [x1, y1] = P(c.c[0] + c.h[0], c.c[2] + c.h[2]);
      const col = KIND_COLORS[c.kind] || '#70c8ff';
      g.fillStyle = col + '24';
      g.fillRect(x0, y0, x1 - x0, y1 - y0);
      g.strokeStyle = 'rgba(155,220,245,0.55)'; g.lineWidth = 1.1;
      g.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1);
      // accent bar
      g.fillStyle = col; g.globalAlpha = 0.55;
      g.fillRect(x0 + 3, y0 + 3, Math.min(18, x1 - x0 - 6), 2.2);
      g.globalAlpha = 1;
      // room name
      const rw = x1 - x0, rh = y1 - y0;
      if (rw > 34 && rh > 16) {
        g.fillStyle = 'rgba(205,240,255,0.82)';
        g.font = '600 9.5px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        const label = c.name.toUpperCase();
        const maxChars = Math.max(4, Math.floor((Math.min(rw, rh * 3.4) - 4) / 5.2));
        g.fillText(label.length > maxChars ? label.slice(0, maxChars - 1) + '…' : label, (x0 + x1) / 2, (y0 + y1) / 2 + 1);
      }
      // portal glow ticks
      for (const f of FACE_KEYS) {
        if (!c.portals[f]) continue;
        const fp = facePoint(c, f);
        const [px, py] = P(fp[0], fp[2]);
        g.fillStyle = 'rgba(130,245,255,0.9)';
        g.beginPath(); g.arc(px, py, 2.4, 0, Math.PI * 2); g.fill();
        g.strokeStyle = 'rgba(130,245,255,0.35)'; g.lineWidth = 1;
        g.beginPath(); g.arc(px, py, 4.5, 0, Math.PI * 2); g.stroke();
      }
    }
    const drawDot = (pos, color, r = 3, ring = false) => {
      const [x, y] = P(pos[0], pos[2]);
      g.fillStyle = color;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      if (ring) { g.strokeStyle = color; g.lineWidth = 1.2; g.beginPath(); g.arc(x, y, r + 3, 0, Math.PI * 2); g.stroke(); }
    };
    // pickups
    if (data.pickups) for (const p of data.pickups) {
      if (!p.active) continue;
      const c = CELL_BY_ID[p.cell];
      if (!c || !sub.match(c)) continue;
      const [x, y] = P(p.pos[0], p.pos[2]);
      g.fillStyle = p.type === 'shield' ? '#58f0d5' : p.type === 'energy' ? '#ffe066' : '#ff9a4d';
      g.fillRect(x - 1.7, y - 1.7, 3.4, 3.4);
    }
    // reactor / exit
    if (data.mode === 'coop') {
      const rc = CELL_BY_ID.reactor;
      if (sub.match(rc)) {
        const [x, y] = P(REACTOR_POS[0], REACTOR_POS[2]);
        g.strokeStyle = data.reactorAlive ? '#ff5a65' : 'rgba(255,90,101,0.35)'; g.lineWidth = 1.8;
        g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.stroke();
        g.fillStyle = data.reactorAlive ? '#ff5a65' : 'rgba(255,90,101,0.35)';
        g.beginPath(); g.arc(x, y, 3, 0, Math.PI * 2); g.fill();
      }
      const bc = CELL_BY_ID.bay;
      if (sub.match(bc)) {
        const [x, y] = P(EXIT_POS[0], EXIT_POS[2]);
        g.fillStyle = data.exitUnlocked ? '#9dff7a' : '#6a7a87';
        g.fillRect(x - 4, y - 4, 8, 8);
        g.strokeStyle = data.exitUnlocked ? '#9dff7a' : '#6a7a87'; g.lineWidth = 1.2; g.strokeRect(x - 6, y - 6, 12, 12);
      }
    }
    // bots
    if (data.bots) for (const b of data.bots) {
      if (!b.alive) continue;
      const c = CELL_BY_ID[b.cell];
      if (!c || !sub.match(c)) continue;
      drawDot(b.pos, b.big ? '#ff8a4d' : '#ff4f5e', b.big ? 3.4 : 2.4);
    }
    // other players
    if (data.players) for (const p of data.players) {
      if (!p.online || !p.alive) continue;
      const c = CELL_BY_ID[p.cell];
      if (!c || !sub.match(c)) continue;
      drawDot(p.pos, p.color || '#42f5e6', 3.1, true);
    }
    // self
    if (data.self) {
      const c = CELL_BY_ID[data.self.cell];
      if (c && sub.match(c)) {
        const [x, y] = P(data.self.pos[0], data.self.pos[2]);
        const fx = data.self.fwd[0], fz = data.self.fwd[2];
        const fl = Math.hypot(fx, fz) || 1;
        const ax = fx / fl, az = fz / fl;
        const px = -az, pz = ax;
        g.save();
        g.fillStyle = '#b9ff7d';
        g.strokeStyle = 'rgba(4,10,16,0.9)'; g.lineWidth = 1.4;
        g.shadowColor = '#7dff55'; g.shadowBlur = 8;
        g.beginPath();
        g.moveTo(x + ax * 9, y + az * 9);
        g.lineTo(x - ax * 5 + px * 5.2, y - az * 5 + pz * 5.2);
        g.lineTo(x - ax * 2, y - az * 2);
        g.lineTo(x - ax * 5 - px * 5.2, y - az * 5 - pz * 5.2);
        g.closePath(); g.fill(); g.stroke();
        g.restore();
      }
    }
    // objective hint on panel
    if (data.mode === 'coop' && data.target) {
      const tc = CELL_BY_ID[data.target.cell];
      if (tc && sub.match(tc)) {
        const [x, y] = P(data.target.pos[0], data.target.pos[2]);
        g.strokeStyle = '#ffe066'; g.lineWidth = 1.3;
        g.beginPath(); g.arc(x, y, 11, 0, Math.PI * 2); g.stroke();
      }
    }
  });
  // footer legend
  g.font = '600 10px Rajdhani, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'left';
  const items = [['#b9ff7d', 'YOU'], ['#42f5e6', 'CREW'], ['#ff4f5e', 'HOSTILES'], ['#ffe066', 'SUPPLY'], ['#ff5a65', 'REACTOR'], data.exitUnlocked ? ['#9dff7a', 'EXIT OPEN'] : ['#6a7a87', 'EXIT SEALED']];
  let lx = 26;
  for (const [col, label] of items) {
    g.fillStyle = col; g.fillRect(lx, 497, 7, 7);
    g.fillStyle = 'rgba(190,225,240,0.8)'; g.fillText(label, lx + 11, 501);
    lx += 22 + g.measureText(label).width;
  }
  // close hint
  g.textAlign = 'right'; g.fillStyle = 'rgba(140,205,225,0.65)';
  g.fillText('RELEASE [TAB] TO CLOSE', 742, 501);
  g.restore();
}

export function radarBlipsFor(data) {
  // data already rotated into local view coordinates by the caller.
  return data;
}
