// Client wiring checks for WebRTC voice chat: DOM ids, bindings, socket events,
// lifecycle cleanup, hotkey and translations. Reads source files as text.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DICTS } from '../src/client/i18n.js';
import { DEFAULT_KEYBINDS, KEY_ACTIONS } from '../src/shared/features.js';

const read = (p) => fs.readFileSync(p, 'utf8');
const main = read('src/client/main.js');
const net = read('src/game/net.js');
const html = read('public/index.html');
const css = read('src/client/styles.css');
const game = read('src/game/game.js');

function fnBody(src, name) {
  const m = src.match(new RegExp(`(?:^|\\n)(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
  return m ? m[0] : '';
}

const VOICE_IDS = [
  'voice-lobby', 'voice-join-btn', 'voice-mute-btn', 'voice-deafen-btn', 'voice-leave-btn', 'voice-roster', 'voice-status',
  'voice-hud', 'hud-voice-join-btn', 'hud-voice-mute-btn', 'hud-voice-deafen-btn', 'hud-voice-roster',
];
const REQUIRED_KEYS = [
  'voice.join', 'voice.joinShort', 'voice.micOn', 'voice.micMuted', 'voice.soundOn', 'voice.deafened', 'voice.leave',
  'voice.connecting', 'voice.connected', 'voice.you', 'voice.mutedTag', 'voice.peerConnecting',
  'voice.err.denied', 'voice.err.noMic', 'voice.err.busy', 'voice.err.unsupported', 'voice.err.insecure', 'voice.err.failed',
];

test('main.js imports VoiceChat and keeps voice state on the app state', () => {
  assert.match(main, /import \{ VoiceChat, VOICE_SIGNAL_EVENT \} from '\.\/voice\.js';/);
  assert.match(main, /voice:\s*null,\s*voiceState:\s*null/);
});

test('all voice UI ids exist once in index.html and are referenced by main.js', () => {
  for (const id of VOICE_IDS) {
    const count = html.split(`id="${id}"`).length - 1;
    assert.equal(count, 1, `index.html has exactly one #${id}`);
    assert.ok(main.includes(`'${id}'`), `main.js references #${id}`);
  }
});

