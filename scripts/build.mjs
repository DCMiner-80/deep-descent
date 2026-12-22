// Build the browser bundle, CSS/fonts and the bundled Worker into dist/.
import { build } from 'esbuild';
import { rm, mkdir, cp, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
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

  if (!existsSync(path.join(pub, 'index.html')) || !existsSync(path.join(pub, 'app.js')) || !existsSync(path.join(pub, 'app.css')) || !existsSync(path.join(dist, 'worker.js'))) {
    throw new Error('Build finished without the expected output files.');
  }
  if (!quiet) {
    const kb = async (p) => `${(await stat(p)).size} B`;
    console.log(`built dist/public/app.js (${await kb(path.join(pub, 'app.js'))}), app.css (${await kb(path.join(pub, 'app.css'))})`);
    console.log(`built dist/worker.js (${await kb(path.join(dist, 'worker.js'))})`);
    console.log(`public total: ${(await dirSize(pub) / 1024).toFixed(1)} KiB`);
  }
  return { dist, pub };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildAll().catch((err) => { console.error(err); process.exit(1); });
}
