// Copy the built browser game (dist/public) into desktop/web so the desktop app can play offline.
import { rm, mkdir, cp, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DESKTOP_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DESKTOP_DIR, '..');
const SRC = path.join(ROOT, 'dist', 'public');
const DEST = path.join(DESKTOP_DIR, 'web');

if (!existsSync(path.join(SRC, 'index.html'))) {
  console.error('Missing dist/public/index.html. Run npm run build in the repo root first.');
  process.exit(1);
}

async function measure(dir) {
  let files = 0;
  let bytes = 0;
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      const inner = await measure(p);
      files += inner.files;
      bytes += inner.bytes;
    } else {
      files += 1;
      bytes += (await stat(p)).size;
    }
  }
  return { files, bytes };
}

await rm(DEST, { recursive: true, force: true });
await mkdir(DEST, { recursive: true });
await cp(SRC, DEST, { recursive: true });
const { files, bytes } = await measure(DEST);
console.log(`copied ${files} files (${(bytes / 1024).toFixed(1)} KiB) from dist/public to desktop/web`);