test('no voice id in main.js is missing from index.html', () => {
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const referenced = new Set([...main.matchAll(/['"]((?:hud-)?voice-[a-z-]+)['"]/g)].map((m) => m[1]));
  assert.ok(referenced.size >= VOICE_IDS.length, 'voice ids are referenced');
  for (const id of referenced) {
    if (!/-btn$|-roster$|-lobby$|-hud$|-status$/.test(id)) continue;
    assert.ok(htmlIds.has(id), `#${id} exists in index.html`);
  }
});

test('voice i18n keys exist in en, es and pt with real translations', () => {
  for (const key of REQUIRED_KEYS) {
    for (const lang of ['en', 'es', 'pt']) {
      const value = DICTS[lang]?.[key];
      assert.equal(typeof value, 'string', `${lang} has ${key}`);
      assert.ok(value.trim().length > 0, `${lang}:${key} is not empty`);
    }
  }
  for (const key of ['voice.join', 'voice.err.denied', 'voice.leave', 'voice.connected']) {
    assert.notEqual(DICTS.es[key], DICTS.en[key], `es translates ${key}`);
    assert.notEqual(DICTS.pt[key], DICTS.en[key], `pt translates ${key}`);
  }
  for (const lang of ['en', 'es', 'pt']) assert.match(DICTS[lang]['voice.connected'], /\{n\}/, `${lang} connected has {n}`);
  const used = new Set([...main.matchAll(/['"](voice\.[a-zA-Z.]+)['"]/g)].map((m) => m[1]));
  for (const key of used) {
    for (const lang of ['en', 'es', 'pt']) assert.equal(typeof DICTS[lang]?.[key], 'string', `${lang} has ${key} used by main.js`);
  }
});

test('lobby and HUD voice buttons are bound in main.js', () => {
  assert.ok(main.includes("$('voice-join-btn')?.addEventListener('click'"), 'lobby join bound');
  assert.ok(main.includes("$('hud-voice-join-btn')?.addEventListener('click'"), 'HUD join bound');
  assert.ok(main.includes("['voice-mute-btn', 'hud-voice-mute-btn']"), 'mute buttons bound');
  assert.ok(main.includes("['voice-deafen-btn', 'hud-voice-deafen-btn']"), 'deafen buttons bound');
  assert.ok(main.includes("$('voice-leave-btn')?.addEventListener('click'"), 'leave bound');
  const bind = main.slice(main.indexOf("$('voice-join-btn')?.addEventListener"), main.indexOf("$('voice-leave-btn')?.addEventListener"));
  assert.ok(bind.includes('joinVoice'), 'join uses joinVoice');
  assert.ok(bind.includes('toggleMute'), 'mute uses toggleMute');
  assert.ok(bind.includes('toggleDeafen'), 'deafen uses toggleDeafen');
  const leave = main.slice(main.indexOf("$('voice-leave-btn')?.addEventListener"), main.indexOf("$('voice-leave-btn')?.addEventListener") + 220);
  assert.ok(leave.includes('.leave()') && leave.includes('renderVoice()'), 'leave stops voice and re-renders');
});

test('ensureVoice creates VoiceChat with the room socket signal, ICE config and block filter', () => {
  const body = fnBody(main, 'ensureVoice');
  assert.ok(body, 'ensureVoice is defined');
  assert.ok(body.includes('new VoiceChat('));
  assert.ok(body.includes('selfId: state.pid'));
  assert.ok(body.includes('state.socket.broadcast(VOICE_SIGNAL_EVENT, data)'));
  assert.ok(body.includes('api.voiceIce()'));
  assert.ok(body.includes('isNameMuted(name) || isNameBlocked(name)'));
  assert.ok(body.includes('onState:'));
  assert.ok(body.includes('state.voice !== v'), 'stale instances do not overwrite state');
  const stop = fnBody(main, 'stopVoice');
  assert.ok(stop.includes('voice.leave()'));
  assert.ok(stop.includes('state.voice = null'));
  assert.ok(stop.includes('state.voiceState = null'));
});

test('joinVoice guards on a live online room socket and toasts failures', () => {
  const body = fnBody(main, 'joinVoice');
  assert.ok(body, 'joinVoice is defined');
  assert.ok(body.includes('state.socketStatus !== \'connected\'') || body.includes("state.socketStatus !== 'connected'"));
  assert.ok(body.includes('state.socket?.connected'));
  assert.ok(body.includes('.join({ name:'));
  assert.ok(body.includes("appToast(t(state.voiceState?.error || 'voice.err.failed'), 'error')"));
});

test('room socket events are routed to voice', () => {
  const broadcast = fnBody(main, 'handleBroadcast');
  assert.ok(broadcast.includes('event === VOICE_SIGNAL_EVENT'));
  assert.ok(broadcast.includes('state.voice?.handleSignal({ ...data, n: name, c: color })'));
  const presence = fnBody(main, 'handlePresence');
  assert.ok(presence.includes('state.voice?.handlePresence(members)'));
  const message = fnBody(main, 'handleSocketMessage');
  assert.ok(message.includes('state.voice?.handleSocketReady()'));
  const connect = fnBody(main, 'connectSocket');
  assert.ok(connect.includes('if (state.voice) stopVoice()'), 'previous room voice is stopped before reconnecting');
  const status = fnBody(main, 'handleSocketStatus');
  assert.ok(status.includes('renderVoice()'), 'socket status refreshes the voice buttons');
  assert.ok(!status.includes('stopVoice'), 'a signaling reconnect does not drop the microphone');
});

test('voice signals are bound to the realtime attachment, not the payload claims', () => {
  const body = fnBody(main, 'handleBroadcast');
  const branch = body.slice(body.indexOf('event === VOICE_SIGNAL_EVENT'), body.indexOf("event === 'chat'"));
  assert.ok(branch.length > 50, 'voice branch exists');
  assert.ok(branch.includes('if (own || !data || typeof data !== \'object\') return;'), 'own and malformed broadcasts are ignored');
  assert.ok(branch.includes('Array.isArray(state.presenceMembers)'), 'sender lookup uses the presence snapshot');
  assert.ok(branch.includes('members.find((m) => m && m.connectionId === msg.connectionId)'), 'sender is found by connectionId');
  assert.ok(branch.includes('pid !== data.from'), 'payload from must match the presence pid');
  assert.ok(branch.includes('sender.userId !== msg.userId'), 'userId must match when both are present');
  assert.ok(branch.includes("m.connectionId !== sender.connectionId && m.data?.i === pid && typeof m.userId === 'string' && m.userId !== msg.userId"), 'a pid claimed by a different user is rejected');
  assert.ok(branch.includes('sender.data?.n') && branch.includes('sender.data?.c'), 'name and color come from presence when available');
  assert.ok(branch.indexOf('pid !== data.from') < branch.indexOf('handleSignal'), 'checks run before the signal is delivered');
  assert.ok(!branch.includes('state.voice?.handleSignal(data)'), 'raw payload data is never passed through');
});

test('muting or blocking a pilot drops them from an active voice session', () => {
  assert.ok(fnBody(main, 'toggleMuteName').includes('state.voice?.enforceBlocks?.()'), 'local mute enforces voice blocks');
  assert.ok(fnBody(main, 'blockPilot').includes('state.voice?.enforceBlocks?.()'), 'account block enforces voice blocks');
  const presence = fnBody(main, 'handlePresence');
  assert.ok(presence.indexOf('handlePresence(members)') < presence.indexOf('enforceBlocks'), 'presence updates re-check blocks after peer names refresh');
});

test('voice stops before closing the socket when leaving online rooms', () => {
  const names = ['cleanupLocal', 'startPractice', 'startCoopTutorial', 'startOfflineGame', 'launchOfflineQuick', 'launchChallengeRun', 'launchExpeditionStage', 'startDailyRun'];
  for (const name of names) {
    const body = fnBody(main, name);
    assert.ok(body, `${name} is defined`);
    const stop = body.indexOf('stopVoice()');
    const close = body.indexOf('state.socket.close()');
    assert.ok(close > -1, `${name} closes the room socket`);
    assert.ok(stop > -1 && stop < close, `${name} stops voice before closing the socket`);
  }
});

test('N key toggles the voice mic only in rooms and does not clash with flight keys', () => {
  const handle = main.slice(main.indexOf("if (e.code === 'KeyN'"));
  assert.ok(handle.length > 0, 'KeyN handler exists');
  const snippet = handle.slice(0, 420);
  assert.ok(snippet.includes('state.voice?.joined'));
  assert.ok(snippet.includes("state.screen === 'room' || state.screen === 'game'"));
  assert.ok(snippet.includes('!state.offline && !state.practice && !state.inGameChat'));
  assert.ok(snippet.includes('state.voice.toggleMute()'));
  assert.ok(snippet.indexOf("if (e.code === 'KeyN'") < snippet.indexOf('toggleMute()'));
  assert.ok(!Object.values(DEFAULT_KEYBINDS).includes('KeyN'), 'no rebindable action uses KeyN');
  assert.ok(!KEY_ACTIONS.some((a) => a.def === 'KeyN'));
  assert.ok(!game.includes("'KeyN'"), 'the engine does not bind KeyN');
});

test('renderVoice shows voice only in online rooms and never injects HTML', () => {
  const body = fnBody(main, 'renderVoice');
  assert.ok(body, 'renderVoice is defined');
  assert.ok(body.includes('!state.offline && !state.practice && !state.portal && !state.offlineShell'));
  assert.ok(body.includes("state.screen === 'room'") && body.includes("state.screen === 'game'"));
  assert.ok(body.includes('textContent'));
  assert.ok(body.includes('btn.disabled = !linkReady || connecting'));
  assert.ok(body.includes("t('voice.connected', { n: count })"));
  assert.ok(body.includes("status.classList.toggle('is-error'"));
  assert.ok(!body.includes('innerHTML'), 'renderVoice does not use innerHTML');
  const chips = fnBody(main, 'voiceRosterChips');
  assert.ok(chips, 'voiceRosterChips is defined');
  assert.ok(chips.includes("'voice-chip'"));
  assert.ok(chips.includes("'is-speaking'") && chips.includes("'is-muted'") && chips.includes("'is-self'"));
  assert.ok(chips.includes("'voice-dot'") && chips.includes("'voice-name'") && chips.includes("'voice-mute-tag'"));
  assert.ok(chips.includes('chip.dataset.voiceId'), 'chips carry their peer id for in-place updates');
  assert.ok(!chips.includes('innerHTML'));
  assert.ok(fnBody(main, 'showScreen').includes('renderVoice()'));
  assert.ok(fnBody(main, 'renderRoom').includes('renderVoice()'));
  assert.ok(fnBody(main, 'enterRoom').includes('renderVoice()'));
  const langBlock = main.slice(main.indexOf('onLanguageChange(() => {'), main.indexOf('onLanguageChange(() => {') + 500);
  assert.ok(langBlock.includes('renderVoice()'), 'language changes refresh voice labels');
});

test('roster chips rebuild only when peer data changes; speaking toggles classes in place', () => {
  const body = fnBody(main, 'renderVoice');
  assert.ok(main.includes('const voiceRosterSig = { \'voice-roster\': \'\', \'hud-voice-roster\': \'\' };'), 'roster signature cache exists');
  assert.ok(body.includes('getLang()'), 'language is part of the roster signature');
  assert.ok(body.includes('const sig = joined'), 'signature only covers joined peers');
  assert.ok(body.includes('p.id, p.name, p.color, p.muted ? 1 : 0, p.self ? 1 : 0, p.connected === false ? 0 : 1'), 'signature ignores speaking');
  const check = body.indexOf('if (voiceRosterSig[id] !== sig)');
  const rebuild = body.indexOf('box.replaceChildren(...voiceRosterChips(snap).map((c) => c.cloneNode(true)))');
  assert.ok(check > -1 && rebuild > check, 'chips rebuild only when the signature changed');
  assert.ok(body.includes("box.querySelectorAll('.voice-chip[data-voice-id]')"), 'existing chips are found for in-place updates');
  assert.ok(body.includes("chip.classList.toggle('is-speaking', !!p.speaking && !p.muted)"), 'speaking toggles the class in place');
  assert.ok(body.includes("chip.classList.toggle('is-muted', !!p.muted)"), 'muted toggles the class in place');
  assert.equal((body.match(/replaceChildren/g) || []).length, 1, 'replaceChildren is not called on speaking changes');
});

test('voice rosters are not live regions (screen readers do not hear every speaking change)', () => {
  assert.ok(!/id="voice-roster"[^>]*aria-live/.test(html), '#voice-roster has no aria-live');
  assert.ok(!/id="hud-voice-roster"[^>]*aria-live/.test(html), '#hud-voice-roster has no aria-live');
  assert.ok(/id="voice-status"[^>]*role="status"/.test(html), 'the status line stays a live status message');
});

test('net.js exposes voiceIce calling the worker route', () => {
  assert.ok(net.includes("voiceIce: () => request('/api/voice/ice')"));
});

test('voice UI styles exist for chips, speaking, muted and remote audio', () => {
  for (const sel of ['.voice-panel', '.voice-chip', '.voice-chip.is-speaking', '.voice-chip.is-muted', '.voice-status.is-error', '.voice-audio', '.voice-hint']) {
    assert.ok(css.includes(sel), `styles.css has ${sel}`);
  }
});
