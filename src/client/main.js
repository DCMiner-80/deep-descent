// App controller: auth screens, lobby, room state, chat, results and Game wiring.
import '@fontsource/orbitron/500.css';
import '@fontsource/orbitron/700.css';
import '@fontsource/orbitron/900.css';
import '@fontsource/rajdhani/400.css';
import '@fontsource/rajdhani/500.css';
import '@fontsource/rajdhani/600.css';
import '@fontsource/rajdhani/700.css';
import './styles.css';
import { Game } from '../game/game.js';
import { api, RoomSocket } from '../game/net.js';
import { VoiceChat, VOICE_SIGNAL_EVENT } from './voice.js';
import { MODES, DIFFICULTIES, PLAYER_COLORS, KILL_LIMIT, MODIFIERS, MAX_WINGMEN, cleanCallsign, cleanRoomName, TEAM_COLORS, TEAM_NAMES, TEAM_SHORT } from '../shared/config.js';
import { getMapDef } from '../game/level.js';
import {
  SHIP_CLASSES, LOADOUTS, COSMETICS, COSMETIC_KINDS, resolveSelection, cleanChat, KEY_ACTIONS, DEFAULT_KEYBINDS,
  keyLabel, normalizeFriendCode, getChallenges, challengeProgress, OBJECTIVES, PALETTES, runXp, newUnlocks,
  levelFromXp, xpProgress, isKeyCode, offlineImportRuns,
  buildExpedition, expeditionXpMultiplier, sanitizeExpeditionCarry, mineNightRange,
  normalizeModifier, chaosConfig, seasonTrack, mineNightActive, mineNightXp, MINE_NIGHT_SKIN, ghostFromReplay,
} from '../shared/features.js';
import { Tutorial, tutorialDone, advancedTutorialDone, coopTutorialDone } from './tutorial.js';
import { TouchControls, isTouchDevice } from './touch.js';
import { downloadResultCard } from './resultcard.js';
import { t, getLang, setLang, applyLanguage, onLanguageChange } from './i18n.js';
import { COMMUNITY_RAID, RAID } from '../shared/epic.js';
import { openReplay, closeReplay } from './replay.js';
import { initPush, refreshPush } from './push.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const pad2 = (n) => String(n).padStart(2, '0');
const fmtTime = (sec) => { const s = Math.max(0, Math.floor(sec || 0)); return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`; };

const state = {
  user: null, pid: '', callsign: 'Pilot', joinOrder: 0, color: PLAYER_COLORS[0],
  room: null, rooms: [], stats: null, socket: null, socketCode: '', socketStatus: 'idle',
  connectionId: null, presenceMembers: [], voice: null, voiceState: null, screen: 'loading', results: null, resultsOpen: false,
  pauseOpen: false, inGameChat: false, finishSent: new Set(), homeTimer: null, pingTimer: null,
  busy: false, returnRoom: '', homeLoading: false, lastRoomRefresh: 0, ignoreLockFailureUntil: 0,
  practice: false, offline: false, offlineShell: false, team: 0, records: null, onlineCount: null,
  identity: resolveSelection({}), profile: null, offlineProfile: null, recordFilter: { map: '', mode: '', season: '' },
  social: null, challenges: null, muted: new Set(), rebindAction: null, invited: new Set(),
  daily: null, dailyInfo: null, dailyTimer: null, queue: { active: false, timer: null },
  blocked: new Set(), confirmSent: new Set(), recordOpen: false,
  party: null, partyTimer: null, partyEntering: '', partyEnteredRoom: '', partyEnterFailed: '',
  weeklyInfo: null, seedActive: null, pendingSeed: '', challengeRun: null, replaySent: new Set(),
  myReports: null, expedition: null,
  portal: false, publicStats: null, publicStatsAt: 0, publicStatsLoading: false, heroTimer: null, clipBusy: false,
  spectating: false,
};

const modeName = (mode) => (MODES[mode] || MODES.coop).name;
const isPveMode = (mode) => mode === 'coop' || mode === 'survival' || mode === 'raid';
const mapName = (id, fallback = 'Abyss Mine') => getMapDef(id)?.name || fallback;
const clampPct = (n) => Math.max(0, Math.min(100, Number(n) || 0));
// The desktop app's bundled shell loads this page from disk (file:) or with ?offline=1: solo modes only.
const OFFLINE_SHELL = location.protocol === 'file:' || new URLSearchParams(location.search).get('offline') === '1';
// Portal guest build (?portal=1, ?guest=1, or the packed portal index.html flag): offline play only, no sign-in and no community links.
const PORTAL_MODE = new URLSearchParams(location.search).get('portal') === '1' || new URLSearchParams(location.search).get('guest') === '1' || globalThis.__DD_PORTAL__ === true;
// Community Discord invite. Leave empty until the server exists; set an https invite URL to show the link.
const COMMUNITY_DISCORD_URL = '';
// Portal and offline-shell builds stay fully local: usage metrics are skipped (no network calls).
function trackEvent(event) {
  if (PORTAL_MODE || OFFLINE_SHELL) return Promise.resolve();
  return api.metric(event).catch(() => {});
}
function applyCommunityLink() {
  const link = $('discord-link');
  if (!link) return;
  let url = null;
  try { url = COMMUNITY_DISCORD_URL ? new URL(COMMUNITY_DISCORD_URL) : null; } catch { url = null; }
  if (state.portal) { link.classList.add('hidden'); link.removeAttribute('href'); return; }
  if (url && url.protocol === 'https:') { link.href = url.href; link.classList.remove('hidden'); }
  else { link.classList.add('hidden'); link.removeAttribute('href'); }
}

function profileSelection(p) {
  const c = p?.cosmetics || {};
  return { shipClass: p?.shipClass || 'vanguard', loadout: p?.loadout || 'skirmisher', skin: c.skin || 'standard', trail: c.trail || 'ion', badge: c.badge || 'rookie', decal: c.decal || 'none' };
}

function offlineProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem('dd_offline_profile') || '{}');
    const xp = Math.max(0, Math.floor(Number(raw.xp) || 0));
    const bonusCosmetics = Array.isArray(raw.bonusCosmetics) ? [...new Set(raw.bonusCosmetics.filter((id) => typeof id === 'string'))].slice(0, 20) : [];
    return {
      callsign: cleanCallsign(raw.callsign) || '', xp, importedBy: typeof raw.importedBy === 'string' ? raw.importedBy : '',
      identity: resolveSelection(raw.identity || {}, levelFromXp(xp), bonusCosmetics),
      bonusCosmetics,
      runs: Array.isArray(raw.runs) ? raw.runs.slice(0, 30) : [],
    };
  } catch {
    return { callsign: '', xp: 0, importedBy: '', identity: resolveSelection({}, 1), bonusCosmetics: [], runs: [] };
  }
}

// Cosmetic ids unlocked outside the level path (for example the Mine Night skin).
// Signed-in profiles carry them inside profile.unlocked; offline profiles store bonusCosmetics.
function profileBonus(p) {
  const set = new Set();
  if (p?.unlocked && typeof p.unlocked === 'object') {
    for (const list of Object.values(p.unlocked)) if (Array.isArray(list)) for (const id of list) if (typeof id === 'string') set.add(id);
  }
  if (Array.isArray(p?.bonusCosmetics)) for (const id of p.bonusCosmetics) if (typeof id === 'string') set.add(id);
  return [...set];
}

function saveOffline(p) {
  try { localStorage.setItem('dd_offline_profile', JSON.stringify(p)); } catch { /* ignore */ }
  state.offlineProfile = p;
}

// Offline XP, unlocks and records live in this browser only. Offer a one-time import to signed-in pilots.
function refreshOfflineImport() {
  const panel = $('offline-import-panel'); if (!panel) return;
  const sub = state.user?.sub || '';
  const prof = offlineProfile();
  const runs = sub ? offlineImportRuns(prof.runs, state.pid) : [];
  let dismissed = false;
  try { dismissed = sessionStorage.getItem('dd_offline_import_dismissed') === sub; } catch { /* ignore */ }
  const eligible = !!sub && prof.importedBy !== sub && !dismissed && runs.length > 0;
  panel.classList.toggle('hidden', !eligible);
  if (!eligible) return;
  const text = $('offline-import-text');
  if (text) text.textContent = `Offline progress on this device: LVL ${levelFromXp(prof.xp)} · ${prof.xp} XP · ${prof.runs.length} sortie${prof.runs.length === 1 ? '' : 's'}. Import the XP to this account?`;
  const btn = $('offline-import-btn'); if (btn) btn.disabled = !runs.length;
}

async function importOfflineProgress() {
  if (!state.user || state.busy) return;
  const prof = offlineProfile();
  const runs = offlineImportRuns(prof.runs, state.pid);
  if (!runs.length) { appToast('No offline sorties to import.', 'warn'); return; }
  state.busy = true;
  const btn = $('offline-import-btn'); if (btn) { btn.disabled = true; btn.classList.add('loading'); }
  try {
    const res = await api.importOffline(runs, prof.bonusCosmetics?.includes(MINE_NIGHT_SKIN) ? { mineNightSkin: true } : {});
    prof.importedBy = state.user.sub; saveOffline(prof);
    if (res?.profile) { state.profile = res.profile; syncIdentityToGame(); renderProfile(); }
    $('offline-import-panel')?.classList.add('hidden');
    appToast(t('toast.offlineImported', { n: res?.xpGained ?? 0 }), 'good');
    refreshHome();
  } catch (err) {
    if (err?.code === 'already_imported') {
      prof.importedBy = state.user.sub; saveOffline(prof);
      $('offline-import-panel')?.classList.add('hidden');
      appToast('Offline progress was already imported to this account.', 'info');
    } else if (err?.code === 'nothing_to_import') {
      appToast('No offline sorties to import.', 'warn');
    } else showError(err.message || 'Could not import offline progress.', 'app-error');
  } finally {
    state.busy = false;
    if (btn) { btn.disabled = false; btn.classList.remove('loading'); }
    refreshOfflineImport();
  }
}

function loadMuted() {
  try {
    const raw = JSON.parse(localStorage.getItem('dd_muted') || '[]');
    state.muted = new Set(Array.isArray(raw) ? raw.map((n) => String(n).toLowerCase()).slice(0, 100) : []);
  } catch { state.muted = new Set(); }
}
function saveMuted() { try { localStorage.setItem('dd_muted', JSON.stringify([...state.muted])); } catch { /* ignore */ } }
function isNameMuted(name) { return state.muted.has(String(name || '').toLowerCase()); }
function toggleMuteName(name) {
  const key = String(name || '').toLowerCase(); if (!key) return;
  if (state.muted.has(key)) state.muted.delete(key); else state.muted.add(key);
  saveMuted();
  state.voice?.enforceBlocks?.();
  if (state.screen === 'room') renderRoom();
  else if (state.screen === 'home') renderSocial();
  appToast(state.muted.has(key) ? `${name} muted locally.` : `${name} unmuted.`, 'info');
}

// Account-level blocks: apply on every device and hide blocked pilots' chat.
function isNameBlocked(name) { return state.blocked.has(String(name || '').toLowerCase()); }
function setBlockedList(list) {
  const rows = Array.isArray(list) ? list : [];
  state.blocked = new Set(rows.flatMap((b) => [b?.name, ...(Array.isArray(b?.names) ? b.names : [])]).map((n) => String(n || '').toLowerCase()).filter(Boolean));
  if (state.social) state.social.blocked = rows;
}
function setBlockedFromSocial(data) { setBlockedList(data?.blocked || []); }
function applyBlockedResponse(res) { if (Array.isArray(res?.blocked)) setBlockedList(res.blocked); }
async function blockPilot(payload, name) {
  try {
    const res = await api.blockPilot(payload);
    applyBlockedResponse(res);
    state.voice?.enforceBlocks?.();
    appToast(t('toast.blocked', { name: name || 'pilot' }), 'warn');
    return true;
  } catch (err) {
    appToast(err.message || 'Could not block that pilot.', 'error');
    return false;
  }
}

function syncIdentityToGame() {
  if (state.offline && state.offlineProfile) game.setIdentity(resolveSelection(state.offlineProfile.identity, levelFromXp(state.offlineProfile.xp), state.offlineProfile.bonusCosmetics || []));
  else if (state.profile) game.setIdentity(resolveSelection(profileSelection(state.profile), state.profile.level || 1, profileBonus(state.profile)));
  else game.setIdentity(resolveSelection(state.identity || {}));
  state.identity = game.identity;
}

function applyTouchSetting() {
  const mode = game.settings.touchMode || 'auto';
  const on = mode === 'on' || (mode === 'auto' && isTouchDevice());
  state.touch?.setEnabled(on);
  state.touch?.setVisible(state.screen === 'game' && game.screenMode === 'match' && !state.spectating);
}

function getPid() {
  try {
    let p = sessionStorage.getItem('dd_pid');
    if (!p) {
      const bytes = crypto.getRandomValues(new Uint8Array(8));
      p = 'p' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      sessionStorage.setItem('dd_pid', p);
    }
    return p;
  } catch { return 'p' + Math.random().toString(36).slice(2, 12); }
}

function savedCallsign() {
  try { return cleanCallsign(localStorage.getItem('dd_callsign') || ''); } catch { return ''; }
}

function saveCallsign(name) {
  try { localStorage.setItem('dd_callsign', name); } catch { /* ignore */ }
}

function currentCallsign() {
  const input = $('callsign-input');
  const raw = cleanCallsign(input?.value || state.callsign || state.user?.name || 'Pilot');
  return raw || 'Pilot';
}

function setCallsign(name) {
  const c = cleanCallsign(name) || 'Pilot';
  state.callsign = c;
  const input = $('callsign-input'); if (input) input.value = c;
  saveCallsign(c);
}

// The server renames a duplicate callsign in a room (for example "Bob" becomes "Bob 2").
function adoptRoomCallsign(room) {
  const self = room?.members?.find((m) => m.self);
  const c = cleanCallsign(self?.callsign || '');
  if (!c || c === state.callsign) return;
  setCallsign(c);
  const un = $('user-name');
  if (un && state.user) un.textContent = c.toUpperCase();
  game.updateSelfIdentity?.({ name: c });
}

function appToast(text, kind = 'info') {
  const root = $('app-toasts');
  if (!root) return;
  const n = el('div', `app-toast toast-${kind}`, String(text).slice(0, 160));
  root.append(n);
  setTimeout(() => n.classList.add('toast-out'), 3200);
  setTimeout(() => n.remove(), 3700);
}

function showError(msg, id = 'app-error') {
  const box = $(id);
  if (!box) { appToast(msg, 'error'); return; }
  box.textContent = msg;
  box.classList.remove('hidden');
  clearTimeout(box._t);
  box._t = setTimeout(() => box.classList.add('hidden'), 6000);
}

function showScreen(name) {
  state.screen = name;
  document.body.dataset.screen = name;
  const screens = { hero: 'hero-overlay', home: 'home-overlay', room: 'room-overlay', solo: 'solo-overlay', game: 'hud' };
  for (const [key, id] of Object.entries(screens)) $(id)?.classList.toggle('hidden', key !== name);
  if (name !== 'game') {
    $('chat-bar')?.classList.add('hidden');
    $('pause-overlay')?.classList.add('hidden');
    state.pauseOpen = false; state.inGameChat = false;
    state.touch?.resetInputs?.();
  }
  if (name === 'home' && state.user) { startHomeRefresh(); startDailyTimer(); startPartyPolling(); refreshParty(); } else { stopHomeRefresh(); stopDailyTimer(); stopPartyPolling(); }
  if (name !== 'home') stopQueuePolling(true);
  state.touch?.setVisible(name === 'game' && game.screenMode === 'match' && !state.spectating);
  renderVoice();
}

// ---------------------------------------------------------------------------
// Game construction and transport callbacks
// ---------------------------------------------------------------------------
const transport = {
  get connected() { return !!state.socket && state.socket.connected; },
  broadcast(event, data) { return state.socket ? state.socket.broadcast(event, data) : false; },
};

const game = new Game($('gl'), {
  transport,
  onFatal: (msg) => { $('loading-overlay')?.classList.add('hidden'); $('fatal-overlay')?.classList.remove('hidden'); const t = $('fatal-text'); if (t && msg) t.textContent = msg; },
  onEnterGame: () => { showScreen('game'); hidePause(); closeResultsOverlay(); applyTouchSetting(); },
  onMissionEnd: (summary) => handleMissionEnd(summary),
  onLockChange: (locked) => handleLockChange(locked),
  onRequestChat: () => openGameChat(),
  onRequestUnlock: () => { hidePause(); closeGameChat(false); state.inGameChat = false; game.setChatOpen(false); game.releaseLock(); },
  onRequestPresence: () => sendPresence(),
  onTutorialAction: (action) => state.tutorial?.notify(action),
  isMuted: (name) => isNameMuted(name),
  onMatchState: (payload) => { if (state.room && !state.offline && !state.spectating && payload?.matchId) api.syncState(state.room.code, { matchId: payload.matchId, state: payload }).catch(() => {}); },
});
window.__deepDescent = game;
window.__ddApp = state;
state.tutorial = new Tutorial(game, {
  onDone: () => {
    if (state.tutorial?.includeCoop) {
      updateCoopTutorialButton();
      appToast(t('coop.doneToast'), 'good');
      trackEvent('coop_tutorial_done').catch(() => {});
      return;
    }
    appToast('Flight School complete. Controls unlocked.', 'good'); trackEvent('tutorial_done').catch(() => {});
  },
});
state.touch = new TouchControls(game, {
  onPause: () => { if (state.screen === 'game' && !game.ended && !state.resultsOpen) showPause(); },
});
loadMuted();

// ---------------------------------------------------------------------------
// Presence + realtime helpers
// ---------------------------------------------------------------------------
function sendPresence() {
  // Spectator tickets cannot send presence; the crew roster must not change.
  if (state.spectating) return;
  if (!state.socket || !state.room) return;
  state.socket.sendPresence({ i: state.pid, n: state.callsign, c: state.color, j: state.joinOrder, t: state.team || 0, k: state.identity });
}

function updateSocketUI() {
  const txt = $('room-socket-text'); const pill = $('room-link-pill');
  if (txt) txt.textContent = state.socketStatus === 'connected' ? 'CREW LINK ONLINE' : state.socketStatus === 'connecting' ? 'LINKING' : state.socketStatus === 'unauthorized' ? 'SESSION EXPIRED' : 'RECONNECTING';
  if (pill) pill.classList.toggle('bad', state.socketStatus !== 'connected' && state.socketStatus !== 'idle');
}

// ---------------------------------------------------------------------------
// Voice chat: peer-to-peer WebRTC mesh, signaling over the room socket.
// ---------------------------------------------------------------------------
function ensureVoice() {
  if (state.voice) return state.voice;
  const v = new VoiceChat({
    selfId: state.pid,
    signal: (data) => (state.socket && state.socket.connected ? state.socket.broadcast(VOICE_SIGNAL_EVENT, data) : false),
    fetchIceConfig: () => api.voiceIce().catch(() => null),
    isPeerBlocked: (name) => isNameMuted(name) || isNameBlocked(name),
    onState: (snap) => { if (state.voice !== v) return; state.voiceState = snap; renderVoice(); },
  });
  state.voice = v;
  return v;
}

function stopVoice() {
  const voice = state.voice;
  if (voice) { try { voice.leave(); } catch { /* ignore */ } }
  state.voice = null;
  state.voiceState = null;
  renderVoice();
}

async function joinVoice() {
  if (state.voice?.joined || state.voice?.getSnapshot?.().connecting) return;
  if (!state.room || state.offline || state.practice || state.socketStatus !== 'connected' || !state.socket?.connected) {
    appToast(t('voice.err.failed'), 'error');
    return;
  }
  const voice = ensureVoice();
  const ok = await voice.join({ name: currentCallsign() || 'Pilot', color: state.color || '#7fe6ff' });
  if (!ok) appToast(t(state.voiceState?.error || 'voice.err.failed'), 'error');
  renderVoice();
}

function voiceRosterChips(snap) {
  const chips = [];
  for (const p of snap?.peers || []) {
    if (!p || typeof p !== 'object') continue;
    const color = /^#[0-9a-fA-F]{6}$/.test(p.color || '') ? p.color : '#7fe6ff';
    const cls = ['voice-chip'];
    if (p.self) cls.push('is-self');
    if (p.speaking && !p.muted) cls.push('is-speaking');
    if (p.muted) cls.push('is-muted');
    const chip = el('span', cls.join(' '));
    chip.dataset.voiceId = String(p.id || '');
    chip.style.setProperty('--c', color);
    const dot = el('i', 'voice-dot'); dot.setAttribute('aria-hidden', 'true');
    const name = String(p.name || 'Pilot').slice(0, 16);
    const nm = el('span', 'voice-name', p.self ? `${name} (${t('voice.you')})` : name);
    chip.append(dot, nm);
    if (p.muted) chip.append(el('span', 'voice-mute-tag', t('voice.mutedTag')));
    chip.title = p.connected === false ? t('voice.peerConnecting') : '';
    chips.push(chip);
  }
  return chips;
}

// Last roster signature per box. Speaking changes only toggle classes in place;
// the chips rebuild only when names, mute state, connection state or language change.
const voiceRosterSig = { 'voice-roster': '', 'hud-voice-roster': '' };

function renderVoice() {
  const snap = state.voiceState;
  const joined = !!snap?.joined;
  const connecting = !!snap?.connecting;
  const count = Number(snap?.count) || 0;
  const err = String(snap?.error || '');
  const online = !!(state.room && !state.offline && !state.practice && !state.portal && !state.offlineShell && (state.screen === 'room' || state.screen === 'game'));
  const linkReady = state.socketStatus === 'connected';
  $('voice-lobby')?.classList.toggle('hidden', !(online && state.screen === 'room'));
  $('voice-hud')?.classList.toggle('hidden', !(online && state.screen === 'game'));
  const peers = joined ? (snap?.peers || []).filter((p) => p && typeof p === 'object') : [];
  const sig = joined
    ? `${getLang()}|` + peers.map((p) => [p.id, p.name, p.color, p.muted ? 1 : 0, p.self ? 1 : 0, p.connected === false ? 0 : 1].join('|')).join(';')
    : '';
  for (const id of ['voice-roster', 'hud-voice-roster']) {
    const box = $(id);
    if (!box) continue;
    if (voiceRosterSig[id] !== sig) {
      voiceRosterSig[id] = sig;
      box.replaceChildren(...voiceRosterChips(snap).map((c) => c.cloneNode(true)));
    }
    for (const chip of box.querySelectorAll('.voice-chip[data-voice-id]')) {
      const p = peers.find((q) => String(q.id || '') === chip.dataset.voiceId);
      if (!p) continue;
      chip.classList.toggle('is-speaking', !!p.speaking && !p.muted);
      chip.classList.toggle('is-muted', !!p.muted);
    }
  }
  for (const id of ['voice-join-btn', 'hud-voice-join-btn']) {
    const btn = $(id);
    if (!btn) continue;
    btn.classList.toggle('hidden', joined || connecting);
    btn.disabled = !linkReady || connecting;
  }
  for (const id of ['voice-mute-btn', 'hud-voice-mute-btn']) {
    const btn = $(id);
    if (!btn) continue;
    btn.classList.toggle('hidden', !joined);
    btn.textContent = snap?.muted ? t('voice.micMuted') : t('voice.micOn');
    btn.setAttribute('aria-pressed', String(!!snap?.muted));
  }
  for (const id of ['voice-deafen-btn', 'hud-voice-deafen-btn']) {
    const btn = $(id);
    if (!btn) continue;
    btn.classList.toggle('hidden', !joined);
    btn.textContent = snap?.deafened ? t('voice.deafened') : t('voice.soundOn');
    btn.setAttribute('aria-pressed', String(!!snap?.deafened));
  }
  const leaveBtn = $('voice-leave-btn');
  if (leaveBtn) leaveBtn.classList.toggle('hidden', !joined);
  const status = $('voice-status');
  if (status) {
    status.textContent = err ? t(err) : joined ? t('voice.connected', { n: count }) : connecting ? t('voice.connecting') : '';
    status.classList.toggle('is-error', !!err);
  }
}

function handleSocketStatus(status) {
  state.socketStatus = status;
  updateSocketUI();
  if (status === 'disconnected') {
    if (state.screen === 'game') game.onSocketDisconnected();
  } else if (status === 'connected') {
    sendPresence();
    if (state.screen === 'room' && state.room) refreshRoomSilent(true).then(() => { if (state.screen === 'room') renderRoom(); });
  } else if (status === 'unauthorized') {
    appToast('Your session expired. Sign in again.', 'error');
    if (state.spectating) leaveSpectate(); else leaveRoom();
  }
  renderVoice();
}

function handleSocketMessage(msg) {
  if (!msg || !msg.type) return;
  if (msg.type === 'ready') {
    state.connectionId = msg.connectionId;
    sendPresence();
    state.voice?.handleSocketReady();
    if (state.screen === 'game' && state.room && (game.screenMode === 'match' || game.spectating)) game.onSocketReady(msg.connectionId);
    return;
  }
  if (msg.type === 'presence') { handlePresence(msg.members || []); return; }
  if (msg.type === 'broadcast') { handleBroadcast(msg); return; }
}

function handlePresence(members) {
  state.presenceMembers = members;
  if (state.screen === 'game' && game.screenMode === 'match') game.onPresence(members);
  if (state.room) updateCrewOnline(members);
  state.voice?.handlePresence(members);
  state.voice?.enforceBlocks?.();
}

function updateCrewOnline(members) {
  const list = $('crew-list');
  if (!list || !state.room) return;
  const names = new Set((members || []).map((m) => m?.data?.n).filter(Boolean));
  for (const row of list.querySelectorAll('.crew-row')) {
    const isSelf = row.dataset.self === '1';
    const online = isSelf || names.has(row.dataset.name || '');
    row.classList.toggle('offline', !online);
    const dot = row.querySelector('.crew-state');
    if (dot) dot.textContent = online ? 'LINKED' : 'AWAY';
  }
}

function connectSocket(code) {
  if (state.voice) stopVoice();
  if (state.socket) { try { state.socket.close(); } catch { /* ignore */ } state.socket = null; }
  state.connectionId = null; state.presenceMembers = []; state.socketStatus = 'connecting'; updateSocketUI();
  const sock = new RoomSocket({ code, onStatus: handleSocketStatus, onMessage: handleSocketMessage });
  state.socket = sock; state.socketCode = code;
  sock.connect();
}

function handleBroadcast(msg) {
  const { event, data } = msg;
  const own = !!(msg.connectionId && state.connectionId && msg.connectionId === state.connectionId);
  if (event === 'room') { if (state.spectating) handleSpectateRoomEvent(data); else handleServerRoomEvent(data); return; }
  if (event === VOICE_SIGNAL_EVENT) {
    if (own || !data || typeof data !== 'object') return;
    // Bind the voice signal to the authenticated realtime sender, never to the payload's claims.
    const members = Array.isArray(state.presenceMembers) ? state.presenceMembers : [];
    const sender = msg.connectionId ? members.find((m) => m && m.connectionId === msg.connectionId) : null;
    const pid = sender?.data?.i;
    if (!sender || typeof pid !== 'string' || !pid || pid !== data.from) return;
    if (typeof msg.userId === 'string' && typeof sender.userId === 'string' && sender.userId !== msg.userId) return;
    // A pid claimed by a different signed-in user is spoofed. The same user's reconnect overlap is fine.
    if (typeof msg.userId === 'string' && members.some((m) => m && m.connectionId !== sender.connectionId && m.data?.i === pid && typeof m.userId === 'string' && m.userId !== msg.userId)) return;
    const name = (typeof sender.data?.n === 'string' && sender.data.n.trim()) ? sender.data.n : data.n;
    const color = (typeof sender.data?.c === 'string' && /^#[0-9a-fA-F]{6}$/.test(sender.data.c)) ? sender.data.c : data.c;
    state.voice?.handleSignal({ ...data, n: name, c: color });
    return;
  }
  if (event === 'chat') {
    if (!data || data.i === state.pid || own) return;
    if (isNameMuted(data.n) || isNameBlocked(data.n)) return;
    const inMatch = state.screen === 'game' && game.screenMode === 'match';
    if (data.ch === 'team') {
      const myTeam = inMatch ? (game.team || 0) : (state.team || 0);
      const mode = inMatch ? game.matchMode : state.room?.mode;
      if (mode !== 'team' || (Number(data.tm) === 1 ? 1 : 0) !== myTeam) return;
    }
    if (inMatch) game.addChat(data);
    else addLobbyChat(data);
    return;
  }
  if (own) return;
  if (event === 'hello' || event === 'batch' || event === 'sync') {
    if (game.screenMode === 'match' && state.room && game.roomCode === state.room.code) game.handleRealtime(msg);
  }
}

function addLobbyChat(data) {
  const log = $('lobby-chat-log');
  if (!log || !data) return;
  if (isNameMuted(data.n) || isNameBlocked(data.n)) return;
  const empty = log.querySelector('.chat-empty'); if (empty) empty.remove();
  const row = el('div', 'lobby-chat-line');
  const nm = el('span', 'chat-name', `${String(data.n || 'PILOT').slice(0, 16)}:`);
  nm.style.color = /^#[0-9a-fA-F]{6}$/.test(data.c || '') ? data.c : '#7fe6ff';
  const tx = el('span', 'chat-text', cleanChat(data.t, 160));
  row.append(nm, tx); log.append(row);
  while (log.children.length > 60) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}

// ---------------------------------------------------------------------------
// Session start / auth screens
// ---------------------------------------------------------------------------
// Where the sign-in link should return the pilot after auth (?daily, ?weekly, ?play, ?seed, ?room).
function signinBackUrl(params) {
  const p = params || new URLSearchParams(location.search);
  const b = new URLSearchParams();
  if (state.returnRoom) b.set('room', state.returnRoom);
  else if (state.pendingSeed) b.set('seed', state.pendingSeed);
  else if (p.get('daily') === '1') b.set('daily', '1');
  else if (p.get('weekly') === '1') b.set('weekly', '1');
  else if (p.get('play') === '1') {
    b.set('play', '1');
    for (const k of ['mode', 'map', 'diff', 'mod', 'objective', 'seed']) { const v = p.get(k); if (v) b.set(k, v); }
  }
  const qs = b.toString();
  return qs ? `/?${qs}` : '/';
}

// Guest hero for portal builds and the offline desktop shell: no sign-in, offline play only.
function showGuestHero(noteKey) {
  $('signin-btn')?.classList.add('hidden');
  const note = document.querySelector('#hero-overlay [data-i18n="hero.note"]');
  if (note && noteKey) { note.setAttribute('data-i18n', noteKey); note.textContent = t(noteKey); }
  loadMuted(); applyTouchSetting();
  showScreen('hero');
  renderChaos();
  renderHeroMineNight();
  refreshPublicStats();
}

async function boot() {
  state.portal = PORTAL_MODE;
  applyCommunityLink();
  state.pid = getPid();
  const params = new URLSearchParams(location.search);
  const q = (params.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  if (q.length === 4) state.returnRoom = q;
  const sp = (params.get('seed') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (sp.length === 6) state.pendingSeed = sp;
  if (params.get('dev')) sessionStorage.setItem('dd_dev_user', params.get('dev'));
  const wantPlay = params.get('play') === '1';
  const wantDaily = params.get('daily') === '1';
  const wantWeekly = params.get('weekly') === '1';
  startHeroClock();

  if (PORTAL_MODE) {
    document.body.classList.add('portal-mode');
    document.querySelectorAll('[data-portal-hide]').forEach((n) => { n.classList.add('hidden'); n.setAttribute('aria-hidden', 'true'); });
    $('hero-watch-link')?.classList.add('hidden');
    $('loading-overlay')?.classList.add('hidden');
    showGuestHero('hero.portalNote');
    if (wantPlay) setTimeout(() => { if (state.screen === 'hero' && !state.busy) startOfflineFromParams(params); }, 0);
    return;
  }

  if (OFFLINE_SHELL) {
    state.offlineShell = true;
    document.body.classList.add('portal-mode');
    document.querySelectorAll('[data-portal-hide]').forEach((n) => { n.classList.add('hidden'); n.setAttribute('aria-hidden', 'true'); });
    $('hero-watch-link')?.classList.add('hidden');
    $('loading-overlay')?.classList.add('hidden');
    $('signin-btn')?.classList.add('hidden');
    const note = document.querySelector('#hero-overlay [data-i18n="hero.note"]');
    if (note) { note.setAttribute('data-i18n', 'hero.offlineShellNote'); note.textContent = t('hero.offlineShellNote'); }
    loadMuted(); applyTouchSetting();
    showScreen('hero');
    renderChaos();
    renderHeroMineNight();
    refreshPublicStats();
    if (wantPlay) setTimeout(() => { if (state.screen === 'hero' && !state.busy) startOfflineFromParams(params); }, 0);
    return;
  }

  let session = null;
  try { session = await api.session(); } catch (err) { console.warn('session check failed', err); }
  state.user = session?.user || null;
  $('loading-overlay')?.classList.add('hidden');

  if (!state.user) {
    state.heroReturn = signinBackUrl(params);
    const link = $('signin-btn');
    if (link) link.href = `/auth/freebuff/signin?returnTo=${encodeURIComponent(state.heroReturn)}`;
    loadMuted(); applyTouchSetting();
    showScreen('hero');
    renderChaos();
    renderHeroMineNight();
    refreshPublicStats();
    if (wantPlay) setTimeout(() => { if (state.screen === 'hero' && !state.user && !state.busy) startOfflineFromParams(params); }, 0);
    return;
  }

  setCallsign(savedCallsign() || cleanCallsign(state.user.name) || 'Pilot');
  $('user-name').textContent = (state.callsign || 'PILOT').toUpperCase();
  renderKeybinds(); syncSettingsUI(); applyTouchSetting();
  updateCoopTutorialButton(); updateGamepadStatus();
  showScreen('home');
  startHomeRefresh();
  refreshHome();
  if (state.returnRoom) {
    const code = state.returnRoom; state.returnRoom = '';
    joinRoom(code);
  } else if (state.pendingSeed) {
    const seedCode = state.pendingSeed; state.pendingSeed = '';
    openSeed(seedCode);
  } else if (wantDaily) {
    startDailyRun();
  } else if (wantWeekly) {
    launchChallengeRun('weekly');
  } else if (wantPlay) {
    startOfflineFromParams(params);
  }
}

function startHomeRefresh() {
  if (state.homeTimer) return;
  state.homeTimer = setInterval(() => {
    if (state.screen === 'home' && !state.busy && !document.hidden) refreshHome();
  }, 6500);
}

function stopHomeRefresh() {
  if (state.homeTimer) { clearInterval(state.homeTimer); state.homeTimer = null; }
}

function startDailyTimer() {
  if (state.dailyTimer) return;
  state.dailyTimer = setInterval(() => {
    if (state.screen === 'home') { renderDailyTimer(); renderWeeklyTimer(); renderMineNight(); renderChaos(); renderSeasonTrack(); }
    else if (state.screen === 'hero') { renderHeroMineNight(); renderChaos(); }
  }, 1000);
}

// Hero-screen clock: Mine Night countdown, Chaos rule and a periodic public stats refresh.
function startHeroClock() {
  if (state.heroTimer) return;
  state.heroTimer = setInterval(() => {
    if (state.screen === 'hero' && !document.hidden) {
      renderHeroMineNight();
      renderChaos();
      if (Date.now() - (state.publicStatsAt || 0) > 15000) refreshPublicStats();
    }
  }, 1000);
}

function stopDailyTimer() {
  if (state.dailyTimer) { clearInterval(state.dailyTimer); state.dailyTimer = null; }
}

async function refreshHome() {
  if (state.homeLoading) return;
  state.homeLoading = true;
  const filter = state.recordFilter || {};
  const lbParams = {};
  if (filter.map) lbParams.map = filter.map;
  if (filter.mode) lbParams.mode = filter.mode;
  if (filter.season) lbParams.season = filter.season;
  const [roomsRes, meRes, lbRes, socialRes, chRes, dailyRes, weeklyRes, partyRes, statsRes, communityRes] = await Promise.allSettled([
    api.listRooms(), api.me(), api.leaderboard(Object.keys(lbParams).length ? lbParams : undefined), api.social(), api.challenges(), api.daily(), api.weekly(), api.party(), api.publicStats(), api.communityRaid(),
  ]);
  state.homeLoading = false;
  if (roomsRes.status === 'fulfilled') {
    state.rooms = roomsRes.value.rooms || [];
    const online = Number(roomsRes.value.online);
    state.onlineCount = roomsRes.value.online !== undefined && Number.isFinite(online) && online >= 0 ? Math.floor(online) : null;
    renderOnlineCount(); renderRoomList();
  }
  else if (roomsRes.reason?.status === 401) { location.reload(); return; }
  else { renderRoomList(roomsRes.reason?.message || 'Could not load open mines.'); }
  if (meRes.status === 'fulfilled') {
    state.stats = meRes.value.stats || null;
    const s = state.stats || {};
    if ($('stat-missions')) $('stat-missions').textContent = String(s.missions || 0);
    if ($('stat-escapes')) $('stat-escapes').textContent = String(s.escapes || 0);
    if ($('stat-best')) $('stat-best').textContent = String(s.best_score || 0);
    if ($('stat-kills')) $('stat-kills').textContent = String(s.kills || 0);
    if (meRes.value.profile && !state.loadoutSaving) {
      state.profile = meRes.value.profile;
      syncIdentityToGame();
      renderProfile();
      if (!$('pilot-overlay')?.classList.contains('hidden')) renderPilotBay();
    }
  }
  if (lbRes.status === 'fulfilled') { state.records = lbRes.value || null; renderRecords(); }
  else if (!state.records) {
    const root = $('records-top');
    if (root) root.replaceChildren(el('div', 'record-empty', 'Records load after your next match.'));
  }
  if (socialRes.status === 'fulfilled') { state.social = socialRes.value || null; renderSocial(); }
  if (chRes.status === 'fulfilled') { state.challenges = chRes.value || null; renderChallenges(); }
  if (dailyRes.status === 'fulfilled') { state.dailyInfo = dailyRes.value || null; renderDaily(); }
  else if (!state.dailyInfo) renderDaily();
  if (weeklyRes.status === 'fulfilled') { state.weeklyInfo = weeklyRes.value || null; renderWeekly(); }
  else if (!state.weeklyInfo) renderWeekly();
  if (partyRes.status === 'fulfilled') applyParty(partyRes.value?.party || null);
  if (statsRes.status === 'fulfilled' && statsRes.value && typeof statsRes.value === 'object') { state.publicStats = statsRes.value; state.publicStatsAt = Date.now(); }
  renderCommunityRaid(communityRes.status === 'fulfilled' ? communityRes.value : null);
  refreshOfflineImport();
  renderMineNight();
  renderChaos();
  renderSeasonTrack();
}

// Community raid: one shared World Eater HP pool for every pilot. The panel stays hidden until the API answers.
let lastCommunityRaid = null;
function renderCommunityRaid(data) {
  const panel = $('community-panel'); if (!panel) return;
  if (!data || typeof data !== 'object') {
    // A failed 6.5 s poll must not blank the panel: keep showing the last good payload until a new one lands.
    if (lastCommunityRaid) data = lastCommunityRaid;
    else { panel.classList.add('hidden'); return; }
  } else lastCommunityRaid = data;
  const maxHp = Math.max(1, Math.floor(Number(data.maxHp) || COMMUNITY_RAID.maxHp));
  const hp = Math.max(0, Math.min(maxHp, Math.floor(Number(data.hp ?? maxHp) || 0)));
  const defeated = !!data.defeated || hp <= 0;
  const pct = Math.max(0, Math.min(100, Math.round(Number(data.pct ?? (1 - hp / maxHp) * 100) || 0)));
  panel.classList.remove('hidden');
  panel.classList.toggle('is-defeated', defeated);
  if ($('community-week')) $('community-week').textContent = String(data.week || '').toUpperCase();
  if ($('community-fill')) $('community-fill').style.width = `${pct}%`;
  if ($('community-hp')) $('community-hp').textContent = `${hp} / ${maxHp} HP`;
  if ($('community-status')) $('community-status').textContent = defeated ? t('community.defeated') : t('community.alive', { pct });
  const reward = data.reward && typeof data.reward === 'object' ? data.reward : { name: 'World Eater', threshold: COMMUNITY_RAID.rewardThreshold };
  const badgeName = String(reward.name || 'World Eater');
  const me = data.me && typeof data.me === 'object' ? data.me : null;
  const mine = $('community-mine');
  if (mine) {
    if (!me) mine.textContent = t('community.mineNone');
    else {
      const dmg = Math.max(0, Math.round(Number(me.damage) || 0));
      const threshold = Math.max(1, Math.round(Number(me.threshold) || reward.threshold || COMMUNITY_RAID.rewardThreshold));
      mine.textContent = me.eligible
        ? t('community.mineEligible', { dmg, badge: badgeName })
        : t('community.mineProgress', { dmg, threshold, badge: badgeName });
    }
  }
  const root = $('community-top');
  if (root) {
    root.replaceChildren();
    const top = Array.isArray(data.top) ? data.top : [];
    if (!top.length) root.append(el('div', 'record-empty', t('community.empty')));
    top.slice(0, COMMUNITY_RAID.topCount).forEach((row, i) => {
      root.append(recordRow(i + 1, String(row?.name || 'Pilot'), String(Math.max(0, Math.round(Number(row?.damage) || 0))), row?.me ? 'YOU' : ''));
    });
  }
}

// One line on the results card when the finish call reports community raid damage.
function showCommunityResult(cr) {
  const line = $('results-community'); if (!line) return;
  const dmg = Math.max(0, Math.round(Number(cr?.damage) || 0));
  if (!dmg) { line.textContent = ''; line.classList.add('hidden'); return; }
  const hp = Math.max(0, Math.round(Number(cr?.hp) || 0));
  line.textContent = cr?.defeated ? t('community.dealtDefeated', { dmg }) : t('community.dealt', { dmg, hp });
  line.classList.remove('hidden');
}

function renderProfile() {
  const p = state.profile; if (!p) return;
  if ($('profile-level')) $('profile-level').textContent = String(p.level || 1);
  if ($('profile-title')) $('profile-title').textContent = `${p.title || 'ROOKIE'} // LVL ${p.level || 1}`;
  if ($('profile-xp-bar')) $('profile-xp-bar').style.width = `${clampPct(p.pct)}%`;
  if ($('profile-xp-text')) $('profile-xp-text').textContent = p.need ? `${p.into} / ${p.need} XP` : 'MAX LEVEL';
  $('onboard-hint')?.classList.toggle('hidden', tutorialDone());
  const tutBtn = $('tutorial-btn');
  if (tutBtn) tutBtn.textContent = tutorialDone() ? (advancedTutorialDone() ? 'Flight school' : 'Advanced flight school') : 'Flight school';
  refreshOfflineImport();
  renderSeasonTrack();
}

