#!/usr/bin/env node
// Build the guest portal pack: a ZIP of dist/public with index.html at the root,
// plus copy-ready itch.io page text. No extra dependencies.
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MAX_FILES = 1000;
export const MAX_FILE_BYTES = 200 * 1024 * 1024; // itch.io per-file limit
export const MAX_TOTAL_BYTES = 500 * 1024 * 1024; // itch.io extracted limit
export const PORTAL_FLAG_SCRIPT = '<script>window.__DD_PORTAL__=true;</script>';

// Force guest portal mode in the packed index.html only; dist/public stays unchanged.
export function applyPortalIndexHtml(html) {
  const src = String(html ?? '');
  if (src.includes('__DD_PORTAL__')) return src;
  const m = /<head\b[^>]*>/i.exec(src);
  if (m) return src.slice(0, m.index + m[0].length) + '\n  ' + PORTAL_FLAG_SCRIPT + src.slice(m.index + m[0].length);
  return PORTAL_FLAG_SCRIPT + '\n' + src;
}

let crcTable = null;
function getCrcTable() {
  if (crcTable) return crcTable;
  crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  return crcTable;
}

export function crc32(buf) {
  const table = getCrcTable();
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const d = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((Math.floor(d.getSeconds() / 2)) & 0x1f);
  const day = (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time: time & 0xffff, date: day & 0xffff };
}

// entries: [{ name: 'index.html', data: Buffer }] -> Buffer with a valid ZIP archive.
export function createZipBuffer(entries, { date = new Date() } = {}) {
  if (!Array.isArray(entries) || !entries.length) throw new Error('ZIP needs at least one entry.');
  const seen = new Set();
  const { time, date: dosDate } = dosDateTime(date);
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const raw of entries) {
    const name = String(raw && raw.name ? raw.name : '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!name || name.includes('..')) throw new Error(`Invalid ZIP entry name: ${raw && raw.name}`);
    if (seen.has(name)) throw new Error(`Duplicate ZIP entry: ${name}`);
    seen.add(name);
    const data = Buffer.isBuffer(raw.data) ? raw.data : Buffer.from(raw.data ?? '');
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const deflated = deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const method = useDeflate ? 8 : 0;
    const body = useDeflate ? deflated : data;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031e, 4); // made by: Unix, version 3.0
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(dosDate, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cd, nameBuf]));
    offset += local.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

// Read a ZIP archive back into [{ name, data, method }]. Used by tests and --list.
export function listZipEntries(zipBuffer) {
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) throw new Error('Not a ZIP archive.');
  let eocdAt = -1;
  for (let i = zipBuffer.length - 22; i >= Math.max(0, zipBuffer.length - 22 - 0xffff); i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) { eocdAt = i; break; }
  }
  if (eocdAt < 0) throw new Error('ZIP end record not found.');
  const count = zipBuffer.readUInt16LE(eocdAt + 10);
  const cdSize = zipBuffer.readUInt32LE(eocdAt + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdAt + 16);
  if (cdOffset + cdSize > zipBuffer.length) throw new Error('ZIP central directory is out of range.');
  const out = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (zipBuffer.readUInt32LE(p) !== 0x02014b50) throw new Error('Bad ZIP central directory entry.');
    const method = zipBuffer.readUInt16LE(p + 10);
    const crc = zipBuffer.readUInt32LE(p + 16);
    const compSize = zipBuffer.readUInt32LE(p + 20);
    const size = zipBuffer.readUInt32LE(p + 24);
    const nameLen = zipBuffer.readUInt16LE(p + 28);
    const extraLen = zipBuffer.readUInt16LE(p + 30);
    const commentLen = zipBuffer.readUInt16LE(p + 32);
    const localAt = zipBuffer.readUInt32LE(p + 42);
    const name = zipBuffer.slice(p + 46, p + 46 + nameLen).toString('utf8');
    if (zipBuffer.readUInt32LE(localAt) !== 0x04034b50) throw new Error('Bad ZIP local header.');
    const localNameLen = zipBuffer.readUInt16LE(localAt + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localAt + 28);
    const dataAt = localAt + 30 + localNameLen + localExtraLen;
    const raw = zipBuffer.slice(dataAt, dataAt + compSize);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    if (data.length !== size) throw new Error(`ZIP size mismatch for ${name}.`);
    if (crc32(data) !== crc) throw new Error(`ZIP checksum mismatch for ${name}.`);
    out.push({ name, data, method, size, crc });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function walkFiles(dir, base = dir, out = []) {
  const ents = await readdir(dir, { withFileTypes: true });
  for (const ent of ents) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) await walkFiles(full, base, out);
    else if (ent.isFile()) out.push({ name: path.relative(base, full).split(path.sep).join('/'), full });
  }
  return out;
}

