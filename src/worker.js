// Cloudflare Worker API for Deep Descent: auth, rooms, realtime tickets, results.
import { createFreebuffAuth, isSameOriginRequest } from '@freebuff/auth';
import { createRealtimeTicket, publishRealtime } from '../freebuff-realtime/server.js';
import {
  MODES, DIFFICULTIES, MAX_PLAYERS, KILL_LIMIT, DEFAULT_ROUND_MINUTES, MAX_BOTS, MAX_WINGMEN,
  KILL_LIMIT_MIN, KILL_LIMIT_MAX, cleanCallsign, cleanRoomName, PARTY_MAX, REPLAY_MAX_CHARS,
} from './shared/config.js';
import {
  OBJECTIVE_IDS, SAFETY_REASONS, FRIEND_CODE_RE, normalizeFriendCode,
  profileFromRow, resolveSelection, newUnlocks, runXp, levelFromXp, levelTitle,
  getChallenges, validateRunResult, normalizeModifier, dailyConfig, utcDayKey,
  seasonKey, seasonRange, seasonLabel, isSeasonKey, recentSeasonKeys, pickOpenRoom,
  weeklyConfig, weeklyLabel, cleanSeedTitle, cleanSeed, normalizeSeedRules, seedConfig,
  validateReplayShape, checkReplayAgainstResult, PARTY_CODE_RE, SHARE_CODE_RE,
  UNVERIFIED_RUN_XP_CAP, plausibilityCaps, expeditionXpMultiplier,
  mineNightRange, mineNightActive, mineNightXp, MINE_NIGHT_SKIN, MINE_NIGHT_XP_MULT,
  normalizeGhostSamples, chaosConfig, utcWeekKey, weeklyRange,
} from './shared/features.js';
import { COMMUNITY_RAID, communityRaidDamage, communityRaidPct } from './shared/epic.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MEMBER_STALE_MS = 45 * 60 * 1000;
const ROOM_STALE_MS = 6 * 60 * 60 * 1000;
const HOST_STALE_MS = 80 * 1000;
const ROOM_KEEP_MS = 3 * 60 * 60 * 1000;
const ONLINE_MS = 75 * 1000;
// Pilots active in a room, in the queue or with a recent user row are counted as online.
const ONLINE_PILOT_MS = 10 * 60 * 1000;
// Quick-play opens a solo mine after this wait when no other pilot is waiting.
const QUEUE_SOLO_MS = 25000;
// A solo quick-play room launches with 3 wingman drones in the free slots.
const QUEUE_SOLO_WINGMEN = 3;
const MAP_IDS = new Set(['abyss', 'arena', 'circuit', 'trench', 'spire']);

// PvE modes (Mine Run, Survival and Leviathan Raid) share wingman bots, crew scaling and complete/failed outcomes.
function isPveMode(mode) { return mode === 'coop' || mode === 'survival' || mode === 'raid'; }

function cleanMap(value, mode) {
  const v = String(value || '');
  if (MAP_IDS.has(v)) return v;
  return mode === 'coop' || mode === 'raid' ? 'abyss' : 'arena';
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
// In Mine Run the bot count means wingman drones, capped at MAX_WINGMEN.
function cleanCoopBots(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.max(0, Math.min(MAX_WINGMEN, n)) : 0;
}
function cleanModifier(value, mode = 'coop') {
  return normalizeModifier(value, mode);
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
  void mode;
  return cleanFlag(value, 0);
}
// Bots at launch: an explicit count, or every empty pilot slot when fill_bots is on.
// Mine Run and Survival bots are wingman drones (max 4); PvP bots are hostile robots (max 6).
function effectiveBotCount(room, memberCount = 0) {
  const pve = isPveMode(room.mode);
  if (room.fill_bots) {
    const free = Math.max(0, Math.floor(Number(room.max_players) || 0) - Math.max(0, Math.floor(Number(memberCount) || 0)));
    return Math.min(pve ? MAX_WINGMEN : MAX_BOTS, free);
  }
  return pve ? cleanCoopBots(room.bot_count) : cleanBots(room.bot_count);
}

// Per-user write limits. Room creation and reports count rows that persist;
// joins, friend requests and invites use the append-only rate_events table
// (their source rows can be deleted by the other pilot or by room cleanup).
const RATE_LIMITS = {
  client_error: { limit: 20, windowMs: 10 * 60 * 1000 },
  friend_request: { limit: 20, windowMs: 60 * 60 * 1000 },
  invite: { limit: 20, windowMs: 60 * 60 * 1000 },
  metric: { limit: 120, windowMs: 60 * 60 * 1000 },
  party_create: { limit: 10, windowMs: 60 * 60 * 1000 },
  party_join: { limit: 20, windowMs: 10 * 60 * 1000 },
  push_subscribe: { limit: 20, windowMs: 60 * 60 * 1000 },
  push_test: { limit: 5, windowMs: 10 * 60 * 1000 },
  queue_join: { limit: 60, windowMs: 10 * 60 * 1000 },
  replay: { limit: 20, windowMs: 60 * 60 * 1000 },
  report: { limit: 20, windowMs: 60 * 60 * 1000 },
  room_create: { limit: 10, windowMs: 10 * 60 * 1000 },
  room_finish: { limit: 12, windowMs: 10 * 60 * 1000 },
  room_join: { limit: 30, windowMs: 10 * 60 * 1000 },
  room_start: { limit: 30, windowMs: 10 * 60 * 1000 },
  seed_create: { limit: 10, windowMs: 60 * 60 * 1000 },
  seed_start: { limit: 30, windowMs: 60 * 60 * 1000 },
  share_create: { limit: 20, windowMs: 60 * 60 * 1000 },
  weekly_start: { limit: 12, windowMs: 24 * 60 * 60 * 1000 },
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
// Count and record one rate-limited write. Returns true when the caller is over the limit.
async function throttle(env, key, kind, now) {
  if (rateExceeded(kind, await rateCount(env, key, kind, now))) return true;
  await rateRecord(env, key, kind, now);
  return false;
}
// Bot count clients must build the world with: the launched count while a fill-bots match is live.
function roomBotCount(room) {
  if (!room) return 0;
  const clamp = isPveMode(room.mode) ? cleanCoopBots : cleanBots;
  if (room.status === 'playing' && room.fill_bots) return clamp(room.launch_bots);
  return clamp(room.bot_count);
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
    const pve = isPveMode(mode);
    if (pve ? outcome === 'anarchy' : outcome !== 'anarchy') continue;
    const score = Math.max(0, Math.min(10000000, Math.floor(Number(raw.score) || 0)));
    const kills = Math.max(0, Math.min(999, Math.floor(Number(raw.kills) || 0)));
    const duration = Math.max(0, Math.min(7200, Math.floor(Number(raw.duration) || 0)));
    if (pve) {
      // Survival clears do not need an escape flag; Mine Run and Raid need a complete run with an escape.
      const escaped = (mode === 'coop' || mode === 'raid') && outcome === 'complete' && importFlag(raw.escaped);
      const won = mode === 'survival' ? outcome === 'complete' : escaped;
      let gain = runXp({ mode, difficulty, outcome, score, kills, escaped, won, duration });
      // Offline Expedition runs carry a cleared-mine count; mirror the client's bonus multiplier.
      const exp = mode === 'coop' && raw.expedition && typeof raw.expedition === 'object' && !Array.isArray(raw.expedition) ? raw.expedition : null;
      const expLen = exp ? Number(exp.length) : 0;
      const expCleared = exp ? Math.floor(Number(exp.cleared)) : 0;
      if (exp && (expLen === 3 || expLen === 5) && Number.isFinite(expCleared) && expCleared >= 0 && expCleared <= expLen && expCleared > 0) {
        gain = Math.round(gain * expeditionXpMultiplier(expCleared - 1, expLen));
      }
      total += gain;
    } else {
      total += runXp({ mode, difficulty, outcome, score, kills, escaped: false, won: importFlag(raw.won), duration });
    }
    count++;
  }
  return { xp: Math.min(IMPORT_MAX_XP, total), count };
}

// ---------------------------------------------------------------------------
// Play counts, suspensions, blocks, awards and daily run helpers
// ---------------------------------------------------------------------------
const SUSPEND_HOURS = [0, 1, 24, 168, 720];
const METRIC_EVENTS = new Set(['offline_launch', 'offline_finish', 'install_click', 'tutorial_done', 'coop_tutorial_done']);
const METRIC_LABELS = {
  active_pilots: 'Signed-in pilots', rooms_created: 'Rooms created', rooms_started: 'Rooms started',
  rooms_finished: 'Runs logged', queue_joined: 'Queue joins', daily_started: 'Daily runs started',
  daily_finished: 'Daily runs finished', reports_sent: 'Reports sent', offline_imported: 'Offline imports',
  offline_launch: 'Offline launches', offline_finish: 'Offline runs', install_click: 'Install clicks',
  tutorial_done: 'Tutorial completions', suspensions: 'Suspensions', suspension_lifts: 'Suspension lifts',
  party_created: 'Parties created', party_joined: 'Party joins', party_queued: 'Party queues',
  weekly_started: 'Weekly runs started', weekly_finished: 'Weekly runs finished',
  seed_created: 'Seeds shared', seed_started: 'Seed runs started', seed_finished: 'Seed runs finished',
  replay_saved: 'Replays saved', share_created: 'Share links created', push_sent: 'Push notifications sent',
  coop_tutorial_done: 'Guided first runs done',
};
async function bumpMetric(env, name, now, n = 1) {
  try {
    await env.DB.prepare(
      'INSERT INTO metrics (name, day, count) VALUES (?, ?, ?) ON CONFLICT(name, day) DO UPDATE SET count = count + excluded.count',
    ).bind(name, utcDayKey(now), Math.max(1, Math.floor(Number(n) || 1))).run();
  } catch { /* counts are best effort */ }
}
async function safeAll(env, sql, ...binds) {
  try { const res = await env.DB.prepare(sql).bind(...binds).all(); return res?.results || []; } catch { return []; }
}
async function suspendFor(env, sub, now) {
  const row = await env.DB.prepare('SELECT suspended_until FROM users WHERE sub = ?').bind(sub).first();
  const until = Number(row?.suspended_until) || 0;
  return until > now ? until : 0;
}
async function suspendGuard(env, user, now) {
  const until = await suspendFor(env, user.sub, now);
  return until ? json({ error: 'suspended', until }, 403) : null;
}
async function blockBetween(env, a, b) {
  if (!a || !b) return false;
  const row = await env.DB.prepare(
    'SELECT 1 AS ok FROM blocks WHERE (blocker_sub = ? AND blocked_sub = ?) OR (blocker_sub = ? AND blocked_sub = ?) LIMIT 1',
  ).bind(a, b, b, a).first();
  return !!row;
}
async function blockList(env, sub) {
  const rows = await safeAll(env,
    'SELECT b.blocked_sub, b.blocked_name, b.created_at, u.name AS account_name FROM blocks b LEFT JOIN users u ON u.sub = b.blocked_sub WHERE b.blocker_sub = ? ORDER BY b.created_at DESC', sub);
  return rows.map((r) => {
    const names = [...new Set([r.account_name, r.blocked_name].filter(Boolean))];
    return { sub: r.blocked_sub, name: names[0] || 'Pilot', names, createdAt: r.created_at };
  });
}
function clampInt(value, max) {
  return Math.max(0, Math.min(max, Math.floor(Number(value) || 0)));
}
// Clamp a pilot's reported result row to what that pilot confirmed on their own client.
// Rows are always held to the plausibility limits for the run length, so an unconfirmed
// fallback row (or a finisher's own row) cannot claim impossible stats.
function clampAwardStats(room, player, outcome, winnerRaw, winnerTeam, confirm, duration = 0) {
  const row = {
    pid: String(player?.pid || '').slice(0, 40),
    team: player?.team === 1 ? 1 : 0,
    score: clampInt(player?.score, 10000000),
    kills: clampInt(player?.kills, 999),
    deaths: clampInt(player?.deaths, 999),
    escaped: player?.escaped ? 1 : 0,
  };
  if (confirm) {
    row.score = Math.min(row.score, clampInt(confirm.score, 10000000));
    row.kills = Math.min(row.kills, clampInt(confirm.kills, 999));
    row.deaths = Math.min(row.deaths, clampInt(confirm.deaths, 999));
    row.escaped = row.escaped && (confirm.escaped === 1 || confirm.escaped === true) ? 1 : 0;
  }
  const caps = plausibilityCaps(room?.mode, duration);
  row.kills = Math.min(row.kills, caps.kills);
  row.score = Math.min(row.score, caps.score);
  let won = 0;
  if (room.mode === 'coop' || room.mode === 'raid') won = outcome === 'complete' && row.escaped ? 1 : 0;
  else if (room.mode === 'survival') won = outcome === 'complete' ? 1 : 0;
  else if (room.mode === 'team') won = winnerTeam >= 0 && row.team === winnerTeam ? 1 : 0;
  else won = row.pid && row.pid === winnerRaw ? 1 : 0;
  return { ...row, won };
}
const MINE_NIGHT_UNLOCK = { kind: 'skin', id: MINE_NIGHT_SKIN, name: 'Mine Night', glyph: '' };
function mineNightUnlock() { return { ...MINE_NIGHT_UNLOCK }; }
// Cosmetics granted outside the level path (for example the Mine Night skin).
async function cosmeticGrants(env, sub) {
  try {
    const rows = (await env.DB.prepare('SELECT item_id FROM cosmetic_grants WHERE user_sub = ?').bind(sub).all()).results || [];
    return rows.map((r) => String(r.item_id || '')).filter(Boolean);
  } catch { return []; }
}
// True when a scheduled check should send the 30-minute Mine Night reminder.
// The one-minute lower bound keeps a late cron run inside the window; the per-week
// push_reminders row stops repeat sends.
// ---------------------------------------------------------------------------
// Weekly community raid: one shared World Eater HP pool for every pilot.
// These helpers are best effort: a missing table or row must never break a route.
// ---------------------------------------------------------------------------
function communityRaidReward() {
  return { badge: COMMUNITY_RAID.rewardBadge, name: 'World Eater', threshold: COMMUNITY_RAID.rewardThreshold };
}
async function communityRaidView(env, user, now) {
  const week = weeklyRange(now).key;
  const fallbackMax = COMMUNITY_RAID.maxHp;
  // Pure read: the week row is only created when the first run deals damage.
  let row = null;
  try {
    row = await env.DB.prepare('SELECT hp, max_hp FROM community_raid WHERE week_key = ?').bind(week).first();
  } catch { row = null; }
  // A missing row (first read of the week, or a fake DB in tests) behaves like a fresh week.
  const maxHp = Math.max(1, Math.floor(Number(row?.max_hp) || fallbackMax));
  const hp = row ? Math.max(0, Math.min(maxHp, Math.floor(Number(row.hp) || 0))) : fallbackMax;
  let top = [];
  try {
    const rows = (await env.DB.prepare(
      'SELECT h.damage AS damage, u.name AS name FROM community_raid_hits h LEFT JOIN users u ON u.sub = h.user_id WHERE h.week_key = ? ORDER BY h.damage DESC, h.updated_at ASC LIMIT ?',
    ).bind(week, COMMUNITY_RAID.topCount).all()).results || [];
    top = rows.map((r) => ({ name: cleanCallsign(r.name) || 'Pilot', damage: Math.max(0, Math.floor(Number(r.damage) || 0)) }));
  } catch { top = []; }
  let me = null;
  if (user) {
    let damage = 0;
    try {
      const hit = await env.DB.prepare('SELECT damage FROM community_raid_hits WHERE week_key = ? AND user_id = ?').bind(week, user.sub).first();
      damage = Math.max(0, Math.floor(Number(hit?.damage) || 0));
    } catch { damage = 0; }
    me = { damage, eligible: damage >= COMMUNITY_RAID.rewardThreshold, threshold: COMMUNITY_RAID.rewardThreshold, badge: COMMUNITY_RAID.rewardBadge };
  }
  return {
    week, bossName: COMMUNITY_RAID.bossName, hp, maxHp, pct: communityRaidPct(hp, maxHp), defeated: hp <= 0,
    top, me, reward: communityRaidReward(),
  };
}
// Apply one finished run's damage to the week's boss for every credited pilot.
// entries: [{ sub, run }]. Returns a Map of user sub -> { result: { damage, hp, maxHp, defeated }, granted }.
// The shared HP is removed with a compare-and-swap update, so the total recorded for the pilots
// always matches what was really taken from the pool, even when two finishes race each other.
async function applyCommunityRaidDamage(env, entries, now) {
  const list = (Array.isArray(entries) ? entries : [])
    .map((e) => ({ sub: String(e?.sub || ''), damage: communityRaidDamage(e?.run || {}) }))
    .filter((e) => e.sub && e.damage > 0);
  const out = new Map();
  if (!list.length) return out;
  const week = weeklyRange(now).key;
  const fallbackMax = COMMUNITY_RAID.maxHp;
  await env.DB.prepare('INSERT OR IGNORE INTO community_raid (week_key, hp, max_hp, updated_at) VALUES (?, ?, ?, ?)').bind(week, fallbackMax, fallbackMax, now).run();
  const wanted = list.reduce((sum, e) => sum + e.damage, 0);
  let removed = 0;
  let hpAfter = 0;
  let maxHp = fallbackMax;
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await env.DB.prepare('SELECT hp, max_hp FROM community_raid WHERE week_key = ?').bind(week).first();
    maxHp = Math.max(1, Math.floor(Number(row?.max_hp) || fallbackMax));
    const cur = row ? Math.max(0, Math.min(maxHp, Math.floor(Number(row.hp) || 0))) : maxHp;
    if (cur <= 0) { removed = 0; hpAfter = 0; break; }
    const take = Math.min(wanted, cur);
    const upd = await env.DB.prepare('UPDATE community_raid SET hp = ?, updated_at = ? WHERE week_key = ? AND hp = ?').bind(cur - take, now, week, cur).run();
    const changed = !upd?.meta || Number(upd.meta.changes) > 0;
    if (changed) { removed = take; hpAfter = cur - take; break; }
    // Another finish changed the HP between our read and write. Try again with the new value.
  }
  if (removed <= 0) return out;
  let left = removed;
  for (const e of list) {
    const applied = Math.min(e.damage, left);
    if (applied <= 0) continue;
    left -= applied;
    await env.DB.prepare(
      'INSERT INTO community_raid_hits (week_key, user_id, damage, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(week_key, user_id) DO UPDATE SET damage = community_raid_hits.damage + excluded.damage, updated_at = excluded.updated_at',
    ).bind(week, e.sub, applied, now).run();
    let total = applied;
    try {
      const hit = await env.DB.prepare('SELECT damage FROM community_raid_hits WHERE week_key = ? AND user_id = ?').bind(week, e.sub).first();
      if (hit) total = Math.max(applied, Math.floor(Number(hit.damage) || 0));
    } catch { total = applied; }
    let granted = false;
    if (total >= COMMUNITY_RAID.rewardThreshold) {
      const grant = await env.DB.prepare('INSERT OR IGNORE INTO cosmetic_grants (user_sub, item_id, created_at) VALUES (?, ?, ?)').bind(e.sub, COMMUNITY_RAID.rewardBadge, now).run();
      granted = !grant?.meta || Number(grant.meta.changes) > 0;
    }
    out.set(e.sub, { result: { damage: applied, hp: hpAfter, maxHp, defeated: hpAfter <= 0 }, granted });
  }
  return out;
}

