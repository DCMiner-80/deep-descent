// Client "first five minutes" contract checks: Play now, guided default, offline shell,
// online count, open-room messaging and quick-play solo auto-launch.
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

test('landing page: Play now is the first primary action and sign-in is secondary', () => {
  const playIdx = html.indexOf('id="hero-play-btn"');
  const signinIdx = html.indexOf('id="signin-btn"');
  assert.ok(playIdx > 0, 'hero-play-btn exists');
  assert.ok(signinIdx > 0, 'signin-btn exists');
  assert.ok(playIdx < signinIdx, 'Play now comes before sign-in');
  const playTag = html.slice(html.lastIndexOf('<button', playIdx), html.indexOf('>', playIdx) + 1);
  assert.match(playTag, /btn btn-primary btn-lg/, 'Play now is the primary button');
  const signinTag = html.slice(html.lastIndexOf('<a', signinIdx), html.indexOf('>', signinIdx) + 1);
  assert.doesNotMatch(signinTag, /btn-primary/, 'sign-in is no longer primary');
  assert.ok(signinTag.includes('/auth/freebuff/signin?returnTo='), 'sign-in link is kept');
  assert.ok(html.includes('id="hero-offline-btn"'), 'more solo options button is kept');
  assert.ok(html.includes('id="hero-install-btn"'), 'install app button is kept');
  assert.ok(html.includes('data-i18n="hero.playNow"'));
  assert.ok(html.includes('data-i18n="hero.signinOnline"'));
  assert.ok(html.includes('data-i18n="hero.moreSolo"'));
  assert.ok(html.includes('id="online-count"'), 'rooms header has the online count pill');
});

test('new i18n keys exist in en, es and pt, with placeholders and real translations', () => {
  const keys = [
    'hero.playNow', 'hero.signinOnline', 'hero.moreSolo', 'hero.offlineShellNote', 'hero.note',
    'rooms.onlineOne', 'rooms.onlineMany', 'rooms.onlineNone', 'rooms.onlineTitle', 'rooms.emptyTitle', 'rooms.emptySub',
    'queue.waitingWingOne', 'queue.waitingWingMany', 'toast.soloWingmen', 'toast.soloLaunchFail', 'confirm.abandonExpedition',
  ];
  for (const key of keys) {
    for (const lang of ['en', 'es', 'pt']) {
      assert.equal(typeof DICTS[lang][key], 'string', `${lang} has ${key}`);
      assert.ok(DICTS[lang][key].trim().length > 0, `${lang}:${key} is not empty`);
    }
  }
  for (const key of ['hero.playNow', 'hero.signinOnline', 'hero.moreSolo', 'hero.offlineShellNote', 'rooms.onlineNone', 'toast.soloWingmen']) {
    assert.notEqual(DICTS.es[key], DICTS.en[key], `es translates ${key}`);
    assert.notEqual(DICTS.pt[key], DICTS.en[key], `pt translates ${key}`);
  }
  assert.match(DICTS.en['queue.waitingWingOne'], /\{secs\}/);
  assert.match(DICTS.en['queue.waitingWingMany'], /\{n\}/);
  assert.match(DICTS.en['queue.waitingWingMany'], /\{secs\}/);
  for (const key of ['queue.waitingWingOne', 'queue.waitingWingMany', 'confirm.abandonExpedition']) {
    assert.notEqual(DICTS.es[key], DICTS.en[key], `es translates ${key}`);
    assert.notEqual(DICTS.pt[key], DICTS.en[key], `pt translates ${key}`);
  }
  const text = t('queue.waitingWingMany', { n: 2, secs: ' · 5s' });
  assert.ok(text.includes('2 pilots') && text.includes(' · 5s'));
  assert.equal(/\{\w+\}/.test(text), false);
  assert.equal(t('rooms.onlineMany', { n: 4 }), '4 pilots online');
  assert.equal(t('rooms.onlineOne', { n: 1 }), '1 pilot online');
});

test('playNow starts the guided run first and then a default offline Mine Run', () => {
  const body = fnBody(main, 'playNow');
  assert.ok(body, 'playNow is defined');
  assert.ok(body.includes('coopTutorialDone()'), 'checks the guided run flag');
  assert.ok(body.includes('startCoopTutorial()'), 'starts the guided run for new pilots');
  assert.ok(body.includes("set('solo-mode', 'coop')"));
  assert.ok(body.includes("set('solo-map', 'abyss')"));
  assert.ok(body.includes("set('solo-wingmen', '2')"));
  assert.ok(body.includes('startOfflineGame()'), 'reuses the offline start path');
  assert.ok(main.includes("$('hero-play-btn')?.addEventListener('click', () => playNow())"), 'hero Play now is wired');
});

