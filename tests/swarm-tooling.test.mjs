// Tooling checks for the growth release: watch page, portal ZIP pack, Discord digest,
// workflows and docs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  crc32, createZipBuffer, listZipEntries, itchPageMarkdown, applyPortalIndexHtml, MAX_FILES,
} from '../scripts/portal-pack.mjs';
import { DICTS } from '../src/client/i18n.js';
import {
  formatDigest, pickAutoKind, normalizeSite, mapName, modifierName, postWebhook, DEFAULT_SITE,
} from '../scripts/discord-digest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFile(path.join(ROOT, rel), 'utf8');

test('portal pack forces guest mode in the zipped index.html', () => {
  const html = '<!doctype html><html><head><title>Deep Descent</title></head><body><script type="module" src="./app.js"></script></body></html>';
  const once = applyPortalIndexHtml(html);
  assert.match(once, /<head>\s*<script>window\.__DD_PORTAL__=true;<\/script>/);
  assert.equal(applyPortalIndexHtml(once), once, 'idempotent');
  const noHead = applyPortalIndexHtml('<body>hi</body>');
  assert.ok(noHead.startsWith('<script>window.__DD_PORTAL__=true;</script>'));
  const zip = createZipBuffer([{ name: 'index.html', data: Buffer.from(once) }]);
  const entries = listZipEntries(zip);
  assert.equal(entries.length, 1);
  assert.ok(entries[0].data.toString('utf8').includes('__DD_PORTAL__'));
  const page = itchPageMarkdown({ files: 47, bytes: 1024, version: '1.2.0' });
  assert.match(page, /forces guest mode automatically/);
});

test('crc32 matches the standard check value and empty input', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(crc32(Buffer.alloc(0)), 0);
  assert.equal(crc32(Buffer.from('Deep Descent')), crc32(Buffer.from('Deep Descent')));
});

test('createZipBuffer writes a valid archive that listZipEntries reads back', () => {
  const text = Buffer.from('Deep Descent portal pack\n'.repeat(40));
  const binary = Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 37 + 11) % 256));
  const zip = createZipBuffer([
    { name: 'index.html', data: Buffer.from('<!doctype html><title>Deep Descent</title>') },
    { name: 'assets/note.txt', data: text },
    { name: 'assets/data.bin', data: binary },
  ], { date: new Date('2026-12-24T12:00:00Z') });
  assert.equal(zip.slice(0, 4).toString('hex'), '504b0304', 'local file header signature');
  assert.ok(zip.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06])), 'end of central directory signature');
  const entries = listZipEntries(zip);
  assert.equal(entries.length, 3);
  const byName = Object.fromEntries(entries.map((e) => [e.name, e]));
  assert.deepEqual(Object.keys(byName).sort(), ['assets/data.bin', 'assets/note.txt', 'index.html']);
  assert.equal(byName['index.html'].data.toString('utf8'), '<!doctype html><title>Deep Descent</title>');
  assert.equal(byName['assets/note.txt'].data.toString('utf8'), text.toString('utf8'));
  assert.deepEqual(byName['assets/data.bin'].data, binary);
  assert.equal(byName['assets/note.txt'].method, 8, 'text is deflated');
  assert.ok(MAX_FILES >= 1000);
});

test('createZipBuffer rejects bad names and empty archives', () => {
  assert.throws(() => createZipBuffer([]), /at least one/);
  assert.throws(() => createZipBuffer([{ name: '../evil.txt', data: Buffer.from('x') }]), /Invalid/);
  assert.throws(() => createZipBuffer([
    { name: 'a.txt', data: Buffer.from('a') },
    { name: 'a.txt', data: Buffer.from('b') },
  ]), /Duplicate/);
  assert.throws(() => listZipEntries(Buffer.from('not a zip file at all, really')), /ZIP/);
});

test('itch page copy has the upload name, credits and links', () => {
  const md = itchPageMarkdown({ files: 42, bytes: 22 * 1024 * 1024, version: '1.3.0' });
  assert.match(md, /deep-descent-portal\.zip/);
  assert.match(md, /index\.html/);
  assert.match(md, /Doug Cimini/);
  assert.match(md, /https:\/\/deep-descent-x0e4wn\.freebuff\.site/);
  assert.match(md, /42 files/);
});

