// Schema bootstrap hardening: static assets and health never touch the DB, DDL runs in one batch,
// a transient first failure is retried once, and a final failure still fails API routes with server_error.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, req } from './helpers/fake-d1.mjs';

// Fresh worker module per test so the cached schema promise does not leak between cases.
const loadWorker = (tag) => import(new URL(`../src/worker.js?schema-case=${tag}`, import.meta.url).href);

function countingEnv(options = {}) {
  const { env } = makeEnv(options);
  const base = env.DB;
  const batches = [];
  let prepareCalls = 0;
  env.DB = {
    prepare(sql) {
      prepareCalls++;
      return base.prepare(sql);
    },
    batch(stmts) {
      batches.push(stmts.map((s) => s.sql));
      return options.onBatch ? options.onBatch(stmts, base) : base.batch(stmts);
    },
  };
  return { env, batches, prepareCalls: () => prepareCalls };
}

test('health and static assets never touch the database', async () => {
  const worker = (await loadWorker('no-db')).default;
  const boom = () => { throw new Error('DB must not be used'); };
  const env = {
    DEV_GUEST_AUTH: 'true', APP_ORIGIN: 'http://127.0.0.1:8787',
    DB: { prepare: boom, batch: boom },
    ASSETS: { fetch: async () => new Response('asset body', { status: 200, headers: { 'Content-Type': 'text/plain' } }) },
  };
  const health = await worker.fetch(req('/api/health'), env);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
  for (const path of ['/', '/app.js', '/assets/ship.woff2']) {
    const res = await worker.fetch(req(path), env);
    assert.equal(res.status, 200, `static ${path}`);
    assert.equal(await res.text(), 'asset body');
  }
});

test('schema DDL runs in one DB.batch call on a DB API route', async () => {
  const worker = (await loadWorker('batch')).default;
  const { env, batches, prepareCalls } = countingEnv({ run: [[/INSERT OR IGNORE INTO active_pilot_days/i, () => ({ meta: { changes: 1 } })]] });
  const res = await worker.fetch(req('/api/session', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  assert.equal(batches.length, 1, 'SCHEMA should be sent as a single batch');
  const schemaSql = batches[0];
  assert.ok(schemaSql.length >= 30, `expected the full schema in the batch, got ${schemaSql.length}`);
  assert.ok(schemaSql.every((sql) => /^CREATE (TABLE|INDEX|UNIQUE INDEX)/i.test(sql)), 'batch holds only CREATE statements');
  assert.ok(schemaSql.some((sql) => /CREATE TABLE IF NOT EXISTS users/i.test(sql)));
  // Statements are prepared for the batch, not run one by one before it.
  assert.ok(prepareCalls() >= schemaSql.length);
});

test('schema setup falls back to sequential statements when the DB has no batch', async () => {
  const worker = (await loadWorker('sequential')).default;
  const { env } = makeEnv({ run: [[/INSERT OR IGNORE INTO active_pilot_days/i, () => ({ meta: { changes: 1 } })]] });
  env.DB.batch = undefined;
  const res = await worker.fetch(req('/api/session', { user: 'alice' }), env);
  assert.equal(res.status, 200);
});

test('a transient schema failure is retried once and the request succeeds', async () => {
  const worker = (await loadWorker('retry')).default;
  let attempts = 0;
  const { env, batches } = countingEnv({
    onBatch: (stmts, base) => {
      attempts++;
      if (attempts === 1) throw new Error('D1 cold start');
      return base.batch(stmts);
    },
  });
  const res = await worker.fetch(req('/api/session', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  assert.equal(attempts, 2, 'one failed attempt plus one retry');
  assert.equal(batches.length, 2);
});

test('a persistent schema failure returns server_error for API routes, keeps health and assets up, and is not cached', async () => {
  const worker = (await loadWorker('persistent')).default;
  let attempts = 0;
  const { env } = countingEnv({
    onBatch: () => { attempts++; throw new Error('D1 unavailable'); },
  });
  env.ASSETS = { fetch: async () => new Response('asset body', { status: 200 }) };

  const api = await worker.fetch(req('/api/session', { user: 'alice' }), env);
  assert.equal(api.status, 500);
  assert.deepEqual(await api.json(), { error: 'server_error' });
  assert.equal(attempts, 2, 'initial try plus one retry');

  const health = await worker.fetch(req('/api/health'), env);
  assert.equal(health.status, 200);
  const asset = await worker.fetch(req('/'), env);
  assert.equal(asset.status, 200);
  assert.equal(await asset.text(), 'asset body');
  assert.equal(attempts, 2, 'health and assets must not trigger schema setup');

  // The rejected promise was not cached: the next API request tries again.
  const again = await worker.fetch(req('/api/session', { user: 'alice' }), env);
  assert.equal(again.status, 500);
  assert.equal(attempts, 4);
});
