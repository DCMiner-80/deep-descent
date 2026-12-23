// Build the browser bundle, CSS/fonts and the bundled Worker into dist/.
import { build } from 'esbuild';
import { rm, mkdir, cp, readdir, stat, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function dirSize(dir) {
  let total = 0;
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    total += ent.isDirectory() ? await dirSize(p) : (await stat(p)).size;
  }
  return total;
}

async function stampServiceWorker(pub) {
  const swPath = path.join(pub, 'sw.js');
  if (!existsSync(swPath)) throw new Error('Build is missing public/sw.js.');
  const sw = await readFile(swPath, 'utf8');
  if (!sw.includes('__DD_BUILD__')) throw new Error('public/sw.js must contain the __DD_BUILD__ placeholder.');
  const hash = createHash('sha256');
  for (const name of ['app.js', 'app.css', 'index.html']) {
    hash.update(await readFile(path.join(pub, name)));
  }
  const buildId = hash.digest('hex').slice(0, 12);
  await writeFile(swPath, sw.replaceAll('__DD_BUILD__', buildId));
  return buildId;
}

export async function buildAll({ quiet = false } = {}) {
  const dist = path.join(ROOT, 'dist');
  const pub = path.join(dist, 'public');
  await rm(dist, { recursive: true, force: true });
  await mkdir(pub, { recursive: true });

  // Static shell
  await cp(path.join(ROOT, 'public', 'index.html'), path.join(pub, 'index.html'));
  for (const extra of await readdir(path.join(ROOT, 'public'))) {
    if (extra === 'index.html') continue;
    await cp(path.join(ROOT, 'public', extra), path.join(pub, extra), { recursive: true });
  }

  // Browser app + imported CSS + fonts
  await build({
    absWorkingDir: ROOT,
    entryPoints: ['src/client/main.js'],
    outdir: 'dist/public',
    entryNames: 'app',
    assetNames: 'assets/[name]-[hash]',
    bundle: true,
    format: 'esm',
    target: ['es2020'],
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' },
    logLevel: 'warning',
  });

  // Cloudflare Worker API + auth + realtime ticket helpers
  await build({
    absWorkingDir: ROOT,
    entryPoints: ['src/worker.js'],
    outfile: 'dist/worker.js',
    bundle: true,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    target: ['es2022'],
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'warning',
  });

  // Give the service worker a cache name that changes with every build.
  const buildId = await stampServiceWorker(pub);

  const expected = ['index.html', 'app.js', 'app.css', 'sw.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'];
  const missing = expected.filter((name) => !existsSync(path.join(pub, name)));
  if (missing.length || !existsSync(path.join(dist, 'worker.js'))) {
    throw new Error(`Build finished without the expected output files${missing.length ? `: ${missing.join(', ')}` : ''}.`);
  }
  if (!quiet) {
    const kb = async (p) => `${(await stat(p)).size} B`;
    console.log(`built dist/public/app.js (${await kb(path.join(pub, 'app.js'))}), app.css (${await kb(path.join(pub, 'app.css'))})`);
    console.log(`built dist/worker.js (${await kb(path.join(dist, 'worker.js'))})`);
    console.log(`built dist/public/sw.js (cache dd-${buildId})`);
    console.log(`public total: ${(await dirSize(pub) / 1024).toFixed(1)} KiB`);
  }
  return { dist, pub, buildId };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildAll().catch((err) => { console.error(err); process.exit(1); });
}