export function mineNightReminderDue(now = Date.now()) {
  const range = mineNightRange(now);
  if (range.active) return false;
  const until = range.nextStart - now;
  return until >= 60 * 1000 && until <= 35 * 60 * 1000;
}
async function awardStatements(env, { room, runId, mapId, outcome, duration, member, row, now, verified = true }) {
  const full = runXp({
    mode: room.mode, difficulty: room.difficulty, outcome, score: row.score,
    kills: row.kills, escaped: row.escaped, won: row.won, duration,
  });
  // Runs logged without a verified replay earn only the small baseline XP.
  const base = verified ? full : Math.min(full, UNVERIFIED_RUN_XP_CAP);
  // Mine Night doubles XP while the Saturday window is live and grants the Mine Night skin.
  const active = mineNightActive(now);
  const gained = active ? mineNightXp(base, now) : base;
  const code6 = await friendCodeFor(member.user_sub);
  const stmts = [
    env.DB.prepare(
      `INSERT INTO users (sub, name, created_at, last_seen, missions, escapes, best_score, kills, deaths, xp, friend_code) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(sub) DO UPDATE SET missions = missions + 1, escapes = escapes + excluded.escapes,
         best_score = MAX(best_score, excluded.best_score), kills = kills + excluded.kills,
         deaths = deaths + excluded.deaths, xp = xp + excluded.xp, last_seen = excluded.last_seen`,
    ).bind(member.user_sub, member.callsign || 'Pilot', now, now, row.escaped, row.score, row.kills, row.deaths, gained, code6),
    env.DB.prepare(
      'INSERT INTO run_participants (run_id, user_sub, callsign, mode, map_id, outcome, score, kills, deaths, escaped, won, duration, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(runId, member.user_sub, member.callsign || 'Pilot', room.mode, mapId, outcome, row.score, row.kills, row.deaths, row.escaped ? 1 : 0, row.won ? 1 : 0, duration, now),
  ];
  if (active) {
    stmts.push(env.DB.prepare('INSERT OR IGNORE INTO cosmetic_grants (user_sub, item_id, created_at) VALUES (?, ?, ?)').bind(member.user_sub, MINE_NIGHT_SKIN, now));
  }
  return { stmts, gained, mineNight: active };
}
// Pilots who did not confirm their own result get the reported row after a short grace period.
async function finalizePendingAwards(env, room, run, now, force) {
  if (!room || !run) return;
  if (!force && now - (Number(run.created_at) || now) < 30000) return;
  const code = room.code;
  const matchId = Math.floor(Number(run.match_id) || 0);
  const pending = (await env.DB.prepare(
    `SELECT m.user_sub, m.callsign, m.team FROM room_members m
       LEFT JOIN run_participants p ON p.run_id = ? AND p.user_sub = m.user_sub
     WHERE m.room_code = ? AND p.id IS NULL`,
  ).bind(run.id, code).all()).results || [];
  if (!pending.length) return;
  const parse = (txt, fallback) => { try { return JSON.parse(txt) || fallback; } catch { return fallback; } };
  const players = parse(run.players, []);
  const summary = parse(run.summary, {});
  const confRows = (await env.DB.prepare('SELECT user_sub, score, kills, deaths, escaped FROM result_confirmations WHERE room_code = ? AND match_id = ?').bind(code, matchId).all()).results || [];
  const confMap = new Map(confRows.map((c) => [c.user_sub, c]));
  const winnerTeam = Number.isFinite(Number(summary.winnerTeam)) ? Number(summary.winnerTeam) : -1;
  const duration = Number(run.duration) || 0;
  const verified = summary.replayVerified !== false;
  const stmts = [];
  for (const m of pending) {
    const base = players.find((p) => String(p.callsign || '').toLowerCase() === String(m.callsign || '').toLowerCase());
    if (!base) continue;
    const row = clampAwardStats(room, base, run.outcome, summary.winner || '', winnerTeam, confMap.get(m.user_sub) || null, duration);
    const award = await awardStatements(env, {
      room, runId: run.id, mapId: summary.mapId || cleanMap(room.map, room.mode),
      outcome: run.outcome, duration, member: m, row, now, verified,
    });
    stmts.push(...award.stmts);
  }
  if (stmts.length) await env.DB.batch(stmts);
}
async function settleFinishedRoom(env, room, now) {
  try {
    if (!room || room.status !== 'finished') return;
    const run = await env.DB.prepare('SELECT * FROM runs WHERE room_code = ? AND match_id = ? ORDER BY id DESC LIMIT 1').bind(room.code, room.match_id).first();
    if (run) await finalizePendingAwards(env, room, run, now, false);
  } catch { /* award fallback is best effort */ }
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
function adminReportsHtml({ reports = [], status = '', counts = {}, admin = '', metrics = [], days = [], suspensions = [], funnel = null, clientErrors = null } = {}) {
  const total = Object.values(counts).reduce((sum, n) => sum + (Number(n) || 0), 0);
  const filters = [['', `All (${total})`], ...REPORT_STATUSES.map((s) => [s, `${s} (${Number(counts[s]) || 0})`])];
  const links = filters.map(([id, label]) => `<a class="${id === status ? 'on' : ''}" href="/admin/reports${id ? `?status=${id}` : ''}">${escapeHtml(label)}</a>`).join(' ');
  const iso = (ms) => (Number.isFinite(Number(ms)) && Number(ms) > 0 ? new Date(Number(ms)).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : '');
  const suspendForm = (sub, name) => {
    const options = [['24', '1 day'], ['168', '7 days'], ['720', '30 days'], ['1', '1 hour'], ['0', 'Lift suspension']]
      .map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
    return `<form method="post" action="/admin/users/${escapeHtml(encodeURIComponent(String(sub)))}/suspend">`
      + `<select name="hours" aria-label="Suspend ${escapeHtml(name || 'pilot')}">${options}</select>`
      + '<input name="reason" maxlength="120" placeholder="Reason (optional)" aria-label="Suspend reason" />'
      + '<button type="submit">Apply</button></form>';
  };
  const rows = reports.map((r) => {
    const created = Number.isFinite(Number(r.created_at)) ? new Date(Number(r.created_at)).toISOString() : '';
    const current = cleanReportStatus(r.status) || 'new';
    const options = REPORT_STATUSES.map((s) => `<option value="${s}"${s === current ? ' selected' : ''}>${s}</option>`).join('');
    const id = escapeHtml(String(r.id ?? ''));
    const targetSub = String(r.target_sub || '');
    const matchId = Math.floor(Number(r.match_id) || 0);
    const targetLine = targetSub
      ? `<br><small>Account: ${escapeHtml(targetSub)}${r.target_account_name ? ` (${escapeHtml(r.target_account_name)})` : ''}${Number(r.target_suspended_until) > 0 ? ` · suspended until ${escapeHtml(iso(r.target_suspended_until))}` : ''}</small>`
      : '<br><small>Account not linked</small>';
    const roomLine = `${escapeHtml(r.room_code || '—')}${matchId ? ` #${escapeHtml(String(matchId))}` : ''}`;
    const rs = r.run_summary;
    const runLine = rs
      ? `<br><small>${escapeHtml([rs.mode, rs.mapId, rs.outcome].filter(Boolean).join(' · '))} · ${escapeHtml(String(Number(rs.score) || 0))} pts · ${escapeHtml(String(Number(rs.duration) || 0))}s`
        + `${Array.isArray(rs.players) && rs.players.length ? ` · ${escapeHtml(rs.players.map((p) => `${p.callsign} ${Number(p.kills) || 0}/${Number(p.deaths) || 0}${p.escaped ? ' escaped' : ''}`).join(', '))}` : ''}</small>`
      : '';
    const note = String(r.admin_note || '').trim();
    const noteLine = note ? `<br><small>Note: ${escapeHtml(note)}</small>` : '';
    const action = targetSub ? suspendForm(targetSub, r.target_name) : '<small>—</small>';
    return `<tr><td>${id}</td><td>${escapeHtml(created)}</td><td>${escapeHtml(r.reporter_sub)}</td><td>${escapeHtml(r.target_name)}${targetLine}</td>`
      + `<td>${escapeHtml(r.reason)}</td><td>${roomLine}${runLine}</td><td><span class="st st-${escapeHtml(current)}">${escapeHtml(current)}</span>`
      + `${r.reviewed_by ? `<br><small>${escapeHtml(r.reviewed_by)}</small>` : ''}${noteLine}</td>`
      + `<td><form method="post" action="/admin/reports/${escapeHtml(encodeURIComponent(String(r.id ?? '')))}/status"><select name="status">${options}</select> <input name="note" maxlength="300" placeholder="Note (optional)" aria-label="Admin note" value="${escapeHtml(note)}" /> <button type="submit">Save</button></form></td>`
      + `<td>${action}</td></tr>`;
  }).join('');
  const dayList = Array.isArray(days) ? days : [];
  const byMetric = new Map();
  for (const m of Array.isArray(metrics) ? metrics : []) {
    if (!m || !m.name) continue;
    if (!byMetric.has(m.name)) byMetric.set(m.name, new Map());
    byMetric.get(m.name).set(m.day, Number(m.count) || 0);
  }
  const metricNames = [...new Set([...Object.keys(METRIC_LABELS), ...byMetric.keys()])];
  const metricsHtml = dayList.length && metricNames.length
    ? `<h2>PLAY COUNTS — LAST 7 DAYS</h2><table><thead><tr><th>Metric</th>${dayList.map((d) => `<th>${escapeHtml(String(d).slice(5))}</th>`).join('')}</tr></thead><tbody>`
      + metricNames.map((name) => `<tr><td>${escapeHtml(METRIC_LABELS[name] || name)}</td>${dayList.map((d) => `<td>${escapeHtml(String(byMetric.get(name)?.get(d) || 0))}</td>`).join('')}</tr>`).join('')
      + '</tbody></table>'
    : '';
  const funnelRows = Array.isArray(funnel) ? funnel : null;
  const funnelHtml = funnelRows
    ? `<h2>FUNNEL</h2><table><thead><tr><th>Funnel</th><th>Step</th><th>Count</th><th>Of first step</th></tr></thead><tbody>`
      + funnelRows.map((row) => `<tr><td>${escapeHtml(row.group || '')}</td><td>${escapeHtml(row.label || '')}</td><td>${escapeHtml(String(Number(row.count) || 0))}</td><td>${escapeHtml(String(Number(row.pct) || 0))}%</td></tr>`).join('')
      + '</tbody></table>'
    : '';
  const errList = Array.isArray(clientErrors) ? clientErrors : null;
  const errorsHtml = errList
    ? `<h2>CLIENT ERRORS</h2>` + (errList.length
      ? `<table><thead><tr><th>Time</th><th>User</th><th>Kind</th><th>Message</th><th>Source:Line</th><th>Path</th></tr></thead><tbody>`
        + errList.map((e) => `<tr><td>${escapeHtml(iso(e.created_at))}</td><td>${escapeHtml(e.user_sub || 'guest')}</td><td>${escapeHtml(e.kind || 'error')}</td>`
          + `<td>${escapeHtml(String(e.message || '').slice(0, 300))}</td><td>${escapeHtml(String(e.source || '').slice(0, 200))}${Number(e.line) ? `:${escapeHtml(String(e.line))}` : ''}</td><td>${escapeHtml(String(e.path || '').slice(0, 120))}</td></tr>`).join('')
        + '</tbody></table>'
      : '<p class="empty">No client errors logged.</p>')
    : '';
  const suspList = (Array.isArray(suspensions) ? suspensions : []).filter((s) => s && s.sub);
  const suspHtml = suspList.length
    ? `<h2>SUSPENDED ACCOUNTS</h2><table><thead><tr><th>Pilot</th><th>Account</th><th>Until</th><th>Reason</th><th>Action</th></tr></thead><tbody>`
      + suspList.map((s) => `<tr><td>${escapeHtml(s.name || 'Pilot')}</td><td><small>${escapeHtml(s.sub)}</small></td><td>${escapeHtml(iso(s.suspended_until))}</td><td>${escapeHtml(s.suspend_reason || '—')}</td><td>${suspendForm(s.sub, s.name)}</td></tr>`).join('')
      + '</tbody></table>'
    : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Deep Descent — Reports</title>`
    + '<style>body{margin:0;padding:24px;background:#050a12;color:#d7e6f2;font:14px/1.45 system-ui,sans-serif}h1{margin:0 0 4px;font-size:20px;letter-spacing:.08em;color:#42f5e6}nav{margin:16px 0}nav a{color:#9fc3da;text-decoration:none;margin-right:10px;padding:4px 10px;border:1px solid #1d3348;border-radius:4px}nav a.on{color:#050a12;background:#42f5e6}h2{margin:28px 0 8px;font-size:15px;letter-spacing:.06em;color:#9fc3da}table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:8px;border-bottom:1px solid #16283a;vertical-align:top}th{color:#7fa3bd;font-weight:600}.st{padding:2px 6px;border-radius:3px;background:#16283a}.st-new{background:#5a3a12}.st-actioned{background:#123a2b}.st-dismissed{opacity:.65}form{margin:0;display:flex;gap:6px;align-items:center;flex-wrap:wrap}select,button,input{background:#0c1826;color:#d7e6f2;border:1px solid #24405a;border-radius:4px;padding:4px 6px}button{cursor:pointer}input{width:150px}.empty{color:#7fa3bd;padding:24px 0}</style></head>'
    + `<body><h1>DEEP DESCENT // REPORTS</h1><p>Signed in as ${escapeHtml(admin)} · newest 200 · times in UTC</p><nav>${links}</nav>`
    + (reports.length
      ? `<table><thead><tr><th>ID</th><th>Time</th><th>Reporter</th><th>Target</th><th>Reason</th><th>Room / Match</th><th>Status</th><th>Set status</th><th>Account action</th></tr></thead><tbody>${rows}</tbody></table>`
      : '<p class="empty">No reports found.</p>')
    + funnelHtml + errorsHtml + suspHtml + metricsHtml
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
    botCount: isPveMode(mode) ? cleanCoopBots(room.bot_count) : cleanBots(room.bot_count),
    relays: mode === 'raid' ? true : (mode !== 'survival' && !!room.relays),
    objective: cleanObjective(room.objective, mode),
    boss: !!room.boss && mode === 'coop',
    hazards: !!room.hazards,
    modifier: cleanModifier(room.modifier, mode),
  };
}
function startInfo(room, matchId, seed, startedAt, memberCount = 0) {
  const bots = effectiveBotCount(room, memberCount);
  return {
    matchId, seed, mode: room.mode, difficulty: room.difficulty,
    mapId: cleanMap(room.map, room.mode),
    rules: {
      ...matchRules(room), botCount: bots,
      crew: isPveMode(room.mode) ? Math.min(8, Math.max(1, Math.floor(Number(memberCount) || 0)) + bots) : 1,
    },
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
    offline_imported INTEGER NOT NULL DEFAULT 0,
    suspended_until INTEGER NOT NULL DEFAULT 0,
    suspend_reason TEXT NOT NULL DEFAULT ''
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
    launch_crew INTEGER NOT NULL DEFAULT 0,
    modifier TEXT NOT NULL DEFAULT 'none',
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
    target_sub TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL,
    room_code TEXT NOT NULL DEFAULT '',
    match_id INTEGER NOT NULL DEFAULT 0,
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
  `CREATE TABLE IF NOT EXISTS match_queue (
    user_sub TEXT PRIMARY KEY,
    callsign TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    seen_at INTEGER NOT NULL,
    claimed_by TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS active_pilot_days (
    user_sub TEXT NOT NULL,
    day TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_sub, day)
  )`,
  `CREATE TABLE IF NOT EXISTS blocks (
    blocker_sub TEXT NOT NULL,
    blocked_sub TEXT NOT NULL,
    blocked_name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_sub, blocked_sub)
  )`,
  `CREATE TABLE IF NOT EXISTS daily_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day_key TEXT NOT NULL,
    user_sub TEXT NOT NULL,
    callsign TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    kills INTEGER NOT NULL DEFAULT 0,
    deaths INTEGER NOT NULL DEFAULT 0,
    duration INTEGER NOT NULL DEFAULT 0,
    outcome TEXT NOT NULL,
    escaped INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS daily_starts (
    user_sub TEXT PRIMARY KEY,
    day_key TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    token TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS result_confirmations (
    room_code TEXT NOT NULL,
    match_id INTEGER NOT NULL,
    user_sub TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    kills INTEGER NOT NULL DEFAULT 0,
    deaths INTEGER NOT NULL DEFAULT 0,
    escaped INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (room_code, match_id, user_sub)
  )`,
  `CREATE TABLE IF NOT EXISTS metrics (
    name TEXT NOT NULL,
    day TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (name, day)
  )`,
  `CREATE TABLE IF NOT EXISTS account_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_sub TEXT NOT NULL,
    admin_sub TEXT NOT NULL,
    action TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    until INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks(blocked_sub)',
  'CREATE INDEX IF NOT EXISTS idx_daily_day ON daily_runs(day_key, score)',
  'CREATE INDEX IF NOT EXISTS idx_daily_user ON daily_runs(day_key, user_sub)',
  'CREATE INDEX IF NOT EXISTS idx_members_room ON room_members(room_code)',
  'CREATE INDEX IF NOT EXISTS idx_runs_room_match ON runs(room_code, match_id)',
  'CREATE INDEX IF NOT EXISTS idx_rooms_updated ON rooms(updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_users_last_seen ON users(last_seen)',
  'CREATE INDEX IF NOT EXISTS idx_members_last_seen ON room_members(last_seen)',
  'CREATE INDEX IF NOT EXISTS idx_queue_seen ON match_queue(seen_at)',
  'CREATE TABLE IF NOT EXISTS rate_events (user_sub TEXT NOT NULL, kind TEXT NOT NULL, created_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_rate_events_user ON rate_events(user_sub, kind, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_friendships_req ON friendships(requester_sub, status)',
  'CREATE INDEX IF NOT EXISTS idx_friendships_addr ON friendships(addressee_sub, status)',
  'CREATE INDEX IF NOT EXISTS idx_invites_to ON room_invites(to_sub, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_participants_user ON run_participants(user_sub, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_participants_run ON run_participants(run_id)',
  `CREATE TABLE IF NOT EXISTS parties (
    code TEXT PRIMARY KEY,
    leader_sub TEXT NOT NULL,
    room_code TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS party_members (
    party_code TEXT NOT NULL,
    user_sub TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT 'Pilot',
    callsign TEXT NOT NULL DEFAULT 'Pilot',
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (party_code, user_sub)
  )`,
  `CREATE TABLE IF NOT EXISTS weekly_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    week_key TEXT NOT NULL,
    user_sub TEXT NOT NULL,
    name TEXT NOT NULL,
    outcome TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    kills INTEGER NOT NULL DEFAULT 0,
    deaths INTEGER NOT NULL DEFAULT 0,
    duration INTEGER NOT NULL DEFAULT 0,
    escaped INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS weekly_starts (
    user_sub TEXT PRIMARY KEY,
    week_key TEXT NOT NULL,
    token TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS seed_challenges (
    code TEXT PRIMARY KEY,
    creator_sub TEXT NOT NULL,
    creator_name TEXT NOT NULL,
    title TEXT NOT NULL,
    map_id TEXT NOT NULL,
    difficulty TEXT NOT NULL,
    objective TEXT NOT NULL,
    modifier TEXT NOT NULL,
    seed INTEGER NOT NULL,
    plays INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS seed_starts (
    code TEXT NOT NULL,
    user_sub TEXT NOT NULL,
    token TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (code, user_sub)
  )`,
  `CREATE TABLE IF NOT EXISTS seed_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL,
    user_sub TEXT NOT NULL,
    name TEXT NOT NULL,
    outcome TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    kills INTEGER NOT NULL DEFAULT 0,
    deaths INTEGER NOT NULL DEFAULT 0,
    duration INTEGER NOT NULL DEFAULT 0,
    escaped INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS match_replays (
    room_code TEXT NOT NULL,
    match_id INTEGER NOT NULL,
    user_sub TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (room_code, match_id)
  )`,
  `CREATE TABLE IF NOT EXISTS client_errors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_sub TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'error',
    message TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    line INTEGER NOT NULL DEFAULT 0,
    col INTEGER NOT NULL DEFAULT 0,
    path TEXT NOT NULL DEFAULT '',
    stack TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_sub TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS push_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    public_key TEXT NOT NULL,
    private_jwk TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS share_cards (
    code TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    user_sub TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS daily_ghosts (
    day_key TEXT PRIMARY KEY,
    user_sub TEXT NOT NULL,
    callsign TEXT NOT NULL,
    score INTEGER NOT NULL,
    duration INTEGER NOT NULL,
    samples TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS cosmetic_grants (
    user_sub TEXT NOT NULL,
    item_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_sub, item_id)
  )`,
  `CREATE TABLE IF NOT EXISTS push_reminders (
    kind TEXT NOT NULL,
    week_key TEXT NOT NULL,
    user_sub TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (kind, week_key, user_sub)
  )`,
  `CREATE TABLE IF NOT EXISTS community_raid (
    week_key TEXT PRIMARY KEY,
    hp INTEGER NOT NULL,
    max_hp INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS community_raid_hits (
    week_key TEXT NOT NULL,
    user_id TEXT NOT NULL,
    damage INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (week_key, user_id)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_party_members_user ON party_members(user_sub)',
  'CREATE INDEX IF NOT EXISTS idx_weekly_runs_week ON weekly_runs(week_key, score)',
  'CREATE INDEX IF NOT EXISTS idx_seed_runs_code ON seed_runs(code, score)',
  'CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_sub)',
  'CREATE INDEX IF NOT EXISTS idx_client_errors_created ON client_errors(created_at)',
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
  "ALTER TABLE rooms ADD COLUMN modifier TEXT NOT NULL DEFAULT 'none'",
  'ALTER TABLE rooms ADD COLUMN launch_crew INTEGER NOT NULL DEFAULT 0',
  "ALTER TABLE reports ADD COLUMN target_sub TEXT NOT NULL DEFAULT ''",
  'ALTER TABLE reports ADD COLUMN match_id INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE users ADD COLUMN suspended_until INTEGER NOT NULL DEFAULT 0',
  "ALTER TABLE users ADD COLUMN suspend_reason TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE match_queue ADD COLUMN claimed_by TEXT NOT NULL DEFAULT ''",
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_participants_run_user ON run_participants(run_id, user_sub)',
  "ALTER TABLE reports ADD COLUMN admin_note TEXT NOT NULL DEFAULT ''",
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

const SCHEMA_RETRY_MS = 75;

function ensureSchema(env) {
  if (!schemaPromise) {
    const apply = async () => {
      // One batch is a single round trip and a single transaction; sequential DDL on a cold isolate is slow and flaky.
      if (typeof env.DB.batch === 'function') await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
      else for (const sql of SCHEMA) await env.DB.prepare(sql).run();
      for (const sql of MIGRATIONS) {
        try { await env.DB.prepare(sql).run(); } catch { /* column already exists */ }
      }
    };
    // Concurrent callers share this promise through both attempts; a final failure clears it so the next request retries.
    schemaPromise = (async () => {
      try {
        await apply();
      } catch (firstErr) {
        await new Promise((resolve) => setTimeout(resolve, SCHEMA_RETRY_MS));
        await apply();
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

// Voice chat ICE servers: public STUN by default, optional TURN relay from the environment.
const VOICE_STUN_URLS = ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'];
// Hostname labels (letters, digits, inner hyphens) or a bracketed IPv6 literal, optional port, optional transport.
const VOICE_TURN_URL_RE = /^turns?:(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*|\[[0-9a-fA-F:.]{2,45}\])(?::(\d{1,5}))?(?:\?transport=(?:udp|tcp))?$/i;
export function voiceIceServers(env = {}) {
  const iceServers = [{ urls: [...VOICE_STUN_URLS] }];
  const urls = [];
  for (const part of String(env.VOICE_TURN_URL || '').split(/[,\s]+/)) {
    const u = part.trim();
    if (!u || u.length < 8 || u.length > 300 || urls.includes(u)) continue;
    const match = u.match(VOICE_TURN_URL_RE);
    if (!match) continue;
    if (match[1] && (Number(match[1]) < 1 || Number(match[1]) > 65535)) continue;
    urls.push(u);
    if (urls.length >= 3) break;
  }
  const username = String(env.VOICE_TURN_USERNAME || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const credential = String(env.VOICE_TURN_CREDENTIAL || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (urls.length && username && username.length <= 256 && credential && credential.length <= 256) {
    iceServers.push({ urls, username, credential });
  }
  return { iceServers };
}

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
  let raw = '';
  try { raw = decodeURIComponent(parseCookies(request).dd_dev_user || ''); } catch { raw = ''; }
  const cookie = devName(raw);
  const name = header || cookie;
  if (!name) return null;
  return { sub: `dev:${name}`, name, dev: true };
}

// Push services a browser subscription can point at. Other endpoints are rejected so the
// test-push route cannot be used to make the Worker post to arbitrary hosts.
function isAllowedPushEndpoint(ep) {
  if (ep.protocol !== 'https:') return false;
  const h = ep.hostname.toLowerCase();
  return h === 'fcm.googleapis.com'
    || h.endsWith('.push.apple.com')
    || h === 'updates.push.services.mozilla.com'
    || h.endsWith('.push.services.mozilla.com')
    || h.endsWith('.notify.windows.com');
}

async function readJson(request, maxChars = 24576) {
  const ct = (request.headers.get('Content-Type') || '').toLowerCase();
  if (!ct.startsWith('application/json')) return { error: 'json_required' };
  let text;
  try { text = await request.text(); } catch { return { error: 'bad_json' }; }
  if (text.length > maxChars) return { error: 'bad_json', tooLarge: true };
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
  if (!row) return null;
  return profileFromRow(row, await cosmeticGrants(env, sub));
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
  const blockedRows = await safeAll(env, 'SELECT blocked_sub, blocked_name, created_at FROM blocks WHERE blocker_sub = ? ORDER BY created_at DESC', user.sub);
  const blockedSet = new Set(blockedRows.map((b) => b.blocked_sub));
  const fr = await env.DB.prepare(
    'SELECT requester_sub, addressee_sub, status FROM friendships WHERE requester_sub = ? OR addressee_sub = ? ORDER BY updated_at DESC',
  ).bind(user.sub, user.sub).all();
  const rows = fr.results || [];
  const accepted = rows.filter((r) => r.status === 'accepted' && !blockedSet.has(r.requester_sub === user.sub ? r.addressee_sub : r.requester_sub));
  const friendSubs = accepted.map((r) => (r.requester_sub === user.sub ? r.addressee_sub : r.requester_sub));
  const pendingIn = rows.filter((r) => r.status === 'pending' && r.addressee_sub === user.sub).map((r) => r.requester_sub).filter((s) => !blockedSet.has(s));
  const pendingOut = rows.filter((r) => r.status === 'pending' && r.requester_sub === user.sub).map((r) => r.addressee_sub).filter((s) => !blockedSet.has(s));
  const info = await usersBySubs(env, [...friendSubs, ...pendingIn, ...pendingOut, ...blockedRows.map((b) => b.blocked_sub)]);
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
     WHERE i.to_sub = ? AND i.created_at > ? AND r.status IN ('lobby', 'playing')
       AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_sub = ? AND b.blocked_sub = i.from_sub) OR (b.blocker_sub = i.from_sub AND b.blocked_sub = ?))
     ORDER BY i.created_at DESC LIMIT 10`,
  ).bind(user.sub, now - 60 * 60 * 1000, user.sub, user.sub).all();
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
      if (blockedSet.has(p.user_sub) || friendSubs.includes(p.user_sub) || recentMap.has(p.user_sub)) continue;
      const u = pinfo.get(p.user_sub);
      recentMap.set(p.user_sub, { sub: p.user_sub, name: u?.name || p.callsign || 'Pilot', lastPlayed: p.last_played });
      if (recentMap.size >= 6) break;
    }
  }
  const blocked = blockedRows.map((b) => {
    const names = [...new Set([info.get(b.blocked_sub)?.name, b.blocked_name].filter(Boolean))];
    return { sub: b.blocked_sub, name: names[0] || 'Pilot', names, createdAt: b.created_at };
  });
  return { friendCode, friends, requests: { incoming: reqOut(pendingIn), outgoing: reqOut(pendingOut) }, invites, recent: [...recentMap.values()], blocked };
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
    await env.DB.prepare('DELETE FROM match_replays WHERE room_code = ?').bind(code).run();
    await env.DB.prepare('DELETE FROM result_confirmations WHERE room_code = ?').bind(code).run();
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
  const activeCount = rows.filter((m) => now - (m.last_seen || 0) < MEMBER_STALE_MS).length;
  const lobbyCrew = isPveMode(mode) ? Math.min(8, Math.max(1, activeCount) + effectiveBotCount(room, activeCount)) : 1;
  const playingCrew = Number(room.launch_crew) > 0
    ? Number(room.launch_crew)
    : Math.max(1, activeCount) + roomBotCount(room);
  const crew = !isPveMode(mode) ? 1 : (room.status === 'playing' ? Math.min(8, playingCrew) : lobbyCrew);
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
    crew,
    fillBots: !!room.fill_bots,
    modifier: cleanModifier(room.modifier, mode),
    relays: mode === 'raid' ? true : (mode !== 'survival' && !!room.relays),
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
  const until = await suspendFor(env, user.sub, Date.now());
  if (until) return { error: json({ error: 'suspended', until }, 403) };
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
       AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_sub = ? AND b.blocked_sub = r.host_sub) OR (b.blocker_sub = r.host_sub AND b.blocked_sub = ?))
     ORDER BY CASE r.status WHEN 'playing' THEN 0 ELSE 1 END, r.updated_at DESC
     LIMIT 30`,
  ).bind(now - MEMBER_STALE_MS, user.sub, now - ROOM_KEEP_MS, user.sub, user.sub, user.sub).all();
  return (res.results || []).map((r) => ({
    code: r.code, name: r.name, mode: r.mode, difficulty: r.difficulty, map: cleanMap(r.map, r.mode), maxPlayers: r.max_players,
    status: r.status, updatedAt: r.updated_at, members: r.member_count || 1,
    host: r.host_callsign || 'PILOT', mine: !!r.mine,
  }));
}

// Count distinct pilots active in the last 10 minutes: in a room, waiting in the queue, or with a recent user row.
async function onlinePilotCount(env, user, now) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM (
       SELECT user_sub FROM room_members WHERE last_seen > ?
       UNION
       SELECT user_sub FROM match_queue WHERE seen_at > ?
       UNION
       SELECT sub AS user_sub FROM users WHERE last_seen > ?
     )`,
  ).bind(now - ONLINE_PILOT_MS, now - 60000, now - ONLINE_PILOT_MS).first();
  const count = Math.max(0, Math.floor(Number(row?.c) || 0));
  return Math.max(1, count || (user?.sub ? 1 : 0));
}

async function hostAuthorized(env, code, room, user, now) {
  if (room.host_sub === user.sub) return true;
  const hostRow = await env.DB.prepare('SELECT last_seen FROM room_members WHERE room_code = ? AND user_sub = ?').bind(code, room.host_sub).first();
  if (hostRow && now - hostRow.last_seen <= HOST_STALE_MS) return false;
  // Take over only from the exact host row that looked stale; on a race, re-read the room.
  const upd = await env.DB.prepare('UPDATE rooms SET host_sub = ?, updated_at = ? WHERE code = ? AND host_sub = ?').bind(user.sub, now, code, room.host_sub).run();
  if (upd?.meta && upd.meta.changes === 0) {
    const fresh = await env.DB.prepare('SELECT host_sub FROM rooms WHERE code = ?').bind(code).first();
    room.host_sub = fresh?.host_sub || room.host_sub;
    return room.host_sub === user.sub;
  }
  room.host_sub = user.sub;
  await safePublish(env, `room:${code}`, 'room', { type: 'host' });
  return true;
}

// Callsigns are compared case-insensitively when result rows, confirmations and replays are matched.
// Keep every member of a room unique by suffixing a duplicate with a number.
function uniqueCallsign(base, taken) {
  const clean = cleanCallsign(base) || 'Pilot';
  let name = clean;
  for (let n = 2; taken.has(name.toLowerCase()); n++) {
    const suffix = ` ${n}`;
    name = `${clean.slice(0, Math.max(1, 16 - suffix.length))}${suffix}`;
  }
  taken.add(name.toLowerCase());
  return name;
}

async function launchRoom(env, code, room, now) {
  // A rematch can start before the 30 s award grace period ends; settle the old run first.
  if (room.status === 'finished') {
    try {
      const prev = await env.DB.prepare('SELECT * FROM runs WHERE room_code = ? AND match_id = ? ORDER BY id DESC LIMIT 1').bind(code, room.match_id).first();
      if (prev) await finalizePendingAwards(env, room, prev, now, true);
    } catch { /* best effort */ }
  }
  const matchId = (room.match_id || 0) + 1;
  const seed = makeSeed();
  const crew = await env.DB.prepare('SELECT COUNT(*) AS c FROM room_members WHERE room_code = ? AND last_seen > ?').bind(code, now - MEMBER_STALE_MS).first();
  // Store the launched bot count so pilots who drop in mid-match build the same world.
  const launchBots = effectiveBotCount(room, crew?.c || 0);
  // Store the launch crew size too, so drop-in pilots scale the mine like the launchers.
  const launchCrew = isPveMode(room.mode) ? Math.min(8, Math.max(1, Math.floor(Number(crew?.c) || 0)) + launchBots) : 1;
  const upd = await env.DB.prepare("UPDATE rooms SET status = 'playing', match_id = ?, seed = ?, updated_at = ?, started_at = ?, match_state = '', launch_bots = ?, launch_crew = ? WHERE code = ? AND status != 'playing'")
    .bind(matchId, seed, now, now, launchBots, launchCrew, code).run();
  // Another launch (for example a second ready click) won the race; do not publish a second start.
  if (upd.meta && upd.meta.changes === 0) return null;
  await bumpMetric(env, 'rooms_started', now);
  await env.DB.prepare('UPDATE room_members SET ready = 0 WHERE room_code = ?').bind(code).run();
  const info = startInfo(room, matchId, seed, now, crew?.c || 0);
  await safePublish(env, `room:${code}`, 'room', { type: 'started', ...info });
  return info;
}

async function cleanOldRooms(env, now) {
  await env.DB.prepare('DELETE FROM rate_events WHERE created_at < ?').bind(now - 24 * 60 * 60 * 1000).run();
  await env.DB.prepare('DELETE FROM match_queue WHERE seen_at < ?').bind(now - 60000).run();
  await env.DB.prepare('DELETE FROM daily_starts WHERE started_at < ?').bind(now - 2 * 24 * 60 * 60 * 1000).run();
  await env.DB.prepare('DELETE FROM result_confirmations WHERE created_at < ?').bind(now - 7 * 24 * 60 * 60 * 1000).run();
  await env.DB.prepare('DELETE FROM match_replays WHERE created_at < ?').bind(now - 7 * 24 * 60 * 60 * 1000).run();
  // Community raid history: keep this week and the recent weeks only.
  try {
    const raidCutoff = weeklyRange(now - 8 * 7 * 24 * 60 * 60 * 1000).key;
    await env.DB.prepare('DELETE FROM community_raid WHERE week_key < ?').bind(raidCutoff).run();
    await env.DB.prepare('DELETE FROM community_raid_hits WHERE week_key < ?').bind(raidCutoff).run();
  } catch { /* best effort: older databases may not have the table yet */ }
  const old = await env.DB.prepare('SELECT code FROM rooms WHERE updated_at < ?').bind(now - ROOM_STALE_MS).all();
  for (const row of old.results || []) {
    await env.DB.prepare('DELETE FROM room_members WHERE room_code = ?').bind(row.code).run();
    await env.DB.prepare('DELETE FROM match_replays WHERE room_code = ?').bind(row.code).run();
    await env.DB.prepare('DELETE FROM result_confirmations WHERE room_code = ?').bind(row.code).run();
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

async function handleAdminReports(request, env, user, url, path, method, now, ctx = null) {
  if (!user) {
    const back = encodeURIComponent(`${url.pathname}${url.search}`);
    return htmlResponse('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="robots" content="noindex"><title>Sign in required</title>'
      + `<p>Sign in to continue.</p><p><a href="/auth/freebuff/signin?returnTo=${escapeHtml(back)}">Sign in with Freebuff</a></p></html>`, 401);
  }
  if (!isAdminUser(env, user)) return htmlResponse('<!doctype html><html lang="en"><meta charset="utf-8"><title>Not authorized</title><p>Not authorized.</p></html>', 403);

  if (path === '/admin/reports' && method === 'GET') {
    const status = cleanReportStatus(url.searchParams.get('status') || '');
    const countRows = await safeAll(env, 'SELECT status, COUNT(*) AS c FROM reports GROUP BY status');
    const counts = {};
    for (const row of countRows) {
      const key = cleanReportStatus(row.status) || 'new';
      counts[key] = (counts[key] || 0) + (Number(row.c) || 0);
    }
    const cols = 'SELECT id, reporter_sub, target_name, target_sub, reason, room_code, match_id, created_at, status, reviewed_by, reviewed_at, admin_note FROM reports';
    const rows = status
      ? await safeAll(env, `${cols} WHERE status = ? ORDER BY id DESC LIMIT 200`, status)
      : await safeAll(env, `${cols} ORDER BY id DESC LIMIT 200`);
    const subs = [...new Set(rows.map((r) => String(r.target_sub || '')).filter(Boolean))];
    const accounts = new Map();
    for (let i = 0; i < subs.length; i += 40) {
      const chunk = subs.slice(i, i + 40);
      const ph = chunk.map(() => '?').join(',');
      const info = await safeAll(env, `SELECT sub, name, suspended_until FROM users WHERE sub IN (${ph})`, ...chunk);
      for (const a of info) accounts.set(a.sub, a);
    }
    // Attach a short match summary from the logged run so admins see what happened.
    const runSummaries = new Map();
    for (const r of rows) {
      const rc = String(r.room_code || '');
      const mid = Math.floor(Number(r.match_id) || 0);
      if (!rc || mid < 1) continue;
      const key = `${rc}|${mid}`;
      if (runSummaries.has(key)) continue;
      runSummaries.set(key, null);
      try {
        const hit = (await safeAll(env, 'SELECT players, summary FROM runs WHERE room_code = ? AND match_id = ? ORDER BY id DESC LIMIT 1', rc, mid))[0];
        if (!hit) continue;
        const sm = JSON.parse(hit.summary || '{}') || {};
        const pl = JSON.parse(hit.players || '[]');
        runSummaries.set(key, {
          mode: String(sm.mode || ''), mapId: String(sm.mapId || ''), outcome: String(sm.outcome || ''),
          score: Number(sm.score) || 0, duration: Number(sm.duration) || 0,
          players: Array.isArray(pl) ? pl.slice(0, 8).map((p) => ({
            callsign: cleanCallsign(p?.callsign) || 'Pilot', kills: clampInt(p?.kills, 999), deaths: clampInt(p?.deaths, 999), escaped: !!p?.escaped,
          })) : [],
        });
      } catch { runSummaries.set(key, null); }
    }
    const reports = rows.map((r) => {
      const acct = accounts.get(String(r.target_sub || ''));
      const key = `${String(r.room_code || '')}|${Math.floor(Number(r.match_id) || 0)}`;
      return {
        ...r, target_account_name: acct?.name || '', target_suspended_until: Number(acct?.suspended_until) || 0,
        run_summary: runSummaries.get(key) || null,
      };
    });
    const suspensions = await safeAll(env, 'SELECT name, sub, suspended_until, suspend_reason FROM users WHERE suspended_until > ? ORDER BY suspended_until ASC LIMIT 50', now);
    const days = [];
    for (let i = 6; i >= 0; i--) days.push(utcDayKey(now - i * 86400000));
    const metrics = await safeAll(env, 'SELECT name, day, count FROM metrics WHERE day >= ? ORDER BY day ASC', days[0]);
    const totalsRows = await safeAll(env, 'SELECT name, SUM(count) AS total FROM metrics GROUP BY name');
    const totals = {};
    for (const row of totalsRows) totals[row.name] = Number(row.total) || 0;
    const funnel = buildFunnel(totals);
    const clientErrors = await safeAll(env, 'SELECT user_sub, kind, message, source, line, col, path, created_at FROM client_errors ORDER BY id DESC LIMIT 20');
    return htmlResponse(adminReportsHtml({ reports, status, counts, admin: user.sub, suspensions, metrics, days, funnel, clientErrors }));
  }

  const suspendMatch = path.match(/^\/admin\/users\/([^/]{1,200})\/suspend$/);
  if (suspendMatch && method === 'POST') {
    if (!sameOrigin(request, env)) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Bad origin.</p>', 403);
    const ct = (request.headers.get('Content-Type') || '').toLowerCase();
    if (!ct.startsWith('application/x-www-form-urlencoded')) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Form body required.</p>', 400);
    let text = '';
    try { text = await request.text(); } catch { /* treat as empty */ }
    if (text.length > 2048) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Bad request.</p>', 400);
    let sub = '';
    try { sub = decodeURIComponent(suspendMatch[1]); } catch { return htmlResponse('<!doctype html><meta charset="utf-8"><p>Bad request.</p>', 400); }
    if (!sub || sub.length > 200) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Bad request.</p>', 400);
    const form = new URLSearchParams(text);
    const rawHours = form.get('hours');
    const hours = rawHours === null || String(rawHours).trim() === '' ? NaN : Number(rawHours);
    if (!SUSPEND_HOURS.includes(hours)) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Unknown duration.</p>', 400);
    const reason = String(form.get('reason') || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 120);
    const target = await env.DB.prepare('SELECT sub FROM users WHERE sub = ?').bind(sub).first();
    if (!target) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Account not found.</p>', 404);
    const until = hours ? now + hours * 3600000 : 0;
    const upd = await env.DB.prepare('UPDATE users SET suspended_until = ?, suspend_reason = ? WHERE sub = ?')
      .bind(until, hours ? reason : '', sub).run();
    if (upd && upd.meta && upd.meta.changes === 0) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Account not found.</p>', 404);
    await env.DB.prepare('INSERT INTO account_actions (user_sub, admin_sub, action, reason, until, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(sub, user.sub, hours ? 'suspend' : 'unsuspend', reason, until, now).run();
    if (hours) {
      try {
        const rooms = (await env.DB.prepare('SELECT room_code FROM room_members WHERE user_sub = ?').bind(sub).all()).results || [];
        for (const row of rooms) {
          await env.DB.prepare('DELETE FROM room_members WHERE room_code = ? AND user_sub = ?').bind(row.room_code, sub).run();
          await reconcileHost(env, row.room_code, now);
          await safePublish(env, `room:${row.room_code}`, 'room', { type: 'member' });
        }
        await env.DB.prepare('DELETE FROM match_queue WHERE user_sub = ?').bind(sub).run();
        await env.DB.prepare('DELETE FROM room_invites WHERE from_sub = ? OR to_sub = ?').bind(sub, sub).run();
      } catch { /* cleanup is best effort */ }
    }
    await bumpMetric(env, hours ? 'suspensions' : 'suspension_lifts', now);
    return new Response(null, { status: 303, headers: { Location: '/admin/reports', 'Cache-Control': 'private, no-store' } });
  }

  const statusMatch = path.match(/^\/admin\/reports\/(\d{1,12})\/status$/);
  if (statusMatch && method === 'POST') {
    if (!sameOrigin(request, env)) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Bad origin.</p>', 403);
    const ct = (request.headers.get('Content-Type') || '').toLowerCase();
    if (!ct.startsWith('application/x-www-form-urlencoded')) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Form body required.</p>', 400);
    let text = '';
    try { text = await request.text(); } catch { /* treat as empty */ }
    if (text.length > 4096) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Bad request.</p>', 400);
    const form = new URLSearchParams(text);
    const status = cleanReportStatus(form.get('status'));
    if (!status) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Unknown status.</p>', 400);
    const noteRaw = form.get('note');
    const note = noteRaw === null ? null : cleanControl(noteRaw, 300);
    const reportId = Number(statusMatch[1]);
    const report = await env.DB.prepare('SELECT id, reporter_sub, status FROM reports WHERE id = ?').bind(reportId).first();
    const upd = await env.DB.prepare('UPDATE reports SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?')
      .bind(status, user.sub, now, reportId).run();
    if (!upd.meta || upd.meta.changes === 0) return htmlResponse('<!doctype html><meta charset="utf-8"><p>Report not found.</p>', 404);
    if (note !== null) {
      try { await env.DB.prepare('UPDATE reports SET admin_note = ? WHERE id = ?').bind(note, reportId).run(); } catch { /* note is optional */ }
    }
    if (report && report.reporter_sub && cleanReportStatus(report.status) !== status) {
      await sendPushToUser(env, report.reporter_sub, {
        title: 'Report update', body: `Your report was marked ${status}.`, url: '/', tag: `report-${reportId}`,
      }, ctx);
    }
    return new Response(null, { status: 303, headers: { Location: '/admin/reports', 'Cache-Control': 'private, no-store' } });
  }

  return htmlResponse('<!doctype html><meta charset="utf-8"><p>Not found.</p>', 404);
}

async function handleClientMetric(request, env, now) {
  if (!sameOrigin(request, env)) return fail('bad_origin', 403);
  const parsed = await readJson(request);
  if (parsed.error) return fail(parsed.error, 400);
  const event = String(parsed.value.event || '');
  if (!METRIC_EVENTS.has(event)) return fail('bad_request', 400);
  const ip = String(request.headers.get('CF-Connecting-IP') || 'local').slice(0, 64);
  let over = false;
  if (ip !== 'local') {
    try {
      const key = `ip:${ip}`;
      over = rateExceeded('metric', await rateCount(env, key, 'metric', now));
      if (!over) await rateRecord(env, key, 'metric', now);
    } catch { /* counts are best effort */ }
  }
  if (!over) await bumpMetric(env, event, now);
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Queue, room join, daily board and profile helpers
// ---------------------------------------------------------------------------
async function pruneQueue(env, now) {
  await env.DB.prepare('DELETE FROM match_queue WHERE seen_at < ?').bind(now - 60000).run();
}
async function activeRoomForUser(env, sub, now) {
  const row = await env.DB.prepare(
    `SELECT r.code, r.name, r.status FROM room_members m JOIN rooms r ON r.code = m.room_code
     WHERE m.user_sub = ? AND m.last_seen > ? AND r.status IN ('lobby', 'playing') ORDER BY m.joined_at DESC LIMIT 1`,
  ).bind(sub, now - MEMBER_STALE_MS).first();
  return row || null;
}
async function queuePartner(env, sub, now) {
  const row = await env.DB.prepare(
    `SELECT q.user_sub, q.callsign, q.joined_at FROM match_queue q
     WHERE q.user_sub != ? AND q.seen_at > ?
       AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_sub = ? AND b.blocked_sub = q.user_sub) OR (b.blocker_sub = q.user_sub AND b.blocked_sub = ?))
       AND q.claimed_by = ''
     ORDER BY q.joined_at ASC LIMIT 1`,
  ).bind(sub, now - 60000, sub, sub).first();
  return row || null;
}
async function createPublicRoom(env, hostSub, hostCallsign, guests, now, opts = {}) {
  let code = '';
  for (let i = 0; i < 12; i++) {
    const c = makeCode();
    const exists = await env.DB.prepare('SELECT 1 AS ok FROM rooms WHERE code = ?').bind(c).first();
    if (!exists) { code = c; break; }
  }
  if (!code) return '';
  const name = `${cleanRoomName(hostCallsign) || 'Pilot'}'s Run`;
  const seed = makeSeed();
  const taken = new Set();
  const hostName = uniqueCallsign(hostCallsign, taken);
  // Solo quick-play: keep three slots open and fill them with wingmen when the host launches.
  const solo = !!opts.solo;
  const maxPlayers = solo ? Math.min(MAX_PLAYERS, 1 + Math.max(0, Math.min(MAX_WINGMEN, QUEUE_SOLO_WINGMEN))) : MAX_PLAYERS;
  const botCount = solo ? cleanCoopBots(QUEUE_SOLO_WINGMEN) : 0;
  const fillBots = solo ? 1 : 0;
  const stmts = [
    env.DB.prepare('DELETE FROM match_replays WHERE room_code = ?').bind(code),
    env.DB.prepare('DELETE FROM result_confirmations WHERE room_code = ?').bind(code),
    env.DB.prepare(
      'INSERT INTO rooms (code, name, mode, difficulty, max_players, host_sub, status, seed, match_id, map, is_private, kill_limit, round_minutes, bot_count, fill_bots, relays, auto_start, auto_rematch, objective, boss, hazards, modifier, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(code, name, 'coop', 'pilot', maxPlayers, hostSub, 'lobby', seed, 0, 'abyss', 0, KILL_LIMIT, DEFAULT_ROUND_MINUTES, botCount, fillBots, 1, 0, 0, 'core', 1, 1, 'none', now, now),
    env.DB.prepare('INSERT INTO room_members (room_code, user_sub, callsign, joined_at, last_seen, team, ready) VALUES (?, ?, ?, ?, ?, 0, 0)')
      .bind(code, hostSub, hostName, now, now),
  ];
  (guests || []).forEach((g, i) => {
    stmts.push(env.DB.prepare('INSERT OR IGNORE INTO room_members (room_code, user_sub, callsign, joined_at, last_seen, team, ready) VALUES (?, ?, ?, ?, ?, 0, 0)')
      .bind(code, g.sub, uniqueCallsign(g.callsign, taken), now + 1 + i, now));
  });
  await env.DB.batch(stmts);
  return code;
}
async function joinRoomInternal(env, room, user, suppliedCallsign, now) {
  const code = room.code;
  if (room.status === 'finished') return { error: 'room_finished' };
  await pruneRoomMembers(env, code, now);
  const existing = await env.DB.prepare('SELECT * FROM room_members WHERE room_code = ? AND user_sub = ?').bind(code, user.sub).first();
  // Block checks also apply to current members, so a blocked pilot cannot rejoin or stay.
  if (await blockBetween(env, user.sub, room.host_sub)) return { error: 'cannot_join' };
  const clash = await env.DB.prepare(
    `SELECT 1 AS ok FROM room_members m JOIN blocks b
       ON (b.blocker_sub = ? AND b.blocked_sub = m.user_sub) OR (b.blocker_sub = m.user_sub AND b.blocked_sub = ?)
     WHERE m.room_code = ? AND m.user_sub != ? LIMIT 1`,
  ).bind(user.sub, user.sub, code, user.sub).first();
  if (clash) return { error: 'cannot_join' };
  if (!existing) {
    const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM room_members WHERE room_code = ?').bind(code).first();
    if ((countRow?.c || 0) >= room.max_players) return { error: 'room_full' };
  }
  const rows = (await env.DB.prepare('SELECT user_sub, callsign FROM room_members WHERE room_code = ?').bind(code).all()).results || [];
  const taken = new Set(rows.filter((r) => r.user_sub !== user.sub).map((r) => String(r.callsign || '').toLowerCase()));
  const callsign = uniqueCallsign(defaultCallsign(user, suppliedCallsign), taken);
  await leaveOtherRooms(env, user.sub, code);
  let team = existing ? (existing.team ? 1 : 0) : 0;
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
  await env.DB.prepare('DELETE FROM match_queue WHERE user_sub = ?').bind(user.sub).run();
  await upsertUser(env, user, now);
  await safePublish(env, `room:${code}`, 'room', { type: 'member' });
  return { ok: true };
}
async function dailyView(env, user, now) {
  const conf = dailyConfig(now);
  const rows = (await env.DB.prepare(
    'SELECT user_sub, callsign, score, duration, outcome, escaped, created_at FROM daily_runs WHERE day_key = ? ORDER BY score DESC, duration ASC, id ASC LIMIT 200',
  ).bind(conf.dayKey).all()).results || [];
  const seen = new Set();
  const top = [];
  let mine = null;
  for (const r of rows) {
    if (seen.has(r.user_sub)) continue;
    seen.add(r.user_sub);
    const entry = { name: r.callsign || 'Pilot', score: Number(r.score) || 0, duration: Number(r.duration) || 0, outcome: r.outcome, escaped: !!r.escaped, you: r.user_sub === user.sub };
    if (r.user_sub === user.sub) mine = entry;
    if (top.length < 10) top.push({ rank: top.length + 1, ...entry });
  }
  if (!mine) {
    // The pilot's own best run may sit below the top 200 rows on a busy day.
    const own = await env.DB.prepare('SELECT callsign, score, duration, outcome, escaped FROM daily_runs WHERE day_key = ? AND user_sub = ? ORDER BY score DESC, duration ASC, id ASC LIMIT 1').bind(conf.dayKey, user.sub).first();
    if (own) mine = { name: own.callsign || 'Pilot', score: Number(own.score) || 0, duration: Number(own.duration) || 0, outcome: own.outcome, escaped: !!own.escaped, you: true };
  }
  const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM daily_runs WHERE day_key = ? AND user_sub = ?').bind(conf.dayKey, user.sub).first();
  const runs = Number(countRow?.c) || 0;
  const past = [];
  try {
    const days = (await env.DB.prepare('SELECT day_key FROM daily_runs WHERE day_key < ? GROUP BY day_key ORDER BY day_key DESC LIMIT 5').bind(conf.dayKey).all()).results || [];
    for (const d of days) {
      const best = await env.DB.prepare('SELECT callsign, score, duration, outcome FROM daily_runs WHERE day_key = ? ORDER BY score DESC, duration ASC, id ASC LIMIT 1').bind(d.day_key).first();
      if (best) past.push({ dayKey: d.day_key, name: best.callsign || 'Pilot', score: Number(best.score) || 0, duration: Number(best.duration) || 0, outcome: best.outcome });
    }
  } catch { /* history is optional */ }
  let ghost = null;
  try {
    const ghostRow = await env.DB.prepare('SELECT user_sub, callsign, score, duration FROM daily_ghosts WHERE day_key = ?').bind(conf.dayKey).first();
    if (ghostRow) ghost = { callsign: ghostRow.callsign || 'Pilot', score: Number(ghostRow.score) || 0, duration: Number(ghostRow.duration) || 0, you: ghostRow.user_sub === user.sub };
  } catch { ghost = null; }
  return {
    dayKey: conf.dayKey, config: conf, endsAt: conf.endsAt, top,
    me: { played: runs > 0, runs, bestScore: mine?.score || 0, bestDuration: mine ? mine.duration : null, bestOutcome: mine?.outcome || '' },
    past, ghost,
  };
}

// ---------------------------------------------------------------------------
// Batch 2 helpers: parties, weekly runs, seed challenges, replays, client
// errors, share cards, Web Push (VAPID + RFC 8291 aes128gcm) and admin funnel
// ---------------------------------------------------------------------------
const SHARE_KINDS = ['match', 'daily', 'weekly', 'seed', 'offline'];
const MAP_NAMES = { abyss: 'Abyss Mine', arena: 'Arena', circuit: 'Circuit', trench: 'Trench', spire: 'Spire' };
// Full map names for the public watch page (share cards keep the shorter names above).
const WATCH_MAP_NAMES = { abyss: 'Abyss Mine', arena: 'Foundry Ring', circuit: 'Crossfire', trench: 'Glass Trench', spire: 'Cinder Spire' };
// Public watch rooms use an opaque id instead of the joinable room code.
async function watchRoomId(code, matchId) {
  const input = `${String(code || '')}:${Math.floor(Number(matchId) || 0)}`;
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    return [...new Uint8Array(digest)].slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    let a = 0x811c9dc5, b = 0x9e3779b9;
    for (let i = 0; i < input.length; i++) { a ^= input.charCodeAt(i); a = Math.imul(a, 0x01000193) >>> 0; }
    for (let i = input.length - 1; i >= 0; i--) { b ^= input.charCodeAt(i); b = Math.imul(b, 0x85ebca6b) >>> 0; }
    return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`.slice(0, 12);
  }
}
function randomToken(bytes = 16) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}
function makeLongCode(len = 6) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let s = '';
  for (let i = 0; i < len; i++) s += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return s;
}
function cleanControl(value, max) {
  return String(value === undefined || value === null ? '' : value).replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max);
}

// ----- Parties --------------------------------------------------------------
async function pruneParties(env, now) {
  try {
    await env.DB.prepare('DELETE FROM parties WHERE created_at < ?').bind(now - 6 * 60 * 60 * 1000).run();
    await env.DB.prepare('DELETE FROM party_members WHERE party_code NOT IN (SELECT code FROM parties)').run();
    await env.DB.prepare('DELETE FROM party_members WHERE user_sub IN (SELECT sub FROM users WHERE last_seen < ?)').bind(now - 15 * 60 * 1000).run();
    await env.DB.prepare('DELETE FROM parties WHERE code NOT IN (SELECT DISTINCT party_code FROM party_members)').run();
    await env.DB.prepare('UPDATE parties SET leader_sub = (SELECT m.user_sub FROM party_members m WHERE m.party_code = parties.code ORDER BY m.joined_at ASC, m.user_sub ASC LIMIT 1), room_code = \'\' WHERE NOT EXISTS (SELECT 1 FROM party_members m WHERE m.party_code = parties.code AND m.user_sub = parties.leader_sub)').run();
  } catch { /* party pruning is best effort */ }
}
async function partyView(env, code, user) {
  void user;
  const party = await env.DB.prepare('SELECT code, leader_sub, room_code, created_at FROM parties WHERE code = ?').bind(code).first();
  if (!party) return null;
  const rows = (await env.DB.prepare('SELECT user_sub, name, callsign, joined_at FROM party_members WHERE party_code = ? ORDER BY joined_at ASC, user_sub ASC').bind(code).all()).results || [];
  if (!rows.length) return null;
  return {
    code: party.code, leaderSub: party.leader_sub, roomCode: party.room_code || '', createdAt: party.created_at,
    members: rows.map((m) => ({ sub: m.user_sub, name: m.name || 'Pilot', callsign: m.callsign || 'Pilot', leader: m.user_sub === party.leader_sub })),
  };
}
async function partyCodeForUser(env, sub) {
  const row = await env.DB.prepare('SELECT p.code FROM parties p JOIN party_members m ON m.party_code = p.code WHERE m.user_sub = ? ORDER BY p.created_at DESC LIMIT 1').bind(sub).first();
  return row?.code || '';
}
async function leavePartyInternal(env, sub) {
  const rows = (await env.DB.prepare('SELECT p.code, p.leader_sub FROM parties p JOIN party_members m ON m.party_code = p.code WHERE m.user_sub = ?').bind(sub).all()).results || [];
  for (const p of rows) {
    await env.DB.prepare('DELETE FROM party_members WHERE party_code = ? AND user_sub = ?').bind(p.code, sub).run();
    const rest = (await env.DB.prepare('SELECT user_sub FROM party_members WHERE party_code = ? ORDER BY joined_at ASC, user_sub ASC').bind(p.code).all()).results || [];
    if (!rest.length) { await env.DB.prepare('DELETE FROM parties WHERE code = ?').bind(p.code).run(); continue; }
    if (p.leader_sub === sub) await env.DB.prepare("UPDATE parties SET leader_sub = ?, room_code = '' WHERE code = ?").bind(rest[0].user_sub, p.code).run();
  }
}

// ----- Weekly community mine and seed challenges ----------------------------
function weekKeyToMs(weekKey) {
  const m = /^(\d{4})-W(\d{2})$/.exec(String(weekKey || ''));
  if (!m) return 0;
  const year = Number(m[1]); const week = Number(m[2]);
  const jan4 = Date.UTC(year, 0, 4);
  const dow = new Date(jan4).getUTCDay() || 7;
  const week1Mon = jan4 - (dow - 1) * 86400000;
  return week1Mon + (week - 1) * 7 * 86400000 + 12 * 3600000;
}
async function weeklyView(env, user, now) {
  const conf = weeklyConfig(now);
  const rows = (await env.DB.prepare(
    'SELECT user_sub, name, score, duration, outcome, escaped, created_at FROM weekly_runs WHERE week_key = ? ORDER BY score DESC, duration ASC, id ASC LIMIT 200',
  ).bind(conf.weekKey).all()).results || [];
  rows.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0) || (Number(a.duration) || 0) - (Number(b.duration) || 0) || (Number(a.created_at) || 0) - (Number(b.created_at) || 0));
  const seen = new Set();
  const top = [];
  let mine = null;
  for (const r of rows) {
    if (seen.has(r.user_sub)) continue;
    seen.add(r.user_sub);
    const entry = { name: r.name || 'Pilot', score: Number(r.score) || 0, duration: Number(r.duration) || 0, outcome: r.outcome, escaped: !!r.escaped, you: !!user && r.user_sub === user.sub };
    if (user && r.user_sub === user.sub) mine = entry;
    if (top.length < 10) top.push({ rank: top.length + 1, ...entry });
  }
  let me = null;
  if (user) {
    if (!mine) {
      const own = await env.DB.prepare('SELECT name, score, duration, outcome, escaped FROM weekly_runs WHERE week_key = ? AND user_sub = ? ORDER BY score DESC, duration ASC, id ASC LIMIT 1').bind(conf.weekKey, user.sub).first();
      if (own) mine = { name: own.name || 'Pilot', score: Number(own.score) || 0, duration: Number(own.duration) || 0, outcome: own.outcome, escaped: !!own.escaped };
    }
    const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM weekly_runs WHERE week_key = ? AND user_sub = ?').bind(conf.weekKey, user.sub).first();
    const runs = Number(cnt?.c) || 0;
    me = { played: runs > 0, runs, bestScore: mine?.score || 0, bestDuration: mine ? mine.duration : null, bestOutcome: mine?.outcome || '' };
  }
  const past = [];
  try {
    const weeks = (await env.DB.prepare('SELECT DISTINCT week_key FROM weekly_runs WHERE week_key != ? ORDER BY week_key DESC LIMIT 7').bind(conf.weekKey).all()).results || [];
    for (const w of weeks) {
      const best = await env.DB.prepare('SELECT name, score FROM weekly_runs WHERE week_key = ? ORDER BY score DESC, duration ASC, id ASC LIMIT 1').bind(w.week_key).first();
      if (!best) continue;
      const cfg = weeklyConfig(weekKeyToMs(w.week_key) || now);
      past.push({ weekKey: w.week_key, mapId: cfg.mapId, difficulty: cfg.difficulty, modifier: cfg.modifier, winnerName: best.name || 'Pilot', winnerScore: Number(best.score) || 0 });
    }
  } catch { /* history is optional */ }
  return { config: conf, label: conf.label, startsAt: conf.startsAt, endsAt: conf.endsAt, top, me, past };
}
async function seedView(env, row, user) {
  const config = seedConfig(row, row.seed);
  const rows = (await env.DB.prepare(
    'SELECT user_sub, name, score, duration, outcome, escaped, created_at FROM seed_runs WHERE code = ? ORDER BY score DESC, duration ASC, id ASC LIMIT 200',
  ).bind(row.code).all()).results || [];
  rows.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0) || (Number(a.duration) || 0) - (Number(b.duration) || 0) || (Number(a.created_at) || 0) - (Number(b.created_at) || 0));
  const seen = new Set();
  const top = [];
  let mine = null;
  for (const r of rows) {
    if (seen.has(r.user_sub)) continue;
    seen.add(r.user_sub);
    const entry = { name: r.name || 'Pilot', score: Number(r.score) || 0, duration: Number(r.duration) || 0, outcome: r.outcome, escaped: !!r.escaped, you: !!user && r.user_sub === user.sub };
    if (user && r.user_sub === user.sub) mine = entry;
    if (top.length < 10) top.push({ rank: top.length + 1, ...entry });
  }
  let me = null;
  if (user) {
    if (!mine) {
      const own = await env.DB.prepare('SELECT score, duration, outcome FROM seed_runs WHERE code = ? AND user_sub = ? ORDER BY score DESC, duration ASC, id ASC LIMIT 1').bind(row.code, user.sub).first();
      if (own) mine = { score: Number(own.score) || 0, duration: Number(own.duration) || 0, outcome: own.outcome };
    }
    const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM seed_runs WHERE code = ? AND user_sub = ?').bind(row.code, user.sub).first();
    const runs = Number(cnt?.c) || 0;
    me = { played: runs > 0, runs, bestScore: mine?.score || 0, bestDuration: mine ? mine.duration : null, bestOutcome: mine?.outcome || '' };
  }
  return { code: row.code, title: row.title, creatorName: row.creator_name || 'Pilot', createdAt: row.created_at, plays: Number(row.plays) || 0, config, top, me };
}
async function boardRank(env, table, col, value, sub) {
  // Same ordering as the board views: best run per pilot by score, then duration, then first entry.
  const rows = (await env.DB.prepare(`SELECT user_sub, score, duration, id FROM ${table} WHERE ${col} = ? ORDER BY score DESC, duration ASC, id ASC`).bind(value).all()).results || [];
  const seen = new Set();
  let rank = 0;
  for (const r of rows) {
    if (seen.has(r.user_sub)) continue;
    seen.add(r.user_sub);
    rank++;
    if (r.user_sub === sub) return rank;
  }
  return rank + 1;
}
async function boardBest(env, table, col, value, sub) {
  const row = await env.DB.prepare(`SELECT score, duration, outcome FROM ${table} WHERE ${col} = ? AND user_sub = ? ORDER BY score DESC, duration ASC, id ASC LIMIT 1`).bind(value, sub).first();
  return row ? { score: Number(row.score) || 0, duration: Number(row.duration) || 0, outcome: row.outcome } : { score: 0, duration: 0, outcome: '' };
}

// ----- Admin funnel ---------------------------------------------------------
const FUNNEL_GROUPS = [
  { group: 'Pilots', steps: ['active_pilots', 'rooms_created', 'rooms_started', 'rooms_finished'] },
  { group: 'Daily', steps: ['daily_started', 'daily_finished'] },
  { group: 'Weekly', steps: ['weekly_started', 'weekly_finished'] },
  { group: 'Seeds', steps: ['seed_created', 'seed_started', 'seed_finished'] },
  { group: 'Offline', steps: ['offline_launch', 'offline_finish'] },
  { group: 'Party', steps: ['party_created', 'party_queued'] },
];
const FUNNEL_COUNTERS = ['push_sent', 'coop_tutorial_done', 'replay_saved', 'share_created'];
function buildFunnel(totals = {}) {
  const get = (name) => Math.max(0, Number(totals[name]) || 0);
  const rows = [];
  for (const g of FUNNEL_GROUPS) {
    const first = get(g.steps[0]);
    for (const name of g.steps) {
      const count = get(name);
      rows.push({ group: g.group, name, label: METRIC_LABELS[name] || name, count, pct: first > 0 ? Math.round((count / first) * 100) : 0 });
    }
  }
  for (const name of FUNNEL_COUNTERS) rows.push({ group: 'Counters', name, label: METRIC_LABELS[name] || name, count: get(name), pct: 0 });
  return rows;
}

// ----- Web Push: base64url, VAPID (ES256) and RFC 8291 aes128gcm ------------
export function base64UrlEncode(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function base64UrlDecode(str) {
  const s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export async function generateVapidKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey: base64UrlEncode(pub), privateJwk };
}
export async function vapidAuthHeader(endpoint, publicKey, privateJwk, now = Date.now()) {
  const aud = new URL(endpoint).origin;
  const enc = new TextEncoder();
  const header = base64UrlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = base64UrlEncode(enc.encode(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'mailto:admin@deep-descent.local' })));
  const signingInput = `${header}.${payload}`;
  const jwk = typeof privateJwk === 'string' ? JSON.parse(privateJwk) : privateJwk;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: { name: 'SHA-256' } }, key, enc.encode(signingInput)));
  return `vapid t=${signingInput}.${base64UrlEncode(sig)}, k=${publicKey}`;
}
function concatBytes(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}
async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}
const pushKeyCache = new WeakMap();
export async function derivePushKeys(ecdhSecret, authSecret, uaPublic, asPublic, salt) {
  const bytes = (v) => (typeof v === 'string' ? base64UrlDecode(v) : new Uint8Array(v));
  const ecdh = bytes(ecdhSecret), auth = bytes(authSecret), ua = bytes(uaPublic), as = bytes(asPublic), sa = bytes(salt);
  const enc = new TextEncoder();
  const keyInfo = concatBytes(enc.encode('WebPush: info'), Uint8Array.of(0), ua, as);
  const prkKey = await hmacSha256(auth, ecdh);
  const ikm = (await hmacSha256(prkKey, concatBytes(keyInfo, Uint8Array.of(1)))).slice(0, 32);
  const prk = await hmacSha256(sa, ikm);
  const cek = (await hmacSha256(prk, concatBytes(enc.encode('Content-Encoding: aes128gcm'), Uint8Array.of(0, 1)))).slice(0, 16);
  const nonce = (await hmacSha256(prk, concatBytes(enc.encode('Content-Encoding: nonce'), Uint8Array.of(0, 1)))).slice(0, 12);
  return { ikm, prk, cek, nonce };
}
// Deterministic variant (test vectors): pass the sender private JWK, public key and salt.
export async function encryptPushPayloadWith(plaintext, { uaPublic, authSecret, asPrivateJwk, asPublic, salt }) {
  const enc = new TextEncoder();
  const plain = typeof plaintext === 'string' ? enc.encode(plaintext) : new Uint8Array(plaintext);
  const ua = typeof uaPublic === 'string' ? base64UrlDecode(uaPublic) : new Uint8Array(uaPublic);
  const auth = typeof authSecret === 'string' ? base64UrlDecode(authSecret) : new Uint8Array(authSecret);
  const asPub = typeof asPublic === 'string' ? base64UrlDecode(asPublic) : new Uint8Array(asPublic);
  const saltBytes = typeof salt === 'string' ? base64UrlDecode(salt) : new Uint8Array(salt);
  let jwk = asPrivateJwk;
  if (typeof jwk === 'string') jwk = { kty: 'EC', crv: 'P-256', x: base64UrlEncode(asPub.slice(1, 33)), y: base64UrlEncode(asPub.slice(33, 65)), d: jwk, ext: false };
  const priv = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, priv, 256));
  const { cek, nonce } = await derivePushKeys(ecdh, auth, ua, asPub, saltBytes);
  const header = new Uint8Array(86);
  header.set(saltBytes, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = 65;
  header.set(asPub, 21);
  const padded = concatBytes(plain, Uint8Array.of(2));
  const aes = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aes, padded));
  return concatBytes(header, ct);
}
export async function encryptPushPayload(plaintext, p256dhB64, authB64) {
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const jwk = await crypto.subtle.exportKey('jwk', eph.privateKey);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return encryptPushPayloadWith(plaintext, { uaPublic: p256dhB64, authSecret: authB64, asPrivateJwk: jwk, asPublic, salt });
}
async function getPushKeys(env) {
  if (pushKeyCache.has(env.DB)) return pushKeyCache.get(env.DB);
  let stored = null;
  try {
    const row = await env.DB.prepare('SELECT public_key, private_jwk FROM push_config WHERE id = 1').first();
    if (row?.public_key && row?.private_jwk) stored = { publicKey: row.public_key, privateJwk: JSON.parse(row.private_jwk) };
  } catch { stored = null; }
  if (!stored) {
    const keys = await generateVapidKeys();
    try {
      await env.DB.prepare('INSERT INTO push_config (id, public_key, private_jwk, created_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
        .bind(keys.publicKey, JSON.stringify(keys.privateJwk), Date.now()).run();
      const row = await env.DB.prepare('SELECT public_key, private_jwk FROM push_config WHERE id = 1').first();
      stored = row?.public_key && row?.private_jwk ? { publicKey: row.public_key, privateJwk: JSON.parse(row.private_jwk) } : keys;
    } catch { stored = keys; }
  }
  pushKeyCache.set(env.DB, stored);
  return stored;
}
async function sendPushTo(env, subRow, payload, ctx) {
  void ctx;
  try {
    const keys = await getPushKeys(env);
    const body = await encryptPushPayload(JSON.stringify(payload), subRow.p256dh, subRow.auth);
    const auth = await vapidAuthHeader(subRow.endpoint, keys.publicKey, keys.privateJwk);
    const res = await fetch(subRow.endpoint, {
      method: 'POST',
      headers: {
        Authorization: auth, 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', TTL: '86400', Urgency: 'normal',
      },
      body,
    });
    if (res.status === 404 || res.status === 410) {
      try { await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(subRow.endpoint).run(); } catch { /* ignore */ }
      return false;
    }
    if (res.ok) { await bumpMetric(env, 'push_sent', Date.now()); return true; }
    return false;
  } catch { return false; }
}
async function sendPushToUser(env, userSub, payload, ctx = null) {
  const run = (async () => {
    try {
      const rows = (await env.DB.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_sub = ? ORDER BY created_at DESC, id DESC LIMIT 5').bind(userSub).all()).results || [];
      let sent = 0;
      for (const row of rows) if (await sendPushTo(env, row, payload, ctx)) sent++;
      return sent;
    } catch { return 0; }
  })();
  if (ctx && typeof ctx.waitUntil === 'function') {
    try { ctx.waitUntil(run); return 0; } catch { /* fall through and await */ }
  }
  return run;
}

// ----- Client errors --------------------------------------------------------
async function handleClientError(request, env, user, now) {
  if (!sameOrigin(request, env)) return fail('forbidden', 403);
  const parsed = await readJson(request, 12288);
  if (parsed.error) return fail('bad_request', 400);
  const b = parsed.value;
  const message = cleanControl(b.message, 300);
  if (!message) return fail('bad_request', 400);
  const ip = String(request.headers.get('CF-Connecting-IP') || String(request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() || 'local').slice(0, 64);
  try {
    const ipKey = `ip:${ip}`;
    if (rateExceeded('client_error', await rateCount(env, ipKey, 'client_error', now))) return fail('rate_limited', 429);
    if (user && rateExceeded('client_error', await rateCount(env, user.sub, 'client_error', now))) return fail('rate_limited', 429);
    await rateRecord(env, ipKey, 'client_error', now);
    if (user) await rateRecord(env, user.sub, 'client_error', now);
  } catch { /* rate checks are best effort */ }
  const kind = cleanControl(b.kind, 20) || 'error';
  const source = cleanControl(b.source, 200);
  const path = cleanControl(b.path, 120);
  const stack = String(b.stack === undefined || b.stack === null ? '' : b.stack).slice(0, 800);
  const line = clampInt(b.line, 1000000);
  const col = clampInt(b.col, 1000000);
  try {
    await env.DB.prepare('INSERT INTO client_errors (user_sub, kind, message, source, line, col, path, stack, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(user?.sub || '', kind, message, source, line, col, path, stack, ip, now).run();
    await env.DB.prepare('DELETE FROM client_errors WHERE created_at < ?').bind(now - 14 * 24 * 60 * 60 * 1000).run();
  } catch { /* error logging is best effort */ }
  return json({ ok: true });
}

// ----- Share cards and public /s/:code page ---------------------------------
function shareKindLabel(kind) {
  return ({ match: 'Match result', daily: 'Mine of the Day run', weekly: 'Weekly mine run', seed: 'Seed challenge', offline: 'Offline run' })[kind] || 'Run';
}
function shareOutcomeLabel(outcome) {
  return outcome === 'complete' ? 'Mission complete' : outcome === 'failed' ? 'Run failed' : outcome === 'anarchy' ? 'Anarchy match' : 'Run';
}
function shareDurationText(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function sharePageHtml({ title, heading, desc, rows, seedCode, code, origin, notFound = false, beat = null }) {
  const url = `${origin}/s/${escapeHtml(code || '')}`;
  const beatHtml = beat && beat.href ? `<p><a class="play" href="${escapeHtml(beat.href)}">${escapeHtml(beat.label || 'Play now')}</a></p>` : '';
  const meta = notFound ? '<meta name="robots" content="noindex">' : `
<meta name="description" content="${escapeHtml(desc)}">
<meta property="og:title" content="${escapeHtml(heading)}">
<meta property="og:description" content="${escapeHtml(desc)}">
<meta property="og:type" content="website">
<meta property="og:url" content="${url}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${escapeHtml(heading)}">
<meta name="twitter:description" content="${escapeHtml(desc)}">`;
  const rowsHtml = rows?.length
    ? `<table>${rows.map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`).join('')}</table>`
    : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>${meta}`
    + '<style>body{margin:0;background:#050a12;color:#d7e6f2;font:16px/1.5 system-ui,sans-serif}main{max-width:560px;margin:0 auto;padding:32px 20px}.kicker{color:#42f5e6;font-size:12px;letter-spacing:.15em}h1{font-size:26px;margin:8px 0 12px}.desc{color:#9fc3da}table{width:100%;border-collapse:collapse;margin:18px 0}th,td{text-align:left;padding:8px;border-bottom:1px solid #16283a}th{color:#7fa3bd;font-weight:600;width:38%}.code{font-size:20px;letter-spacing:.12em;color:#42f5e6}.play{display:inline-block;margin-top:12px;padding:12px 20px;background:#42f5e6;color:#050a12;text-decoration:none;border-radius:6px;font-weight:700}.fine{color:#7fa3bd;font-size:12px}</style></head>'
    + `<body><main><p class="kicker">DEEP DESCENT // SHARED</p><h1>${escapeHtml(heading)}</h1><p class="desc">${escapeHtml(desc)}</p>${beatHtml}${rowsHtml}`
    + (seedCode ? `<p class="code">SEED CODE: ${escapeHtml(seedCode)}</p><p>Open Deep Descent, open Share a seed, and enter this code.</p>` : '')
    + '<p><a class="play" href="/">Play Deep Descent</a></p><p class="fine">Free browser co-op mine run. No download.</p></main></body></html>';
}
async function handleSharePage(request, env, url) {
  const origin = String(env.APP_ORIGIN || url.origin).replace(/\/+$/, '');
  const fallbackTitle = 'Deep Descent';
  const notFound = (code = '') => htmlResponse(sharePageHtml({
    title: `Share link not found — ${fallbackTitle}`, heading: 'Share link not found',
    desc: 'This share link is missing or has expired. Open Deep Descent to play a run and make a new link.',
    rows: [], seedCode: '', code, origin, notFound: true,
  }), 404, { 'Cache-Control': 'no-store' });
  if (request.method !== 'GET' && request.method !== 'HEAD') return htmlResponse('<!doctype html><meta charset="utf-8"><p>Method not allowed.</p>', 405);
  const m = url.pathname.match(/^\/s\/([A-Za-z0-9]{6})$/);
  if (!m) return notFound();
  const code = m[1].toUpperCase();
  let row = null;
  try {
    await ensureSchema(env);
    row = await env.DB.prepare('SELECT code, kind, payload, created_at FROM share_cards WHERE code = ?').bind(code).first();
  } catch { row = null; }
  if (!row) return notFound(code);
  let p = {};
  try { p = JSON.parse(row.payload || '{}') || {}; } catch { p = {}; }
  const kind = SHARE_KINDS.includes(row.kind) ? row.kind : 'offline';
  const who = p.name || 'A pilot';
  const mapName = MAP_NAMES[p.mapId] || 'Mine';
  const modeLabel = p.mode === 'coop' ? 'Mine Run' : p.mode === 'survival' ? 'Survival' : p.mode === 'raid' ? 'Leviathan Raid' : p.mode === 'team' ? 'Team Anarchy' : p.mode === 'anarchy' ? 'Anarchy' : '';
  let heading, desc, rows = [], seedCode = '';
  if (kind === 'seed') {
    seedCode = String(p.code || '');
    heading = `${who} shared a seed challenge`;
    desc = `${mapName} · ${p.difficulty || 'pilot'} · ${p.objective || 'core'} objective${p.modifier && p.modifier !== 'none' ? ` · ${p.modifier}` : ''}${seedCode ? ` · code ${seedCode}` : ''}. Can you beat it?`;
    rows = [['Creator', who], ['Map', mapName], ['Difficulty', p.difficulty || 'pilot'], ['Objective', p.objective || 'core'], ['Modifier', p.modifier || 'none'], ['Seed', String(Number(p.seed) || 0)], ['Seed code', seedCode || '—']];
  } else {
    heading = `${who} shared a ${shareKindLabel(kind).toLowerCase()}`;
    desc = `${shareOutcomeLabel(p.outcome)}${modeLabel ? ` · ${modeLabel}` : ''} · ${mapName} · ${Number(p.score) || 0} pts · ${shareDurationText(p.duration)}`;
    rows = [['Pilot', who], ['Kind', shareKindLabel(kind)], ['Outcome', shareOutcomeLabel(p.outcome)]];
    if (modeLabel) rows.push(['Mode', modeLabel]);
    rows.push(['Map', mapName], ['Difficulty', p.difficulty || 'pilot']);
    if (p.modifier && p.modifier !== 'none') rows.push(['Modifier', p.modifier]);
    rows.push(['Score', `${Number(p.score) || 0} pts`], ['Duration', shareDurationText(p.duration)]);
    if (Array.isArray(p.callsigns) && p.callsigns.length) rows.push(['Crew', p.callsigns.join(', ')]);
    if (p.detail) rows.push(['Detail', p.detail]);
  }
  // One-click path from a shared result into the same (or today's) mine.
  let beat = null;
  if (kind === 'seed' && /^[A-Z0-9]{6}$/.test(String(p.code || ''))) {
    beat = { href: `/?seed=${String(p.code)}`, label: 'Play this exact mine' };
  } else if (kind === 'daily') {
    beat = { href: '/?daily=1', label: "Play today's mine" };
  } else if (kind === 'weekly') {
    beat = { href: '/?weekly=1', label: "Play this week's mine" };
  } else if (kind === 'offline') {
    const q = new URLSearchParams();
    const mode = ['coop', 'anarchy', 'team', 'survival', 'raid'].includes(p.mode) ? p.mode : 'coop';
    q.set('play', '1');
    q.set('mode', mode);
    if (MAP_IDS.has(p.mapId)) q.set('map', p.mapId);
    if (['cadet', 'pilot', 'ace'].includes(p.difficulty)) q.set('diff', p.difficulty);
    const mod = normalizeModifier(p.modifier, mode);
    if (mod !== 'none') q.set('mod', mod);
    if (mode === 'coop' && OBJECTIVE_IDS.includes(p.objective)) q.set('objective', p.objective);
    const seedN = cleanSeed(p.seed);
    if (seedN > 0) q.set('seed', String(seedN));
    beat = { href: `/?${q.toString()}`, label: 'Play this mine' };
  } else if (kind === 'match') {
    beat = { href: '/?play=1', label: 'Play a run now' };
  }
  const title = `${heading} — Deep Descent`;
  return htmlResponse(sharePageHtml({ title, heading, desc, rows, seedCode, code, origin, beat }), 200, { 'Cache-Control': 'public, max-age=300' });
}

async function handleApi(request, env, user, ctx = null) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const now = Date.now();

  if (path === '/api/health' && method === 'GET') return json({ ok: true });

  if (path === '/api/session' && method === 'GET') {
    if (!user) return json({ user: null });
    // Count each pilot once per UTC day, not once per page load.
    const dayKey = new Date(now).toISOString().slice(0, 10);
    let firstToday = true;
    try {
      const ins = await env.DB.prepare('INSERT OR IGNORE INTO active_pilot_days (user_sub, day, created_at) VALUES (?, ?, ?)').bind(user.sub, dayKey, now).run();
      if (ins && ins.meta && typeof ins.meta.changes === 'number') firstToday = ins.meta.changes > 0;
    } catch { /* count anyway if the table is unavailable */ }
    if (firstToday) await bumpMetric(env, 'active_pilots', now);
    return json({ user: { sub: user.sub, name: user.name || null, email: user.email || null, picture: user.picture || null, dev: !!user.dev } });
  }

  if (path === '/api/metrics' && method === 'POST') return handleClientMetric(request, env, now);
  if (path === '/api/client-errors' && method === 'POST') return handleClientError(request, env, user, now);

  // ----- Public reads (no sign-in): live stats, live watch feed, community digest, community raid -----
  if (path === '/api/public/stats' && method === 'GET') {
    let online = 0;
    try {
      const row = await env.DB.prepare(
        `SELECT COUNT(*) AS c FROM (
           SELECT user_sub FROM room_members WHERE last_seen > ?
           UNION
           SELECT user_sub FROM match_queue WHERE seen_at > ?
           UNION
           SELECT sub AS user_sub FROM users WHERE last_seen > ?
         )`,
      ).bind(now - ONLINE_PILOT_MS, now - 60000, now - ONLINE_PILOT_MS).first();
      online = Math.max(0, Math.floor(Number(row?.c) || 0));
    } catch { online = 0; }
    let openRooms = 0, playing = 0;
    try {
      const row = await env.DB.prepare("SELECT SUM(CASE WHEN status = 'lobby' THEN 1 ELSE 0 END) AS lobby, SUM(CASE WHEN status = 'playing' THEN 1 ELSE 0 END) AS playing FROM rooms WHERE is_private = 0").first();
      openRooms = Math.max(0, Math.floor(Number(row?.lobby) || 0));
      playing = Math.max(0, Math.floor(Number(row?.playing) || 0));
    } catch { openRooms = 0; playing = 0; }
    const mn = mineNightRange(now);
    const ch = chaosConfig(now);
    return json({
      online, openRooms, playing,
      mineNight: { ...mn, xpMult: MINE_NIGHT_XP_MULT, skin: MINE_NIGHT_SKIN },
      chaos: { id: ch.id, weekKey: ch.weekKey, modifier: ch.modifier, name: ch.name, desc: ch.desc, mapId: ch.mapId, startsAt: ch.startsAt, endsAt: ch.endsAt },
    });
  }

  if (path === '/api/watch' && method === 'GET') {
    let rooms = [];
    try {
      const rows = (await env.DB.prepare("SELECT code, name, mode, map, difficulty, match_id, kill_limit, round_minutes, match_state, updated_at FROM rooms WHERE status = 'playing' AND is_private = 0 ORDER BY updated_at DESC LIMIT 6").all()).results || [];
      const clampNumWatch = (v, max = 5000) => { const n = Number(v); return Number.isFinite(n) ? Math.max(-max, Math.min(max, n)) : 0; };
      for (const row of rows) {
        let packed = null;
        try { packed = JSON.parse(row.match_state || ''); } catch { packed = null; }
        const state = packed && packed.state && typeof packed.state === 'object' && !Array.isArray(packed.state) ? packed.state : null;
        const savedAt = Number(packed?.savedAt) || 0;
        if (!state || !savedAt || now - savedAt > 300000) continue;
        const players = (Array.isArray(state.pl) ? state.pl : []).slice(0, 8).map((p) => {
          const a = Array.isArray(p) ? p : [];
          return {
            name: String(a[0] ?? 'Pilot').slice(0, 16),
            team: Number(a[1]) === 1 ? 1 : 0,
            score: Math.max(0, Math.floor(clampNumWatch(a[2], 10000000))),
            kills: Math.max(0, Math.floor(clampNumWatch(a[3], 999))),
            deaths: Math.max(0, Math.floor(clampNumWatch(a[4], 999))),
            x: clampNumWatch(a[5], 1000), z: clampNumWatch(a[6], 1000),
          };
        });
        const cells = (Array.isArray(state.cells) ? state.cells : []).slice(0, 48).map((c) => {
          if (!Array.isArray(c)) return null;
          return [clampNumWatch(c[0], 1000), clampNumWatch(c[1], 1000), Math.max(0, clampNumWatch(c[2], 2000)), Math.max(0, clampNumWatch(c[3], 2000))];
        }).filter(Boolean);
        const mapId = MAP_IDS.has(row.map) ? row.map : 'abyss';
        const matchId = Math.floor(Number(packed.matchId ?? row.match_id) || 0);
        rooms.push({
          id: await watchRoomId(row.code, matchId), name: String(row.name || 'Mine').slice(0, 28), mode: String(row.mode || 'coop'),
          mapId, mapName: WATCH_MAP_NAMES[mapId] || WATCH_MAP_NAMES.abyss, difficulty: String(row.difficulty || 'pilot'),
          matchId, savedAt, ageMs: Math.max(0, now - savedAt),
          elapsed: Math.max(0, Math.round(clampNumWatch(state.elapsed, 7200))),
          killLimit: Math.max(0, Math.floor(clampNumWatch(state.killLimit ?? row.kill_limit, 999))),
          roundMinutes: Math.max(0, Math.floor(clampNumWatch(state.roundMinutes ?? row.round_minutes, 999))),
          roundRemaining: Math.max(0, Math.round(clampNumWatch(state.roundRemaining, 7200))),
          teams: row.mode === 'team', reactorHp: state.reactorHp === undefined ? null : Math.round(clampNumWatch(state.reactorHp, 1000000)),
          players, cells,
        });
      }
    } catch { rooms = []; }
    return json({ rooms, updatedAt: now });
  }

  if (path === '/api/community-raid' && method === 'GET') {
    try {
      return json(await communityRaidView(env, user, now));
    } catch {
      return json({
        week: weeklyRange(now).key, bossName: COMMUNITY_RAID.bossName, hp: COMMUNITY_RAID.maxHp, maxHp: COMMUNITY_RAID.maxHp,
        pct: 0, defeated: false, top: [], me: null, reward: communityRaidReward(),
      });
    }
  }

  if (path === '/api/community/digest' && method === 'GET') {
    const dc = dailyConfig(now), wc = weeklyConfig(now), mn = mineNightRange(now), ch = chaosConfig(now);
    const topByPilot = (rows, nameKey) => {
      const seen = new Set();
      const top = [];
      for (const r of rows || []) {
        const key = String(r.user_sub ?? r[nameKey] ?? '');
        if (seen.has(key)) continue;
        seen.add(key);
        top.push({
          name: String(r[nameKey] || 'Pilot').slice(0, 16), score: Math.max(0, Math.floor(Number(r.score) || 0)),
          duration: Math.max(0, Math.floor(Number(r.duration) || 0)), outcome: String(r.outcome || '').slice(0, 16),
        });
        if (top.length >= 5) break;
      }
      return top;
    };
    let dailyTop = [], weeklyTop = [];
    try {
      const rows = (await env.DB.prepare('SELECT user_sub, callsign, score, duration, outcome FROM daily_runs WHERE day_key = ? ORDER BY score DESC, duration ASC LIMIT 50').bind(dc.dayKey).all()).results || [];
      dailyTop = topByPilot(rows, 'callsign');
    } catch { dailyTop = []; }
    try {
      const rows = (await env.DB.prepare('SELECT user_sub, name, score, duration, outcome FROM weekly_runs WHERE week_key = ? ORDER BY score DESC, duration ASC LIMIT 50').bind(wc.weekKey).all()).results || [];
      weeklyTop = topByPilot(rows, 'name');
    } catch { weeklyTop = []; }
    return json({
      site: env.APP_ORIGIN || '', now, mineNight: mn,
      chaos: { id: ch.id, weekKey: ch.weekKey, modifier: ch.modifier, name: ch.name, desc: ch.desc, mapId: ch.mapId },
      daily: { dayKey: dc.dayKey, mapId: dc.mapId, difficulty: dc.difficulty, objective: dc.objective, modifier: dc.modifier, seed: dc.seed, top: dailyTop },
      weekly: { weekKey: wc.weekKey, label: wc.label, mapId: wc.mapId, difficulty: wc.difficulty, objective: wc.objective, modifier: wc.modifier, seed: wc.seed, top: weeklyTop },
    });
  }

  if (path === '/api/cron/mine-night' && method === 'POST') {
    const secret = String(env.CRON_SECRET || '');
    if (!secret) return fail('cron_disabled', 503);
    if (String(request.headers.get('Authorization') || '') !== `Bearer ${secret}`) return fail('forbidden', 403);
    if (!mineNightReminderDue(now)) return json({ ok: true, sent: 0, skipped: 'not_window' });
    const weekKey = utcWeekKey(mineNightRange(now).nextStart);
    let subs = [];
    try { subs = ((await env.DB.prepare('SELECT DISTINCT user_sub FROM push_subscriptions').all()).results || []).map((r) => String(r.user_sub || '')).filter(Boolean); } catch { subs = []; }
    let sent = 0, notifications = 0;
    for (const sub of subs) {
      try {
        const done = await env.DB.prepare('SELECT 1 AS ok FROM push_reminders WHERE kind = ? AND week_key = ? AND user_sub = ?').bind('mine_night', weekKey, sub).first();
        if (done) continue;
        const n = Number(await sendPushToUser(env, sub, { title: 'Mine Night starts soon', body: 'Mine Night begins in about 30 minutes. Play the weekly mine for double XP and the Mine Night skin.', url: '/', tag: 'mine_night' }, null)) || 0;
        // Only mark the pilot as reminded when a push really went out, so a failed send is retried.
        if (n > 0) {
          await env.DB.prepare('INSERT OR IGNORE INTO push_reminders (kind, week_key, user_sub, created_at) VALUES (?, ?, ?, ?)').bind('mine_night', weekKey, sub, now).run();
          sent++;
          notifications += n;
        }
      } catch { /* keep going for other pilots */ }
    }
    if (sent) await bumpMetric(env, 'mine_night_reminders', now, sent);
    return json({ ok: true, sent, notifications, weekKey });
  }

  if (path === '/admin/reports' || path.startsWith('/admin/reports/') || path.startsWith('/admin/users/')) {
    return handleAdminReports(request, env, user, url, path, method, now, ctx);
  }

  if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);

  if (!user) return fail('sign_in_required', 401);

  if (method !== 'GET' && !sameOrigin(request, env)) return fail('bad_origin', 403);

  if (path === '/api/me' && method === 'GET') {
    await upsertUser(env, user, now);
    const row = await env.DB.prepare('SELECT * FROM users WHERE sub = ?').bind(user.sub).first();
    const stats = row || { name: cleanCallsign(user.name) || 'Pilot', missions: 0, escapes: 0, best_score: 0, kills: 0, deaths: 0 };
    const grants = await cosmeticGrants(env, user.sub);
    const profile = row ? profileFromRow(row, grants) : profileFromRow({}, grants);
    return json({ user: { sub: user.sub, name: user.name || null, picture: user.picture || null }, stats, profile });
  }

  if (path === '/api/me/loadout' && method === 'POST') {
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    await upsertUser(env, user, now);
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const row = await env.DB.prepare('SELECT xp FROM users WHERE sub = ?').bind(user.sub).first();
    const level = levelFromXp(row?.xp || 0);
    const grants = await cosmeticGrants(env, user.sub);
    const pick = resolveSelection(parsed.value, level, grants);
    await env.DB.prepare('UPDATE users SET skin = ?, trail = ?, badge = ?, decal = ?, ship_class = ?, loadout = ?, last_seen = ? WHERE sub = ?')
      .bind(pick.skin, pick.trail, pick.badge, pick.decal, pick.shipClass, pick.loadout, now, user.sub).run();
    return json({ profile: await userProfile(env, user.sub) });
  }

  if (path === '/api/me/import-offline' && method === 'POST') {
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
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
    if (importFlag(parsed.value.mineNightSkin)) {
      try {
        await env.DB.prepare('INSERT OR IGNORE INTO cosmetic_grants (user_sub, item_id, created_at) VALUES (?, ?, ?)').bind(user.sub, MINE_NIGHT_SKIN, now).run();
      } catch { /* skin grant is best effort */ }
    }
    await bumpMetric(env, 'offline_imported', now);
    return json({ ok: true, xpGained: xp, imported: count, profile: await userProfile(env, user.sub) });
  }

  if (path === '/api/me/profile' && method === 'GET') {
    await upsertUser(env, user, now);
    const row = await env.DB.prepare('SELECT * FROM users WHERE sub = ?').bind(user.sub).first();
    const grants = await cosmeticGrants(env, user.sub);
    const prof = row ? profileFromRow(row, grants) : profileFromRow({}, grants);
    const totalsRow = (await env.DB.prepare(
      `SELECT COUNT(*) AS missions, COALESCE(SUM(escaped),0) AS escapes, COALESCE(SUM(won),0) AS wins,
         COALESCE(SUM(kills),0) AS kills, COALESCE(SUM(deaths),0) AS deaths,
         COALESCE(MAX(score),0) AS best_score, COALESCE(SUM(duration),0) AS play_time
       FROM run_participants WHERE user_sub = ?`,
    ).bind(user.sub).first()) || {};
    const mapRes = await env.DB.prepare(
      `SELECT map_id, COUNT(*) AS runs, COALESCE(MAX(score),0) AS best_score, COALESCE(SUM(escaped),0) AS escapes,
         COALESCE(SUM(won),0) AS wins, MIN(CASE WHEN mode = 'coop' AND outcome = 'complete' THEN duration END) AS best_time
       FROM run_participants WHERE user_sub = ? GROUP BY map_id ORDER BY runs DESC, map_id ASC`,
    ).bind(user.sub).all();
    const modeRes = await env.DB.prepare(
      'SELECT mode, COUNT(*) AS runs, COALESCE(SUM(won),0) AS wins, COALESCE(MAX(score),0) AS best_score FROM run_participants WHERE user_sub = ? GROUP BY mode',
    ).bind(user.sub).all();
    const recentRes = await env.DB.prepare(
      'SELECT mode, map_id, outcome, score, kills, deaths, duration, escaped, won, created_at FROM run_participants WHERE user_sub = ? ORDER BY created_at DESC, id DESC LIMIT 20',
    ).bind(user.sub).all();
    const missions = Number(totalsRow.missions) || 0;
    const wins = Number(totalsRow.wins) || 0;
    const escapes = Number(totalsRow.escapes) || 0;
    return json({
      pilot: {
        sub: user.sub, name: row?.name || cleanCallsign(user.name) || 'Pilot', level: prof.level, title: prof.title,
        xp: prof.xp, shipClass: prof.shipClass, loadout: prof.loadout, joinedAt: row?.created_at || now,
      },
      totals: {
        missions, escapes, wins,
        kills: Number(totalsRow.kills) || 0, deaths: Number(totalsRow.deaths) || 0,
        bestScore: Number(totalsRow.best_score) || 0, playTime: Number(totalsRow.play_time) || 0,
        winRate: missions ? Math.round((wins / missions) * 100) : 0,
        escapeRate: missions ? Math.round((escapes / missions) * 100) : 0,
      },
      perMap: (mapRes.results || []).map((m) => ({
        mapId: m.map_id, runs: Number(m.runs) || 0, bestScore: Number(m.best_score) || 0,
        bestTime: m.best_time ?? null, escapes: Number(m.escapes) || 0, wins: Number(m.wins) || 0,
      })),
      byMode: (modeRes.results || []).map((m) => ({
        mode: m.mode, runs: Number(m.runs) || 0, wins: Number(m.wins) || 0, bestScore: Number(m.best_score) || 0,
      })),
      recent: (recentRes.results || []).map((r) => ({
        at: r.created_at, mode: r.mode, mapId: r.map_id, outcome: r.outcome, score: Number(r.score) || 0,
        kills: Number(r.kills) || 0, deaths: Number(r.deaths) || 0, duration: Number(r.duration) || 0,
        escaped: !!r.escaped, won: !!r.won,
      })),
    });
  }

  if (path === '/api/blocks' && method === 'GET') {
    await upsertUser(env, user, now);
    return json({ blocked: await blockList(env, user.sub) });
  }

  if (path === '/api/blocks' && method === 'POST') {
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    await upsertUser(env, user, now);
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const b = parsed.value;
    let targetSub = '', targetName = '';
    if (b.sub !== undefined && b.sub !== null && b.sub !== '') {
      targetSub = String(b.sub).slice(0, 200);
      if (targetSub === user.sub) return fail('bad_request', 400);
      const u = await env.DB.prepare('SELECT sub, name FROM users WHERE sub = ?').bind(targetSub).first();
      if (!u) return fail('pilot_not_found', 404);
      targetName = u.name || 'Pilot';
    } else {
      const code = cleanCode(b.room);
      const callsign = cleanCallsign(b.target);
      if (!code || !callsign) return fail('bad_request', 400);
      const members = await env.DB.prepare('SELECT user_sub, callsign FROM room_members WHERE room_code = ?').bind(code).all();
      const memberRows = members.results || [];
      if (memberRows.some((m) => m.user_sub === user.sub && String(m.callsign || '').toLowerCase() === callsign.toLowerCase())) return fail('bad_request', 400);
      const hit = memberRows.find((m) => m.user_sub !== user.sub && String(m.callsign || '').toLowerCase() === callsign.toLowerCase());
      if (!hit) return fail('pilot_not_found', 404);
      targetSub = hit.user_sub;
      targetName = hit.callsign || callsign;
    }
    const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM blocks WHERE blocker_sub = ?').bind(user.sub).first();
    if ((Number(countRow?.c) || 0) >= 100) return fail('rate_limited', 429);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO blocks (blocker_sub, blocked_sub, blocked_name, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(blocker_sub, blocked_sub) DO UPDATE SET blocked_name = excluded.blocked_name")
        .bind(user.sub, targetSub, cleanCallsign(targetName) || 'Pilot', now),
      env.DB.prepare('DELETE FROM friendships WHERE (requester_sub = ? AND addressee_sub = ?) OR (requester_sub = ? AND addressee_sub = ?)')
        .bind(user.sub, targetSub, targetSub, user.sub),
      env.DB.prepare('DELETE FROM room_invites WHERE (from_sub = ? AND to_sub = ?) OR (from_sub = ? AND to_sub = ?)')
        .bind(user.sub, targetSub, targetSub, user.sub),
    ]);
    // A pilot blocked by a host is removed from that host's lobby rooms right away.
    try {
      const hosted = await safeAll(env,
        'SELECT r.code FROM rooms r JOIN room_members m ON m.room_code = r.code WHERE r.host_sub = ? AND m.user_sub = ? AND r.status != ?',
        user.sub, targetSub, 'playing');
      for (const row of hosted) {
        await env.DB.prepare('DELETE FROM room_members WHERE room_code = ? AND user_sub = ?').bind(row.code, targetSub).run();
        await reconcileHost(env, row.code, now);
        await safePublish(env, `room:${row.code}`, 'room', { type: 'member' });
      }
    } catch { /* block itself is saved */ }
    return json({ ok: true, blocked: await blockList(env, user.sub) });
  }

  if (path === '/api/blocks/remove' && method === 'POST') {
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const sub = String(parsed.value.sub || '').slice(0, 200);
    if (!sub) return fail('bad_request', 400);
    await env.DB.prepare('DELETE FROM blocks WHERE blocker_sub = ? AND blocked_sub = ?').bind(user.sub, sub).run();
    return json({ ok: true, blocked: await blockList(env, user.sub) });
  }

  if (path === '/api/daily' && method === 'GET') {
    await upsertUser(env, user, now);
    return json(await dailyView(env, user, now));
  }

  if (path === '/api/daily/start' && method === 'POST') {
    await upsertUser(env, user, now);
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    const conf = dailyConfig(now);
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const token = [...bytes].map((x) => x.toString(16).padStart(2, '0')).join('');
    await env.DB.prepare(
      'INSERT INTO daily_starts (user_sub, day_key, started_at, token) VALUES (?, ?, ?, ?) ON CONFLICT(user_sub) DO UPDATE SET day_key = excluded.day_key, started_at = excluded.started_at, token = excluded.token',
    ).bind(user.sub, conf.dayKey, now, token).run();
    await bumpMetric(env, 'daily_started', now);
    let ghost = null;
    try {
      const ghostRow = await env.DB.prepare('SELECT callsign, score, duration, samples FROM daily_ghosts WHERE day_key = ?').bind(conf.dayKey).first();
      if (ghostRow) {
        let samples = null;
        try { samples = normalizeGhostSamples(JSON.parse(ghostRow.samples || 'null')); } catch { samples = null; }
        if (samples) ghost = { callsign: ghostRow.callsign || 'Pilot', score: Number(ghostRow.score) || 0, duration: Number(ghostRow.duration) || 0, samples };
      }
    } catch { ghost = null; }
    return json({ dayKey: conf.dayKey, config: conf, token, startedAt: now, serverNow: now, endsAt: conf.endsAt, ghost });
  }

  if (path === '/api/daily/finish' && method === 'POST') {
    await upsertUser(env, user, now);
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const b = parsed.value;
    // Validate the optional ghost path before the start-token claim so a bad ghost cannot burn the run.
    let ghostSamples = null;
    if (b.ghost !== undefined) {
      ghostSamples = normalizeGhostSamples(b.ghost);
      if (!ghostSamples) return fail('bad_request', 400);
    }
    const conf = dailyConfig(now);
    const startRow = await env.DB.prepare('SELECT * FROM daily_starts WHERE user_sub = ?').bind(user.sub).first();
    if (!startRow || startRow.day_key !== conf.dayKey || String(startRow.token || '') !== String(b.token || '')) return fail('daily_expired', 409);
    const attempts = await env.DB.prepare('SELECT COUNT(*) AS c FROM daily_runs WHERE day_key = ? AND user_sub = ?').bind(conf.dayKey, user.sub).first();
    if ((Number(attempts?.c) || 0) >= 30) return fail('rate_limited', 429);
    const outcome = b.outcome === 'complete' ? 'complete' : b.outcome === 'failed' ? 'failed' : '';
    if (!outcome) return fail('bad_request', 400);
    const score = clampInt(b.score, 10000000);
    const kills = clampInt(b.kills, 999);
    const deaths = clampInt(b.deaths, 999);
    const duration = clampInt(b.duration, 7200);
    const escaped = outcome === 'complete' && (b.escaped === true || b.escaped === 1 || b.escaped === '1');
    const elapsedSec = Math.max(0, (now - (Number(startRow.started_at) || now)) / 1000);
    const callsign = defaultCallsign(user, b.callsign);
    const check = validateRunResult(
      { mode: 'coop', outcome, duration, players: [{ pid: 'daily', callsign, kills, deaths, score, escaped }] },
      { elapsedSec, killLimit: 0, roundMinutes: 0 },
    );
    if (!check.ok) return json({ error: 'invalid_result', reason: check.reason || 'rejected' }, 422);
    // The delete is the atomic claim: a replayed or parallel finish with the same token loses here.
    const claim = await env.DB.prepare('DELETE FROM daily_starts WHERE user_sub = ? AND token = ?').bind(user.sub, startRow.token).run();
    if (!claim?.meta?.changes) return fail('daily_expired', 409);
    const player = { callsign, pid: 'daily', team: 0, score, kills, deaths, escaped: escaped ? 1 : 0, won: escaped ? 1 : 0 };
    const summary = {
      matchId: 0, mode: 'coop', mapId: conf.mapId, difficulty: conf.difficulty, seed: conf.seed, outcome,
      objective: conf.objective, boss: true, hazards: true, modifier: conf.modifier, daily: true, dayKey: conf.dayKey,
      detail: outcome === 'complete' ? 'DAILY' : '', winner: '', winnerTeam: -1, killLimit: 0,
      escapedPid: escaped ? 'daily' : '', duration, score, players: [player], finishedAt: now,
    };
    await env.DB.prepare('INSERT INTO daily_runs (day_key, user_sub, callsign, score, kills, deaths, duration, outcome, escaped, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(conf.dayKey, user.sub, callsign, score, kills, deaths, duration, outcome, escaped ? 1 : 0, now).run();
    if (ghostSamples) {
      // Keep only the best run of the day as the ghost to beat.
      try {
        await env.DB.prepare(
          `INSERT INTO daily_ghosts (day_key, user_sub, callsign, score, duration, samples, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(day_key) DO UPDATE SET user_sub = excluded.user_sub, callsign = excluded.callsign, score = excluded.score,
             duration = excluded.duration, samples = excluded.samples, updated_at = excluded.updated_at
           WHERE excluded.score > daily_ghosts.score OR (excluded.score = daily_ghosts.score AND excluded.duration < daily_ghosts.duration)`,
        ).bind(conf.dayKey, user.sub, callsign, score, duration, JSON.stringify(ghostSamples), now).run();
      } catch { /* the ghost is optional */ }
    }
    const beforeRow = await env.DB.prepare('SELECT xp FROM users WHERE sub = ?').bind(user.sub).first();
    const beforeLevel = levelFromXp(beforeRow?.xp || 0);
    const beforeGrants = await cosmeticGrants(env, user.sub);
    const nightActive = mineNightActive(now);
    const baseGained = runXp({ mode: 'coop', difficulty: conf.difficulty, outcome, score, kills, escaped, won: escaped, duration });
    const gained = nightActive ? mineNightXp(baseGained, now) : baseGained;
    const inserted = await env.DB.prepare(
      'INSERT INTO runs (room_code, match_id, seed, mode, difficulty, outcome, score, duration, players, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind('DAILY', 0, conf.seed, 'coop', conf.difficulty, outcome, score, duration, JSON.stringify([player]), JSON.stringify(summary), now).run();
    const runId = inserted?.meta?.last_row_id || 0;
    const code6 = await friendCodeFor(user.sub);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO run_participants (run_id, user_sub, callsign, mode, map_id, outcome, score, kills, deaths, escaped, won, duration, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(runId, user.sub, callsign, 'coop', conf.mapId, outcome, score, kills, deaths, escaped ? 1 : 0, escaped ? 1 : 0, duration, now),
      env.DB.prepare(
        `INSERT INTO users (sub, name, created_at, last_seen, missions, escapes, best_score, kills, deaths, xp, friend_code) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(sub) DO UPDATE SET missions = missions + 1, escapes = escapes + excluded.escapes,
           best_score = MAX(best_score, excluded.best_score), kills = kills + excluded.kills,
           deaths = deaths + excluded.deaths, xp = xp + excluded.xp, last_seen = excluded.last_seen`,
      ).bind(user.sub, callsign, now, now, escaped ? 1 : 0, score, kills, deaths, gained, code6),
      ...(nightActive ? [env.DB.prepare('INSERT OR IGNORE INTO cosmetic_grants (user_sub, item_id, created_at) VALUES (?, ?, ?)').bind(user.sub, MINE_NIGHT_SKIN, now)] : []),
    ]);
    const grantedSkin = nightActive && !beforeGrants.includes(MINE_NIGHT_SKIN);
    const grantsAfter = grantedSkin ? [...beforeGrants, MINE_NIGHT_SKIN] : beforeGrants;
    const meRow = await env.DB.prepare('SELECT * FROM users WHERE sub = ?').bind(user.sub).first();
    const profile = meRow ? profileFromRow(meRow, grantsAfter) : null;
    const unlocks = profile ? newUnlocks(beforeLevel, profile.level) : [];
    if (grantedSkin) unlocks.push(mineNightUnlock());
    await bumpMetric(env, 'daily_finished', now);
    return json({ ok: true, xpGained: gained, profile, unlocks, summary, daily: await dailyView(env, user, now) });
  }

  if (path === '/api/queue/join' && method === 'POST') {
    await upsertUser(env, user, now);
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const callsign = defaultCallsign(user, parsed.value.callsign);
    if (rateExceeded('queue_join', await rateCount(env, user.sub, 'queue_join', now))) return fail('rate_limited', 429);
    await rateRecord(env, user.sub, 'queue_join', now);
    await bumpMetric(env, 'queue_joined', now);
    await pruneQueue(env, now);
    const current = await activeRoomForUser(env, user.sub, now);
    if (current) {
      await env.DB.prepare('DELETE FROM match_queue WHERE user_sub = ?').bind(user.sub).run();
      return json({ room: await roomView(env, current.code, user), joined: true });
    }
    const openRooms = (await listRooms(env, user)).filter((r) => !r.mine);
    // Quick-play finds a Mine Run crew; do not drop a pilot into a Survival or Raid lobby.
    const pick = pickOpenRoom(openRooms.filter((r) => r.mode !== 'survival' && r.mode !== 'raid'));
    if (pick) {
      const roomRow = await env.DB.prepare('SELECT * FROM rooms WHERE code = ?').bind(pick.code).first();
      if (roomRow) {
        const joined = await joinRoomInternal(env, roomRow, user, callsign, now);
        if (joined.ok) return json({ room: await roomView(env, pick.code, user), joined: true });
      }
    }
    const mine = await env.DB.prepare('SELECT joined_at, claimed_by FROM match_queue WHERE user_sub = ?').bind(user.sub).first();
    const joinedAt = Number(mine?.joined_at) || now;
    if (mine?.claimed_by) {
      const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM match_queue WHERE seen_at > ?').bind(now - 60000).first();
      return json({ waiting: true, since: joinedAt, count: Math.max(1, Number(countRow?.c) || 1) });
    }
    const partner = await queuePartner(env, user.sub, now);
    if (partner) {
      // Claim the partner with one atomic write (and require our own row to be unclaimed),
      // so two pilots polling together can never open two rooms for the same pair.
      const claim = await env.DB.prepare("UPDATE match_queue SET claimed_by = ? WHERE user_sub = ? AND claimed_by = '' AND seen_at > ? AND NOT EXISTS (SELECT 1 FROM match_queue me WHERE me.user_sub = ? AND me.claimed_by != '')")
        .bind(user.sub, partner.user_sub, now - 60000, user.sub).run();
      if (claim?.meta?.changes) {
        const partnerFirst = Number(partner.joined_at) <= joinedAt;
        const hostSub = partnerFirst ? partner.user_sub : user.sub;
        const hostName = partnerFirst ? partner.callsign : callsign;
        const guest = partnerFirst ? { sub: user.sub, callsign } : { sub: partner.user_sub, callsign: partner.callsign };
        await leaveOtherRooms(env, user.sub, '____');
        await leaveOtherRooms(env, partner.user_sub, '____');
        const code = await createPublicRoom(env, hostSub, hostName, [guest], now);
        if (!code) return fail('room_exists', 503);
        await env.DB.prepare('DELETE FROM match_queue WHERE user_sub IN (?, ?)').bind(user.sub, partner.user_sub).run();
        await bumpMetric(env, 'rooms_created', now);
        await safePublish(env, `room:${code}`, 'room', { type: 'member' });
        return json({ room: await roomView(env, code, user), opened: true, matched: true });
      }
    }
    await env.DB.prepare(
      'INSERT INTO match_queue (user_sub, callsign, joined_at, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_sub) DO UPDATE SET callsign = excluded.callsign, seen_at = excluded.seen_at',
    ).bind(user.sub, callsign, joinedAt, now).run();
    const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM match_queue WHERE seen_at > ?').bind(now - 60000).first();
    return json({ waiting: true, since: joinedAt, count: Math.max(1, Number(countRow?.c) || 1) });
  }

  if (path === '/api/queue' && method === 'GET') {
    await pruneQueue(env, now);
    const mine = await env.DB.prepare('SELECT user_sub, callsign, joined_at, claimed_by FROM match_queue WHERE user_sub = ?').bind(user.sub).first();
    if (!mine) {
      const r = await activeRoomForUser(env, user.sub, now);
      if (r) return json({ room: await roomView(env, r.code, user) });
      return json({ waiting: false });
    }
    const holding = await activeRoomForUser(env, user.sub, now);
    if (holding) {
      await env.DB.prepare('DELETE FROM match_queue WHERE user_sub = ?').bind(user.sub).run();
      return json({ room: await roomView(env, holding.code, user), joined: true });
    }
    await env.DB.prepare('UPDATE match_queue SET seen_at = ? WHERE user_sub = ?').bind(now, user.sub).run();
    const joinedAt = Number(mine.joined_at) || now;
    const callsign = mine.callsign || defaultCallsign(user, '');
    let partner = null;
    if (!mine.claimed_by) partner = await queuePartner(env, user.sub, now);
    let claimed = null;
    if (partner) {
      const claim = await env.DB.prepare("UPDATE match_queue SET claimed_by = ? WHERE user_sub = ? AND claimed_by = '' AND seen_at > ? AND NOT EXISTS (SELECT 1 FROM match_queue me WHERE me.user_sub = ? AND me.claimed_by != '')")
        .bind(user.sub, partner.user_sub, now - 60000, user.sub).run();
      if (claim?.meta?.changes) claimed = partner;
    }
    if ((claimed || !partner) && (claimed || now - joinedAt >= QUEUE_SOLO_MS)) {
      let hostSub = user.sub, hostName = callsign, guests = [];
      const subs = [user.sub];
      if (claimed) {
        subs.push(claimed.user_sub);
        if (Number(claimed.joined_at) <= joinedAt) {
          hostSub = claimed.user_sub; hostName = claimed.callsign;
          guests = [{ sub: user.sub, callsign }];
        } else {
          guests = [{ sub: claimed.user_sub, callsign: claimed.callsign }];
        }
        await leaveOtherRooms(env, claimed.user_sub, '____');
      }
      await leaveOtherRooms(env, user.sub, '____');
      // No partner after the wait: open a solo-ready room that fills with wingmen on launch.
      const solo = !claimed;
      const code = await createPublicRoom(env, hostSub, hostName, guests, now, solo ? { solo: true } : {});
      if (!code) return fail('room_exists', 503);
      await env.DB.prepare(`DELETE FROM match_queue WHERE user_sub IN (${subs.map(() => '?').join(',')})`).bind(...subs).run();
      await bumpMetric(env, 'rooms_created', now);
      await safePublish(env, `room:${code}`, 'room', { type: 'member' });
      return json({ room: await roomView(env, code, user), opened: true, matched: !!claimed, ...(solo ? { solo: true } : {}) });
    }
    const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM match_queue WHERE seen_at > ?').bind(now - 60000).first();
    return json({ waiting: true, since: joinedAt, count: Math.max(1, Number(countRow?.c) || 1) });
  }

  if (path === '/api/queue/leave' && method === 'POST') {
    await env.DB.prepare('DELETE FROM match_queue WHERE user_sub = ?').bind(user.sub).run();
    return json({ ok: true });
  }

  if (path === '/api/social' && method === 'GET') {
    await upsertUser(env, user, now);
    return json(await socialView(env, user, now));
  }

  if (path === '/api/social/request' && method === 'POST') {
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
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
    if (await blockBetween(env, user.sub, target.sub)) return fail('friend_not_found', 404);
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
    await sendPushToUser(env, target.sub, { title: 'New crew request', body: `${cleanCallsign(user.name) || 'A pilot'} wants to be your crew.`, url: '/', tag: 'friend' }, ctx);
    return json({ ok: true, status: 'pending' });
  }

  if (path === '/api/social/respond' && method === 'POST') {
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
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
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const sub = String(parsed.value.sub || '').slice(0, 200);
    await env.DB.prepare('DELETE FROM friendships WHERE (requester_sub = ? AND addressee_sub = ?) OR (requester_sub = ? AND addressee_sub = ?)')
      .bind(user.sub, sub, sub, user.sub).run();
    return json({ ok: true });
  }

  if (path === '/api/social/invite' && method === 'POST') {
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const sub = String(parsed.value.sub || '').slice(0, 200);
    if (!sub || sub === user.sub) return fail('bad_request', 400);
    const friend = await env.DB.prepare("SELECT id FROM friendships WHERE status = 'accepted' AND ((requester_sub = ? AND addressee_sub = ?) OR (requester_sub = ? AND addressee_sub = ?))")
      .bind(user.sub, sub, sub, user.sub).first();
    if (!friend) return fail('not_friends', 403);
    if (await blockBetween(env, user.sub, sub)) return fail('not_friends', 403);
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
    await sendPushToUser(env, sub, { title: 'Room invite', body: `${defaultCallsign(user, '')} invited you to room ${mine.room_code}.`, url: '/', tag: `invite-${mine.room_code}` }, ctx);
    return json({ ok: true });
  }

  if (path === '/api/social/invite/respond' && method === 'POST') {
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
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

  if (path === '/api/reports/mine' && method === 'GET') {
    const rows = await safeAll(env, 'SELECT id, target_name, reason, room_code, status, admin_note, created_at, reviewed_at FROM reports WHERE reporter_sub = ? ORDER BY id DESC LIMIT 10', user.sub);
    return json({ reports: rows.map((r) => {
      const st = cleanReportStatus(r.status) || 'new';
      return {
        id: r.id, targetName: r.target_name, reason: r.reason, roomCode: r.room_code || '', status: st,
        note: st !== 'new' ? String(r.admin_note || '').slice(0, 300) : '', createdAt: r.created_at, reviewedAt: r.reviewed_at || null,
      };
    }) });
  }

  // ----- Parties -----------------------------------------------------------
  if (path === '/api/party' && method === 'GET') {
    await upsertUser(env, user, now);
    await pruneParties(env, now);
    const code = await partyCodeForUser(env, user.sub);
    return json({ party: code ? await partyView(env, code, user) : null });
  }

  if (path === '/api/party/create' && method === 'POST') {
    await upsertUser(env, user, now);
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    if (await throttle(env, user.sub, 'party_create', now)) return fail('rate_limited', 429);
    await leavePartyInternal(env, user.sub);
    let code = '';
    for (let i = 0; i < 12; i++) {
      const c = makeLongCode(6);
      const exists = await env.DB.prepare('SELECT 1 AS ok FROM parties WHERE code = ?').bind(c).first();
      if (!exists) { code = c; break; }
    }
    if (!code) return fail('party_exists', 503);
    const callsign = defaultCallsign(user, '');
    const name = cleanCallsign(user.name) || 'Pilot';
    await env.DB.batch([
      env.DB.prepare('INSERT INTO parties (code, leader_sub, room_code, created_at) VALUES (?, ?, ?, ?)').bind(code, user.sub, '', now),
      env.DB.prepare('INSERT INTO party_members (party_code, user_sub, name, callsign, joined_at) VALUES (?, ?, ?, ?, ?)').bind(code, user.sub, name, callsign, now),
    ]);
    await bumpMetric(env, 'party_created', now);
    return json({ party: await partyView(env, code, user) });
  }

  if (path === '/api/party/join' && method === 'POST') {
    await upsertUser(env, user, now);
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const code = String(parsed.value.code || '').trim().toUpperCase();
    if (!PARTY_CODE_RE.test(code)) return fail('bad_request', 400);
    if (await throttle(env, user.sub, 'party_join', now)) return fail('rate_limited', 429);
    const party = await env.DB.prepare('SELECT code, leader_sub FROM parties WHERE code = ?').bind(code).first();
    if (!party) return fail('party_not_found', 404);
    const existing = await env.DB.prepare('SELECT 1 AS ok FROM party_members WHERE party_code = ? AND user_sub = ?').bind(code, user.sub).first();
    if (!existing) {
      const others = (await env.DB.prepare('SELECT user_sub FROM party_members WHERE party_code = ?').bind(code).all()).results || [];
      for (const o of others) {
        if (o.user_sub !== user.sub && await blockBetween(env, user.sub, o.user_sub)) return fail('party_not_found', 404);
      }
      const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM party_members WHERE party_code = ?').bind(code).first();
      if ((Number(countRow?.c) || 0) >= PARTY_MAX) return fail('party_full', 409);
      await leavePartyInternal(env, user.sub);
      const callsign = defaultCallsign(user, '');
      const name = cleanCallsign(user.name) || 'Pilot';
      await env.DB.prepare('INSERT INTO party_members (party_code, user_sub, name, callsign, joined_at) VALUES (?, ?, ?, ?, ?)').bind(code, user.sub, name, callsign, now).run();
      await bumpMetric(env, 'party_joined', now);
    }
    return json({ party: await partyView(env, code, user) });
  }

  if (path === '/api/party/leave' && method === 'POST') {
    await leavePartyInternal(env, user.sub);
    return json({ party: null });
  }

  if (path === '/api/party/kick' && method === 'POST') {
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const sub = String(parsed.value.sub || '').slice(0, 200);
    const code = await partyCodeForUser(env, user.sub);
    if (!code) return fail('not_in_party', 404);
    const party = await env.DB.prepare('SELECT leader_sub FROM parties WHERE code = ?').bind(code).first();
    if (!party || party.leader_sub !== user.sub) return fail('not_leader', 403);
    if (!sub || sub === user.sub) return fail('not_in_party', 404);
    const target = await env.DB.prepare('SELECT 1 AS ok FROM party_members WHERE party_code = ? AND user_sub = ?').bind(code, sub).first();
    if (!target) return fail('not_in_party', 404);
    await env.DB.prepare('DELETE FROM party_members WHERE party_code = ? AND user_sub = ?').bind(code, sub).run();
    return json({ party: await partyView(env, code, user) });
  }

  if (path === '/api/party/queue' && method === 'POST') {
    await upsertUser(env, user, now);
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    const pcode = await partyCodeForUser(env, user.sub);
    if (!pcode) return fail('not_in_party', 404);
    const party = await env.DB.prepare('SELECT code, leader_sub, room_code FROM parties WHERE code = ?').bind(pcode).first();
    if (!party || party.leader_sub !== user.sub) return fail('not_leader', 403);
    const members = (await env.DB.prepare('SELECT user_sub, name, callsign FROM party_members WHERE party_code = ? ORDER BY joined_at ASC, user_sub ASC').bind(pcode).all()).results || [];
    if (!members.length) return fail('not_in_party', 404);
    let code = '';
    if (party.room_code) {
      const existing = await env.DB.prepare("SELECT code FROM rooms WHERE code = ? AND status = 'lobby' AND updated_at > ?").bind(party.room_code, now - ROOM_KEEP_MS).first();
      if (existing) code = existing.code;
    }
    if (code) return json({ room: await roomView(env, code, user) });
    // Do not pull a party member out of a match that is still running.
    for (const m of members) {
      const playing = await env.DB.prepare("SELECT 1 AS ok FROM room_members rm JOIN rooms r ON r.code = rm.room_code WHERE rm.user_sub = ? AND r.status = 'playing' LIMIT 1").bind(m.user_sub).first();
      if (playing) return fail('party_busy', 409);
    }
    await cleanOldRooms(env, now);
    for (const m of members) await leaveOtherRooms(env, m.user_sub, '____');
    for (let i = 0; i < 12; i++) {
      const c = makeCode();
      const exists = await env.DB.prepare('SELECT 1 AS ok FROM rooms WHERE code = ?').bind(c).first();
      if (!exists) { code = c; break; }
    }
    if (!code) return fail('room_exists', 503);
    const leader = members.find((m) => m.user_sub === user.sub) || members[0];
    const leaderName = cleanCallsign(leader?.callsign) || cleanCallsign(user.name) || 'Pilot';
    const roomName = cleanRoomName(`${leaderName}'s Party`) || `${leaderName}'s Party`;
    const seed = makeSeed();
    const stmts = [
      env.DB.prepare('INSERT INTO rooms (code, name, mode, difficulty, max_players, host_sub, status, seed, match_id, map, is_private, kill_limit, round_minutes, bot_count, fill_bots, relays, auto_start, auto_rematch, objective, boss, hazards, modifier, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(code, roomName, 'coop', 'pilot', MAX_PLAYERS, user.sub, 'lobby', seed, 0, 'abyss', 0, KILL_LIMIT, DEFAULT_ROUND_MINUTES, 0, 0, 1, 0, 0, 'core', 1, 1, 'none', now, now),
      ...members.map((m, i) => env.DB.prepare('INSERT OR IGNORE INTO room_members (room_code, user_sub, callsign, joined_at, last_seen, team, ready) VALUES (?, ?, ?, ?, ?, 0, 0)')
        .bind(code, m.user_sub, cleanCallsign(m.callsign) || 'Pilot', now + i, now)),
      env.DB.prepare('UPDATE parties SET room_code = ? WHERE code = ?').bind(code, pcode),
    ];
    await env.DB.batch(stmts);
    const memberSubs = members.map((m) => m.user_sub);
    try {
      await env.DB.prepare(`DELETE FROM match_queue WHERE user_sub IN (${memberSubs.map(() => '?').join(',')})`).bind(...memberSubs).run();
    } catch { /* queue cleanup is optional */ }
    await bumpMetric(env, 'rooms_created', now);
    await bumpMetric(env, 'party_queued', now);
    await safePublish(env, `room:${code}`, 'room', { type: 'member' });
    for (const m of members) {
      if (m.user_sub === user.sub) continue;
      await sendPushToUser(env, m.user_sub, { title: 'Party ready', body: `Your party has a room. Code ${code}.`, url: '/', tag: `party-${code}` }, ctx);
    }
    return json({ room: await roomView(env, code, user) });
  }

  // ----- Weekly community mine ---------------------------------------------
  if (path === '/api/weekly' && method === 'GET') {
    await upsertUser(env, user, now);
    return json(await weeklyView(env, user, now));
  }

  if (path === '/api/weekly/start' && method === 'POST') {
    await upsertUser(env, user, now);
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    if (await throttle(env, user.sub, 'weekly_start', now)) return fail('rate_limited', 429);
    const conf = weeklyConfig(now);
    const token = randomToken();
    await env.DB.prepare('INSERT INTO weekly_starts (user_sub, week_key, token, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_sub) DO UPDATE SET week_key = excluded.week_key, token = excluded.token, created_at = excluded.created_at')
      .bind(user.sub, conf.weekKey, token, now).run();
    await bumpMetric(env, 'weekly_started', now);
    return json({ token, weekKey: conf.weekKey, config: conf, startedAt: now, serverNow: now, endsAt: conf.endsAt });
  }

  if (path === '/api/weekly/finish' && method === 'POST') {
    await upsertUser(env, user, now);
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const b = parsed.value;
    const conf = weeklyConfig(now);
    const startRow = await env.DB.prepare('SELECT * FROM weekly_starts WHERE user_sub = ?').bind(user.sub).first();
    if (!startRow || startRow.week_key !== conf.weekKey || String(startRow.token || '') !== String(b.token || '')) return fail('weekly_expired', 409);
    const attempts = await env.DB.prepare('SELECT COUNT(*) AS c FROM weekly_runs WHERE week_key = ? AND user_sub = ?').bind(conf.weekKey, user.sub).first();
    if ((Number(attempts?.c) || 0) >= 30) return fail('rate_limited', 429);
    const outcome = b.outcome === 'complete' ? 'complete' : b.outcome === 'failed' ? 'failed' : '';
    if (!outcome) return fail('bad_request', 400);
    const score = clampInt(b.score, 10000000);
    const kills = clampInt(b.kills, 999);
    const deaths = clampInt(b.deaths, 999);
    const duration = clampInt(b.duration, 7200);
    const escaped = outcome === 'complete' && (b.escaped === true || b.escaped === 1 || b.escaped === '1');
    const elapsedSec = Math.max(0, (now - (Number(startRow.created_at) || now)) / 1000);
    const callsign = defaultCallsign(user, b.callsign);
    const check = validateRunResult(
      { mode: 'coop', outcome, duration, players: [{ pid: 'weekly', callsign, kills, deaths, score, escaped }] },
      { elapsedSec, killLimit: 0, roundMinutes: 0 },
    );
    if (!check.ok) return json({ error: 'invalid_result', reason: check.reason || 'rejected' }, 422);
    const claim = await env.DB.prepare('DELETE FROM weekly_starts WHERE user_sub = ? AND token = ?').bind(user.sub, startRow.token).run();
    if (!claim?.meta?.changes) return fail('weekly_expired', 409);
    const inserted = await env.DB.prepare('INSERT INTO weekly_runs (week_key, user_sub, name, outcome, score, kills, deaths, duration, escaped, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(conf.weekKey, user.sub, callsign, outcome, score, kills, deaths, duration, escaped ? 1 : 0, now).run();
    const runId = inserted?.meta?.last_row_id || 0;
    const rank = await boardRank(env, 'weekly_runs', 'week_key', conf.weekKey, user.sub);
    const best = await boardBest(env, 'weekly_runs', 'week_key', conf.weekKey, user.sub);
    let nightUnlocks = [];
    if (mineNightActive(now)) {
      const had = (await cosmeticGrants(env, user.sub)).includes(MINE_NIGHT_SKIN);
      if (!had) {
        try {
          const grant = await env.DB.prepare('INSERT OR IGNORE INTO cosmetic_grants (user_sub, item_id, created_at) VALUES (?, ?, ?)').bind(user.sub, MINE_NIGHT_SKIN, now).run();
          if (Number(grant?.meta?.changes ?? 1) > 0) nightUnlocks = [mineNightUnlock()];
        } catch { /* grants are best effort; a failed insert reports no unlock */ }
      }
    }
    await bumpMetric(env, 'weekly_finished', now);
    const nightProfile = nightUnlocks.length ? await userProfile(env, user.sub) : null;
    return json({ ok: true, runId, rank, best, ...(nightUnlocks.length ? { unlocks: nightUnlocks, profile: nightProfile } : {}) });
  }

  // ----- Share-a-seed challenges -------------------------------------------
  if (path === '/api/seeds' && method === 'POST') {
    await upsertUser(env, user, now);
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    if (await throttle(env, user.sub, 'seed_create', now)) return fail('rate_limited', 429);
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const b = parsed.value;
    const rules = normalizeSeedRules(b);
    if (!rules) return fail('bad_request', 400);
    const seed = cleanSeed(b.seed) || makeSeed();
    const title = cleanSeedTitle(b.title) || `${MAP_NAMES[rules.mapId] || 'Mine'} ${rules.difficulty}`;
    let code = '';
    for (let i = 0; i < 12; i++) {
      const c = makeLongCode(6);
      const exists = await env.DB.prepare('SELECT 1 AS ok FROM seed_challenges WHERE code = ?').bind(c).first();
      if (!exists) { code = c; break; }
    }
    if (!code) return fail('seed_exists', 503);
    const creatorName = cleanCallsign(user.name) || 'Pilot';
    await env.DB.prepare('INSERT INTO seed_challenges (code, creator_sub, creator_name, title, map_id, difficulty, objective, modifier, seed, plays, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)')
      .bind(code, user.sub, creatorName, title, rules.mapId, rules.difficulty, rules.objective, rules.modifier, seed, now).run();
    await bumpMetric(env, 'seed_created', now);
    const row = { code, title, ...rules, seed, creator_name: creatorName, plays: 0, created_at: now };
    return json({ code, title, config: seedConfig(row, seed) }, 201);
  }

  const seedMatch = path.match(/^\/api\/seeds\/([A-Za-z0-9]{6})(?:\/(start|finish))?$/);
  if (seedMatch) {
    const scode = seedMatch[1].toUpperCase();
    const action = seedMatch[2] || '';
    if (!action && method === 'GET') {
      await upsertUser(env, user, now);
      const row = await env.DB.prepare('SELECT * FROM seed_challenges WHERE code = ?').bind(scode).first();
      if (!row) return fail('seed_not_found', 404);
      return json(await seedView(env, row, user));
    }
    if (action === 'start' && method === 'POST') {
      await upsertUser(env, user, now);
      const suspended = await suspendGuard(env, user, now);
      if (suspended) return suspended;
      const row = await env.DB.prepare('SELECT * FROM seed_challenges WHERE code = ?').bind(scode).first();
      if (!row) return fail('seed_not_found', 404);
      if (await throttle(env, user.sub, 'seed_start', now)) return fail('rate_limited', 429);
      const token = randomToken();
      await env.DB.prepare('INSERT INTO seed_starts (code, user_sub, token, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(code, user_sub) DO UPDATE SET token = excluded.token, created_at = excluded.created_at')
        .bind(scode, user.sub, token, now).run();
      await bumpMetric(env, 'seed_started', now);
      return json({ token, code: scode, title: row.title, config: seedConfig(row, row.seed), startedAt: now });
    }
    if (action === 'finish' && method === 'POST') {
      await upsertUser(env, user, now);
      const suspended = await suspendGuard(env, user, now);
      if (suspended) return suspended;
      const parsed = await readJson(request);
      if (parsed.error) return fail(parsed.error, 400);
      const b = parsed.value;
      const row = await env.DB.prepare('SELECT * FROM seed_challenges WHERE code = ?').bind(scode).first();
      if (!row) return fail('seed_not_found', 404);
      const startRow = await env.DB.prepare('SELECT * FROM seed_starts WHERE code = ? AND user_sub = ?').bind(scode, user.sub).first();
      if (!startRow || String(startRow.token || '') !== String(b.token || '')) return fail('seed_expired', 409);
      const outcome = b.outcome === 'complete' ? 'complete' : b.outcome === 'failed' ? 'failed' : '';
      if (!outcome) return fail('bad_request', 400);
      const score = clampInt(b.score, 10000000);
      const kills = clampInt(b.kills, 999);
      const deaths = clampInt(b.deaths, 999);
      const duration = clampInt(b.duration, 7200);
      const escaped = outcome === 'complete' && (b.escaped === true || b.escaped === 1 || b.escaped === '1');
      const elapsedSec = Math.max(0, (now - (Number(startRow.created_at) || now)) / 1000);
      const callsign = defaultCallsign(user, b.callsign);
      const check = validateRunResult(
        { mode: 'coop', outcome, duration, players: [{ pid: 'seed', callsign, kills, deaths, score, escaped }] },
        { elapsedSec, killLimit: 0, roundMinutes: 0 },
      );
      if (!check.ok) return json({ error: 'invalid_result', reason: check.reason || 'rejected' }, 422);
      const claim = await env.DB.prepare('DELETE FROM seed_starts WHERE code = ? AND user_sub = ? AND token = ?').bind(scode, user.sub, startRow.token).run();
      if (!claim?.meta?.changes) return fail('seed_expired', 409);
      const inserted = await env.DB.prepare('INSERT INTO seed_runs (code, user_sub, name, outcome, score, kills, deaths, duration, escaped, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(scode, user.sub, callsign, outcome, score, kills, deaths, duration, escaped ? 1 : 0, now).run();
      const runId = inserted?.meta?.last_row_id || 0;
      await env.DB.prepare('UPDATE seed_challenges SET plays = plays + 1 WHERE code = ?').bind(scode).run();
      const rank = await boardRank(env, 'seed_runs', 'code', scode, user.sub);
      const best = await boardBest(env, 'seed_runs', 'code', scode, user.sub);
      let nightUnlocks = [];
      if (mineNightActive(now)) {
        const had = (await cosmeticGrants(env, user.sub)).includes(MINE_NIGHT_SKIN);
        if (!had) {
          try {
            const grant = await env.DB.prepare('INSERT OR IGNORE INTO cosmetic_grants (user_sub, item_id, created_at) VALUES (?, ?, ?)').bind(user.sub, MINE_NIGHT_SKIN, now).run();
            if (Number(grant?.meta?.changes ?? 1) > 0) nightUnlocks = [mineNightUnlock()];
          } catch { /* grants are best effort; a failed insert reports no unlock */ }
        }
      }
      await bumpMetric(env, 'seed_finished', now);
      const nightProfile = nightUnlocks.length ? await userProfile(env, user.sub) : null;
      return json({ ok: true, runId, rank, best, ...(nightUnlocks.length ? { unlocks: nightUnlocks, profile: nightProfile } : {}) });
    }
    return fail('not_found', 404);
  }

  // ----- Share links --------------------------------------------------------
  if (path === '/api/share' && method === 'POST') {
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const b = parsed.value;
    const kind = String(b.kind || '');
    if (!SHARE_KINDS.includes(kind)) return fail('bad_request', 400);
    if (await throttle(env, user.sub, 'share_create', now)) return fail('rate_limited', 429);
    const mode = ['coop', 'anarchy', 'team', 'survival', 'raid'].includes(b.mode) ? b.mode : 'coop';
    const payload = {
      kind, mode,
      mapId: MAP_IDS.has(b.mapId) ? b.mapId : 'abyss',
      difficulty: DIFFICULTIES[b.difficulty] ? b.difficulty : 'pilot',
      modifier: normalizeModifier(b.modifier, mode),
      objective: cleanObjective(b.objective, mode),
      outcome: ['complete', 'failed', 'anarchy'].includes(b.outcome) ? b.outcome : 'complete',
      score: clampInt(b.score, 10000000),
      duration: clampInt(b.duration, 7200),
      callsigns: Array.isArray(b.callsigns) ? b.callsigns.slice(0, 8).map((c) => cleanCallsign(String(c || '').slice(0, 24)) || 'Pilot') : [],
      seed: clampInt(b.seed, 4294967295),
      detail: cleanControl(b.detail, 60),
      code: SHARE_CODE_RE.test(String(b.code || '').toUpperCase()) ? String(b.code).toUpperCase() : '',
      name: cleanCallsign(user.name) || 'Pilot',
    };
    let code = '';
    for (let i = 0; i < 12; i++) {
      const c = makeLongCode(6);
      const exists = await env.DB.prepare('SELECT 1 AS ok FROM share_cards WHERE code = ?').bind(c).first();
      if (!exists) { code = c; break; }
    }
    if (!code) return fail('share_exists', 503);
    await env.DB.prepare('INSERT INTO share_cards (code, kind, payload, user_sub, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(code, kind, JSON.stringify(payload), user.sub, now).run();
    await bumpMetric(env, 'share_created', now);
    return json({ code, url: `/s/${code}` }, 201);
  }

  // ----- Voice chat ICE config (signed-in pilots) ---------------------------
  if (path === '/api/voice/ice' && method === 'GET') {
    return json(voiceIceServers(env));
  }

  // ----- Web Push -----------------------------------------------------------
  if (path === '/api/push/status' && method === 'GET') {
    const keys = await getPushKeys(env);
    const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM push_subscriptions WHERE user_sub = ?').bind(user.sub).first();
    return json({ enabled: true, publicKey: keys.publicKey, subscribed: (Number(cnt?.c) || 0) > 0 });
  }

  if (path === '/api/push/subscribe' && method === 'POST') {
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    if (await throttle(env, user.sub, 'push_subscribe', now)) return fail('rate_limited', 429);
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const sub = parsed.value?.subscription && typeof parsed.value.subscription === 'object' ? parsed.value.subscription : null;
    const endpoint = String(sub?.endpoint || '').trim();
    const p256dh = String(sub?.keys?.p256dh || '').trim();
    const auth = String(sub?.keys?.auth || '').trim();
    if (!endpoint || endpoint.length > 1024 || !p256dh || !auth) return fail('bad_request', 400);
    let ep;
    try { ep = new URL(endpoint); } catch { return fail('bad_request', 400); }
    const localHttp = ep.protocol === 'http:' && (ep.hostname === 'localhost' || ep.hostname === '127.0.0.1');
    if (!localHttp && !isAllowedPushEndpoint(ep)) return fail('bad_request', 400);
    try {
      const p = base64UrlDecode(p256dh); const a = base64UrlDecode(auth);
      if (p.length !== 65 || p[0] !== 4 || a.length !== 16) return fail('bad_request', 400);
    } catch { return fail('bad_request', 400); }
    await env.DB.prepare('INSERT INTO push_subscriptions (user_sub, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_sub = excluded.user_sub, p256dh = excluded.p256dh, auth = excluded.auth')
      .bind(user.sub, endpoint, p256dh, auth, now).run();
    try {
      await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_sub = ? AND id NOT IN (SELECT id FROM push_subscriptions WHERE user_sub = ? ORDER BY created_at DESC, id DESC LIMIT 5)').bind(user.sub, user.sub).run();
    } catch { /* cap is best effort */ }
    return json({ ok: true });
  }

  if (path === '/api/push/unsubscribe' && method === 'POST') {
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const endpoint = String(parsed.value.endpoint || '').trim().slice(0, 1024);
    if (!endpoint) return fail('bad_request', 400);
    await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_sub = ? AND endpoint = ?').bind(user.sub, endpoint).run();
    return json({ ok: true });
  }

  if (path === '/api/push/test' && method === 'POST') {
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    if (await throttle(env, user.sub, 'push_test', now)) return fail('rate_limited', 429);
    const sent = await sendPushToUser(env, user.sub, { title: 'Deep Descent', body: 'Test notification. See you in the mine.', url: '/', tag: 'test' }, null);
    return json({ ok: true, sent });
  }

  if (path === '/api/reports' && method === 'POST') {
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const target = cleanCallsign(String(parsed.value.target || '').slice(0, 40));
    if (!target) return fail('bad_request', 400);
    const reason = SAFETY_REASONS.includes(String(parsed.value.reason || '')) ? String(parsed.value.reason) : 'other';
    const roomCode = cleanCode(parsed.value.room) || '';
    const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM reports WHERE reporter_sub = ? AND created_at > ?').bind(user.sub, rateCutoff('report', now)).first();
    if (rateExceeded('report', count?.c)) return fail('rate_limited', 429);
    let targetSub = '', matchId = 0;
    if (roomCode) {
      const room = await env.DB.prepare('SELECT match_id FROM rooms WHERE code = ?').bind(roomCode).first();
      if (room) {
        matchId = Math.floor(Number(room.match_id) || 0);
        const members = await env.DB.prepare('SELECT user_sub, callsign FROM room_members WHERE room_code = ?').bind(roomCode).all();
        const hit = (members.results || []).find((m) => m.user_sub !== user.sub && String(m.callsign || '').toLowerCase() === target.toLowerCase());
        if (hit) targetSub = hit.user_sub;
      }
    }
    await env.DB.prepare('INSERT INTO reports (reporter_sub, target_name, target_sub, reason, room_code, match_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(user.sub, target, targetSub, reason, roomCode, matchId, now).run();
    await bumpMetric(env, 'reports_sent', now);
    return json({ ok: true, linked: !!targetSub });
  }

  if (path === '/api/rooms' && method === 'GET') {
    await ensureSchema(env);
    const [rooms, online] = await Promise.all([listRooms(env, user), onlinePilotCount(env, user, now)]);
    return json({ rooms, online });
  }

  if (path === '/api/rooms' && method === 'POST') {
    const created = await env.DB.prepare('SELECT COUNT(*) AS c FROM rooms WHERE host_sub = ? AND created_at > ?').bind(user.sub, rateCutoff('room_create', now)).first();
    if (rateExceeded('room_create', created?.c)) return fail('rate_limited', 429);
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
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
    const botCount = isPveMode(mode) ? cleanCoopBots(b.botCount) : cleanBots(b.botCount);
    const fillBots = cleanFillBots(b.fillBots, mode);
    const objective = cleanObjective(b.objective, mode);
    const boss = mode === 'coop' ? cleanFlag(b.boss, 1) : 0;
    const hazards = cleanFlag(b.hazards, 1);
    const modifier = cleanModifier(b.modifier, mode);
    // Survival has no shield relays; the reactor is the thing the crew defends.
    const relays = mode === 'survival' ? 0 : 1;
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
      // Room codes are reused over time; drop anything left over from an older room with this code.
      env.DB.prepare('DELETE FROM match_replays WHERE room_code = ?').bind(code),
      env.DB.prepare('DELETE FROM result_confirmations WHERE room_code = ?').bind(code),
      env.DB.prepare('INSERT INTO rooms (code, name, mode, difficulty, max_players, host_sub, status, seed, match_id, map, is_private, kill_limit, round_minutes, bot_count, fill_bots, relays, auto_start, auto_rematch, objective, boss, hazards, modifier, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(code, name, mode, difficulty, maxPlayers, user.sub, 'lobby', seed, 0, map, isPrivate, killLimit, roundMinutes, botCount, fillBots, relays, 0, 0, objective, boss, hazards, modifier, now, now),
      env.DB.prepare('INSERT INTO room_members (room_code, user_sub, callsign, joined_at, last_seen, team, ready) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(code, user.sub, callsign, now, now, 0, 0),
    ]);
    await env.DB.prepare('DELETE FROM match_queue WHERE user_sub = ?').bind(user.sub).run();
    await upsertUser(env, user, now);
    await bumpMetric(env, 'rooms_created', now);
    const view = await roomView(env, code, user);
    return json({ room: view }, 201);
  }

  const replayMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9]{4})\/replay$/);
  if (replayMatch) {
    const code = cleanCode(replayMatch[1]);
    if (!code) return fail('room_not_found', 404);
    if (method === 'POST') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      // Only the host (the pilot who logs the run) may upload the match replay, so a guest
      // cannot block the room's finish with a mismatching replay.
      if (!(await hostAuthorized(env, code, access.room, user, now))) return fail('not_host', 403);
      if (await throttle(env, user.sub, 'replay', now)) return fail('rate_limited', 429);
      const parsed = await readJson(request, REPLAY_MAX_CHARS + 4096);
      if (parsed.error === 'bad_json' && parsed.tooLarge) return fail('replay_too_large', 413);
      if (parsed.error) return fail(parsed.error, 400);
      const room = access.room;
      const b = parsed.value;
      const matchId = Math.floor(Number(b.matchId));
      if (!Number.isFinite(matchId) || matchId < 1) return fail('bad_request', 400);
      // Accept replays while the match is still playing (uploaded just before finish) or after it finished.
      if ((room.status !== 'playing' && room.status !== 'finished') || room.match_id !== matchId) return fail('bad_match', 409);
      const shape = validateReplayShape(b.replay);
      if (!shape.ok) return fail(shape.reason === 'replay_too_large' ? 'replay_too_large' : 'replay_invalid', shape.reason === 'replay_too_large' ? 413 : 400);
      // If the run is already logged, check the replay against it right away.
      try {
        const run = await env.DB.prepare('SELECT players, summary FROM runs WHERE room_code = ? AND match_id = ? ORDER BY id DESC LIMIT 1').bind(code, matchId).first();
        if (run) {
          let summary = {}; let players = [];
          try { summary = JSON.parse(run.summary || '{}') || {}; } catch { summary = {}; }
          try { players = JSON.parse(run.players || '[]') || []; } catch { players = []; }
          const check = checkReplayAgainstResult(b.replay, { mode: room.mode, duration: Number(summary.duration) || 0, players: Array.isArray(players) ? players : [] });
          if (!check.ok) return json({ error: 'invalid_result', reason: check.reason || 'replay_mismatch' }, 422);
        }
      } catch { /* the run check is best effort when the runs table is unavailable */ }
      const insertedReplay = await env.DB.prepare('INSERT INTO match_replays (room_code, match_id, user_sub, payload, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(room_code, match_id) DO NOTHING')
        .bind(code, matchId, user.sub, JSON.stringify(b.replay), now).run();
      if (!insertedReplay?.meta || insertedReplay.meta.changes !== 0) await bumpMetric(env, 'replay_saved', now);
      return json({ ok: true });
    }
    if (method === 'GET') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      const matchId = Math.floor(Number(url.searchParams.get('matchId')));
      if (!Number.isFinite(matchId) || matchId < 1) return fail('bad_request', 400);
      const row = await env.DB.prepare('SELECT payload FROM match_replays WHERE room_code = ? AND match_id = ?').bind(code, matchId).first();
      if (!row?.payload) return fail('replay_not_found', 404);
      let replay = null;
      try { replay = JSON.parse(row.payload); } catch { replay = null; }
      if (!replay) return fail('replay_not_found', 404);
      return json({ matchId, replay });
    }
    return fail('not_found', 404);
  }

  const roomMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9]{4})(?:\/(join|leave|start|finish|ping|settings|ready|team|kick|state|vote-kick|confirm|spectate))?$/);
  if (roomMatch) {
    const code = cleanCode(roomMatch[1]);
    const action = roomMatch[2] || '';
    if (!code) return fail('room_not_found', 404);

    if (!action && method === 'GET') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      await settleFinishedRoom(env, access.room, now);
      return json({ room: await roomView(env, code, user) });
    }

    if (action === 'join' && method === 'POST') {
      const parsed = await readJson(request);
      if (parsed.error) return fail(parsed.error, 400);
      if (rateExceeded('room_join', await rateCount(env, user.sub, 'room_join', now))) return fail('rate_limited', 429);
      await rateRecord(env, user.sub, 'room_join', now);
      const suspended = await suspendGuard(env, user, now);
      if (suspended) return suspended;
      const room = await env.DB.prepare('SELECT * FROM rooms WHERE code = ?').bind(code).first();
      if (!room) return fail('room_not_found', 404);
      const joined = await joinRoomInternal(env, room, user, parsed.value.callsign, now);
      if (joined.error === 'room_full') return fail('room_full', 409);
      if (joined.error === 'cannot_join') return fail('cannot_join', 403);
      if (joined.error) return fail(joined.error, 409);
      return json({ room: await roomView(env, code, user) });
    }

    // Watch a live room in 3D without taking a crew slot or joining the roster.
    // The ticket can publish only what a spectator needs (the hello that asks the host for a sync)
    // and cannot send presence, so the crew list and online indicators do not change.
    if (action === 'spectate' && method === 'POST') {
      if (rateExceeded('room_join', await rateCount(env, user.sub, 'room_join', now))) return fail('rate_limited', 429);
      const suspended = await suspendGuard(env, user, now);
      if (suspended) return suspended;
      const room = await env.DB.prepare('SELECT * FROM rooms WHERE code = ?').bind(code).first();
      if (!room) return fail('room_not_found', 404);
      if (room.status === 'finished') return fail('room_finished', 409);
      if (room.status !== 'lobby' && room.status !== 'playing') return fail('room_not_found', 404);
      if (room.is_private && room.host_sub !== user.sub) {
        const member = await env.DB.prepare('SELECT 1 AS ok FROM room_members WHERE room_code = ? AND user_sub = ?').bind(code, user.sub).first();
        if (!member) return fail('not_member', 403);
      }
      await rateRecord(env, user.sub, 'room_join', now);
      try {
        const ticket = await createRealtimeTicket(env, {
          room: `room:${code}`, userId: user.sub, origin: env.APP_ORIGIN, publish: true, presence: false,
        });
        return json({ code, realtime: ticket, room: await roomView(env, code, user) });
      } catch (err) {
        return fail('realtime_unavailable', 503);
      }
    }

    if (action === 'ping' && method === 'POST') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      await env.DB.prepare('UPDATE room_members SET last_seen = ? WHERE room_code = ? AND user_sub = ?').bind(now, code, user.sub).run();
      if (now - (access.room.updated_at || 0) > 60000) {
        await env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE code = ?').bind(now, code).run();
      }
      await settleFinishedRoom(env, access.room, now);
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
      if (await throttle(env, user.sub, 'room_start', now)) return fail('rate_limited', 429);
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
      const botCount = isPveMode(mode)
        ? cleanCoopBots(b.botCount !== undefined ? b.botCount : room.bot_count)
        : cleanBots(b.botCount !== undefined ? b.botCount : room.bot_count);
      const fillBots = cleanFillBots(b.fillBots !== undefined ? b.fillBots : room.fill_bots, mode);
      const modifier = cleanModifier(b.modifier === undefined ? room.modifier : b.modifier, mode);
      const relays = mode === 'survival' ? 0 : mode === 'raid' ? 1 : (b.relays === undefined ? (room.relays ? 1 : 0) : (b.relays ? 1 : 0));
      const autoStart = b.autoStart ? 1 : 0;
      const autoRematch = b.autoRematch ? 1 : 0;
      const objective = cleanObjective(b.objective === undefined ? room.objective : b.objective, mode);
      const boss = mode === 'coop' ? cleanFlag(b.boss === undefined ? room.boss : b.boss, 1) : 0;
      const hazards = cleanFlag(b.hazards === undefined ? room.hazards : b.hazards, 1);
      await env.DB.prepare(
        `UPDATE rooms SET mode = ?, difficulty = ?, map = ?, max_players = ?, is_private = ?, kill_limit = ?, round_minutes = ?, bot_count = ?, fill_bots = ?, relays = ?, auto_start = ?, auto_rematch = ?, objective = ?, boss = ?, hazards = ?, modifier = ?, updated_at = ? WHERE code = ?`,
      ).bind(mode, difficulty, map, maxPlayers, isPrivate, killLimit, roundMinutes, botCount, fillBots, relays, autoStart, autoRematch, objective, boss, hazards, modifier, now, code).run();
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
      // Only the host logs the run for the room; guests confirm their own row instead.
      if (!(await hostAuthorized(env, code, room, user, now))) return fail('not_host', 403);
      if (await throttle(env, user.sub, 'room_finish', now)) return fail('rate_limited', 429);
      const allowed = isPveMode(room.mode) ? ['complete', 'failed'] : ['anarchy'];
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
      // A saved replay must agree with the reported result rows before the run is logged.
      const replayRow = await env.DB.prepare('SELECT payload FROM match_replays WHERE room_code = ? AND match_id = ?').bind(code, matchId).first();
      const replayVerified = !!replayRow?.payload;
      if (replayRow?.payload) {
        let savedReplay = null;
        try { savedReplay = JSON.parse(replayRow.payload); } catch { savedReplay = null; }
        const replayCheck = savedReplay ? checkReplayAgainstResult(savedReplay, { mode: room.mode, duration, players }) : { ok: false, reason: 'replay_invalid' };
        if (!replayCheck.ok) {
          // Remove a bad stored replay so one pilot's upload cannot block the room's finish forever.
          // Any later upload is checked against the logged run.
          try { await env.DB.prepare('DELETE FROM match_replays WHERE room_code = ? AND match_id = ?').bind(code, matchId).run(); } catch { /* best effort */ }
          return json({ error: 'invalid_result', reason: replayCheck.reason || 'replay_mismatch' }, 422);
        }
      }
      const mapId = cleanMap(b.mapId || room.map, room.mode);
      const objective = cleanObjective(room.objective, room.mode);
      const boss = !!room.boss && room.mode === 'coop';
      const hazards = !!room.hazards;
      for (const p of players) {
        if (room.mode === 'coop' || room.mode === 'raid') p.won = outcome === 'complete' && !!p.escaped ? 1 : 0;
        else if (room.mode === 'survival') p.won = outcome === 'complete' ? 1 : 0;
        else if (room.mode === 'team') p.won = winnerTeam >= 0 && p.team === winnerTeam ? 1 : 0;
        else p.won = p.pid && p.pid === winnerRaw ? 1 : 0;
      }
      const summary = {
        matchId, mode: room.mode, mapId, difficulty: room.difficulty, seed: room.seed, outcome,
        objective, boss, hazards, modifier: cleanModifier(room.modifier, room.mode),
        detail: String(b.detail || '').slice(0, 40),
        winner: outcome === 'anarchy' ? winnerRaw : '', winnerTeam,
        killLimit: cleanKillLimit(room.kill_limit),
        escapedPid: (room.mode === 'coop' || room.mode === 'raid') && outcome === 'complete' ? String(b.escapedPid || b.detail || '').slice(0, 40) : '',
        duration, score: topScore, players, finishedAt: now, replayVerified,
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
      const beforeGrants = await cosmeticGrants(env, user.sub);
      const members = await env.DB.prepare('SELECT user_sub, callsign FROM room_members WHERE room_code = ?').bind(code).all();
      const confRows = (await env.DB.prepare('SELECT user_sub, score, kills, deaths, escaped FROM result_confirmations WHERE room_code = ? AND match_id = ?').bind(code, matchId).all()).results || [];
      const confMap = new Map(confRows.map((c) => [c.user_sub, c]));
      let selfXpGained = 0;
      for (const m of members.results || []) {
        const isFinisher = m.user_sub === user.sub;
        const confirm = confMap.get(m.user_sub);
        // Other pilots are awarded when they confirm their own result (or after the 30 s fallback).
        if (!isFinisher && !confirm) continue;
        const base = players.find((p) => p.callsign.toLowerCase() === (m.callsign || '').toLowerCase());
        if (!base && !isFinisher) continue;
        const row = clampAwardStats(room, base || {}, outcome, summary.winner || '', winnerTeam, isFinisher ? null : confirm, duration);
        const award = await awardStatements(env, { room, runId, mapId, outcome, duration, member: m, row, now, verified: replayVerified });
        if (isFinisher) selfXpGained = award.gained;
        stmts.push(...award.stmts);
      }
      if (stmts.length) await env.DB.batch(stmts);
      const grantedSkin = mineNightActive(now) && !beforeGrants.includes(MINE_NIGHT_SKIN);
      const grantsAfter = grantedSkin ? [...beforeGrants, MINE_NIGHT_SKIN] : beforeGrants;
      // Weekly community raid: a verified run chips the shared World Eater HP pool.
      // Every pilot in the validated result is credited through their own room membership row;
      // the finish response reports the finishing pilot's own share.
      let communityRaid = null;
      let grantedEater = false;
      try {
        if (replayVerified) {
          const pveRaid = room.mode === 'coop' || room.mode === 'raid' || room.mode === 'survival';
          const entries = [];
          for (const m of members.results || []) {
            if (!m?.user_sub) continue;
            const base = players.find((p) => p.callsign.toLowerCase() === (m.callsign || '').toLowerCase());
            if (!base) continue;
            entries.push({
              sub: m.user_sub,
              run: {
                mode: room.mode, score: base.score, kills: base.kills, escaped: !!base.escaped,
                won: pveRaid ? outcome === 'complete' : !!base.won, duration,
              },
            });
          }
          const raidHits = await applyCommunityRaidDamage(env, entries, now);
          const mine = raidHits.get(user.sub);
          if (mine) {
            communityRaid = mine.result;
            if (mine.granted && !grantsAfter.includes(COMMUNITY_RAID.rewardBadge)) {
              grantedEater = true;
              grantsAfter.push(COMMUNITY_RAID.rewardBadge);
            }
          }
        }
      } catch { communityRaid = null; }
      const meRow = await env.DB.prepare('SELECT * FROM users WHERE sub = ?').bind(user.sub).first();
      const profile = meRow ? profileFromRow(meRow, grantsAfter) : null;
      const unlocks = profile ? newUnlocks(beforeLevel, profile.level) : [];
      if (grantedSkin) unlocks.push(mineNightUnlock());
      if (grantedEater) unlocks.push({ kind: 'badge', id: COMMUNITY_RAID.rewardBadge, name: 'World Eater', glyph: '☠' });
      await bumpMetric(env, 'rooms_finished', now);
      await safePublish(env, `room:${code}`, 'room', { type: 'finished', matchId, outcome, summary });
      return json({ ok: true, summary, profile, xpGained: selfXpGained, unlocks, ...(communityRaid ? { communityRaid } : {}) });
    }

    if (action === 'confirm' && method === 'POST') {
      const access = await requireMember(env, code, user);
      if (access.error) return access.error;
      const room = access.room;
      const parsed = await readJson(request);
      if (parsed.error) return fail(parsed.error, 400);
      const matchId = Math.floor(Number(parsed.value.matchId));
      if (!Number.isFinite(matchId) || matchId < 1) return fail('bad_request', 400);
      if (room.status !== 'finished' || room.match_id !== matchId) return fail('bad_match', 409);
      const conf = {
        score: clampInt(parsed.value.score, 10000000), kills: clampInt(parsed.value.kills, 999),
        deaths: clampInt(parsed.value.deaths, 999), escaped: parsed.value.escaped ? 1 : 0,
      };
      await env.DB.prepare(
        'INSERT OR IGNORE INTO result_confirmations (room_code, match_id, user_sub, score, kills, deaths, escaped, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(code, matchId, user.sub, conf.score, conf.kills, conf.deaths, conf.escaped, now).run();
      const run = await env.DB.prepare('SELECT * FROM runs WHERE room_code = ? AND match_id = ? ORDER BY id DESC LIMIT 1').bind(code, matchId).first();
      if (!run) return fail('bad_match', 409);
      const existing = await env.DB.prepare('SELECT id FROM run_participants WHERE run_id = ? AND user_sub = ?').bind(run.id, user.sub).first();
      if (existing) {
        try { await finalizePendingAwards(env, room, run, now, false); } catch { /* best effort */ }
        return json({ ok: true, already: true, profile: await userProfile(env, user.sub) });
      }
      const stored = await env.DB.prepare('SELECT score, kills, deaths, escaped FROM result_confirmations WHERE room_code = ? AND match_id = ? AND user_sub = ?').bind(code, matchId, user.sub).first();
      const parseJson = (txt, fallback) => { try { return JSON.parse(txt) || fallback; } catch { return fallback; } };
      const players = parseJson(run.players, []);
      const summary = parseJson(run.summary, {});
      const member = access.member;
      const base = players.find((p) => String(p.callsign || '').toLowerCase() === String(member.callsign || '').toLowerCase());
      if (!base) return fail('bad_match', 409);
      const winnerTeam = Number.isFinite(Number(summary.winnerTeam)) ? Number(summary.winnerTeam) : -1;
      const runDuration = Number(run.duration) || 0;
      const row = clampAwardStats(room, base, run.outcome, summary.winner || '', winnerTeam, stored || conf, runDuration);
      const beforeRow = await env.DB.prepare('SELECT xp FROM users WHERE sub = ?').bind(user.sub).first();
      const beforeLevel = levelFromXp(beforeRow?.xp || 0);
      const beforeGrants = await cosmeticGrants(env, user.sub);
      const award = await awardStatements(env, {
        room, runId: run.id, mapId: summary.mapId || cleanMap(room.map, room.mode),
        outcome: run.outcome, duration: runDuration, member, row, now, verified: summary.replayVerified !== false,
      });
      try {
        await env.DB.batch(award.stmts);
      } catch (err) {
        // A parallel confirm or the fallback already awarded this pilot (unique index guard).
        const again = await env.DB.prepare('SELECT id FROM run_participants WHERE run_id = ? AND user_sub = ?').bind(run.id, user.sub).first();
        if (again) return json({ ok: true, already: true, profile: await userProfile(env, user.sub) });
        throw err;
      }
      try { await finalizePendingAwards(env, room, run, now, false); } catch { /* best effort */ }
      const grantedSkin = award.mineNight && !beforeGrants.includes(MINE_NIGHT_SKIN);
      const grantsAfter = grantedSkin ? [...beforeGrants, MINE_NIGHT_SKIN] : beforeGrants;
      const meRow = await env.DB.prepare('SELECT * FROM users WHERE sub = ?').bind(user.sub).first();
      const profile = meRow ? profileFromRow(meRow, grantsAfter) : null;
      const unlocks = profile ? newUnlocks(beforeLevel, profile.level) : [];
      if (grantedSkin) unlocks.push(mineNightUnlock());
      return json({ ok: true, xpGained: award.gained, profile, unlocks });
    }
    return fail('not_found', 404);
  }

  if (path === '/api/leaderboard' && method === 'GET') {
    const rawMode = url.searchParams.get('mode') || '';
    const rawMap = url.searchParams.get('map') || '';
    const rawSeason = String(url.searchParams.get('season') || '');
    const filterMode = ['coop', 'anarchy', 'team', 'survival', 'raid'].includes(rawMode) ? rawMode : '';
    const filterMap = MAP_IDS.has(rawMap) ? rawMap : '';
    const filtered = !!(filterMode || filterMap);
    const currentKey = seasonKey(now);
    const currentRange = seasonRange(currentKey);
    const askedRange = isSeasonKey(rawSeason) ? seasonRange(rawSeason) : null;
    const period = rawSeason === 'all'
      ? { key: 'all', label: 'All time', start: null, end: null }
      : (askedRange && askedRange.start <= now ? askedRange : currentRange);
    const periodFiltered = period.start !== null;
    const parse = (txt, fallback) => { try { return JSON.parse(txt); } catch { return fallback; } };
    const filterWhere = [];
    const filterBinds = [];
    if (filterMode) { filterWhere.push('r.mode = ?'); filterBinds.push(filterMode); }
    if (filterMap) { filterWhere.push("json_extract(r.summary, '$.mapId') = ?"); filterBinds.push(filterMap); }
    const where = [...filterWhere];
    const binds = [...filterBinds];
    if (periodFiltered) { where.push('r.created_at >= ? AND r.created_at < ?'); binds.push(period.start, period.end); }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const allTimeSql = 'SELECT name, missions, escapes, best_score, kills, deaths FROM users ORDER BY best_score DESC, escapes DESC LIMIT 10';
    let topRows;
    if (!filtered && !periodFiltered) {
      topRows = (await env.DB.prepare(allTimeSql).all()).results || [];
    } else {
      topRows = (await env.DB.prepare(
        `SELECT p.user_sub AS sub, COALESCE(u.name, MAX(p.callsign)) AS name, COUNT(*) AS missions, COALESCE(SUM(p.escaped),0) AS escapes,
           MAX(p.score) AS best_score, COALESCE(SUM(p.kills),0) AS kills, COALESCE(SUM(p.deaths),0) AS deaths
         FROM run_participants p JOIN runs r ON r.id = p.run_id LEFT JOIN users u ON u.sub = p.user_sub
         ${whereSql} GROUP BY p.user_sub ORDER BY best_score DESC, escapes DESC LIMIT 10`,
      ).bind(...binds).all()).results || [];
    }
    const allTimeTop = (await env.DB.prepare(allTimeSql).all()).results || [];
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
    // Fastest escapes are a Mine Run stat: Survival clears have no escape.
    const fastSql = `SELECT r.mode, r.duration, r.players, r.summary, r.created_at FROM runs r ${whereSql ? whereSql + " AND" : 'WHERE'} r.mode = 'coop' AND r.outcome = 'complete' ORDER BY r.duration ASC, r.id DESC LIMIT 5`;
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
    const mapWhere = [...filterWhere];
    const mapBinds = [...filterBinds];
    if (periodFiltered) { mapWhere.push('r.created_at >= ? AND r.created_at < ?'); mapBinds.push(period.start, period.end); }
    const mapPeriod = mapWhere.length ? 'WHERE ' + mapWhere.join(' AND ') : '';
    const mapRows = (await env.DB.prepare(
      `SELECT json_extract(r.summary, '$.mapId') AS map, COUNT(*) AS runs, COALESCE(MAX(r.score),0) AS best_score, MIN(CASE WHEN r.mode = 'coop' AND r.outcome = 'complete' THEN r.duration END) AS fastest FROM runs r ${mapPeriod} GROUP BY map`,
    ).bind(...mapBinds).all()).results || [];
    for (const row of mapRows) if (row.map in byMap) byMap[row.map] = { runs: row.runs, bestScore: row.best_score, fastest: row.fastest ?? null };
    // Past season winners (last 6 months before the current month, newest first).
    let seasons = [];
    const pastKeys = recentSeasonKeys(now, 6);
    if (pastKeys.length) {
      const rangeStart = seasonRange(pastKeys[pastKeys.length - 1]).start;
      const rangeEnd = currentRange.start;
      const sWhere = [...filterWhere, 'p.created_at >= ? AND p.created_at < ?'];
      const sRows = await safeAll(env,
        `SELECT strftime('%Y-%m', CAST(p.created_at / 1000 AS INTEGER), 'unixepoch') AS season, p.user_sub AS sub, COALESCE(u.name, MAX(p.callsign)) AS name,
           MAX(p.score) AS best_score, COALESCE(SUM(p.escaped),0) AS escapes
         FROM run_participants p JOIN runs r ON r.id = p.run_id LEFT JOIN users u ON u.sub = p.user_sub
         WHERE ${sWhere.join(' AND ')} GROUP BY season, p.user_sub ORDER BY season DESC, best_score DESC, escapes DESC`,
        ...filterBinds, rangeStart, rangeEnd);
      const picked = new Map();
      for (const row of sRows) {
        if (!row.season || picked.has(row.season)) continue;
        picked.set(row.season, { key: row.season, label: seasonLabel(row.season), name: row.name || 'Pilot', score: Number(row.best_score) || 0 });
      }
      seasons = pastKeys.filter((k) => picked.has(k)).map((k) => picked.get(k));
    }
    return json({
      top: topRows, allTimeTop, runs, fastest, awards, byMap, seasons,
      season: {
        key: period.key, label: period.label, isCurrent: period.key === currentKey,
        startsAt: period.start, endsAt: period.end,
        current: { key: currentKey, label: currentRange.label, endsAt: currentRange.end },
      },
      filters: { mode: filterMode || null, map: filterMap || null, season: period.key },
    });
  }

  if (path === '/api/realtime/ticket' && method === 'POST') {
    const parsed = await readJson(request);
    if (parsed.error) return fail(parsed.error, 400);
    const roomName = String(parsed.value.room || '');
    const m = roomName.match(/^room:([A-Z0-9]{4})$/);
    if (!m) return fail('bad_room', 400);
    const code = m[1];
    const suspended = await suspendGuard(env, user, now);
    if (suspended) return suspended;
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
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Public share pages render before auth so shared links work when signed out.
    if ((request.method === 'GET' || request.method === 'HEAD') && (url.pathname === '/s' || url.pathname.startsWith('/s/'))) {
      return handleSharePage(request, env, url);
    }
    // Public watch page: served as a static asset without auth.
    if ((request.method === 'GET' || request.method === 'HEAD') && (url.pathname === '/watch' || url.pathname === '/watch/')) {
      const assetUrl = new URL(url);
      assetUrl.pathname = '/watch.html';
      return env.ASSETS.fetch(new Request(assetUrl.toString(), { method: request.method, headers: request.headers }));
    }
    const dev = devGuestEnabled(env);

    const run = async (req) => {
      const reqUrl = new URL(req.url);
      try {
        if (reqUrl.pathname === '/api/realtime/socket' && req.method === 'GET' && (req.headers.get('Upgrade') || '').toLowerCase() === 'websocket') {
          return proxyRealtimeSocket(req, env);
        }
        // Static assets and the health check never touch the database, so a schema hiccup must not break them.
        if (reqUrl.pathname.startsWith('/api/') && reqUrl.pathname !== '/api/health') await ensureSchema(env);
        let user = null;
        if (dev) user = devUserFrom(req);
        else {
          try { user = await authFor(env).getUser(req); } catch { user = null; }
        }
        const response = await handleApi(req, env, user, ctx);
        if (dev && url.pathname === '/api/session' && user) {
          const headers = new Headers(response.headers);
          headers.append('Set-Cookie', `dd_dev_user=${encodeURIComponent(user.name)}; Path=/; SameSite=Lax; Max-Age=86400`);
          return new Response(response.body, { status: response.status, headers });
        }
        return response;
      } catch (err) {
        // Never leak an HTML crash page to API clients (for example on a database error).
        try { console.error('api_error', err && err.message ? err.message : String(err)); } catch { /* ignore */ }
        if (reqUrl.pathname.startsWith('/api/')) return fail('server_error', 500);
        return new Response('Server error', { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' } });
      }
    };

    if (dev) return run(request);
    return authFor(env).wrap(run)(request);
  },
};

// Pure helpers exported for unit tests (the Worker runtime only calls the default export).
export {
  MAP_IDS, cleanMap, cleanBots, cleanCoopBots, cleanModifier, cleanFillBots, effectiveBotCount, roomBotCount, RATE_LIMITS, rateCutoff, rateExceeded,
  offlineImportXp, REPORT_STATUSES, cleanReportStatus, escapeHtml, isAdminUser, adminReportsHtml,
  SUSPEND_HOURS, METRIC_EVENTS, METRIC_LABELS, clampAwardStats, clampInt, buildFunnel,
};
