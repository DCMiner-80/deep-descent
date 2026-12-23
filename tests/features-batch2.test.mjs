// Batch 2 shared helpers and client contract checks: weekly mine, seed challenges, replays, i18n and wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  weeklyConfig, weeklyRange, weeklyLabel, isWeeklyKey, utcWeekKey,
  normalizeSeedRules, cleanSeed, cleanSeedTitle, seedConfig,
  validateReplayShape, checkReplayAgainstResult,
  REPLAY_VERSION, REPLAY_KINDS, DAILY_MAPS, SEED_TITLE_MAX,
} from '../src/shared/features.js';
import { REPLAY_MAX_CHARS, PARTY_MAX } from '../src/shared/config.js';
import { api } from '../src/game/net.js';
import { DICTS, t, hasKey, LANGS, LANG_KEY, getLang, setLang } from '../src/client/i18n.js';
import { resolveTutorialSteps, COOP_KEY, coopTutorialDone } from '../src/client/tutorial.js';

const DAY = 86400000;
const read = (p) => fs.readFileSync(p, 'utf8');

// ---------------------------------------------------------------------------
// Weekly community mine
// ---------------------------------------------------------------------------
test('weekly mine is stable inside one ISO week (UTC) and rolls over on Monday 00:00', () => {
  const monday = Date.UTC(2026, 11, 21, 0, 0, 0); // Monday, Dec 21 2026
  const range = weeklyRange(monday);
  assert.equal(range.key, '2026-W52');
  assert.equal(range.start, monday);
  assert.equal(range.end, monday + 7 * DAY);
  assert.equal(weeklyLabel(monday), 'Week 52, 2026');
  assert.equal(utcWeekKey(monday), range.key);
  assert.equal(isWeeklyKey(range.key), true);
  for (const bad of ['', '2026-52', '2026-W00', '2026-W54', '2026-W5', null, 'abcd-W01']) assert.equal(isWeeklyKey(bad), false, String(bad));

  const early = weeklyConfig(monday + 1000);
  const late = weeklyConfig(monday + 6 * DAY + 23 * 3600 * 1000);
  assert.deepEqual(early, late, 'every pilot in the same week gets the same config');
  assert.equal(early.weekKey, '2026-W52');
  assert.equal(early.label, 'Week 52, 2026');
  assert.equal(early.mode, 'coop');
  assert.ok(DAILY_MAPS.includes(early.mapId));
  assert.ok(['cadet', 'pilot', 'ace'].includes(early.difficulty));
  assert.ok(['core', 'blackbox', 'drill'].includes(early.objective));
  assert.ok(['none', 'hazard', 'shield', 'meltdown'].includes(early.modifier));
  assert.equal(early.relays, true);
  assert.equal(early.boss, true);
  assert.equal(early.hazards, true);
  assert.equal(early.escapeSeconds, early.modifier === 'meltdown' ? 45 : 90);
  assert.equal(early.startsAt, monday);
  assert.equal(early.endsAt, monday + 7 * DAY);
  assert.ok(Number.isInteger(early.seed) && early.seed > 0 && early.seed <= 4294967295);

  const next = weeklyConfig(monday + 7 * DAY);
  assert.equal(next.weekKey, '2026-W53');
  assert.notEqual(next.seed, early.seed, 'a new week gets a new seed');
  assert.equal(next.startsAt, range.end);
});

test('weekly ISO keys handle year boundaries', () => {
  // Friday Jan 1 2027 belongs to ISO week 53 of 2026; Monday Jan 4 starts 2027-W01.
  assert.equal(weeklyRange(Date.UTC(2027, 0, 1, 12)).key, '2026-W53');
  assert.equal(weeklyRange(Date.UTC(2027, 0, 3, 23, 59)).key, '2026-W53');
  const w1 = weeklyRange(Date.UTC(2027, 0, 4, 0, 0));
  assert.equal(w1.key, '2027-W01');
  assert.equal(w1.start, Date.UTC(2027, 0, 4));
  assert.equal(weeklyLabel(w1.start), 'Week 1, 2027');
  // Dec 31 2025 (Wednesday) belongs to 2026-W01.
  assert.equal(weeklyRange(Date.UTC(2025, 11, 31, 12)).key, '2026-W01');
});

