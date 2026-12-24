// Match replay viewer: draws a schematic top-down timeline of a saved replay on a 2D canvas.
import { t } from './i18n.js';

const COLORS = ['#42f5e6', '#ffd166', '#ff6b9d', '#8df06f', '#b58cff', '#ff9b4a', '#6db8ff', '#f2f2f2'];

let view = null;

function $(id) { return document.getElementById(id); }

function fmt(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function normalizeReplay(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const samples = (Array.isArray(r.samples) ? r.samples : [])
    .filter((s) => s && Array.isArray(s.p) && Number.isFinite(Number(s.t)))
    .map((s) => ({ t: Math.max(0, Number(s.t)), p: s.p.map((pt) => (Array.isArray(pt) ? [Number(pt[0]) || 0, Number(pt[1]) || 0, Number(pt[2]) || 0] : [0, 0, 0])) }))
    .sort((a, b) => a.t - b.t);
  const events = (Array.isArray(r.events) ? r.events : [])
    .filter((e) => e && typeof e.kind === 'string' && Number.isFinite(Number(e.t)))
    .map((e) => ({ t: Math.max(0, Number(e.t)), kind: e.kind, by: typeof e.by === 'string' ? e.by : '', target: typeof e.target === 'string' ? e.target : '' }))
    .sort((a, b) => a.t - b.t);
  const cells = (Array.isArray(r.cells) ? r.cells : [])
    .filter((c) => Array.isArray(c) && c.length >= 4 && c.slice(0, 4).every((n) => Number.isFinite(Number(n))))
    .map((c) => c.slice(0, 4).map(Number));
  const players = (Array.isArray(r.players) ? r.players : [])
    .map((p) => (p && typeof p === 'object' ? String(p.name || '') : String(p || '')))
    .filter(Boolean)
    .slice(0, 8);
  const lastT = Math.max(0, ...samples.map((s) => s.t), ...events.map((e) => e.t));
  const dur = Math.max(1, Number(r.dur) > 0 ? Number(r.dur) : lastT);
  return { samples, events, cells, players, dur, mapId: r.mapId || '', mode: r.mode || '' };
}

function eventText(e) {
  const a = e.by || 'Pilot';
  const b = e.target || 'Pilot';
  if (e.kind === 'kill') return t('replay.event.kill', { a, b });
  if (e.kind === 'death') return t('replay.event.death', { a: e.target || 'Pilot' });
  if (e.kind === 'escape') return t('replay.event.escape', { a });
  if (e.kind === 'down') return t('replay.event.down', { a: e.target || 'Pilot' });
  if (e.kind === 'revive') return t('replay.event.revive', { a, b });
  const key = `replay.event.${e.kind}`;
  const text = t(key);
  return text === key ? e.kind : text;
}

function boundsFor(replay) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const add = (x, z) => {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  };
  for (const c of replay.cells) { add(c[0], c[1]); add(c[0] + c[2], c[1] + c[3]); }
  for (const s of replay.samples) for (const pt of s.p) add(pt[0], pt[2]);
  if (!Number.isFinite(minX) || !Number.isFinite(minZ)) return { minX: -100, maxX: 100, minZ: -100, maxZ: 100 };
  const span = Math.max(1, maxX - minX, maxZ - minZ);
  const pad = span * 0.08;
  return { minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad };
}

