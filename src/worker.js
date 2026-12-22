// Cloudflare Worker API for Deep Descent: auth, rooms, realtime tickets, results.
import { createFreebuffAuth, isSameOriginRequest } from '@freebuff/auth';
import { createRealtimeTicket, publishRealtime } from '../freebuff-realtime/server.js';
import {
  MODES, DIFFICULTIES, MAX_PLAYERS, KILL_LIMIT, DEFAULT_ROUND_MINUTES, MAX_BOTS,
  KILL_LIMIT_MIN, KILL_LIMIT_MAX, cleanCallsign, cleanRoomName,
} from './shared/config.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MEMBER_STALE_MS = 45 * 60 * 1000;
const ROOM_STALE_MS = 6 * 60 * 60 * 1000;
const HOST_STALE_MS = 80 * 1000;
const ROOM_KEEP_MS = 3 * 60 * 60 * 1000;
const ONLINE_MS = 75 * 1000;
const MAP_IDS = new Set(['abyss', 'arena', 'circuit']);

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
function matchRules(room) {
  return {
    killLimit: cleanKillLimit(room.kill_limit),
    roundMinutes: cleanRoundMinutes(room.round_minutes),
    botCount: cleanBots(room.bot_count),
    relays: !!room.relays,
  };
}
function startInfo(room, matchId, seed, startedAt) {
  return {
    matchId, seed, mode: room.mode, difficulty: room.difficulty,
    mapId: cleanMap(room.map, room.mode), rules: matchRules(room), startedAt,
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
    deaths INTEGER NOT NULL DEFAULT 0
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
  'CREATE INDEX IF NOT EXISTS idx_members_room ON room_members(room_code)',
  'CREATE INDEX IF NOT EXISTS idx_runs_room_match ON runs(room_code, match_id)',
  'CREATE INDEX IF NOT EXISTS idx_rooms_updated ON rooms(updated_at)',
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

async function upsertUser(env, user, now) {
  const name = cleanCallsign(user?.name) || 'Pilot';
  await env.DB.prepare(
    `INSERT INTO users (sub, name, created_at, last_seen) VALUES (?, ?, ?, ?)
     ON CONFLICT(sub) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen`,
  ).bind(user.sub, name, now, now).run();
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
    botCount: cleanBots(room.bot_count),
    relays: !!room.relays,
    autoStart: !!room.auto_start,
    autoRematch: !!room.auto_rematch,
    startedAt: room.updated_at,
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
  const upd = await env.DB.prepare("UPDATE rooms SET status = 'playing', match_id = ?, seed = ?, updated_at = ? WHERE code = ? AND status != 'playing'")
    .bind(matchId, seed, now, code).run();
  // Another launch (for example a second ready click) won the race; do not publish a second start.
  if (upd.meta && upd.meta.changes === 0) return null;
  await env.DB.prepare('UPDATE room_members SET ready = 0 WHERE room_code = ?').bind(code).run();
  const info = startInfo(room, matchId, seed, now);
  await safePublish(env, `room:${code}`, 'room', { type: 'started', ...info });
  return info;
}

async function cleanOldRooms(env, now) {
  const old = await env.DB.prepare('SELECT code FROM rooms WHERE updated_at < ?').bind(now - ROOM_STALE_MS).all();
  for (const row of old.results || []) {
    await env.DB.prepare('DELETE FROM room_members WHERE room_code = ?').bind(row.code).run();
    // Runs stay in the table for the global leaderboard.
    await env.DB.prepare('DELETE FROM rooms WHERE code = ?').bind(row.code).run();
  }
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

  if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);

  if (!user) return fail('sign_in_required', 401);

  if (method !== 'GET' && !sameOrigin(request, env)) return fail('bad_origin', 403);

  if (path === '/api/me' && method === 'GET') {
    await upsertUser(env, user, now);
    const row = await env.DB.prepare('SELECT name, missions, escapes, best_score, kills, deaths, created_at FROM users WHERE sub = ?').bind(user.sub).first();
    return json({ user: { sub: user.sub, name: user.name || null, picture: user.picture || null }, stats: row || { name: cleanCallsign(user.name) || 'Pilot', missions: 0, escapes: 0, best_score: 0, kills: 0, deaths: 0 } });
  }

  if (path === '/api/rooms' && method === 'GET') {
    await ensureSchema(env);
    const rooms = await listRooms(env, user);
    return json({ rooms });
  }

  if (path === '/api/rooms' && method === 'POST') {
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
      env.DB.prepare('INSERT INTO rooms (code, name, mode, difficulty, max_players, host_sub, status, seed, match_id, map, is_private, kill_limit, round_minutes, bot_count, relays, auto_start, auto_rematch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(code, name, mode, difficulty, maxPlayers, user.sub, 'lobby', seed, 0, map, isPrivate, killLimit, roundMinutes, botCount, 1, 0, 0, now, now),
      env.DB.prepare('INSERT INTO room_members (room_code, user_sub, callsign, joined_at, last_seen, team, ready) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(code, user.sub, callsign, now, now, 0, 0),
    ]);
    await upsertUser(env, user, now);
    const view = await roomView(env, code, user);
    return json({ room: view }, 201);
  }

  const roomMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9]{4})(?:\/(join|leave|start|finish|ping|settings|ready|team|kick))?$/);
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
      const relays = b.relays === undefined ? (room.relays ? 1 : 0) : (b.relays ? 1 : 0);
      const autoStart = b.autoStart ? 1 : 0;
      const autoRematch = b.autoRematch ? 1 : 0;
      await env.DB.prepare(
        `UPDATE rooms SET mode = ?, difficulty = ?, map = ?, max_players = ?, is_private = ?, kill_limit = ?, round_minutes = ?, bot_count = ?, relays = ?, auto_start = ?, auto_rematch = ?, updated_at = ? WHERE code = ?`,
      ).bind(mode, difficulty, map, maxPlayers, isPrivate, killLimit, roundMinutes, botCount, relays, autoStart, autoRematch, now, code).run();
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
        return json({ ok: true, duplicate: true, summary: prev ? JSON.parse(prev.summary) : null });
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
      const summary = {
        matchId, mode: room.mode, mapId: cleanMap(b.mapId || room.map, room.mode), difficulty: room.difficulty, seed: room.seed, outcome,
        detail: String(b.detail || '').slice(0, 40),
        winner: outcome === 'anarchy' ? winnerRaw : '', winnerTeam,
        killLimit: cleanKillLimit(room.kill_limit),
        escapedPid: outcome === 'complete' ? String(b.escapedPid || b.detail || '').slice(0, 40) : '',
        duration, score: topScore, players, finishedAt: now,
      };
      const upd = await env.DB.prepare("UPDATE rooms SET status = 'finished', updated_at = ? WHERE code = ? AND status = 'playing' AND match_id = ?").bind(now, code, matchId).run();
      if (!upd.meta || upd.meta.changes === 0) {
        const prev = await env.DB.prepare('SELECT summary FROM runs WHERE room_code = ? AND match_id = ? ORDER BY id DESC LIMIT 1').bind(code, matchId).first();
        return json({ ok: true, duplicate: true, summary: prev ? JSON.parse(prev.summary) : summary });
      }
      const stmts = [
        env.DB.prepare('INSERT INTO runs (room_code, match_id, seed, mode, difficulty, outcome, score, duration, players, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(code, matchId, room.seed, room.mode, room.difficulty, outcome, topScore, duration, JSON.stringify(players), JSON.stringify(summary), now),
      ];
      const members = await env.DB.prepare('SELECT user_sub, callsign FROM room_members WHERE room_code = ?').bind(code).all();
      for (const m of members.results || []) {
        const row = players.find((p) => p.callsign.toLowerCase() === (m.callsign || '').toLowerCase()) || { score: 0, kills: 0, deaths: 0, escaped: 0 };
        stmts.push(env.DB.prepare(
          `INSERT INTO users (sub, name, created_at, last_seen, missions, escapes, best_score, kills, deaths) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
           ON CONFLICT(sub) DO UPDATE SET missions = missions + 1, escapes = escapes + excluded.escapes,
             best_score = MAX(best_score, excluded.best_score), kills = kills + excluded.kills,
             deaths = deaths + excluded.deaths, last_seen = excluded.last_seen`,
        ).bind(m.user_sub, m.callsign, now, now, row.escaped, row.score, row.kills, row.deaths));
      }
      await env.DB.batch(stmts);
      await safePublish(env, `room:${code}`, 'room', { type: 'finished', matchId, outcome, summary });
      return json({ ok: true, summary });
    }
    return fail('not_found', 404);
  }

  if (path === '/api/leaderboard' && method === 'GET') {
    const top = await env.DB.prepare('SELECT name, missions, escapes, best_score, kills, deaths FROM users ORDER BY best_score DESC, escapes DESC LIMIT 10').all();
    const runsRaw = await env.DB.prepare('SELECT mode, outcome, score, duration, players, summary, created_at FROM runs ORDER BY id DESC LIMIT 8').all();
    const parse = (txt, fallback) => { try { return JSON.parse(txt); } catch { return fallback; } };
    const runs = (runsRaw.results || []).map((r) => {
      const sm = parse(r.summary, {});
      return {
        mode: r.mode, outcome: r.outcome, score: r.score, duration: r.duration, created_at: r.created_at,
        players: parse(r.players, []), mapId: sm.mapId || null, winner: sm.winner || '', winnerTeam: sm.winnerTeam ?? -1, escapedPid: sm.escapedPid || '',
      };
    });
    const fastRaw = await env.DB.prepare("SELECT mode, duration, players, summary, created_at FROM runs WHERE outcome = 'complete' ORDER BY duration ASC, id DESC LIMIT 5").all();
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
    return json({ top: top.results || [], runs, fastest, awards });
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
