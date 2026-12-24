// Client checks for the Expedition mode, weekly Mine Night panel and the community Discord slot.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DICTS, t } from '../src/client/i18n.js';

const read = (p) => fs.readFileSync(p, 'utf8');
const html = read('public/index.html');
const main = read('src/client/main.js');
const css = read('src/client/styles.css');

function fnBody(src, name) {
  const m = src.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
  return m ? m[0] : '';
}

test('solo menu has the Expedition mode, length picker and hint; plan fields can be hidden', () => {
  assert.ok(html.includes('<option value="expedition"'), 'expedition option exists');
  assert.ok(html.includes('id="solo-expedition-length"'), 'expedition length select exists');
  assert.ok(html.includes('<option value="3"'), '3-mine option exists');
  assert.ok(html.includes('<option value="5"'), '5-mine option exists');
  assert.ok(html.includes('id="solo-start-label"'), 'start button label span exists');
  const hint = html.match(/class="hint expedition-field expedition-hint hidden"/);
  assert.ok(hint, 'expedition hint is present and hidden by default');
  // Map, difficulty, modifier, objective, boss and hazards are hidden while Expedition is selected.
  assert.ok(html.includes('class="field expedition-hide"><span>Mine layout</span>'));
  assert.ok(html.includes('class="field expedition-hide"><span>Difficulty</span>'));
  assert.ok(html.includes('class="field coop-field expedition-hide"><span>Objective (Mine Run)</span>'));
  assert.ok(html.includes('class="field expedition-hide"><span>Match modifier</span>'));
  assert.ok(html.includes('class="setting-check coop-field expedition-hide"><input id="solo-boss"'));
  assert.ok(html.includes('class="setting-check expedition-hide"><input id="solo-hazards"'));
  for (const key of ['opt.expedition', 'solo.expeditionLength', 'solo.expedition3', 'solo.expedition5', 'solo.expeditionHint']) {
    assert.ok(html.includes(`data-i18n="${key}"`), `html uses ${key}`);
  }
});

test('syncSoloFields treats Expedition as PvE and hides plan-controlled fields', () => {
  const body = fnBody(main, 'syncSoloFields');
  assert.ok(body, 'syncSoloFields is defined');
  assert.ok(body.includes("rawMode === 'expedition'"));
  assert.ok(body.includes("const mode = expedition ? 'coop' : rawMode;"));
  assert.ok(body.includes("querySelectorAll('#solo-overlay .expedition-field')"));
  assert.ok(body.includes("querySelectorAll('#solo-overlay .expedition-hide')"));
  assert.ok(body.includes("n.classList.contains('coop-field') ? (!coop || expedition) : expedition"));
  assert.ok(body.includes("t('solo.launchExpedition')"));
  assert.ok(body.includes("t('solo.launch')"));
});