function drawFrame() {
  const canvas = $('replay-canvas');
  if (!canvas || !view) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const W = canvas.width, H = canvas.height;
  const replay = view.replay;

  ctx.clearRect(0, 0, W, H);
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#050a12'); bg.addColorStop(1, '#0b1a2b');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

  const b = boundsFor(replay);
  const padX = 36, padY = 30;
  const sx = (W - padX * 2) / Math.max(1, b.maxX - b.minX);
  const sz = (H - padY * 2) / Math.max(1, b.maxZ - b.minZ);
  const scale = Math.min(sx, sz);
  const offX = (W - (b.maxX - b.minX) * scale) / 2 - b.minX * scale;
  const offY = (H - (b.maxZ - b.minZ) * scale) / 2 - b.minZ * scale;
  const px = (x) => offX + x * scale;
  const py = (z) => H - (offY + z * scale);

  // Grid
  ctx.strokeStyle = 'rgba(88,233,255,0.08)'; ctx.lineWidth = 1;
  const gridCount = 8;
  for (let i = 0; i <= gridCount; i++) {
    const gx = padX + ((W - padX * 2) * i) / gridCount;
    const gy = padY + ((H - padY * 2) * i) / gridCount;
    ctx.beginPath(); ctx.moveTo(gx, padY); ctx.lineTo(gx, H - padY); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(padX, gy); ctx.lineTo(W - padX, gy); ctx.stroke();
  }

  if (replay.cells.length) {
    for (const c of replay.cells) {
      const x = px(c[0]), y = py(c[1] + c[3]);
      const w = Math.abs(c[2]) * scale, h = Math.abs(c[3]) * scale;
      ctx.fillStyle = 'rgba(66,245,230,0.08)';
      ctx.strokeStyle = 'rgba(66,245,230,0.32)';
      ctx.lineWidth = 1.2;
      ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h);
    }
  } else {
    ctx.fillStyle = 'rgba(160,190,210,0.55)';
    ctx.font = '600 13px Rajdhani, Segoe UI, sans-serif';
    ctx.fillText(t('replay.noMap'), padX + 4, padY + 14);
  }

  // Trails up to the current time.
  const upto = view.time;
  const colors = {};
  replay.players.forEach((name, idx) => { colors[String(name).toLowerCase()] = COLORS[idx % COLORS.length]; });
  function interpAt(tVal) {
    // Returns the latest sample at or before tVal and the next one after it.
    let prev = null, next = null;
    for (const s of replay.samples) {
      if (s.t <= tVal) prev = s;
      else { next = s; break; }
    }
    return { prev, next };
  }
  function posAt(idx, tVal) {
    const { prev, next } = interpAt(tVal);
    const a = prev?.p?.[idx];
    // Never use a later sample as the position: a pilot with no earlier sample is not drawn yet.
    if (!a) return null;
    const c = next?.p?.[idx];
    if (c && next && next.t > prev.t) {
      const f = Math.max(0, Math.min(1, (tVal - prev.t) / (next.t - prev.t)));
      if (c.length === a.length) {
        const out = a.map((v, k) => v + (c[k] - v) * f);
        // When the sample gap is long, keep the earlier known point instead of guessing a far jump.
        return next.t - prev.t > 20 ? a : out;
      }
    }
    return a;
  }
  const playerCount = Math.max(replay.players.length, ...replay.samples.map((s) => s.p.length), 0);
  for (let idx = 0; idx < playerCount; idx++) {
    const name = replay.players[idx] || `Pilot ${idx + 1}`;
    const color = COLORS[idx % COLORS.length];
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.globalAlpha = 0.85;
    ctx.beginPath();
    let started = false;
    for (const s of replay.samples) {
      if (s.t > upto) break;
      const pt = s.p[idx];
      if (!pt) continue;
      const x = px(pt[0]), y = py(pt[2]);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke(); ctx.globalAlpha = 1;
    const cur = posAt(idx, upto);
    if (cur) {
      const x = px(cur[0]), y = py(cur[2]);
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#031015'; ctx.lineWidth = 2; ctx.stroke();
      ctx.font = '700 12px Rajdhani, Segoe UI, sans-serif';
      ctx.fillStyle = '#e9f4ff';
      ctx.fillText(String(name).slice(0, 16), x + 9, y - 8);
    }
  }

  // Event markers up to the current time.
  for (const e of replay.events) {
    if (e.t > upto) break;
    const idx = replay.players.findIndex((n) => String(n).toLowerCase() === String(e.by || e.target || '').toLowerCase());
    if (idx < 0) continue;
    const pos = posAt(idx, e.t);
    if (!pos) continue;
    const x = px(pos[0]), y = py(pos[2]);
    const kill = e.kind === 'kill' || e.kind === 'death' || e.kind === 'down';
    ctx.fillStyle = kill ? '#ff5b68' : e.kind === 'escape' ? '#8df06f' : '#ffd166';
    ctx.globalAlpha = 0.9;
    ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
  }

  // Corner frame.
  ctx.strokeStyle = 'rgba(66,245,230,0.5)'; ctx.lineWidth = 2;
  ctx.strokeRect(12, 12, W - 24, H - 24);
}