test('guided first run is saved as an offline run and its home button leads new pilots', () => {
  const tutorial = fnBody(main, 'startCoopTutorial');
  assert.ok(tutorial, 'startCoopTutorial is defined');
  assert.match(tutorial, /state\.offline = true/);
  assert.doesNotMatch(tutorial, /state\.offline = false/);
  assert.ok(tutorial.includes("state.tutorial?.start('coop')"));
  assert.ok(tutorial.includes("state.results = null"));
  const btn = fnBody(main, 'updateCoopTutorialButton');
  assert.ok(btn.includes("classList.toggle('btn-primary', !done)"));
  assert.ok(btn.includes("classList.toggle('btn-secondary', done)"));
});

test('offline desktop shell skips the session API, hides sign-in and guards the service worker', () => {
  assert.match(main, /const OFFLINE_SHELL = location\.protocol === 'file:' \|\| new URLSearchParams\(location\.search\)\.get\('offline'\) === '1';/);
  const boot = main.slice(main.indexOf('async function boot()'), main.indexOf('function startHomeRefresh()'));
  const guardIdx = boot.indexOf('if (OFFLINE_SHELL)');
  const sessionIdx = boot.indexOf('api.session()');
  assert.ok(guardIdx > 0, 'boot detects the offline shell');
  assert.ok(sessionIdx > guardIdx, 'offline shell returns before api.session()');
  const guard = boot.slice(guardIdx, boot.indexOf('let session = null'));
  assert.ok(guard.includes('state.offlineShell = true'));
  assert.ok(guard.includes("$('signin-btn')?.classList.add('hidden')"));
  assert.ok(guard.includes("hero.offlineShellNote"));
  assert.ok(guard.includes("showScreen('hero')"));
  assert.ok(guard.includes('loadMuted(); applyTouchSetting();'));
  assert.ok(main.includes("if ('serviceWorker' in navigator && location.protocol !== 'file:' && !OFFLINE_SHELL)"), 'service worker is not registered from file:');
});

test('online count and open-room messaging render on the home screen', () => {
  assert.ok(main.includes('state.onlineCount = roomsRes.value.online'), 'refreshHome reads the online count');
  assert.ok(main.includes('renderOnlineCount(); renderRoomList();'));
  const fn = fnBody(main, 'renderOnlineCount');
  assert.ok(fn, 'renderOnlineCount is defined');
  assert.ok(fn.includes("t('rooms.onlineNone')"));
  assert.ok(fn.includes("t('rooms.onlineOne', { n })"));
  assert.ok(fn.includes("t('rooms.onlineMany', { n })"));
  assert.ok(fn.includes("t('rooms.onlineTitle')"));
  const list = fnBody(main, 'renderRoomList');
  assert.ok(list.includes("t('rooms.emptyTitle')"), 'empty state title');
  assert.ok(list.includes("t('rooms.emptySub')"), 'empty state explains wingman auto-start');
  assert.ok(css.includes('.online-count'), 'online count pill has styles');
});

test('quick-play mentions wingmen and auto-launches a solo room only when res.solo is set', () => {
  const box = fnBody(main, 'updateQueueBox');
  assert.ok(box.includes("t('queue.waitingWingOne'"), 'queue box explains the wingman fallback');
  assert.ok(box.includes("t('queue.waitingWingMany'"), 'queue box uses a pluralized line');
  const enter = fnBody(main, 'enterQueuedRoom');
  assert.ok(enter.includes('const solo = !!res.solo;'));
  assert.ok(enter.includes("t('toast.soloWingmen')"));
  assert.match(enter, /if \(solo && room\.isHost\) setTimeout\(\(\) => \{ autoLaunchQuickPlay\(room\.code\); \}, 800\);/);
  const auto = fnBody(main, 'autoLaunchQuickPlay');
  assert.ok(auto, 'autoLaunchQuickPlay is defined');
  assert.ok(auto.includes("state.screen !== 'room'"), 'only launches from the room screen');
  assert.ok(auto.includes('room.code !== code'), 'only launches the same room');
  assert.ok(auto.includes('!room.isHost'), 'only the host launches');
  assert.ok(auto.includes('api.startRoom(code)'));
  assert.ok(auto.includes('handleStartFromResponse(res)'));
  assert.ok(auto.includes("t('toast.soloLaunchFail')"));
});
