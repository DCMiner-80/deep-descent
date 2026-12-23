#!/usr/bin/env node
// Deep Descent smoke checks: post-deploy checks for the live site and a local
// two-client room flow through the real Worker and realtime helper.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_URL = 'https://deep-descent-x0e4wn.freebuff.site';
const LOCAL_BASE = 'http://127.0.0.1:8787';
// wrangler.jsonc sets APP_ORIGIN=http://localhost:8787, so local POSTs must send this Origin.
const LOCAL_ORIGIN = 'http://localhost:8787';
const MIN_JS_BYTES = 100 * 1024;
const MIN_CSS_BYTES = 10 * 1024;
const UNAVAILABLE_RE = /^\s*(?:<pre>\s*)?site unavailable(?:\s*<\/pre>)?\s*$/i;

const results = [];
let requestTimeout = 10_000;
let devChild = null;
let devLog = [];
let serverReused = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const size = (buf) => `${(buf.length / 1024).toFixed(1)} KB`;
const noCache = { 'Cache-Control': 'no-cache', Pragma: 'no-cache' };

function usage() {
  console.log(`Usage:
  node scripts/smoke.mjs [--url <baseUrl>] [--timeout <ms>]   Check a deployed site (default: ${DEFAULT_URL})
  node scripts/smoke.mjs --local [--timeout <ms>]             Reuse or start the local dev servers, check them,
                                                              then run a two-client room flow (alice + bob).`);
}

function parseArgs(argv) {
  const opts = { local: false, url: DEFAULT_URL, timeout: 10_000 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--local') { opts.local = true; }
    else if (arg === '--url') { opts.url = String(argv[++i] ?? ''); opts.local = false; }
    else if (arg.startsWith('--url=')) { opts.url = arg.slice('--url='.length); opts.local = false; }
    else if (arg === '--timeout') { opts.timeout = Number(argv[++i]); }
    else if (arg.startsWith('--timeout=')) { opts.timeout = Number(arg.slice('--timeout='.length)); }
    else if (arg === '--help' || arg === '-h') { usage(); process.exit(0); }
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!opts.url || !/^https?:\/\/[^/\s]+/i.test(opts.url)) throw new Error(`Invalid --url value: ${opts.url || '(missing)'}`);
  opts.url = opts.url.replace(/\/+$/, '');
  if (!Number.isFinite(opts.timeout) || opts.timeout < 500) throw new Error('--timeout must be a number of milliseconds (500 or more).');
  return opts;
}

function report(name, status, detail) {
  results.push({ name, status, detail: detail || '' });
  const tag = status === 'pass' ? 'PASS' : status === 'skip' ? 'SKIP' : 'FAIL';
  console.log(`[${tag}] ${name.padEnd(44)} ${detail || ''}`.trimEnd());
}
const pass = (name, detail) => report(name, 'pass', detail);
const fail = (name, detail) => report(name, 'fail', detail);
const skip = (name, detail) => report(name, 'skip', detail);

function addQuery(url, key, value) {
  const u = new URL(url);
  u.searchParams.set(key, value);
  return u.toString();
}

async function fetchOnce(url, { method = 'GET', headers = {}, body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), requestTimeout);
  const started = performance.now();
  try {
    const res = await fetch(url, { method, headers, body, signal: controller.signal, redirect: 'follow' });
    const buf = Buffer.from(await res.arrayBuffer());
    return { res, buf, text: buf.toString('utf8'), ms: Math.round(performance.now() - started) };
  } catch (err) {
    const timedOut = err?.name === 'AbortError' || err?.name === 'TimeoutError';
    throw new Error(timedOut ? `timed out after ${requestTimeout}ms` : (err?.cause?.code || err?.cause?.message || err?.message || String(err)));
  } finally {
    clearTimeout(timer);
  }
}