// ---------------------------------------------------------------------------
// Share-a-seed helpers
// ---------------------------------------------------------------------------
test('seed rules normalize known values and reject unknown maps', () => {
  assert.equal(normalizeSeedRules({}), null);
  assert.equal(normalizeSeedRules({ mapId: 'atlantis', difficulty: 'ace' }), null);
  assert.deepEqual(normalizeSeedRules({ mapId: 'spire' }), { mapId: 'spire', difficulty: 'pilot', objective: 'core', modifier: 'none' });
  assert.deepEqual(
    normalizeSeedRules({ mapId: 'trench', difficulty: 'ace', objective: 'drill', modifier: 'meltdown' }),
    { mapId: 'trench', difficulty: 'ace', objective: 'drill', modifier: 'meltdown' },
  );
  assert.deepEqual(
    normalizeSeedRules({ mapId: 'arena', difficulty: 'godlike', objective: 'nope', modifier: 'storm' }),
    { mapId: 'arena', difficulty: 'pilot', objective: 'core', modifier: 'none' },
  );
  assert.equal(normalizeSeedRules({ mapId: 'circuit', modifier: 'hazard' }).modifier, 'hazard');
  assert.equal(normalizeSeedRules({ mapId: 'circuit', modifier: 'shield' }).modifier, 'shield');
});

test('seed numbers and titles are cleaned and clamped', () => {
  assert.equal(cleanSeed(42), 42);
  assert.equal(cleanSeed('123456'), 123456);
  assert.equal(cleanSeed(4294967295), 4294967295);
  assert.equal(cleanSeed(4294967296), 0);
  assert.equal(cleanSeed(0), 0);
  assert.equal(cleanSeed(-5), 0);
  assert.equal(cleanSeed(NaN), 0);
  assert.equal(cleanSeed('abc'), 0);
  assert.equal(cleanSeed(12.9), 12);

  assert.equal(SEED_TITLE_MAX, 32);
  assert.equal(cleanSeedTitle('  Relay rush  '), 'Relay rush');
  assert.equal(cleanSeedTitle('<script>x</script>'), 'scriptx/script');
  assert.equal(cleanSeedTitle('a\u0000b\u001fc'), 'abc');
  assert.equal(cleanSeedTitle('x'.repeat(100)).length, 32);
  assert.equal(cleanSeedTitle(null), '');
});

test('seedConfig builds a full co-op config including escape time', () => {
  const cfg = seedConfig({ code: 'ABC234', title: 'Relay rush', mapId: 'spire', difficulty: 'ace', objective: 'blackbox', modifier: 'meltdown' }, 777);
  assert.equal(cfg.code, 'ABC234');
  assert.equal(cfg.title, 'Relay rush');
  assert.equal(cfg.mode, 'coop');
  assert.equal(cfg.mapId, 'spire');
  assert.equal(cfg.difficulty, 'ace');
  assert.equal(cfg.objective, 'blackbox');
  assert.equal(cfg.modifier, 'meltdown');
  assert.equal(cfg.seed, 777);
  assert.equal(cfg.relays, true);
  assert.equal(cfg.boss, true);
  assert.equal(cfg.hazards, true);
  assert.equal(cfg.escapeSeconds, 45);
  const plain = seedConfig({ code: 'XYZ789', mapId: 'abyss', difficulty: 'cadet', objective: 'core', modifier: 'none' }, 5);
  assert.equal(plain.escapeSeconds, 90);
  const fallback = seedConfig({}, 0);
  assert.equal(fallback.mapId, 'abyss');
  assert.equal(fallback.seed, 0);
});

