// Cloudflare Worker API for Deep Descent: auth, rooms, realtime tickets, results.
import { createFreebuffAuth, isSameOriginRequest } from '@freebuff/auth';
import { createRealtimeTicket, publishRealtime } from '../freebuff-realtime/server.js';
import {
  MODES, DIFFICULTIES, MAX_PLAYERS, KILL_LIMIT, DEFAULT_ROUND_MINUTES, MAX_BOTS,
  KILL_LIMIT_MIN, KILL_LIMIT_MAX, cleanCallsign, cleanRoomName,
} from './shared/config.js';
import {
  OBJECTIVE_IDS, SAFETY_REASONS, FRIEND_CODE_RE, normalizeFriendCode,
  profileFromRow, resolveSelection, newUnlocks, runXp, levelFromXp, levelTitle,
  getChallenges, validateRunResult,
} from './shared/features.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MEMBER_STALE_MS = 45 * 60 * 1000;
const ROOM_STALE_MS = 6 * 60 * 60 * 1000;
const HOST_STALE_MS = 80 * 1000;
const ROOM_KEEP_MS = 3 * 60 * 60 * 1000;
const ONLINE_MS = 75 * 1000;
const MAP_IDS = new Set(['abyss', 'arena', 'circuit', 'trench']);

function cleanMap(value, mode) {
  const v = String(value || '');
  if (MAP_IDS.has(v)) return v;
  return mode === 'coop' ? 'abyss' : 'arena';
}
function cleanKillLimit(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.max(KILL_LIMIT_MIN, Math.min(KILL_LIMIT_MAX, n)) : KILL_LIMIT;
}
function cleanRoundMinutes(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_ROUND_MINUTES;
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.max(0, Math.min(30, n)) : DEFAULT_ROUND_MINUTES;
}
function cleanBots(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.max(0, Math.min(MAX_BOTS, n)) : 0;
}
function cleanObjective(value, mode) {
  if (mode !== 'coop') return 'core';
  const v = String(value || '');
  return OBJECTIVE_IDS.includes(v) ? v : 'core';
}
function cleanFlag(value, fallback = 1) {
  if (value === undefined || value === null || value === '') return fallback ? 1 : 0;
  return value === true || value === 1 || value === '1' || value === 'true' || value === 'on' ? 1 : 0;
}
function cleanFillBots(value, mode) {
  return mode === 'coop' ? 0 : cleanFlag(value, 0);
}
// Bots at launch: an explicit count, or every empty pilot slot when fill_bots is on.
function effectiveBotCount(room, memberCount = 0) {
  if (room.fill_bots && room.mode !== 'coop') {
    const free = Math.max(0, Math.floor(Number(room.max_players) || 0) - Math.max(0, Math.floor(Number(memberCount) || 0)));
    return Math.min(MAX_BOTS, free);
  }
  return cleanBots(room.bot_count);
}

// Per-user write limits. Room creation and reports count rows that persist;
// joins, friend requests and invites use the append-only rate_events table
// (their source rows can be deleted by the other pilot or by room cleanup).
const RATE_LIMITS = {
  room_create: { limit: 10, windowMs: 10 * 60 * 1000 },
  room_join: { limit: 30, windowMs: 10 * 60 * 1000 },
  friend_request: { limit: 20, windowMs: 60 * 60 * 1000 },
  invite: { limit: 20, windowMs: 60 * 60 * 1000 },
  report: { limit: 20, windowMs: 60 * 60 * 1000 },
};
function rateCutoff(kind, now) { return now - RATE_LIMITS[kind].windowMs; }
function rateExceeded(kind, count) { return (Number(count) || 0) >= RATE_LIMITS[kind].limit; }
async function rateCount(env, sub, kind, now) {
  const row = await env.DB.prepare('SELECT COUNT(*) AS c FROM rate_events WHERE user_sub = ? AND kind = ? AND created_at > ?')
    .bind(sub, kind, rateCutoff(kind, now)).first();
  return Number(row?.c) || 0;
}
async function rateRecord(env, sub, kind, now) {
  await env.DB.prepare('INSERT INTO rate_events (user_sub, kind, created_at) VALUES (?, ?, ?)').bind(sub, kind, now).run();
}
// Bot count clients must build the world with: the launched count while a fill-bots match is live.
function roomBotCount(room) {
  if (room && room.status === 'playing' && room.fill_bots && room.mode !== 'coop') return cleanBots(room.launch_bots);
  return cleanBots(room && room.bot_count);
}

// Offline runs are untrusted input: validate, clamp, and recompute XP on the server.
const IMPORT_MAX_RUNS = 30;
const IMPORT_MAX_XP = 20000;
const IMPORT_OUTCOMES = ['complete', 'failed', 'anarchy'];
function importFlag(value) { return value === true || value === 1 || value === '1'; }
function offlineImportXp(runs) {
  if (!Array.isArray(runs)) return { xp: 0, count: 0 };
  let total = 0, count = 0;
  for (const raw of runs.slice(0, IMPORT_MAX_RUNS)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const mode = String(raw.mode || '');
    if (!MODES[mode]) continue;
    const mapId = String(raw.mapId || '');
    if (!MAP_IDS.has(mapId)) continue;
    const difficulty = String(raw.difficulty || '');
    if (!DIFFICULTIES[difficulty]) continue;
    const outcome = String(raw.outcome || '');
    if (!IMPORT_OUTCOMES.includes(outcome)) continue;
    if (mode === 'coop' ? outcome === 'anarchy' : outcome !== 'anarchy') continue;
    const score = Math.max(0, Math.min(10000000, Math.floor(Number(raw.score) || 0)));
    const kills = Math.max(0, Math.min(999, Math.floor(Number(raw.kills) || 0)));
    const duration = Math.max(0, Math.min(7200, Math.floor(Number(raw.duration) || 0)));
    if (mode === 'coop') {
      const full = outcome === 'complete' && importFlag(raw.escaped);
      total += runXp({ mode, difficulty, outcome, score, kills, escaped: full, won: full, duration });
    } else {
      total += runXp({ mode, difficulty, outcome, score, kills, escaped: false, won: importFlag(raw.won), duration });
    }
    count++;
  }
  return { xp: Math.min(IMPORT_MAX_XP, total), count };
}