function updateControls() {
  if (!view) return;
  const timeEl = $('replay-time');
  const seek = $('replay-seek');
  const playBtn = $('replay-play');
  if (timeEl) timeEl.textContent = `${fmt(view.time)} / ${fmt(view.replay.dur)}`;
  if (seek && document.activeElement !== seek) seek.value = String(Math.round((view.time / view.replay.dur) * 1000));
  else if (seek && !view.seeking) seek.value = String(Math.round((view.time / view.replay.dur) * 1000));
  if (playBtn) playBtn.textContent = view.playing ? t('replay.pause') : t('replay.play');
  const list = $('replay-events');
  if (list) {
    for (const row of list.querySelectorAll('.replay-event')) {
      row.classList.toggle('active', Number(row.dataset.t) <= view.time);
    }
  }
}

function tick(ts) {
  if (!view) return;
  if (view.playing) {
    if (!view.lastTs) view.lastTs = ts;
    const dt = Math.min(0.25, Math.max(0, (ts - view.lastTs) / 1000)) * view.speed;
    view.lastTs = ts;
    view.time = Math.min(view.replay.dur, view.time + dt);
    if (view.time >= view.replay.dur) { view.playing = false; }
    drawFrame();
    updateControls();
  } else {
    view.lastTs = 0;
  }
  view.raf = requestAnimationFrame(tick);
}

function buildEventList() {
  const list = $('replay-events');
  if (!list || !view) return;
  list.replaceChildren();
  if (!view.replay.events.length) {
    const empty = document.createElement('div');
    empty.className = 'record-empty';
    empty.textContent = t('replay.emptyEvents');
    list.append(empty);
    return;
  }
  for (const e of view.replay.events) {
    const row = document.createElement('div');
    row.className = `replay-event${e.t <= view.time ? ' active' : ''}`;
    row.dataset.t = String(e.t);
    const time = document.createElement('span');
    time.className = 'replay-event-time mono';
    time.textContent = fmt(e.t);
    const text = document.createElement('span');
    text.className = 'replay-event-text';
    text.textContent = eventText(e);
    row.append(time, text);
    row.addEventListener('click', () => { if (!view) return; view.time = Math.min(view.replay.dur, Math.max(0, e.t)); view.playing = false; view.lastTs = 0; drawFrame(); updateControls(); });
    list.append(row);
  }
}

export function openReplay(replay, title = '') {
  const overlay = $('replay-overlay');
  if (!overlay) return false;
  closeReplay();
  const data = normalizeReplay(replay);
  const titleEl = $('replay-title');
  if (titleEl) titleEl.textContent = title || t('replay.title');
  view = { replay: data, time: 0, playing: false, speed: 1, raf: 0, lastTs: 0, seeking: false };
  const speedSel = $('replay-speed');
  if (speedSel) speedSel.value = '1';
  const seek = $('replay-seek');
  if (seek) { seek.value = '0'; seek.oninput = () => { if (!view) return; view.seeking = true; view.time = (Number(seek.value) / 1000) * view.replay.dur; view.lastTs = 0; drawFrame(); updateControls(); }; seek.onchange = () => { if (view) view.seeking = false; }; }
  const playBtn = $('replay-play');
  if (playBtn) playBtn.onclick = () => {
    if (!view) return;
    if (!view.playing && view.time >= view.replay.dur) view.time = 0;
    view.playing = !view.playing; view.lastTs = 0;
    updateControls();
    if (!view.playing) { drawFrame(); }
  };
  $('replay-close').onclick = () => closeReplay();
  if (speedSel) speedSel.onchange = () => { if (view) view.speed = Math.max(0.25, Math.min(8, Number(speedSel.value) || 1)); };
  overlay.classList.remove('hidden');
  buildEventList();
  drawFrame();
  updateControls();
  if (!view.raf) view.raf = requestAnimationFrame(tick);
  return true;
}

export function closeReplay() {
  if (!view) return;
  if (view.raf) cancelAnimationFrame(view.raf);
  view = null;
  const overlay = $('replay-overlay');
  if (overlay) overlay.classList.add('hidden');
}

export function isReplayOpen() { return !!view; }

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && view) { e.stopPropagation(); closeReplay(); }
  });
}
