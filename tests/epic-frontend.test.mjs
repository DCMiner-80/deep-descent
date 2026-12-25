// Frontend checks for the epic expansion: HUD ids, raid/heist lobby options, drop-in,
// community raid panel, results line, translations and styles.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DICTS, t } from '../src/client/i18n.js';
import { api } from '../src/game/net.js';

const read = (p) => fs.readFileSync(p, 'utf8');
const html = read('public/index.html');
const main = read('src/client/main.js');
const css = read('src/client/styles.css');
const net = read('src/game/net.js');

function fnBody(src, name) {
  const m = src.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
  return m ? m[0] : '';
}

const NEW_KEYS = [
  'opt.raid', 'opt.heist', 'rooms.dropIn',
  'community.title', 'community.desc', 'community.top', 'community.empty', 'community.alive', 'community.defeated',
  'community.mineProgress', 'community.mineEligible', 'community.mineNone', 'community.dealt', 'community.dealtDefeated',
];

test('HUD and panel ids required by game.js and main.js exist exactly once', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(duplicates, [], 'html ids are unique');
  const idSet = new Set(ids);
  const required = [
    'ult-panel', 'ult-fill', 'ult-name', 'ult-key',
    'mine-event', 'mine-event-name', 'mine-event-desc',
    'core-line', 'core-carrier', 'primary-evo', 'secondary-evo',
    'finisher-overlay', 'finisher-title',
    'community-panel', 'community-fill', 'community-hp', 'community-status', 'community-top', 'community-mine', 'community-week',
    'results-community',
  ];
  for (const id of required) assert.ok(idSet.has(id), `index.html has #${id}`);
  assert.match(html, /<div id="community-panel" class="panel community-panel hidden">/, 'community panel starts hidden');
  assert.match(html, /id="results-community"[^>]*><\/p>/, 'results community line starts empty');
  assert.match(html, /id="ult-panel" class="hud-panel ult-panel"/);
  assert.match(html, /id="mine-event" class="mine-event hidden"/);
});

test('create form and host settings offer Leviathan Raid and Core Heist', () => {
  const createMode = html.slice(html.indexOf('<select id="create-mode">'), html.indexOf('</select>', html.indexOf('<select id="create-mode">')));
  assert.ok(createMode.includes('<option value="raid"'), 'create-mode has raid');
  const rsMode = html.slice(html.indexOf('<select id="rs-mode">'), html.indexOf('</select>', html.indexOf('<select id="rs-mode">')));
  assert.ok(rsMode.includes('<option value="raid"'), 'rs-mode has raid');
  const rsObj = html.slice(html.indexOf('<select id="rs-objective">'), html.indexOf('</select>', html.indexOf('<select id="rs-objective">')));
  assert.ok(rsObj.includes('<option value="heist"'), 'rs-objective has heist');
  for (const keep of ['coop', 'anarchy', 'team', 'survival']) assert.ok(createMode.includes(`value="${keep}"`), `create-mode keeps ${keep}`);
  for (const keep of ['core', 'blackbox', 'drill']) assert.ok(rsObj.includes(`value="${keep}"`), `rs-objective keeps ${keep}`);
});

test('new i18n keys exist in en, es and pt with real translations', () => {
  for (const key of NEW_KEYS) {
    for (const lang of ['en', 'es', 'pt']) {
      assert.equal(typeof DICTS[lang][key], 'string', `${lang} has ${key}`);
      assert.ok(DICTS[lang][key].trim().length > 0, `${lang}:${key} is not empty`);
    }
    assert.notEqual(DICTS.es[key], DICTS.en[key], `es translates ${key}`);
    assert.notEqual(DICTS.pt[key], DICTS.en[key], `pt translates ${key}`);
  }
  assert.match(DICTS.en['community.alive'], /\{pct\}/);
  assert.match(DICTS.en['community.mineProgress'], /\{dmg\}/);
  assert.match(DICTS.en['community.mineProgress'], /\{threshold\}/);
  assert.match(DICTS.en['community.mineProgress'], /\{badge\}/);
  assert.match(DICTS.en['community.dealt'], /\{dmg\}/);
  assert.match(DICTS.en['community.dealt'], /\{hp\}/);
  const out = t('community.mineProgress', { dmg: 120, threshold: 2500, badge: 'World Eater' });
  assert.ok(out.includes('2500') && out.includes('World Eater'));
  assert.equal(/\{\w+\}/.test(out), false);
});