function renderSocial() {
  const data = state.social; if (!data) return;
  setBlockedFromSocial(data);
  const codeBtn = $('friend-code-btn');
  if (codeBtn) { codeBtn.textContent = `CODE ${data.friendCode || '------'}`; codeBtn.title = 'Copy your friend code'; }
  const invRoot = $('social-invites');
  if (invRoot) {
    invRoot.replaceChildren();
    for (const inv of data.invites || []) {
      const row = el('div', 'social-row social-invite');
      const info = el('div', 'social-info');
      info.append(el('span', 'social-main', `${inv.fromName || 'A friend'} invited you`), el('span', 'social-sub', `ROOM ${inv.code} · ${inv.roomName || ''}`));
      const actions = el('div', 'social-actions');
      const join = el('button', 'btn btn-primary btn-sm', 'JOIN'); join.type = 'button';
      join.addEventListener('click', async () => {
        try { await api.respondInvite(inv.id, true); await joinRoom(inv.code); }
        catch (err) { appToast(err.message || 'Invite expired.', 'error'); refreshHome(); }
      });
      const no = el('button', 'icon-btn', 'DISMISS'); no.type = 'button';
      no.addEventListener('click', async () => { try { await api.respondInvite(inv.id, false); } catch { /* ignore */ } refreshHome(); });
      actions.append(join, no); row.append(info, actions); invRoot.append(row);
    }
  }
  const reqRoot = $('social-requests');
  if (reqRoot) {
    reqRoot.replaceChildren();
    const respond = async (sub, accept) => {
      try { await api.respondFriend(sub, accept); refreshHome(); }
      catch (err) { showError(err.message || 'Could not answer the request.', 'social-error'); }
    };
    for (const r of data.requests?.incoming || []) {
      const row = el('div', 'social-row');
      const info = el('div', 'social-info'); info.append(el('span', 'social-main', `${r.name || 'Pilot'} wants to link up`), el('span', 'social-sub', 'FRIEND REQUEST'));
      const actions = el('div', 'social-actions');
      const yes = el('button', 'btn btn-primary btn-sm', 'ACCEPT'); yes.type = 'button'; yes.addEventListener('click', () => respond(r.sub, true));
      const no = el('button', 'icon-btn', 'DECLINE'); no.type = 'button'; no.addEventListener('click', () => respond(r.sub, false));
      actions.append(yes, no); row.append(info, actions); reqRoot.append(row);
    }
    for (const r of data.requests?.outgoing || []) {
      const row = el('div', 'social-row');
      row.append(el('span', 'social-main', `Request sent to ${r.name || 'Pilot'}`), el('span', 'social-sub', 'PENDING'));
      reqRoot.append(row);
    }
  }
  const frRoot = $('social-friends');
  if (frRoot) {
    frRoot.replaceChildren();
    const friends = data.friends || [];
    if (!friends.length) frRoot.append(el('div', 'record-empty', 'No friends yet. Share your friend code or add a recent pilot.'));
    for (const f of friends) {
      const row = el('div', 'social-row');
      const dot = el('span', `social-dot${f.online ? ' on' : ''}`);
      const info = el('div', 'social-info');
      info.append(el('span', 'social-main', `${f.callsign || f.name || 'Pilot'} · LVL ${f.level || 1}`), el('span', 'social-sub', f.room ? `IN ROOM ${f.room.code} — ${f.room.name || ''}` : f.online ? 'ONLINE' : 'OFFLINE'));
      const actions = el('div', 'social-actions');
      if (f.room && f.room.status !== 'finished') {
        const join = el('button', 'btn btn-secondary btn-sm', 'JOIN'); join.type = 'button'; join.addEventListener('click', () => joinRoom(f.room.code));
        actions.append(join);
      }
      const blk = el('button', 'icon-btn', 'BLOCK'); blk.type = 'button'; blk.title = `Block ${f.callsign || f.name}`;
      blk.addEventListener('click', async () => {
        if (await blockPilot({ sub: f.sub }, f.callsign || f.name)) refreshHome();
      });
      const rm = el('button', 'icon-btn', '×'); rm.type = 'button'; rm.title = 'Remove friend';
      rm.addEventListener('click', async () => { try { await api.removeFriend(f.sub); appToast(t('toast.friendRemoved', { name: f.callsign || f.name }), 'info'); refreshHome(); } catch (err) { appToast(err.message || 'Could not remove friend.', 'error'); } });
      actions.append(blk, rm); row.append(dot, info, actions); frRoot.append(row);
    }
  }
  const recRoot = $('social-recent');
  if (recRoot) {
    recRoot.replaceChildren();
    const recent = (data.recent || []).filter((r) => !(data.friends || []).some((f) => f.sub === r.sub));
    if (recent.length) recRoot.append(el('div', 'social-label', 'RECENT PILOTS'));
    for (const r of recent.slice(0, 4)) {
      const row = el('div', 'social-row');
      row.append(el('span', 'social-main', r.name || 'Pilot'));
      const add = el('button', 'icon-btn', 'ADD FRIEND'); add.type = 'button';
      add.addEventListener('click', async () => { try { await api.sendFriendRequest({ sub: r.sub }); appToast(t('toast.friendRequestSent', { name: r.name || 'pilot' }), 'good'); refreshHome(); } catch (err) { showError(err.message || 'Could not send the request.', 'social-error'); } });
      const blk = el('button', 'icon-btn', 'BLOCK'); blk.type = 'button'; blk.title = `Block ${r.name || 'pilot'}`;
      blk.addEventListener('click', async () => { if (await blockPilot({ sub: r.sub }, r.name || 'pilot')) refreshHome(); });
      row.append(add, blk); recRoot.append(row);
    }
  }
  const blkRoot = $('social-blocked');
  if (blkRoot) {
    blkRoot.replaceChildren();
    const blocked = Array.isArray(data.blocked) ? data.blocked : [];
    if (blocked.length) {
      blkRoot.append(el('div', 'social-label', 'BLOCKED PILOTS'));
      for (const b of blocked.slice(0, 12)) {
        const row = el('div', 'social-row');
        row.append(el('span', 'social-main', b.name || 'Pilot'));
        const un = el('button', 'icon-btn', 'UNBLOCK'); un.type = 'button';
        un.addEventListener('click', async () => {
          try { const res = await api.unblockPilot(b.sub); applyBlockedResponse(res); appToast(t('toast.unblocked', { name: b.name || 'Pilot' }), 'info'); refreshHome(); }
          catch (err) { appToast(err.message || 'Could not unblock that pilot.', 'error'); }
        });
        row.append(un); blkRoot.append(row);
      }
    }
  }
}

function renderChallengeRows(root, list) {
  if (!root) return;
  for (const ch of list || []) {
    const row = el('div', `challenge-row${ch.done ? ' done' : ''}`);
    const head = el('div', 'challenge-head');
    head.append(el('b', '', `${ch.scope === 'weekly' ? 'WEEKLY' : 'DAILY'} · ${String(ch.title || '').toUpperCase()}`), el('span', 'challenge-count', `${ch.progress ?? 0} / ${ch.target}`));
    const bar = el('div', 'xp-bar challenge-bar'); const fill = el('div', 'xp-fill');
    fill.style.width = `${clampPct(ch.pct ?? 0)}%`; bar.append(fill);
    row.append(head, el('div', 'challenge-desc', ch.desc || ''), bar); root.append(row);
  }
}

function renderChallenges() {
  const root = $('challenges-list'); const data = state.challenges; if (!root || !data) return;
  root.replaceChildren();
  renderChallengeRows(root, [...(data.daily || []), ...(data.weekly || [])]);
  const reset = $('challenges-reset');
  if (reset && data.dailyResetAt) {
    const ms = Math.max(0, data.dailyResetAt - Date.now());
    reset.textContent = `RESET ${Math.floor(ms / 3600000)}H ${Math.floor((ms % 3600000) / 60000)}M`;
  }
}

// ---------------------------------------------------------------------------
// Mine of the Day (same seed and rules for every pilot in a UTC day)
// ---------------------------------------------------------------------------
function renderDailyTimer() {
  const timer = $('daily-timer');
  if (!timer) return;
  const endsAt = state.dailyInfo?.endsAt ?? state.dailyInfo?.config?.endsAt;
  if (!endsAt) { timer.textContent = ''; return; }
  const s = Math.floor(Math.max(0, endsAt - Date.now()) / 1000);
  timer.textContent = `ENDS IN ${pad2(Math.floor(s / 3600))}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)} UTC`;
}

function renderDaily() {
  const data = state.dailyInfo;
  const rules = $('daily-rules'), me = $('daily-me'), top = $('daily-top'), past = $('daily-past'), btn = $('daily-play-btn'), ghostEl = $('daily-ghost');
  if (!data?.config) {
    if (rules) rules.textContent = "Today's mine is not available right now.";
    if (me) me.textContent = '';
    if (ghostEl) ghostEl.textContent = '';
    if (top) top.replaceChildren(el('div', 'record-empty', 'Come back in a moment.'));
    if (past) past.textContent = '';
    if (btn) btn.disabled = true;
    const timer = $('daily-timer'); if (timer) timer.textContent = '';
    return;
  }
  const c = data.config;
  const mod = MODIFIERS[c.modifier] || MODIFIERS.none;
  const diff = DIFFICULTIES[c.difficulty] || DIFFICULTIES.pilot;
  const obj = OBJECTIVES[c.objective] || OBJECTIVES.core;
  const rulesText = `${mapName(c.mapId)} · ${diff.name} · ${obj.name}${c.modifier && c.modifier !== 'none' ? ` · ${mod.name}` : ''}`;
  if (rules) rules.textContent = `Same seed, map and rules for every pilot today: ${rulesText}. Solo sortie; best score decides the board.`;
  if (btn) btn.disabled = !state.user;
  if (me) {
    const mine = data.me || {};
    me.textContent = mine.played
      ? `Your best today: ${mine.bestScore ?? 0} pts${mine.bestDuration ? ` · ${fmtTime(mine.bestDuration)}` : ''} · ${mine.runs} run${Number(mine.runs) === 1 ? '' : 's'}`
      : "You have not played today's mine yet.";
  }
  if (ghostEl) {
    const g = data.ghost;
    ghostEl.textContent = g
      ? `Ghost to beat: ${g.callsign || 'Pilot'} — ${Number(g.score) || 0} pts (${fmtTime(Number(g.duration) || 0)})${g.you ? ' · YOUR RUN' : ''}`
      : 'No ghost yet today. Set the pace.';
  }
  if (top) {
    top.replaceChildren();
    const list = Array.isArray(data.top) ? data.top : [];
    if (!list.length) top.append(el('div', 'record-empty', 'No runs yet today. Be the first.'));
    list.slice(0, 5).forEach((r) => top.append(recordRow(r.rank || 0, `${r.name || 'Pilot'}${r.you ? ' (YOU)' : ''}`, String(r.score ?? 0), `${r.outcome === 'complete' ? 'ESCAPED' : 'MELTDOWN'} · ${fmtTime(r.duration)}`)));
  }
  if (past) {
    const list = Array.isArray(data.past) ? data.past : [];
    past.textContent = list.length ? `Past winners: ${list.map((p) => `${String(p.dayKey || '').slice(5)} — ${p.name || 'Pilot'} (${p.score ?? 0})`).join(' · ')}` : '';
  }
  renderDailyTimer();
}

async function startDailyRun() {
  if (state.busy || !state.user) return;
  state.busy = true;
  const btn = $('daily-play-btn'); if (btn) btn.disabled = true;
  try {
    const res = await api.dailyStart();
    const c = res?.config;
    if (!c) throw new Error("Today's mine is not ready.");
    const callsign = currentCallsign(); setCallsign(callsign);
    closeResultsOverlay(); hidePause(); closeGameChat(false); state.inGameChat = false; state.results = null;
    stopPing(); stopQueuePolling(true);
    stopVoice();
    if (state.socket) { try { state.socket.close(); } catch { /* ignore */ } state.socket = null; }
    state.socketStatus = 'idle'; state.presenceMembers = [];
    state.room = null; state.practice = false; state.offline = false; state.team = 0; state.joinOrder = 0;
    state.color = PLAYER_COLORS[0];
    state.daily = { token: res.token, dayKey: res.dayKey, config: c };
    state.challengeRun = null; state.expedition = null; closeReplay();
    syncIdentityToGame();
    showScreen('game');
    game.configureSession({ code: '', pid: state.pid, name: callsign, color: state.color, joinOrder: 0, team: 0, transport: null });
    const mod = MODIFIERS[c.modifier] || MODIFIERS.none;
    game.startOffline({
      pid: state.pid, name: callsign, color: state.color, mode: 'coop', mapId: c.mapId, difficulty: c.difficulty,
      seed: c.seed, bots: 0, wingmen: 0, objective: c.objective, boss: c.boss !== false, hazards: c.hazards !== false,
      relays: c.relays !== false, modifier: c.modifier || 'none', killLimit: 0, roundMinutes: 0,
      ghost: res.ghost || null,
      bannerTitle: 'MINE OF THE DAY',
      bannerSub: `${mapName(c.mapId).toUpperCase()} // ${c.modifier && c.modifier !== 'none' ? mod.short : 'SAME SEED FOR EVERY PILOT'}`,
    });
    applyTouchSetting();
    try { history.replaceState(null, '', location.pathname); } catch { /* ignore */ }
    setTimeout(tryAutoLock, 140);
  } catch (err) {
    showError(err.message || 'Could not start the daily run.', 'app-error');
  } finally {
    state.busy = false;
    if (btn) btn.disabled = false;
  }
}