test('Expedition flow: start, carry to the next mine, finish, win and fail', () => {
  assert.match(main, /buildExpedition, expeditionXpMultiplier, sanitizeExpeditionCarry, mineNightRange/);
  const start = fnBody(main, 'startExpeditionRun');
  assert.ok(start, 'startExpeditionRun is defined');
  assert.ok(start.includes('buildExpedition({ length, seed })'));
  assert.match(start, /length = 3|=== 5 \? 5 : 3/);
  assert.ok(start.includes('state.expedition = {'));
  assert.ok(start.includes('launchExpeditionStage(0, null)'));

  const launch = fnBody(main, 'launchExpeditionStage');
  assert.ok(launch, 'launchExpeditionStage is defined');
  assert.ok(launch.includes('sanitizeExpeditionCarry(carry)'));
  assert.ok(launch.includes("mode: 'coop'"));
  assert.ok(launch.includes('expedition: { stage: index + 1, total: exp.length, title: exp.plan.label.toUpperCase() }'));
  assert.ok(launch.includes('if (exp.carry) opts.carry = exp.carry;'));
  assert.ok(launch.includes("if (index === 0) api.metric('offline_launch')"));

  const end = fnBody(main, 'handleExpeditionEnd');
  assert.ok(end, 'handleExpeditionEnd is defined');
  assert.ok(end.includes('getExpeditionCarry()'));
  assert.ok(end.includes('sanitizeExpeditionCarry(rawCarry)'));
  assert.ok(end.includes('exp.pendingNext = exp.stageIndex + 1'));
  assert.ok(end.includes('finishExpedition(success, summary, stage)'));
  assert.ok(end.includes('summary.outcome === \'complete\' && !!meRow.escaped'));

  const finish = fnBody(main, 'finishExpedition');
  assert.ok(finish, 'finishExpedition is defined');
  assert.ok(finish.includes("const outcome = won ? 'complete' : 'failed';"));
  assert.ok(finish.includes('cleared <= 0 ? 1 : expeditionXpMultiplier(Math.min(exp.length - 1, cleared - 1), exp.length)'));
  assert.ok(finish.includes("expedition: { label, length: exp.length, cleared }"));
  assert.ok(finish.includes('expedition: { length: exp.length, cleared }'), 'the saved import run carries the cleared count for the server bonus');
  assert.ok(finish.includes('importRun'));
  assert.ok(finish.includes('state.expedition = null;'));
  assert.ok(finish.includes("t('toast.expeditionComplete'"));
  assert.ok(finish.includes("t('toast.expeditionFailed'"));

  const offline = fnBody(main, 'handleOfflineEnd');
  assert.ok(offline.startsWith('function handleOfflineEnd(summary) {\n  if (state.expedition) { handleExpeditionEnd(summary); return; }'));
  const gameStart = fnBody(main, 'startOfflineGame');
  assert.ok(gameStart.includes("if (picked === 'expedition') { startExpeditionRun(); return; }"));
  assert.ok(gameStart.includes('state.expedition = null;'), 'normal offline start clears a stale expedition');
});

test('expedition reset: other offline/online entry paths clear state.expedition', () => {
  for (const name of ['startCoopTutorial', 'startPractice', 'cleanupLocal', 'startDailyRun', 'launchChallengeRun', 'startMatch']) {
    const body = fnBody(main, name);
    assert.ok(body, `${name} is defined`);
    assert.ok(body.includes('state.expedition = null;'), `${name} clears state.expedition`);
  }
  assert.ok(main.includes('expedition: null,'), 'state has the expedition slot');
});

test('results overlay shows the next-mine button between stages and hides normal buttons', () => {
  assert.ok(html.includes('id="results-next-btn"'), 'results-next-btn exists');
  assert.ok(html.includes('id="results-next-label"'), 'results-next-label exists');
  const overlay = fnBody(main, 'showResultsOverlay');
  assert.ok(overlay, 'showResultsOverlay is defined');
  assert.ok(overlay.includes('const expPending = !!(exp && Number.isInteger(exp.pendingNext) && exp.pendingNext > 0);'));
  assert.ok(overlay.includes("out.title = 'MINE CLEARED';"));
  assert.ok(overlay.includes("out.title = summary.expeditionWon ? 'EXPEDITION COMPLETE' : 'EXPEDITION FAILED';"));
  assert.ok(overlay.includes("nextBtn.classList.toggle('hidden', !expPending)"));
  assert.ok(overlay.includes("t('results.nextMineN', { n: exp.pendingNext + 1, m: exp.length })"));
  assert.ok(overlay.includes("lobbyBtn.classList.toggle('hidden', expPending)"));
  assert.ok(overlay.includes("leaveBtn.classList.toggle('hidden', !state.room || expPending)"));
  assert.ok(overlay.includes("shareBtn.classList.toggle('hidden', !state.user || expPending)"));
  assert.ok(overlay.includes('Shield and upgrades carry to ${mapName(nextStage?.mapId)}'));
  assert.ok(main.includes("$('results-next-btn')?.addEventListener('click', () => {"));
  const listener = main.slice(main.indexOf("$('results-next-btn')?.addEventListener"));
  assert.ok(listener.includes('launchExpeditionStage(next, carry);'));
});

test('solo records tag expedition runs with mines cleared', () => {
  const menu = fnBody(main, 'renderSoloMenu');
  assert.ok(menu.includes('EXPEDITION ${Math.max(0, Number(exp.cleared) || 0)}/${Math.max(1, Number(exp.length) || 3)}'));
  assert.ok(menu.includes("Expedition ${exp.label || ''} · ${mapName(r.mapId)}"));
});