test('every data-i18n key in the HTML and every literal t() key in main.js resolves in all dictionaries', () => {
  const keys = [...html.matchAll(/data-i18n(?:-placeholder|-title)?="([^"]+)"/g)].map((m) => m[1]);
  for (const key of new Set(keys)) {
    for (const lang of ['en', 'es', 'pt']) assert.ok(Object.hasOwn(DICTS[lang], key), `${lang} has ${key}`);
  }
  const used = new Set();
  for (const m of main.matchAll(/(?<![A-Za-z0-9_$.])t\('([^']+)'/g)) used.add(m[1]);
  for (const m of main.matchAll(/(?<![A-Za-z0-9_$.])t\(`([^`$]+)`/g)) used.add(m[1]);
  for (const key of used) {
    for (const lang of ['en', 'es', 'pt']) assert.ok(Object.hasOwn(DICTS[lang], key), `${lang} has ${key} (used in main.js)`);
  }
  const usedInMain = ['rooms.dropIn', 'community.empty', 'community.alive', 'community.defeated', 'community.mineProgress', 'community.mineEligible', 'community.mineNone', 'community.dealt', 'community.dealtDefeated'];
  for (const key of usedInMain) assert.ok(used.has(key), `main.js uses ${key}`);
});

test('net.js exposes the community raid API', () => {
  assert.equal(typeof api.communityRaid, 'function');
  assert.ok(net.includes("communityRaid: () => request('/api/community-raid')"));
});

test('main.js treats raid as PvE and refreshes the community raid on the home screen', () => {
  assert.match(main, /const isPveMode = \(mode\) => mode === 'coop' \|\| mode === 'survival' \|\| mode === 'raid';/);
  const refresh = fnBody(main, 'refreshHome');
  assert.ok(refresh.includes('api.communityRaid()'), 'refreshHome fetches the community raid');
  assert.ok(refresh.includes('renderCommunityRaid('), 'refreshHome renders the community raid');
  const render = fnBody(main, 'renderCommunityRaid');
  assert.ok(render, 'renderCommunityRaid is defined');
  for (const piece of ["t('community.defeated')", "t('community.alive'", "t('community.mineProgress'", "t('community.mineEligible'", "t('community.mineNone')", "t('community.empty')", "classList.add('hidden')", "recordRow("]) {
    assert.ok(render.includes(piece), `renderCommunityRaid includes ${piece}`);
  }
  assert.ok(render.includes('COMMUNITY_RAID.maxHp'), 'uses the shared community raid defaults');
});

test('open mines list shows one Drop in button for running co-op/raid rooms with a free slot', () => {
  const list = fnBody(main, 'renderRoomList');
  assert.ok(list, 'renderRoomList is defined');
  assert.ok(list.includes("t('rooms.dropIn')"), 'drop-in label is translated');
  assert.ok(list.includes("r.status === 'playing' && !r.mine && (r.mode === 'coop' || r.mode === 'raid') && Number(r.members) < Number(r.maxPlayers)"), 'drop-in eligibility');
  assert.equal((list.match(/joinRoom\(r\.code\)/g) || []).length, 1, 'only one join button per room card (no duplicate DROP IN button)');
  assert.ok(!list.includes('dropBtn'), 'the extra duplicate drop-in button is gone');
  assert.ok(list.includes("watchRoom(r.code)"), 'WATCH LIVE spectate button stays');
  assert.ok(list.includes("t('rooms.emptyTitle')") && list.includes("t('rooms.emptySub')"), 'existing empty-state keys stay');
  assert.ok(css.includes('.room-card-actions'), 'room card action row has styles');
});

test('offline Raid is wired through the solo menu', () => {
  const soloMode = html.slice(html.indexOf('<select id="solo-mode">'), html.indexOf('</select>', html.indexOf('<select id="solo-mode">')));
  assert.ok(soloMode.includes('<option value="raid">'), 'solo-mode offers Leviathan Raid');
  assert.ok(main.includes("import { COMMUNITY_RAID, RAID } from '../shared/epic.js';"), 'RAID rules are imported');
  assert.ok(main.includes('const raid = mode === \'raid\';'), 'startOfflineGame detects raid');
  assert.ok(main.includes("relays: mode === 'coop' || raid"), 'offline raid keeps relays on');
  assert.ok(main.includes("escapeSeconds: RAID.escapeSeconds"), 'offline raid passes the raid escape timer');
  const offline = fnBody(main, 'handleOfflineEnd');
  assert.ok(offline.includes("const won = (summary.mode === 'coop' || summary.mode === 'raid')"), 'offline raid complete counts as a win');
  assert.ok(main.includes("'RAID CLEARED' : 'RAID FAILED'"), 'offline record tags cover raid');
  const sync = fnBody(main, 'syncSoloFields');
  assert.ok(sync.includes("const bigMap = coop || mode === 'raid';"), 'solo raid defaults to the large mines');
});

test('community raid panel and results line survive late or failed refreshes', () => {
  const render = fnBody(main, 'renderCommunityRaid');
  assert.ok(render.includes('let lastCommunityRaid = null;') || main.includes('let lastCommunityRaid = null;'), 'keeps the last good payload');
  assert.ok(render.includes('if (lastCommunityRaid) data = lastCommunityRaid;'), 'failed poll re-renders the saved payload');
  const overlay = fnBody(main, 'showResultsOverlay');
  assert.ok(overlay.includes('prev.communityRaid'), 'keeps saved community damage when a later summary omits it');
  assert.ok(overlay.includes('showCommunityResult(summary.communityRaid)'), 'overlay still renders the saved damage');
});

test('lobby and wingman labels mention Raid and match the English dictionary', () => {
  const wingmen = (DICTS.en['create.wingmen'] + ' ' + html).toLowerCase();
  assert.ok(DICTS.en['create.wingmen'].includes('Raid'), 'en wingmen label mentions Raid');
  assert.ok(DICTS.en['create.fillBots'].includes('Raid'), 'en fill-bots label mentions Raid');
  assert.ok(DICTS.es['create.wingmen'].includes('Incursión') && DICTS.pt['create.wingmen'].includes('Incursão'), 'es/pt wingmen labels mention Raid');
  assert.ok(!html.includes('Wingman bots (Mine Run / Survival)'), 'no stale wingmen label remains');
  assert.ok(!html.includes('data-i18n="opt.raid"') && !html.includes('data-i18n="opt.heist"'), 'new options match their untranslated English siblings');
  assert.ok(wingmen.includes('raid'), 'labels present');
});

test('raid and heist lobby handling in main.js', () => {
  const save = fnBody(main, 'saveRoomSettings');
  assert.ok(save.includes("const raid = mode === 'raid';"));
  assert.ok(save.includes('relays: survival ? false : raid ? true :'), 'raid forces relays on');
  assert.ok(save.includes("objective: mode === 'coop' ? ($('rs-objective')?.value || 'core') : 'core'"), 'only coop passes the chosen objective');
  assert.ok(save.includes('boss: (survival || raid) ? false :'), 'raid and survival force boss off');
  const sync = fnBody(main, 'syncCreateFields');
  assert.ok(sync.includes("mode === 'raid'"), 'create form has a raid description');
  assert.ok(sync.includes("mode === 'coop' || mode === 'raid'"), 'raid defaults to Abyss Mine');
  const room = fnBody(main, 'renderRoom');
  assert.ok(room.includes("objDef.id === 'heist'"), 'room brief explains Core Heist');
  assert.ok(room.includes("if (room.mode === 'raid')"), 'room brief explains Leviathan Raid');
  assert.ok(room.includes('Break 2 shield relays to wake the Leviathan'), 'raid brief text');
  const outcome = fnBody(main, 'outcomeText');
  assert.ok(outcome.includes("title: 'RAID COMPLETE'"), 'raid results title');
  assert.ok(outcome.includes("title: 'RAID FAILED'"), 'raid failure title');
});

test('results card shows community raid damage from the finish response', () => {
  const end = main.slice(main.indexOf('function handleMissionEnd(summary)'), main.indexOf('function confirmOwnResult('));
  assert.ok(end.includes('res?.communityRaid'), 'reads communityRaid from the finish response');
  assert.ok(end.includes('showCommunityResult(community)'), 'updates the results line');
  assert.ok(end.includes('communityRaid: community'), 'keeps damage when results are enriched');
  const overlay = fnBody(main, 'showResultsOverlay');
  assert.ok(overlay.includes('showCommunityResult(summary.communityRaid)'), 'overlay renders the saved damage');
  const show = fnBody(main, 'showCommunityResult');
  assert.ok(show, 'showCommunityResult is defined');
  assert.ok(show.includes("t('community.dealt'") && show.includes("t('community.dealtDefeated'"), 'uses translated lines');
  assert.ok(html.includes('id="results-community"'));
});

test('styles cover the new HUD parts, evo badges, finisher overlay, events and modes', () => {
  for (const sel of ['.chip-raid', '.evo-badge', '.ult-panel', '.ult-fill', '.ult-panel.ready', '.mine-event', '#finisher-overlay', '#finisher-overlay.on', '.core-line', '.results-community', '.community-panel', '.community-bar', '.community-fill', '.community-panel.is-defeated']) {
    assert.ok(css.includes(sel), `styles define ${sel}`);
  }
  assert.ok(css.includes('.hidden { display: none !important; }'), 'hidden class still wins');
});
