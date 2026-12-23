// Shared fake D1 and request helpers for Worker route tests.
// Handlers are [RegExp, fn(args, sql)] pairs checked in order; unmatched queries return null / no rows / one change.
export const ORIGIN = 'http://127.0.0.1:8787';

export function makeEnv({ first = [], all = [], run = [], adminSubs = '' } = {}) {
  const calls = [];
  const resolve = (handlers, sql, args, fallback) => {
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(args, sql);
    return fallback;
  };
  const DB = {
    prepare(sql) {
      const stmt = {
        sql, args: [],
        bind(...args) { stmt.args = args; return stmt; },
        async first() {
          calls.push({ kind: 'first', sql, args: stmt.args });
          const out = resolve(first, sql, stmt.args, null);
          return typeof out === 'function' ? out() : out;
        },
        async all() {
          calls.push({ kind: 'all', sql, args: stmt.args });
          const out = resolve(all, sql, stmt.args, { results: [] });
          return out;
        },
        async run() {
          calls.push({ kind: 'run', sql, args: stmt.args });
          return resolve(run, sql, stmt.args, { meta: { changes: 1 } });
        },
      };
      return stmt;
    },
    async batch(stmts) { return Promise.all(stmts.map((s) => s.run())); },
  };
  const env = {
    DB, ADMIN_SUBS: adminSubs, DEV_GUEST_AUTH: 'true', APP_ORIGIN: ORIGIN,
    ASSETS: { fetch: async () => new Response('asset') },
  };
  return { env, calls };
}

export function req(path, { method = 'GET', user = '', body, headers = {} } = {}) {
  const h = { ...headers };
  if (user) h['X-DD-Dev-User'] = user;
  if (body !== undefined) {
    if (!h['Content-Type']) h['Content-Type'] = 'application/json';
    body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return new Request(`${ORIGIN}${path}`, { method, headers: h, body });
}

export const post = (path, user, body, extra = {}) => req(path, { method: 'POST', user, body, headers: { Origin: ORIGIN, ...extra } });
export const postForm = (path, user, body, extra = {}) => req(path, {
  method: 'POST', user, body,
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: ORIGIN, ...extra },
});

export const runCalls = (calls, re) => calls.filter((c) => c.kind === 'run' && re.test(c.sql));
export const allCalls = (calls, re) => calls.filter((c) => c.kind === 'all' && re.test(c.sql));
export const firstCalls = (calls, re) => calls.filter((c) => c.kind === 'first' && re.test(c.sql));

export function roomRow(o = {}) {
  const now = Date.now();
  return {
    code: 'ABCD', name: 'Test Run', mode: 'coop', difficulty: 'pilot', max_players: 8, host_sub: 'dev:alice',
    status: 'lobby', seed: 123, match_id: 0, map: 'abyss', is_private: 0, kill_limit: 15, round_minutes: 6,
    bot_count: 0, fill_bots: 0, launch_bots: 0, launch_crew: 0, relays: 1, auto_start: 0, auto_rematch: 0,
    objective: 'core', boss: 1, hazards: 1, modifier: 'none', started_at: null, match_state: '',
    created_at: now, updated_at: now, ...o,
  };
}

export function memberRow(o = {}) {
  const now = Date.now();
  return { room_code: 'ABCD', user_sub: 'dev:alice', callsign: 'Alice', joined_at: now - 1000, last_seen: now, team: 0, ready: 0, ...o };
}

// Captures the rooms / room_members inserts of createPublicRoom so roomView can read them back.
export function captureRoomWrites() {
  const state = { room: null, members: [] };
  const ROOM_COLUMNS = ['code', 'name', 'mode', 'difficulty', 'max_players', 'host_sub', 'status', 'seed', 'match_id', 'map', 'is_private', 'kill_limit', 'round_minutes', 'bot_count', 'fill_bots', 'relays', 'auto_start', 'auto_rematch', 'objective', 'boss', 'hazards', 'modifier', 'created_at', 'updated_at'];
  const run = [
    [/INSERT INTO rooms \(code, name, mode/i, (args) => {
      const row = {};
      ROOM_COLUMNS.forEach((k, i) => { row[k] = args[i]; });
      state.room = { launch_bots: 0, launch_crew: 0, started_at: null, match_state: '', ...row };
      return { meta: { changes: 1 } };
    }],
    [/INSERT(?: OR IGNORE)? INTO room_members \(room_code, user_sub, callsign, joined_at, last_seen, team, ready\)/i, (args) => {
      state.members = state.members.filter((m) => m.user_sub !== args[1]);
      state.members.push({ room_code: args[0], user_sub: args[1], callsign: args[2], joined_at: args[3], last_seen: args[4], team: args[5], ready: args[6] });
      return { meta: { changes: 1 } };
    }],
  ];
  return { state, run };
}
