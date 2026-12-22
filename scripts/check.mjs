// Syntax checks, HTML/HUD id consistency and a production build.
import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, buildAll } from './build.mjs';

const files = [];
async function walk(dir) {
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) await walk(p);
    else if (p.endsWith('.js')) files.push(p);
  }
}
await walk(path.join(ROOT, 'src'));

let failed = 0;
for (const f of files.sort()) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (err) {
    failed++;
    console.error(`syntax error in ${path.relative(ROOT, f)}\n${err.stderr?.toString() || err.message}`);
  }
}
console.log(`syntax: ${files.length - failed}/${files.length} files passed`);

// Verify every HUD element the game engine asks for exists in the HTML shell.
const html = await readFile(path.join(ROOT, 'public/index.html'), 'utf8');
const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const game = await readFile(path.join(ROOT, 'src/game/game.js'), 'utf8');
const camel = (id) => id.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const requested = new Set();
for (const m of game.matchAll(/dom\.([a-zA-Z][a-zA-Z0-9]*)/g)) requested.add(m[1]);
const missing = [];
for (const key of requested) {
  if (key === 'hud' || key === 'dom') continue;
  const kebab = key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
  if (!htmlIds.has(key) && !htmlIds.has(kebab)) missing.push(key);
}
for (const m of game.matchAll(/setVisible\('([^']+)'/g)) if (!htmlIds.has(m[1])) missing.push(m[1]);
if (missing.length) {
  failed++;
  console.error(`HUD ids missing from public/index.html: ${[...new Set(missing)].join(', ')}`);
} else {
  console.log(`hud ids: ${requested.size} dom references matched in HTML`);
}

// Catch calls to methods that the Game class never defines (a runtime crash otherwise).
const gameDefs = new Set([...game.matchAll(/^  (?:async )?([a-zA-Z_$][\w$]*)\s*\(/gm)].map((m) => m[1]));
const missingMethods = [...new Set([...game.matchAll(/this\.([a-zA-Z_$][\w$]*)\s*\(/g)].map((m) => m[1]))]
  .filter((k) => !gameDefs.has(k) && !['call', 'apply', 'bind'].includes(k));
if (missingMethods.length) {
  failed++;
  console.error(`Game calls undefined methods: ${missingMethods.join(', ')}`);
} else {
  console.log('game methods: all this.* calls resolve');
}

try {
  await buildAll({ quiet: true });
  console.log('build: ok');
} catch (err) {
  failed++;
  console.error('build failed:', err.message || err);
}
process.exit(failed ? 1 : 0);