// Admin report review helpers (pure so tests can cover escaping and validation).
const REPORT_STATUSES = ['new', 'reviewed', 'dismissed', 'actioned'];
function cleanReportStatus(value) {
  const v = String(value || '');
  return REPORT_STATUSES.includes(v) ? v : '';
}
function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function adminSubs(env) {
  return new Set(String(env?.ADMIN_SUBS || '').split(',').map((s) => s.trim()).filter(Boolean));
}
function isAdminUser(env, user) {
  return !!(user && user.sub && adminSubs(env).has(user.sub));
}
function adminReportsHtml({ reports = [], status = '', counts = {}, admin = '' } = {}) {
  const total = Object.values(counts).reduce((sum, n) => sum + (Number(n) || 0), 0);
  const filters = [['', `All (${total})`], ...REPORT_STATUSES.map((s) => [s, `${s} (${Number(counts[s]) || 0})`])];
  const links = filters.map(([id, label]) => `<a class="${id === status ? 'on' : ''}" href="/admin/reports${id ? `?status=${id}` : ''}">${escapeHtml(label)}</a>`).join(' ');
  const rows = reports.map((r) => {
    const created = Number.isFinite(Number(r.created_at)) ? new Date(Number(r.created_at)).toISOString() : '';
    const current = cleanReportStatus(r.status) || 'new';
    const options = REPORT_STATUSES.map((s) => `<option value="${s}"${s === current ? ' selected' : ''}>${s}</option>`).join('');
    const id = escapeHtml(String(r.id ?? ''));
    return `<tr><td>${id}</td><td>${escapeHtml(created)}</td><td>${escapeHtml(r.reporter_sub)}</td><td>${escapeHtml(r.target_name)}</td>`
      + `<td>${escapeHtml(r.reason)}</td><td>${escapeHtml(r.room_code)}</td><td><span class="st st-${escapeHtml(current)}">${escapeHtml(current)}</span>`
      + `${r.reviewed_by ? `<br><small>${escapeHtml(r.reviewed_by)}</small>` : ''}</td>`
      + `<td><form method="post" action="/admin/reports/${escapeHtml(encodeURIComponent(String(r.id ?? '')))}/status"><select name="status">${options}</select> <button type="submit">Save</button></form></td></tr>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Deep Descent — Reports</title>`
    + '<style>body{margin:0;padding:24px;background:#050a12;color:#d7e6f2;font:14px/1.45 system-ui,sans-serif}h1{margin:0 0 4px;font-size:20px;letter-spacing:.08em;color:#42f5e6}nav{margin:16px 0}nav a{color:#9fc3da;text-decoration:none;margin-right:10px;padding:4px 10px;border:1px solid #1d3348;border-radius:4px}nav a.on{color:#050a12;background:#42f5e6}table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:8px;border-bottom:1px solid #16283a;vertical-align:top}th{color:#7fa3bd;font-weight:600}.st{padding:2px 6px;border-radius:3px;background:#16283a}.st-new{background:#5a3a12}.st-actioned{background:#123a2b}.st-dismissed{opacity:.65}form{margin:0;display:flex;gap:6px;align-items:center}select,button{background:#0c1826;color:#d7e6f2;border:1px solid #24405a;border-radius:4px;padding:4px 6px}button{cursor:pointer}.empty{color:#7fa3bd;padding:24px 0}</style></head>'
    + `<body><h1>DEEP DESCENT // REPORTS</h1><p>Signed in as ${escapeHtml(admin)} · newest 200 · times in UTC</p><nav>${links}</nav>`
    + (reports.length
      ? `<table><thead><tr><th>ID</th><th>Time</th><th>Reporter</th><th>Target</th><th>Reason</th><th>Room</th><th>Status</th><th>Set status</th></tr></thead><tbody>${rows}</tbody></table>`
      : '<p class="empty">No reports found.</p>')
    + '</body></html>';
}

function parseMatchState(raw) {
  if (!raw) return null;
  try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : null; } catch { return null; }
}
function matchRules(room) {
  const mode = room.mode;
  return {
    killLimit: cleanKillLimit(room.kill_limit),
    roundMinutes: cleanRoundMinutes(room.round_minutes),
    botCount: cleanBots(room.bot_count),
    relays: !!room.relays,
    objective: cleanObjective(room.objective, mode),
    boss: !!room.boss && mode === 'coop',
    hazards: !!room.hazards,
  };
}
function startInfo(room, matchId, seed, startedAt, memberCount = 0) {
  return {
    matchId, seed, mode: room.mode, difficulty: room.difficulty,
    mapId: cleanMap(room.map, room.mode), rules: { ...matchRules(room), botCount: effectiveBotCount(room, memberCount) },
    startedAt, serverNow: Date.now(),
  };
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    sub TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT 'Pilot',
    created_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    missions INTEGER NOT NULL DEFAULT 0,
    escapes INTEGER NOT NULL DEFAULT 0,
    best_score INTEGER NOT NULL DEFAULT 0,
    kills INTEGER NOT NULL DEFAULT 0,
    deaths INTEGER NOT NULL DEFAULT 0,
    xp INTEGER NOT NULL DEFAULT 0,
    skin TEXT NOT NULL DEFAULT 'standard',
    trail TEXT NOT NULL DEFAULT 'ion',
    badge TEXT NOT NULL DEFAULT 'rookie',
    decal TEXT NOT NULL DEFAULT 'none',
    ship_class TEXT NOT NULL DEFAULT 'vanguard',
    loadout TEXT NOT NULL DEFAULT 'skirmisher',
    friend_code TEXT,
    offline_imported INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS rooms (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'coop',
    difficulty TEXT NOT NULL DEFAULT 'pilot',
    max_players INTEGER NOT NULL DEFAULT 8,
    host_sub TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'lobby',
    seed INTEGER NOT NULL,
    match_id INTEGER NOT NULL DEFAULT 0,
    map TEXT NOT NULL DEFAULT 'abyss',
    is_private INTEGER NOT NULL DEFAULT 0,
    kill_limit INTEGER NOT NULL DEFAULT 15,
    round_minutes INTEGER NOT NULL DEFAULT 6,
    bot_count INTEGER NOT NULL DEFAULT 0,
    relays INTEGER NOT NULL DEFAULT 1,
    auto_start INTEGER NOT NULL DEFAULT 0,
    auto_rematch INTEGER NOT NULL DEFAULT 0,
    objective TEXT NOT NULL DEFAULT 'core',
    boss INTEGER NOT NULL DEFAULT 1,
    hazards INTEGER NOT NULL DEFAULT 1,
    fill_bots INTEGER NOT NULL DEFAULT 0,
    launch_bots INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER,
    match_state TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS room_members (
    room_code TEXT NOT NULL,
    user_sub TEXT NOT NULL,
    callsign TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    team INTEGER NOT NULL DEFAULT 0,
    ready INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (room_code, user_sub)
  )`,
  `CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_code TEXT NOT NULL,
    match_id INTEGER NOT NULL,
    seed INTEGER NOT NULL,
    mode TEXT NOT NULL,
    difficulty TEXT NOT NULL,
    outcome TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    duration INTEGER NOT NULL DEFAULT 0,
    players TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS friendships (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    requester_sub TEXT NOT NULL,
    addressee_sub TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(requester_sub, addressee_sub)
  )`,
  `CREATE TABLE IF NOT EXISTS room_invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_sub TEXT NOT NULL,
    to_sub TEXT NOT NULL,
    room_code TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(from_sub, to_sub, room_code)
  )`,
  `CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reporter_sub TEXT NOT NULL,
    target_name TEXT NOT NULL,
    reason TEXT NOT NULL,
    room_code TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'new',
    reviewed_by TEXT,
    reviewed_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS kick_votes (
    room_code TEXT NOT NULL,
    target_sub TEXT NOT NULL,
    voter_sub TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(room_code, target_sub, voter_sub)
  )`,
  `CREATE TABLE IF NOT EXISTS run_participants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL,
    user_sub TEXT NOT NULL,
    callsign TEXT NOT NULL,
    mode TEXT NOT NULL,
    map_id TEXT NOT NULL,
    outcome TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    kills INTEGER NOT NULL DEFAULT 0,
    deaths INTEGER NOT NULL DEFAULT 0,
    escaped INTEGER NOT NULL DEFAULT 0,
    won INTEGER NOT NULL DEFAULT 0,
    duration INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_members_room ON room_members(room_code)',
  'CREATE INDEX IF NOT EXISTS idx_runs_room_match ON runs(room_code, match_id)',
  'CREATE INDEX IF NOT EXISTS idx_rooms_updated ON rooms(updated_at)',
  'CREATE TABLE IF NOT EXISTS rate_events (user_sub TEXT NOT NULL, kind TEXT NOT NULL, created_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_rate_events_user ON rate_events(user_sub, kind, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_friendships_req ON friendships(requester_sub, status)',
  'CREATE INDEX IF NOT EXISTS idx_friendships_addr ON friendships(addressee_sub, status)',
  'CREATE INDEX IF NOT EXISTS idx_invites_to ON room_invites(to_sub, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_participants_user ON run_participants(user_sub, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_participants_run ON run_participants(run_id)',
];

// Columns added after launch. Existing production databases get them through ALTER TABLE.
const MIGRATIONS = [
  "ALTER TABLE rooms ADD COLUMN map TEXT NOT NULL DEFAULT 'abyss'",
  'ALTER TABLE rooms ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE rooms ADD COLUMN kill_limit INTEGER NOT NULL DEFAULT 15',
  'ALTER TABLE rooms ADD COLUMN round_minutes INTEGER NOT NULL DEFAULT 6',
  'ALTER TABLE rooms ADD COLUMN bot_count INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE rooms ADD COLUMN relays INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE rooms ADD COLUMN auto_start INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE rooms ADD COLUMN auto_rematch INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE room_members ADD COLUMN team INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE room_members ADD COLUMN ready INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE users ADD COLUMN xp INTEGER NOT NULL DEFAULT 0',
  "ALTER TABLE users ADD COLUMN skin TEXT NOT NULL DEFAULT 'standard'",
  "ALTER TABLE users ADD COLUMN trail TEXT NOT NULL DEFAULT 'ion'",
  "ALTER TABLE users ADD COLUMN badge TEXT NOT NULL DEFAULT 'rookie'",
  "ALTER TABLE users ADD COLUMN decal TEXT NOT NULL DEFAULT 'none'",
  "ALTER TABLE users ADD COLUMN ship_class TEXT NOT NULL DEFAULT 'vanguard'",
  "ALTER TABLE users ADD COLUMN loadout TEXT NOT NULL DEFAULT 'skirmisher'",
  'ALTER TABLE users ADD COLUMN friend_code TEXT',
  "ALTER TABLE rooms ADD COLUMN objective TEXT NOT NULL DEFAULT 'core'",
  'ALTER TABLE rooms ADD COLUMN boss INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE rooms ADD COLUMN hazards INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE rooms ADD COLUMN started_at INTEGER',
  "ALTER TABLE rooms ADD COLUMN match_state TEXT NOT NULL DEFAULT ''",
  'ALTER TABLE rooms ADD COLUMN fill_bots INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE rooms ADD COLUMN launch_bots INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE users ADD COLUMN offline_imported INTEGER NOT NULL DEFAULT 0',
  "ALTER TABLE reports ADD COLUMN status TEXT NOT NULL DEFAULT 'new'",
  'ALTER TABLE reports ADD COLUMN reviewed_by TEXT',
  'ALTER TABLE reports ADD COLUMN reviewed_at INTEGER',
];

const authCache = new Map();
let schemaPromise = null;

function authFor(env) {
  const key = `${env.FREEBUFF_CLIENT_ID}|${env.FREEBUFF_ISSUER || ''}|${env.APP_ORIGIN}`;
  if (!authCache.has(key)) {
    const base = env.APP_ORIGIN || '';
    const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base);
    authCache.set(key, createFreebuffAuth({
      clientId: env.FREEBUFF_CLIENT_ID,
      issuer: env.FREEBUFF_ISSUER || undefined,
      baseUrl: base,
      allowInsecureLocalhost: local,
    }));
  }
  return authCache.get(key);
}

function ensureSchema(env) {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      for (const sql of SCHEMA) await env.DB.prepare(sql).run();
      for (const sql of MIGRATIONS) {
        try { await env.DB.prepare(sql).run(); } catch { /* column already exists */ }
      }
    })().catch((err) => { schemaPromise = null; throw err; });
  }
  return schemaPromise;
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', ...extraHeaders },
  });
}

const fail = (code, status = 400) => json({ error: code }, status);

function devGuestEnabled(env) {
  if (env.DEV_GUEST_AUTH !== 'true') return false;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(env.APP_ORIGIN || '')) return true;
  // Optional explicit non-loopback development origin (e.g. a hosted VM dev preview).
  return !!env.DEV_GUEST_ORIGIN && env.APP_ORIGIN === env.DEV_GUEST_ORIGIN;
}

function parseCookies(request) {
  const out = {};
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function devName(value) {
  const v = String(value || '').trim().toLowerCase();
  return /^[a-z0-9_-]{2,16}$/.test(v) ? v : '';
}

function devUserFrom(request) {
  const header = devName(request.headers.get('X-DD-Dev-User'));
  const cookie = devName(decodeURIComponent(parseCookies(request).dd_dev_user || ''));
  const name = header || cookie;
  if (!name) return null;
  return { sub: `dev:${name}`, name, dev: true };
}

async function readJson(request) {
  const ct = (request.headers.get('Content-Type') || '').toLowerCase();
  if (!ct.startsWith('application/json')) return { error: 'json_required' };
  let text;
  try { text = await request.text(); } catch { return { error: 'bad_json' }; }
  if (text.length > 24576) return { error: 'bad_json' };
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'bad_json' };
    return { value };
  } catch { return { error: 'bad_json' }; }
}

function sameOrigin(request, env) {
  try { return isSameOriginRequest(request, env.APP_ORIGIN); } catch { return false; }
}