// GETs are sent with a unique query string and no-cache headers so Cloudflare cached
// 200 answers cannot hide an origin failure. Server errors and network errors retry once.
async function request(url, { method = 'GET', headers = {}, body, retries = 1, unique = false } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const target = unique ? addQuery(url, 'smoke', `${Date.now().toString(36)}-${attempt}`) : url;
    try {
      const out = await fetchOnce(target, { method, headers, body });
      if (out.res.status >= 500 && out.res.status <= 599 && attempt < retries) { await sleep(700); continue; }
      return out;
    } catch (err) {
      lastError = err;
      if (attempt < retries) await sleep(700);
    }
  }
  throw lastError || new Error('request failed');
}

function isUnavailable(out) {
  return UNAVAILABLE_RE.test(out.text.slice(0, 2000).trim());
}

function snippet(text, max = 120) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function badAnswer(out) {
  if (isUnavailable(out)) return `origin returned the "Site unavailable" page (HTTP ${out.res.status})`;
  if (out.res.status !== 200) {
    const body = snippet(out.text);
    return `expected HTTP 200, got HTTP ${out.res.status} in ${out.ms}ms${body ? `: ${body}` : ' (empty body)'}`;
  }
  return '';
}

async function getCheck(name, url, evaluate) {
  try {
    const out = await request(url, { headers: { Accept: '*/*', ...noCache }, unique: true });
    const verdict = evaluate(out);
    if (verdict.ok) pass(name, verdict.detail);
    else fail(name, verdict.detail);
  } catch (err) {
    fail(name, err.message);
  }
}