test('v1.3.0 launch copy covers the expansion in the hero, home strip, launch kit and portal page', async () => {
  const html = await read('public/index.html');
  const kit = await read('docs/launch-kit.md');
  const watch = await read('public/watch.html');
  const card = await read('src/client/resultcard.js');
  const page = itchPageMarkdown({ files: 42, bytes: 22 * 1024 * 1024, version: '1.3.0' });
  const hero = html.slice(html.indexOf('id="hero-overlay"'), html.indexOf('id="home-overlay"'));
  const home = html.slice(html.indexOf('id="home-overlay"'), html.indexOf('id="solo-overlay"'));
  const terms = ['leviathan raid', 'core heist', 'ultimate', 'mine events', 'world eater'];

  // Hero: current manual label, 5 online modes, ultimate key and the launcher lede.
  assert.ok(!hero.includes('v2.7'), 'hero manual label is current');
  assert.match(hero, /<b>5<\/b><span data-i18n="hero\.feat\.modes">online modes<\/span>/);
  assert.match(hero, /<kbd>B<\/kbd>/);
  const heroLede = hero.match(/data-i18n="hero\.lede">([^<]*)</);
  assert.ok(heroLede, 'hero lede has fallback text');
  assert.equal(heroLede[1].replace(/&amp;/g, '&'), DICTS.en['hero.lede'], 'hero fallback matches en');
  for (const term of terms) assert.ok(DICTS.en['hero.lede'].toLowerCase().includes(term), `hero lede mentions ${term}`);
  assert.notEqual(DICTS.es['hero.lede'], DICTS.en['hero.lede'], 'es translates the hero lede');
  assert.notEqual(DICTS.pt['hero.lede'], DICTS.en['hero.lede'], 'pt translates the hero lede');

  // Home: short What's New strip with the five expansion items, translated in all languages.
  const stripMatch = home.match(/<section id="whats-new"[\s\S]*?<\/section>/);
  assert.ok(stripMatch, 'home has the What\'s New strip');
  const strip = stripMatch[0];
  const stripKeys = [
    'whatsNew.title', 'whatsNew.sub',
    'whatsNew.raid.name', 'whatsNew.raid.desc', 'whatsNew.heist.name', 'whatsNew.heist.desc',
    'whatsNew.ult.name', 'whatsNew.ult.desc', 'whatsNew.events.name', 'whatsNew.events.desc',
    'whatsNew.eater.name', 'whatsNew.eater.desc',
  ];
  const fallback = new Map([...strip.matchAll(/data-i18n="([^"]+)">([^<]*)</g)].map((m) => [m[1], m[2].replace(/&amp;/g, '&')]));
  for (const key of stripKeys) {
    assert.ok(strip.includes(`data-i18n="${key}"`), `strip uses ${key}`);
    assert.equal(fallback.get(key), DICTS.en[key], `strip fallback for ${key} matches en`);
    for (const lang of ['en', 'es', 'pt']) assert.ok(DICTS[lang][key] && DICTS[lang][key].trim(), `${lang} has ${key}`);
    assert.notEqual(DICTS.es[key], DICTS.en[key], `es translates ${key}`);
    assert.notEqual(DICTS.pt[key], DICTS.en[key], `pt translates ${key}`);
  }
  for (const term of terms) assert.ok(strip.toLowerCase().includes(term), `strip mentions ${term}`);

  // Launch kit and portal page copy cover the same features and state the guest limits.
  for (const term of terms) {
    assert.ok(kit.toLowerCase().includes(term), `launch kit mentions ${term}`);
    assert.ok(page.toLowerCase().includes(term), `itch page copy mentions ${term}`);
  }
  assert.match(kit, /What is new in v1\.3\.0/);
  assert.match(page, /v1\.3\.0/);
  assert.match(page, /Build 2\.8/);
  assert.match(page, /\| B \| Fire your ship's ultimate/);
  assert.match(page, /Play now \(the guided first run\), offline solo \(including Leviathan Raid and Survival\) and Expedition work with no account/);
  assert.doesNotMatch(page, /Flight School and Practice work with no account/);
  assert.match(page, /Expedition stages can include Core Heist/);

  // Raid is named in the records filter, watch page and result card.
  const recMode = html.slice(html.indexOf('<select id="rec-mode">'), html.indexOf('</select>', html.indexOf('<select id="rec-mode">')));
  assert.ok(recMode.includes('<option value="raid">Leviathan Raid</option>'), 'records filter has Raid');
  assert.ok(watch.includes("raid: 'Leviathan Raid'"), 'watch page names Raid rooms');
  assert.ok(card.includes("raid: 'Leviathan Raid'"), 'result card names Raid runs');
});

test('formatDigest builds daily, weekly and Minenight messages', () => {
  const digest = {
    site: 'https://deep-descent-x0e4wn.freebuff.site/',
    mineNight: {
      active: false,
      start: Date.UTC(2026, 11, 26, 19, 0, 0), end: Date.UTC(2026, 11, 26, 21, 0, 0),
      nextStart: Date.UTC(2026, 11, 26, 19, 0, 0), nextEnd: Date.UTC(2026, 11, 26, 21, 0, 0),
    },
    daily: {
      dayKey: '2026-12-24', mapId: 'abyss', difficulty: 'ace', objective: 'blackbox', modifier: 'hazard', seed: 12345,
      top: [{ name: 'Rook', score: 4200, duration: 2530 }, { name: 'Vega', score: 3100, duration: 1800 }],
    },
    weekly: {
      weekKey: '2026-W52', label: 'Week 52, 2026', mapId: 'spire', difficulty: 'pilot', objective: 'drill', modifier: 'shield', seed: 777,
      top: [{ name: 'Nyx', score: 5100, duration: 1900 }],
    },
  };
  const daily = formatDigest(digest, 'daily');
  assert.match(daily, /MINE OF THE DAY — 2026-12-24/);
  assert.match(daily, /Abyss Mine .* Ace .* Black Box .* Hazard Surge/);
  assert.match(daily, /Seed: 12345/);
  assert.match(daily, /1\. Rook — 4200 pts \(42:10\)/);
  assert.match(daily, /https:\/\/deep-descent-x0e4wn\.freebuff\.site/);

  const weekly = formatDigest(digest, 'weekly');
  assert.match(weekly, /WEEKLY COMMUNITY MINE — Week 52, 2026 \(2026-W52\)/);
  assert.match(weekly, /Cinder Spire .* Pilot .* Hold the Drill .* Thin Shields/);
  assert.match(weekly, /1\. Nyx — 5100 pts/);
  assert.match(weekly, /Mine Night is every Saturday 19:00–21:00 UTC/);

  const reminder = formatDigest(digest, 'minenight');
  assert.match(reminder, /MINE NIGHT — Saturday 19:00–21:00 UTC/);
  assert.match(reminder, /Sat 26 Dec 2026 19:00–21:00 UTC/);
  assert.match(reminder, /Double XP and the Mine Night ship skin/);
  assert.match(reminder, /Weekly mine: Cinder Spire/);
  assert.match(reminder, /https:\/\/deep-descent-x0e4wn\.freebuff\.site/);

  const live = formatDigest({ ...digest, mineNight: { ...digest.mineNight, active: true } }, 'minenight');
  assert.match(live, /MINE NIGHT IS LIVE NOW/);
});

test('formatDigest handles empty boards, long input and bad kinds', () => {
  const empty = formatDigest({ daily: { dayKey: '2026-12-24', mapId: 'arena', difficulty: 'cadet', objective: 'core', modifier: 'none', top: [] } }, 'daily');
  assert.match(empty, /No runs logged yet/);
  assert.match(empty, /Foundry Ring/);
  assert.match(empty, /Standard rules/);
  const long = formatDigest({
    daily: { dayKey: '2026-12-24', mapId: 'abyss', top: Array.from({ length: 20 }, (_, i) => ({ name: `Pilot${i}`, score: 1000 - i, duration: 60 })) },
  }, 'daily');
  assert.ok(long.length <= 1900);
  assert.equal(formatDigest({}, 'daily').includes(DEFAULT_SITE), true);
  assert.throws(() => formatDigest({}, 'hourly'), /Unknown digest kind/);
});

test('digest helpers normalize sites, names and auto kinds', () => {
  assert.equal(normalizeSite('deep-descent-x0e4wn.freebuff.site/'), 'https://deep-descent-x0e4wn.freebuff.site');
  assert.equal(normalizeSite('https://example.com/path/'), 'https://example.com');
  assert.equal(normalizeSite(''), '');
  assert.equal(mapName('trench'), 'Glass Trench');
  assert.equal(modifierName('rail'), 'Railgun Duel');
  assert.equal(modifierName('lowg'), 'Low Gravity');
  assert.equal(pickAutoKind(new Date(Date.UTC(2026, 11, 26, 18, 30, 0))), 'minenight'); // Saturday
  assert.equal(pickAutoKind(new Date(Date.UTC(2026, 11, 26, 19, 30, 0))), 'daily'); // Saturday after 19:00
  assert.equal(pickAutoKind(new Date(Date.UTC(2026, 11, 21, 12, 0, 0))), 'weekly'); // Monday
  assert.equal(pickAutoKind(new Date(Date.UTC(2026, 11, 24, 12, 0, 0))), 'daily'); // Thursday
});

test('postWebhook validates the URL, disables mentions and reports failures', async () => {
  await assert.rejects(() => postWebhook('', 'hello'), /DISCORD_WEBHOOK_URL/);
  await assert.rejects(() => postWebhook('https://example.com/hook', 'hello'), /not a Discord webhook/);
  let captured = null;
  const okFetch = async (url, opts) => { captured = { url, body: JSON.parse(opts.body) }; return { ok: true, status: 204 }; };
  await postWebhook('https://discord.com/api/webhooks/123/token', 'Test message', { fetchImpl: okFetch });
  assert.equal(captured.url, 'https://discord.com/api/webhooks/123/token');
  assert.equal(captured.body.content, 'Test message');
  assert.deepEqual(captured.body.allowed_mentions, { parse: [] });
  const failFetch = async () => ({ ok: false, status: 500, text: async () => 'server error' });
  await assert.rejects(() => postWebhook('https://discord.com/api/webhooks/123/token', 'x', { fetchImpl: failFetch }), /HTTP 500/);
});

test('public watch page polls /api/watch and never injects API strings as HTML', async () => {
  const html = await read('public/watch.html');
  assert.match(html, /<title>Deep Descent — Live Watch<\/title>/);
  assert.match(html, /\/api\/watch/);
  assert.match(html, /No public matches are live right now\./);
  assert.match(html, /Private rooms are hidden\./);
  assert.match(html, /textContent/);
  assert.match(html, /room\.id/);
  assert.ok(!html.includes('room.code'), 'watch page must not depend on room codes');
  assert.ok(!html.includes('innerHTML'), 'watch page must not use innerHTML');
  assert.ok(!/https?:\/\//.test(html.replace(/https?:\/\/github\.com\/DCMiner-80\/deep-descent|https?:\/\/deep-descent-x0e4wn\.freebuff\.site/g, '')), 'no external scripts or assets');
  assert.equal((html.match(/<script/g) || []).length, 1);
});

test('workflows are valid-looking YAML and use the right crons and secrets', async () => {
  const reminder = await read('.github/workflows/mine-night-reminder.yml');
  assert.match(reminder, /^name: Mine Night reminder/m);
  assert.match(reminder, /cron: '\*\/10 18 \* \* 6'/);
  assert.match(reminder, /CRON_SECRET/);
  assert.match(reminder, /\/api\/cron\/mine-night/);
  assert.match(reminder, /workflow_dispatch/);
  assert.ok(!reminder.includes('\t'), 'no tabs in YAML');

  const digest = await read('.github/workflows/community-digest.yml');
  assert.match(digest, /^name: Discord community digest/m);
  assert.match(digest, /cron: '15 0 \* \* \*'/);
  assert.match(digest, /cron: '20 0 \* \* 1'/);
  assert.match(digest, /cron: '30 18 \* \* 6'/);
  assert.match(digest, /DISCORD_WEBHOOK_URL/);
  assert.match(digest, /scripts\/discord-digest\.mjs/);
  assert.match(digest, /actions\/checkout@v4/);
  assert.match(digest, /actions\/setup-node@v4/);
  for (const text of [reminder, digest]) {
    assert.match(text, /^on:/m);
    assert.match(text, /^jobs:/m);
    assert.ok(!text.includes('\t'), 'no tabs in YAML');
  }
});

test('docs and package scripts describe the new tooling', async () => {
  const pkg = JSON.parse(await read('package.json'));
  assert.equal(pkg.scripts['pack:portal'], 'node scripts/portal-pack.mjs');
  assert.equal(pkg.scripts['discord:digest'], 'node scripts/discord-digest.mjs');
  for (const keep of ['build', 'dev', 'start', 'check', 'test', 'smoke']) assert.ok(pkg.scripts[keep], `script ${keep} kept`);

  const botDoc = await read('docs/community-bot.md');
  assert.match(botDoc, /DISCORD_WEBHOOK_URL/);
  assert.match(botDoc, /CRON_SECRET/);
  assert.match(botDoc, /COMMUNITY_DISCORD_URL/);
  assert.match(botDoc, /dry-run/);

  const portalDoc = await read('docs/portal-submission.md');
  assert.match(portalDoc, /Portal build pack/);
  assert.match(portalDoc, /portal=1/);
  assert.match(portalDoc, /pack:portal/);

  const kit = await read('docs/launch-kit.md');
  assert.match(kit, /Growth release additions/);
  assert.match(kit, /Save clip/);
  assert.match(kit, /Chaos rule/);
  assert.match(kit, /Mine Night/);

  const readme = await read('README.md');
  assert.match(readme, /\?portal=1/);
  assert.match(readme, /pack:portal/);
  assert.match(readme, /discord:digest/);
  assert.match(readme, /\/watch/);
});