function handleDailyEnd(summary) {
  const daily = state.daily;
  if (!daily) return;
  state.daily = null;
  state.offline = false;
  const rows = Array.isArray(summary.players) ? summary.players : [];
  const meRow = rows.find((p) => p.pid === state.pid) || rows[0] || {};
  const pending = { ...summary, dailyResult: true, xpGained: undefined, unlocks: [] };
  state.results = pending; state.resultsOpen = true;
  showResultsOverlay(pending);
  let ghost = null;
  try { ghost = typeof game.getReplayPayload === 'function' ? ghostFromReplay(game.getReplayPayload()) : null; } catch { ghost = null; }
  const finishPayload = {
    token: daily.token, outcome: summary.outcome, callsign: state.callsign || currentCallsign(),
    score: Math.max(0, Math.round(Number(meRow.score) || 0)),
    kills: Math.max(0, Math.round(Number(meRow.kills) || 0)),
    deaths: Math.max(0, Math.round(Number(meRow.deaths) || 0)),
    duration: Math.max(0, Math.round(Number(summary.duration) || 0)),
    escaped: !!meRow.escaped,
  };
  if (ghost) finishPayload.ghost = ghost;
  api.dailyFinish(finishPayload).then((res) => {
    if (res?.profile) { state.profile = res.profile; syncIdentityToGame(); renderProfile(); }
    if (Array.isArray(res?.unlocks) && res.unlocks.length) appToast(t('toast.levelUpUnlocked', { list: res.unlocks.map((u) => u.name).join(', ') }), 'good');
    if (res?.daily) { state.dailyInfo = res.daily; renderDaily(); }
    if (res?.summary && state.resultsOpen) updateResults({ ...res.summary, xpGained: res.xpGained, unlocks: res.unlocks || [], dailyResult: true });
  }).catch((err) => {
    if (err?.code === 'invalid_result') appToast('The server rejected that daily run. Nothing was saved.', 'error');
    else appToast(err?.message || 'Could not save the daily run.', 'error');
  });
}

// ---------------------------------------------------------------------------
// Party, weekly seed, share-a-seed, replays, sharing, reports, push, a11y, i18n
// ---------------------------------------------------------------------------
function applyTextSize(size) {
  document.body.classList.toggle('text-large', size === 'large');
}

function updateCoopTutorialButton() {
  const btn = $('coop-tutorial-btn');
  if (!btn) return;
  const done = coopTutorialDone();
  btn.textContent = done ? `${t('btn.guidedRun')} ✓` : t('btn.guidedRun');
  // New pilots see the guided run as the main action until they finish it once.
  btn.classList.toggle('btn-primary', !done);
  btn.classList.toggle('btn-secondary', done);
}

function startCoopTutorial() {
  closeResultsOverlay(); hidePause(); closeGameChat(false); state.inGameChat = false; state.results = null;
  stopPing(); stopQueuePolling(true);
  stopVoice();
  if (state.socket) { try { state.socket.close(); } catch { /* ignore */ } state.socket = null; }
  state.socketStatus = 'idle'; state.presenceMembers = [];
  state.room = null; state.practice = false; state.offline = true; state.daily = null; state.challengeRun = null; closeReplay();
  state.team = 0; state.joinOrder = 0; state.color = PLAYER_COLORS[0]; state.expedition = null;
  const callsign = currentCallsign(); setCallsign(callsign);
  syncIdentityToGame();
  showScreen('game');
  game.configureSession({ code: '', pid: state.pid, name: callsign, color: state.color, joinOrder: 0, team: 0, transport: null });
  game.startOffline({
    pid: state.pid, name: callsign, color: state.color, mode: 'coop', mapId: 'abyss', difficulty: 'cadet',
    bots: 0, wingmen: 2, objective: 'core', boss: false, hazards: true, relays: true, modifier: 'none', killLimit: 0, roundMinutes: 0,
    bannerTitle: 'GUIDED FIRST RUN', bannerSub: 'ABYSS MINE // CADET // 2 WINGMEN',
  });
  trackEvent('offline_launch').catch(() => {});
  applyTouchSetting();
  try { history.replaceState(null, '', location.pathname); } catch { /* ignore */ }
  setTimeout(() => { if (state.screen === 'game') { state.tutorial?.start('coop'); tryAutoLock(); } }, 300);
}

// One-click start from the landing page: no account needed. First visit starts the guided run;
// after that it drops straight into a default offline Mine Run with two wingmen.
function playNow() {
  if (state.busy) return;
  if (!coopTutorialDone()) { startCoopTutorial(); return; }
  const set = (id, v) => { const n = $(id); if (n) n.value = String(v); };
  set('solo-mode', 'coop'); set('solo-map', 'abyss'); set('solo-diff', 'pilot');
  set('solo-wingmen', '2'); set('solo-objective', 'core'); set('solo-modifier', 'none'); set('solo-bots', '3');
  const boss = $('solo-boss'); if (boss) boss.checked = true;
  const hazards = $('solo-hazards'); if (hazards) hazards.checked = true;
  const cs = $('solo-callsign'); if (cs) cs.value = currentCallsign() || offlineProfile().callsign || savedCallsign() || '';
  syncSoloFields();
  startOfflineGame();
}

// Beat-my-run links: /?play=1&mode=...&map=...&diff=...&mod=...&objective=...&seed=... starts that exact offline mine.
function startOfflineFromParams(params) {
  if (state.busy) return;
  const modeRaw = params?.get('mode') || '';
  const mapRaw = params?.get('map') || '';
  const diffRaw = params?.get('diff') || '';
  const modRaw = params?.get('mod') || '';
  const objRaw = params?.get('objective') || '';
  const seedRaw = Math.floor(Number(params?.get('seed')));
  const seed = Number.isFinite(seedRaw) && seedRaw > 0 && seedRaw <= 4294967295 ? seedRaw : undefined;
  if (!modeRaw && !mapRaw && !diffRaw && !modRaw && !objRaw && !seed) { playNow(); return; }
  const mode = ['coop', 'anarchy', 'team', 'survival'].includes(modeRaw) ? modeRaw : 'coop';
  const pve = isPveMode(mode);
  const set = (id, v) => { const n = $(id); if (n) n.value = String(v); };
  set('solo-mode', mode);
  set('solo-map', getMapDef(mapRaw) ? mapRaw : (pve ? 'abyss' : 'arena'));
  set('solo-diff', DIFFICULTIES[diffRaw] ? diffRaw : 'pilot');
  set('solo-modifier', normalizeModifier(modRaw || 'none', mode));
  set('solo-objective', mode === 'coop' && OBJECTIVES[objRaw] ? objRaw : 'core');
  set('solo-wingmen', pve ? '2' : '0'); set('solo-bots', pve ? '3' : '5');
  const boss = $('solo-boss'); if (boss) boss.checked = true;
  const hazards = $('solo-hazards'); if (hazards) hazards.checked = true;
  const cs = $('solo-callsign'); if (cs) cs.value = currentCallsign() || offlineProfile().callsign || savedCallsign() || '';
  syncSoloFields();
  startOfflineGame({ seed });
}

// One-click offline run: the Chaos rule of the week or Anarchy against five named bot pilots.
function launchOfflineQuick(cfg = {}) {
  if (state.busy) return;
  const mode = MODES[cfg.mode] ? cfg.mode : 'anarchy';
  const pve = isPveMode(mode);
  const mapId = getMapDef(cfg.mapId) ? cfg.mapId : (pve ? 'abyss' : 'arena');
  const difficulty = DIFFICULTIES[cfg.difficulty] ? cfg.difficulty : 'pilot';
  const bots = pve ? 0 : Math.max(0, Math.min(6, Math.floor(Number(cfg.bots ?? 5) || 0)));
  const wingmen = pve ? Math.max(0, Math.min(MAX_WINGMEN, Math.floor(Number(cfg.wingmen ?? 0) || 0))) : 0;
  const modifier = normalizeModifier(cfg.modifier || 'none', mode);
  const killLimit = pve ? 0 : Math.max(3, Math.min(30, Math.floor(Number(cfg.killLimit) || KILL_LIMIT)));
  const roundRaw = Number(cfg.roundMinutes);
  const roundMinutes = pve ? 0 : (cfg.roundMinutes !== undefined && Number.isFinite(roundRaw) ? Math.max(0, Math.min(30, Math.floor(roundRaw))) : 6);
  const seedRaw = Math.floor(Number(cfg.seed));
  const seed = Number.isFinite(seedRaw) && seedRaw > 0 && seedRaw <= 4294967295 ? seedRaw : undefined;
  const callsign = currentCallsign(); setCallsign(callsign);
  closeResultsOverlay(); hidePause(); closeGameChat(false); state.inGameChat = false; state.results = null;
  stopPing(); stopQueuePolling(true);
  stopVoice();
  if (state.socket) { try { state.socket.close(); } catch { /* ignore */ } state.socket = null; }
  state.socketStatus = 'idle'; state.presenceMembers = [];
  state.room = null; state.practice = false; state.offline = true; state.daily = null; state.challengeRun = null; state.expedition = null; closeReplay();
  state.team = 0; state.joinOrder = 0; state.color = PLAYER_COLORS[0];
  state.tutorial?.stop();
  const prof = offlineProfile(); prof.callsign = callsign; saveOffline(prof);
  syncIdentityToGame();
  showScreen('game');
  game.configureSession({ code: '', pid: state.pid, name: callsign, color: state.color, joinOrder: 0, team: 0, transport: null });
  const mod = MODIFIERS[modifier] || MODIFIERS.none;
  game.startOffline({
    pid: state.pid, name: callsign, color: state.color, mode, mapId, difficulty,
    ...(seed ? { seed } : {}), bots, wingmen, objective: 'core', boss: false, hazards: true, relays: mode === 'coop',
    modifier, killLimit, roundMinutes,
    bannerTitle: String(cfg.bannerTitle || 'ANARCHY').slice(0, 48),
    bannerSub: String(cfg.bannerSub || `${mapName(mapId).toUpperCase()} // ${mod.short || modifier.toUpperCase()}`).slice(0, 90),
  });
  trackEvent('offline_launch').catch(() => {});
  applyTouchSetting();
  try { history.replaceState(null, '', location.pathname); } catch { /* ignore */ }
  setTimeout(tryAutoLock, 140);
}

// --- Global client error reporting (best effort, max 5 per page load) ---
let clientErrorCount = 0;
function reportClientError(payload = {}) {
  if (clientErrorCount >= 5) return;
  clientErrorCount++;
  try {
    api.reportClientError({
      kind: String(payload.kind || 'error').slice(0, 20),
      message: String(payload.message || 'Unknown error').slice(0, 300),
      source: String(payload.source || '').slice(0, 200),
      line: Math.max(0, Math.floor(Number(payload.line) || 0)),
      col: Math.max(0, Math.floor(Number(payload.col) || 0)),
      path: String(location.pathname || '').slice(0, 120),
      stack: String(payload.stack || '').slice(0, 800),
    }).catch(() => {});
  } catch { /* ignore */ }
}
window.addEventListener('error', (e) => {
  if (!e) return;
  if (e.target && e.target !== window && !e.message) return;
  reportClientError({ kind: 'error', message: e.message || 'Script error', source: e.filename, line: e.lineno, col: e.colno, stack: e.error?.stack });
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e?.reason;
  reportClientError({ kind: 'rejection', message: (r && (r.message || r.code)) || String(r || 'Unhandled rejection'), stack: r?.stack });
});

// --- Party: persistent group that finds a room together ---
function startPartyPolling() {
  if (state.partyTimer) return;
  state.partyTimer = setInterval(() => { if (state.screen === 'home' && state.user && !document.hidden && !state.busy) refreshParty(); }, 2500);
}
function stopPartyPolling() { if (state.partyTimer) { clearInterval(state.partyTimer); state.partyTimer = null; } }
async function refreshParty() {
  if (!state.user || state.screen !== 'home') return;
  try { const res = await api.party(); applyParty(res?.party || null); } catch { /* transient */ }
}
function applyParty(party) {
  state.party = party || null;
  if (!state.party) { state.partyEnteredRoom = ''; state.partyEnterFailed = ''; }
  else if (state.party.roomCode && state.party.roomCode !== state.partyEnteredRoom) { state.partyEnterFailed = ''; }
  renderParty();
  const code = state.party?.roomCode;
  if (code && state.screen === 'home' && state.user && !state.busy && !state.offline && !state.daily && !state.challengeRun
    && state.partyEnteredRoom !== code && state.partyEnterFailed !== code) {
    enterPartyRoom(code);
  }
}
async function enterPartyRoom(code) {
  if (!code || state.busy || state.partyEntering === code) return;
  state.partyEntering = code; state.partyEnteredRoom = code; state.busy = true;
  try {
    const callsign = currentCallsign(); setCallsign(callsign);
    const res = await api.joinRoom(code, { callsign });
    if (!res?.room) { state.partyEnterFailed = code; return; }
    state.room = res.room; state.results = null;
    history.replaceState(null, '', `/?room=${state.room.code}`);
    await enterRoom(res.room.status === 'playing');
  } catch (err) {
    state.partyEnterFailed = code;
    appToast(err?.message || t('app.error.generic'), 'error');
  } finally {
    state.busy = false;
    if (state.partyEntering === code) state.partyEntering = '';
  }
}
function renderParty() {
  const party = state.party; const mine = state.user?.sub || '';
  const status = $('party-status'), box = $('party-box'), codeEl = $('party-code'), members = $('party-members'), note = $('party-note'), queueBtn = $('party-queue-btn');
  if (status) status.textContent = party ? `${party.members?.length || 0}/4` : t('party.empty');
  if (!box) return;
  box.classList.toggle('hidden', !party);
  if (!party) { if (members) members.replaceChildren(); if (note) note.textContent = ''; return; }
  const isLeader = party.leaderSub === mine;
  if (codeEl) codeEl.textContent = party.code || '------';
  if (members) {
    members.replaceChildren();
    for (const m of party.members || []) {
      const li = el('li', `party-member${m.sub === mine ? ' self' : ''}`);
      li.append(el('span', 'pm-name', `${m.callsign || m.name || 'Pilot'}${m.sub === mine ? ' (YOU)' : ''}`));
      if (m.leader || m.sub === party.leaderSub) li.append(el('span', 'pm-tag', t('party.leader')));
      if (isLeader && m.sub !== mine) {
        const kb = el('button', 'pm-kick', t('party.kick')); kb.type = 'button';
        kb.addEventListener('click', async () => {
          try { const res = await api.partyKick(m.sub); applyParty(res?.party || null); appToast(t('toast.partyKicked'), 'info'); }
          catch (err) { showError(err.message || t('app.error.generic'), 'app-error'); }
        });
        li.append(kb);
      }
      members.append(li);
    }
  }
  if (queueBtn) queueBtn.disabled = !isLeader;
  if (note) note.textContent = isLeader ? t('party.leaderNote') : t('party.memberNote');
}

// --- Weekly community seed ---
function renderWeeklyTimer() {
  const timer = $('weekly-timer');
  if (!timer) return;
  const endsAt = state.weeklyInfo?.endsAt ?? state.weeklyInfo?.config?.endsAt;
  if (!endsAt) { timer.textContent = ''; return; }
  const s = Math.floor(Math.max(0, endsAt - Date.now()) / 1000);
  const days = Math.floor(s / 86400);
  if (days > 0) timer.textContent = `ENDS IN ${days}D ${pad2(Math.floor((s % 86400) / 3600))}:${pad2(Math.floor((s % 3600) / 60))}`;
  else timer.textContent = `ENDS IN ${pad2(Math.floor(s / 3600))}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)} UTC`;
}
// --- Mine Night: weekly community window (Saturday 19:00-21:00 UTC), tied to the weekly mine ---
function mineNightCountdown(ms) {
  const mins = Math.max(0, Math.ceil(ms / 60000));
  if (mins < 1) return '<1m';
  const days = Math.floor(mins / 1440), hours = Math.floor((mins % 1440) / 60), rest = mins % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${rest}m`;
  return `${rest}m`;
}
async function refreshPublicStats() {
  if (state.publicStatsLoading) return;
  if (!PORTAL_MODE && !OFFLINE_SHELL) {
    state.publicStatsLoading = true;
    try {
      const res = await api.publicStats();
      if (res && typeof res === 'object') state.publicStats = res;
    } catch { /* keep the last known stats */ }
    finally { state.publicStatsLoading = false; state.publicStatsAt = Date.now(); }
  }
  renderHeroMineNight();
  renderMineNight();
  renderChaos();
}

function renderHeroMineNight() {
  const now = Date.now();
  const range = mineNightRange(now);
  const box = $('hero-mine-night');
  if (box) box.classList.toggle('is-live', !!range.active);
  const badge = $('hero-mine-night-badge');
  if (badge) badge.textContent = range.active ? 'LIVE NOW' : t('hero.mineNightBadge');
  const status = $('hero-mine-night-status');
  if (status) status.textContent = range.active ? t('hero.mineNightLive') : t('hero.mineNightNext', { in: mineNightCountdown(range.start - now) });
  const count = $('hero-live-count');
  if (count) {
    const st = state.publicStats;
    count.textContent = st && Number.isFinite(Number(st.online)) ? `${Number(st.online) || 0} pilots online · ${Number(st.playing) || 0} matches live` : '';
  }
}

function renderMineNight() {
  const now = Date.now();
  const range = mineNightRange(now);
  const node = $('mine-night-status');
  const box = $('mine-night');
  if (box) box.classList.toggle('is-live', !!range.active);
  const liveText = t('mineNight.liveReward');
  const liveFallback = liveText === 'mineNight.liveReward' ? t('mineNight.live') : liveText;
  if (node) node.textContent = range.active ? liveFallback : t('mineNight.next', { in: mineNightCountdown(range.start - now) });
  const count = $('mine-night-count');
  if (count) {
    const st = state.publicStats;
    count.textContent = st && Number.isFinite(Number(st.online)) ? `${Number(st.online) || 0} pilots online` : '';
  }
}

// One rotating rule per ISO week: the rule name, map and play button on the home screen.
function renderChaos() {
  const now = Date.now();
  const c = chaosConfig(now);
  const mod = MODIFIERS[c.modifier] || MODIFIERS.none;
  const title = $('chaos-title'); if (title) title.textContent = String(c.name || '').toUpperCase();
  const rules = $('chaos-rules');
  if (rules) rules.textContent = `${mapName(c.mapId)} · Anarchy vs ${c.bots} bot pilots · ${c.desc}`;
  const timer = $('chaos-timer'); if (timer) timer.textContent = `ENDS IN ${mineNightCountdown(c.endsAt - now)}`;
  const hero = $('hero-chaos-text'); if (hero) hero.textContent = `${c.name} — ${mapName(c.mapId)} (${mod.short || String(c.modifier).toUpperCase()})`;
}

const SEASON_KIND_LABEL = { skin: 'SKIN', trail: 'TRAIL', badge: 'BADGE', decal: 'DECAL' };
// Monthly season reward track: every cosmetic unlock by level, with the next reward highlighted.
function renderSeasonTrack() {
  const now = Date.now();
  const track = seasonTrack(now, state.profile?.level || 1);
  const next = $('season-next');
  if (next) next.textContent = track.next ? `Next reward — level ${track.next.level}: ${track.next.name}` : 'All season rewards unlocked.';
  const timer = $('season-timer'); if (timer) timer.textContent = `${track.label.toUpperCase()} // ENDS IN ${mineNightCountdown(track.endsAt - now)}`;
  const root = $('season-track');
  if (!root) return;
  root.replaceChildren();
  let nextMarked = false;
  for (const item of track.items) {
    let cls = 'season-tier';
    if (item.unlocked) cls += ' unlocked';
    else if (!nextMarked) { cls += ' next'; nextMarked = true; }
    else cls += ' locked';
    const row = el('div', cls);
    row.append(
      el('span', 'season-tier-lvl', `LVL ${item.level}`),
      el('b', 'season-tier-name', `${item.glyph ? `${item.glyph} ` : ''}${item.name}`),
      el('span', 'season-tier-kind', SEASON_KIND_LABEL[item.field] || String(item.kind || '').toUpperCase()),
    );
    root.append(row);
  }
}
async function refreshWeekly() {
  if (!state.user) return;
  try { state.weeklyInfo = await api.weekly(); } catch { /* keep previous */ }
  renderWeekly();
}
function renderWeekly() {
  const data = state.weeklyInfo;
  const title = $('weekly-title'), rules = $('weekly-rules'), status = $('weekly-status'), top = $('weekly-top'), btn = $('weekly-play-btn');
  if (!data?.config) {
    if (title) title.textContent = '';
    if (rules) rules.textContent = t('weekly.loading');
    if (status) status.textContent = '';
    if (top) top.replaceChildren(el('div', 'record-empty', t('weekly.empty')));
    if (btn) btn.disabled = true;
    renderWeeklyTimer();
    return;
  }
  const c = data.config;
  const mod = MODIFIERS[c.modifier] || MODIFIERS.none;
  const diff = DIFFICULTIES[c.difficulty] || DIFFICULTIES.pilot;
  const obj = OBJECTIVES[c.objective] || OBJECTIVES.core;
  if (title) title.textContent = String(data.label || t('weekly.title')).toUpperCase();
  if (rules) rules.textContent = `${mapName(c.mapId)} · ${diff.name} · ${obj.name}${c.modifier && c.modifier !== 'none' ? ` · ${mod.name}` : ''}. ${t('weekly.rulesNote')}`;
  if (btn) btn.disabled = !state.user;
  const mine = data.me || {};
  if (status) status.textContent = mine.played ? `${mine.bestScore ?? 0} pts · ${fmtTime(mine.bestDuration || 0)} · ${mine.runs} run${Number(mine.runs) === 1 ? '' : 's'}` : t('weekly.unplayed');
  if (top) {
    top.replaceChildren();
    const list = Array.isArray(data.top) ? data.top : [];
    if (!list.length) top.append(el('div', 'record-empty', t('weekly.empty')));
    list.slice(0, 5).forEach((r) => top.append(recordRow(r.rank || 0, `${r.name || 'Pilot'}${r.you ? ' (YOU)' : ''}`, String(r.score ?? 0), `${r.outcome === 'complete' ? 'ESCAPED' : 'MELTDOWN'} · ${fmtTime(r.duration)}`)));
  }
  renderWeeklyTimer();
}