function evalShell(out) {
  if (isUnavailable(out)) return { ok: false, detail: `origin returned the "Site unavailable" page (HTTP ${out.res.status})` };
  if (out.res.status !== 200) return { ok: false, detail: `expected HTTP 200, got HTTP ${out.res.status} in ${out.ms}ms` };
  const ct = out.res.headers.get('content-type') || '';
  const problems = [];
  if (!ct.includes('text/html')) problems.push(`content-type ${ct || 'missing'}`);
  if (!/id=["']gl["']/.test(out.text)) problems.push('missing id="gl"');
  if (!/app\.js/.test(out.text)) problems.push('missing app.js');
  if (!/app\.css/.test(out.text)) problems.push('missing app.css');
  return { ok: problems.length === 0, detail: `${out.ms}ms, ${size(out.buf)}${problems.length ? ' — ' + problems.join(', ') : ''}` };
}

function evalHealth(out) {
  const bad = badAnswer(out);
  if (bad) return { ok: false, detail: bad };
  let data = null;
  try { data = JSON.parse(out.text); } catch { /* handled below */ }
  if (!data || data.ok !== true) return { ok: false, detail: `HTTP 200 but body is not {"ok":true}: ${out.text.slice(0, 100).replace(/\s+/g, ' ')}` };
  return { ok: true, detail: `${out.ms}ms, {"ok":true}` };
}

function evalScript(out, { minBytes, forbid = '' }) {
  const bad = badAnswer(out);
  if (bad) return { ok: false, detail: bad };
  const ct = (out.res.headers.get('content-type') || '').toLowerCase();
  const problems = [];
  if (!ct.includes('javascript') && !ct.includes('ecmascript')) problems.push(`content-type ${ct || 'missing'} is not JavaScript`);
  if (out.buf.length === 0) problems.push('empty body');
  if (out.buf.length <= minBytes) problems.push(`only ${size(out.buf)} (expected more than ${Math.round(minBytes / 1024)} KB)`);
  if (forbid && out.text.includes(forbid)) problems.push(`still contains the build placeholder ${forbid}`);
  return { ok: problems.length === 0, detail: `${out.ms}ms, ${size(out.buf)}, ${ct || 'no content-type'}${problems.length ? ' — ' + problems.join('; ') : ''}` };
}

function evalCss(out, minBytes) {
  const bad = badAnswer(out);
  if (bad) return { ok: false, detail: bad };
  const ct = (out.res.headers.get('content-type') || '').toLowerCase();
  const problems = [];
  if (!ct.includes('text/css')) problems.push(`content-type ${ct || 'missing'} is not CSS`);
  if (out.buf.length <= minBytes) problems.push(`only ${size(out.buf)} (expected more than ${Math.round(minBytes / 1024)} KB)`);
  return { ok: problems.length === 0, detail: `${out.ms}ms, ${size(out.buf)}, ${ct || 'no content-type'}${problems.length ? ' — ' + problems.join('; ') : ''}` };
}

function evalManifest(out) {
  const bad = badAnswer(out);
  if (bad) return { ok: false, detail: bad };
  let data = null;
  try { data = JSON.parse(out.text); } catch { return { ok: false, detail: `HTTP 200 but body is not JSON: ${out.text.slice(0, 80).replace(/\s+/g, ' ')}` }; }
  const problems = [];
  if (!data || typeof data !== 'object') problems.push('body is not a JSON object');
  if (typeof data?.name !== 'string' || !data.name.trim()) problems.push('missing name');
  const icons = Array.isArray(data?.icons) ? data.icons : [];
  if (icons.length < 2) problems.push(`expected at least 2 icons, found ${icons.length}`);
  if (icons.some((icon) => !icon || typeof icon.src !== 'string' || !icon.src)) problems.push('an icon is missing src');
  return { ok: problems.length === 0, detail: `${out.ms}ms, name "${data?.name || ''}", ${icons.length} icons${problems.length ? ' — ' + problems.join('; ') : ''}` };
}

function evalSession(out) {
  const bad = badAnswer(out);
  if (bad) return { ok: false, detail: bad };
  let data = null;
  try { data = JSON.parse(out.text); } catch { /* handled below */ }
  if (!data || typeof data !== 'object' || !('user' in data)) return { ok: false, detail: `HTTP 200 but body has no user field: ${out.text.slice(0, 100).replace(/\s+/g, ' ')}` };
  if (data.user !== null) return { ok: false, detail: `expected signed-out user null, got ${JSON.stringify(data.user).slice(0, 80)}` };
  return { ok: true, detail: `${out.ms}ms, signed out (user null)` };
}

async function runStaticChecks(base) {
  console.log(`\nStatic checks against ${base}`);
  await getCheck('GET / (app shell)', `${base}/`, evalShell);
  await getCheck('GET /api/health', `${base}/api/health`, evalHealth);
  await getCheck('GET /app.js', `${base}/app.js`, (out) => evalScript(out, { minBytes: MIN_JS_BYTES }));
  await getCheck('GET /app.css', `${base}/app.css`, (out) => evalCss(out, MIN_CSS_BYTES));
  await getCheck('GET /sw.js', `${base}/sw.js`, (out) => evalScript(out, { minBytes: 0, forbid: '__DD_BUILD__' }));
  await getCheck('GET /manifest.webmanifest', `${base}/manifest.webmanifest`, evalManifest);
  await getCheck('GET /api/session', `${base}/api/session`, evalSession);
}

// ---------------------------------------------------------------------------
// Local dev server (reuse when already running, otherwise spawn scripts/dev.mjs)
// ---------------------------------------------------------------------------
function killChild(child, signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch { /* already gone */ }
}

async function stopDevServer() {
  const child = devChild;
  devChild = null;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const wait = (ms) => new Promise((resolve) => setTimeout(() => resolve('timeout'), ms));
  killChild(child, 'SIGTERM');
  if (await Promise.race([exited, wait(4000)]) === 'timeout') {
    killChild(child, 'SIGKILL');
    await Promise.race([exited, wait(1500)]);
  }
}

async function probeHealth(base, timeout = 2000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(`${base}/api/health`, { cache: 'no-store', headers: { Accept: 'application/json', ...noCache }, signal: controller.signal });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return !!data && data.ok === true;
  } catch { return false; }
  finally { clearTimeout(timer); }
}

function attachLogs(child) {
  devLog = [];
  const push = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      devLog.push(line);
      if (devLog.length > 80) devLog.shift();
    }
  };
  child.stdout.on('data', push);
  child.stderr.on('data', push);
}

