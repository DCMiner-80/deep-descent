// Canvas HUD widgets: spherical radar and the tactical map.
import { CELLS, CELL_BY_ID, FACE_KEYS, facePoint, REACTOR_POS, EXIT_POS } from './level.js';

const RADAR_RANGE = 105;
const KIND_COLORS = {
  start: '#4be8ff', tunnel: '#ff9a4d', hall: '#ffb14a', workshop: '#8df06f', pump: '#ff7b42',
  gallery: '#6fc7ff', armory: '#ff4f5e', vault: '#58f0d5', ante: '#b58cff', reactor: '#ff3d56',
  // Extra radar blip kinds: the Core Heist core and destructible props.
  core: '#ffd166', prop: '#ff9f43',
};
const PICKUP_COLORS = { shield: '#58f0d5', energy: '#ffe066', ammo: '#ff9a4d', quad: '#ff4fa3', haste: '#7dff7a', repair: '#8fd3ff' };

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
  g.save();
  g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.clip();
  g.strokeStyle = 'rgba(90,200,230,0.25)'; g.lineWidth = 0.8;
  for (const r of [R * 0.34, R * 0.67, R]) {
    g.beginPath(); g.ellipse(cx, cy, r, r, 0, 0, Math.PI * 2); g.stroke();
  }
  g.strokeStyle = 'rgba(90,200,230,0.14)';
  g.beginPath(); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.stroke();
  const ang = (t * 1.7) % (Math.PI * 2) - Math.PI / 2;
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
  for (const b of blips) {
    let x = (b.rx / RADAR_RANGE) * R, y = (b.ry / RADAR_RANGE) * R;
    const d = Math.hypot(x, y);
    if (d > R - 5) { x *= (R - 5) / d; y *= (R - 5) / d; }
    const px = cx + x, py = cy - y;
    g.fillStyle = b.color; g.strokeStyle = b.color;
    if (b.kind === 'enemy') {
      const s = b.big ? 3.6 : 2.8;
      g.beginPath(); g.moveTo(px, py - s); g.lineTo(px + s, py + s * 0.8); g.lineTo(px - s, py + s * 0.8); g.closePath(); g.fill();
    } else if (b.kind === 'objective') {
      const s = 4.4 + pulse * 1.2;
      g.lineWidth = 1.4;
      g.beginPath(); g.moveTo(px, py - s); g.lineTo(px + s, py); g.lineTo(px, py + s); g.lineTo(px - s, py); g.closePath(); g.fill();
      g.globalAlpha = 0.5; g.beginPath(); g.arc(px, py, s + 2.5 + pulse * 2, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1;
    } else if (b.kind === 'ally') {
      g.beginPath(); g.arc(px, py, 2.5, 0, Math.PI * 2); g.fill();
    } else if (b.kind === 'pickup') {
      g.globalAlpha = 0.75; g.fillRect(px - 1.4, py - 1.4, 2.8, 2.8); g.globalAlpha = 1;
    } else if (b.kind === 'ping') {
      g.lineWidth = 1.4;
      g.beginPath(); g.arc(px, py, 5, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.moveTo(px - 7, py); g.lineTo(px + 7, py); g.moveTo(px, py - 7); g.lineTo(px, py + 7); g.stroke();
    } else if (b.kind === 'bonus') {
      const s = 3.6 + pulse * 0.9;
      g.lineWidth = 1.3;
      g.beginPath(); g.moveTo(px, py - s); g.lineTo(px + s, py); g.lineTo(px, py + s); g.lineTo(px - s, py); g.closePath(); g.stroke();
      g.globalAlpha = 0.35; g.beginPath(); g.arc(px, py, s + 2.2 + pulse * 1.6, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1;
    } else if (b.kind === 'core') {
      // Core Heist core: a pulsing gold diamond.
      const col = b.color || KIND_COLORS.core;
      g.fillStyle = col; g.strokeStyle = col; g.lineWidth = 1.5;
      const s = 4.2 + pulse * 1.1;
      g.save(); g.translate(px, py); g.rotate(Math.PI / 4);
      g.fillRect(-s * 0.62, -s * 0.62, s * 1.24, s * 1.24);
      g.restore();
      g.globalAlpha = 0.5; g.beginPath(); g.arc(px, py, s + 2.6 + pulse * 2, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1;
    } else if (b.kind === 'prop') {
      // Destructible props: small solid squares.
      const col = b.color || KIND_COLORS.prop;
      g.fillStyle = col; g.strokeStyle = col;
      g.fillRect(px - 2.2, py - 2.2, 4.4, 4.4);
    }
  }
  g.restore();
  g.strokeStyle = 'rgba(130,235,255,0.62)'; g.lineWidth = 1.4;
  g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke();
  g.strokeStyle = 'rgba(130,235,255,0.4)'; g.lineWidth = 1;
  for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12;
    const r1 = i % 6 === 0 ? R - 5 : R - 2.5;
    g.beginPath(); g.moveTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); g.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); g.stroke();
  }
  g.fillStyle = '#d8fbff';
  g.beginPath(); g.moveTo(cx, cy - 5.5); g.lineTo(cx + 4, cy + 4.2); g.lineTo(cx, cy + 2.2); g.lineTo(cx - 4, cy + 4.2); g.closePath(); g.fill();
  g.restore();
}