// --- Share-a-seed challenges ---
function seedRulesText(config = {}) {
  const c = config || {};
  const mod = MODIFIERS[c.modifier] || MODIFIERS.none;
  const diff = DIFFICULTIES[c.difficulty] || DIFFICULTIES.pilot;
  const obj = OBJECTIVES[c.objective] || OBJECTIVES.core;
  return `${mapName(c.mapId)} · ${diff.name} · ${obj.name}${c.modifier && c.modifier !== 'none' ? ` · ${mod.name}` : ''} · SEED ${c.seed}`;
}
function setSeedStatus(text) { const st = $('seed-status'); if (st) st.textContent = text || ''; }
function renderSeed() {
  const box = $('seed-active'); const data = state.seedActive;
  if (!box) return;
  if (!data) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  const titleEl = $('seed-active-title'); if (titleEl) titleEl.textContent = data.title || `Seed ${data.code}`;
  const rulesEl = $('seed-active-rules');
  if (rulesEl) rulesEl.textContent = `${seedRulesText(data.config)} · ${t('seed.by', { name: data.creatorName || 'Pilot', plays: data.plays ?? 0 })}`;
  const top = $('seed-active-top');
  if (top) {
    top.replaceChildren();
    const list = Array.isArray(data.top) ? data.top : [];
    if (!list.length) top.append(el('div', 'record-empty', t('seed.emptyTop')));
    list.slice(0, 5).forEach((r) => top.append(recordRow(r.rank || 0, `${r.name || 'Pilot'}${r.you ? ' (YOU)' : ''}`, String(r.score ?? 0), `${r.outcome === 'complete' ? 'ESCAPED' : 'MELTDOWN'} · ${fmtTime(r.duration)}`)));
  }
}
async function refreshSeedInfo(code) {
  if (!code) return;
  try {
    const info = await api.seedInfo(code);
    if (state.seedActive && state.seedActive.code === code) { state.seedActive = info; renderSeed(); }
  } catch { /* keep current view */ }
}
async function openSeed(codeRaw) {
  const code = String(codeRaw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (code.length !== 6) { setSeedStatus(t('toast.seedOpenFailed')); return; }
  setSeedStatus(t('seed.loading'));
  try {
    const info = await api.seedInfo(code);
    state.seedActive = info;
    setSeedStatus('');
    const inp = $('seed-code-input'); if (inp) inp.value = '';
    renderSeed();
  } catch (err) {
    state.seedActive = null; renderSeed();
    setSeedStatus(err?.message || t('toast.seedOpenFailed'));
  }
}
async function createSeedChallenge() {
  if (state.busy || !state.user) return;
  const payload = {
    mapId: $('seed-map')?.value || 'abyss',
    difficulty: $('seed-difficulty')?.value || 'pilot',
    objective: $('seed-objective')?.value || 'core',
    modifier: $('seed-modifier')?.value || 'none',
    title: String($('seed-title-input')?.value || '').trim().slice(0, 32),
  };
  state.busy = true; const btn = $('seed-create-btn'); if (btn) btn.disabled = true;
  try {
    const res = await api.createSeed(payload);
    if (!res?.code) throw new Error(t('app.error.generic'));
    const msg = t('toast.seedCreated', { code: res.code });
    setSeedStatus(msg); appToast(msg, 'good');
    const inp = $('seed-code-input'); if (inp) inp.value = res.code;
    const titleInp = $('seed-title-input'); if (titleInp) titleInp.value = '';
    if (res.config) {
      state.seedActive = { code: res.code, title: res.title || payload.title || `Seed ${res.code}`, creatorName: state.callsign || 'Pilot', plays: 0, config: res.config, top: [], me: null };
      renderSeed();
    }
  } catch (err) {
    setSeedStatus(err?.message || t('app.error.generic'));
    appToast(err?.message || t('app.error.generic'), 'error');
  } finally { state.busy = false; if (btn) btn.disabled = false; }
}

// --- Weekly / seed challenge run lifecycle (offline solo sortie, server-verified) ---
async function launchChallengeRun(kind, code = '') {
  if (state.busy || !state.user) return;
  state.busy = true;
  const btn = $(kind === 'weekly' ? 'weekly-play-btn' : 'seed-play-btn'); if (btn) btn.disabled = true;
  try {
    const res = kind === 'weekly' ? await api.weeklyStart() : await api.seedStart(code);
    const c = res?.config;
    if (!c) throw new Error(t('app.error.generic'));
    const callsign = currentCallsign(); setCallsign(callsign);
    closeResultsOverlay(); hidePause(); closeGameChat(false); state.inGameChat = false; state.results = null; closeReplay();
    stopPing(); stopQueuePolling(true);
    stopVoice();
    if (state.socket) { try { state.socket.close(); } catch { /* ignore */ } state.socket = null; }
    state.socketStatus = 'idle'; state.presenceMembers = [];
    state.room = null; state.practice = false; state.offline = false; state.daily = null; state.team = 0; state.joinOrder = 0;
    state.color = PLAYER_COLORS[0];
    const seedTitle = kind === 'seed' ? (state.seedActive?.code === code ? state.seedActive.title : '') : '';
    state.challengeRun = { kind, code: kind === 'seed' ? code : '', token: res.token, config: c, title: seedTitle || code };
    state.expedition = null;
    syncIdentityToGame();
    showScreen('game');
    game.configureSession({ code: '', pid: state.pid, name: callsign, color: state.color, joinOrder: 0, team: 0, transport: null });
    const mod = MODIFIERS[c.modifier] || MODIFIERS.none;
    game.startOffline({
      pid: state.pid, name: callsign, color: state.color, mode: 'coop', mapId: c.mapId, difficulty: c.difficulty,
      seed: c.seed, bots: 0, wingmen: 0, objective: c.objective, boss: c.boss !== false, hazards: c.hazards !== false,
      relays: c.relays !== false, modifier: c.modifier || 'none', killLimit: 0, roundMinutes: 0,
      bannerTitle: kind === 'weekly' ? 'WEEKLY COMMUNITY SEED' : 'SEED CHALLENGE',
      bannerSub: `${mapName(c.mapId).toUpperCase()} // ${c.modifier && c.modifier !== 'none' ? mod.short : `SEED ${c.seed}`}`,
    });
    applyTouchSetting();
    try { history.replaceState(null, '', location.pathname); } catch { /* ignore */ }
    setTimeout(tryAutoLock, 140);
  } catch (err) {
    const msg = err?.message || t('app.error.generic');
    showError(msg, 'app-error');
    if (kind === 'weekly') { const st = $('weekly-status'); if (st) st.textContent = msg; }
    else setSeedStatus(msg);
  } finally {
    state.busy = false;
    if (btn) btn.disabled = false;
  }
}
function handleChallengeEnd(summary) {
  const run = state.challengeRun;
  if (!run) return;
  state.challengeRun = null;
  if (state.tutorial?.active) state.tutorial.stop();
  const rows = Array.isArray(summary.players) ? summary.players : [];
  const meRow = rows.find((p) => p.pid === state.pid) || rows[0] || {};
  const pending = { ...summary, challengeResult: true, challengeKind: run.kind, seedCode: run.code || '', xpGained: undefined, unlocks: [] };
  state.results = pending; state.resultsOpen = true;
  showResultsOverlay(pending);
  const payload = {
    token: run.token, outcome: summary.outcome, callsign: state.callsign || currentCallsign(),
    score: Math.max(0, Math.round(Number(meRow.score) || 0)),
    kills: Math.max(0, Math.round(Number(meRow.kills) || 0)),
    deaths: Math.max(0, Math.round(Number(meRow.deaths) || 0)),
    duration: Math.max(0, Math.round(Number(summary.duration) || 0)),
    escaped: !!meRow.escaped,
  };
  const req = run.kind === 'weekly' ? api.weeklyFinish(payload) : api.seedFinish(run.code, payload);
  req.then((res) => {
    if (res?.profile) { state.profile = res.profile; syncIdentityToGame(); renderProfile(); }
    if (Array.isArray(res?.unlocks) && res.unlocks.length) appToast(t('toast.levelUpUnlocked', { list: res.unlocks.map((u) => u.name).join(', ') }), 'good');
    appToast(run.kind === 'weekly' ? t('toast.weeklySaved') : t('toast.seedSaved'), 'good');
    if (run.kind === 'weekly') refreshWeekly();
    else refreshSeedInfo(run.code);
  }).catch((err) => {
    appToast(err?.message || t('app.error.generic'), 'error');
  });
}

// --- Shareable result links ---
function buildSharePayload(summary) {
  const rows = Array.isArray(summary?.players) ? summary.players : [];
  let kind = 'offline';
  if (summary?.challengeKind === 'weekly') kind = 'weekly';
  else if (summary?.challengeKind === 'seed') kind = 'seed';
  else if (summary?.dailyResult) kind = 'daily';
  else if (state.room && !state.offline && !state.practice) kind = 'match';
  const scores = rows.map((p) => Math.max(0, Math.round(Number(p.score) || 0)));
  const top = scores.length ? Math.max(...scores) : Math.max(0, Math.round(Number(summary?.score) || 0));
  return {
    kind,
    mode: ['coop', 'anarchy', 'team', 'survival'].includes(summary?.mode) ? summary.mode : 'coop',
    mapId: getMapDef(summary?.mapId || '') ? (summary.mapId || 'abyss') : 'abyss',
    difficulty: DIFFICULTIES[summary?.difficulty] ? summary.difficulty : (DIFFICULTIES[game.matchDifficulty] ? game.matchDifficulty : 'pilot'),
    modifier: MODIFIERS[summary?.modifier] ? summary.modifier : (MODIFIERS[game.matchModifier] ? game.matchModifier : 'none'),
    outcome: String(summary?.outcome || '').slice(0, 20),
    score: Math.min(10000000, top),
    duration: Math.max(0, Math.min(7200, Math.round(Number(summary?.duration) || 0))),
    callsigns: rows.slice(0, 8).map((p) => String(p.callsign || 'Pilot').slice(0, 24)),
    objective: OBJECTIVES[summary?.objective] ? summary.objective : 'core',
    seed: Math.max(0, Math.floor(Number(summary?.seed) || 0)),
    detail: '',
    code: kind === 'seed' ? String(summary?.seedCode || '').slice(0, 6) : '',
  };
}
async function shareCurrentResult() {
  const summary = state.results;
  if (!summary) return;
  if (!state.user) { appToast(t('toast.shareNotSignedIn'), 'warn'); return; }
  const btn = $('results-share-btn'); if (btn) btn.disabled = true;
  try {
    const res = await api.shareResult(buildSharePayload(summary));
    if (!res?.code) throw new Error(t('share.failed'));
    const url = `${location.origin}/s/${res.code}`;
    const box = $('results-share'), input = $('results-share-link');
    if (box) box.classList.remove('hidden');
    if (input) input.value = url;
    appToast(t('share.created'), 'good');
    if (typeof navigator.share === 'function') {
      try { await navigator.share({ title: 'Deep Descent', text: t('results.shareNote'), url }); } catch { /* cancelled or unsupported */ }
    }
  } catch (err) {
    appToast(err?.message || t('share.failed'), 'error');
  } finally { if (btn) btn.disabled = false; }
}
async function copyShareLink() {
  const input = $('results-share-link');
  if (!input || !input.value) return;
  try { await navigator.clipboard.writeText(input.value); appToast(t('share.copied'), 'good'); }
  catch {
    try { input.select(); document.execCommand('copy'); appToast(t('share.copied'), 'good'); }
    catch { appToast(t('share.copyFailed'), 'warn'); }
  }
}

// --- Saved match replays ---
async function watchReplay(roomCode, matchId) {
  if (!roomCode || !matchId) { appToast(t('toast.replayUnavailable'), 'warn'); return; }
  try {
    const res = await api.getReplay(roomCode, matchId);
    if (!res?.replay) { appToast(t('replay.noData'), 'warn'); return; }
    const ok = openReplay(res.replay, `${t('replay.title')} · ${roomCode} #${matchId}`);
    if (!ok) appToast(t('replay.noData'), 'warn');
  } catch (err) {
    appToast(err?.code === 'replay_not_found' ? t('toast.replayUnavailable') : (err?.message || t('replay.noData')), 'warn');
  }
}

// --- My reports (moderation feedback) ---
function reportStatusLabel(status) {
  const s = String(status || 'new').toLowerCase();
  if (s === 'reviewed') return t('reports.reviewed');
  if (s === 'actioned') return t('reports.actioned');
  if (s === 'dismissed') return t('reports.dismissed');
  return t('reports.sent');
}
function renderReports() {
  const root = $('my-reports-list');
  if (!root) return;
  const list = Array.isArray(state.myReports) ? state.myReports : [];
  root.replaceChildren();
  if (!list.length) { root.append(el('div', 'record-empty', t('reports.empty'))); return; }
  for (const r of list) {
    const row = el('div', 'report-row');
    const head = el('div', 'rr-head');
    head.append(el('span', 'rr-target', String(r.targetName || 'Pilot').slice(0, 40)));
    head.append(el('span', `report-status ${String(r.status || 'new').toLowerCase().replace(/[^a-z]/g, '')}`, reportStatusLabel(r.status)));
    row.append(head);
    const meta = [
      r.reason ? String(r.reason).slice(0, 60) : '',
      r.roomCode ? `ROOM ${String(r.roomCode).slice(0, 4)}` : '',
      r.createdAt ? new Date(Number(r.createdAt)).toISOString().slice(0, 10) : '',
    ].filter(Boolean).join(' · ');
    if (meta) row.append(el('span', 'rr-reason', meta));
    if (r.note) row.append(el('span', 'rr-note', `${reportStatusLabel(r.status)}: ${String(r.note).slice(0, 300)}`));
    root.append(row);
  }
}
async function loadMyReports() {
  if (!state.user) return;
  const root = $('my-reports-list');
  if (root) root.replaceChildren(el('div', 'record-empty', t('reports.loading')));
  try {
    const res = await api.myReports();
    state.myReports = Array.isArray(res?.reports) ? res.reports : [];
    renderReports();
  } catch (err) {
    state.myReports = null;
    renderReports();
    appToast(err?.message || t('app.error.generic'), 'error');
  }
}

// --- Gamepad status line ---
function updateGamepadStatus() {
  const node = $('gamepad-status');
  if (!node) return;
  let info = null;
  try { info = typeof game.getGamepadInfo === 'function' ? game.getGamepadInfo() : null; } catch { info = null; }
  node.textContent = info?.connected ? t('gp.connected', { name: String(info.id || 'Gamepad').slice(0, 60) }) : t('gp.none');
}

// --- Language ---------------------------------------------------------------
function syncLanguage() {
  applyLanguage(getLang());
}
onLanguageChange(() => {
  updateCoopTutorialButton();
  updateGamepadStatus();
  renderParty();
  renderWeekly();
  renderSeed();
  renderReports();
  renderDailyTimer();
  renderMineNight();
  renderChaos();
  renderSeasonTrack();
  renderHeroMineNight();
  renderVoice();
});

// ---------------------------------------------------------------------------
// Pilot record (career totals, per-map bests and match history)
// ---------------------------------------------------------------------------
async function openPilotRecord() {
  if (!state.user) return;
  state.recordOpen = true;
  $('record-overlay')?.classList.remove('hidden');
  const body = $('record-body');
  if (body) body.replaceChildren(el('div', 'record-empty', 'Loading your record…'));
  try {
    const data = await api.profile();
    renderPilotRecord(data);
  } catch (err) {
    if (body) body.replaceChildren(el('div', 'record-empty', err.message || 'Could not load your record.'));
  }
}

function renderPilotRecord(data) {
  const body = $('record-body'); if (!body || !data) return;
  body.replaceChildren();
  const pilot = data.pilot || {};
  const title = $('record-title');
  if (title) title.textContent = `${pilot.name || state.callsign || 'PILOT'} // LVL ${pilot.level || 1}`;
  const sub = $('record-sub');
  if (sub) {
    const cls = SHIP_CLASSES[pilot.shipClass]?.name || 'Vanguard';
    const lo = LOADOUTS[pilot.loadout]?.name || 'Skirmisher';
    const since = pilot.joinedAt ? ` · pilot since ${new Date(pilot.joinedAt).toISOString().slice(0, 10)}` : '';
    sub.textContent = `${pilot.title || 'ROOKIE'} · ${pilot.xp ?? 0} XP · ${cls} · ${lo}${since}`;
  }
  const totals = data.totals || {};
  const grid = el('div', 'record-totals');
  const cells = [
    ['MISSIONS', totals.missions ?? 0], ['ESCAPES', totals.escapes ?? 0], ['WINS', totals.wins ?? 0],
    ['WIN RATE', `${totals.winRate ?? 0}%`], ['KILLS', totals.kills ?? 0], ['DEATHS', totals.deaths ?? 0],
    ['BEST SCORE', totals.bestScore ?? 0], ['CAREER TIME', fmtTime(totals.playTime ?? 0)],
  ];
  for (const [label, value] of cells) {
    const cell = el('div', 'record-total');
    cell.append(el('span', '', label), el('b', '', String(value)));
    grid.append(cell);
  }
  body.append(grid);
  body.append(el('h4', '', 'PER-MAP RECORDS'));
  const mapRoot = el('div', 'records-list');
  const perMap = Array.isArray(data.perMap) ? data.perMap : [];
  if (!perMap.length) mapRoot.append(el('div', 'record-empty', 'No logged runs yet. Finish a mission to start your record.'));
  perMap.forEach((m, i) => {
    const runs = Number(m.runs) || 0;
    const info = `${runs} run${runs === 1 ? '' : 's'} · ${m.escapes ?? 0} escape${Number(m.escapes) === 1 ? '' : 's'}${m.bestTime ? ` · best escape ${fmtTime(m.bestTime)}` : ''}`;
    mapRoot.append(recordRow(i + 1, mapName(m.mapId), String(m.bestScore ?? 0), info));
  });
  body.append(mapRoot);
  body.append(el('h4', '', 'RECENT RUNS'));
  const recentRoot = el('div', 'records-list');
  const recent = Array.isArray(data.recent) ? data.recent : [];
  if (!recent.length) recentRoot.append(el('div', 'record-empty', 'No recent runs yet.'));
  recent.slice(0, 12).forEach((r) => {
    const m = MODES[r.mode] || MODES.coop;
    let result = '—';
    if (r.mode === 'coop') result = r.escaped ? 'ESCAPED' : (r.outcome === 'complete' ? 'LEFT BEHIND' : 'MELTDOWN');
    else if (r.mode === 'survival') result = r.outcome === 'complete' ? 'SURVIVED' : 'FAILED';
    else result = r.won ? 'WIN' : 'LOSS';
    const when = r.at ? new Date(r.at).toISOString().slice(5, 10) : '—';
    recentRoot.append(recordRow(when, `${m.name} · ${mapName(r.mapId)}`, String(r.score ?? 0), `${result} · ${fmtTime(r.duration)}`));
  });
  body.append(recentRoot);
}

function renderPilotBay() {
  const p = state.profile; if (!p) return;
  const sel = profileSelection(p);
  const sub = $('pilot-sub');
  if (sub) sub.textContent = `Level ${p.level} ${p.title} — ${p.need ? `${p.into}/${p.need} XP to next level` : 'max level'}. Locked items unlock as you level up.`;
  const classRoot = $('pilot-class-list');
  if (classRoot) {
    classRoot.replaceChildren();
    for (const cls of Object.values(SHIP_CLASSES)) {
      const btn = el('button', `pilot-option${sel.shipClass === cls.id ? ' active' : ''}`); btn.type = 'button';
      btn.append(el('b', '', cls.name), el('span', 'pilot-option-tag', cls.tag), el('span', 'pilot-option-desc', cls.desc));
      btn.addEventListener('click', () => applyIdentityChange({ shipClass: cls.id }));
      classRoot.append(btn);
    }
  }
  const loRoot = $('pilot-loadout-list');
  if (loRoot) {
    loRoot.replaceChildren();
    for (const lo of Object.values(LOADOUTS)) {
      const btn = el('button', `pilot-option${sel.loadout === lo.id ? ' active' : ''}`); btn.type = 'button';
      btn.append(el('b', '', lo.name), el('span', 'pilot-option-tag', lo.tag), el('span', 'pilot-option-desc', lo.desc));
      btn.addEventListener('click', () => applyIdentityChange({ loadout: lo.id }));
      loRoot.append(btn);
    }
  }
  const cosRoot = $('pilot-cosmetics');
  if (cosRoot) {
    cosRoot.replaceChildren();
    for (const kind of COSMETIC_KINDS) {
      const field = kind === 'skins' ? 'skin' : kind === 'trails' ? 'trail' : kind === 'badges' ? 'badge' : 'decal';
      const label = el('label', 'field'); label.append(el('span', '', kind.toUpperCase()));
      const select = document.createElement('select'); select.id = `pilot-${field}`;
      const unlockedIds = Array.isArray(p.unlocked?.[field]) ? p.unlocked[field] : null;
      for (const item of COSMETICS[kind]) {
        const opt = document.createElement('option'); opt.value = item.id;
        const unlocked = unlockedIds ? unlockedIds.includes(item.id) : (!item.special && item.unlockLevel <= (p.level || 1));
        const locked = !unlocked;
        opt.disabled = locked && sel[field] !== item.id;
        const lockNote = item.special === 'mineNight' ? ' — finish a Mine Night run to unlock' : ` — unlocks at level ${item.unlockLevel}`;
        opt.textContent = `${item.name}${locked ? lockNote : ''}`;
        select.append(opt);
      }
      select.value = sel[field] || COSMETICS[kind][0].id;
      select.addEventListener('change', () => applyIdentityChange({ [field]: select.value }));
      label.append(select); cosRoot.append(label);
    }
  }
}

function applyIdentityChange(patch) {
  if (!state.profile) return;
  const next = resolveSelection({ ...profileSelection(state.profile), ...patch }, state.profile.level || 1, profileBonus(state.profile));
  state.identity = next;
  game.setIdentity(next);
  state.profile = { ...state.profile, shipClass: next.shipClass, loadout: next.loadout, cosmetics: { skin: next.skin, trail: next.trail, badge: next.badge, decal: next.decal } };
  renderPilotBay();
  const payload = { shipClass: next.shipClass, loadout: next.loadout, ...state.profile.cosmetics };
  state.loadoutSaving = (state.loadoutSaving || 0) + 1;
  api.saveLoadout(payload).then((res) => {
    state.loadoutSaving = Math.max(0, (state.loadoutSaving || 0) - 1);
    if (res?.profile && state.loadoutSaving === 0) { state.profile = res.profile; syncIdentityToGame(); renderProfile(); renderPilotBay(); }
  }).catch((err) => { state.loadoutSaving = Math.max(0, (state.loadoutSaving || 0) - 1); appToast(err.message || 'Could not save loadout.', 'error'); });
}

function syncModifierSelect(select, mode) {
  if (!select) return;
  const melt = select.querySelector('option[value="meltdown"]');
  if (melt) melt.disabled = mode !== 'coop';
  if (mode !== 'coop' && select.value === 'meltdown') select.value = 'none';
}

function syncSoloFields() {
  const rawMode = $('solo-mode')?.value || 'coop';
  const expedition = rawMode === 'expedition';
  const mode = expedition ? 'coop' : rawMode;
  const pve = isPveMode(mode);
  const coop = mode === 'coop';
  const pvp = !pve;
  document.querySelectorAll('#solo-overlay .pvp-field').forEach((n) => n.classList.toggle('hidden', !pvp));
  document.querySelectorAll('#solo-overlay .coop-field').forEach((n) => n.classList.toggle('hidden', !coop));
  document.querySelectorAll('#solo-overlay .expedition-field').forEach((n) => n.classList.toggle('hidden', !expedition));
  // Expedition controls the map, difficulty, objective, modifier, boss and hazards itself.
  document.querySelectorAll('#solo-overlay .expedition-hide').forEach((n) => {
    n.classList.toggle('hidden', n.classList.contains('coop-field') ? (!coop || expedition) : expedition);
  });
  // Wingman pickers apply to both PvE modes (Mine Run and Survival) and Expedition.
  const wingmenLabel = $('solo-wingmen')?.closest('label');
  if (wingmenLabel) wingmenLabel.classList.toggle('hidden', !pve);
  syncModifierSelect($('solo-modifier'), mode);
  const mapSel = $('solo-map');
  if (mapSel) {
    // Raid uses the big mines like Mine Run; PvP modes default to the compact arena.
    const bigMap = coop || mode === 'raid';
    if (!bigMap && mapSel.value === 'abyss') mapSel.value = 'arena';
    else if (bigMap && mapSel.value === 'arena') mapSel.value = 'abyss';
  }
  const startLabel = $('solo-start-label');
  if (startLabel) startLabel.textContent = expedition ? t('solo.launchExpedition') : t('solo.launch');
}

function renderSoloMenu() {
  const prof = offlineProfile(); state.offlineProfile = prof;
  const prog = xpProgress(prof.xp);
  const cs = $('solo-callsign'); if (cs && !cs.value) cs.value = prof.callsign || savedCallsign() || '';
  const profRoot = $('solo-profile');
  if (profRoot) {
    profRoot.replaceChildren();
    const top = el('div', 'solo-profile-head'); top.append(el('b', '', `LVL ${prog.level} ${prog.title}`), el('span', '', `${prog.into} / ${prog.need || 0} XP`));
    const bar = el('div', 'xp-bar'); const fill = el('div', 'xp-fill'); fill.style.width = `${clampPct(prog.pct)}%`; bar.append(fill);
    profRoot.append(top, bar);
  }
  const chRoot = $('solo-challenges');
  if (chRoot) {
    chRoot.replaceChildren();
    const ch = getChallenges(Date.now());
    const runsDay = prof.runs.filter((r) => (r.when || 0) >= ch.dailyStart);
    const runsWeek = prof.runs.filter((r) => (r.when || 0) >= ch.weeklyStart);
    const rows = [
      ...ch.daily.map((c) => ({ ...c, ...challengeProgress(c, runsDay) })),
      ...ch.weekly.map((c) => ({ ...c, ...challengeProgress(c, runsWeek) })),
    ];
    renderChallengeRows(chRoot, rows);
  }
  const recRoot = $('solo-records');
  if (recRoot) {
    recRoot.replaceChildren();
    if (!prof.runs.length) recRoot.append(el('div', 'record-empty', 'No offline sorties logged yet. Pick a mode and launch.'));
    prof.runs.slice(0, 8).forEach((r, i) => {
      const m = MODES[r.mode] || MODES.coop;
      const exp = r.expedition && typeof r.expedition === 'object' ? r.expedition : null;
      const tag = exp ? `EXPEDITION ${Math.max(0, Number(exp.cleared) || 0)}/${Math.max(1, Number(exp.length) || 3)}`
        : r.mode === 'coop' ? (r.outcome === 'complete' ? 'ESCAPED' : 'FAILED') : r.mode === 'raid' ? (r.outcome === 'complete' ? 'RAID CLEARED' : 'RAID FAILED') : r.mode === 'survival' ? (r.outcome === 'complete' ? 'SURVIVED' : 'FAILED') : (r.won ? 'WIN' : 'LOSS');
      const title = exp ? `Expedition ${exp.label || ''} · ${mapName(r.mapId)}` : `${m.name} · ${mapName(r.mapId)}`;
      recRoot.append(recordRow(i + 1, title, String(r.score ?? 0), `${tag} · ${fmtTime(r.duration)}${r.xpGained ? ` · +${r.xpGained} XP` : ''}`));
    });
  }
  syncSoloFields();
}

function openSoloMenu() {
  closeResultsOverlay(); hidePause();
  const cs = $('solo-callsign'); if (cs) cs.value = currentCallsign() || offlineProfile().callsign || savedCallsign() || '';
  const modeSel = $('solo-mode'); if (modeSel) modeSel.value = 'coop';
  const mapSel = $('solo-map'); if (mapSel) mapSel.value = 'abyss';
  renderSoloMenu();
  showScreen('solo');
}

function startOfflineGame(over = {}) {
  const picked = $('solo-mode')?.value || 'coop';
  if (picked === 'expedition') { startExpeditionRun(); return; }
  const mode = MODES[picked] ? picked : 'coop';
  const pve = isPveMode(mode);
  const survival = mode === 'survival';
  const raid = mode === 'raid';
  const mapId = getMapDef($('solo-map')?.value) ? $('solo-map').value : (mode === 'coop' || raid ? 'abyss' : 'arena');
  const difficulty = DIFFICULTIES[$('solo-diff')?.value] ? $('solo-diff').value : 'pilot';
  const bots = (survival || raid) ? 0 : Math.max(0, Math.min(6, Math.floor(Number($('solo-bots')?.value) || 0)));
  const wingmen = pve ? Math.max(0, Math.min(MAX_WINGMEN, Math.floor(Number($('solo-wingmen')?.value) || 0))) : 0;
  const modifier = MODIFIERS[$('solo-modifier')?.value] ? $('solo-modifier').value : 'none';
  const objective = mode === 'coop' && ['core', 'blackbox', 'drill'].includes($('solo-objective')?.value) ? $('solo-objective').value : 'core';
  const boss = mode === 'coop' && !!$('solo-boss')?.checked; const hazards = !!$('solo-hazards')?.checked;
  const seedRaw = Math.floor(Number(over?.seed));
  const seed = Number.isFinite(seedRaw) && seedRaw > 0 && seedRaw <= 4294967295 ? seedRaw : undefined;
  const callsign = cleanCallsign($('solo-callsign')?.value || savedCallsign() || 'Pilot') || 'Pilot';
  setCallsign(callsign);
  const prof = offlineProfile(); prof.callsign = callsign;
  closeResultsOverlay(); hidePause(); closeGameChat(false); state.inGameChat = false; state.results = null;
  stopPing();
  stopVoice();
  if (state.socket) { try { state.socket.close(); } catch { /* ignore */ } state.socket = null; }
  state.socketStatus = 'idle'; state.presenceMembers = [];
  state.room = null; state.practice = false; state.offline = true; state.daily = null; state.challengeRun = null; closeReplay(); state.team = 0; state.joinOrder = 0;
  state.color = PLAYER_COLORS[0]; state.expedition = null;
  saveOffline(prof);
  syncIdentityToGame();
  showScreen('game');
  game.configureSession({ code: '', pid: state.pid, name: callsign, color: state.color, joinOrder: 0, team: 0, transport: null });
  game.startOffline({
    pid: state.pid, name: callsign, color: state.color, mode, mapId, difficulty, bots, wingmen, objective, boss, hazards, modifier,
    ...(seed ? { seed } : {}),
    relays: mode === 'coop' || raid, killLimit: survival ? 0 : KILL_LIMIT, roundMinutes: survival ? 0 : 6,
    ...(survival ? { bannerTitle: 'SURVIVAL', bannerSub: `${mapName(mapId).toUpperCase()} // DEFEND THE REACTOR // 10 WAVES` } : {}),
    ...(raid ? { escapeSeconds: RAID.escapeSeconds } : {}),
  });
  trackEvent('offline_launch').catch(() => {});
  applyTouchSetting();
  try { history.replaceState(null, '', location.pathname); } catch { /* ignore */ }
  setTimeout(tryAutoLock, 140);
}

// --- Expedition: chain 3 or 5 offline mines, carrying shield damage and upgrades ---
function soloWingmenChoice() {
  return Math.max(0, Math.min(MAX_WINGMEN, Math.floor(Number($('solo-wingmen')?.value) || 0)));
}

function soloCallsignChoice() {
  const callsign = cleanCallsign($('solo-callsign')?.value || savedCallsign() || 'Pilot') || 'Pilot';
  setCallsign(callsign);
  return callsign;
}

function startExpeditionRun() {
  const length = Number($('solo-expedition-length')?.value) === 5 ? 5 : 3;
  const seed = Math.floor(Math.random() * 0xffffffff) || 1;
  const plan = buildExpedition({ length, seed });
  const callsign = soloCallsignChoice();
  const prof = offlineProfile(); prof.callsign = callsign; saveOffline(prof);
  state.expedition = {
    plan, length: plan.length, seed: plan.seed, stageIndex: 0, cleared: 0, wingmen: soloWingmenChoice(),
    totals: { score: 0, kills: 0, duration: 0 }, carry: null, pendingNext: null, callsign,
  };
  launchExpeditionStage(0, null);
}

function launchExpeditionStage(index, carry) {
  const exp = state.expedition; if (!exp) return;
  const stage = exp.plan.stages[index]; if (!stage) return;
  closeResultsOverlay(); hidePause(); closeGameChat(false); state.inGameChat = false; state.results = null;
  stopPing();
  stopVoice();
  if (state.socket) { try { state.socket.close(); } catch { /* ignore */ } state.socket = null; }
  state.socketStatus = 'idle'; state.presenceMembers = [];
  state.room = null; state.practice = false; state.offline = true; state.daily = null; state.challengeRun = null; closeReplay();
  state.team = 0; state.joinOrder = 0; state.color = PLAYER_COLORS[0];
  state.tutorial?.stop();
  exp.stageIndex = index; exp.pendingNext = null;
  exp.carry = carry ? sanitizeExpeditionCarry(carry) : null;
  const callsign = exp.callsign || soloCallsignChoice();
  setCallsign(callsign);
  syncIdentityToGame();
  showScreen('game');
  game.configureSession({ code: '', pid: state.pid, name: callsign, color: state.color, joinOrder: 0, team: 0, transport: null });
  const opts = {
    pid: state.pid, name: callsign, color: state.color, mode: 'coop', mapId: stage.mapId, difficulty: stage.difficulty,
    bots: 0, wingmen: exp.wingmen, objective: stage.objective, boss: stage.boss, hazards: stage.hazards,
    relays: true, modifier: stage.modifier, killLimit: 0, roundMinutes: 0,
    expedition: { stage: index + 1, total: exp.length, title: exp.plan.label.toUpperCase() },
  };
  if (exp.carry) opts.carry = exp.carry;
  game.startOffline(opts);
  if (index === 0) trackEvent('offline_launch').catch(() => {});
  applyTouchSetting();
  try { history.replaceState(null, '', location.pathname); } catch { /* ignore */ }
  setTimeout(tryAutoLock, 140);
}

const REBINDABLE = KEY_ACTIONS.filter((a) => !['primary', 'secondary'].includes(a.id));
function renderKeybinds() {
  const root = $('keybind-list'); if (!root) return;
  root.replaceChildren();
  const kb = game.settings.keybinds || DEFAULT_KEYBINDS;
  for (const a of REBINDABLE) {
    const btn = el('button', `keybind-btn${state.rebindAction === a.id ? ' listening' : ''}`);
    btn.type = 'button'; btn.dataset.action = a.id;
    btn.append(el('span', 'kb-label', a.label), el('b', 'kb-key', state.rebindAction === a.id ? 'PRESS A KEY…' : keyLabel(kb[a.id] || a.def)));
    btn.addEventListener('click', () => { state.rebindAction = a.id; renderKeybinds(); });
    root.append(btn);
  }
}

function renderOnlineCount() {
  const node = $('online-count'); if (!node) return;
  const raw = state.onlineCount;
  const n = Number(raw);
  if (raw === null || raw === undefined || !Number.isFinite(n) || n < 0) {
    node.textContent = ''; node.classList.add('hidden'); return;
  }
  node.classList.remove('hidden');
  node.textContent = n === 0 ? t('rooms.onlineNone') : n === 1 ? t('rooms.onlineOne', { n }) : t('rooms.onlineMany', { n });
  node.title = t('rooms.onlineTitle');
}

function renderRoomList(errorMsg = '') {
  const root = $('room-list');
  if (!root) return;
  root.replaceChildren();
  if (errorMsg) { root.append(el('div', 'empty-state', errorMsg)); return; }
  if (!state.rooms.length) {
    const box = el('div', 'empty-state');
    box.append(el('b', '', t('rooms.emptyTitle')), el('span', '', t('rooms.emptySub')));
    root.append(box); return;
  }
  for (const r of state.rooms) {
    const mode = MODES[r.mode] || MODES.coop; const diff = DIFFICULTIES[r.difficulty] || DIFFICULTIES.pilot;
    const card = el('div', 'room-card');
    const left = el('div', 'room-card-main');
    const code = el('span', 'room-card-code', r.code);
    const info = el('div', 'room-card-info');
    const title = el('div', 'room-card-title'); title.append(el('b', '', r.name), el('span', `chip chip-${r.mode}`, mode.name), el('span', 'chip chip-status', mapName(r.map)), el('span', `chip chip-status chip-${r.status}`, r.status === 'playing' ? 'IN MISSION' : 'LOBBY'));
    const meta = el('div', 'room-card-meta', `${diff.name} · ${r.members}/${r.maxPlayers} pilots · host ${r.host}`);
    info.append(title, meta); left.append(code, info);
    const actions = el('div', 'room-card-actions');
    // Drop-in: a running co-op or raid mission with a free slot uses the same join flow, with one button.
    const canDropIn = r.status === 'playing' && !r.mine && (r.mode === 'coop' || r.mode === 'raid') && Number(r.members) < Number(r.maxPlayers);
    const btn = el('button', `btn ${canDropIn ? 'btn-primary' : 'btn-secondary'} btn-sm`, r.mine ? 'REJOIN' : canDropIn ? t('rooms.dropIn') : 'JOIN');
    btn.type = 'button';
    if (canDropIn) btn.title = 'Join this mission in progress';
    btn.addEventListener('click', () => joinRoom(r.code));
    actions.append(btn);
    // 3D spectate: watch a lobby or a running mission without taking a crew slot.
    if (r.status === 'lobby' || r.status === 'playing') {
      const watchBtn = el('button', 'btn btn-ghost btn-sm', t('rooms.watch'));
      watchBtn.type = 'button';
      watchBtn.title = 'Watch this room in 3D';
      watchBtn.addEventListener('click', () => watchRoom(r.code));
      actions.append(watchBtn);
    }
    card.append(left, actions); root.append(card);
  }
}

function recordRow(rank, name, val, sub = '') {
  const row = el('div', 'record-row');
  row.append(el('span', 'r-rank', String(rank)), el('span', 'r-name', name));
  if (sub) row.append(el('span', 'r-sub', sub));
  row.append(el('span', 'r-val', val));
  return row;
}

function awardChip(a) {
  const chip = el('span', 'award-chip');
  chip.append(el('b', '', String(a.label || 'AWARD').toUpperCase()), el('span', 'aw-name', a.name || ''), el('span', 'aw-val', a.value || ''));
  return chip;
}

function renderRecords() {
  const data = state.records;
  if (!data) return;
  const top = $('records-top'), fast = $('records-fastest'), runs = $('records-runs'), awards = $('records-awards');
  if (top) {
    top.replaceChildren();
    const list = Array.isArray(data.top) ? data.top : [];
    if (!list.length) top.append(el('div', 'record-empty', 'No ranked pilots yet. Finish a run to claim the board.'));
    list.slice(0, 5).forEach((u, i) => top.append(recordRow(i + 1, u.name || 'Pilot', String(u.best_score ?? 0), `${u.escapes ?? 0} esc`)));
  }
  if (fast) {
    fast.replaceChildren();
    const list = Array.isArray(data.fastest) ? data.fastest : [];
    if (!list.length) fast.append(el('div', 'record-empty', 'No completed escapes logged yet.'));
    list.forEach((f, i) => fast.append(recordRow(i + 1, (f.players || []).join(', ') || 'Squad', fmtTime(f.duration), mapName(f.mapId))));
  }
  if (runs) {
    runs.replaceChildren();
    const list = Array.isArray(data.runs) ? data.runs : [];
    if (!list.length) runs.append(el('div', 'record-empty', 'No missions logged yet. Launch a room to start the log.'));
    list.slice(0, 5).forEach((r) => {
      const m = MODES[r.mode] || MODES.coop;
      let result = '—';
      if (r.mode === 'survival') result = r.outcome === 'complete' ? 'SURVIVED' : 'REACTOR LOST';
      else if (r.outcome === 'complete') result = 'ESCAPED';
      else if (r.outcome === 'failed') result = 'MELTDOWN';
      else if (r.mode === 'team') result = (TEAM_SHORT[r.winnerTeam === 1 ? 1 : 0] || 'TEAM') + ' WIN';
      else {
        const win = (r.players || []).find((p) => p.pid && p.pid === r.winner)?.callsign || '';
        result = win ? `${win.toUpperCase()} WINS` : 'ANARCHY';
      }
      runs.append(recordRow(m.name, mapName(r.mapId), r.score ?? 0, `${result} · ${fmtTime(r.duration)}`));
    });
  }
  if (awards) {
    awards.replaceChildren();
    const list = Array.isArray(data.awards) ? data.awards : [];
    if (!list.length) awards.append(el('div', 'record-empty', 'Awards unlock when pilots log kills, escapes and high scores.'));
    list.forEach((a) => awards.append(awardChip(a)));
  }
  // Seasons: monthly boards, all-time view and past champions.
  const season = data.season || null;
  const pastSeasons = Array.isArray(data.seasons) ? data.seasons : [];
  const sel = $('rec-season');
  if (sel && season?.current) {
    const want = state.recordFilter?.season || '';
    // Rebuild only when the season set changes, so an open picker is not reset every refresh.
    const sig = [season.current.label, ...pastSeasons.map((p) => `${p.key}:${p.label || ''}`)].join('|');
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.replaceChildren();
      const addOpt = (value, label) => { const o = document.createElement('option'); o.value = value; o.textContent = label; sel.append(o); };
      addOpt('', `${season.current.label} — this season`);
      for (const p of pastSeasons) addOpt(p.key, p.label || p.key);
      addOpt('all', 'All time');
    }
    sel.value = Array.from(sel.options).some((o) => o.value === want) ? want : '';
  }
  const note = $('records-season-note');
  if (note) {
    if (data.filters?.season === 'all') note.textContent = 'Showing all-time records.';
    else if (season?.current) {
      const ends = season.isCurrent ? season.current.endsAt : season.endsAt;
      const endTxt = ends ? `${new Date(ends).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '';
      note.textContent = season.isCurrent
        ? `${season.current.label} season · resets ${endTxt}`
        : `${season.label} season`;
    } else note.textContent = '';
  }
  const pastRoot = $('records-seasons');
  if (pastRoot) {
    pastRoot.replaceChildren();
    if (!pastSeasons.length) pastRoot.append(el('div', 'record-empty', 'No past seasons with logged runs yet.'));
    for (const p of pastSeasons.slice(0, 6)) pastRoot.append(recordRow('◆', `${p.label || p.key} — ${p.name || 'Pilot'}`, String(p.score ?? 0), 'CHAMPION'));
  }
  const stamp = $('records-updated');
  if (stamp) stamp.textContent = 'LIVE';
}

function showHero() {
  const back = state.heroReturn || signinBackUrl();
  const link = $('signin-btn'); if (link) link.href = `/auth/freebuff/signin?returnTo=${encodeURIComponent(back)}`;
  if (state.offlineShell || state.portal) $('signin-btn')?.classList.add('hidden');
  applyCommunityLink();
  showScreen('hero');
  renderChaos();
  renderHeroMineNight();
}

// ---------------------------------------------------------------------------
// Quick play: join an open mine, wait for a partner, or open one after 35 s
// ---------------------------------------------------------------------------
function stopQueuePolling(leave = false) {
  if (state.queue.timer) { clearInterval(state.queue.timer); state.queue.timer = null; }
  const wasActive = state.queue.active;
  state.queue.active = false;
  $('queue-box')?.classList.add('hidden');
  if (leave && wasActive) api.queueLeave().catch(() => {});
}

function updateQueueBox(res) {
  $('queue-box')?.classList.remove('hidden');
  const txt = $('queue-text');
  if (!txt) return;
  const count = Math.max(1, Number(res?.count) || 1);
  const secs = res?.since ? Math.max(0, Math.floor((Date.now() - Number(res.since)) / 1000)) : 0;
  const secText = secs >= 3 ? ` · ${secs}s` : '';
  txt.textContent = count === 1
    ? t('queue.waitingWingOne', { secs: secText })
    : t('queue.waitingWingMany', { n: count, secs: secText });
}

async function enterQueuedRoom(res) {
  stopQueuePolling(false);
  const room = res?.room; if (!room) return;
  const solo = !!res.solo;
  if (res.matched) appToast(t('toast.crewFound', { code: room.code }), 'good');
  else if (solo) appToast(t('toast.soloWingmen'), 'good');
  else if (res.opened) appToast('No open mines. Opened a new one — share the code!', 'good');
  else appToast(t('toast.joiningCrew', { code: room.code }), 'good');
  state.room = room; state.results = null;
  history.replaceState(null, '', `/?room=${room.code}`);
  await enterRoom(room.status === 'playing');
  // A lone pilot hosts a quick-play room with wingman bots: start the match without a lobby wait.
  if (solo && room.isHost) setTimeout(() => { autoLaunchQuickPlay(room.code); }, 800);
}

async function autoLaunchQuickPlay(code, attempt = 0) {
  const room = state.room;
  if (!code || !room || room.code !== code || state.screen !== 'room' || !room.isHost) return;
  if (room.status === 'playing') return;
  // A quick click (READY, settings) can hold the busy flag for a moment: retry briefly before giving up.
  if (state.busy) {
    if (attempt < 3) setTimeout(() => { autoLaunchQuickPlay(code, attempt + 1); }, 600);
    else appToast(t('toast.soloLaunchFail'), 'warn');
    return;
  }
  state.busy = true;
  try {
    const res = await api.startRoom(code);
    if (state.room?.code === code) handleStartFromResponse(res);
  } catch {
    appToast(t('toast.soloLaunchFail'), 'warn');
  } finally {
    state.busy = false;
  }
}

function startQueuePolling(initial) {
  state.queue.active = true;
  updateQueueBox(initial);
  if (state.queue.timer) clearInterval(state.queue.timer);
  state.queue.timer = setInterval(async () => {
    if (!state.queue.active) return;
    if (state.screen !== 'home') { stopQueuePolling(false); return; }
    try {
      const res = await api.queueStatus();
      if (!state.queue.active) return;
      if (res?.room) { await enterQueuedRoom(res); return; }
      if (res?.waiting === false) { stopQueuePolling(false); return; }
      updateQueueBox(res);
    } catch (err) {
      stopQueuePolling(false);
      if (err?.status === 401) { location.reload(); return; }
      showError(err?.message || 'Could not search for a game.', 'app-error');
    }
  }, 2500);
}

async function findGame() {
  if (state.busy || !state.user) return;
  if (state.queue.active) { appToast('Already searching for a crew…', 'info'); return; }
  state.busy = true;
  const btn = $('find-game-btn'); if (btn) { btn.disabled = true; btn.classList.add('loading'); }
  try {
    const callsign = currentCallsign(); setCallsign(callsign);
    const res = await api.queueJoin({ callsign });
    if (res?.room) { await enterQueuedRoom(res); return; }
    startQueuePolling(res);
  } catch (err) {
    stopQueuePolling(false);
    showError(err.message || 'Could not find a game.', state.screen === 'home' ? 'app-error' : 'room-error');
  } finally {
    state.busy = false;
    if (btn) { btn.disabled = false; btn.classList.remove('loading'); }
  }
}

// ---------------------------------------------------------------------------
// Room create / join / refresh
// ---------------------------------------------------------------------------

async function createRoom(ev) {
  ev.preventDefault();
  if (state.busy) return;
  const callsign = currentCallsign();
  if (callsign.length < 1) { showError('Enter a pilot callsign first.'); return; }
  setCallsign(callsign);
  const name = cleanRoomName($('create-name').value) || `${callsign}'s Run`;
  const mode = MODES[$('create-mode').value] ? $('create-mode').value : 'coop';
  const difficulty = DIFFICULTIES[$('create-diff').value] ? $('create-diff').value : 'pilot';
  const maxPlayers = Math.max(1, Math.min(8, Math.floor(Number($('create-max').value) || 8)));
  const map = getMapDef($('create-map')?.value) ? $('create-map').value : (mode === 'coop' ? 'abyss' : 'arena');
  const killLimit = Math.floor(Number($('create-kill')?.value) || KILL_LIMIT);
  const roundMinutes = Math.floor(Number($('create-round')?.value ?? 6));
  const botCount = isPveMode(mode)
    ? Math.max(0, Math.min(MAX_WINGMEN, Math.floor(Number($('create-wingmen')?.value) || 0)))
    : Math.floor(Number($('create-bots')?.value) || 0);
  const fillBots = !!$('create-fillbots')?.checked;
  const modifier = MODIFIERS[$('create-modifier')?.value] ? $('create-modifier').value : 'none';
  const isPrivate = !!$('create-private')?.checked;
  const btn = $('create-btn');
  state.busy = true; btn.disabled = true; btn.classList.add('loading');
  $('app-error')?.classList.add('hidden');
  try {
    const res = await api.createRoom({ name, mode, difficulty, map, maxPlayers, killLimit, roundMinutes, botCount, fillBots, modifier, isPrivate, callsign });
    state.room = res.room; state.results = null;
    history.replaceState(null, '', `/?room=${state.room.code}`);
    await enterRoom(false);
  } catch (err) { showError(err.message || 'Could not create the room.'); }
  finally { state.busy = false; btn.disabled = false; btn.classList.remove('loading'); }
}

async function joinRoom(codeRaw) {
  if (state.busy) return;
  const code = String(codeRaw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  if (code.length !== 4) { if (state.screen === 'home') showError('Enter a 4-character room code.', 'app-error'); else appToast('Enter a 4-character room code.', 'warn'); return; }
  const callsign = currentCallsign();
  setCallsign(callsign);
  state.busy = true;
  const btn = $('join-btn'); if (btn) { btn.disabled = true; btn.classList.add('loading'); }
  try {
    const res = await api.joinRoom(code, { callsign });
    state.room = res.room; state.results = null;
    history.replaceState(null, '', `/?room=${state.room.code}`);
    await enterRoom(res.room.status === 'playing');
  } catch (err) {
    if (state.screen === 'home') showError(err.message || 'Could not join that room.', 'app-error'); else appToast(err.message || 'Could not join that room.', 'error');
  } finally { state.busy = false; if (btn) { btn.disabled = false; btn.classList.remove('loading'); } }
}

// 3D spectate: open a read-only live view of a room (lobby or playing) without joining its crew.
async function watchRoom(codeRaw) {
  if (state.busy) return;
  const code = String(codeRaw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  if (code.length !== 4) return;
  if (!state.user || state.portal) { appToast('Sign in to watch live rooms.', 'warn'); return; }
  state.busy = true;
  try {
    const res = await api.spectateRoom(code);
    if (!res || !res.room || !res.realtime) throw new Error('That room is not available to watch.');
    startSpectate(res);
  } catch (err) {
    appToast(err.message || 'Could not watch that room.', 'error');
  } finally { state.busy = false; }
}

function spectateInfoFromRoom(room) {
  const pve = isPveMode(room.mode);
  return {
    matchId: Number(room.matchId) || 0, seed: room.seed, mode: room.mode, difficulty: room.difficulty, mapId: room.map,
    rules: {
      killLimit: room.killLimit, roundMinutes: room.roundMinutes, botCount: room.botCount, relays: room.relays,
      objective: room.objective || 'core', boss: room.boss === true, hazards: room.hazards !== false,
      modifier: room.modifier || 'none',
      crew: Number(room.crew) > 0 ? Number(room.crew) : (pve ? Math.min(8, (room.members?.length || 1) + (Number(room.botCount) || 0)) : 1),
    },
  };
}

function startSpectate(res) {
  const room = res.room;
  closeResultsOverlay(); hidePause(); closeGameChat(false); closeReplay();
  stopPing(); stopVoice();
  if (state.socket) { try { state.socket.close(); } catch { /* ignore */ } state.socket = null; }
  state.connectionId = null; state.socketStatus = 'connecting'; state.presenceMembers = [];
  state.inGameChat = false; state.resultsOpen = false; state.results = null; state.pauseOpen = false;
  state.practice = false; state.offline = false; state.daily = null; state.challengeRun = null; state.expedition = null;
  state.tutorial?.stop();
  state.spectating = true; state.room = room; state.team = 0; state.joinOrder = 999; state.color = PLAYER_COLORS[0];
  syncIdentityToGame();
  // Spectators renew tickets through /api/rooms/:code/spectate, so the socket keeps working past the first 5 minutes.
  const ticketUrl = `/api/rooms/${encodeURIComponent(room.code)}/spectate`;
  const sock = new RoomSocket({ code: room.code, ticketUrl, onStatus: handleSocketStatus, onMessage: handleSocketMessage });
  state.socket = sock; state.socketCode = room.code;
  game.configureSession({ code: room.code, pid: state.pid, name: state.callsign || 'Pilot', color: state.color, joinOrder: 999, team: 0, transport });
  game.spectate(spectateInfoFromRoom(room));
  sock.connect();
  history.replaceState(null, '', location.pathname);
}

// Server room events while spectating: a launching lobby starts a fresh world; a finish shows the result.
function handleSpectateRoomEvent(data) {
  if (!data || !state.spectating || !state.room) return;
  if (data.type === 'started') {
    Object.assign(state.room, { status: 'playing', matchId: data.matchId, seed: data.seed, mode: data.mode || state.room.mode, difficulty: data.difficulty || state.room.difficulty });
    if (data.mapId) state.room.map = data.mapId;
    const rules = data.rules || spectateInfoFromRoom(state.room).rules;
    if (data.rules) Object.assign(state.room, {
      killLimit: rules.killLimit, roundMinutes: rules.roundMinutes, botCount: rules.botCount, relays: rules.relays,
      objective: rules.objective || state.room.objective || 'core', boss: rules.boss === true, hazards: rules.hazards !== false,
      modifier: rules.modifier || 'none', crew: rules.crew || state.room.crew,
    });
    game.spectateStart({ matchId: data.matchId, seed: data.seed, mode: state.room.mode, difficulty: state.room.difficulty, mapId: state.room.map, rules });
  } else if (data.type === 'finished') {
    state.room.status = 'finished';
    game.spectateEnded(data.summary || null);
  } else if (data.type === 'deleted') {
    appToast('The room closed.', 'warn');
    leaveSpectate();
  }
}

// Leave the live view: no leave-room call, no results upload. Back to the home screen.
function leaveSpectate() {
  if (!state.spectating) { cleanupLocal(); return; }
  cleanupLocal();
}

async function enterRoom(autoStart) {
  const room = state.room; if (!room) return;
  adoptRoomCallsign(room);
  state.results = null; state.resultsOpen = false;
  const self = room.members.find((m) => m.self);
  state.joinOrder = self ? self.index : 0;
  state.team = self ? (self.team === 1 ? 1 : 0) : 0;
  state.color = PLAYER_COLORS[state.joinOrder % PLAYER_COLORS.length];
  $('lobby-chat-log').replaceChildren(el('div', 'chat-empty', 'Crew comms are live. Say hello and plan your route.'));
  showScreen('room');
  renderRoom();
  connectSocket(room.code);
  renderVoice();
  startPing();
  if (autoStart && room.status === 'playing') setTimeout(() => { if (state.room?.code === room.code && state.screen === 'room') startInProgress(state.room); }, 60);
}

function startPing() {
  stopPing();
  state.pingTimer = setInterval(() => {
    if (state.room && state.socket && state.screen !== 'home') api.pingRoom(state.room.code).catch(() => {});
  }, 25000);
}
function stopPing() { if (state.pingTimer) { clearInterval(state.pingTimer); state.pingTimer = null; } }

async function refreshRoomSilent(updateIdentity = false) {
  if (!state.room) return;
  const code = state.room.code;
  try {
    const res = await api.getRoom(code);
    if (!state.room || state.room.code !== code || !res.room) return;
    state.room = res.room;
    adoptRoomCallsign(state.room);
    if (updateIdentity) {
      const self = state.room.members.find((m) => m.self);
      const j = self ? self.index : state.joinOrder;
      const tm = self ? (self.team === 1 ? 1 : 0) : (state.team || 0);
      if (j !== state.joinOrder || tm !== state.team || self) {
        state.joinOrder = j; state.team = tm; state.color = PLAYER_COLORS[j % PLAYER_COLORS.length];
        game.updateSelfIdentity({ joinOrder: j, color: state.color, name: state.callsign });
      }
      sendPresence();
    }
  } catch (err) {
    if (err?.status === 403 || err?.status === 404) { appToast('You are no longer in that room.', 'warn'); cleanupLocal(); }
  }
}

// ---------------------------------------------------------------------------
// Server-published room events
// ---------------------------------------------------------------------------
function handleServerRoomEvent(data) {
  if (!data || !state.room) return;
  if (data.type === 'started') {
    state.room.status = 'playing'; state.room.matchId = data.matchId; state.room.seed = data.seed;
    state.room.mode = data.mode || state.room.mode; state.room.difficulty = data.difficulty || state.room.difficulty;
    if (data.mapId) state.room.map = data.mapId;
    if (data.rules) Object.assign(state.room, {
      killLimit: data.rules.killLimit, roundMinutes: data.rules.roundMinutes, botCount: data.rules.botCount, relays: data.rules.relays,
      objective: data.rules.objective || state.room.objective || 'core', boss: data.rules.boss !== false, hazards: data.rules.hazards !== false,
      modifier: data.rules.modifier || 'none', crew: data.rules.crew || 1,
    });
    startMatch(data);
  } else if (data.type === 'finished') {
    state.room.status = 'finished';
    const summary = data.summary;
    if (summary) {
      if (state.screen === 'game' && game.screenMode === 'match') {
        if (state.resultsOpen) { updateResults(summary); }
        else if (!game.ended) {
          const actor = summary.outcome === 'anarchy' ? (summary.winner || '') : (summary.escapedPid || summary.detail || '');
          const detail = summary.mode === 'survival' ? (summary.outcome === 'complete' ? 'REACTOR HELD' : 'REACTOR LOST') : (summary.detail || 'MELTDOWN');
          game.endMatchLocal(summary.outcome, detail, actor);
          updateResults(summary);
        } else updateResults(summary);
      } else {
        state.results = summary;
        if (state.screen === 'room') { renderRoom(); }
      }
      confirmOwnResult(summary);
    }
  } else if (data.type === 'deleted') {
    appToast('The room closed.', 'warn');
    cleanupLocal();
  } else if (data.type === 'kicked') {
    const me = state.room.members.find((m) => m.self);
    const iWasKicked = data.index !== undefined && me ? data.index === me.index : (data.name && String(data.name).toLowerCase() === state.callsign.toLowerCase() && state.room.members.filter((m) => String(m.callsign).toLowerCase() === String(data.name).toLowerCase()).length === 1);
    if (iWasKicked) {
      appToast('The host removed you from the room.', 'warn');
      cleanupLocal();
    } else {
      refreshRoomSilent(false).then(() => { if (state.screen === 'room') renderRoom(); });
    }
  } else if (data.type === 'host' || data.type === 'member') {
    const activeGame = game.screenMode === 'match' && (game.matchActive || game.ended);
    refreshRoomSilent(!activeGame && state.screen === 'room').then(() => {
      if (state.screen === 'room') { renderRoom(); if (state.results) renderRoomResults(); }
    });
  }
}

// ---------------------------------------------------------------------------
// Starting matches and in-game chat
// ---------------------------------------------------------------------------
function startMatch(info) {
  if (!state.room) return;
  // Ignore repeat start events for the same match (a finished match is never restarted in place).
  if (state.screen === 'game' && game.screenMode === 'match' && game.matchId === info.matchId) return;
  hidePause(); closeResultsOverlay(); closeGameChat(false); state.inGameChat = false; state.results = null;
  state.finishSent.delete(info.matchId);
  state.confirmSent.delete(info.matchId);
  state.replaySent.clear();
  adoptRoomCallsign(state.room);
  const self = state.room.members.find((m) => m.self);
  if (self) { state.joinOrder = self.index; state.team = self.team === 1 ? 1 : 0; state.color = PLAYER_COLORS[state.joinOrder % PLAYER_COLORS.length]; }
  state.practice = false; state.daily = null; state.challengeRun = null; state.offline = false; state.expedition = null;
  state.room.status = 'playing'; state.room.matchId = info.matchId; state.room.seed = info.seed;
  state.room.mode = info.mode; state.room.difficulty = info.difficulty;
  if (info.mapId) state.room.map = info.mapId;
  const rules = info.rules || {
    killLimit: state.room.killLimit, roundMinutes: state.room.roundMinutes, botCount: state.room.botCount, relays: state.room.relays,
    objective: state.room.objective || 'core', boss: state.room.boss !== false, hazards: state.room.hazards !== false,
    modifier: state.room.modifier || 'none', crew: 1,
  };
  if (info.rules?.modifier) state.room.modifier = info.rules.modifier;
  syncIdentityToGame();
  sendPresence();
  game.configureSession({ code: state.room.code, pid: state.pid, name: state.callsign, color: state.color, joinOrder: state.joinOrder, team: state.team, transport });
  game.beginMatch({ ...info, mapId: info.mapId || state.room.map, rules });
  setTimeout(tryAutoLock, 140);
}

// Capture the mouse when the browser allows it; if it refuses, leave the click-to-capture
// prompt and lock prompt in place instead of opening the pause menu.
function tryAutoLock() {
  if (game.touchEnabled || state.spectating) return;
  if (state.screen !== 'game' || !game.matchActive || game.ended || state.inGameChat || state.resultsOpen) return;
  state.ignoreLockFailureUntil = performance.now() + 1200;
  game.requestLock();
}

function startInProgress(room) {
  if (!room) return;
  adoptRoomCallsign(room);
  closeResultsOverlay(); hidePause(); state.inGameChat = false; state.results = null;
  const self = room.members.find((m) => m.self);
  state.joinOrder = self ? self.index : state.joinOrder;
  state.team = self ? (self.team === 1 ? 1 : 0) : (state.team || 0);
  state.practice = false;
  state.color = PLAYER_COLORS[state.joinOrder % PLAYER_COLORS.length];
  syncIdentityToGame();
  game.configureSession({ code: room.code, pid: state.pid, name: state.callsign, color: state.color, joinOrder: state.joinOrder, team: state.team, transport });
  const joinCrew = Number(room.crew) > 0 ? Number(room.crew)
    : (isPveMode(room.mode) ? Math.min(8, (room.members?.length || 1) + (Number(room.botCount) || 0)) : 1);
  game.joinInProgress({
    matchId: room.matchId, seed: room.seed, mode: room.mode, difficulty: room.difficulty,
    mapId: room.map, rules: {
      killLimit: room.killLimit, roundMinutes: room.roundMinutes, botCount: room.botCount, relays: room.relays,
      objective: room.objective || 'core', boss: room.boss !== false, hazards: room.hazards !== false,
      modifier: room.modifier || 'none', crew: joinCrew,
    },
  });
}

function openGameChat() {
  if (state.screen !== 'game' || game.ended || state.resultsOpen) return;
  hidePause(); state.inGameChat = true;
  game.setChatOpen(true);
  const bar = $('chat-bar'), input = $('chat-input'), label = $('chat-channel-label');
  const teamMode = game.matchMode === 'team';
  if (label) { label.textContent = teamMode ? `TEAM ${TEAM_SHORT[game.team] || 'COMMS'}` : 'CREW COMMS'; label.classList.toggle('team', teamMode); }
  if (input) input.placeholder = teamMode ? 'Message your squad… (/all for everyone, Esc to cancel)' : 'Send to crew… (Enter to send, Esc to cancel)';
  if (bar) { bar.classList.remove('hidden'); input.value = ''; setTimeout(() => input.focus(), 20); }
}

function closeGameChat(relock = true) {
  const bar = $('chat-bar'), input = $('chat-input');
  if (bar) bar.classList.add('hidden');
  if (input && document.activeElement === input) input.blur();
  if (state.inGameChat) {
    state.inGameChat = false; game.setChatOpen(false);
    if (relock && state.screen === 'game' && game.matchActive && !game.ended) setTimeout(tryAutoLock, 30);
  }
}

function stopGameChatOnly() {
  const bar = $('chat-bar'); if (bar) bar.classList.add('hidden');
  state.inGameChat = false; game.setChatOpen(false);
}

// ---------------------------------------------------------------------------
// Pause, lock and settings
// ---------------------------------------------------------------------------
function handleLockChange(locked) {
  state.locked = locked;
  if (locked) { state.ignoreLockFailureUntil = 0; state.tutorial?.notify('lock'); hidePause(); return; }
  if (game.touchEnabled) return;
  if (performance.now() < state.ignoreLockFailureUntil) return;
  if (state.screen === 'game' && game.matchActive && !game.ended && !state.inGameChat && !state.resultsOpen && !state.spectating) showPause();
}

function showPause() {
  if (state.resultsOpen) return;
  state.pauseOpen = true; syncSettingsUI(); renderKeybinds();
  $('pause-overlay')?.classList.remove('hidden');
  $('pause-title').textContent = state.practice ? 'PRACTICE RANGE PAUSED' : state.daily ? 'MINE OF THE DAY PAUSED' : state.challengeRun ? (state.challengeRun.kind === 'weekly' ? 'WEEKLY SEED PAUSED' : 'SEED CHALLENGE PAUSED') : state.offline ? 'OFFLINE SORTIE PAUSED' : 'MOUSE RELEASED';
  $('pause-sub').textContent = state.practice
    ? 'Solo drill on Foundry Ring. No crew, no rankings. Re-engage, or leave the range from the button below.'
    : state.daily
      ? "Mine of the Day run. Leave now and this run is not saved to the daily board."
      : state.challengeRun
        ? 'Challenge run. Leave now and this run is not saved to the board.'
        : state.offline
          ? 'Offline solo sortie. Progress is saved on this device when the mission ends.'
          : 'The mission continues while this menu is open. Re-engage to get back in the fight.';
  const leaveBtn = $('pause-leave-btn');
  if (leaveBtn) leaveBtn.textContent = state.practice ? 'Leave practice range' : state.daily ? 'End daily run' : state.challengeRun ? 'End challenge run' : state.offline ? 'End offline sortie' : 'Abort mission & leave room';
  state.tutorial?.notify('pause');
  if (state.user) refreshPush();
  updateGamepadStatus();
}

function hidePause() {
  state.pauseOpen = false;
  $('pause-overlay')?.classList.add('hidden');
}

function resumeFromPause() {
  hidePause();
  if (state.screen === 'game' && game.matchActive && !game.ended) game.requestLock();
}

function syncSettingsUI() {
  const s = game.settings;
  const sens = $('set-sens'), vol = $('set-vol'), music = $('set-music'), inv = $('set-invert'), mute = $('set-mute'), fov = $('set-fov'), assist = $('set-assist');
  if (sens) sens.value = String(s.sensitivity);
  if (vol) vol.value = String(s.volume);
  if (music) music.value = String(s.musicVolume ?? 0.5);
  if (inv) inv.checked = !!s.invertY;
  if (mute) mute.checked = !!s.muted;
  if (fov) fov.value = String(s.fov ?? 78);
  if (assist) assist.checked = !!s.flightAssist;
  if ($('set-sens-val')) $('set-sens-val').textContent = Number(s.sensitivity).toFixed(2);
  if ($('set-vol-val')) $('set-vol-val').textContent = String(Math.round(s.volume * 100));
  if ($('set-music-val')) $('set-music-val').textContent = String(Math.round((s.musicVolume ?? 0.5) * 100));
  if ($('set-fov-val')) $('set-fov-val').textContent = String(Math.round(Number(s.fov) || 78));
  if ($('mute-btn')) $('mute-btn').textContent = s.muted ? 'SOUND OFF' : 'SOUND ON';
  if ($('set-hudscale')) $('set-hudscale').value = String(s.hudScale ?? 1);
  if ($('set-hudscale-val')) $('set-hudscale-val').textContent = `${Math.round((s.hudScale ?? 1) * 100)}%`;
  if ($('set-palette')) $('set-palette').value = PALETTES.includes(s.palette) ? s.palette : 'default';
  if ($('set-renderscale')) $('set-renderscale').value = String(s.renderScale ?? 1);
  if ($('set-renderscale-val')) $('set-renderscale-val').textContent = `${Math.round((s.renderScale ?? 1) * 100)}%`;
  if ($('set-bloom')) $('set-bloom').checked = s.bloom !== false;
  if ($('set-effects')) $('set-effects').value = s.effectsQuality === 'low' ? 'low' : 'high';
  if ($('set-touch')) $('set-touch').value = s.touchMode || 'auto';
  if ($('set-alerts')) $('set-alerts').checked = s.visualAlerts !== false;
  if ($('set-autoquality')) $('set-autoquality').checked = s.autoQuality !== false;
  if ($('set-textsize')) $('set-textsize').value = s.textSize === 'large' ? 'large' : 'normal';
  if ($('set-shake')) $('set-shake').checked = s.screenShake !== false;
  applyTextSize(s.textSize);
}

// ---------------------------------------------------------------------------
// Results and room-lobby UI
// ---------------------------------------------------------------------------
function sortedPlayers(summary) {
  const players = Array.isArray(summary?.players) ? [...summary.players] : [];
  if (summary?.mode === 'anarchy' || summary?.mode === 'team') players.sort((a, b) => (b.kills - a.kills) || (a.deaths - b.deaths) || (b.score - a.score));
  else players.sort((a, b) => (b.score - a.score) || (a.deaths - b.deaths) || String(a.callsign).localeCompare(String(b.callsign)));
  return players;
}

function outcomeText(summary) {
  const players = sortedPlayers(summary);
  const nameOfPid = (pid) => players.find((p) => p.pid === pid)?.callsign || 'A pilot';
  const escaped = players.filter((p) => p.escaped || (p.pid && (p.pid === summary.escapedPid || p.pid === summary.detail)));
  const map = mapName(summary.mapId, summary.mapName || 'Abyss Mine');
  if (summary.outcome === 'complete') {
    if (summary.mode === 'survival') return { title: 'MISSION COMPLETE', kicker: 'AFTER ACTION REPORT // REACTOR HELD', sub: `All robot waves broke on the reactor in ${map}. The mine holds.`, cls: 'good' };
    const n = escaped.length || 1;
    if (summary.mode === 'raid') return { title: 'RAID COMPLETE', kicker: 'AFTER ACTION REPORT // LEVIATHAN DOWN', sub: `The Leviathan is down in ${map}. ${n} pilot${n === 1 ? '' : 's'} escaped the meltdown.`, cls: 'gold' };
    return { title: 'MISSION COMPLETE', kicker: 'AFTER ACTION REPORT // FULL EXTRACTION', sub: `Reactor destroyed in ${map}. ${n} pilot${n === 1 ? '' : 's'} cleared the exit before meltdown.`, cls: 'good' };
  }
  if (summary.outcome === 'failed') {
    if (summary.mode === 'survival') return { title: 'MISSION FAILED', kicker: 'AFTER ACTION REPORT // REACTOR LOST', sub: `The reactor fell to the robot waves in ${map}. The mine is lost.`, cls: 'bad' };
    if (summary.mode === 'raid') return { title: 'RAID FAILED', kicker: 'AFTER ACTION REPORT // MELTDOWN', sub: `The Leviathan\'s last meltdown caught the squad before extraction in ${map}. The mine is lost.`, cls: 'bad' };
    return { title: 'MISSION FAILED', kicker: 'AFTER ACTION REPORT // MELTDOWN', sub: `The reactor went critical before the whole squad reached the exit in ${map}. The mine is lost.`, cls: 'bad' };
  }
  if (summary.mode === 'team') {
    const winner = String(summary.winner || summary.detail || '');
    const tm = summary.winnerTeam === 0 || summary.winnerTeam === 1 ? summary.winnerTeam : (winner === 'team:1' ? 1 : 0);
    const kills = players.filter((p) => (p.team || 0) === tm).reduce((s, p) => s + (p.kills || 0), 0);
    return { title: 'TEAM ANARCHY COMPLETE', kicker: 'AFTER ACTION REPORT // SQUAD VICTORY', sub: `${TEAM_NAMES[tm] || 'Winning squad'} takes ${map} with ${kills} team kills.`, cls: 'gold' };
  }
  const winnerPid = summary.winner || summary.detail;
  const winnerKills = players.find((p) => p.pid === winnerPid)?.kills ?? summary.killLimit ?? KILL_LIMIT;
  return { title: 'ANARCHY COMPLETE', kicker: 'AFTER ACTION REPORT // FREE-FOR-ALL', sub: `${nameOfPid(winnerPid)} takes ${map} with ${winnerKills} kills.`, cls: 'gold' };
}

function summaryAwards(summary) {
  const players = Array.isArray(summary?.players) ? summary.players : [];
  if (!players.length) return [];
  const awards = [];
  const topKills = Math.max(...players.map((p) => p.kills || 0));
  if (topKills > 0) {
    const names = players.filter((p) => (p.kills || 0) === topKills).map((p) => p.callsign || 'Pilot');
    awards.push({ label: 'TOP GUN', name: names.join(' & '), value: `${topKills} kills` });
  }
  const topScore = Math.max(...players.map((p) => p.score || 0));
  if (topScore > 0) {
    const names = players.filter((p) => (p.score || 0) === topScore).map((p) => p.callsign || 'Pilot');
    awards.push({ label: 'TOP SCORE', name: names.join(' & '), value: `${topScore} pts` });
  }
  if (summary.outcome === 'complete') {
    if (summary.mode === 'survival') awards.push({ label: 'REACTOR HELD', name: 'All waves cleared', value: fmtTime(summary.duration) });
    else awards.push({ label: 'FULL SQUAD', name: `${players.filter((p) => p.escaped).length}/${players.length} extracted`, value: fmtTime(summary.duration) });
  } else if (summary.mode === 'team' && summary.winnerTeam >= 0) {
    awards.push({ label: 'WINNING SQUAD', name: TEAM_NAMES[summary.winnerTeam] || 'Squad', value: fmtTime(summary.duration) });
  } else if (summary.outcome === 'anarchy') {
    awards.push({ label: 'MATCH TIME', name: fmtTime(summary.duration), value: `${players.length} pilots` });
  }
  return awards;
}

function fillAwards(root, awards) {
  if (!root) return;
  root.replaceChildren();
  for (const a of awards || []) root.append(awardChip(a));
}

function fillStandings(root, summary) {
  if (!root || !summary) return;
  root.replaceChildren();
  const head = el('div', 'standing-row standing-head');
  head.append(el('span', 'st-rank', '#'), el('span', 'st-name', 'PILOT'), el('span', 'st-num', 'SCORE'), el('span', 'st-num', 'KILLS'), el('span', 'st-num', 'DEATHS'), el('span', 'st-badge', 'RESULT'));
  root.append(head);
  const isAnarchy = summary.mode === 'anarchy' || summary.mode === 'team';
  const isTeam = summary.mode === 'team';
  const winDetail = String(summary.winner || summary.detail || '');
  const winTeam = summary.winnerTeam === 0 || summary.winnerTeam === 1 ? summary.winnerTeam : (winDetail === 'team:1' ? 1 : 0);
  sortedPlayers(summary).forEach((p, i) => {
    const isSelf = p.pid && p.pid === state.pid;
    const row = el('div', `standing-row${isSelf ? ' self' : ''}`);
    let badge = '—', badgeCls = 'st-badge';
    if (summary.mode === 'survival' && summary.outcome === 'complete') { badge = 'SURVIVED'; badgeCls += ' badge-good'; }
    else if (summary.mode === 'survival' && summary.outcome === 'failed') { badge = 'REACTOR LOST'; badgeCls += ' badge-bad'; }
    else if (summary.outcome === 'complete' && p.escaped) { badge = 'ESCAPED'; badgeCls += ' badge-good'; }
    else if (summary.outcome === 'complete') { badge = 'LEFT BEHIND'; badgeCls += ' badge-bad'; }
    else if (isTeam && isAnarchy && (p.team || 0) === winTeam) { badge = 'WINNER'; badgeCls += ' badge-gold'; }
    else if (!isTeam && isAnarchy && summary.winner && p.pid === summary.winner) { badge = 'WINNER'; badgeCls += ' badge-gold'; }
    else if (summary.outcome === 'failed') { badge = 'MELTDOWN'; badgeCls += ' badge-bad'; }
    const teamTag = isTeam ? `[${TEAM_SHORT[p.team === 1 ? 1 : 0] || 'T'}] ` : '';
    const nmSpan = el('span', 'st-name', `${teamTag}${p.callsign || 'Pilot'}${isSelf ? ' (YOU)' : ''}`);
    if (isTeam) nmSpan.style.color = TEAM_COLORS[p.team === 1 ? 1 : 0];
    row.append(
      el('span', 'st-rank', String(i + 1)), nmSpan,
      el('span', 'st-num', String(p.score ?? 0)),
      el('span', 'st-num', String(p.kills ?? 0)),
      el('span', 'st-num', String(p.deaths ?? 0)),
      el('span', badgeCls, badge),
    );
    root.append(row);
  });
}

let clipBusy = false;
async function triggerClip() {
  if (clipBusy) return;
  if (typeof game.saveClip !== 'function') { appToast('Clip saving is not supported in this browser.', 'warn'); return; }
  clipBusy = true;
  try {
    const res = await game.saveClip();
    if (res?.ok) appToast(`Clip saved: ${res.filename || 'deep-descent-clip.webm'}${res.seconds ? ` (${Math.round(Number(res.seconds) || 0)}s)` : ''}`, 'good');
    else appToast(res?.reason === 'unsupported' ? 'Clip saving is not supported in this browser.' : 'Could not save the clip.', 'warn');
  } catch { appToast('Could not save the clip.', 'warn'); }
  finally { clipBusy = false; }
}

function showResultsOverlay(summary) {
  if (!summary) return;
  // A late summary refresh from the server may omit the community raid block; keep the saved one for this match.
  const prev = state.results;
  const keepCommunity = summary.communityRaid || (prev && prev.communityRaid && (!summary.matchId || !prev.matchId || String(summary.matchId) === String(prev.matchId)) ? prev.communityRaid : null);
  if (keepCommunity && !summary.communityRaid) summary = { ...summary, communityRaid: keepCommunity };
  state.results = summary; state.resultsOpen = true;
  hidePause(); stopGameChatOnly(); game.releaseLock();
  const exp = state.expedition;
  const expPending = !!(exp && Number.isInteger(exp.pendingNext) && exp.pendingNext > 0);
  const expFinished = !!(summary && summary.expeditionSummary);
  const out = outcomeText(summary);
  if (expPending) {
    const nextStage = exp.plan.stages[exp.pendingNext];
    out.kicker = `EXPEDITION ${String(exp.plan.label || '').toUpperCase()} // MINE ${exp.stageIndex + 1} OF ${exp.length} CLEARED`;
    out.title = 'MINE CLEARED';
    out.cls = 'good';
    out.sub = `${mapName(summary.mapId, summary.mapName || 'Abyss Mine')} is silent. Shield and upgrades carry to ${mapName(nextStage?.mapId)}.`;
  } else if (expFinished) {
    out.kicker = `EXPEDITION ${String(summary.expeditionLabel || '').toUpperCase()} // ${summary.expeditionCleared || 0} OF ${summary.expeditionLength || 3} MINES`;
    out.title = summary.expeditionWon ? 'EXPEDITION COMPLETE' : 'EXPEDITION FAILED';
    out.cls = summary.expeditionWon ? 'gold' : 'bad';
    out.sub = summary.expeditionWon ? `The full descent is clear — ${summary.expeditionSummary}.` : `The descent ends here — ${summary.expeditionSummary}.`;
  }
  $('results-kicker').textContent = out.kicker;
  $('results-title').textContent = out.title;
  $('results-title').className = out.cls;
  $('results-sub').textContent = out.sub;
  fillStandings($('results-table'), summary);
  fillAwards($('results-awards'), summaryAwards(summary));
  const suffix = state.offline ? ' Offline sortie saved on this device.' : summary.dailyResult ? ' Mine of the Day run.' : summary.challengeKind === 'weekly' ? ' Weekly community seed run.' : summary.challengeKind === 'seed' ? ' Seed challenge run.' : state.room ? ' The host can launch another sortie from the crew lobby.' : ' Practice range runs are not ranked.';
  const note = $('results-note');
  if (note) {
    if (expPending) {
      const nextStage = exp.plan.stages[exp.pendingNext];
      note.textContent = `Expedition ${exp.plan.label} · mine ${exp.stageIndex + 1} of ${exp.length} cleared · ${fmtTime(summary.duration)} mine time. Shield and upgrades carry to ${mapName(nextStage?.mapId)} (mine ${exp.pendingNext + 1} of ${exp.length}).`;
    } else if (expFinished) {
      note.textContent = `Expedition ${summary.expeditionLabel || ''} · ${summary.expeditionSummary} · ${fmtTime(summary.duration)} total mission time. Offline sortie saved on this device.`;
    } else {
      note.textContent = `${modeName(summary.mode)} · ${mapName(summary.mapId, summary.mapName || 'Abyss Mine')} · ${fmtTime(summary.duration)} mission time · ${summary.players?.length || 0} pilots logged.${suffix}`;
    }
    const rival = summary.rival && typeof summary.rival === 'object' ? summary.rival : null;
    if (rival && rival.name) note.textContent += ` · ${String(rival.name).slice(0, 16)} (${String(rival.skill || 'pilot').toUpperCase()}) wants a rematch${rival.taunt ? ` — "${String(rival.taunt).slice(0, 80)}"` : '.'}`;
  }
  showCommunityResult(summary.communityRaid);
  const xpEl = $('results-xp');
  if (xpEl) {
    if (summary.xpGained !== undefined && summary.xpGained !== null) {
      const ups = Array.isArray(summary.unlocks) && summary.unlocks.length ? ` · NEW UNLOCK: ${summary.unlocks.map((u) => u.name).join(', ')}` : '';
      xpEl.textContent = `+${Math.max(0, Math.round(Number(summary.xpGained) || 0))} XP EARNED${ups}`;
      xpEl.classList.remove('hidden');
    } else xpEl.classList.add('hidden');
  }
  const nextBtn = $('results-next-btn');
  if (nextBtn) nextBtn.classList.toggle('hidden', !expPending);
  const nextLabel = $('results-next-label');
  if (nextLabel) nextLabel.textContent = expPending ? t('results.nextMineN', { n: exp.pendingNext + 1, m: exp.length }) : t('results.nextMine');
  const lobbyBtn = $('results-lobby-btn');
  if (lobbyBtn) {
    lobbyBtn.innerHTML = state.room ? `<span class="btn-ico">▸</span> ${t('results.lobby')}` : `<span class="btn-ico">▸</span> ${t('results.lobbyHome')}`;
    lobbyBtn.classList.toggle('hidden', expPending);
  }
  const leaveBtn = $('results-leave-btn');
  if (leaveBtn) leaveBtn.classList.toggle('hidden', !state.room || expPending);
  const shareBtn = $('results-share-btn');
  if (shareBtn) shareBtn.classList.toggle('hidden', !state.user || expPending);
  const shareBox = $('results-share');
  if (shareBox) shareBox.classList.add('hidden');
  const replayBtn = $('results-replay-btn');
  const canReplay = !!(state.room && (summary.matchId || state.room.matchId) && !state.offline && !summary.dailyResult && !summary.challengeKind && !state.practice && !expPending);
  if (replayBtn) replayBtn.classList.toggle('hidden', !canReplay);
  const clipBtn = $('results-clip-btn');
  if (clipBtn) clipBtn.classList.toggle('hidden', typeof game.saveClip !== 'function' || game.clipSupported === false);
  $('results-overlay').classList.remove('hidden');
}

function closeResultsOverlay() {
  state.resultsOpen = false;
  closeReplay();
  $('results-overlay')?.classList.add('hidden');
}

// --- Expedition stage end: carry shield damage and upgrades to the next mine, or finish the run ---
function handleExpeditionEnd(summary) {
  const exp = state.expedition; if (!exp) return;
  const stage = exp.plan.stages[exp.stageIndex] || exp.plan.stages[0];
  const meRow = (summary.players || []).find((p) => p.pid === state.pid) || { score: summary.score || 0, kills: 0, escaped: summary.outcome === 'complete' ? 1 : 0 };
  exp.totals.score += Math.max(0, Math.round(Number(meRow.score) || 0));
  exp.totals.kills += Math.max(0, Math.round(Number(meRow.kills) || 0));
  exp.totals.duration += Math.max(0, Math.round(Number(summary.duration) || 0));
  const success = summary.outcome === 'complete' && !!meRow.escaped;
  if (success && exp.stageIndex < exp.length - 1) {
    let rawCarry = null;
    try { rawCarry = typeof game.getExpeditionCarry === 'function' ? game.getExpeditionCarry() : null; } catch { rawCarry = null; }
    exp.carry = sanitizeExpeditionCarry(rawCarry);
    exp.cleared = Math.max(exp.cleared, exp.stageIndex + 1);
    exp.pendingNext = exp.stageIndex + 1;
    const next = exp.plan.stages[exp.pendingNext];
    const enriched = {
      ...summary, expeditionLabel: exp.plan.label, expeditionLength: exp.length, expeditionCleared: exp.cleared,
      expeditionStage: exp.stageIndex + 1, expeditionNextMap: mapName(next.mapId),
    };
    state.results = enriched; state.resultsOpen = true;
    showResultsOverlay(enriched);
    return;
  }
  finishExpedition(success, summary, stage);
}

// Mine Night reward for offline runs: store the granted skin in the device profile and announce it once.
function grantOfflineMineNightSkin(prof, unlocks) {
  if (!mineNightActive(Date.now())) return;
  if (!Array.isArray(prof.bonusCosmetics)) prof.bonusCosmetics = [];
  if (prof.bonusCosmetics.includes(MINE_NIGHT_SKIN)) return;
  prof.bonusCosmetics.push(MINE_NIGHT_SKIN);
  if (Array.isArray(unlocks)) unlocks.push({ kind: 'skin', id: MINE_NIGHT_SKIN, name: 'Mine Night', glyph: '' });
}

function finishExpedition(won, summary, stage) {
  const exp = state.expedition; if (!exp) return;
  if (won) exp.cleared = Math.max(exp.cleared, exp.stageIndex + 1);
  const cleared = Math.max(0, Math.min(exp.length, exp.cleared));
  const totals = exp.totals;
  const prof = offlineProfile();
  const levelBefore = levelFromXp(prof.xp);
  const outcome = won ? 'complete' : 'failed';
  const base = runXp({
    mode: 'coop', difficulty: stage.difficulty, outcome,
    score: totals.score, kills: totals.kills, escaped: won, won, duration: totals.duration,
  });
  const multiplier = cleared <= 0 ? 1 : expeditionXpMultiplier(Math.min(exp.length - 1, cleared - 1), exp.length);
  const xpGained = mineNightXp(Math.max(0, Math.round(base * multiplier)), Date.now());
  prof.xp += xpGained;
  const unlocks = newUnlocks(levelBefore, levelFromXp(prof.xp));
  grantOfflineMineNightSkin(prof, unlocks);
  const importRun = {
    mode: 'coop', mapId: stage.mapId, difficulty: stage.difficulty, outcome,
    score: totals.score, kills: totals.kills, duration: totals.duration, escaped: !!won, won: !!won,
    expedition: { length: exp.length, cleared },
  };
  const label = exp.plan.label;
  prof.runs.unshift({
    ...summary, mode: 'coop', mapId: stage.mapId, mapName: mapName(stage.mapId), difficulty: stage.difficulty,
    outcome, score: totals.score, kills: totals.kills, duration: totals.duration, escaped: won ? 1 : 0,
    won: won ? 1 : 0, xpGained, importRun, when: Date.now(),
    expedition: { label, length: exp.length, cleared },
  });
  prof.runs = prof.runs.slice(0, 30);
  saveOffline(prof);
  const clearedText = `${cleared}/${exp.length} mines`;
  const summaryLine = won ? `${clearedText} · expedition complete` : `${clearedText} · failed at mine ${exp.stageIndex + 1}`;
  const players = (summary.players || []).map((p) => (p && p.pid === state.pid ? { ...p, score: totals.score, kills: totals.kills } : p));
  const enriched = {
    ...summary, mode: 'coop', outcome, score: totals.score, duration: totals.duration, players,
    xpGained, unlocks, offlineSaved: true,
    expeditionLabel: label, expeditionWon: won, expeditionCleared: cleared, expeditionLength: exp.length, expeditionSummary: summaryLine,
  };
  state.expedition = null;
  state.results = enriched; state.resultsOpen = true;
  showResultsOverlay(enriched);
  if (unlocks.length) appToast(t('toast.levelUpUnlocked', { list: unlocks.map((u) => u.name).join(', ') }), 'good');
  appToast(won ? t('toast.expeditionComplete', { label, cleared: clearedText }) : t('toast.expeditionFailed', { cleared: clearedText }), won ? 'good' : 'warn');
  trackEvent('offline_finish').catch(() => {});
}

function handleOfflineEnd(summary) {
  if (state.expedition) { handleExpeditionEnd(summary); return; }
  const prof = offlineProfile();
  const meRow = (summary.players || []).find((p) => p.pid === state.pid) || { score: summary.score || 0, kills: 0, escaped: summary.outcome === 'complete' ? 1 : 0 };
  const levelBefore = levelFromXp(prof.xp);
  const won = (summary.mode === 'coop' || summary.mode === 'raid')
    ? summary.outcome === 'complete' && !!meRow.escaped
    : summary.mode === 'survival' ? summary.outcome === 'complete'
      : summary.mode === 'team' ? summary.winnerTeam === (state.team === 1 ? 1 : 0) : summary.winner === state.pid;
  const xpGained = mineNightXp(runXp({
    mode: summary.mode, difficulty: game.matchDifficulty || 'pilot', outcome: summary.outcome,
    score: meRow.score, kills: meRow.kills, escaped: meRow.escaped, won, duration: summary.duration,
  }), Date.now());
  prof.xp += xpGained;
  const unlocks = newUnlocks(levelBefore, levelFromXp(prof.xp));
  grantOfflineMineNightSkin(prof, unlocks);
  const importRun = {
    mode: summary.mode, mapId: summary.mapId || game.world?.mapId || '', difficulty: game.matchDifficulty || 'pilot', outcome: summary.outcome,
    score: meRow.score || 0, kills: meRow.kills || 0, duration: summary.duration || 0, escaped: !!meRow.escaped, won: !!won,
  };
  prof.runs.unshift({ ...summary, difficulty: importRun.difficulty, won: won ? 1 : 0, xpGained, importRun, when: Date.now() });
  prof.runs = prof.runs.slice(0, 30);
  saveOffline(prof);
  const enriched = { ...summary, xpGained, unlocks, offlineSaved: true };
  state.results = enriched; state.resultsOpen = true;
  showResultsOverlay(enriched);
  if (unlocks.length) appToast(t('toast.levelUpUnlocked', { list: unlocks.map((u) => u.name).join(', ') }), 'good');
  trackEvent('offline_finish').catch(() => {});
}

function handleMissionEnd(summary) {
  if (!summary) return;
  if (state.tutorial?.active && state.tutorial.includeCoop) {
    // Escaping ends the match in the same frame, so finish the lesson before the tutorial stops.
    if (summary.outcome === 'complete') state.tutorial.completeCoop();
    else state.tutorial.stop();
  }
  if (state.challengeRun) { handleChallengeEnd(summary); return; }
  if (state.daily) { handleDailyEnd(summary); return; }
  if (state.offline) { handleOfflineEnd(summary); return; }
  if (!state.room) {
    state.results = summary; state.resultsOpen = true;
    showResultsOverlay(summary);
    return;
  }
  state.room.status = 'finished';
  showResultsOverlay(summary);
  const matchId = summary.matchId;
  if (!state.finishSent.has(matchId)) {
    state.finishSent.add(matchId);
    const code = state.room.code;
    // Save this pilot's replay (best effort). Wait for it before the finish call so the server can
    // cross-check it, with a short timeout so a slow upload cannot hold up the results.
    let replayPayload = null;
    const replayKey = `${code}:${matchId}`;
    if (matchId && !state.replaySent.has(replayKey)) {
      state.replaySent.add(replayKey);
      try { replayPayload = typeof game.getReplayPayload === 'function' ? game.getReplayPayload() : null; } catch { replayPayload = null; }
    }
    const uploadReplay = () => {
      if (!replayPayload) return Promise.resolve();
      return Promise.race([
        api.sendReplay(code, { matchId, replay: replayPayload }).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);
    };
    const sendFinish = (isRetry) => {
      api.finishRoom(code, summary).then((res) => {
        uploadReplay();
        const community = res?.communityRaid && typeof res.communityRaid === 'object' ? res.communityRaid : null;
        if (res?.profile) {
          state.profile = res.profile; syncIdentityToGame(); renderProfile();
        }
        if (community) {
          if (state.results) state.results = { ...state.results, communityRaid: community };
          showCommunityResult(community);
        }
        if (res?.summary && state.room?.code === code && state.results?.matchId === matchId) {
          const enriched = { ...res.summary, xpGained: res.xpGained, unlocks: res.unlocks || [], ...(community ? { communityRaid: community } : {}) };
          updateResults(enriched);
        }
        if (res?.duplicate) {
          // Another pilot logged the run first; confirm our own stats so the server can award XP.
          state.finishSent.delete(matchId);
          // Send our confirmation even if the pilot already left the room screen.
          confirmOwnResult({ ...(res.summary || {}), matchId: (res.summary && res.summary.matchId) || matchId }, code);
        }
      }).catch((err) => {
        if (err?.code === 'invalid_result') { appToast('The server rejected that result. Nothing was saved.', 'error'); return; }
        // A dropped link or a server error is retried once; the results screen is already open.
        if (isRetry || state.room?.code !== code) return;
        setTimeout(() => { if (state.room?.code === code && state.room?.status === 'finished') uploadReplay().then(() => sendFinish(true)); }, 2000);
      });
    };
    uploadReplay().then(() => sendFinish(false));
  }
}

// Each signed-in pilot confirms their own result row; the server clamps XP to the lower stats.
function confirmOwnResult(summary, roomCode = '') {
  const code = roomCode || state.room?.code || '';
  if (!summary || !code || state.offline || state.daily) return;
  const matchId = summary.matchId || state.room?.matchId;
  if (!matchId || state.finishSent.has(matchId) || state.confirmSent.has(matchId)) return;
  const row = (summary.players || []).find((p) => p.pid && p.pid === state.pid);
  if (!row) return;
  state.confirmSent.add(matchId);
  api.confirmRoom(code, {
    matchId,
    score: Math.max(0, Math.round(Number(row.score) || 0)),
    kills: Math.max(0, Math.round(Number(row.kills) || 0)),
    deaths: Math.max(0, Math.round(Number(row.deaths) || 0)),
    escaped: !!row.escaped,
  }).then((res) => {
    if (res?.profile) { state.profile = res.profile; syncIdentityToGame(); renderProfile(); }
    if (res?.xpGained) appToast(t('toast.xpConfirmed', { n: res.xpGained }), 'good');
    // The pilot who confirmed (not the one who logged the run) also sees the XP on the results card.
    if (res?.xpGained && state.results && Number(state.results.matchId) === Number(matchId)) {
      updateResults({ ...state.results, xpGained: res.xpGained, unlocks: res.unlocks || [] });
    }
  }).catch(() => { /* the server awards unconfirmed rows after its grace period */ });
}

function updateResults(summary) {
  if (!summary) return;
  if (state.room && state.room.status !== 'finished') state.room.status = 'finished';
  if (state.resultsOpen) {
    if (state.results && summary.matchId && state.results.matchId !== summary.matchId) return;
    showResultsOverlay(summary);
  } else if (state.screen === 'game') {
    showResultsOverlay(summary);
  } else {
    state.results = summary;
    if (state.screen === 'room') { renderRoom(); }
  }
}

function renderRoomResults() {
  const panel = $('room-results');
  if (!panel) return;
  if (!state.results) { panel.classList.add('hidden'); return; }
  panel.classList.remove('hidden');
  const t = outcomeText(state.results);
  $('room-results-title').textContent = t.title;
  $('room-results-meta').textContent = `${fmtTime(state.results.duration)} · ${t.kicker.split('//')[1]?.trim() || ''}`;
  fillStandings($('room-results-table'), state.results);
  const rb = $('room-results-replay-btn');
  if (rb) rb.classList.toggle('hidden', !(state.room && (state.results.matchId || state.room.matchId)));
}

function crewIsOnline(member) {
  if (member.self) return true;
  if (state.presenceMembers && state.presenceMembers.length) {
    const names = new Set(state.presenceMembers.map((m) => m?.data?.n).filter(Boolean));
    return names.has(member.callsign);
  }
  return !!member.online;
}

function syncModeFields(containerSel, mode) {
  const root = document.querySelector(containerSel); if (!root) return;
  const pve = isPveMode(mode);
  const coop = mode === 'coop';
  const pvp = !pve;
  root.querySelectorAll('.pvp-field').forEach((n) => n.classList.toggle('hidden', !pvp));
  root.querySelectorAll('.coop-field').forEach((n) => n.classList.toggle('hidden', !coop));
  // Wingman pickers apply to both PvE modes (Mine Run and Survival).
  root.querySelectorAll('#create-wingmen-field, #rs-wingmen-field').forEach((n) => n.classList.toggle('hidden', !pve));
  syncModifierSelect(root.querySelector('.modifier-select'), mode);
}

function syncCreateFields(modeChanged = false) {
  const mode = $('create-mode')?.value || 'coop';
  const m = MODES[mode] || MODES.coop;
  if ($('create-mode-desc')) $('create-mode-desc').textContent = m.description + (mode === 'coop' ? ' Shield relays cut reactor damage to 35% until both are destroyed. Full-squad extraction required.' : mode === 'raid' ? ' Two shield relays wake the Leviathan. Bring it down, then escape the meltdown. Wingmen allowed.' : '');
  syncModeFields('#create-form', mode);
  syncModifierSelect($('create-modifier'), mode);
  const mapSel = $('create-map');
  if (modeChanged && mapSel) {
    if (mode === 'coop' || mode === 'raid') mapSel.value = 'abyss';
    else if (mapSel.value === 'abyss') mapSel.value = 'arena';
  }
}

function populateRoomSettings(room) {
  const sp = $('room-settings-panel'); if (!sp) return;
  sp.classList.toggle('hidden', !room.isHost);
  if (!room.isHost) return;
  const playing = room.status === 'playing';
  const sig = JSON.stringify([room.code, room.mode, room.map, room.difficulty, room.maxPlayers, room.killLimit, room.roundMinutes, room.botCount, room.fillBots ? 1 : 0, room.relays, room.isPrivate, room.autoStart, room.autoRematch, room.status, room.objective || 'core', room.boss !== false, room.hazards !== false, room.modifier || 'none']);
  if (sp.dataset.sig !== sig && !sp.contains(document.activeElement)) {
    sp.dataset.sig = sig;
    const set = (id, v) => { const n = $(id); if (n) n.value = String(v); };
    // Keep values the API allows but the preset list does not show (for example a 2 minute round).
    const setChoice = (id, v, label) => {
      const n = $(id); if (!n) return;
      const sv = String(v);
      n.querySelectorAll('option[data-custom]').forEach((o) => o.remove());
      if (!Array.from(n.options).some((o) => o.value === sv)) {
        const o = document.createElement('option'); o.value = sv; o.textContent = label; o.dataset.custom = '1'; n.append(o);
      }
      n.value = sv;
    };
    set('rs-mode', room.mode); set('rs-map', room.map || 'abyss'); set('rs-diff', room.difficulty);
    setChoice('rs-max', room.maxPlayers, `${room.maxPlayers} pilots`);
    const kill = room.killLimit || KILL_LIMIT, round = room.roundMinutes ?? 6, bots = room.botCount || 0;
    setChoice('rs-kill', kill, `${kill} kills`);
    setChoice('rs-round', round, round ? `${round} minute${round === 1 ? '' : 's'}` : 'No limit');
    setChoice('rs-bots', bots, bots === 1 ? '1 bot' : `${bots} bots`);
    const wingmen = isPveMode(room.mode) ? bots : 0;
    setChoice('rs-wingmen', wingmen, wingmen === 1 ? '1 wingman' : `${wingmen} wingmen`);
    set('rs-modifier', MODIFIERS[room.modifier] ? room.modifier : 'none');
    set('rs-relays', room.relays === false ? '0' : '1');
    if ($('rs-fillbots')) $('rs-fillbots').checked = !!room.fillBots;
    set('rs-objective', room.objective || 'core');
    if ($('rs-boss')) $('rs-boss').checked = room.boss !== false;
    if ($('rs-hazards')) $('rs-hazards').checked = room.hazards !== false;
    if ($('rs-private')) $('rs-private').checked = !!room.isPrivate;
    if ($('rs-autostart')) $('rs-autostart').checked = !!room.autoStart;
    if ($('rs-rematch')) $('rs-rematch').checked = !!room.autoRematch;
  }
  const mode = $('rs-mode')?.value || room.mode;
  syncModeFields('#room-settings-panel', mode);
  sp.querySelectorAll('select, input').forEach((n) => { n.disabled = playing; });
  const save = $('rs-save'); if (save) save.disabled = playing;
  if ($('rs-status')) $('rs-status').textContent = playing ? 'LOCKED — MISSION RUNNING' : room.status === 'finished' ? 'EDITABLE — BETWEEN RUNS' : 'EDITABLE IN LOBBY';
}

function applyRoomState(room) {
  if (!room) return;
  state.room = room;
  adoptRoomCallsign(room);
  const self = room.members.find((m) => m.self);
  if (self) { state.joinOrder = self.index; state.team = self.team === 1 ? 1 : 0; state.color = PLAYER_COLORS[state.joinOrder % PLAYER_COLORS.length]; }
  if (state.screen === 'room') renderRoom();
}

function handleStartFromResponse(res) {
  if (!res || !state.room) return;
  if (res.room) applyRoomState({ ...state.room, ...res.room });
  if (res.start) {
    const info = res.start; const code = state.room?.code;
    setTimeout(() => {
      if (state.room?.code === code && state.room.matchId === info.matchId && state.screen === 'room' && state.room.status === 'playing') startMatch(info);
    }, 700);
  }
}

async function toggleReady() {
  if (!state.room || state.busy) return;
  state.busy = true;
  try {
    const res = await api.setReady(state.room.code);
    if (res.room) state.room = res.room;
    if (res.start) { handleStartFromResponse(res); return; }
    const self = state.room.members.find((m) => m.self);
    appToast(self?.ready ? 'You are ready.' : 'Ready cleared.', 'info');
    if (state.screen === 'room') renderRoom();
  } catch (err) { appToast(err.message || 'Could not update ready state.', 'error'); }
  finally { state.busy = false; }
}

async function switchTeam(team) {
  if (!state.room || state.busy) return;
  state.busy = true;
  try {
    const res = await api.pickTeam(state.room.code, team === 1 ? 1 : 0);
    if (res.room) { state.room = res.room; state.team = team === 1 ? 1 : 0; }
    appToast(t('toast.teamJoined', { team: TEAM_NAMES[team === 1 ? 1 : 0] }), 'good');
    if (state.screen === 'room') renderRoom();
  } catch (err) { appToast(err.message || 'Could not switch teams.', 'error'); }
  finally { state.busy = false; }
}

async function kickMember(callsign, index) {
  if (!state.room || !state.room.isHost || state.busy) return;
  state.busy = true;
  try {
    const res = await api.kickMember(state.room.code, callsign, index);
    if (res.room) state.room = res.room;
    appToast(t('toast.memberRemoved', { name: callsign }), 'warn');
    if (state.screen === 'room') renderRoom();
  } catch (err) { showError(err.message || 'Could not remove that pilot.', 'room-error'); }
  finally { state.busy = false; }
}

async function voteKickMember(callsign, index) {
  if (!state.room || state.busy) return;
  state.busy = true;
  try {
    const res = await api.voteKick(state.room.code, { callsign, index });
    if (res.room) state.room = res.room;
    appToast(res.kicked ? `${callsign} was vote-kicked from the room.` : `Vote recorded (${res.votes}/${res.needed}).`, res.kicked ? 'warn' : 'info');
    if (state.screen === 'room') renderRoom();
  } catch (err) { showError(err.message || 'Could not record that vote.', 'room-error'); }
  finally { state.busy = false; }
}

async function reportPlayer(callsign) {
  if (!state.room) return;
  try { await api.report({ target: callsign, reason: 'abuse', room: state.room.code }); appToast(t('toast.reportSent', { name: callsign }), 'good'); }
  catch (err) { showError(err.message || 'Could not send the report.', 'room-error'); }
}

async function blockMember(callsign, index) {
  if (!state.room || state.busy) return;
  const room = state.room;
  const ok = await blockPilot({ room: room.code, target: callsign }, callsign);
  if (!ok) return;
  if (room.isHost) {
    // The host also removes the blocked pilot from the room; the block stops them rejoining.
    try {
      const res = await api.kickMember(room.code, callsign, index);
      if (res?.room) state.room = res.room;
    } catch { /* the block still holds when they try to rejoin */ }
  }
  if (state.screen === 'room') renderRoom();
}

async function openInviteModal() {
  if (!state.room) return;
  $('invite-overlay')?.classList.remove('hidden');
  const list = $('invite-list'); if (list) list.replaceChildren(el('div', 'record-empty', 'Loading friends…'));
  try { state.social = await api.social(); renderSocial(); renderInviteList(); }
  catch (err) { if (list) list.replaceChildren(el('div', 'record-empty', err.message || 'Could not load friends.')); }
}

function renderInviteList() {
  const list = $('invite-list'); if (!list) return;
  list.replaceChildren();
  const friends = state.social?.friends || [];
  if (!friends.length) { list.append(el('div', 'record-empty', 'No friends yet. Add friends from your pilot terminal first.')); return; }
  for (const f of friends) {
    const row = el('div', 'social-row');
    const dot = el('span', `social-dot${f.online ? ' on' : ''}`);
    const info = el('div', 'social-info');
    info.append(el('span', 'social-main', `${f.callsign || f.name || 'Pilot'} · LVL ${f.level || 1}`), el('span', 'social-sub', f.online ? 'ONLINE' : 'OFFLINE — INVITE STILL DELIVERED'));
    const btn = el('button', 'btn btn-secondary btn-sm', state.invited.has(f.sub) ? 'INVITED' : 'INVITE'); btn.type = 'button'; btn.disabled = state.invited.has(f.sub);
    btn.addEventListener('click', async () => {
      try { await api.inviteFriend(f.sub); state.invited.add(f.sub); btn.textContent = 'INVITED'; btn.disabled = true; appToast(t('toast.inviteSent', { name: f.callsign || f.name }), 'good'); }
      catch (err) { appToast(err.message || 'Could not send the invite.', 'error'); }
    });
    row.append(dot, info, btn); list.append(row);
  }
}

async function saveRoomSettings() {
  if (!state.room || state.busy) return;
  state.busy = true;
  $('room-error')?.classList.add('hidden');
  const mode = MODES[$('rs-mode').value] ? $('rs-mode').value : state.room.mode;
  const survival = mode === 'survival';
  const raid = mode === 'raid';
  const botRaw = isPveMode(mode) ? $('rs-wingmen')?.value : $('rs-bots')?.value;
  const payload = {
    mode, map: $('rs-map').value, difficulty: $('rs-diff').value,
    maxPlayers: Math.floor(Number($('rs-max').value) || state.room.maxPlayers || 8),
    killLimit: Math.floor(Number($('rs-kill').value) || KILL_LIMIT),
    roundMinutes: Math.floor(Number($('rs-round').value ?? 6)),
    botCount: Math.max(0, Math.floor(Number(botRaw) || 0)),
    fillBots: !!$('rs-fillbots')?.checked,
    modifier: MODIFIERS[$('rs-modifier')?.value] ? $('rs-modifier').value : 'none',
    relays: survival ? false : raid ? true : $('rs-relays').value === '1',
    objective: mode === 'coop' ? ($('rs-objective')?.value || 'core') : 'core',
    boss: (survival || raid) ? false : !!$('rs-boss')?.checked,
    hazards: !!$('rs-hazards')?.checked,
    isPrivate: !!$('rs-private').checked,
    autoStart: !!$('rs-autostart').checked,
    autoRematch: !!$('rs-rematch').checked,
  };
  try {
    const res = await api.updateSettings(state.room.code, payload);
    const sp = $('room-settings-panel'); if (sp) delete sp.dataset.sig;
    if (res.room) { state.room = res.room; renderRoom(); }
    appToast('Room settings saved.', 'good');
  } catch (err) { showError(err.message || 'Could not save room settings.', 'room-error'); }
  finally { state.busy = false; }
}

function renderRoom() {
  const room = state.room; if (!room) return;
  const mode = MODES[room.mode] || MODES.coop; const diff = DIFFICULTIES[room.difficulty] || DIFFICULTIES.pilot;
  const mapDef = getMapDef(room.map) || { name: 'Abyss Mine' };
  const killLimit = room.killLimit || KILL_LIMIT;
  $('room-title').textContent = room.name.toUpperCase();
  $('room-mode-kicker').textContent = mode.name.toUpperCase();
  $('room-diff-kicker').textContent = diff.name.toUpperCase();
  if ($('room-map-kicker')) $('room-map-kicker').textContent = mapDef.name.toUpperCase();
  $('room-code-big').textContent = room.code;
  let objective = room.relays === false
    ? 'Relay shields offline. Break the reactor, then extract the whole squad'
    : 'Destroy the relay shields and the reactor, then extract the whole squad';
  if (room.mode === 'survival') {
    const mates = room.fillBots ? ' Wingman bots fill empty slots at launch.' : room.botCount ? ` · ${room.botCount} wingman bot${room.botCount === 1 ? '' : 's'}` : '';
    objective = `Defend the reactor through 10 robot waves. A new upgrade card arrives every third wave.${mates}${room.hazards !== false ? ' · Mine hazards active' : ''}`;
  }
  if (room.mode === 'coop') {
    const objDef = OBJECTIVES[room.objective] || OBJECTIVES.core;
    if (objDef.id === 'blackbox') objective = room.relays === false
      ? 'Relay shields offline. Recover the black box data core, break the reactor, then extract the whole squad'
      : 'Destroy the relay shields, recover the black box data core, then break the reactor and extract';
    else if (objDef.id === 'drill') objective = 'Guard the mining drill while it cores the reactor, then extract the whole squad';
    else if (objDef.id === 'heist') objective = room.relays === false
      ? 'Relay shields offline. Pull the reactor core loose, carry it to the landing bay and escape the breach'
      : 'Destroy the relay shields, pull the reactor core loose, carry it to the landing bay and escape the breach';
    objective += `${room.boss !== false ? ' · Watch for Core Warden Prime' : ''}${room.hazards !== false ? ' · Mine hazards active' : ''}`;
    if (room.fillBots) objective += ' · Wingman bots fill empty slots at launch';
    else if (room.botCount) objective += ` · ${room.botCount} wingman bot${room.botCount === 1 ? '' : 's'}`;
  }
  if (room.mode === 'raid') {
    objective = `Break 2 shield relays to wake the Leviathan, bring it down, then escape before the meltdown${room.hazards !== false ? ' · Mine hazards active' : ''}`;
    if (room.fillBots) objective += ' · Wingman bots fill empty slots at launch';
    else if (room.botCount) objective += ` · ${room.botCount} wingman bot${room.botCount === 1 ? '' : 's'}`;
  }
  if (room.mode === 'team') objective = `${TEAM_NAMES[0]} vs ${TEAM_NAMES[1]} — first squad to ${killLimit} kills. No friendly fire.${room.fillBots ? ' Bots fill empty slots at launch.' : ''}`;
  else if (room.mode === 'anarchy') objective = `First pilot to ${killLimit} kills${room.roundMinutes ? ` · ${room.roundMinutes} min timer` : ' · no round timer'}${room.fillBots ? ' · bots fill empty slots at launch' : room.botCount ? ` · ${room.botCount} bots` : ''}`;
  const modDef = MODIFIERS[room.modifier] || MODIFIERS.none;
  if (room.modifier && room.modifier !== 'none') objective += ` · Modifier: ${modDef.name}`;
  $('room-brief-objective').textContent = objective;
  if ($('room-brief-modifier')) $('room-brief-modifier').textContent = modDef.name;
  $('room-brief-mode').textContent = `${mode.name} · ${mapDef.name}`;
  $('room-brief-crew').textContent = `${room.members.length} / ${room.maxPlayers} pilots`;

  const clickable = room.status === 'lobby' || room.status === 'finished';
  const self = room.members.find((m) => m.self);
  const launchBtn = $('launch-btn');
  if (launchBtn) {
    const canLaunch = room.isHost && clickable && room.status !== 'playing';
    launchBtn.classList.toggle('hidden', !canLaunch);
    if (canLaunch) $('launch-btn-label').textContent = room.status === 'finished' ? 'Launch next sortie' : 'Launch mission';
  }
  const readyBtn = $('ready-btn');
  if (readyBtn) {
    readyBtn.classList.toggle('hidden', !clickable || !self);
    const meReady = !!self?.ready;
    readyBtn.textContent = meReady ? 'READY ✓' : 'READY';
    readyBtn.classList.toggle('ready-on', meReady);
  }
  const title = $('room-status-title'), text = $('room-status-text');
  if (room.status === 'playing') {
    title.textContent = 'MISSION IN PROGRESS';
    text.textContent = 'Your crew is inside the mine. Drop-in is enabled — linking you with the active host.';
  } else if (room.status === 'finished') {
    title.textContent = 'DEBRIEF COMPLETE';
    text.textContent = room.isHost ? 'The run is logged. Review the standings, then launch another sortie or ready up for auto-rematch.' : 'The run is logged. Mark yourself ready and wait for the host to launch another sortie.';
  } else {
    title.textContent = 'STANDING BY';
    text.textContent = room.isHost ? 'Crew assembled. Share the room code, tune the settings, then launch when everyone is linked.' : 'Waiting for the host to launch the mission. Mark yourself ready and use crew comms to plan your route.';
  }
  const hint = $('room-host-hint');
  if (hint) {
    if (room.status === 'playing') hint.textContent = 'Settings and roster changes unlock when the mission ends.';
    else {
      const autoNote = (room.status === 'lobby' && room.autoStart) ? ' Auto-start is ON: when every pilot is ready, the mission launches.' : (room.status === 'finished' && room.autoRematch) ? ' Auto-rematch is ON: when every pilot is ready, the next sortie starts.' : '';
      hint.textContent = (room.isHost ? 'You have launch authority.' : 'Only the host can launch.') + autoNote;
    }
  }

  // crew list
  const list = $('crew-list'); list.replaceChildren();
  $('crew-count').textContent = `${room.members.length} / ${room.maxPlayers}`;
  for (const m of room.members) {
    const tm = m.team === 1 ? 1 : 0;
    const color = room.mode === 'team' ? TEAM_COLORS[tm] : PLAYER_COLORS[m.index % PLAYER_COLORS.length];
    const online = crewIsOnline(m);
    const row = el('div', `crew-row${m.self ? ' self' : ''}${online ? '' : ' offline'}`);
    row.dataset.name = m.callsign; row.dataset.self = m.self ? '1' : '0';
    row.style.setProperty('--c', color);
    const dot = el('span', 'crew-dot');
    const identity = el('div', 'crew-identity');
    const nm = el('b', '', m.callsign + (m.self ? ' (YOU)' : ''));
    const subText = `PILOT ${pad2(m.index + 1)}${m.host ? ' · ROOM HOST' : ''}${room.mode === 'team' ? ' · ' + (TEAM_NAMES[tm] || '') : ''}`;
    const sub = el('span', '', subText);
    identity.append(nm, sub);
    const badges = el('div', 'crew-badges');
    if (m.host) badges.append(el('span', 'chip chip-host', 'HOST'));
    if (m.self) badges.append(el('span', 'chip chip-you', 'YOU'));
    if (room.mode === 'team') {
      if (m.self && clickable) {
        const tb = el('button', `crew-team-btn crew-team${tm}`, `${TEAM_SHORT[tm] || 'TEAM'} — SWITCH`);
        tb.type = 'button'; tb.title = 'Switch squad'; tb.addEventListener('click', () => switchTeam(1 - tm));
        badges.append(tb);
      } else badges.append(el('span', `crew-team-btn crew-team${tm}`, TEAM_SHORT[tm] || 'TEAM'));
    }
    if (m.ready) badges.append(el('span', 'chip chip-ready', 'READY'));
    if (room.isHost && !m.self && clickable) {
      const kb = el('button', 'crew-kick-btn', 'KICK'); kb.type = 'button'; kb.title = `Remove ${m.callsign}`;
      kb.addEventListener('click', () => kickMember(m.callsign, m.index)); badges.append(kb);
    } else if (!room.isHost && !m.self && !m.host && clickable) {
      const vb = el('button', 'crew-kick-btn', 'VOTE KICK'); vb.type = 'button'; vb.title = `Vote to remove ${m.callsign}`;
      vb.addEventListener('click', () => voteKickMember(m.callsign, m.index)); badges.append(vb);
    }
    if (!m.self) {
      const mb = el('button', 'crew-safe-btn', isNameMuted(m.callsign) ? 'UNMUTE' : 'MUTE'); mb.type = 'button'; mb.title = 'Mute this pilot on your screen';
      mb.addEventListener('click', () => toggleMuteName(m.callsign)); badges.append(mb);
      const rb = el('button', 'crew-safe-btn', 'REPORT'); rb.type = 'button'; rb.title = `Report ${m.callsign}`;
      rb.addEventListener('click', () => reportPlayer(m.callsign)); badges.append(rb);
      const isBlocked = isNameBlocked(m.callsign);
      const bb = el('button', 'crew-safe-btn', isBlocked ? 'BLOCKED' : 'BLOCK'); bb.type = 'button'; bb.disabled = isBlocked; bb.title = `Block ${m.callsign} on your account`;
      bb.addEventListener('click', () => blockMember(m.callsign, m.index)); badges.append(bb);
    }
    badges.append(el('span', 'crew-state', online ? 'LINKED' : 'AWAY'));
    row.append(dot, identity, badges); list.append(row);
  }
  $('room-brief-crew').textContent = `${room.members.length} / ${room.maxPlayers} pilots`;
  populateRoomSettings(room);
  renderRoomResults();
  renderVoice();
}

// ---------------------------------------------------------------------------
// Leaving / cleanup
// ---------------------------------------------------------------------------
async function leaveRoom() {
  const code = state.room?.code;
  // Leave locally first so room broadcasts triggered by our own departure are ignored.
  cleanupLocal();
  if (code) {
    try { await api.leaveRoom(code); } catch { /* ignore: stale membership is cleaned up on the next join */ }
    if (state.screen === 'home' && state.user) refreshHome();
  }
}

function closeResultsToRoom() {
  if (!state.room || state.offline || state.practice) { cleanupLocal(); return; }
  closeResultsOverlay(); hidePause();
  state.resultsOpen = false;
  game.leaveSession();
  showScreen('room');
  renderRoom();
  refreshRoomSilent(true).then(() => { if (state.screen === 'room') renderRoom(); });
}

function cleanupLocal() {
  stopPing();
  stopVoice();
  if (state.socket) { try { state.socket.close(); } catch { /* ignore */ } state.socket = null; }
  state.connectionId = null; state.socketStatus = 'idle'; state.presenceMembers = [];
  closeResultsOverlay(); hidePause(); closeGameChat(false); closeReplay();
  state.room = null; state.results = null; state.resultsOpen = false; state.inGameChat = false;
  state.practice = false; state.offline = false; state.daily = null; state.challengeRun = null; state.team = 0; state.rebindAction = null; state.invited.clear(); state.expedition = null;
  state.tutorial?.stop();
  state.confirmSent.clear(); state.finishSent.clear(); state.replaySent.clear();
  state.spectating = false;
  game.leaveSession();
  try { history.replaceState(null, '', location.pathname); } catch { /* ignore */ }
  showScreen('home');
  if (state.user) refreshHome();
  else showHero();
}

// ---------------------------------------------------------------------------
// Practice range, UI event wiring
// ---------------------------------------------------------------------------
function startPractice(withTutorial = false) {
  if (!state.user) { openSoloMenu(); return; }
  closeResultsOverlay(); hidePause(); closeGameChat(false); state.inGameChat = false; state.results = null;
  stopPing();
  stopVoice();
  if (state.socket) { try { state.socket.close(); } catch { /* ignore */ } state.socket = null; }
  state.socketStatus = 'idle'; state.presenceMembers = [];
  state.room = null; state.practice = true; state.offline = false; state.daily = null; state.challengeRun = null; closeReplay(); state.team = 0; state.joinOrder = 0; state.expedition = null;
  state.color = PLAYER_COLORS[0];
  const callsign = currentCallsign(); setCallsign(callsign);
  syncIdentityToGame();
  showScreen('game');
  game.configureSession({ code: '', pid: state.pid, name: callsign, color: state.color, joinOrder: 0, team: 0, transport: null });
  game.startPractice({ pid: state.pid, name: callsign, color: state.color });
  applyTouchSetting();
  if (withTutorial) setTimeout(() => { if (state.practice && state.screen === 'game') state.tutorial?.start(); }, 250);
  else state.tutorial?.stop();
  try { history.replaceState(null, '', location.pathname); } catch { /* ignore */ }
  setTimeout(tryAutoLock, 140);
}

$('callsign-input')?.addEventListener('input', (e) => { const v = cleanCallsign(e.target.value); state.callsign = v; saveCallsign(v); const un = $('user-name'); if (un && state.user) un.textContent = (v || 'PILOT').toUpperCase(); });
$('create-mode')?.addEventListener('change', () => syncCreateFields(true));
$('practice-btn')?.addEventListener('click', () => startPractice(false));
$('ready-btn')?.addEventListener('click', toggleReady);
$('rs-mode')?.addEventListener('change', (e) => syncModeFields('#room-settings-panel', e.target.value));
$('rs-save')?.addEventListener('click', saveRoomSettings);
$('create-form')?.addEventListener('submit', createRoom);
$('join-form')?.addEventListener('submit', (e) => { e.preventDefault(); joinRoom($('join-code').value); });
$('join-code')?.addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4); });
$('refresh-rooms')?.addEventListener('click', () => { refreshHome(); });
$('find-game-btn')?.addEventListener('click', () => { findGame(); });
$('leave-room-btn')?.addEventListener('click', () => leaveRoom());
$('spectate-exit')?.addEventListener('click', () => leaveSpectate());
$('voice-join-btn')?.addEventListener('click', () => { joinVoice(); });
$('hud-voice-join-btn')?.addEventListener('click', () => { joinVoice(); });
for (const id of ['voice-mute-btn', 'hud-voice-mute-btn']) $(id)?.addEventListener('click', () => { state.voice?.toggleMute(); });
for (const id of ['voice-deafen-btn', 'hud-voice-deafen-btn']) $(id)?.addEventListener('click', () => { state.voice?.toggleDeafen(); });
$('voice-leave-btn')?.addEventListener('click', () => { state.voice?.leave(); renderVoice(); });
$('copy-code-btn')?.addEventListener('click', async () => {
  if (!state.room) return;
  const url = `${location.origin}/?room=${state.room.code}`;
  try { await navigator.clipboard.writeText(url); appToast('Invite link copied. Send it to your crew.', 'good'); $('copy-code-btn').textContent = 'Copied!'; }
  catch { appToast(t('toast.shareLink', { url }), 'info'); $('copy-code-btn').textContent = url; }
  setTimeout(() => { const b = $('copy-code-btn'); if (b) b.textContent = 'Copy invite link'; }, 2600);
});
$('launch-btn')?.addEventListener('click', async () => {
  if (!state.room || state.busy) return;
  state.busy = true; const btn = $('launch-btn'); btn.disabled = true;
  $('room-error')?.classList.add('hidden');
  try {
    const res = await api.startRoom(state.room.code);
    handleStartFromResponse(res);
  } catch (err) { showError(err.message || 'Could not launch the mission.', 'room-error'); }
  finally { state.busy = false; btn.disabled = false; if (state.screen === 'room') renderRoom(); }
});
$('lobby-chat-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('lobby-chat-input'); const text = String(input.value || '').replace(/[<>]/g, '').trim().slice(0, 140);
  if (!text || !state.socket || !state.room) return;
  input.value = '';
  state.socket.broadcast('chat', { i: state.pid, n: state.callsign, c: state.color, t: text });
  addLobbyChat({ n: state.callsign, c: state.color, t: text });
});
$('chat-input')?.addEventListener('keydown', (e) => {
  if (e.code === 'Enter') {
    e.preventDefault(); e.stopPropagation();
    const input = e.target; let text = String(input.value || '').trim(); let channel = 'all';
    if (game.matchMode === 'team' && text) {
      if (/^\/all\s+/i.test(text)) { text = text.replace(/^\/all\s+/i, ''); channel = 'all'; }
      else { text = text.replace(/^\/t(eam)?\s+/i, ''); channel = 'team'; }
    }
    if (text) game.sendChat(text, channel);
    input.value = ''; closeGameChat(true);
  } else if (e.code === 'Escape') {
    e.preventDefault(); e.stopPropagation(); closeGameChat(true);
  }
});
$('chat-input')?.addEventListener('blur', () => { if (state.inGameChat) closeGameChat(false); });
$('resume-btn')?.addEventListener('click', resumeFromPause);
$('pause-leave-btn')?.addEventListener('click', () => {
  // Leaving an expedition mid-mine abandons the cleared stages, so ask first.
  if (state.expedition && state.screen === 'game') {
    if (!window.confirm(t('confirm.abandonExpedition'))) return;
    state.expedition = null;
  }
  if (state.offline || state.practice || state.daily) cleanupLocal(); else leaveRoom();
});
$('results-lobby-btn')?.addEventListener('click', closeResultsToRoom);
$('results-next-btn')?.addEventListener('click', () => {
  const exp = state.expedition;
  if (!exp || !Number.isInteger(exp.pendingNext) || exp.pendingNext <= 0) return;
  const next = exp.pendingNext;
  const carry = exp.carry;
  closeResultsOverlay();
  launchExpeditionStage(next, carry);
});
$('results-leave-btn')?.addEventListener('click', () => leaveRoom());
$('results-card-btn')?.addEventListener('click', async () => {
  const sum = state.results; if (!sum) return;
  const prof = state.offline ? offlineProfile() : state.profile;
  const lvl = state.offline ? xpProgress(prof.xp) : prof;
  const info = {
    pid: state.pid, callsign: state.callsign, level: lvl?.level, title: lvl?.title || '', xpGained: sum.xpGained || 0,
  };
  const ok = await downloadResultCard(sum, info);
  appToast(ok ? 'Result card saved as deep-descent-result.png.' : 'Could not build the result card here.', ok ? 'good' : 'warn');
});
$('mute-btn')?.addEventListener('click', () => { game.updateSettings({ muted: !game.settings.muted }); syncSettingsUI(); });
$('set-sens')?.addEventListener('input', (e) => { game.updateSettings({ sensitivity: Number(e.target.value) }); syncSettingsUI(); });
$('set-vol')?.addEventListener('input', (e) => { game.updateSettings({ volume: Number(e.target.value) }); syncSettingsUI(); });
$('set-music')?.addEventListener('input', (e) => { game.updateSettings({ musicVolume: Number(e.target.value) }); syncSettingsUI(); });
$('set-invert')?.addEventListener('change', (e) => { game.updateSettings({ invertY: e.target.checked }); syncSettingsUI(); });
$('set-mute')?.addEventListener('change', (e) => { game.updateSettings({ muted: e.target.checked }); syncSettingsUI(); });
$('set-fov')?.addEventListener('input', (e) => { game.updateSettings({ fov: Number(e.target.value) }); syncSettingsUI(); });
$('set-assist')?.addEventListener('change', (e) => { game.updateSettings({ flightAssist: e.target.checked }); syncSettingsUI(); });
$('set-hudscale')?.addEventListener('input', (e) => { game.updateSettings({ hudScale: Number(e.target.value) }); syncSettingsUI(); });
$('set-palette')?.addEventListener('change', (e) => { game.updateSettings({ palette: e.target.value }); syncSettingsUI(); });
$('set-renderscale')?.addEventListener('input', (e) => { game.updateSettings({ renderScale: Number(e.target.value) }); syncSettingsUI(); });
$('set-bloom')?.addEventListener('change', (e) => { game.updateSettings({ bloom: e.target.checked }); syncSettingsUI(); });
$('set-effects')?.addEventListener('change', (e) => { game.updateSettings({ effectsQuality: e.target.value === 'low' ? 'low' : 'high' }); syncSettingsUI(); });
$('set-touch')?.addEventListener('change', (e) => { game.updateSettings({ touchMode: e.target.value }); syncSettingsUI(); applyTouchSetting(); });
$('set-alerts')?.addEventListener('change', (e) => { game.updateSettings({ visualAlerts: e.target.checked }); syncSettingsUI(); });
$('set-autoquality')?.addEventListener('change', (e) => {
  game.updateSettings({ autoQuality: e.target.checked }); syncSettingsUI();
  appToast(e.target.checked ? 'Auto performance on: quality drops if the frame rate falls.' : 'Auto performance off: saved graphics settings apply.', 'info');
});
$('perf-mode-btn')?.addEventListener('click', () => {
  game.updateSettings({ renderScale: 0.65, bloom: false, effectsQuality: 'low', visualAlerts: game.settings.visualAlerts });
  syncSettingsUI(); appToast('Performance mode on: 65% render scale, no bloom, lighter effects.', 'info');
});
$('quality-mode-btn')?.addEventListener('click', () => {
  game.updateSettings({ renderScale: 1, bloom: true, effectsQuality: 'high' });
  syncSettingsUI(); appToast('Quality mode restored: full render scale, bloom on, full effects.', 'good');
});

$('tutorial-btn')?.addEventListener('click', () => startPractice(true));
$('onboard-hint')?.addEventListener('click', () => startPractice(true));
$('pilot-bay-btn')?.addEventListener('click', async () => {
  if (!state.profile) {
    try {
      const me = await api.me();
      if (me?.profile) { state.profile = me.profile; syncIdentityToGame(); renderProfile(); }
    } catch { /* the profile stays locked until the next refresh */ }
  }
  if (!state.profile) { appToast('Profile is still loading. Try again in a moment.', 'info'); return; }
  renderPilotBay(); $('pilot-overlay')?.classList.remove('hidden');
});
$('pilot-close-btn')?.addEventListener('click', () => $('pilot-overlay')?.classList.add('hidden'));
$('hero-offline-btn')?.addEventListener('click', () => openSoloMenu());
$('hero-play-btn')?.addEventListener('click', () => playNow());
$('home-offline-btn')?.addEventListener('click', () => openSoloMenu());
$('offline-import-btn')?.addEventListener('click', () => { importOfflineProgress(); });
$('offline-dismiss-btn')?.addEventListener('click', () => {
  try { if (state.user) sessionStorage.setItem('dd_offline_import_dismissed', state.user.sub); } catch { /* ignore */ }
  refreshOfflineImport();
});
$('solo-back-btn')?.addEventListener('click', () => { if (state.user) { showScreen('home'); refreshHome(); } else showHero(); });
$('solo-start-btn')?.addEventListener('click', () => startOfflineGame());
$('solo-mode')?.addEventListener('change', syncSoloFields);
$('invite-friends-btn')?.addEventListener('click', () => openInviteModal());
$('invite-close-btn')?.addEventListener('click', () => $('invite-overlay')?.classList.add('hidden'));
$('friend-code-btn')?.addEventListener('click', async () => {
  const code = state.social?.friendCode; if (!code) return;
  try { await navigator.clipboard.writeText(code); appToast('Friend code copied.', 'good'); }
  catch { appToast(t('toast.friendCode', { code }), 'info'); }
});
$('friend-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('friend-code-input'); const code = normalizeFriendCode(input?.value || '');
  $('social-error')?.classList.add('hidden');
  if (!code) { showError('Enter a 6 character friend code.', 'social-error'); return; }
  try { await api.sendFriendRequest({ code }); if (input) input.value = ''; appToast('Friend request sent.', 'good'); refreshHome(); }
  catch (err) { showError(err.message || 'Could not send the request.', 'social-error'); }
});
$('rec-map')?.addEventListener('change', (e) => { state.recordFilter.map = e.target.value || ''; refreshHome(); });
$('rec-mode')?.addEventListener('change', (e) => { state.recordFilter.mode = e.target.value || ''; refreshHome(); });
$('rec-season')?.addEventListener('change', (e) => { state.recordFilter.season = e.target.value || ''; refreshHome(); });
$('daily-play-btn')?.addEventListener('click', () => startDailyRun());
$('pilot-record-btn')?.addEventListener('click', () => openPilotRecord());
$('record-close-btn')?.addEventListener('click', () => { state.recordOpen = false; $('record-overlay')?.classList.add('hidden'); });
$('queue-cancel-btn')?.addEventListener('click', () => { stopQueuePolling(true); appToast('Stopped searching for a crew.', 'info'); });

