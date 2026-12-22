// Local development: helper Durable Object Worker on :8788 and the app Worker on :8787.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { ROOT, buildAll } from './build.mjs';

await buildAll();
const bin = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const children = [];
function start(args, label) {
  const child = spawn(process.execPath, [bin, ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  const prefix = (line) => process.stdout.write(`[${label}] ${line}\n`);
  child.stdout.on('data', (d) => String(d).split(/\r?\n/).filter(Boolean).forEach(prefix));
  child.stderr.on('data', (d) => String(d).split(/\r?\n/).filter(Boolean).forEach(prefix));
  child.on('exit', (code) => { if (code && !stopping) { console.error(`[${label}] exited with code ${code}`); shutdown(code); } });
  children.push(child);
  return child;
}
let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) { try { c.kill('SIGTERM'); } catch { /* ignore */ } }
  setTimeout(() => process.exit(code), 400);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

start(['dev', '--local', '-c', 'freebuff-realtime/wrangler.jsonc', '--ip', '127.0.0.1', '--port', '8788', '--inspector-port', '9230'], 'realtime');
start(['dev', '--local', '-c', 'wrangler.jsonc', '--ip', '127.0.0.1', '--port', '8787', '--inspector-port', '9229'], 'app');
