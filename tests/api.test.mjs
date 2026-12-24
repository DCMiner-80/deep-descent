// Worker API tests: pure helpers for the new backend rules plus route-level checks with a fake D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {
  MAP_IDS, cleanMap, cleanBots, cleanCoopBots, cleanModifier, cleanFillBots, effectiveBotCount, roomBotCount, RATE_LIMITS, rateCutoff, rateExceeded,
  offlineImportXp, REPORT_STATUSES, cleanReportStatus, escapeHtml, isAdminUser, adminReportsHtml,
  SUSPEND_HOURS, METRIC_EVENTS, METRIC_LABELS, clampAwardStats, clampInt,
} from '../src/worker.js';
import { runXp } from '../src/shared/features.js';

const ORIGIN = 'http://127.0.0.1:8787';

// Minimal D1 stand-in: first(sql, args) / all(sql, args) / run(sql, args) delegate to pattern handlers.
function makeEnv({ first = [], all = [], run = [], adminSubs = '', assets = null } = {}) {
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
          return resolve(first, sql, stmt.args, null);
        },
        async all() {
          calls.push({ kind: 'all', sql, args: stmt.args });
          return resolve(all, sql, stmt.args, { results: [] });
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
    ASSETS: assets || { fetch: async () => new Response('asset') },
  };
  return { env, calls };
}