// ---------------------------------------------------------------------------
// Replay shape validation and result cross-check
// ---------------------------------------------------------------------------
const baseReplay = () => ({
  v: REPLAY_VERSION, mapId: 'abyss', mode: 'coop', dur: 120,
  players: [{ name: 'Alice' }, { name: 'Bob' }],
  cells: [[-20, -10, 40, 20]],
  samples: [
    { t: 0, p: [[0, 0, 0], [1, 0, 2]] },
    { t: 1.5, p: [[1.5, 0.5, -2], [2, 0, 1]] },
  ],
  events: [
    { t: 10, kind: 'kill', by: 'alice' },
    { t: 20, kind: 'kill', by: 'alice' },
    { t: 30, kind: 'death', target: 'alice' },
    { t: 40, kind: 'death', target: 'bob' },
    { t: 50, kind: 'relay', by: 'bob' },
    { t: 100, kind: 'escape', by: 'alice' },
    { t: 110, kind: 'escape', by: 'bob' },
  ],
});
const baseResult = () => ({
  mode: 'coop', duration: 120,
  players: [
    { callsign: 'Alice', kills: 2, deaths: 1, escaped: 1 },
    { callsign: 'Bob', kills: 0, deaths: 1, escaped: 1 },
  ],
});

test('validateReplayShape accepts a compact valid replay and rejects malformed shapes', () => {
  assert.deepEqual(validateReplayShape(baseReplay()), { ok: true });
  // Empty samples or cells are valid (events-only replay).
  assert.deepEqual(validateReplayShape({ ...baseReplay(), samples: [], cells: [] }), { ok: true });
  assert.deepEqual(validateReplayShape({ ...baseReplay(), cells: undefined }), { ok: true });

  const bad = [
    null, undefined, 'x', [], {},
    { ...baseReplay(), v: 2 },
    { ...baseReplay(), mapId: 'atlantis' },
    { ...baseReplay(), mode: 'solo' },
    { ...baseReplay(), dur: -1 },
    { ...baseReplay(), dur: 'abc' },
    { ...baseReplay(), dur: 7201 },
    { ...baseReplay(), players: [] },
    { ...baseReplay(), players: Array.from({ length: 9 }, (_, i) => ({ name: `P${i}` })) },
    { ...baseReplay(), players: [{ name: '' }] },
    { ...baseReplay(), players: [{ name: 'x'.repeat(25) }] },
    { ...baseReplay(), players: [null] },
    { ...baseReplay(), cells: 'nope' },
    { ...baseReplay(), cells: Array.from({ length: 41 }, () => [0, 0, 1, 1]) },
    { ...baseReplay(), cells: [[0, 0, 'bad', 1]] },
    { ...baseReplay(), cells: [[0, 0, 6000, 1]] },
    { ...baseReplay(), cells: [[0, 0, 1]] },
    { ...baseReplay(), samples: 'nope' },
    { ...baseReplay(), samples: Array.from({ length: 2001 }, () => ({ t: 0, p: [] })) },
    { ...baseReplay(), samples: [{ t: -1, p: [] }] },
    { ...baseReplay(), samples: [{ t: 0, p: [[0, 0]] }] },
    { ...baseReplay(), samples: [{ t: 0, p: [[0, 0, 'z']] }] },
    { ...baseReplay(), samples: [{ t: 0, p: [[0, 0, 9999]] }] },
    { ...baseReplay(), events: 'nope' },
    { ...baseReplay(), events: Array.from({ length: 1501 }, () => ({ t: 0, kind: 'kill', by: 'a' })) },
    { ...baseReplay(), events: [{ t: 0, kind: 'explode' }] },
    { ...baseReplay(), events: [{ t: -5, kind: 'kill' }] },
    { ...baseReplay(), events: [{ t: 1, kind: 'kill', by: 'x'.repeat(25) }] },
    { ...baseReplay(), events: [{ t: 1, kind: 'kill', by: 42 }] },
  ];
  for (const replay of bad) assert.deepEqual(validateReplayShape(replay), { ok: false, reason: 'replay_invalid' }, JSON.stringify(replay)?.slice(0, 80));
});

test('validateReplayShape rejects payloads over the character cap as replay_too_large', () => {
  assert.equal(REPLAY_MAX_CHARS, 200000);
  const far = [[-1234.5, -1234.5, -1234.5], [-1234.6, -1234.6, -1234.6], [-1234.7, -1234.7, -1234.7], [-1234.8, -1234.8, -1234.8], [-1234.9, -1234.9, -1234.9], [-1235.1, -1235.1, -1235.1]];
  const replay = {
    ...baseReplay(), players: Array.from({ length: 8 }, (_, i) => ({ name: `Pilot${i}` })), events: [],
    samples: Array.from({ length: 1600 }, (_, i) => ({ t: i * 1.5, p: far })),
  };
  assert.ok(JSON.stringify(replay).length > REPLAY_MAX_CHARS, 'fixture is larger than the cap');
  assert.deepEqual(validateReplayShape(replay), { ok: false, reason: 'replay_too_large' });
});