// Party, weekly seed, share-a-seed, sharing, replays, reports, push, a11y and language.
initPush({ toast: appToast });
for (const sel of document.querySelectorAll('[data-lang-select]')) {
  sel.addEventListener('change', (e) => { setLang(e.target.value); applyLanguage(e.target.value); });
}
$('coop-tutorial-btn')?.addEventListener('click', () => startCoopTutorial());
$('party-create-btn')?.addEventListener('click', async () => {
  if (state.busy || !state.user) return;
  state.busy = true;
  try {
    const res = await api.partyCreate();
    applyParty(res?.party || null);
    if (res?.party?.code) appToast(t('toast.partyCreated', { code: res.party.code }), 'good');
  } catch (err) { showError(err.message || t('app.error.generic'), 'app-error'); }
  finally { state.busy = false; }
});
async function joinPartyFromInput() {
  if (state.busy || !state.user) return;
  const input = $('party-code-input');
  const code = String(input?.value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (code.length !== 6) { showError(t('app.error.generic'), 'app-error'); return; }
  state.busy = true;
  try {
    const res = await api.partyJoin(code);
    applyParty(res?.party || null);
    if (input) input.value = '';
    if (res?.party?.code) appToast(t('toast.partyJoined', { code: res.party.code }), 'good');
  } catch (err) { showError(err.message || t('app.error.generic'), 'app-error'); }
  finally { state.busy = false; }
}
$('party-join-btn')?.addEventListener('click', () => { joinPartyFromInput(); });
$('party-code-input')?.addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); });
$('party-code-input')?.addEventListener('keydown', (e) => { if (e.code === 'Enter') { e.preventDefault(); joinPartyFromInput(); } });
$('party-leave-btn')?.addEventListener('click', async () => {
  try { await api.partyLeave(); applyParty(null); appToast(t('toast.partyLeft'), 'info'); }
  catch (err) { showError(err.message || t('app.error.generic'), 'app-error'); }
});
$('party-queue-btn')?.addEventListener('click', async () => {
  if (state.busy || !state.party) return;
  state.busy = true;
  try {
    const res = await api.partyQueue();
    const code = res?.room?.code;
    state.busy = false;
    if (code) { appToast(t('toast.partyQueued', { code }), 'good'); state.partyEnteredRoom = ''; await enterPartyRoom(code); }
  } catch (err) { state.busy = false; showError(err.message || t('app.error.generic'), 'app-error'); }
});
$('weekly-play-btn')?.addEventListener('click', () => { launchChallengeRun('weekly'); });
$('seed-create-btn')?.addEventListener('click', () => { createSeedChallenge(); });
$('seed-open-btn')?.addEventListener('click', () => { openSeed($('seed-code-input')?.value); });
$('seed-code-input')?.addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); });
$('seed-code-input')?.addEventListener('keydown', (e) => { if (e.code === 'Enter') { e.preventDefault(); openSeed(e.target.value); } });
$('seed-close-btn')?.addEventListener('click', () => { state.seedActive = null; setSeedStatus(''); renderSeed(); });
$('seed-play-btn')?.addEventListener('click', () => { if (state.seedActive?.code) launchChallengeRun('seed', state.seedActive.code); });
$('chaos-play-btn')?.addEventListener('click', () => {
  const c = chaosConfig(Date.now());
  launchOfflineQuick({
    mode: 'anarchy', mapId: c.mapId, difficulty: c.difficulty, bots: c.bots, killLimit: c.killLimit, roundMinutes: c.roundMinutes,
    modifier: c.modifier, seed: c.seed, bannerTitle: 'CHAOS RULE OF THE WEEK',
    bannerSub: `${String(c.name || '').toUpperCase()} // ${mapName(c.mapId).toUpperCase()} // ${String(MODIFIERS[c.modifier]?.short || c.modifier).toUpperCase()}`,
  });
});
const launchQuickAnarchy = () => launchOfflineQuick({ mode: 'anarchy', mapId: 'arena', difficulty: 'pilot', bots: 5, killLimit: 15, roundMinutes: 6, modifier: 'none', bannerTitle: 'ANARCHY — 5 BOT PILOTS', bannerSub: 'FOUNDRY RING // FIRST TO 15 KILLS' });
$('quick-anarchy-btn')?.addEventListener('click', launchQuickAnarchy);
$('hero-anarchy-btn')?.addEventListener('click', launchQuickAnarchy);
$('clip-btn')?.addEventListener('click', () => { triggerClip(); });
$('results-clip-btn')?.addEventListener('click', () => { triggerClip(); });
$('results-share-btn')?.addEventListener('click', () => { shareCurrentResult(); });
$('results-share-copy')?.addEventListener('click', () => { copyShareLink(); });
$('results-replay-btn')?.addEventListener('click', () => { const sum = state.results; watchReplay(state.room?.code, sum?.matchId || state.room?.matchId); });
$('room-results-replay-btn')?.addEventListener('click', () => { watchReplay(state.room?.code, state.results?.matchId || state.room?.matchId); });
$('my-reports-btn')?.addEventListener('click', () => { loadMyReports(); });
$('set-textsize')?.addEventListener('change', (e) => { game.updateSettings({ textSize: e.target.value === 'large' ? 'large' : 'normal' }); syncSettingsUI(); });
$('set-shake')?.addEventListener('change', (e) => { game.updateSettings({ screenShake: e.target.checked }); syncSettingsUI(); });
window.addEventListener('gamepadconnected', updateGamepadStatus);
window.addEventListener('gamepaddisconnected', updateGamepadStatus);
setInterval(updateGamepadStatus, 1000);

