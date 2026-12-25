// Shareable after-action result card rendered to a PNG on a canvas.

const MAP_NAMES = { abyss: 'Abyss Mine', arena: 'Foundry Ring', circuit: 'Crossfire', trench: 'Glass Trench', spire: 'Cinder Spire' };
const MODE_NAMES = { coop: 'Mine Run', raid: 'Leviathan Raid', anarchy: 'Anarchy', team: 'Team Anarchy', survival: 'Survival' };
const DIFF_NAMES = { cadet: 'Cadet', pilot: 'Pilot', ace: 'Ace' };

export function resultCardTitle(summary = {}) {
  if (summary.outcome === 'complete') return 'MISSION COMPLETE';
  if (summary.outcome === 'failed') return 'MISSION FAILED';
  if (summary.mode === 'team') return 'TEAM ANARCHY COMPLETE';
  if (summary.mode === 'anarchy' || summary.outcome === 'anarchy') return 'ANARCHY COMPLETE';
  return 'AFTER ACTION REPORT';
}

function titleColor(summary = {}) {
  if (summary.outcome === 'complete') return '#8dff6a';
  if (summary.outcome === 'failed') return '#ff6a75';
  return '#ffe066';
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function fitText(ctx, text, maxWidth, startPx, family, weight = '700') {
  let px = startPx;
  while (px > 14) {
    ctx.font = `${weight} ${px}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth) break;
    px -= 2;
  }
  return px;
}

function sortPlayers(summary) {
  const list = Array.isArray(summary?.players) ? [...summary.players] : [];
  if (summary?.mode === 'anarchy' || summary?.mode === 'team') {
    list.sort((a, b) => (Number(b.kills) || 0) - (Number(a.kills) || 0) || (Number(a.deaths) || 0) - (Number(b.deaths) || 0) || (Number(b.score) || 0) - (Number(a.score) || 0));
  } else {
    list.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0) || (Number(a.deaths) || 0) - (Number(b.deaths) || 0) || String(a.callsign || '').localeCompare(String(b.callsign || '')));
  }
  return list;
}

function badgeFor(summary, p) {
  if (summary?.mode === 'survival') {
    if (summary.outcome === 'complete') return { text: 'SURVIVED', color: '#8dff6a' };
    if (summary.outcome === 'failed') return { text: 'REACTOR LOST', color: '#ff6a75' };
  }
  if (summary?.outcome === 'complete' && p.escaped) return { text: 'ESCAPED', color: '#8dff6a' };
  if (summary?.outcome === 'complete') return { text: 'LEFT BEHIND', color: '#ff6a75' };
  if (summary?.outcome === 'failed') return { text: 'MELTDOWN', color: '#ff6a75' };
  if (summary?.mode === 'team') {
    const wt = summary.winnerTeam === 0 || summary.winnerTeam === 1 ? summary.winnerTeam : (String(summary.winner || summary.detail) === 'team:1' ? 1 : 0);
    if ((Number(p.team) === 1 ? 1 : 0) === wt) return { text: 'WINNER', color: '#ffe066' };
    return { text: 'SQUAD', color: '#7f95ad' };
  }
  if (summary?.mode === 'anarchy' && summary.winner && p.pid === summary.winner) return { text: 'WINNER', color: '#ffe066' };
  return { text: '—', color: '#7f95ad' };
}

function drawCard(summary, info = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = 1200; canvas.height = 630;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const W = 1200, H = 630;

  // Background gradient
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#050a12'); bg.addColorStop(0.55, '#0a1524'); bg.addColorStop(1, '#12253a');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

  // Diagonal grid / scanlines
  ctx.save();
  ctx.strokeStyle = 'rgba(88,233,255,0.07)'; ctx.lineWidth = 1;
  for (let x = -H; x < W; x += 36) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + H, H); ctx.stroke(); }
  ctx.strokeStyle = 'rgba(255,255,255,0.025)';
  for (let y = 0; y < H; y += 5) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  ctx.restore();

  // Glow blobs
  const glow = (x, y, r, color) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
  };
  glow(1060, 60, 260, 'rgba(66,245,230,0.13)');
  glow(120, 600, 260, 'rgba(255,179,71,0.10)');

  // Top neon strip
  const strip = ctx.createLinearGradient(0, 0, W, 0);
  strip.addColorStop(0, '#42f5e6'); strip.addColorStop(0.6, '#ffb347'); strip.addColorStop(1, '#ff5fa2');
  ctx.fillStyle = strip; ctx.fillRect(0, 0, W, 7);

  const family = '"Orbitron", "Rajdhani", "Segoe UI", Arial, sans-serif';
  const mono = '"Rajdhani", "Segoe UI", Arial, sans-serif';

  // Brand line
  ctx.fillStyle = '#7f95ad';
  ctx.font = `600 20px ${family}`;
  ctx.fillText('DEEP DESCENT // AFTER ACTION REPORT', 64, 62);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#5d7188';
  ctx.font = `600 18px ${mono}`;
  ctx.fillText('MINE COMBAT NET', W - 64, 62);
  ctx.textAlign = 'left';

  // Title
  const title = resultCardTitle(summary);
  const color = titleColor(summary);
  fitText(ctx, title, W - 128, 72, family, '900');
  ctx.fillStyle = color;
  ctx.shadowColor = color; ctx.shadowBlur = 26;
  ctx.fillText(title, 64, 142);
  ctx.shadowBlur = 0;

  // Subtitle
  const modeName = MODE_NAMES[summary?.mode] || 'Custom';
  const mapName = MAP_NAMES[summary?.mapId] || summary?.mapName || 'Unknown Sector';
  const diffName = DIFF_NAMES[summary?.difficulty] || summary?.difficulty || '';
  const date = new Date(Number(summary?.finishedAt) || Date.now()).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  const sub = `${modeName}  ·  ${mapName}  ·  ${fmtDuration(summary?.duration)}  ·  ${diffName ? diffName + '  ·  ' : ''}${date}`;
  ctx.fillStyle = '#b9cbe0';
  fitText(ctx, sub, W - 128, 25, mono, '600');
  ctx.fillText(sub, 64, 182);

  // Standings panel
  const panelX = 64, panelY = 212, panelW = W - 128, panelH = 336;
  ctx.fillStyle = 'rgba(8,17,28,0.78)';
  roundRect(ctx, panelX, panelY, panelW, panelH, 16); ctx.fill();
  ctx.strokeStyle = 'rgba(88,233,255,0.22)'; ctx.lineWidth = 1.5;
  roundRect(ctx, panelX, panelY, panelW, panelH, 16); ctx.stroke();

  // Header row
  const colRank = panelX + 34, colName = panelX + 86, colScore = panelX + panelW - 300, colKills = panelX + panelW - 180, colBadge = panelX + panelW - 148;
  ctx.font = `700 16px ${family}`;
  ctx.fillStyle = '#5d829d';
  ctx.fillText('#', colRank, panelY + 36);
  ctx.fillText('PILOT', colName, panelY + 36);
  ctx.textAlign = 'right'; ctx.fillText('SCORE', colScore + 60, panelY + 36); ctx.fillText('KILLS', colKills + 50, panelY + 36);
  ctx.textAlign = 'left'; ctx.fillText('RESULT', colBadge, panelY + 36);
  ctx.strokeStyle = 'rgba(88,233,255,0.16)'; ctx.beginPath(); ctx.moveTo(panelX + 24, panelY + 50); ctx.lineTo(panelX + panelW - 24, panelY + 50); ctx.stroke();

  const players = sortPlayers(summary).slice(0, 6);
  const rowH = 44;
  players.forEach((p, i) => {
    const y = panelY + 86 + i * rowH;
    if (i > 0) { ctx.strokeStyle = 'rgba(255,255,255,0.05)'; ctx.beginPath(); ctx.moveTo(panelX + 24, y - 27); ctx.lineTo(panelX + panelW - 24, y - 27); ctx.stroke(); }
    const isSelf = info.pid && p.pid === info.pid;
    const name = String(p.callsign || 'Pilot').slice(0, 16);
    const teamTag = summary?.mode === 'team' ? `[${Number(p.team) === 1 ? 'ORANGE' : 'CYAN'}] ` : '';
    ctx.fillStyle = i === 0 ? '#ffe066' : '#7f95ad';
    ctx.font = `700 22px ${family}`;
    ctx.fillText(String(i + 1), colRank, y);
    ctx.fillStyle = isSelf ? '#42f5e6' : '#e9f4ff';
    const nameSize = fitText(ctx, `${teamTag}${name}${isSelf ? ' (YOU)' : ''}`, colScore - colName - 70, 25, mono, '700');
    ctx.fillText(`${teamTag}${name}${isSelf ? ' (YOU)' : ''}`, colName, y);
    void nameSize;
    ctx.textAlign = 'right';
    ctx.fillStyle = '#e9f4ff'; ctx.font = `700 24px ${mono}`;
    ctx.fillText(String(Math.round(Number(p.score) || 0)), colScore + 60, y);
    ctx.fillText(String(Math.round(Number(p.kills) || 0)), colKills + 50, y);
    ctx.textAlign = 'left';
    const badge = badgeFor(summary, p);
    ctx.font = `700 15px ${family}`;
    const bw = Math.max(74, ctx.measureText(badge.text).width + 22);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    roundRect(ctx, colBadge, y - 20, bw, 26, 7); ctx.fill();
    ctx.fillStyle = badge.color;
    ctx.fillText(badge.text, colBadge + 11, y - 2);
  });
  if (!players.length) {
    ctx.fillStyle = '#7f95ad'; ctx.font = `600 24px ${mono}`;
    ctx.fillText('No pilot data recorded for this run.', colName, panelY + 100);
  }

  // Footer: pilot card + branding
  const footerY = 592;
  ctx.textAlign = 'left';
  if (info.callsign) {
    const lvl = Number.isFinite(Number(info.level)) ? `LVL ${Number(info.level)}` : '';
    const titleText = info.title ? ` · ${String(info.title).toUpperCase()}` : '';
    const gained = Number(info.xpGained) > 0 ? `  ·  +${Number(info.xpGained)} XP` : '';
    ctx.fillStyle = '#e9f4ff'; ctx.font = `700 22px ${family}`;
    const pilotLine = `${String(info.callsign).slice(0, 16).toUpperCase()}${lvl ? '  ·  ' + lvl + titleText : ''}${gained}`;
    fitText(ctx, pilotLine, W - 128 - 330, 22, family, '700');
    ctx.fillText(pilotLine, 64, footerY);
  }
  ctx.textAlign = 'right';
  ctx.fillStyle = '#7f95ad'; ctx.font = `600 18px ${mono}`;
  ctx.fillText('DEEP DESCENT // Created by Doug Cimini', W - 64, footerY);
  ctx.textAlign = 'left';

  // Corner brackets
  ctx.strokeStyle = 'rgba(66,245,230,0.55)'; ctx.lineWidth = 3;
  const b = 26, o = 26;
  for (const [sx, sy] of [[o, o], [W - o, o], [o, H - o], [W - o, H - o]]) {
    ctx.beginPath();
    ctx.moveTo(sx + (sx < W / 2 ? 0 : -b), sy); ctx.lineTo(sx, sy); ctx.lineTo(sx, sy + (sy < H / 2 ? 0 : -b));
    ctx.stroke();
  }
  return canvas;
}

export async function downloadResultCard(summary = {}, info = {}) {
  try {
    const canvas = drawCard(summary || {}, info || {});
    if (!canvas) return false;
    const blob = await new Promise((resolve) => {
      if (typeof canvas.toBlob === 'function') canvas.toBlob((b) => resolve(b), 'image/png');
      else resolve(null);
    });
    let url = '';
    let revoke = false;
    if (blob) { url = URL.createObjectURL(blob); revoke = true; }
    else url = canvas.toDataURL('image/png');
    if (!url) return false;
    const a = document.createElement('a');
    a.href = url;
    a.download = 'deep-descent-result.png';
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    if (revoke) setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 4000);
    return true;
  } catch (err) {
    console.warn('result card failed', err);
    return false;
  }
}