function req(path, { method = 'GET', user = '', body, headers = {} } = {}) {
  const h = { ...headers };
  if (user) h['X-DD-Dev-User'] = user;
  if (body !== undefined) {
    if (!h['Content-Type']) h['Content-Type'] = 'application/json';
    body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return new Request(`${ORIGIN}${path}`, { method, headers: h, body });
}

test('new map id trench is accepted for every mode and bad ids still fall back', () => {
  assert.ok(MAP_IDS.has('trench'));
  for (const mode of ['coop', 'anarchy', 'team']) assert.equal(cleanMap('trench', mode), 'trench');
  assert.equal(cleanMap('nope', 'coop'), 'abyss');
  assert.equal(cleanMap('nope', 'anarchy'), 'arena');
  assert.equal(cleanMap('', 'team'), 'arena');
});

test('cleanFillBots accepts truthy flags for every mode including coop', () => {
  assert.equal(cleanFillBots(true, 'coop'), 1);
  assert.equal(cleanFillBots(true, 'anarchy'), 1);
  assert.equal(cleanFillBots('on', 'team'), 1);
  assert.equal(cleanFillBots('1', 'anarchy'), 1);
  assert.equal(cleanFillBots('true', 'coop'), 1);
  assert.equal(cleanFillBots(false, 'coop'), 0);
  assert.equal(cleanFillBots(false, 'anarchy'), 0);
  assert.equal(cleanFillBots(undefined, 'anarchy'), 0);
  assert.equal(cleanFillBots('bogus', 'team'), 0);
});

test('effectiveBotCount uses the stored count unless fill_bots fills empty pilot slots', () => {
  const base = { mode: 'anarchy', bot_count: 2, fill_bots: 0, max_players: 8 };
  assert.equal(effectiveBotCount(base, 1), 2);
  assert.equal(effectiveBotCount({ ...base, bot_count: 99 }, 1), 6);
  const fill = { mode: 'anarchy', bot_count: 0, fill_bots: 1, max_players: 8 };
  assert.equal(effectiveBotCount(fill, 1), 6, 'capped at MAX_BOTS');
  assert.equal(effectiveBotCount(fill, 3), 5);
  assert.equal(effectiveBotCount(fill, 8), 0);
  assert.equal(effectiveBotCount(fill, 12), 0);
  assert.equal(effectiveBotCount({ ...fill, max_players: 4 }, 0), 4);
  assert.equal(effectiveBotCount({ mode: 'team', bot_count: 1, fill_bots: 1, max_players: 6 }, 2), 4);

  // Co-op bots are wingman drones (0..4) and fill empty pilot slots up to that cap.
  const coop = { mode: 'coop', bot_count: 2, fill_bots: 0, max_players: 8 };
  assert.equal(effectiveBotCount(coop, 1), 2);
  assert.equal(effectiveBotCount({ ...coop, bot_count: 99 }, 1), 4, 'capped at MAX_WINGMEN');
  const coopFill = { mode: 'coop', bot_count: 0, fill_bots: 1, max_players: 8 };
  assert.equal(effectiveBotCount(coopFill, 1), 4, 'coop fill is capped at four wingmen');
  assert.equal(effectiveBotCount(coopFill, 5), 3);
  assert.equal(effectiveBotCount(coopFill, 8), 0);
  assert.equal(effectiveBotCount(coopFill, 12), 0);
  assert.equal(effectiveBotCount({ ...coopFill, max_players: 4 }, 0), 4);
  assert.equal(cleanBots(77), 6);
  assert.equal(cleanCoopBots(77), 4);
  assert.equal(cleanCoopBots(2), 2);
  assert.equal(cleanCoopBots(-3), 0);
  assert.equal(cleanCoopBots('bogus'), 0);
});

test('roomBotCount reports the launched count for live fill-bots matches', () => {
  const live = { status: 'playing', mode: 'anarchy', fill_bots: 1, bot_count: 0, launch_bots: 3 };
  assert.equal(roomBotCount(live), 3);
  assert.equal(roomBotCount({ ...live, mode: 'team', launch_bots: 2 }), 2);
  assert.equal(roomBotCount({ ...live, launch_bots: 0 }), 0, 'a full crew gets zero bots');
  assert.equal(roomBotCount({ ...live, status: 'lobby' }), 0, 'stored count is used outside a live match');
  assert.equal(roomBotCount({ ...live, mode: 'coop', bot_count: 0 }), 3, 'coop fill reports the launched wingmen');
  assert.equal(roomBotCount({ ...live, mode: 'coop', launch_bots: 7 }), 4, 'coop launch count is clamped to MAX_WINGMEN');
  assert.equal(roomBotCount({ status: 'playing', mode: 'coop', fill_bots: 0, bot_count: 3, launch_bots: 0 }), 3);
  assert.equal(roomBotCount({ status: 'playing', mode: 'coop', fill_bots: 0, bot_count: 9, launch_bots: 0 }), 4);
  assert.equal(roomBotCount({ status: 'playing', mode: 'anarchy', fill_bots: 0, bot_count: 4, launch_bots: 4 }), 4);
  assert.equal(roomBotCount(null), 0);

  // A pilot who drops in mid-match sees the same robot count the launch used.
  const room = { mode: 'anarchy', bot_count: 0, fill_bots: 1, max_players: 8 };
  assert.equal(effectiveBotCount(room, 2), 6);
  assert.equal(roomBotCount({ ...room, status: 'playing', launch_bots: effectiveBotCount(room, 2) }), 6);
});

test('rate limit table and boundary checks', () => {
  assert.deepEqual(Object.keys(RATE_LIMITS).sort(), ['client_error', 'friend_request', 'invite', 'metric', 'party_create', 'party_join', 'push_subscribe', 'push_test', 'queue_join', 'replay', 'report', 'room_create', 'room_finish', 'room_join', 'room_start', 'seed_create', 'seed_start', 'share_create', 'weekly_start']);
  for (const conf of Object.values(RATE_LIMITS)) assert.ok(conf.limit > 0 && conf.windowMs > 0);
  assert.equal(RATE_LIMITS.room_create.limit, 10);
  assert.equal(RATE_LIMITS.room_create.windowMs, 10 * 60 * 1000);
  assert.equal(RATE_LIMITS.room_join.limit, 30);
  assert.equal(RATE_LIMITS.room_join.windowMs, 10 * 60 * 1000);
  assert.equal(RATE_LIMITS.friend_request.limit, 20);
  assert.equal(RATE_LIMITS.invite.limit, 20);
  assert.equal(RATE_LIMITS.report.limit, 20);
  assert.equal(RATE_LIMITS.queue_join.limit, 60);
  assert.equal(RATE_LIMITS.queue_join.windowMs, 10 * 60 * 1000);
  assert.equal(RATE_LIMITS.metric.limit, 120);
  assert.equal(RATE_LIMITS.metric.windowMs, 60 * 60 * 1000);
  const now = 1_000_000_000;
  assert.equal(rateCutoff('room_create', now), now - 600_000);
  assert.equal(rateCutoff('invite', now), now - 3_600_000);
  assert.equal(rateExceeded('room_create', 9), false);
  assert.equal(rateExceeded('room_create', 10), true);
  assert.equal(rateExceeded('room_create', '10'), true);
  assert.equal(rateExceeded('room_create', null), false);
});

test('offlineImportXp recomputes XP from clamped fields and ignores client XP', () => {
  assert.deepEqual(offlineImportXp(null), { xp: 0, count: 0 });
  assert.deepEqual(offlineImportXp({}), { xp: 0, count: 0 });
  assert.deepEqual(offlineImportXp([null, 5, 'x', []]), { xp: 0, count: 0 });

  const coop = { mode: 'coop', mapId: 'trench', difficulty: 'pilot', outcome: 'complete', score: 12000, kills: 14, duration: 310, escaped: true, won: true };
  const expectedCoop = runXp({ mode: 'coop', difficulty: 'pilot', outcome: 'complete', score: 12000, kills: 14, escaped: true, won: true, duration: 310 });
  const res = offlineImportXp([{ ...coop, xpGained: 999999 }]);
  assert.equal(res.count, 1);
  assert.equal(res.xp, expectedCoop);
  assert.ok(res.xp < 2500);

  // A failed run with escaped=true must not earn escape or win XP.
  const failed = { mode: 'coop', mapId: 'abyss', difficulty: 'cadet', outcome: 'failed', score: 500, kills: 2, duration: 60, escaped: true, won: true };
  assert.equal(offlineImportXp([failed]).xp, runXp({ mode: 'coop', difficulty: 'cadet', outcome: 'failed', score: 500, kills: 2, escaped: false, won: false, duration: 60 }));
  // escaped given as 1 or '1' counts as true.
  assert.equal(offlineImportXp([{ ...coop, escaped: 1 }]).xp, expectedCoop);
  assert.equal(offlineImportXp([{ ...coop, escaped: '1' }]).xp, expectedCoop);

  const anarchyWin = { mode: 'anarchy', mapId: 'arena', difficulty: 'ace', outcome: 'anarchy', score: 4200, kills: 15, duration: 240, escaped: 0, won: 1 };
  const anarchyLoss = { ...anarchyWin, won: 0 };
  assert.equal(offlineImportXp([anarchyWin]).xp, runXp({ mode: 'anarchy', difficulty: 'ace', outcome: 'anarchy', score: 4200, kills: 15, escaped: false, won: true, duration: 240 }));
  assert.ok(offlineImportXp([anarchyWin]).xp > offlineImportXp([anarchyLoss]).xp);
  assert.equal(offlineImportXp([anarchyWin]).count, 1);
});

test('offlineImportXp drops invalid runs and clamps extreme numbers', () => {
  const valid = { mode: 'team', mapId: 'circuit', difficulty: 'pilot', outcome: 'anarchy', score: 100, kills: 1, duration: 30, won: true };
  const bad = [
    { ...valid, mode: 'coop' }, { ...valid, mode: 'nope' },
    { ...valid, mapId: 'atlantis' }, { ...valid, difficulty: 'godlike' }, { ...valid, outcome: 'complete' },
    { ...valid, mode: 'coop', outcome: 'anarchy', mapId: 'abyss' },
  ];
  const res = offlineImportXp([...bad, valid]);
  assert.equal(res.count, 1);
  assert.equal(res.xp, offlineImportXp([valid]).xp);

  const maxed = { mode: 'coop', mapId: 'trench', difficulty: 'ace', outcome: 'complete', score: 1e15, kills: 1e9, duration: 1e9, escaped: true, won: true };
  const maxedXp = offlineImportXp([maxed]).xp;
  assert.equal(maxedXp, runXp({ mode: 'coop', difficulty: 'ace', outcome: 'complete', score: 10000000, kills: 999, escaped: true, won: true, duration: 7200 }));
  assert.equal(offlineImportXp([{ ...maxed, score: 'abc', kills: null, duration: -5 }]).xp, runXp({ mode: 'coop', difficulty: 'ace', outcome: 'complete', score: 0, kills: 0, escaped: true, won: true, duration: 0 }));
});

test('offlineImportXp caps at 30 runs and 20000 XP', () => {
  const small = { mode: 'coop', mapId: 'abyss', difficulty: 'cadet', outcome: 'failed', score: 0, kills: 0, duration: 0 };
  const one = offlineImportXp([small]).xp;
  assert.deepEqual(offlineImportXp(Array(31).fill(small)), { xp: one * 30, count: 30 });
  const big = { mode: 'coop', mapId: 'trench', difficulty: 'ace', outcome: 'complete', score: 1e7, kills: 999, duration: 7200, escaped: true, won: true };
  assert.deepEqual(offlineImportXp(Array(30).fill(big)), { xp: 20000, count: 30 });
});

test('report status and admin allowlist helpers', () => {
  assert.deepEqual(REPORT_STATUSES, ['new', 'reviewed', 'dismissed', 'actioned']);
  for (const s of REPORT_STATUSES) assert.equal(cleanReportStatus(s), s);
  for (const v of ['', 'NEW', ' reviewed', 'deleted', null, undefined, 'actioned; DROP TABLE reports']) assert.equal(cleanReportStatus(v), '');
  assert.equal(isAdminUser({ ADMIN_SUBS: 'dev:alice, dev:bob' }, { sub: 'dev:bob' }), true);
  assert.equal(isAdminUser({ ADMIN_SUBS: 'dev:alice, dev:bob' }, { sub: 'dev:carol' }), false);
  assert.equal(isAdminUser({}, { sub: 'dev:alice' }), false);
  assert.equal(isAdminUser({ ADMIN_SUBS: '' }, { sub: 'dev:alice' }), false);
  assert.equal(isAdminUser({ ADMIN_SUBS: 'dev:alice' }, null), false);
});

test('adminReportsHtml escapes every report field and builds status forms', () => {
  const xss = '<script>alert("x")</script>&\'';
  const html = adminReportsHtml({
    status: 'new', admin: 'dev:alice<', counts: { new: 1 },
    reports: [{ id: 7, reporter_sub: `sub-${xss}`, target_name: xss, reason: xss, room_code: xss, status: 'new', created_at: 0, reviewed_by: xss }],
  });
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;'));
  assert.ok(html.includes('action="/admin/reports/7/status"'));
  assert.ok(html.includes('<option value="actioned">actioned</option>'));
  assert.ok(html.includes('<option value="new" selected>new</option>'));
  assert.ok(html.includes('href="/admin/reports?status=reviewed"'));
  assert.ok(escapeHtml('a<b>c&"d\'') === 'a&lt;b&gt;c&amp;&quot;d&#39;');
  assert.ok(escapeHtml(undefined) === '');
  const empty = adminReportsHtml({ reports: [], counts: {} });
  assert.ok(empty.includes('No reports found.'));
  assert.ok(!empty.includes('<tbody>'));
});

test('GET /admin/reports requires sign-in and an allowlisted admin', async () => {
  const { env } = makeEnv({ adminSubs: 'dev:alice', all: [[/FROM reports/i, () => ({ results: [] })]] });
  const anon = await worker.fetch(req('/admin/reports'), env);
  assert.equal(anon.status, 401);
  assert.ok((await anon.text()).includes('/auth/freebuff/signin?returnTo='));

  const bob = await worker.fetch(req('/admin/reports', { user: 'bob' }), env);
  assert.equal(bob.status, 403);
  assert.ok(!(await bob.text()).includes('<table'));

  const alice = await worker.fetch(req('/admin/reports', { user: 'alice' }), env);
  assert.equal(alice.status, 200);
  assert.match(alice.headers.get('Content-Type'), /text\/html/);
  assert.ok((await alice.text()).includes('No reports found.'));
});

test('GET /admin/reports lists escaped rows and accepts a status filter', async () => {
  const rows = [{ id: 3, reporter_sub: 'dev:bob', target_name: '<img src=x onerror=1>', reason: 'abuse', room_code: 'ABCD', status: 'new', created_at: 1700000000000, reviewed_by: null }];
  const seen = [];
  const { env } = makeEnv({
    adminSubs: 'dev:alice',
    all: [
      [/GROUP BY status/i, () => ({ results: [{ status: 'new', c: 1 }] })],
      [/FROM reports WHERE status = \?/i, (args) => { seen.push(args); return { results: rows }; }],
    ],
  });
  const res = await worker.fetch(req('/admin/reports?status=reviewed', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('&lt;img src=x onerror=1&gt;'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('/admin/reports/3/status'));
  assert.deepEqual(seen[0], ['reviewed']);

  const wide = await worker.fetch(req('/admin/reports?status=bogus', { user: 'alice' }), env);
  assert.equal(wide.status, 200);
});

test('POST /admin/reports/:id/status validates origin, form body and status', async () => {
  const updates = [];
  const { env } = makeEnv({
    adminSubs: 'dev:alice',
    run: [
      [/UPDATE reports SET status/i, (args) => { updates.push(args); return { meta: { changes: args[3] === 7 ? 1 : 0 } }; }],
    ],
  });
  const post = (path, body, headers = {}) => worker.fetch(req(path, {
    method: 'POST', user: 'alice', body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: ORIGIN, ...headers },
  }), env);

  const badOrigin = await post('/admin/reports/7/status', 'status=reviewed', { Origin: 'https://evil.example' });
  assert.equal(badOrigin.status, 403);
  const badType = await post('/admin/reports/7/status', '{"status":"reviewed"}', { 'Content-Type': 'application/json' });
  assert.equal(badType.status, 400);
  const badStatus = await post('/admin/reports/7/status', 'status=deleted');
  assert.equal(badStatus.status, 400);
  const missing = await post('/admin/reports/8/status', 'status=actioned');
  assert.equal(missing.status, 404);
  assert.equal(updates.length, 1, 'rejected origin/type/status never reach the update');

  const ok = await post('/admin/reports/7/status', 'status=actioned');
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('Location'), '/admin/reports');
  assert.equal(updates.length, 2);
  assert.equal(updates[1][0], 'actioned');
  assert.equal(updates[1][1], 'dev:alice');
  assert.ok(updates[1][2] > 0);
  assert.equal(updates[1][3], 7);
});

test('POST /api/me/import-offline rejects empty input, imports once, and blocks repeats', async () => {
  let userRow = { sub: 'dev:alice', name: 'alice', xp: 100, offline_imported: 0 };
  const { env, calls } = makeEnv({
    first: [
      [/SELECT friend_code FROM users/i, () => ({ friend_code: 'ABC234' })],
      [/SELECT xp, offline_imported FROM users/i, () => ({ ...userRow })],
      [/SELECT \* FROM users WHERE sub = \?/i, () => ({ ...userRow })],
    ],
    run: [
      [/UPDATE users SET xp = xp \+ \?/i, (args) => {
        if (userRow.offline_imported) return { meta: { changes: 0 } };
        userRow = { ...userRow, xp: userRow.xp + args[0], offline_imported: 1 };
        return { meta: { changes: 1 } };
      }],
    ],
  });
  const run = { mode: 'coop', mapId: 'trench', difficulty: 'pilot', outcome: 'complete', score: 9000, kills: 10, duration: 200, escaped: true, won: true };
  const expected = runXp({ mode: 'coop', difficulty: 'pilot', outcome: 'complete', score: 9000, kills: 10, escaped: true, won: true, duration: 200 });

  const nothing = await worker.fetch(req('/api/me/import-offline', { method: 'POST', user: 'alice', body: { runs: [{ mode: 'nope' }] }, headers: { Origin: ORIGIN } }), env);
  assert.equal(nothing.status, 400);
  assert.deepEqual(await nothing.json(), { error: 'nothing_to_import' });

  const ok = await worker.fetch(req('/api/me/import-offline', { method: 'POST', user: 'alice', body: { runs: [run, { bad: true }] }, headers: { Origin: ORIGIN } }), env);
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.ok, true);
  assert.equal(data.xpGained, expected);
  assert.equal(data.imported, 1);
  assert.equal(userRow.xp, 100 + expected);
  assert.ok(data.profile && typeof data.profile.level === 'number');

  const again = await worker.fetch(req('/api/me/import-offline', { method: 'POST', user: 'alice', body: { runs: [run] }, headers: { Origin: ORIGIN } }), env);
  assert.equal(again.status, 409);
  assert.deepEqual(await again.json(), { error: 'already_imported' });
  assert.ok(calls.some((c) => c.kind === 'run' && /UPDATE users SET xp = xp \+ \?/.test(c.sql)));
});