test('checkReplayAgainstResult accepts matching stats and flags every mismatch', () => {
  assert.deepEqual(checkReplayAgainstResult(baseReplay(), baseResult()), { ok: true });
  // Names match case-insensitively and duration allows a 20 second clock drift.
  const drift = baseResult();
  drift.duration = 140;
  assert.deepEqual(checkReplayAgainstResult(baseReplay(), drift), { ok: true });
  const drifted = baseResult();
  drifted.duration = 141;
  assert.deepEqual(checkReplayAgainstResult(baseReplay(), drifted), { ok: false, reason: 'replay_mismatch' });

  const mismatch = (mutateResult, replayMutate) => {
    const r = baseResult();
    mutateResult(r);
    const p = baseReplay();
    if (replayMutate) replayMutate(p);
    return checkReplayAgainstResult(p, r);
  };
  assert.deepEqual(mismatch((r) => { r.mode = 'anarchy'; }), { ok: false, reason: 'replay_mismatch' });
  assert.deepEqual(mismatch((r) => { r.players[0].kills = 3; }), { ok: false, reason: 'replay_mismatch' });
  assert.deepEqual(mismatch((r) => { r.players[0].kills = 1; }), { ok: false, reason: 'replay_mismatch' });
  assert.deepEqual(mismatch((r) => { r.players[0].deaths = 0; }), { ok: false, reason: 'replay_mismatch' });
  assert.deepEqual(mismatch((r) => { r.players[1].deaths = 2; }), { ok: false, reason: 'replay_mismatch' });
  assert.deepEqual(mismatch((r) => { r.players[0].escaped = 0; }), { ok: true }, 'fewer reported escapes are fine');
  assert.deepEqual(mismatch((r) => { r.players.push({ callsign: 'Cara', kills: 0, deaths: 0, escaped: 0 }); }), { ok: false, reason: 'replay_mismatch' }, 'missing replay player');
  assert.deepEqual(mismatch((r) => {}, (p) => { p.events = p.events.filter((e) => !(e.kind === 'escape' && e.by === 'bob')); }), { ok: false, reason: 'replay_mismatch' }, 'escaped player needs an escape event');
  // A player who is marked escaped but also has kills counted with different case.
  const lower = baseReplay();
  lower.events = lower.events.map((e) => ({ ...e, by: e.by ? e.by.toUpperCase() : e.by, target: e.target ? e.target.toUpperCase() : e.target }));
  assert.deepEqual(checkReplayAgainstResult(lower, baseResult()), { ok: true });
  // Invalid replays come back with the shape reason first.
  assert.deepEqual(checkReplayAgainstResult({ ...baseReplay(), v: 9 }, baseResult()), { ok: false, reason: 'replay_invalid' });
  // Extra kinds are allowed and ignored by the cross-check.
  const extra = baseReplay();
  extra.events.push({ t: 5, kind: 'revive', by: 'bob', target: 'alice' }, { t: 6, kind: 'objective' }, { t: 7, kind: 'finish' });
  assert.deepEqual(checkReplayAgainstResult(extra, baseResult()), { ok: true });
  assert.ok(REPLAY_KINDS.includes('kill') && REPLAY_KINDS.includes('death') && REPLAY_KINDS.includes('escape') && REPLAY_KINDS.includes('revive'));
  assert.equal(PARTY_MAX, 4);
});

