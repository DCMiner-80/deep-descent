#!/usr/bin/env node
// Post the daily mine, weekly mine and Mine Night reminder to a Discord webhook.
// Reads public data from GET /api/community/digest. No extra dependencies.
import { pathToFileURL } from 'node:url';

export const DEFAULT_SITE = 'https://deep-descent-x0e4wn.freebuff.site';
const MAP_NAMES = { abyss: 'Abyss Mine', arena: 'Foundry Ring', circuit: 'Crossfire', trench: 'Glass Trench', spire: 'Cinder Spire' };
const MOD_NAMES = { none: 'Standard rules', hazard: 'Hazard Surge', shield: 'Thin Shields', meltdown: 'Fast Meltdown', rail: 'Railgun Duel', lowg: 'Low Gravity' };
const DIFF_NAMES = { cadet: 'Cadet', pilot: 'Pilot', ace: 'Ace' };
const OBJ_NAMES = { core: 'Core Run', blackbox: 'Black Box', drill: 'Hold the Drill' };
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MAX_CONTENT = 1900;

export function normalizeSite(value) {
  let s = String(value || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try { s = new URL(s).origin; } catch { return ''; }
  return s.replace(/\/+$/, '');
}

export function mapName(id) { return MAP_NAMES[id] || String(id || 'Mine'); }
export function modifierName(id) { return MOD_NAMES[id] || String(id || 'Standard rules'); }
function diffName(id) { return DIFF_NAMES[id] || String(id || 'Pilot'); }
function objName(id) { return OBJ_NAMES[id] || String(id || 'Core Run'); }

function cleanText(value, max = 40) {
  return String(value === undefined || value === null ? '' : value).replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function fmtDur(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function pad2(n) { return String(n).padStart(2, '0'); }

function utcWindow(startMs, endMs) {
  const a = new Date(Number(startMs));
  const b = new Date(Number(endMs));
  if (!Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime())) return 'Saturday 19:00–21:00 UTC';
  return `${DAYS[a.getUTCDay()]} ${a.getUTCDate()} ${MONTHS[a.getUTCMonth()]} ${a.getUTCFullYear()} ${pad2(a.getUTCHours())}:${pad2(a.getUTCMinutes())}–${pad2(b.getUTCHours())}:${pad2(b.getUTCMinutes())} UTC`;
}

function topLines(top) {
  const rows = Array.isArray(top) ? top.slice(0, 3) : [];
  if (!rows.length) return ['No runs logged yet. Set the first score.'];
  return ['Top pilots:'].concat(rows.map((r, i) => `${i + 1}. ${cleanText(r && r.name, 20) || 'Pilot'} — ${Math.max(0, Math.round(Number(r && r.score) || 0))} pts (${fmtDur(r && r.duration)})`));
}

function rulesLine(cfg = {}) {
  return `${mapName(cfg.mapId)} · ${diffName(cfg.difficulty)} · ${objName(cfg.objective)} · ${modifierName(cfg.modifier)}`;
}

export function formatDigest(digest = {}, kind = 'daily') {
  if (!['daily', 'weekly', 'minenight'].includes(kind)) throw new Error(`Unknown digest kind: ${kind}`);
  const site = normalizeSite(digest.site) || DEFAULT_SITE;
  const lines = [];
  if (kind === 'daily') {
    const d = digest.daily || {};
    lines.push(`MINE OF THE DAY — ${cleanText(d.dayKey, 10) || 'today'}`);
    lines.push(`Rules: ${rulesLine(d)}`);
    if (Number.isFinite(Number(d.seed)) && Number(d.seed) > 0) lines.push(`Seed: ${Math.floor(Number(d.seed))}`);
    lines.push(...topLines(d.top));
    lines.push('Same seed, map and rules for every pilot today. One solo run sets your score.');
    lines.push(`Play free in your browser (no account needed to start): ${site}`);
  } else if (kind === 'weekly') {
    const w = digest.weekly || {};
    lines.push(`WEEKLY COMMUNITY MINE — ${cleanText(w.label, 32) || cleanText(w.weekKey, 10) || 'this week'}${w.weekKey ? ` (${cleanText(w.weekKey, 10)})` : ''}`);
    lines.push(`Rules: ${rulesLine(w)}`);
    if (Number.isFinite(Number(w.seed)) && Number(w.seed) > 0) lines.push(`Seed: ${Math.floor(Number(w.seed))}`);
    lines.push(...topLines(w.top));
    lines.push('Mine Night is every Saturday 19:00–21:00 UTC: play the weekly mine for double XP and the Mine Night ship skin.');
    lines.push(`Play the weekly community mine: ${site}`);
  } else {
    const mn = digest.mineNight || {};
    if (mn.active) {
      lines.push('MINE NIGHT IS LIVE NOW — double XP and the Mine Night ship skin!');
      lines.push(`Window: ${utcWindow(mn.start, mn.end)}`);
    } else {
      lines.push('MINE NIGHT — Saturday 19:00–21:00 UTC');
      lines.push(`Next window: ${utcWindow(mn.nextStart ?? mn.start, mn.nextEnd ?? mn.end)}`);
    }
    const w = digest.weekly || {};
    if (w.mapId || w.weekKey) lines.push(`Weekly mine: ${rulesLine(w)}${w.label ? ` (${cleanText(w.label, 32)})` : ''}`);
    lines.push('Double XP and the Mine Night ship skin for every pilot who finishes a run during the window.');
    lines.push(`Play the weekly community mine: ${site}`);
  }
  let text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length > MAX_CONTENT) text = `${text.slice(0, MAX_CONTENT - 16).trimEnd()}\n…`;
  return text;
}

// Pick a default kind when invoked without --kind: Saturday 18:00-19:00 UTC -> minenight,
// Monday -> weekly, any other time -> daily.
export function pickAutoKind(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const day = d.getUTCDay();
  const hour = d.getUTCHours();
  if (day === 6 && hour >= 18 && hour < 19) return 'minenight';
  if (day === 1) return 'weekly';
  return 'daily';
}

export async function fetchDigest(site, { timeoutMs = 10000 } = {}) {
  const base = normalizeSite(site) || DEFAULT_SITE;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/api/community/digest`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`Digest request failed with HTTP ${res.status}.`);
    const data = await res.json();
    if (!data || typeof data !== 'object') throw new Error('Digest response was not valid JSON.');
    return data;
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('Digest request timed out.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function postWebhook(webhookUrl, content, { fetchImpl = fetch } = {}) {
  const url = String(webhookUrl || '').trim();
  if (!url) throw new Error('DISCORD_WEBHOOK_URL is not set.');
  if (!/^https:\/\/(canary\.|ptb\.)?discord(app)?\.com\/api\/webhooks\//i.test(url)) {
    throw new Error('DISCORD_WEBHOOK_URL is not a Discord webhook URL.');
  }
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'Deep Descent', content, allowed_mentions: { parse: [] } }),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 200); } catch { detail = ''; }
    throw new Error(`Discord webhook failed with HTTP ${res.status}${detail ? `: ${detail}` : ''}.`);
  }
  return true;
}

function parseArgs(argv) {
  const out = { kind: 'auto', site: '', dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') out.dryRun = true;
    else if (arg.startsWith('--kind=')) out.kind = arg.slice(7).trim().toLowerCase();
    else if (arg === '--kind' && argv[i + 1]) out.kind = String(argv[++i]).trim().toLowerCase();
    else if (arg.startsWith('--site=')) out.site = arg.slice(7).trim();
    else if (arg === '--site' && argv[i + 1]) out.site = String(argv[++i]).trim();
    else if (arg === '--help' || arg === '-h') out.help = true;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node scripts/discord-digest.mjs [--kind=daily|weekly|minenight|auto] [--site=URL] [--dry-run]');
    return;
  }
  const kind = args.kind === 'auto' || !args.kind ? pickAutoKind(new Date()) : args.kind;
  if (!['daily', 'weekly', 'minenight'].includes(kind)) throw new Error(`Unknown --kind: ${args.kind}. Use daily, weekly, minenight or auto.`);
  const site = normalizeSite(args.site || process.env.DD_SITE_URL || '') || DEFAULT_SITE;
  const digest = await fetchDigest(site);
  const message = formatDigest(digest, kind);
  if (args.dryRun) {
    console.log(message);
    return;
  }
  const webhook = process.env.DISCORD_WEBHOOK_URL || '';
  if (!String(webhook).trim()) throw new Error('DISCORD_WEBHOOK_URL is not set. Add it as a repository secret or environment variable.');
  await postWebhook(webhook, message);
  console.log(`Posted the ${kind} digest to Discord (${message.length} chars).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err && err.message ? err.message : err); process.exitCode = 1; });
}