function cleanCode(value) {
  const v = String(value || '').trim().toUpperCase();
  return /^[A-Z0-9]{4}$/.test(v) ? v : '';
}

function makeCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  let s = '';
  for (let i = 0; i < 4; i++) s += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return s;
}

function makeSeed() {
  return crypto.getRandomValues(new Uint32Array(1))[0] || 1;
}

function defaultCallsign(user, supplied) {
  return cleanCallsign(supplied) || cleanCallsign(user?.name) || 'Pilot';
}

async function friendCodeFor(sub, salt = 0) {
  const bytes = new TextEncoder().encode(`dd-friend|${sub}|${salt}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let code = '';
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[digest[i] % CODE_ALPHABET.length];
  return code;
}

async function ensureFriendCode(env, sub) {
  const row = await env.DB.prepare('SELECT friend_code FROM users WHERE sub = ?').bind(sub).first();
  if (row?.friend_code) return row.friend_code;
  for (let salt = 0; salt < 8; salt++) {
    const code = await friendCodeFor(sub, salt);
    const taken = await env.DB.prepare('SELECT sub FROM users WHERE friend_code = ? AND sub != ?').bind(code, sub).first();
    if (taken) continue;
    await env.DB.prepare("UPDATE users SET friend_code = ? WHERE sub = ? AND (friend_code IS NULL OR friend_code = '')").bind(code, sub).run();
    const fresh = await env.DB.prepare('SELECT friend_code FROM users WHERE sub = ?').bind(sub).first();
    if (fresh?.friend_code) return fresh.friend_code;
  }
  return friendCodeFor(sub, 99);
}

async function upsertUser(env, user, now) {
  const name = cleanCallsign(user?.name) || 'Pilot';
  await env.DB.prepare(
    `INSERT INTO users (sub, name, created_at, last_seen, friend_code) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(sub) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen`,
  ).bind(user.sub, name, now, now, await friendCodeFor(user.sub)).run();
  await ensureFriendCode(env, user.sub);
}

async function userProfile(env, sub) {
  const row = await env.DB.prepare('SELECT * FROM users WHERE sub = ?').bind(sub).first();
  return row ? profileFromRow(row) : null;
}

async function usersBySubs(env, subs) {
  const map = new Map();
  const list = [...new Set(subs.filter(Boolean))];
  for (let i = 0; i < list.length; i += 40) {
    const chunk = list.slice(i, i + 40);
    const placeholders = chunk.map(() => '?').join(',');
    const res = await env.DB.prepare(`SELECT sub, name, xp, last_seen FROM users WHERE sub IN (${placeholders})`).bind(...chunk).all();
    for (const row of res.results || []) map.set(row.sub, row);
  }
  return map;
}

async function roomForUser(env, sub, now) {
  const row = await env.DB.prepare(
    `SELECT r.code, r.name, r.status FROM room_members m JOIN rooms r ON r.code = m.room_code
     WHERE m.user_sub = ? AND m.last_seen > ? ORDER BY m.joined_at DESC LIMIT 1`,
  ).bind(sub, now - MEMBER_STALE_MS).first();
  return row || null;
}

async function socialView(env, user, now) {
  const me = await env.DB.prepare('SELECT * FROM users WHERE sub = ?').bind(user.sub).first();
  const friendCode = me?.friend_code || await ensureFriendCode(env, user.sub);
  const fr = await env.DB.prepare(
    'SELECT requester_sub, addressee_sub, status FROM friendships WHERE requester_sub = ? OR addressee_sub = ? ORDER BY updated_at DESC',
  ).bind(user.sub, user.sub).all();
  const rows = fr.results || [];
  const accepted = rows.filter((r) => r.status === 'accepted');
  const friendSubs = accepted.map((r) => (r.requester_sub === user.sub ? r.addressee_sub : r.requester_sub));
  const pendingIn = rows.filter((r) => r.status === 'pending' && r.addressee_sub === user.sub).map((r) => r.requester_sub);
  const pendingOut = rows.filter((r) => r.status === 'pending' && r.requester_sub === user.sub).map((r) => r.addressee_sub);
  const info = await usersBySubs(env, [...friendSubs, ...pendingIn, ...pendingOut]);
  const friends = [];
  for (const sub of friendSubs) {
    const u = info.get(sub);
    if (!u) continue;
    const room = await roomForUser(env, sub, now);
    const lvl = levelFromXp(u.xp || 0);
    friends.push({
      sub, name: u.name || 'Pilot', callsign: u.name || 'Pilot', level: lvl, title: levelTitle(lvl),
      online: now - (u.last_seen || 0) < ONLINE_MS, lastSeen: u.last_seen || 0,
      room: room ? { code: room.code, name: room.name, status: room.status } : null,
    });
  }
  friends.sort((a, b) => (Number(b.online) - Number(a.online)) || a.callsign.localeCompare(b.callsign));
  const reqOut = (subs) => subs.map((sub) => {
    const u = info.get(sub);
    return { sub, name: u?.name || 'Pilot', level: levelFromXp(u?.xp || 0) };
  });
  const inviteRows = await env.DB.prepare(
    `SELECT i.id, i.from_sub, i.room_code, i.created_at, r.name AS room_name, r.mode, r.status, u.name AS from_name
     FROM room_invites i JOIN rooms r ON r.code = i.room_code LEFT JOIN users u ON u.sub = i.from_sub
     WHERE i.to_sub = ? AND i.created_at > ? AND r.status IN ('lobby', 'playing') ORDER BY i.created_at DESC LIMIT 10`,
  ).bind(user.sub, now - 60 * 60 * 1000).all();
  const invites = (inviteRows.results || []).map((i) => ({
    id: i.id, from: i.from_sub, fromName: i.from_name || 'Pilot', code: i.room_code, roomName: i.room_name, mode: i.mode, createdAt: i.created_at,
  }));
  const myRuns = await env.DB.prepare('SELECT run_id FROM run_participants WHERE user_sub = ? ORDER BY created_at DESC LIMIT 10').bind(user.sub).all();
  const runIds = (myRuns.results || []).map((r) => r.run_id);
  const recentMap = new Map();
  if (runIds.length) {
    const ph = runIds.map(() => '?').join(',');
    const rp = await env.DB.prepare(
      `SELECT p.user_sub, MAX(p.created_at) AS last_played, MAX(p.callsign) AS callsign FROM run_participants p
       WHERE p.run_id IN (${ph}) AND p.user_sub != ? GROUP BY p.user_sub ORDER BY last_played DESC LIMIT 8`,
    ).bind(...runIds, user.sub).all();
    const peers = rp.results || [];
    const pinfo = await usersBySubs(env, peers.map((p) => p.user_sub));
    for (const p of peers) {
      if (friendSubs.includes(p.user_sub) || recentMap.has(p.user_sub)) continue;
      const u = pinfo.get(p.user_sub);
      recentMap.set(p.user_sub, { sub: p.user_sub, name: u?.name || p.callsign || 'Pilot', lastPlayed: p.last_played });
      if (recentMap.size >= 6) break;
    }
  }
  return { friendCode, friends, requests: { incoming: reqOut(pendingIn), outgoing: reqOut(pendingOut) }, invites, recent: [...recentMap.values()] };
}

async function safePublish(env, room, event, data) {
  try { await publishRealtime(env, { room, event, data }); } catch { /* realtime delivery is best effort */ }
}

async function pruneRoomMembers(env, code, now) {
  await env.DB.prepare('DELETE FROM room_members WHERE room_code = ? AND last_seen < ?').bind(code, now - MEMBER_STALE_MS).run();
}

async function reconcileHost(env, code, now) {
  const room = await env.DB.prepare('SELECT * FROM rooms WHERE code = ?').bind(code).first();
  if (!room) return;
  const stillHost = await env.DB.prepare('SELECT 1 AS ok FROM room_members WHERE room_code = ? AND user_sub = ?').bind(code, room.host_sub).first();
  if (stillHost) return;
  const next = await env.DB.prepare('SELECT user_sub FROM room_members WHERE room_code = ? ORDER BY joined_at ASC, user_sub ASC LIMIT 1').bind(code).first();
  if (!next) {
    await env.DB.prepare('DELETE FROM rooms WHERE code = ?').bind(code).run();
    // Finished run rows are the global leaderboard history; keep them after the room closes.
    await safePublish(env, `room:${code}`, 'room', { type: 'deleted' });
    return;
  }
  await env.DB.prepare('UPDATE rooms SET host_sub = ?, updated_at = ? WHERE code = ?').bind(next.user_sub, now, code).run();
  await safePublish(env, `room:${code}`, 'room', { type: 'host' });
}

async function leaveRoomInternal(env, code, sub) {
  const now = Date.now();
  await env.DB.prepare('DELETE FROM room_members WHERE room_code = ? AND user_sub = ?').bind(code, sub).run();
  await reconcileHost(env, code, now);
}

async function leaveOtherRooms(env, sub, keepCode) {
  const res = await env.DB.prepare('SELECT room_code FROM room_members WHERE user_sub = ? AND room_code != ?').bind(sub, keepCode).all();
  for (const row of res.results || []) await leaveRoomInternal(env, row.room_code, sub);
}

async function roomView(env, code, user) {
  const now = Date.now();
  const room = await env.DB.prepare('SELECT * FROM rooms WHERE code = ?').bind(code).first();
  if (!room) return null;
  const res = await env.DB.prepare(
    'SELECT user_sub, callsign, joined_at, last_seen, team, ready FROM room_members WHERE room_code = ? ORDER BY joined_at ASC, user_sub ASC',
  ).bind(code).all();
  const rows = res.results || [];
  const selfIndex = rows.findIndex((m) => m.user_sub === user.sub);
  const members = rows.map((m, index) => ({
    index,
    callsign: m.callsign,
    host: m.user_sub === room.host_sub,
    self: m.user_sub === user.sub,
    online: now - m.last_seen < ONLINE_MS,
    joinedAt: m.joined_at,
    team: m.team === 1 ? 1 : 0,
    ready: !!m.ready,
  }));
  const mode = room.mode;
  return {
    code: room.code,
    name: room.name,
    mode,
    difficulty: room.difficulty,
    map: cleanMap(room.map, mode),
    maxPlayers: room.max_players,
    status: room.status,
    seed: room.seed,
    matchId: room.match_id,
    isPrivate: !!room.is_private,
    killLimit: cleanKillLimit(room.kill_limit),
    roundMinutes: cleanRoundMinutes(room.round_minutes),
    botCount: roomBotCount(room),
    fillBots: !!room.fill_bots && mode !== 'coop',
    relays: !!room.relays,
    autoStart: !!room.auto_start,
    autoRematch: !!room.auto_rematch,
    objective: cleanObjective(room.objective, mode),
    boss: !!room.boss && mode === 'coop',
    hazards: !!room.hazards,
    startedAt: room.started_at || room.updated_at,
    matchState: parseMatchState(room.match_state),
    createdAt: room.created_at,
    updatedAt: room.updated_at,
    selfIndex: selfIndex >= 0 ? selfIndex : -1,
    isHost: room.host_sub === user.sub,
    members,
  };
}

async function requireMember(env, code, user) {
  const room = await env.DB.prepare('SELECT * FROM rooms WHERE code = ?').bind(code).first();
  if (!room) return { error: fail('room_not_found', 404) };
  const member = await env.DB.prepare('SELECT * FROM room_members WHERE room_code = ? AND user_sub = ?').bind(code, user.sub).first();
  if (!member) return { error: fail('not_member', 403) };
  return { room, member };
}

async function listRooms(env, user) {
  const now = Date.now();
  const res = await env.DB.prepare(
    `SELECT r.code, r.name, r.mode, r.difficulty, r.map, r.max_players, r.status, r.updated_at,
       (SELECT COUNT(*) FROM room_members m WHERE m.room_code = r.code AND m.last_seen > ?) AS member_count,
       (SELECT callsign FROM room_members m WHERE m.room_code = r.code AND m.user_sub = r.host_sub) AS host_callsign,
       EXISTS (SELECT 1 FROM room_members m WHERE m.room_code = r.code AND m.user_sub = ?) AS mine
     FROM rooms r
     WHERE r.status IN ('lobby', 'playing') AND r.updated_at > ?
       AND (r.is_private = 0 OR EXISTS (SELECT 1 FROM room_members m2 WHERE m2.room_code = r.code AND m2.user_sub = ?))
     ORDER BY CASE r.status WHEN 'playing' THEN 0 ELSE 1 END, r.updated_at DESC
     LIMIT 30`,
  ).bind(now - MEMBER_STALE_MS, user.sub, now - ROOM_KEEP_MS, user.sub).all();
  return (res.results || []).map((r) => ({
    code: r.code, name: r.name, mode: r.mode, difficulty: r.difficulty, map: cleanMap(r.map, r.mode), maxPlayers: r.max_players,
    status: r.status, updatedAt: r.updated_at, members: r.member_count || 1,
    host: r.host_callsign || 'PILOT', mine: !!r.mine,
  }));
}

async function hostAuthorized(env, code, room, user, now) {
  if (room.host_sub === user.sub) return true;
  const hostRow = await env.DB.prepare('SELECT last_seen FROM room_members WHERE room_code = ? AND user_sub = ?').bind(code, room.host_sub).first();
  if (!hostRow || now - hostRow.last_seen > HOST_STALE_MS) {
    await env.DB.prepare('UPDATE rooms SET host_sub = ? WHERE code = ?').bind(user.sub, code).run();
    room.host_sub = user.sub;
    return true;
  }
  return false;
}

async function launchRoom(env, code, room, now) {
  const matchId = (room.match_id || 0) + 1;
  const seed = makeSeed();
  const crew = await env.DB.prepare('SELECT COUNT(*) AS c FROM room_members WHERE room_code = ? AND last_seen > ?').bind(code, now - MEMBER_STALE_MS).first();
  // Store the launched bot count so pilots who drop in mid-match build the same world.
  const launchBots = effectiveBotCount(room, crew?.c || 0);
  const upd = await env.DB.prepare("UPDATE rooms SET status = 'playing', match_id = ?, seed = ?, updated_at = ?, started_at = ?, match_state = '', launch_bots = ? WHERE code = ? AND status != 'playing'")
    .bind(matchId, seed, now, now, launchBots, code).run();
  // Another launch (for example a second ready click) won the race; do not publish a second start.
  if (upd.meta && upd.meta.changes === 0) return null;
  await env.DB.prepare('UPDATE room_members SET ready = 0 WHERE room_code = ?').bind(code).run();
  const info = startInfo(room, matchId, seed, now, crew?.c || 0);
  await safePublish(env, `room:${code}`, 'room', { type: 'started', ...info });
  return info;
}

async function cleanOldRooms(env, now) {
  await env.DB.prepare('DELETE FROM rate_events WHERE created_at < ?').bind(now - 24 * 60 * 60 * 1000).run();
  const old = await env.DB.prepare('SELECT code FROM rooms WHERE updated_at < ?').bind(now - ROOM_STALE_MS).all();
  for (const row of old.results || []) {
    await env.DB.prepare('DELETE FROM room_members WHERE room_code = ?').bind(row.code).run();
    // Runs stay in the table for the global leaderboard.
    await env.DB.prepare('DELETE FROM rooms WHERE code = ?').bind(row.code).run();
  }
}

function htmlResponse(body, status = 200, extraHeaders = {}) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', ...extraHeaders },
  });
}

async function handleAdminReports(request, env, user, url, path, method, now) {
  if (!user) {
    const back = encodeURIComponent(`${url.pathname}${url.search}`);
    return htmlResponse('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="robots" content="noindex"><title>Sign in required</title>'
      + `<p>Sign in to continue.</p><p><a href="/auth/freebuff/signin?returnTo=${escapeHtml(back)}">Sign in with Freebuff</a></p></html>`, 401);
  }
  if (!isAdminUser(env, user)) return htmlResponse('<!doctype html><html lang="en"><meta charset="utf-8"><title>Not authorized</title><p>Not authorized.</p></html>', 403);

  if (path === '/admin/reports' && method === 'GET') {
    const status = cleanReportStatus(url.searchParams.get('status') || '');
    const countRows = (await env.DB.prepare('SELECT status, COUNT(*) AS c FROM reports GROUP BY status').all()).results || [];
    const counts = {};
    for (const row of countRows) {
      const key = cleanReportStatus(row.status) || 'new';
      counts[key] = (counts[key] || 0) + (Number(row.c) || 0);
    }
    const cols = 'SELECT id, reporter_sub, target_name, reason, room_code, created_at, status, reviewed_by, reviewed_at FROM reports';
    const rows = status
      ? (await env.DB.prepare(`${cols} WHERE status = ? ORDER BY id DESC LIMIT 200`).bind(status).all()).results || []
      : (await env.DB.prepare(`${cols} ORDER BY id DESC LIMIT 200`).all()).results || [];
    return htmlResponse(adminReportsHtml({ reports: rows, status, counts, admin: user.sub }));
  }

  const statusMatch = path.match(/^\/admin\/reports\/(\d{1,12})\/status$/);
  if (statusMatch && method === 'POST') {
    if (!sameOrigin(request, env)) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Bad origin.</p>', 403);
    const ct = (request.headers.get('Content-Type') || '').toLowerCase();
    if (!ct.startsWith('application/x-www-form-urlencoded')) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Form body required.</p>', 400);
    let text = '';
    try { text = await request.text(); } catch { /* treat as empty */ }
    if (text.length > 1024) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Bad request.</p>', 400);
    const status = cleanReportStatus(new URLSearchParams(text).get('status'));
    if (!status) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Unknown status.</p>', 400);
    const upd = await env.DB.prepare('UPDATE reports SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?')
      .bind(status, user.sub, now, Number(statusMatch[1])).run();
    if (!upd.meta || upd.meta.changes === 0) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Report not found.</p>', 404);
    return new Response(null, { status: 303, headers: { Location: '/admin/reports', 'Cache-Control': 'private, no-store' } });
  }

  return htmlResponse('<!doctype html><meta charset="utf-8"><p>Not found.</p>', 404);
}

async function handleApi(request, env, user) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const now = Date.now();

  if (path === '/api/health' && method === 'GET') return json({ ok: true });

  if (path === '/api/session' && method === 'GET') {
    if (!user) return json({ user: null });
    return json({ user: { sub: user.sub, name: user.name || null, email: user.email || null, picture: user.picture || null, dev: !!user.dev } });
  }

  if (path === '/admin/reports' || path.startsWith('/admin/reports/')) {
    return handleAdminReports(request, env, user, url, path, method, now);
  }

  if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);

  if (!user) return fail('sign_in_required', 401);

  if (method !== 'GET' && !sameOrigin(request, env)) return fail('bad_origin', 403);

  if (path === '/api/me' && method === 'GET') {
    await upsertUser(env, user, now);
    const row = await env.DB.prepare('SELECT * FROM users WHERE sub = ?').bind(user.sub).first();
    const stats = row || { name: cleanCallsign(user.name) || 'Pilot', missions: 0, escapes: 0, best_score: 0, kills: 0, deaths: 0 };
    const profile = row ? profileFromRow(row) : profileFromRow({});
    return json({ user: { sub: user.sub, name: user.name || null, picture: user.picture || null }, stats, profile });
  }

  if (path === '/api/me/loadout' && method === 'POST') {
    await upsertUser(env, user, now);
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const row = await env.DB.prepare('SELECT xp FROM users WHERE sub = ?').bind(user.sub).first();
    const level = levelFromXp(row?.xp || 0);
    const pick = resolveSelection(parsed.value, level);
    await env.DB.prepare('UPDATE users SET skin = ?, trail = ?, badge = ?, decal = ?, ship_class = ?, loadout = ?, last_seen = ? WHERE sub = ?')
      .bind(pick.skin, pick.trail, pick.badge, pick.decal, pick.shipClass, pick.loadout, now, user.sub).run();
    return json({ profile: await userProfile(env, user.sub) });
  }

  if (path === '/api/me/import-offline' && method === 'POST') {
    await upsertUser(env, user, now);
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const { xp, count } = offlineImportXp(parsed.value.runs);
    if (!count) return fail('nothing_to_import', 400);
    const row = await env.DB.prepare('SELECT xp, offline_imported FROM users WHERE sub = ?').bind(user.sub).first();
    if (row?.offline_imported) return fail('already_imported', 409);
    const upd = await env.DB.prepare('UPDATE users SET xp = xp + ?, offline_imported = 1, last_seen = ? WHERE sub = ? AND offline_imported = 0')
      .bind(xp, now, user.sub).run();
    if (upd.meta && upd.meta.changes === 0) return fail('already_imported', 409);
    return json({ ok: true, xpGained: xp, imported: count, profile: await userProfile(env, user.sub) });
  }

  if (path === '/api/social' && method === 'GET') {
    await upsertUser(env, user, now);
    return json(await socialView(env, user, now));
  }

  if (path === '/api/social/request' && method === 'POST') {
    await upsertUser(env, user, now);
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const b = parsed.value;
    let target = null;
    if (b.sub) target = await env.DB.prepare('SELECT * FROM users WHERE sub = ?').bind(String(b.sub).slice(0, 200)).first();
    else {
      const code = normalizeFriendCode(b.code);
      if (!FRIEND_CODE_RE.test(code)) return fail('friend_not_found', 404);
      target = await env.DB.prepare('SELECT * FROM users WHERE friend_code = ?').bind(code).first();
    }
    if (!target) return fail('friend_not_found', 404);
    if (target.sub === user.sub) return fail('bad_request', 400);
    const existing = await env.DB.prepare(
      'SELECT * FROM friendships WHERE (requester_sub = ? AND addressee_sub = ?) OR (requester_sub = ? AND addressee_sub = ?)',
    ).bind(user.sub, target.sub, target.sub, user.sub).first();
    if (existing?.status === 'accepted') return json({ ok: true, status: 'accepted' });
    if (existing) {
      if (existing.requester_sub === target.sub) {
        await env.DB.prepare("UPDATE friendships SET status = 'accepted', updated_at = ? WHERE id = ?").bind(now, existing.id).run();
        return json({ ok: true, status: 'accepted' });
      }
      return json({ ok: true, status: 'pending' });
    }
    if (rateExceeded('friend_request', await rateCount(env, user.sub, 'friend_request', now))) return fail('rate_limited', 429);
    await env.DB.prepare("INSERT INTO friendships (requester_sub, addressee_sub, status, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?)")
      .bind(user.sub, target.sub, now, now).run();
    await rateRecord(env, user.sub, 'friend_request', now);
    return json({ ok: true, status: 'pending' });
  }

  if (path === '/api/social/respond' && method === 'POST') {
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const sub = String(parsed.value.sub || '').slice(0, 200);
    const row = await env.DB.prepare("SELECT * FROM friendships WHERE requester_sub = ? AND addressee_sub = ? AND status = 'pending'").bind(sub, user.sub).first();
    if (!row) return fail('request_not_found', 404);
    if (parsed.value.accept) {
      await env.DB.prepare("UPDATE friendships SET status = 'accepted', updated_at = ? WHERE id = ?").bind(now, row.id).run();
    } else {
      await env.DB.prepare('DELETE FROM friendships WHERE id = ?').bind(row.id).run();
    }
    return json({ ok: true, status: parsed.value.accept ? 'accepted' : 'declined' });
  }

  if (path === '/api/social/remove' && method === 'POST') {
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const sub = String(parsed.value.sub || '').slice(0, 200);
    await env.DB.prepare('DELETE FROM friendships WHERE (requester_sub = ? AND addressee_sub = ?) OR (requester_sub = ? AND addressee_sub = ?)')
      .bind(user.sub, sub, sub, user.sub).run();
    return json({ ok: true });
  }

  if (path === '/api/social/invite' && method === 'POST') {
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const sub = String(parsed.value.sub || '').slice(0, 200);
    if (!sub || sub === user.sub) return fail('bad_request', 400);
    const friend = await env.DB.prepare("SELECT id FROM friendships WHERE status = 'accepted' AND ((requester_sub = ? AND addressee_sub = ?) OR (requester_sub = ? AND addressee_sub = ?))")
      .bind(user.sub, sub, sub, user.sub).first();
    if (!friend) return fail('not_friends', 403);
    const mine = await env.DB.prepare(
      "SELECT m.room_code FROM room_members m JOIN rooms r ON r.code = m.room_code WHERE m.user_sub = ? AND m.last_seen > ? AND r.status IN ('lobby', 'playing') ORDER BY m.joined_at DESC LIMIT 1",
    ).bind(user.sub, now - MEMBER_STALE_MS).first();
    if (!mine) return fail('not_member', 403);
    const invited = await env.DB.prepare('SELECT COUNT(*) AS c FROM room_invites WHERE from_sub = ? AND created_at > ?').bind(user.sub, rateCutoff('invite', now)).first();
    if (rateExceeded('invite', invited?.c)) return fail('rate_limited', 429);
    if (rateExceeded('invite', await rateCount(env, user.sub, 'invite', now))) return fail('rate_limited', 429);
    await env.DB.prepare('INSERT OR IGNORE INTO room_invites (from_sub, to_sub, room_code, created_at) VALUES (?, ?, ?, ?)')
      .bind(user.sub, sub, mine.room_code, now).run();
    await rateRecord(env, user.sub, 'invite', now);
    return json({ ok: true });
  }

  if (path === '/api/social/invite/respond' && method === 'POST') {
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const id = Math.floor(Number(parsed.value.id));
    const row = Number.isFinite(id) ? await env.DB.prepare('SELECT * FROM room_invites WHERE id = ? AND to_sub = ?').bind(id, user.sub).first() : null;
    if (!row) return fail('invite_not_found', 404);
    await env.DB.prepare('DELETE FROM room_invites WHERE id = ?').bind(id).run();
    return json({ ok: true, code: row.room_code, accepted: !!parsed.value.accept });
  }

  if (path === '/api/challenges' && method === 'GET') {
    await upsertUser(env, user, now);
    const conf = getChallenges(now);
    const daily = [], weekly = [];
    for (const [scope, list, start, end] of [['daily', conf.daily, conf.dailyStart, conf.dailyEnd], ['weekly', conf.weekly, conf.weeklyStart, conf.weeklyEnd]]) {
      const agg = await env.DB.prepare(
        `SELECT COUNT(*) AS missions, COALESCE(SUM(escaped),0) AS escapes, COALESCE(SUM(kills),0) AS kills, COALESCE(SUM(score),0) AS score, COALESCE(SUM(won),0) AS wins
         FROM run_participants WHERE user_sub = ? AND created_at >= ? AND created_at < ?`,
      ).bind(user.sub, start, end).first();
      for (const ch of list) {
        let value = agg?.[ch.metric] || 0;
        if (ch.metric === 'quick_escape') {
          const q = await env.DB.prepare('SELECT COUNT(*) AS c FROM run_participants WHERE user_sub = ? AND created_at >= ? AND created_at < ? AND escaped = 1 AND duration <= ?')
            .bind(user.sub, start, end, ch.bound || 240).first();
          value = q?.c || 0;
        }
        const target = Math.max(1, ch.target);
        (scope === 'daily' ? daily : weekly).push({
          ...ch, value, progress: Math.min(value, target), pct: Math.min(100, Math.round((value / target) * 100)), done: value >= target,
        });
      }
    }
    return json({ daily, weekly, dayKey: conf.dayKey, weekKey: conf.weekKey, dailyResetAt: conf.dailyEnd, weeklyResetAt: conf.weeklyEnd });
  }

  if (path === '/api/reports' && method === 'POST') {
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const target = cleanCallsign(String(parsed.value.target || '').slice(0, 40));
    if (!target) return fail('bad_request', 400);
    const reason = SAFETY_REASONS.includes(String(parsed.value.reason || '')) ? String(parsed.value.reason) : 'other';
    const roomCode = cleanCode(parsed.value.room) || '';
    const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM reports WHERE reporter_sub = ? AND created_at > ?').bind(user.sub, rateCutoff('report', now)).first();
    if (rateExceeded('report', count?.c)) return fail('rate_limited', 429);
    await env.DB.prepare('INSERT INTO reports (reporter_sub, target_name, reason, room_code, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(user.sub, target, reason, roomCode, now).run();
    return json({ ok: true });
  }

  if (path === '/api/rooms' && method === 'GET') {
    await ensureSchema(env);
    const rooms = await listRooms(env, user);
    return json({ rooms });
  }

  if (path === '/api/rooms' && method === 'POST') {
    const created = await env.DB.prepare('SELECT COUNT(*) AS c FROM rooms WHERE host_sub = ? AND created_at > ?').bind(user.sub, rateCutoff('room_create', now)).first();
    if (rateExceeded('room_create', created?.c)) return fail('rate_limited', 429);
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const b = parsed.value;
    const mode = MODES[b.mode] ? b.mode : 'coop';
    const difficulty = DIFFICULTIES[b.difficulty] ? b.difficulty : 'pilot';
    const maxPlayers = Math.max(1, Math.min(MAX_PLAYERS, Math.floor(Number(b.maxPlayers) || MAX_PLAYERS)));
    const map = cleanMap(b.map, mode);
    const isPrivate = b.isPrivate ? 1 : 0;
    const killLimit = cleanKillLimit(b.killLimit);
    const roundMinutes = cleanRoundMinutes(b.roundMinutes);
    const botCount = mode === 'coop' ? 0 : cleanBots(b.botCount);
    const fillBots = cleanFillBots(b.fillBots, mode);
    const objective = cleanObjective(b.objective, mode);
    const boss = mode === 'coop' ? cleanFlag(b.boss, 1) : 0;
    const hazards = cleanFlag(b.hazards, 1);
    const callsign = defaultCallsign(user, b.callsign);
    const name = cleanRoomName(b.name) || `${callsign}'s Run`;
    await cleanOldRooms(env, now);
    await leaveOtherRooms(env, user.sub, '____');
    let code = '';
    for (let i = 0; i < 12; i++) {
      const c = makeCode();
      const exists = await env.DB.prepare('SELECT 1 AS ok FROM rooms WHERE code = ?').bind(c).first();
      if (!exists) { code = c; break; }
    }
    if (!code) return fail('room_exists', 503);
    const seed = makeSeed();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO rooms (code, name, mode, difficulty, max_players, host_sub, status, seed, match_id, map, is_private, kill_limit, round_minutes, bot_count, fill_bots, relays, auto_start, auto_rematch, objective, boss, hazards, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(code, name, mode, difficulty, maxPlayers, user.sub, 'lobby', seed, 0, map, isPrivate, killLimit, roundMinutes, botCount, fillBots, 1, 0, 0, objective, boss, hazards, now, now),
      env.DB.prepare('INSERT INTO room_members (room_code, user_sub, callsign, joined_at, last_seen, team, ready) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(code, user.sub, callsign, now, now, 0, 0),
    ]);
    await upsertUser(env, user, now);
    const view = await roomView(env, code, user);
    return json({ room: view }, 201);
  }

  const roomMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9]{4})(?:\/(join|leave|start|finish|ping|settings|ready|team|kick|state|vote-kick))?$/);
  if (roomMatch) {
    const code = cleanCode(roomMatch[1]);
    const action = roomMatch[2] || '';
    if (!code) return fail('room_not_found', 404);

    if (!action && method === 'GET') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      return json({ room: await roomView(env, code, user) });
    }

    if (action === 'join' && method === 'POST') {
      const parsed = await readJson(request);
      if (parsed.error) return fail(parsed.error, 400);
      if (rateExceeded('room_join', await rateCount(env, user.sub, 'room_join', now))) return fail('rate_limited', 429);
      await rateRecord(env, user.sub, 'room_join', now);
      const room = await env.DB.prepare('SELECT * FROM rooms WHERE code = ?').bind(code).first();
      if (!room) return fail('room_not_found', 404);
      if (room.status === 'finished') return fail('room_finished', 409);
      await pruneRoomMembers(env, code, now);
      const existing = await env.DB.prepare('SELECT * FROM room_members WHERE room_code = ? AND user_sub = ?').bind(code, user.sub).first();
      if (!existing) {
        const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM room_members WHERE room_code = ?').bind(code).first();
        if ((countRow?.c || 0) >= room.max_players) return fail('room_full', 409);
      }
      const callsign = defaultCallsign(user, parsed.value.callsign);
      await leaveOtherRooms(env, user.sub, code);
      let team = 0;
      if (!existing && room.mode === 'team') {
        const counts = await env.DB.prepare('SELECT team, COUNT(*) AS c FROM room_members WHERE room_code = ? GROUP BY team').bind(code).all();
        let c0 = 0, c1 = 0;
        for (const row of counts.results || []) { if (row.team === 1) c1 = row.c; else c0 = row.c; }
        team = c0 <= c1 ? 0 : 1;
      }
      await env.DB.prepare(
        `INSERT INTO room_members (room_code, user_sub, callsign, joined_at, last_seen, team, ready) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(room_code, user_sub) DO UPDATE SET callsign = excluded.callsign, last_seen = excluded.last_seen`,
      ).bind(code, user.sub, callsign, now, now, team, 0).run();
      await env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE code = ?').bind(now, code).run();
      await upsertUser(env, user, now);
      await safePublish(env, `room:${code}`, 'room', { type: 'member' });
      return json({ room: await roomView(env, code, user) });
    }

    if (action === 'ping' && method === 'POST') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      await env.DB.prepare('UPDATE room_members SET last_seen = ? WHERE room_code = ? AND user_sub = ?').bind(now, code, user.sub).run();
      if (now - (access.room.updated_at || 0) > 60000) {
        await env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE code = ?').bind(now, code).run();
      }
      return json({ ok: true, serverTime: now });
    }

    if (action === 'leave' && method === 'POST') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      await leaveRoomInternal(env, code, user.sub);
      return json({ ok: true });
    }

    if (action === 'start' && method === 'POST') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      const room = access.room;
      if (room.status === 'playing') return fail('already_playing', 409);
      if (!(await hostAuthorized(env, code, room, user, now))) return fail('not_host', 403);
      const memberCount = await env.DB.prepare('SELECT COUNT(*) AS c FROM room_members WHERE room_code = ? AND last_seen > ?').bind(code, now - MEMBER_STALE_MS).first();
      if ((memberCount?.c || 0) < 1) return fail('not_member', 403);
      const start = await launchRoom(env, code, room, now);
      if (!start) return fail('already_playing', 409);
      return json({ room: await roomView(env, code, user), start });
    }

    if (action === 'settings' && method === 'POST') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      const room = access.room;
      if (!(await hostAuthorized(env, code, room, user, now))) return fail('not_host', 403);
      if (room.status === 'playing') return fail('room_playing', 409);
      const parsed = await readJson(request);
      if (parsed.error) return fail(parsed.error, 400);
      const b = parsed.value;
      const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM room_members WHERE room_code = ?').bind(code).first();
      const memberTotal = Math.max(1, countRow?.c || 1);
      const mode = MODES[b.mode] ? b.mode : room.mode;
      const difficulty = DIFFICULTIES[b.difficulty] ? b.difficulty : room.difficulty;
      const maxPlayers = Math.max(memberTotal, Math.min(MAX_PLAYERS, Math.floor(Number(b.maxPlayers) || room.max_players || MAX_PLAYERS)));
      const map = cleanMap(b.map !== undefined ? b.map : room.map, mode);
      const isPrivate = b.isPrivate ? 1 : 0;
      const killLimit = cleanKillLimit(b.killLimit !== undefined ? b.killLimit : room.kill_limit);
      const roundMinutes = cleanRoundMinutes(b.roundMinutes !== undefined ? b.roundMinutes : room.round_minutes);
      const botCount = mode === 'coop' ? 0 : cleanBots(b.botCount !== undefined ? b.botCount : room.bot_count);
      const fillBots = cleanFillBots(b.fillBots !== undefined ? b.fillBots : room.fill_bots, mode);
      const relays = b.relays === undefined ? (room.relays ? 1 : 0) : (b.relays ? 1 : 0);
      const autoStart = b.autoStart ? 1 : 0;
      const autoRematch = b.autoRematch ? 1 : 0;
      const objective = cleanObjective(b.objective === undefined ? room.objective : b.objective, mode);
      const boss = mode === 'coop' ? cleanFlag(b.boss === undefined ? room.boss : b.boss, 1) : 0;
      const hazards = cleanFlag(b.hazards === undefined ? room.hazards : b.hazards, 1);
      await env.DB.prepare(
        `UPDATE rooms SET mode = ?, difficulty = ?, map = ?, max_players = ?, is_private = ?, kill_limit = ?, round_minutes = ?, bot_count = ?, fill_bots = ?, relays = ?, auto_start = ?, auto_rematch = ?, objective = ?, boss = ?, hazards = ?, updated_at = ? WHERE code = ?`,
      ).bind(mode, difficulty, map, maxPlayers, isPrivate, killLimit, roundMinutes, botCount, fillBots, relays, autoStart, autoRematch, objective, boss, hazards, now, code).run();
      if (mode !== 'team') await env.DB.prepare('UPDATE room_members SET team = 0 WHERE room_code = ?').bind(code).run();
      await safePublish(env, `room:${code}`, 'room', { type: 'member' });
      return json({ room: await roomView(env, code, user) });
    }

    if (action === 'ready' && method === 'POST') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      const parsed = await readJson(request);
      if (parsed.error) return fail(parsed.error, 400);
      const room = access.room;
      if (room.status === 'playing') return json({ room: await roomView(env, code, user), start: null });
      const wantReady = parsed.value.ready === undefined ? !access.member.ready : !!parsed.value.ready;
      await env.DB.prepare('UPDATE room_members SET ready = ?, last_seen = ? WHERE room_code = ? AND user_sub = ?').bind(wantReady ? 1 : 0, now, code, user.sub).run();
      await env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE code = ?').bind(now, code).run();
      let start = null;
      const allowAuto = (room.status === 'lobby' && room.auto_start) || (room.status === 'finished' && room.auto_rematch);
      if (allowAuto) {
        // Away pilots do not block auto-start.
        const mem = await env.DB.prepare('SELECT user_sub, ready FROM room_members WHERE room_code = ? AND last_seen > ?').bind(code, now - ONLINE_MS).all();
        const rows = mem.results || [];
        const hostRow = rows.find((r) => r.user_sub === room.host_sub);
        if (rows.length >= 1 && hostRow && hostRow.ready === 1 && rows.every((r) => r.ready === 1)) {
          start = await launchRoom(env, code, room, now);
        }
      }
      if (!start) await safePublish(env, `room:${code}`, 'room', { type: 'member' });
      return json({ room: await roomView(env, code, user), start });
    }

    if (action === 'team' && method === 'POST') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      if (access.room.mode !== 'team') return fail('bad_request', 400);
      if (access.room.status === 'playing') return fail('room_playing', 409);
      const parsed = await readJson(request);
      if (parsed.error) return fail(parsed.error, 400);
      const team = +parsed.value.team === 1 ? 1 : 0;
      await env.DB.prepare('UPDATE room_members SET team = ?, last_seen = ? WHERE room_code = ? AND user_sub = ?').bind(team, now, code, user.sub).run();
      await env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE code = ?').bind(now, code).run();
      await safePublish(env, `room:${code}`, 'room', { type: 'member' });
      return json({ room: await roomView(env, code, user) });
    }

    if (action === 'kick' && method === 'POST') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      const room = access.room;
      if (!(await hostAuthorized(env, code, room, user, now))) return fail('not_host', 403);
      if (room.status === 'playing') return fail('room_playing', 409);
      const parsed = await readJson(request);
      if (parsed.error) return fail(parsed.error, 400);
      const callsign = cleanCallsign(parsed.value.callsign);
      if (!callsign) return fail('bad_request', 400);
      const members = await env.DB.prepare('SELECT user_sub, callsign FROM room_members WHERE room_code = ? ORDER BY joined_at ASC, user_sub ASC').bind(code).all();
      const list = members.results || [];
      const wantIndex = Number.isInteger(parsed.value.index) ? parsed.value.index : -1;
      let targetIndex = wantIndex >= 0 && wantIndex < list.length && list[wantIndex].user_sub !== user.sub ? wantIndex : -1;
      if (targetIndex < 0) targetIndex = list.findIndex((m) => m.user_sub !== user.sub && m.callsign.toLowerCase() === callsign.toLowerCase());
      const target = targetIndex >= 0 ? list[targetIndex] : null;
      if (!target) return fail('not_member', 404);
      await env.DB.prepare('DELETE FROM room_members WHERE room_code = ? AND user_sub = ?').bind(code, target.user_sub).run();
      await env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE code = ?').bind(now, code).run();
      await safePublish(env, `room:${code}`, 'room', { type: 'kicked', name: target.callsign, index: targetIndex });
      return json({ room: await roomView(env, code, user) });
    }

    if (action === 'state' && method === 'POST') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      const room = access.room;
      if (room.status !== 'playing') return fail('bad_match', 409);
      if (!(await hostAuthorized(env, code, room, user, now))) return fail('not_host', 403);
      const parsed = await readJson(request);
      if (parsed.error) return fail(parsed.error, 400);
      const matchId = Math.floor(Number(parsed.value.matchId));
      if (matchId !== room.match_id) return fail('bad_match', 409);
      const state = parsed.value.state;
      if (!state || typeof state !== 'object' || Array.isArray(state)) return fail('bad_request', 400);
      let packed;
      try { packed = JSON.stringify({ matchId, savedAt: now, state }); } catch { return fail('bad_request', 400); }
      if (!packed || packed.length > 6000) return fail('bad_request', 400);
      await env.DB.prepare('UPDATE rooms SET match_state = ? WHERE code = ? AND status = ? AND match_id = ?')
        .bind(packed, code, 'playing', matchId).run();
      return json({ ok: true });
    }

    if (action === 'vote-kick' && method === 'POST') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      const room = access.room;
      if (room.status === 'playing') return fail('room_playing', 409);
      const parsed = await readJson(request);
      if (parsed.error) return fail(parsed.error, 400);
      const members = await env.DB.prepare('SELECT user_sub, callsign, last_seen FROM room_members WHERE room_code = ? ORDER BY joined_at ASC, user_sub ASC').bind(code).all();
      const list = members.results || [];
      const wantIndex = Number.isInteger(parsed.value.index) ? parsed.value.index : -1;
      const callsign = cleanCallsign(parsed.value.callsign);
      let targetIndex = wantIndex >= 0 && wantIndex < list.length ? wantIndex : -1;
      if (targetIndex < 0 && callsign) targetIndex = list.findIndex((m) => m.callsign.toLowerCase() === callsign.toLowerCase());
      const target = targetIndex >= 0 ? list[targetIndex] : null;
      if (!target) return fail('not_member', 404);
      if (target.user_sub === user.sub) return fail('bad_request', 400);
      if (target.user_sub === room.host_sub) return fail('cannot_kick_host', 403);
      await env.DB.prepare('INSERT OR IGNORE INTO kick_votes (room_code, target_sub, voter_sub, created_at) VALUES (?, ?, ?, ?)')
        .bind(code, target.user_sub, user.sub, now).run();
      const online = list.filter((m) => m.user_sub !== target.user_sub && (m.user_sub === user.sub || now - m.last_seen < ONLINE_MS));
      const needed = Math.max(1, Math.floor(online.length / 2) + 1);
      const voterSubs = new Set(online.map((m) => m.user_sub));
      const voteRows = await env.DB.prepare('SELECT voter_sub FROM kick_votes WHERE room_code = ? AND target_sub = ?').bind(code, target.user_sub).all();
      const votes = (voteRows.results || []).filter((v) => voterSubs.has(v.voter_sub)).length;
      if (votes >= needed) {
        await env.DB.prepare('DELETE FROM room_members WHERE room_code = ? AND user_sub = ?').bind(code, target.user_sub).run();
        await env.DB.prepare('DELETE FROM kick_votes WHERE room_code = ? AND target_sub = ?').bind(code, target.user_sub).run();
        await env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE code = ?').bind(now, code).run();
        await safePublish(env, `room:${code}`, 'room', { type: 'kicked', name: target.callsign, index: targetIndex, vote: true });
        return json({ ok: true, kicked: true, votes, needed, room: await roomView(env, code, user) });
      }
      return json({ ok: true, kicked: false, votes, needed, room: await roomView(env, code, user) });
    }

    if (action === 'finish' && method === 'POST') {
      const parsed = await readJson(request);
      if (parsed.error) return fail(parsed.error, 400);
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      const room = access.room;
      const b = parsed.value;
      const matchId = Math.floor(Number(b.matchId));
      if (!Number.isFinite(matchId) || matchId < 1) return fail('bad_request', 400);
      if (room.status === 'finished' && room.match_id === matchId) {
        const prev = await env.DB.prepare('SELECT summary FROM runs WHERE room_code = ? AND match_id = ? ORDER BY id DESC LIMIT 1').bind(code, matchId).first();
        return json({ ok: true, duplicate: true, summary: prev ? JSON.parse(prev.summary) : null, profile: await userProfile(env, user.sub) });
      }
      if (room.status !== 'playing' || room.match_id !== matchId) return fail('bad_match', 409);
      const allowed = room.mode === 'coop' ? ['complete', 'failed'] : ['anarchy'];
      const outcome = String(b.outcome || '');
      if (!allowed.includes(outcome)) return fail('bad_request', 400);
      const playersIn = Array.isArray(b.players) ? b.players.slice(0, MAX_PLAYERS) : [];
      if (!playersIn.length) return fail('bad_request', 400);
      const players = playersIn.map((p) => ({
        callsign: cleanCallsign(p?.callsign) || 'Pilot',
        pid: String(p?.pid || '').slice(0, 40),
        team: room.mode === 'team' ? (p?.team === 1 ? 1 : 0) : 0,
        score: Math.max(0, Math.min(10000000, Math.floor(Number(p?.score) || 0))),
        kills: Math.max(0, Math.min(999, Math.floor(Number(p?.kills) || 0))),
        deaths: Math.max(0, Math.min(999, Math.floor(Number(p?.deaths) || 0))),
        escaped: p?.escaped ? 1 : 0,
      }));
      const selfPlayer = players.find((p) => p.callsign.toLowerCase() === (access.member.callsign || '').toLowerCase());
      const selfScore = selfPlayer ? selfPlayer.score : Math.max(0, Math.min(10000000, Math.floor(Number(b.score) || 0)));
      const duration = Math.max(0, Math.min(7200, Math.floor(Number(b.duration) || 0)));
      const topScore = players.reduce((m, p) => Math.max(m, p.score), selfScore);
      const winnerRaw = String(b.winner || '').slice(0, 40);
      const winnerTeam = room.mode === 'team' && /^team:([01])$/.test(winnerRaw) ? +winnerRaw.slice(5) : -1;
      const elapsedSec = Math.max(0, (now - (room.started_at || room.updated_at || now)) / 1000);
      const check = validateRunResult(
        { mode: room.mode, outcome, duration, players, winner: winnerRaw, winnerTeam },
        { elapsedSec, killLimit: cleanKillLimit(room.kill_limit), roundMinutes: cleanRoundMinutes(room.round_minutes) },
      );
      if (!check.ok) return json({ error: 'invalid_result', reason: check.reason || 'rejected' }, 422);
      const mapId = cleanMap(b.mapId || room.map, room.mode);
      const objective = cleanObjective(room.objective, room.mode);
      const boss = !!room.boss && room.mode === 'coop';
      const hazards = !!room.hazards;
      for (const p of players) {
        if (room.mode === 'coop') p.won = outcome === 'complete' && !!p.escaped ? 1 : 0;
        else if (room.mode === 'team') p.won = winnerTeam >= 0 && p.team === winnerTeam ? 1 : 0;
        else p.won = p.pid && p.pid === winnerRaw ? 1 : 0;
      }
      const summary = {
        matchId, mode: room.mode, mapId, difficulty: room.difficulty, seed: room.seed, outcome,
        objective, boss, hazards,
        detail: String(b.detail || '').slice(0, 40),
        winner: outcome === 'anarchy' ? winnerRaw : '', winnerTeam,
        killLimit: cleanKillLimit(room.kill_limit),
        escapedPid: outcome === 'complete' ? String(b.escapedPid || b.detail || '').slice(0, 40) : '',
        duration, score: topScore, players, finishedAt: now,
      };
      const upd = await env.DB.prepare("UPDATE rooms SET status = 'finished', updated_at = ? WHERE code = ? AND status = 'playing' AND match_id = ?").bind(now, code, matchId).run();
      if (!upd.meta || upd.meta.changes === 0) {
        const prev = await env.DB.prepare('SELECT summary FROM runs WHERE room_code = ? AND match_id = ? ORDER BY id DESC LIMIT 1').bind(code, matchId).first();
        return json({ ok: true, duplicate: true, summary: prev ? JSON.parse(prev.summary) : summary, profile: await userProfile(env, user.sub) });
      }
      const beforeRow = await env.DB.prepare('SELECT xp FROM users WHERE sub = ?').bind(user.sub).first();
      const beforeLevel = levelFromXp(beforeRow?.xp || 0);
      const inserted = await env.DB.prepare('INSERT INTO runs (room_code, match_id, seed, mode, difficulty, outcome, score, duration, players, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(code, matchId, room.seed, room.mode, room.difficulty, outcome, topScore, duration, JSON.stringify(players), JSON.stringify(summary), now).run();
      const runId = inserted.meta?.last_row_id || (await env.DB.prepare('SELECT id FROM runs WHERE room_code = ? AND match_id = ? ORDER BY id DESC LIMIT 1').bind(code, matchId).first())?.id || 0;
      const stmts = [];
      const members = await env.DB.prepare('SELECT user_sub, callsign FROM room_members WHERE room_code = ?').bind(code).all();
      let selfXpGained = 0;
      for (const m of members.results || []) {
        const row = players.find((p) => p.callsign.toLowerCase() === (m.callsign || '').toLowerCase()) || { score: 0, kills: 0, deaths: 0, escaped: 0, won: 0 };
        const gained = runXp({ mode: room.mode, difficulty: room.difficulty, outcome, score: row.score, kills: row.kills, escaped: row.escaped, won: row.won, duration });
        if (m.user_sub === user.sub) selfXpGained = gained;
        const code6 = await friendCodeFor(m.user_sub);
        stmts.push(env.DB.prepare(
          `INSERT INTO users (sub, name, created_at, last_seen, missions, escapes, best_score, kills, deaths, xp, friend_code) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(sub) DO UPDATE SET missions = missions + 1, escapes = escapes + excluded.escapes,
             best_score = MAX(best_score, excluded.best_score), kills = kills + excluded.kills,
             deaths = deaths + excluded.deaths, xp = xp + excluded.xp, last_seen = excluded.last_seen`,
        ).bind(m.user_sub, m.callsign, now, now, row.escaped, row.score, row.kills, row.deaths, gained, code6));
        stmts.push(env.DB.prepare(
          `INSERT INTO run_participants (run_id, user_sub, callsign, mode, map_id, outcome, score, kills, deaths, escaped, won, duration, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(runId, m.user_sub, m.callsign, room.mode, mapId, outcome, row.score, row.kills, row.deaths, row.escaped ? 1 : 0, row.won ? 1 : 0, duration, now));
      }
      await env.DB.batch(stmts);
      const meRow = await env.DB.prepare('SELECT * FROM users WHERE sub = ?').bind(user.sub).first();
      const profile = meRow ? profileFromRow(meRow) : null;
      const unlocks = profile ? newUnlocks(beforeLevel, profile.level) : [];
      await safePublish(env, `room:${code}`, 'room', { type: 'finished', matchId, outcome, summary });
      return json({ ok: true, summary, profile, xpGained: selfXpGained, unlocks });
    }
    return fail('not_found', 404);
  }

  if (path === '/api/leaderboard' && method === 'GET') {
    const rawMode = url.searchParams.get('mode') || '';
    const rawMap = url.searchParams.get('map') || '';
    const filterMode = ['coop', 'anarchy', 'team'].includes(rawMode) ? rawMode : '';
    const filterMap = MAP_IDS.has(rawMap) ? rawMap : '';
    const filtered = !!(filterMode || filterMap);
    const parse = (txt, fallback) => { try { return JSON.parse(txt); } catch { return fallback; } };
    const where = [];
    const binds = [];
    if (filterMode) { where.push('r.mode = ?'); binds.push(filterMode); }
    if (filterMap) { where.push("json_extract(r.summary, '$.mapId') = ?"); binds.push(filterMap); }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    let topRows;
    if (!filtered) {
      topRows = (await env.DB.prepare('SELECT name, missions, escapes, best_score, kills, deaths FROM users ORDER BY best_score DESC, escapes DESC LIMIT 10').all()).results || [];
    } else {
      topRows = (await env.DB.prepare(
        `SELECT p.user_sub AS sub, COALESCE(u.name, MAX(p.callsign)) AS name, COUNT(*) AS missions, SUM(p.escaped) AS escapes,
           MAX(p.score) AS best_score, SUM(p.kills) AS kills, SUM(p.deaths) AS deaths
         FROM run_participants p JOIN runs r ON r.id = p.run_id LEFT JOIN users u ON u.sub = p.user_sub
         ${whereSql} GROUP BY p.user_sub ORDER BY best_score DESC, escapes DESC LIMIT 10`,
      ).bind(...binds).all()).results || [];
    }
    const runsRaw = await env.DB.prepare(
      `SELECT r.mode, r.outcome, r.score, r.duration, r.players, r.summary, r.created_at FROM runs r ${whereSql} ORDER BY r.id DESC LIMIT 8`,
    ).bind(...binds).all();
    const runs = (runsRaw.results || []).map((r) => {
      const sm = parse(r.summary, {});
      return {
        mode: r.mode, outcome: r.outcome, score: r.score, duration: r.duration, created_at: r.created_at,
        players: parse(r.players, []), mapId: sm.mapId || null, winner: sm.winner || '', winnerTeam: sm.winnerTeam ?? -1, escapedPid: sm.escapedPid || '',
      };
    });
    const fastSql = `SELECT r.mode, r.duration, r.players, r.summary, r.created_at FROM runs r ${whereSql ? whereSql + " AND" : 'WHERE'} r.outcome = 'complete' ORDER BY r.duration ASC, r.id DESC LIMIT 5`;
    const fastRaw = await env.DB.prepare(fastSql).bind(...binds).all();
    const fastest = (fastRaw.results || []).map((r) => {
      const sm = parse(r.summary, {}); const pl = parse(r.players, []);
      const escapedNames = pl.filter((p) => p && p.escaped).map((p) => p.callsign || 'Pilot');
      return { mode: r.mode, duration: r.duration, mapId: sm.mapId || 'abyss', players: escapedNames.slice(0, 8), created_at: r.created_at };
    });
    const [killer, saver, scorer, veteran] = await Promise.all([
      env.DB.prepare('SELECT name, kills FROM users WHERE kills > 0 ORDER BY kills DESC, best_score DESC LIMIT 1').first(),
      env.DB.prepare('SELECT name, escapes FROM users WHERE escapes > 0 ORDER BY escapes DESC LIMIT 1').first(),
      env.DB.prepare('SELECT name, best_score FROM users WHERE best_score > 0 ORDER BY best_score DESC LIMIT 1').first(),
      env.DB.prepare('SELECT name, missions FROM users WHERE missions > 0 ORDER BY missions DESC LIMIT 1').first(),
    ]);
    const awards = [];
    if (killer) awards.push({ id: 'top_gun', label: 'TOP GUN', name: killer.name, value: `${killer.kills} kills` });
    if (saver) awards.push({ id: 'escape_artist', label: 'ESCAPE ARTIST', name: saver.name, value: `${saver.escapes} escapes` });
    if (scorer) awards.push({ id: 'high_score', label: 'HIGH SCORE', name: scorer.name, value: `${scorer.best_score} pts` });
    if (veteran) awards.push({ id: 'veteran', label: 'VETERAN', name: veteran.name, value: `${veteran.missions} missions` });
    const byMap = Object.fromEntries([...MAP_IDS].map((mid) => [mid, { runs: 0, bestScore: 0, fastest: null }]));
    const mapRows = (await env.DB.prepare(
      "SELECT json_extract(summary, '$.mapId') AS map, COUNT(*) AS runs, COALESCE(MAX(score),0) AS best_score, MIN(CASE WHEN outcome = 'complete' THEN duration END) AS fastest FROM runs GROUP BY map",
    ).all()).results || [];
    for (const row of mapRows) if (row.map in byMap) byMap[row.map] = { runs: row.runs, bestScore: row.best_score, fastest: row.fastest ?? null };
    return json({ top: topRows, runs, fastest, awards, byMap, filters: { mode: filterMode || null, map: filterMap || null } });
  }

  if (path === '/api/realtime/ticket' && method === 'POST') {
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const roomName = String(parsed.value.room || '');
    const m = roomName.match(/^room:([A-Z0-9]{4})$/);
    if (!m) return fail('bad_room', 400);
    const code = m[1];
    const access = await requireMember(env, code, user);
    if (access.error) return access.error;
    await env.DB.prepare('UPDATE room_members SET last_seen = ? WHERE room_code = ? AND user_sub = ?').bind(now, code, user.sub).run();
    try {
      const ticket = await createRealtimeTicket(env, {
        room: roomName, userId: user.sub, origin: env.APP_ORIGIN, publish: true, presence: true,
      });
      return json(ticket);
    } catch (err) {
      return fail('realtime_unavailable', 503);
    }
  }

  return fail('not_found', 404);
}

async function proxyRealtimeSocket(request, env) {
  const u = new URL(request.url);
  const ticket = u.searchParams.get('ticket') || '';
  if (!/^[a-f0-9]{64}$/.test(ticket)) return fail('invalid_ticket', 401);
  if (!env.REALTIME || !env.APP_ORIGIN) return fail('realtime_unavailable', 503);
  const target = new URL('/.well-known/freebuff/realtime', env.APP_ORIGIN);
  target.searchParams.set('ticket', ticket);
  const headers = new Headers();
  for (const name of ['Upgrade', 'Connection', 'Sec-WebSocket-Key', 'Sec-WebSocket-Version', 'Sec-WebSocket-Protocol', 'Origin']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const forwarded = new Request(target.toString(), { method: 'GET', headers });
  try {
    return await env.REALTIME.get(env.REALTIME.idFromName('hub')).fetch(forwarded);
  } catch {
    return fail('realtime_unavailable', 503);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const dev = devGuestEnabled(env);

    const run = async (req) => {
      const reqUrl = new URL(req.url);
      if (reqUrl.pathname === '/api/realtime/socket' && req.method === 'GET' && (req.headers.get('Upgrade') || '').toLowerCase() === 'websocket') {
        return proxyRealtimeSocket(req, env);
      }
      await ensureSchema(env);
      let user = null;
      if (dev) user = devUserFrom(req);
      else {
        try { user = await authFor(env).getUser(req); } catch { user = null; }
      }
      const response = await handleApi(req, env, user);
      if (dev && url.pathname === '/api/session' && user) {
        const headers = new Headers(response.headers);
        headers.append('Set-Cookie', `dd_dev_user=${encodeURIComponent(user.name)}; Path=/; SameSite=Lax; Max-Age=86400`);
        return new Response(response.body, { status: response.status, headers });
      }
      return response;
    };

    if (dev) return run(request);
    return authFor(env).wrap(run)(request);
  },
};

// Pure helpers exported for unit tests (the Worker runtime only calls the default export).
export {
  MAP_IDS, cleanMap, cleanBots, cleanFillBots, effectiveBotCount, roomBotCount, RATE_LIMITS, rateCutoff, rateExceeded,
  offlineImportXp, REPORT_STATUSES, cleanReportStatus, escapeHtml, isAdminUser, adminReportsHtml,
};