test('rate limits block writes with 429 before the write runs', async () => {
  const envFor = (count) => makeEnv({
    first: [
      [/SELECT COUNT\(\*\) AS c FROM rooms WHERE host_sub/i, () => ({ c: count })],
      [/SELECT \* FROM users WHERE sub = \?/i, () => ({ sub: 'dev:carol', name: 'carol' })],
      [/SELECT \* FROM friendships/i, () => null],
      [/SELECT COUNT\(\*\) AS c FROM rate_events WHERE user_sub = \? AND kind = \?/i, (args) => ({ c: args[1] === 'friend_request' ? count : 0 })],
    ],
  });

  const blockedRoom = envFor(10);
  const res = await worker.fetch(req('/api/rooms', { method: 'POST', user: 'alice', body: { mode: 'anarchy', map: 'trench' }, headers: { Origin: ORIGIN } }), blockedRoom.env);
  assert.equal(res.status, 429);
  assert.deepEqual(await res.json(), { error: 'rate_limited' });
  assert.ok(!blockedRoom.calls.some((c) => c.kind === 'run' && /INSERT INTO rooms/i.test(c.sql)));

  const allowedRoom = envFor(9);
  const open = await worker.fetch(req('/api/rooms', { method: 'POST', user: 'alice', body: { mode: 'anarchy' }, headers: { Origin: ORIGIN } }), allowedRoom.env);
  // The fake DB has no room rows, so the insert runs and the room view comes back empty; what matters is the insert was attempted.
  assert.notEqual(open.status, 429);
  assert.ok(allowedRoom.calls.some((c) => c.kind === 'run' && /INSERT INTO rooms/i.test(c.sql)));

  const blockedFriend = envFor(20);
  const fr = await worker.fetch(req('/api/social/request', { method: 'POST', user: 'alice', body: { sub: 'dev:carol' }, headers: { Origin: ORIGIN } }), blockedFriend.env);
  assert.equal(fr.status, 429);
  assert.deepEqual(await fr.json(), { error: 'rate_limited' });
  assert.ok(!blockedFriend.calls.some((c) => c.kind === 'run' && /INSERT INTO friendships/i.test(c.sql)));
});