// ---------------------------------------------------------------------------
// i18n and client contract
// ---------------------------------------------------------------------------
test('en, es and pt dictionaries have the same non-empty keys', () => {
  assert.deepEqual(Object.keys(LANGS), ['en', 'es', 'pt']);
  assert.equal(LANG_KEY, 'dd_lang');
  const enKeys = Object.keys(DICTS.en).sort();
  assert.ok(enKeys.length >= 150, `expected a full dictionary, got ${enKeys.length} keys`);
  for (const lang of ['es', 'pt']) {
    assert.deepEqual(Object.keys(DICTS[lang]).sort(), enKeys, `${lang} keys match en`);
    for (const key of enKeys) {
      assert.equal(typeof DICTS[lang][key], 'string', `${lang}:${key}`);
      assert.ok(DICTS[lang][key].trim().length > 0, `${lang}:${key} is not empty`);
    }
  }
  // Spanish and Portuguese must be real translations for core labels, not copies of the English.
  const sample = ['hero.signin', 'party.create', 'weekly.play', 'seed.create', 'results.share', 'replay.play', 'set.shake', 'set.notifications', 'reports.load'];
  for (const key of sample) {
    assert.ok(hasKey(key), `has ${key}`);
    assert.notEqual(DICTS.es[key], DICTS.en[key], `es translates ${key}`);
    assert.notEqual(DICTS.pt[key], DICTS.en[key], `pt translates ${key}`);
  }
  assert.equal(typeof t('hero.signin'), 'string');
  assert.equal(t('totally.missing.key'), 'totally.missing.key');
  const stepKey = Object.keys(DICTS.en).find((k) => /\{\w+\}/.test(DICTS.en[k]));
  assert.ok(stepKey, 'at least one key uses a placeholder');
  const vars = Object.fromEntries([...DICTS.en[stepKey].matchAll(/\{(\w+)\}/g)].map((m) => [m[1], 'X']));
  assert.equal(/\{\w+\}/.test(t(stepKey, vars)), false, 'placeholders are replaced');
  // Language switching changes t() output and falls back to English for unknown languages.
  try {
    setLang('es');
    assert.equal(getLang(), 'es');
    assert.equal(t('hero.signin'), DICTS.es['hero.signin']);
    setLang('xx');
    assert.equal(getLang(), 'en');
    assert.equal(t('hero.signin'), DICTS.en['hero.signin']);
  } finally {
    setLang('en');
  }
});