async function ensureLocalServer() {
  if (await probeHealth(LOCAL_BASE)) {
    serverReused = true;
    console.log(`Using the local server already running at ${LOCAL_BASE}.`);
    return;
  }
  let lastLog = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    console.log(`Starting local dev server (attempt ${attempt}/3)...`);
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dev.mjs')], {
      cwd: ROOT, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    });
    devChild = child;
    attachLogs(child);
    let exitInfo = '';
    child.once('exit', (code, signal) => { exitInfo = `exit code ${code}${signal ? `, signal ${signal}` : ''}`; });
    let ready = false;
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline && !exitInfo) {
      if (await probeHealth(LOCAL_BASE)) { ready = true; break; }
      await sleep(750);
    }
    if (ready) {
      console.log(`Local dev server is up at ${LOCAL_BASE} after ${((Date.now() - (deadline - 120_000)) / 1000).toFixed(1)}s.`);
      return;
    }
    lastLog = devLog.slice(-30);
    await stopDevServer();
    console.error(exitInfo ? `dev server exited early (${exitInfo}).` : 'dev server did not answer /api/health within 120s.');
    if (attempt < 3) {
      console.error('Retrying in 8s (shared files may be mid-edit by another process).');
      await sleep(8000);
    }
  }
  throw new Error(`Could not start the local dev server after 3 attempts.\n--- dev server log (tail) ---\n${lastLog.join('\n')}`);
}

// ---------------------------------------------------------------------------
// Two-client room flow through the real API (dev guest identity)
// ---------------------------------------------------------------------------
function parseJson(text) {
  try { const value = JSON.parse(text); return value && typeof value === 'object' ? value : null; } catch { return null; }
}