test('health route still answers without auth', async () => {
  const { env } = makeEnv();
  const res = await worker.fetch(req('/api/health'), env);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type'), /application\/json/);
  assert.deepEqual(await res.json(), { ok: true });
});

test('new map id spire is accepted for every mode and bad ids still fall back', () => {
  assert.ok(MAP_IDS.has('spire'));
  for (const mode of ['coop', 'anarchy', 'team']) assert.equal(cleanMap('spire', mode), 'spire');
  assert.equal(cleanMap('nope', 'coop'), 'abyss');
  assert.equal(cleanMap('nope', 'team'), 'arena');
});

test('cleanModifier normalizes values and drops meltdown outside Mine Run', () => {
  assert.equal(cleanModifier('none', 'coop'), 'none');
  assert.equal(cleanModifier('hazard', 'coop'), 'hazard');
  assert.equal(cleanModifier('shield', 'anarchy'), 'shield');
  assert.equal(cleanModifier('hazard', 'team'), 'hazard');
  assert.equal(cleanModifier('meltdown', 'coop'), 'meltdown');
  assert.equal(cleanModifier('meltdown', 'anarchy'), 'none');
  assert.equal(cleanModifier('meltdown', 'team'), 'none');
  assert.equal(cleanModifier(undefined, 'coop'), 'none');
  assert.equal(cleanModifier('bogus', 'coop'), 'none');
  assert.equal(cleanModifier('HAZARD', 'coop'), 'none', 'matching is exact');
  assert.equal(cleanModifier('meltdown'), 'meltdown', 'defaults to coop');
});