test('index.html carries the required new UI ids, no duplicates, and all i18n keys exist', () => {
  const html = read('public/index.html');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(duplicates, [], 'html ids are unique');
  const idSet = new Set(ids);
  const required = [
    'lang-select', 'party-panel', 'party-create-btn', 'party-code-input', 'party-join-btn', 'party-status',
    'party-box', 'party-code', 'party-members', 'party-leave-btn', 'party-queue-btn', 'party-note',
    'weekly-panel', 'weekly-title', 'weekly-rules', 'weekly-timer', 'weekly-play-btn', 'weekly-status', 'weekly-top',
    'seed-panel', 'seed-map', 'seed-difficulty', 'seed-objective', 'seed-modifier', 'seed-title-input', 'seed-create-btn',
    'seed-code-input', 'seed-open-btn', 'seed-active', 'seed-active-title', 'seed-active-rules', 'seed-active-top',
    'seed-play-btn', 'seed-close-btn', 'seed-status',
    'coop-tutorial-btn', 'reports-panel', 'my-reports-btn', 'my-reports-list',
    'results-share-btn', 'results-replay-btn', 'results-share', 'results-share-link', 'results-share-copy', 'results-share-note',
    'replay-overlay', 'replay-title', 'replay-canvas', 'replay-play', 'replay-seek', 'replay-speed', 'replay-time', 'replay-events', 'replay-close',
    'set-textsize', 'set-shake', 'set-notifications', 'push-status', 'push-test-btn', 'gamepad-status',
    'results-card-btn', 'tutorial-btn', 'pause-overlay',
  ];
  for (const id of required) assert.ok(idSet.has(id), `index.html has #${id}`);
  assert.ok(html.includes('data-lang-select'), 'pause settings language select is bound by data-lang-select');
  assert.ok(html.includes('data-lang-select') && (html.match(/data-lang-select/g) || []).length >= 2, 'home and pause language selectors');

  // Every data-i18n key exists in all three dictionaries.
  const keys = [...html.matchAll(/data-i18n(?:-placeholder|-title)?="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(keys.length >= 100, `expected many translated labels, got ${keys.length}`);
  for (const key of new Set(keys)) {
    for (const lang of ['en', 'es', 'pt']) assert.ok(Object.hasOwn(DICTS[lang], key), `${lang} has ${key}`);
  }
  // Every literal t('key') call in the client JS resolves in all dictionaries (i18n key prefixes are not strings to translate).
  const jsFiles = ['src/client/main.js', 'src/client/push.js', 'src/client/tutorial.js', 'src/client/replay.js'];
  const used = new Set();
  for (const file of jsFiles) {
    const src = read(file);
    for (const m of src.matchAll(/(?<![A-Za-z0-9_$.])t\('([^']+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/(?<![A-Za-z0-9_$.])t\(`([^`$]+)`/g)) used.add(m[1]);
  }
  assert.ok(used.size > 20, 'new client code uses t()');
  for (const key of used) {
    for (const lang of ['en', 'es', 'pt']) assert.ok(Object.hasOwn(DICTS[lang], key), `${lang} has ${key} (used in client JS)`);
  }
});

test('net.js exposes every new Batch 2 API method', () => {
  const methods = [
    'party', 'partyCreate', 'partyJoin', 'partyLeave', 'partyKick', 'partyQueue',
    'weekly', 'weeklyStart', 'weeklyFinish',
    'createSeed', 'seedInfo', 'seedStart', 'seedFinish',
    'sendReplay', 'getReplay', 'shareResult',
    'pushStatus', 'pushSubscribe', 'pushUnsubscribe', 'pushTest',
    'myReports', 'reportClientError',
  ];
  for (const name of methods) assert.equal(typeof api[name], 'function', `api.${name}`);
  const src = read('src/game/net.js');
  for (const route of ['/api/party', '/api/party/create', '/api/party/join', '/api/party/leave', '/api/party/kick', '/api/party/queue',
    '/api/weekly', '/api/weekly/start', '/api/weekly/finish', '/api/seeds', '/api/share', '/api/push/status', '/api/push/subscribe',
    '/api/push/unsubscribe', '/api/push/test', '/api/reports/mine', '/api/client-errors', '/replay']) {
    assert.ok(src.includes(route), `net.js routes ${route}`);
  }
});

test('result card map names cover trench and spire; service worker handles push and skips API caching', () => {
  const card = read('src/client/resultcard.js');
  const m = /const MAP_NAMES = \{([^}]+)\}/.exec(card);
  assert.ok(m, 'MAP_NAMES found');
  for (const id of ['abyss', 'arena', 'circuit', 'trench', 'spire']) assert.ok(new RegExp(`\\b${id}:`).test(m[1]), `MAP_NAMES has ${id}`);

  const sw = read('public/sw.js');
  assert.ok(sw.includes("addEventListener('push'"), 'push handler');
  assert.ok(sw.includes("addEventListener('notificationclick'"), 'notificationclick handler');
  assert.ok(/showNotification/.test(sw));
  assert.ok(/openWindow/.test(sw));
  assert.ok(/startsWith\('\/api\/'\)/.test(sw), 'service worker bypasses /api/');
  assert.ok(sw.includes("'/s/'"), 'service worker bypasses shared pages');
  assert.ok(!/cache\.put\([^)]*\/api\//.test(sw), 'API responses are never cached');
});

test('guided first Mine Run tutorial track and completion key are present', () => {
  assert.equal(COOP_KEY, 'dd_tutorial_coop_done');
  assert.equal(coopTutorialDone(), false);
  const steps = resolveTutorialSteps('coop');
  assert.deepEqual(steps.map((s) => s.id), ['coop-move', 'coop-relay', 'coop-reactor', 'coop-escape']);
  assert.ok(steps.every((s) => s.track === 'coop'));
  assert.ok(steps.every((s) => s.title && s.text && s.hint && s.title !== `coop.${s.id}`));
  // The coop track never leaks into the auto course.
  assert.deepEqual(resolveTutorialSteps('auto', false).map((s) => s.id).slice(0, 5), ['lock', 'thrust', 'fire', 'map', 'pause']);
  const tutorial = read('src/client/tutorial.js');
  assert.ok(tutorial.includes('getCoopTutorialState'));
  const main = read('src/client/main.js');
  assert.ok(main.includes('getReplayPayload'));
  assert.ok(main.includes('reportClientError'));
  assert.ok(main.includes('coop_tutorial_done'));
  assert.ok(main.includes("addEventListener('unhandledrejection'") || main.includes('unhandledrejection'));
});