window.addEventListener('keydown', (e) => {
  if (!state.rebindAction) return;
  e.preventDefault(); e.stopPropagation();
  const action = state.rebindAction;
  if (e.code === 'Escape' || e.code === 'Esc') { state.rebindAction = null; renderKeybinds(); return; }
  if (!isKeyCode(e.code)) return;
  const kb = { ...(game.settings.keybinds || DEFAULT_KEYBINDS) };
  const old = kb[action];
  for (const id of Object.keys(kb)) if (id !== action && kb[id] === e.code) kb[id] = old;
  kb[action] = e.code;
  state.rebindAction = null;
  game.updateSettings({ keybinds: kb });
  renderKeybinds(); syncSettingsUI();
  appToast(t('toast.keyBound', { action: KEY_ACTIONS.find((a) => a.id === action)?.label || action, key: keyLabel(e.code) }), 'good');
}, true);

window.addEventListener('keydown', (e) => {
  if (state.rebindAction) return;
  const t = e.target; const tag = (t?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || t?.isContentEditable) return;
  if (state.spectating) {
    if (e.code === 'Escape') { e.preventDefault(); leaveSpectate(); }
    return;
  }
  if (e.code === 'KeyN' && state.voice?.joined && (state.screen === 'room' || state.screen === 'game') && state.room && !state.offline && !state.practice && !state.inGameChat && !e.ctrlKey && !e.metaKey && !e.altKey && game.upgradeOpen !== true) {
    e.preventDefault();
    state.voice.toggleMute();
    return;
  }
  if (e.code === 'KeyK' && state.screen === 'game' && !e.ctrlKey && !e.metaKey && !e.altKey && !state.inGameChat && game.upgradeOpen !== true) {
    e.preventDefault();
    triggerClip();
    return;
  }
  if (e.code === 'Escape' && state.screen === 'game' && !game.ended && !state.resultsOpen) {
    if (state.pauseOpen) resumeFromPause(); else if (!state.inGameChat) showPause();
  }
});