test('suspend durations, metric allowlist and labels are exported', () => {
  assert.deepEqual(SUSPEND_HOURS, [0, 1, 24, 168, 720]);
  assert.ok(METRIC_EVENTS instanceof Set);
  assert.deepEqual([...METRIC_EVENTS].sort(), ['coop_tutorial_done', 'install_click', 'offline_finish', 'offline_launch', 'tutorial_done']);
  assert.equal(METRIC_EVENTS.has('active_pilots'), false, 'server-only counters cannot be posted by clients');
  for (const name of ['active_pilots', 'rooms_created', 'rooms_started', 'rooms_finished', 'queue_joined', 'daily_started', 'daily_finished', 'reports_sent', 'offline_imported', 'offline_launch', 'offline_finish', 'install_click', 'tutorial_done']) {
    assert.ok(typeof METRIC_LABELS[name] === 'string' && METRIC_LABELS[name].length > 2, `label for ${name}`);
  }
});

test('clampInt and clampAwardStats keep only sane confirmed stats', () => {
  assert.equal(clampInt(5.9, 10), 5);
  assert.equal(clampInt(-3, 10), 0);
  assert.equal(clampInt('7', 10), 7);
  assert.equal(clampInt('abc', 10), 0);
  assert.equal(clampInt(null, 10), 0);
  assert.equal(clampInt(999, 10), 10);

  const coop = { mode: 'coop' };
  const reported = { pid: 'p2', team: 0, score: 9000, kills: 6, deaths: 2, escaped: 1 };
  assert.deepEqual(clampAwardStats(coop, reported, 'complete', '', -1, null), { pid: 'p2', team: 0, score: 9000, kills: 6, deaths: 2, escaped: 1, won: 1 });
  // A confirmation can only lower the reported numbers; the pilot cannot raise them.
  const lowered = clampAwardStats(coop, reported, 'complete', '', -1, { score: 3000, kills: 99, deaths: 1, escaped: 1 });
  assert.deepEqual(lowered, { pid: 'p2', team: 0, score: 3000, kills: 6, deaths: 1, escaped: 1, won: 1 });
  const denied = clampAwardStats(coop, reported, 'complete', '', -1, { score: 4000, kills: 6, deaths: 2, escaped: 0 });
  assert.equal(denied.escaped, 0);
  assert.equal(denied.won, 0, 'no escape means no coop win');
  const failed = clampAwardStats(coop, reported, 'failed', '', -1, null);
  assert.equal(failed.won, 0, 'a failed run is never a win');
  const garbage = clampAwardStats(coop, { score: -10, kills: -2, deaths: 'x', escaped: 0 }, 'complete', '', -1, { score: -5, kills: -1, deaths: -1, escaped: 1 });
  assert.deepEqual(garbage, { pid: '', team: 0, score: 0, kills: 0, deaths: 0, escaped: 0, won: 0 });

  const teamRoom = { mode: 'team' };
  const teamRow = clampAwardStats(teamRoom, { pid: 'p3', team: 1, score: 100, kills: 1, deaths: 3, escaped: 0 }, 'anarchy', 'team:1', 1, null);
  assert.equal(teamRow.won, 1);
  assert.equal(clampAwardStats(teamRoom, { pid: 'p3', team: 0, score: 100, kills: 1, deaths: 3 }, 'anarchy', 'team:1', 1, null).won, 0);
  const anarchyRoom = { mode: 'anarchy' };
  assert.equal(clampAwardStats(anarchyRoom, { pid: 'p1', score: 100, kills: 1, deaths: 2 }, 'anarchy', 'p1', -1, null).won, 1);
  assert.equal(clampAwardStats(anarchyRoom, { pid: 'p2', score: 100, kills: 1, deaths: 2 }, 'anarchy', 'p1', -1, null).won, 0);
});