test('Mine Night block renders live/next state from mineNightRange on a timer', () => {
  assert.ok(html.includes('id="mine-night"'), 'mine-night block exists');
  assert.ok(html.includes('id="mine-night-status"'), 'mine-night status exists');
  assert.ok(html.includes('data-i18n="weekly.mineNight"'));
  assert.ok(html.includes('data-i18n="mineNight.note"'));
  assert.ok(html.includes('data-i18n="hero.mineNight"'));
  const render = fnBody(main, 'renderMineNight');
  assert.ok(render, 'renderMineNight is defined');
  assert.ok(render.includes('mineNightRange(now)'));
  assert.ok(render.includes("t('mineNight.live')"));
  assert.ok(render.includes("t('mineNight.next', { in: mineNightCountdown(range.start - now) })"));
  const timer = fnBody(main, 'startDailyTimer');
  assert.ok(timer.includes('renderMineNight();'), 'home timer ticks the Mine Night countdown');
  assert.ok(fnBody(main, 'refreshHome').includes('renderMineNight();'), 'refreshHome renders Mine Night');
  assert.ok(css.includes('.mine-night'), 'Mine Night block has styles');
  assert.ok(css.includes('.mine-night.is-live'), 'live state has styles');
  assert.ok(css.includes('.hero-mine-night'), 'landing Mine Night line has styles');
  assert.ok(css.includes('.expedition-hint'), 'expedition hint has styles');
});

test('Discord link slot is hidden until an https invite URL is configured', () => {
  assert.ok(html.includes('id="discord-link"'));
  assert.match(html, /<a id="discord-link" class="btn btn-ghost btn-sm hidden"/);
  assert.ok(html.includes('data-i18n="hero.discord"'));
  assert.ok(main.includes("const COMMUNITY_DISCORD_URL = '';") || /const COMMUNITY_DISCORD_URL = 'https:\/\//.test(main));
  const fn = fnBody(main, 'applyCommunityLink');
  assert.ok(fn, 'applyCommunityLink is defined');
  assert.ok(fn.includes("url.protocol === 'https:'"));
  assert.ok(fn.includes("link.classList.remove('hidden')"));
  assert.ok(fn.includes("link.classList.add('hidden')"));
  const boot = main.slice(main.indexOf('async function boot()'), main.indexOf('function startHomeRefresh()'));
  assert.ok(boot.includes('applyCommunityLink();'), 'boot configures the Discord link');
});

test('expedition, Mine Night and Discord keys exist in en, es and pt', () => {
  const keys = [
    'hero.discord', 'hero.mineNight', 'opt.expedition', 'solo.launch', 'solo.launchExpedition',
    'solo.expeditionLength', 'solo.expedition3', 'solo.expedition5', 'solo.expeditionHint',
    'weekly.mineNight', 'mineNight.note', 'mineNight.live', 'mineNight.next',
    'results.nextMine', 'results.nextMineN', 'toast.expeditionComplete', 'toast.expeditionFailed',
  ];
  for (const key of keys) {
    for (const lang of ['en', 'es', 'pt']) {
      assert.equal(typeof DICTS[lang][key], 'string', `${lang} has ${key}`);
      assert.ok(DICTS[lang][key].trim().length > 0, `${lang}:${key} is not empty`);
    }
  }
  for (const key of ['hero.discord', 'hero.mineNight', 'opt.expedition', 'solo.expeditionHint', 'mineNight.live', 'results.nextMine']) {
    assert.notEqual(DICTS.es[key], DICTS.en[key], `es translates ${key}`);
    assert.notEqual(DICTS.pt[key], DICTS.en[key], `pt translates ${key}`);
  }
  assert.ok(t('results.nextMineN', { n: 2, m: 3 }).includes('2') && t('results.nextMineN', { n: 2, m: 3 }).includes('3'));
  assert.ok(t('mineNight.next', { in: '2d 4h' }).includes('2d 4h'));
  assert.ok(t('toast.expeditionComplete', { label: 'Descent', cleared: '3/3 mines' }).includes('Descent'));
  assert.equal(/\{\w+\}/.test(t('results.nextMineN', { n: 2, m: 3 })), false);
});