// The landing trailer has its own sound. While it plays, keep the game music bus silent.
(() => {
  const trailer = $('trailer-video');
  if (!trailer) return;
  const syncTrailerAudio = () => game.audio.setMusicPaused(!trailer.paused && !trailer.ended);
  for (const name of ['play', 'playing', 'pause', 'ended']) trailer.addEventListener(name, syncTrailerAudio);
  syncTrailerAudio();
})();
document.addEventListener('pointerdown', (e) => {
  // Clicks on the trailer controls must not start the music; the trailer plays its own audio.
  if (e.target && typeof e.target.closest === 'function' && e.target.closest('#trailer-video')) return;
  game.audio.init();
}, { once: false, passive: true });
window.addEventListener('focus', () => { if (state.screen === 'room' && state.room) refreshRoomSilent(true).then(() => { if (state.screen === 'room') renderRoom(); }); });

// ---------------------------------------------------------------------------
// Installable app (PWA): service worker + install prompt
// ---------------------------------------------------------------------------
let installPrompt = null;
function syncInstallButtons() {
  document.querySelectorAll('.install-app-btn').forEach((b) => b.classList.toggle('hidden', !installPrompt || state.portal));
}
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; syncInstallButtons(); });
window.addEventListener('appinstalled', () => { installPrompt = null; syncInstallButtons(); appToast('Deep Descent installed as an app.', 'good'); });
for (const btn of document.querySelectorAll('.install-app-btn')) {
  btn.addEventListener('click', async () => {
    if (!installPrompt) return;
    trackEvent('install_click').catch(() => {});
    const prompt = installPrompt; installPrompt = null;
    try { await prompt.prompt(); await prompt.userChoice.catch(() => null); } catch { /* ignore */ }
    syncInstallButtons();
  });
}
if ('serviceWorker' in navigator && location.protocol !== 'file:' && !OFFLINE_SHELL) {
  const register = () => {
    if (PORTAL_MODE) return;
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((err) => console.warn('service worker failed', err));
  };
  if (document.readyState === 'complete') register(); else window.addEventListener('load', register, { once: true });
}

applyLanguage(getLang());
boot().catch((err) => {
  console.error('boot failed', err);
  $('loading-overlay')?.classList.add('hidden');
  showHero();
});