async function apiCall(pathname, { user, method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json', ...noCache };
  if (user) headers['X-DD-Dev-User'] = user;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers.Origin = LOCAL_ORIGIN;
  // Only retry reads; a retried POST could create a second room or double a join.
  return request(`${LOCAL_BASE}${pathname}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), retries: method === 'GET' ? 1 : 0 });
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectStatus(out, statuses, what) {
  const list = Array.isArray(statuses) ? statuses : [statuses];
  if (!list.includes(out.res.status)) {
    const body = snippet(out.text, 200);
    throw new Error(`${what}: expected HTTP ${list.join('/')}, got HTTP ${out.res.status}${body ? `: ${body}` : ' (empty body)'}`);
  }
}

async function runRoomFlow() {
  console.log(`\nTwo-client room flow (dev guest identity) against ${LOCAL_BASE}`);
  const tag = Date.now().toString(36).slice(-6).padStart(6, '0');
  const alice = `alice${tag}`; // 11 chars, matches devName(): /^[a-z0-9_-]{2,16}$/
  const bob = `bob${tag}`;
  let code = '';
  let startInfo = null;
  const flow = [];
  const add = (name, fn) => flow.push({ name, fn });

  add('room: alice creates a room', async () => {
    const out = await apiCall('/api/rooms', {
      user: alice, method: 'POST',
      body: { name: 'Smoke Run', mode: 'anarchy', map: 'arena', difficulty: 'pilot', maxPlayers: 4, killLimit: 10, roundMinutes: 6, botCount: 0, isPrivate: false, callsign: 'Smoke Alice' },
    });
    expectStatus(out, [200, 201], 'create room');
    const data = parseJson(out.text);
    expect(data?.room && /^[A-Z0-9]{4}$/.test(data.room.code || ''), `create room returned no 4-character code: ${out.text.slice(0, 160)}`);
    expect(Array.isArray(data.room.members) && data.room.members.length === 1, `new room should have 1 member, got ${data.room.members?.length}`);
    expect(data.room.isHost === true, 'creator should be the host');
    code = data.room.code;
    return `code ${code}`;
  });

  add('room: bob joins with the code', async () => {
    const out = await apiCall(`/api/rooms/${code}/join`, { user: bob, method: 'POST', body: { callsign: 'Smoke Bob' } });
    expectStatus(out, 200, 'join room');
    const members = parseJson(out.text)?.room?.members || [];
    expect(members.length === 2, `room should list 2 members, got ${members.length}`);
    expect(members.some((m) => m.callsign === 'Smoke Bob' && m.self), 'bob is not listed as self in the room');
    return `${members.length} members`;
  });

  add('room: bob reads the room', async () => {
    const out = await apiCall(`/api/rooms/${code}`, { user: bob });
    expectStatus(out, 200, 'get room');
    const room = parseJson(out.text)?.room;
    const names = (room?.members || []).map((m) => m.callsign).sort();
    expect(room?.members?.length === 2, `expected 2 members, got ${room?.members?.length}`);
    expect(names.includes('Smoke Alice') && names.includes('Smoke Bob'), `unexpected roster: ${names.join(', ')}`);
    expect(room.isHost === false, 'bob should not be host');
    return `roster: ${names.join(' + ')}`;
  });

  add('room: alice saves host settings', async () => {
    const out = await apiCall(`/api/rooms/${code}/settings`, {
      user: alice, method: 'POST',
      body: {
        mode: 'team', map: 'circuit', difficulty: 'cadet', maxPlayers: 4, killLimit: 10, roundMinutes: 6, botCount: 0,
        relays: true, objective: 'core', boss: false, hazards: false, isPrivate: false, autoStart: false, autoRematch: false,
      },
    });
    expectStatus(out, 200, 'save settings');
    const room = parseJson(out.text)?.room;
    expect(room?.mode === 'team' && room?.map === 'circuit' && room?.difficulty === 'cadet', `settings not applied: mode=${room?.mode} map=${room?.map} difficulty=${room?.difficulty}`);
    return `mode ${room.mode}, map ${room.map}, difficulty ${room.difficulty}`;
  });

  add('room: bob readies up', async () => {
    const out = await apiCall(`/api/rooms/${code}/ready`, { user: bob, method: 'POST', body: { ready: true } });
    expectStatus(out, 200, 'ready');
    const data = parseJson(out.text);
    const bobRow = (data?.room?.members || []).find((m) => m.callsign === 'Smoke Bob');
    expect(bobRow?.ready === true, 'bob is not marked ready');
    expect(!data?.start, 'auto-start is off, but ready returned a start payload');
    return 'ready flag set';
  });

  add('room: alice starts the match', async () => {
    const out = await apiCall(`/api/rooms/${code}/start`, { user: alice, method: 'POST', body: {} });
    expectStatus(out, 200, 'start room');
    const data = parseJson(out.text);
    startInfo = data?.start || null;
    expect(startInfo && Number.isFinite(startInfo.matchId) && startInfo.matchId >= 1, `start payload missing matchId: ${out.text.slice(0, 160)}`);
    expect(Number.isFinite(startInfo.seed) && startInfo.seed > 0, 'start payload missing seed');
    expect(startInfo.mode === 'team' && startInfo.mapId === 'circuit', `start payload has mode=${startInfo.mode} mapId=${startInfo.mapId}`);
    expect(data.room?.status === 'playing', `room status should be playing, got ${data.room?.status}`);
    return `matchId ${startInfo.matchId}, seed ${startInfo.seed}, map ${startInfo.mapId}`;
  });

  add('room: state shows the live match', async () => {
    const out = await apiCall(`/api/rooms/${code}`, { user: bob });
    expectStatus(out, 200, 'get room after start');
    const room = parseJson(out.text)?.room;
    expect(room?.status === 'playing', `expected status playing, got ${room?.status}`);
    expect(room?.matchId === startInfo?.matchId, `matchId mismatch: ${room?.matchId} vs ${startInfo?.matchId}`);
    return `status playing, matchId ${room.matchId}`;
  });

  add('realtime: alice and bob get room tickets', async () => {
    for (const user of [alice, bob]) {
      const out = await apiCall('/api/realtime/ticket', { user, method: 'POST', body: { room: `room:${code}` } });
      expectStatus(out, 200, `ticket for ${user}`);
      const data = parseJson(out.text);
      expect(typeof data?.websocketUrl === 'string' && /^wss?:\/\//.test(data.websocketUrl), `ticket has no websocketUrl: ${out.text.slice(0, 160)}`);
    }
    return '2 tickets issued';
  });

  add('safety: alice reports bob', async () => {
    const out = await apiCall('/api/reports', { user: alice, method: 'POST', body: { target: 'Smoke Bob', reason: 'abuse', room: code } });
    expectStatus(out, 200, 'report');
    expect(parseJson(out.text)?.ok === true, `unexpected report response: ${out.text.slice(0, 160)}`);
    return 'report accepted';
  });

  add('room: both pilots leave and access closes', async () => {
    const leaveBob = await apiCall(`/api/rooms/${code}/leave`, { user: bob, method: 'POST', body: {} });
    expectStatus(leaveBob, 200, 'bob leave');
    const leaveAlice = await apiCall(`/api/rooms/${code}/leave`, { user: alice, method: 'POST', body: {} });
    expectStatus(leaveAlice, 200, 'alice leave');
    const after = await apiCall(`/api/rooms/${code}`, { user: alice });
    expect([403, 404].includes(after.res.status), `room should be closed to alice after leaving, got HTTP ${after.res.status}: ${after.text.slice(0, 160)}`);
    return 'both left, room access closed';
  });

  let blockedBy = '';
  for (const step of flow) {
    if (blockedBy) { skip(step.name, `blocked by "${blockedBy}"`); continue; }
    try {
      pass(step.name, (await step.fn()) || '');
    } catch (err) {
      fail(step.name, err.message || String(err));
      blockedBy = step.name;
    }
  }
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (err) { console.error(`smoke: ${err.message}`); usage(); process.exit(2); }
  requestTimeout = opts.timeout;

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => { killChild(devChild, 'SIGTERM'); process.exit(signal === 'SIGINT' ? 130 : 143); });
  }

  const started = Date.now();
  let fatal = '';
  try {
    if (opts.local) {
      console.log(`Deep Descent smoke test (local) -> ${LOCAL_BASE}`);
      await ensureLocalServer();
      await runStaticChecks(LOCAL_BASE);
      await runRoomFlow();
    } else {
      console.log(`Deep Descent smoke test -> ${opts.url}`);
      await runStaticChecks(opts.url);
    }
  } catch (err) {
    fatal = err?.message || String(err);
    console.error(`\nsmoke: ${fatal}`);
  } finally {
    await stopDevServer();
  }

  const passed = results.filter((r) => r.status === 'pass').length;
  const failed = results.filter((r) => r.status === 'fail').length;
  const skipped = results.filter((r) => r.status === 'skip').length;
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\nSmoke summary: ${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped` : ''} in ${seconds}s`);

  if (failed || fatal) {
    if (opts.local && !serverReused && devLog.length) {
      console.log('--- dev server log (tail) ---');
      for (const line of devLog.slice(-12)) console.log(line);
    }
    const unavailable = results.some((r) => r.status === 'fail' && /site unavailable|HTTP 502/i.test(r.detail));
    if (unavailable) console.log('Hint: an HTTP 502 with "Site unavailable" comes from the hosting layer, not the app. Redeploy the production site, then run the smoke test again.');
    process.exitCode = 1;
  }
}

await main();