export function drawMap(canvas, data) {
  const g = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height, k = W / 760;
  g.clearRect(0, 0, W, H);
  g.save();
  g.scale(k, k);
  const bg = g.createLinearGradient(0, 0, 0, 520);
  bg.addColorStop(0, 'rgba(6,16,26,0.97)'); bg.addColorStop(1, 'rgba(3,9,15,0.97)');
  g.fillStyle = bg; g.fillRect(0, 0, 760, 520);
  g.strokeStyle = 'rgba(100,225,255,0.35)'; g.lineWidth = 1; g.strokeRect(0.5, 0.5, 759, 519);
  g.strokeStyle = 'rgba(90,180,210,0.07)'; g.lineWidth = 1;
  for (let x = 0; x < 760; x += 38) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 520); g.stroke(); }
  for (let y = 0; y < 520; y += 38) { g.beginPath(); g.moveTo(0, y); g.lineTo(760, y); g.stroke(); }

  const cells = data.cells || CELLS;
  const cellById = data.cellById || (cells === CELLS ? CELL_BY_ID : Object.fromEntries(cells.map((c) => [c.id, c])));
  const reactorPos = data.reactorPos || REACTOR_POS;
  const exitPos = data.exitPos || EXIT_POS;
  const reactorCellId = data.reactorCellId || 'reactor';
  const exitCellId = data.exitCellId || 'bay';

  // Group cells into decks by their Y centers (single panel for compact maps).
  const ys = cells.map((c) => c.c[1]);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  let groups;
  if (maxY - minY < 8) groups = [{ name: 'TACTICAL MAP', cells }];
  else {
    const mid = (minY + maxY) / 2;
    groups = [
      { name: 'LOWER DECK', cells: cells.filter((c) => c.c[1] < mid) },
      { name: 'UPPER DECK', cells: cells.filter((c) => c.c[1] >= mid) },
    ].filter((gr) => gr.cells.length);
  }
  const panels = groups.length === 1
    ? [{ x: 22, y: 58, w: 716, h: 420 }]
    : [{ x: 22, y: 58, w: 350, h: 420 }, { x: 388, y: 58, w: 350, h: 420 }];

  // header
  g.fillStyle = 'rgba(120,235,255,0.9)';
  g.font = '700 15px Orbitron, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillText(String(data.mapName || 'MINE').toUpperCase(), 24, 30);
  g.fillStyle = 'rgba(140,200,225,0.55)'; g.font = '600 11px Rajdhani, sans-serif';
  const modeLabel = data.mode === 'coop' ? 'MINE RUN' : data.mode === 'survival' ? 'SURVIVAL' : data.mode === 'raid' ? 'LEVIATHAN RAID' : data.mode === 'team' ? 'TEAM ANARCHY' : 'ANARCHY';
  g.fillText('TACTICAL OVERVIEW // ' + modeLabel, 24, 46);
  g.textAlign = 'right'; g.fillStyle = 'rgba(255,209,102,0.8)';
  g.fillText('TAB / M — CLOSE', 738, 34);

  groups.forEach((gr, si) => {
    const panel = panels[si];
    const list = gr.cells;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const c of list) {
      minX = Math.min(minX, c.c[0] - c.h[0]); maxX = Math.max(maxX, c.c[0] + c.h[0]);
      minZ = Math.min(minZ, c.c[2] - c.h[2]); maxZ = Math.max(maxZ, c.c[2] + c.h[2]);
    }
    const pad = 22;
    const sx = (panel.w - pad * 2) / Math.max(1, maxX - minX);
    const sy = (panel.h - pad * 2 - 26) / Math.max(1, maxZ - minZ);
    const s = Math.min(sx, sy, groups.length === 1 ? 3.2 : 2.4);
    const ox = panel.x + (panel.w - (maxX - minX) * s) / 2 - minX * s;
    const oy = panel.y + 30 + (panel.h - 30 - (maxZ - minZ) * s) / 2 - minZ * s;
    const P = (x, z) => [ox + x * s, oy + z * s];
    if (groups.length > 1) {
      g.fillStyle = 'rgba(120,235,255,0.85)';
      g.font = '700 11px Orbitron, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
      g.fillText(gr.name, panel.x + 8, panel.y + 12);
    }
    if (groups.length > 1) {
      g.fillStyle = 'rgba(120,200,225,0.45)'; g.font = '600 9px Rajdhani, sans-serif';
      g.fillText(si === 0 ? 'LANDING BAY → CORE' : 'UPPER DECK ROUTES', panel.x + 110, panel.y + 12);
    }
    g.strokeStyle = 'rgba(90,180,210,0.22)'; g.lineWidth = 1; g.strokeRect(panel.x, panel.y, panel.w, panel.h);

    for (const c of list) {
      const [x0, y0] = P(c.c[0] - c.h[0], c.c[2] - c.h[2]);
      const [x1, y1] = P(c.c[0] + c.h[0], c.c[2] + c.h[2]);
      const col = KIND_COLORS[c.kind] || '#70c8ff';
      g.fillStyle = col + '24';
      g.fillRect(x0, y0, x1 - x0, y1 - y0);
      g.strokeStyle = 'rgba(155,220,245,0.55)'; g.lineWidth = 1.1;
      g.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1);
      g.fillStyle = col; g.globalAlpha = 0.55;
      g.fillRect(x0 + 3, y0 + 3, Math.min(18, x1 - x0 - 6), 2.2);
      g.globalAlpha = 1;
      const rw = x1 - x0, rh = y1 - y0;
      if (rw > 34 && rh > 16) {
        g.fillStyle = 'rgba(205,240,255,0.82)';
        g.font = '600 9.5px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        const label = c.name.toUpperCase();
        const maxChars = Math.max(4, Math.floor((Math.min(rw, rh * 3.4) - 4) / 5.2));
        g.fillText(label.length > maxChars ? label.slice(0, maxChars - 1) + '…' : label, (x0 + x1) / 2, (y0 + y1) / 2 + 1);
      }
      for (const f of FACE_KEYS) {
        if (!c.portals[f]) continue;
        const fp = facePoint(c, f);
        const [px, py] = P(fp[0], fp[2]);
        g.fillStyle = 'rgba(130,245,255,0.9)';
        g.beginPath(); g.arc(px, py, groups.length === 1 ? 3.2 : 2.4, 0, Math.PI * 2); g.fill();
        g.strokeStyle = 'rgba(130,245,255,0.35)'; g.lineWidth = 1;
        g.beginPath(); g.arc(px, py, groups.length === 1 ? 6 : 4.5, 0, Math.PI * 2); g.stroke();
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
      const c = cellById[p.cell];
      if (!c || !list.includes(c)) continue;
      const [x, y] = P(p.pos[0], p.pos[2]);
      g.fillStyle = PICKUP_COLORS[p.type] || '#ff9a4d';
      if (p.power) { g.beginPath(); g.arc(x, y, 3.6, 0, Math.PI * 2); g.fill(); }
      else g.fillRect(x - 1.7, y - 1.7, 3.4, 3.4);
    }
    // Directly drawn props: fuel tanks (orange) and supply crates (gold).
    if (data.props) for (const pr of data.props) {
      if (!pr || !Number.isFinite(Number(pr.x)) || !Number.isFinite(Number(pr.z))) continue;
      const pc = cells.find((c) => Math.abs(pr.x - c.c[0]) <= c.h[0] && Math.abs(pr.z - c.c[2]) <= c.h[2]);
      if (pc ? !list.includes(pc) : groups.length > 1) continue;
      const [x, y] = P(Number(pr.x), Number(pr.z));
      g.fillStyle = pr.type === 'fuel' ? '#ff8a3d' : '#ffd166';
      g.globalAlpha = 0.85; g.fillRect(x - 2.4, y - 2.4, 4.8, 4.8); g.globalAlpha = 1;
    }
    // Core Heist core marker (optional data.core = { x, z, state }).
    if (data.core) {
      const cx = Number(data.core.x), cz = Number(data.core.z);
      if (Number.isFinite(cx) && Number.isFinite(cz)) {
        const coreCell = cells.find((c) => Math.abs(cx - c.c[0]) <= c.h[0] && Math.abs(cz - c.c[2]) <= c.h[2]);
        if (coreCell ? list.includes(coreCell) : groups.length === 1) {
          const [x, y] = P(cx, cz);
          const state = data.core.state || 'loose';
          const col = state === 'delivered' ? '#9dff7a' : state === 'sealed' ? 'rgba(255,209,102,0.4)' : '#ffd166';
          g.save();
          g.fillStyle = col; g.strokeStyle = col; g.lineWidth = 1.6;
          g.translate(x, y); g.rotate(Math.PI / 4);
          g.fillRect(-4.2, -4.2, 8.4, 8.4);
          g.restore();
          g.globalAlpha = 0.45; g.beginPath(); g.arc(x, y, 11, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1;
        }
      }
    }
    // reactor / exit / relays / optional intel core
    if (data.mode === 'coop' || data.mode === 'survival' || data.mode === 'raid') {
      const rc = cellById[reactorCellId];
      if (rc && list.includes(rc)) {
        const [x, y] = P(reactorPos[0], reactorPos[2]);
        g.strokeStyle = data.reactorAlive ? '#ff5a65' : 'rgba(255,90,101,0.35)'; g.lineWidth = 1.8;
        g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.stroke();
        g.fillStyle = data.reactorAlive ? '#ff5a65' : 'rgba(255,90,101,0.35)';
        g.beginPath(); g.arc(x, y, 3, 0, Math.PI * 2); g.fill();
      }
    }
    if (data.mode === 'coop' || data.mode === 'raid') {
      if (data.relays) for (const r of data.relays) {
        const c = cellById[r.cell || reactorCellId];
        if (!c || !list.includes(c)) continue;
        const [x, y] = P(r.pos[0], r.pos[2]);
        g.strokeStyle = r.alive ? '#58e9ff' : 'rgba(88,233,255,0.3)'; g.lineWidth = 1.5;
        g.strokeRect(x - 4, y - 4, 8, 8);
      }
      const bc = cellById[exitCellId];
      if (bc && list.includes(bc)) {
        const [x, y] = P(exitPos[0], exitPos[2]);
        g.fillStyle = data.exitUnlocked ? '#9dff7a' : '#6a7a87';
        g.fillRect(x - 4, y - 4, 8, 8);
        g.strokeStyle = data.exitUnlocked ? '#9dff7a' : '#6a7a87'; g.lineWidth = 1.2; g.strokeRect(x - 6, y - 6, 12, 12);
      }
    }
    if (data.intel) {
      const ic = cellById[data.intel.cell];
      if (ic && list.includes(ic)) {
        const [x, y] = P(data.intel.pos[0], data.intel.pos[2]);
        g.save();
        g.strokeStyle = '#ffd24a'; g.fillStyle = 'rgba(255,210,74,0.35)'; g.lineWidth = 1.6;
        g.beginPath(); g.moveTo(x, y - 7); g.lineTo(x + 7, y); g.lineTo(x, y + 7); g.lineTo(x - 7, y); g.closePath(); g.fill(); g.stroke();
        g.restore();
      }
    }
    // bots
    if (data.bots) for (const b of data.bots) {
      if (!b.alive) continue;
      const c = cellById[b.cell];
      if (!c || !list.includes(c)) continue;
      drawDot(b.pos, b.ally ? '#42f5e6' : b.big ? '#ff8a4d' : '#ff4f5e', b.ally ? 2.6 : b.big ? 3.4 : 2.4);
    }
    // other players
    if (data.players) for (const p of data.players) {
      if (!p.online || !p.alive) continue;
      const c = cellById[p.cell];
      if (!c || !list.includes(c)) continue;
      drawDot(p.pos, p.color || '#42f5e6', 3.1, true);
    }
    // pings
    if (data.pings) for (const pg of data.pings) {
      const c = cellById[pg.cell];
      if (!c || !list.includes(c)) continue;
      const [x, y] = P(pg.pos[0], pg.pos[2]);
      g.strokeStyle = pg.color || '#ffe066'; g.lineWidth = 1.6;
      g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.moveTo(x - 13, y); g.lineTo(x - 5, y); g.moveTo(x + 5, y); g.lineTo(x + 13, y); g.stroke();
    }
    // self
    if (data.self) {
      const c = cellById[data.self.cell];
      if (c && list.includes(c)) {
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
    if ((data.mode === 'coop' || data.mode === 'survival' || data.mode === 'raid') && data.target) {
      const tc = cellById[data.target.cell];
      if (tc && list.includes(tc)) {
        const [x, y] = P(data.target.pos[0], data.target.pos[2]);
        g.strokeStyle = '#ffe066'; g.lineWidth = 1.3;
        g.beginPath(); g.arc(x, y, 11, 0, Math.PI * 2); g.stroke();
      }
    }
  });

  // legend
  g.font = '600 10px Rajdhani, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'left';
  const items = [['#b9ff7d', 'YOU'], ['#42f5e6', 'CREW'], ['#ff4f5e', 'HOSTILES'], ['#ffe066', 'SUPPLY'], ['#ff4fa3', 'POWER-UP']];
  if (data.mode === 'coop' || data.mode === 'raid') items.push(['#58e9ff', 'RELAY'], ['#ff5a65', data.mode === 'raid' ? 'LEVIATHAN' : 'REACTOR'], data.exitUnlocked ? ['#9dff7a', 'EXIT OPEN'] : ['#6a7a87', 'EXIT SEALED']);
  if (data.mode === 'survival') items.push(['#ff5a65', 'REACTOR']);
  if (data.core) items.push(['#ffd166', 'CORE']);
  if (data.intel) items.push(['#ffd24a', 'INTEL CORE']);
  let lx = 26;
  for (const [col, label] of items) {
    g.fillStyle = col; g.fillRect(lx, 497, 7, 7);
    g.fillStyle = 'rgba(190,225,240,0.8)'; g.fillText(label, lx + 11, 501);
    lx += 18 + g.measureText(label).width;
  }
  g.restore();
}

// Screen-edge threat overlay: red arcs show where damage came from, an orange arc and
// label warn about an incoming homing missile. Angle 0 is up, positive is clockwise.
export function drawThreats(canvas, state = {}) {
  const g = canvas.getContext('2d');
  if (!g) return;
  const w = Math.max(1, Math.floor((typeof window !== 'undefined' && window.innerWidth) || canvas.clientWidth || 1280));
  const h = Math.max(1, Math.floor((typeof window !== 'undefined' && window.innerHeight) || canvas.clientHeight || 720));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  g.clearRect(0, 0, w, h);
  const dirs = Array.isArray(state.dirs) ? state.dirs : [];
  const missile = state.missile || null;
  if (!dirs.length && !missile) return;
  const cx = w / 2, cy = h / 2;
  const R = Math.min(w, h) * 0.36;
  const half = 0.24;
  for (const d of dirs) {
    const life = clamp01(1 - (Number(d.age) || 0) / 1600);
    if (life <= 0) continue;
    const power = Math.max(0.4, Math.min(1.6, Number(d.power) || 1));
    const mid = (Number(d.angle) || 0) - Math.PI / 2;
    const a0 = mid - half, a1 = mid + half;
    const alpha = clamp01((0.28 + 0.5 * life) * Math.min(1.25, power));
    g.save();
    g.lineCap = 'round';
    g.strokeStyle = `rgba(255, 77, 90, ${alpha})`;
    g.lineWidth = 8 + power * 5;
    g.shadowColor = 'rgba(255, 60, 80, 0.8)';
    g.shadowBlur = 14;
    g.beginPath(); g.arc(cx, cy, R, a0, a1); g.stroke();
    g.strokeStyle = `rgba(255, 190, 190, ${alpha * 0.6})`;
    g.lineWidth = 2;
    g.shadowBlur = 0;
    g.beginPath(); g.arc(cx, cy, R + 9 + power * 3, a0 + 0.05, a1 - 0.05); g.stroke();
    g.restore();
  }
  if (missile) {
    const mid = (Number(missile.angle) || 0) - Math.PI / 2;
    const pulse = clamp01(Number(missile.pulse) || 0.5);
    const a0 = mid - 0.16, a1 = mid + 0.16;
    g.save();
    g.lineCap = 'round';
    g.strokeStyle = `rgba(255, 165, 61, ${0.55 + 0.4 * pulse})`;
    g.lineWidth = 7 + pulse * 4;
    g.shadowColor = 'rgba(255, 140, 40, 0.9)';
    g.shadowBlur = 16;
    g.beginPath(); g.arc(cx, cy, R - 14, a0, a1); g.stroke();
    g.shadowBlur = 0;
    const lx = cx + Math.cos(mid) * (R + 30);
    const ly = cy + Math.sin(mid) * (R + 30);
    g.font = '700 15px Orbitron, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = `rgba(255, 190, 90, ${0.75 + 0.25 * pulse})`;
    g.fillText('MISSILE LOCK', lx, ly);
    g.font = '600 11px Rajdhani, sans-serif';
    g.fillStyle = 'rgba(255, 220, 160, 0.85)';
    g.fillText(`${Math.max(0, Math.round(Number(missile.dist) || 0))}m — FLARE [F]`, lx, ly + 16);
    g.restore();
  }
}

function clamp01(v) { return Math.max(0, Math.min(1, v)); }