test('adminReportsHtml shows target account, suspend forms, suspended accounts and play counts', () => {
  const html = adminReportsHtml({
    status: '', admin: 'dev:alice<', counts: {},
    reports: [{ id: 9, reporter_sub: 'dev:alice', target_name: 'Bob<', target_sub: 'dev:bob', target_account_name: 'Bobby', target_suspended_until: Date.UTC(2026, 11, 24, 12, 0), reason: 'cheat', room_code: 'ABCD', match_id: 3, status: 'new', created_at: 1700000000000, reviewed_by: null }],
    suspensions: [{ sub: 'dev:<bob>', name: 'B<ob', suspended_until: Date.UTC(2026, 11, 24, 12, 0), suspend_reason: 'abuse<i>' }],
    days: ['2026-12-22', '2026-12-23'],
    metrics: [{ name: 'active_pilots', day: '2026-12-23', count: 4 }, { name: 'rooms_started', day: '2026-12-22', count: 2 }],
  });
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('action="/admin/users/dev%3Abob/suspend"'), 'encoded sub in suspend form');
  for (const v of ['24', '168', '720', '1', '0']) assert.ok(html.includes(`<option value="${v}">`), `hours option ${v}`);
  assert.ok(html.includes('Lift suspension'));
  assert.ok(html.includes('Bobby'));
  assert.ok(html.includes('ABCD #3'));
  assert.ok(html.includes('SUSPENDED ACCOUNTS'));
  assert.ok(html.includes('&lt;bob&gt;'), 'suspended sub is escaped');
  assert.ok(html.includes('abuse&lt;i&gt;'), 'suspend reason is escaped');
  assert.ok(html.includes('PLAY COUNTS — LAST 7 DAYS'));
  assert.ok(html.includes('Signed-in pilots'));
  assert.ok(html.includes('Rooms started'));
  assert.ok(html.includes('>12-22<') && html.includes('>12-23<'), 'day columns');
  assert.ok(html.includes('<td>4</td>') && html.includes('<td>2</td>'), 'counts per metric');
  const plain = adminReportsHtml({ reports: [{ id: 1, reporter_sub: 'a', target_name: 'Old', reason: 'other', room_code: '', match_id: 0, status: 'new', created_at: 0 }], counts: {} });
  assert.ok(plain.includes('Account not linked'), 'legacy rows without target_sub are tolerated');
  assert.ok(!plain.includes('/suspend"'), 'no suspend form without a linked account');
  assert.ok(!plain.includes('SUSPENDED ACCOUNTS'));
  assert.ok(!plain.includes('PLAY COUNTS'));
});

test('adminReportsHtml shows zero counters for silent metrics when a day exists', () => {
  const html = adminReportsHtml({ reports: [], counts: {}, days: ['2026-12-23'], metrics: [] });
  assert.ok(html.includes('PLAY COUNTS — LAST 7 DAYS'));
  assert.ok(html.includes('Signed-in pilots'));
  assert.ok(html.includes('<td>0</td>'));
});
