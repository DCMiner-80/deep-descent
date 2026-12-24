// Desktop offline build: bundled web copy, offline URL rules and release wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const offline = require('../desktop/offline.cjs');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIR = path.join(ROOT, 'desktop', 'web');

test('shouldUseOffline reads the --offline flag and DD_OFFLINE values', () => {
  assert.equal(offline.shouldUseOffline({ argv: ['electron', '.'], env: {} }), false);
  assert.equal(offline.shouldUseOffline({ argv: ['electron', '.', '--offline'], env: {} }), true);
  assert.equal(offline.shouldUseOffline({ argv: [], env: { DD_OFFLINE: '1' } }), true);
  assert.equal(offline.shouldUseOffline({ argv: [], env: { DD_OFFLINE: 'true' } }), true);
  assert.equal(offline.shouldUseOffline({ argv: [], env: { DD_OFFLINE: '0' } }), false);
  assert.equal(offline.shouldUseOffline(), false);
});

test('offlineEntry builds a file URL with ?offline=1 and isBundledFileUrl blocks other origins and traversal', () => {
  const webDir = path.join(os.tmpdir(), 'dd offline web');
  const entry = offline.offlineEntry(webDir);
  assert.equal(entry.file, path.join(webDir, 'index.html'));
  assert.ok(entry.url.startsWith('file:'));
  assert.ok(entry.url.endsWith('/index.html?offline=1'));
  assert.equal(offline.isBundledFileUrl(entry.url, webDir), true);
  assert.equal(offline.isBundledFileUrl(pathToFileURL(path.join(webDir, 'app.js')).href, webDir), true);
  assert.equal(offline.isBundledFileUrl(pathToFileURL(path.join(webDir, 'assets', 'a.woff2')).href, webDir), true);

  assert.equal(offline.isBundledFileUrl('https://deep-descent-x0e4wn.freebuff.site/index.html', webDir), false);
  assert.equal(offline.isBundledFileUrl('https://deep-descent-x0e4wn.freebuff.site/?offline=1', webDir), false);
  assert.equal(offline.isBundledFileUrl(pathToFileURL(path.join(webDir, '..', 'secret.txt')).href, webDir), false);
  assert.equal(offline.isBundledFileUrl(pathToFileURL(path.resolve(webDir, '..', 'other', 'index.html')).href, webDir), false);
  assert.equal(offline.isBundledFileUrl(pathToFileURL(webDir).href, webDir), false);
  assert.equal(offline.isBundledFileUrl('file:///etc/passwd', webDir), false);
  assert.equal(offline.isBundledFileUrl('not a url', webDir), false);
  assert.equal(offline.isBundledFileUrl('', webDir), false);
  assert.equal(offline.isBundledFileUrl('data:text/html,hi', webDir), false);
});

test('desktop/main.cjs parses and uses the offline helpers', async () => {
  const mainPath = path.join(ROOT, 'desktop', 'main.cjs');
  execFileSync(process.execPath, ['--check', mainPath], { stdio: 'pipe' });
  const src = await readFile(mainPath, 'utf8');
  assert.match(src, /require\('\.\/offline\.cjs'\)/);
  assert.match(src, /offlineEntry\(WEB_DIR\)/);
  assert.match(src, /isBundledFileUrl/);
  assert.match(src, /shouldUseOffline\(\)/);
  assert.match(src, /did-fail-load/);
  assert.match(src, /contextIsolation: true, nodeIntegration: false, sandbox: true/);
});

test('desktop package.json ships the bundled web copy and runs prepare-offline before builds', async () => {
  const pkg = JSON.parse(await readFile(path.join(ROOT, 'desktop', 'package.json'), 'utf8'));
  assert.deepEqual(pkg.main, 'main.cjs');
  assert.ok(pkg.build.files.includes('web/**'), 'web/** must be packaged');
  assert.ok(pkg.build.files.includes('offline.cjs'), 'offline.cjs must be packaged');
  assert.ok(pkg.build.files.includes('main.cjs'));
  for (const name of ['prepare:web', 'predist:win', 'predist:linux', 'predist:mac']) {
    assert.match(String(pkg.scripts[name] || ''), /prepare-offline\.mjs/, `${name} runs prepare-offline.mjs`);
  }
  assert.match(pkg.scripts['prepare:web'], /prepare-offline\.mjs/);
});

test('release workflow builds the web bundle before the desktop app', async () => {
  const yml = await readFile(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  const webStep = yml.indexOf('name: Build web bundle');
  const desktopStep = yml.indexOf('name: Build desktop app');
  assert.ok(webStep > 0, 'workflow has a Build web bundle step');
  assert.ok(desktopStep > webStep, 'web build runs before the desktop build');
  const between = yml.slice(webStep, desktopStep);
  assert.match(between, /run: npm run build/);
  assert.match(yml.slice(0, webStep), /run: npm ci/);
  assert.match(yml.slice(0, desktopStep), /working-directory: desktop/);
});

test('prepare-offline copies dist/public into desktop/web', async () => {
  if (!existsSync(path.join(ROOT, 'dist', 'public', 'index.html'))) {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], { cwd: ROOT, stdio: 'pipe' });
  }
  const out = execFileSync(process.execPath, [path.join(ROOT, 'desktop', 'prepare-offline.mjs')], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /copied \d+ files/);
  for (const name of ['index.html', 'app.js', 'app.css', 'sw.js', 'manifest.webmanifest']) {
    assert.ok(existsSync(path.join(WEB_DIR, name)), `desktop/web/${name} exists`);
  }
});