export function itchPageMarkdown({ files = 0, bytes = 0, version = '' } = {}) {
  const sizeNote = files ? `\n\n---\nBuild pack: ${files} files, ${(bytes / (1024 * 1024)).toFixed(1)} MB uncompressed${version ? ` (v${version})` : ''}.` : '';
  return `# Deep Descent — itch.io page copy

**Title:** Deep Descent
**Kind:** HTML5 game (upload \`deep-descent-portal.zip\`, \`index.html\` at the root)
**Price:** Free (donations optional)
**Tags:** 6DOF, Descent-like, shooter, multiplayer, co-op, browser, sci-fi, retro

## Short description

A free browser 6DOF mine shooter for up to 8 pilots. Raid the Leviathan, pull off a Core Heist, charge ship ultimates, survive mine events and escape the meltdown.

## Long description

Deep Descent is a browser-based 3D six-degrees-of-freedom (6DOF) shooter inspired by classic Descent games. There is no gravity and no brakes: thrust, strafe, roll, pitch and yaw through five underground mine layouts. Version 1.3.0 (Build 2.8) adds the Leviathan Raid, Core Heist, ship ultimates, weapon evolutions, mine events and destructible props.

Play solo against bot pilots with no account. Sign-in is not needed to start: press Play now and the guided first run teaches the controls. Online rooms, friends, saved progress, leaderboards and the weekly World Eater raid use a free sign-in on the main site.

**Modes**
- Mine Run: co-op for up to 8 pilots. Break the shield relays, destroy the reactor and escape before the meltdown. Revive downed allies or rebuild at the bay.
- Leviathan Raid: co-op for up to 8 pilots. Break the shield relays to wake the Leviathan, bring it down through three phases while it calls in escorts, then escape the meltdown. Works offline and online.
- Anarchy and Team Anarchy: free-for-all or Cyan Squad vs Orange Squad with named bot pilots when seats are open.
- Survival: hold the reactor through ten robot waves. Wave 10 is Sudden Death: a Core Warden Prime boss and its escorts.
- Expedition: chain 3 or 5 mines and carry your upgrades and shield damage.
- Practice range and Flight School: learn six-axis flight at your own pace (home screen on the main site).

**Features**
- Core Heist objective: break the relays, pull the reactor core loose and carry it to the landing bay. The carrier flies slower, and the reactor cannot be destroyed instead. Playable in online Mine Run rooms on the main site, and as an Expedition stage offline.
- Ship ultimates: damage dealt charges a meter. When it is full, press B to fire your class ultimate: Scout Phase Dash, Vanguard Aegis Dome or Juggernaut Quake Slam.
- Weapon evolutions: a weapon that reaches level 5 evolves for the rest of the run (for example Pulse Laser becomes Twin Storm and Railgun becomes Nova Lance). The deciding blow gets a short slow-motion finisher shot.
- Mine events and props: blackout, cave-in, gravity surge and lava surge events. Fuel tanks explode when shot and supply crates pay score.
- World Eater community raid: on the main site, every finished online run with a verified replay deals damage to the shared weekly boss. Deal 2,500 damage in a week to earn the World Eater badge.
- 5 mine layouts: Abyss Mine, Foundry Ring, Crossfire, Glass Trench and Cinder Spire.
- 3 ship classes, 3 weapon loadouts, 8 weapons and upgrade cards.
- 9 robot types, hazards, objectives and the three-phase Core Warden Prime boss.
- Mine of the Day, weekly community mine, share-a-seed challenges and a daily rival ghost.
- Season reward track, cosmetics, daily and weekly challenges.
- 3 languages (English, Spanish, Portuguese), colour palettes, key rebinding, gamepad and touch controls.
- Original retro synth soundtrack and sound effects, generated at runtime.

**Portal build note:** this pack is the guest build. The bundled index.html forces guest mode automatically, so no query flag is needed. Play now (the guided first run), offline solo (including Leviathan Raid and Survival) and Expedition work with no account; Expedition stages can include Core Heist. Ship ultimates, weapon evolutions, mine events and props work offline. Sign-in, online rooms (Core Heist in room settings, drop-in and 3D spectate), the live watch link, the World Eater community raid, Practice range, Flight School and community links are hidden or disabled in this build; play them on the main site.

## Controls

| Input | Action |
| --- | --- |
| W A S D | Thrust forward/back, strafe left/right |
| Space / C | Ascend / descend |
| Q / E | Roll left / right |
| Mouse / arrow keys | Pitch and yaw |
| Shift | Afterburner |
| Left / right mouse | Fire primary / secondary |
| 1 2 3 4 / X | Select primary / cycle secondary |
| F | Flare |
| B | Fire your ship's ultimate when the meter is full |
| Tab or M | Tactical map |
| Enter | Chat |
| Esc | Pause and settings |

## Credits

Created by developer **Doug Cimini** (a.k.a. ~Z3r0~Divisi0n~3rr0r~).
Built with Three.js, esbuild and Web Audio. Deep Descent is a fan-style project inspired by the classic Descent series and is not affiliated with the original rights holders.

## Links

- Play free in the browser: https://deep-descent-x0e4wn.freebuff.site
- Source code: https://github.com/DCMiner-80/deep-descent
- Desktop downloads: https://github.com/DCMiner-80/deep-descent/releases/latest

## Screenshots and trailer

Use six 1600x900 screenshots and the 29-second trailer from the main site Media section. Gallery order: Leviathan Raid, ship ultimates, mine events, Core Heist, World Eater, solo Anarchy.${sizeNote}
`;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const skipBuild = args.has('--skip-build');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (!skipBuild) {
    const { buildAll } = await import('./build.mjs');
    await buildAll();
  }
  const pub = path.join(root, 'dist', 'public');
  const files = await walkFiles(pub);
  const index = files.find((f) => f.name === 'index.html');
  if (!index) throw new Error('dist/public/index.html is missing. Run npm run build first.');
  if (files.length > MAX_FILES) throw new Error(`Too many files for itch.io: ${files.length} (limit ${MAX_FILES}).`);
  let total = 0;
  const entries = [];
  for (const f of files) {
    const info = await stat(f.full);
    if (info.size > MAX_FILE_BYTES) throw new Error(`File is over the 200 MB portal limit: ${f.name} (${info.size} bytes).`);
    total += info.size;
    let data = await readFile(f.full);
    if (f.name === 'index.html') data = Buffer.from(applyPortalIndexHtml(data.toString('utf8')), 'utf8');
    entries.push({ name: f.name, data });
  }
  if (total > MAX_TOTAL_BYTES) throw new Error(`Extracted build is over the 500 MB portal limit (${total} bytes).`);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const zip = createZipBuffer(entries);
  const outDir = path.join(root, 'dist', 'portal');
  await mkdir(outDir, { recursive: true });
  const zipPath = path.join(outDir, 'deep-descent-portal.zip');
  await writeFile(zipPath, zip);
  let version = '';
  try {
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    version = pkg.version || '';
  } catch { /* version is optional */ }
  const pagePath = path.join(outDir, 'ITCH_PAGE.md');
  await writeFile(pagePath, itchPageMarkdown({ files: entries.length, bytes: total, version }));
  console.log(`portal files: ${entries.length}`);
  console.log(`extracted: ${(total / (1024 * 1024)).toFixed(2)} MB`);
  console.log(`zip: ${zipPath} (${(zip.length / (1024 * 1024)).toFixed(2)} MB)`);
  console.log(`page copy: ${pagePath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err && err.message ? err.message : err); process.exitCode = 1; });
}
