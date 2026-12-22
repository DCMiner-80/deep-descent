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
import { MODES, DIFFICULTIES, PLAYER_COLORS, KILL_LIMIT, cleanCallsign, cleanRoomName } from '../shared/config.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const pad2 = (n) => String(n).padStart(2, '0');
const fmtTime = (sec) => { const s = Math.max(0, Math.floor(sec || 0)); return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`; };

const state = {
  user: null, pid: '', callsign: 'Pilot', joinOrder: 0, color: PLAYER_COLORS[0],
  room: null, rooms: [], stats: null, socket: null, socketCode: '', socketStatus: 'idle',
  connectionId: null, presenceMembers: [], screen: 'loading', results: null, resultsOpen: false,
  pauseOpen: false, inGameChat: false, finishSent: new Set(), homeTimer: null, pingTimer: null,
  busy: false, returnRoom: '', homeLoading: false, lastRoomRefresh: 0, ignoreLockFailureUntil: 0,
};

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
  const screens = { hero: 'hero-overlay', home: 'home-overlay', room: 'room-overlay', game: 'hud' };
  for (const [key, id] of Object.entries(screens)) $(id)?.classList.toggle('hidden', key !== name);
  if (name !== 'game') {
    $('chat-bar')?.classList.add('hidden');
    $('pause-overlay')?.classList.add('hidden');
    state.pauseOpen = false; state.inGameChat = false;
    if (name !== 'home') stopHomeRefresh();
  }
}

// ---------------------------------------------------------------------------
// Game construction and transport callbacks
// ---------------------------------------------------------------------------
const transport = {
  broadcast(event, data) { return state.socket ? state.socket.broadcast(event, data) : false; },
};

const game = new Game($('gl'), {
  transport,
  onFatal: (msg) => { $('loading-overlay')?.classList.add('hidden'); $('fatal-overlay')?.classList.remove('hidden'); const t = $('fatal-text'); if (t && msg) t.textContent = msg; },
  onEnterGame: () => { showScreen('game'); hidePause(); closeResultsOverlay(); },
  onMissionEnd: (summary) => handleMissionEnd(summary),
  onLockChange: (locked) => handleLockChange(locked),
  onRequestChat: () => openGameChat(),
  onRequestUnlock: () => { hidePause(); closeGameChat(false); state.inGameChat = false; game.setChatOpen(false); game.releaseLock(); },
  onRequestPresence: () => sendPresence(),
});
window.__deepDescent = game;
window.__ddApp = state;

// ---------------------------------------------------------------------------
// Presence + realtime helpers
// ---------------------------------------------------------------------------
function sendPresence() {
  if (!state.socket || !state.room) return;
  state.socket.sendPresence({ i: state.pid, n: state.callsign, c: state.color, j: state.joinOrder });
}

function updateSocketUI() {
  const txt = $('room-socket-text'); const pill = $('room-link-pill');
  if (txt) txt.textContent = state.socketStatus === 'connected' ? 'CREW LINK ONLINE' : state.socketStatus === 'connecting' ? 'LINKING' : state.socketStatus === 'unauthorized' ? 'SESSION EXPIRED' : 'RECONNECTING';
  if (pill) pill.classList.toggle('bad', state.socketStatus !== 'connected' && state.socketStatus !== 'idle');
}

function handleSocketStatus(status) {
  state.socketStatus = status;
  updateSocketUI();
  if (status === 'disconnected') {
    if (state.screen === 'game') game.onSocketDisconnected();
  } else if (status === 'connected') {
    sendPresence();
  } else if (status === 'unauthorized') {
    appToast('Your session expired. Sign in again.', 'error');
    leaveRoom(true);
  }
}

function handleSocketMessage(msg) {
  if (!msg || !msg.type) return;
  if (msg.type === 'ready') {
    state.connectionId = msg.connectionId;
    sendPresence();
    if (state.screen === 'game' && state.room && game.screenMode === 'match') game.onSocketReady(msg.connectionId);
    return;
  }
  if (msg.type === 'presence') { handlePresence(msg.members || []); return; }
  if (msg.type === 'broadcast') { handleBroadcast(msg); return; }
}

function handlePresence(members) {
  state.presenceMembers = members;
  if (state.screen === 'game' && game.screenMode === 'match') game.onPresence(members);
  if (state.room) updateCrewOnline(members);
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
  if (state.socket) { try { state.socket.close(); } catch { /* ignore */ } state.socket = null; }
  state.connectionId = null; state.presenceMembers = []; state.socketStatus = 'connecting'; updateSocketUI();
  const sock = new RoomSocket({ code, onStatus: handleSocketStatus, onMessage: handleSocketMessage });
  state.socket = sock; state.socketCode = code;
  sock.connect();
}

function handleBroadcast(msg) {
  const { event, data } = msg;
  const own = !!(msg.connectionId && state.connectionId && msg.connectionId === state.connectionId);
  if (event === 'room') { handleServerRoomEvent(data); return; }
  if (event === 'chat') {
    if (!data || data.i === state.pid || own) return;
    if (state.screen === 'game' && game.screenMode === 'match') game.addChat(data);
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
  const empty = log.querySelector('.chat-empty'); if (empty) empty.remove();
  const row = el('div', 'lobby-chat-line');
  const nm = el('span', 'chat-name', `${String(data.n || 'PILOT').slice(0, 16)}:`);
  nm.style.color = /^#[0-9a-fA-F]{6}$/.test(data.c || '') ? data.c : '#7fe6ff';
  const tx = el('span', 'chat-text', String(data.t || '').replace(/[<>]/g, '').slice(0, 160));
  row.append(nm, tx); log.append(row);
  while (log.children.length > 60) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}

// ---------------------------------------------------------------------------
// Session start / auth screens
// ---------------------------------------------------------------------------
async function boot() {
  state.pid = getPid();
  const params = new URLSearchParams(location.search);
  const q = (params.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  if (q.length === 4) state.returnRoom = q;
  if (params.get('dev')) sessionStorage.setItem('dd_dev_user', params.get('dev'));

  let session = null;
  try { session = await api.session(); } catch (err) { console.warn('session check failed', err); }
  state.user = session?.user || null;
  $('loading-overlay')?.classList.add('hidden');

  if (!state.user) {
    const back = '/' + (state.returnRoom ? `?room=${state.returnRoom}` : '');
    const link = $('signin-btn');
    if (link) link.href = `/auth/freebuff/signin?returnTo=${encodeURIComponent(back)}`;
    showScreen('hero');
    return;
  }

  setCallsign(savedCallsign() || cleanCallsign(state.user.name) || 'Pilot');
  $('user-name').textContent = (state.callsign || 'PILOT').toUpperCase();
  showScreen('home');
  syncSettingsUI();
  startHomeRefresh();
  refreshHome();
  if (state.returnRoom) {
    const code = state.returnRoom; state.returnRoom = '';
    joinRoom(code);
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

async function refreshHome() {
  if (state.homeLoading) return;
  state.homeLoading = true;
  const [roomsRes, meRes] = await Promise.allSettled([api.listRooms(), api.me()]);
  state.homeLoading = false;
  if (state.screen !== 'home' && !state.room) { /* still fill data if user arrives shortly */ }
  if (roomsRes.status === 'fulfilled') { state.rooms = roomsRes.value.rooms || []; renderRoomList(); }
  else if (roomsRes.reason?.status === 401) { location.reload(); return; }
  else { renderRoomList(roomsRes.reason?.message || 'Could not load open mines.'); }
  if (meRes.status === 'fulfilled') {
    state.stats = meRes.value.stats || null;
    const s = state.stats || {};
    $('stat-missions').textContent = String(s.missions || 0);
    $('stat-escapes').textContent = String(s.escapes || 0);
    $('stat-best').textContent = String(s.best_score || 0);
    $('stat-kills').textContent = String(s.kills || 0);
  }
}

function renderRoomList(errorMsg = '') {
  const root = $('room-list');
  if (!root) return;
  root.replaceChildren();
  if (errorMsg) { root.append(el('div', 'empty-state', errorMsg)); return; }
  if (!state.rooms.length) {
    const box = el('div', 'empty-state');
    box.append(el('b', '', 'No open mines right now.'), el('span', '', 'Create one and share the 4-letter code with your crew.'));
    root.append(box); return;
  }
  for (const r of state.rooms) {
    const mode = MODES[r.mode] || MODES.coop; const diff = DIFFICULTIES[r.difficulty] || DIFFICULTIES.pilot;
    const card = el('div', 'room-card');
    const left = el('div', 'room-card-main');
    const code = el('span', 'room-card-code', r.code);
    const info = el('div', 'room-card-info');
    const title = el('div', 'room-card-title'); title.append(el('b', '', r.name), el('span', `chip chip-${r.mode}`, mode.name), el('span', `chip chip-status chip-${r.status}`, r.status === 'playing' ? 'IN MISSION' : 'LOBBY'));
    const meta = el('div', 'room-card-meta', `${diff.name} · ${r.members}/${r.maxPlayers} pilots · host ${r.host}`);
    info.append(title, meta); left.append(code, info);
    const btn = el('button', 'btn btn-secondary btn-sm', r.mine ? 'REJOIN' : 'JOIN');
    btn.type = 'button';
    btn.addEventListener('click', () => joinRoom(r.code));
    card.append(left, btn); root.append(card);
  }
}

function showHero() {
  const back = '/' + (state.returnRoom ? `?room=${state.returnRoom}` : '');
  const link = $('signin-btn'); if (link) link.href = `/auth/freebuff/signin?returnTo=${encodeURIComponent(back)}`;
  showScreen('hero');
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
  const mode = $('create-mode').value === 'anarchy' ? 'anarchy' : 'coop';
  const difficulty = DIFFICULTIES[$('create-diff').value] ? $('create-diff').value : 'pilot';
  const maxPlayers = Math.max(1, Math.min(8, Math.floor(Number($('create-max').value) || 8)));
  const btn = $('create-btn');
  state.busy = true; btn.disabled = true; btn.classList.add('loading');
  $('app-error')?.classList.add('hidden');
  try {
    const res = await api.createRoom({ name, mode, difficulty, maxPlayers, callsign });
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

async function enterRoom(autoStart) {
  const room = state.room; if (!room) return;
  state.results = null; state.resultsOpen = false;
  const self = room.members.find((m) => m.self);
  state.joinOrder = self ? self.index : 0;
  state.color = PLAYER_COLORS[state.joinOrder % PLAYER_COLORS.length];
  $('lobby-chat-log').replaceChildren(el('div', 'chat-empty', 'Crew comms are live. Say hello and plan your route.'));
  showScreen('room');
  renderRoom();
  connectSocket(room.code);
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
    if (updateIdentity) {
      const self = state.room.members.find((m) => m.self);
      const j = self ? self.index : state.joinOrder;
      if (j !== state.joinOrder || self) {
        state.joinOrder = j; state.color = PLAYER_COLORS[j % PLAYER_COLORS.length];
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
    startMatch({ matchId: data.matchId, seed: data.seed, mode: data.mode || state.room.mode, difficulty: data.difficulty || state.room.difficulty });
  } else if (data.type === 'finished') {
    state.room.status = 'finished';
    const summary = data.summary;
    if (summary) {
      if (state.screen === 'game' && game.screenMode === 'match') {
        if (state.resultsOpen) { updateResults(summary); }
        else if (!game.ended) {
          const actor = summary.outcome === 'anarchy' ? (summary.winner || '') : (summary.escapedPid || summary.detail || '');
          game.endMatchLocal(summary.outcome, summary.detail || 'MELTDOWN', actor);
          updateResults(summary);
        } else updateResults(summary);
      } else {
        state.results = summary;
        if (state.screen === 'room') { renderRoom(); }
      }
    }
  } else if (data.type === 'deleted') {
    appToast('The room closed.', 'warn');
    cleanupLocal();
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
  hidePause(); closeResultsOverlay(); closeGameChat(false); state.inGameChat = false; state.results = null;
  state.finishSent.delete(info.matchId);
  const self = state.room.members.find((m) => m.self);
  if (self) { state.joinOrder = self.index; state.color = PLAYER_COLORS[state.joinOrder % PLAYER_COLORS.length]; }
  state.room.status = 'playing'; state.room.matchId = info.matchId; state.room.seed = info.seed;
  state.room.mode = info.mode; state.room.difficulty = info.difficulty;
  sendPresence();
  game.configureSession({ code: state.room.code, pid: state.pid, name: state.callsign, color: state.color, joinOrder: state.joinOrder, transport });
  game.beginMatch(info);
  setTimeout(tryAutoLock, 140);
}

// Capture the mouse when the browser allows it; if it refuses, leave the click-to-capture
// prompt and lock prompt in place instead of opening the pause menu.
function tryAutoLock() {
  if (state.screen !== 'game' || !game.matchActive || game.ended || state.inGameChat || state.resultsOpen) return;
  state.ignoreLockFailureUntil = performance.now() + 1200;
  game.requestLock();
}

function startInProgress(room) {
  if (!room) return;
  closeResultsOverlay(); hidePause(); state.inGameChat = false; state.results = null;
  const self = room.members.find((m) => m.self);
  state.joinOrder = self ? self.index : state.joinOrder;
  state.color = PLAYER_COLORS[state.joinOrder % PLAYER_COLORS.length];
  game.configureSession({ code: room.code, pid: state.pid, name: state.callsign, color: state.color, joinOrder: state.joinOrder, transport });
  game.joinInProgress({ matchId: room.matchId, seed: room.seed, mode: room.mode, difficulty: room.difficulty });
}

function openGameChat() {
  if (state.screen !== 'game' || game.ended || state.resultsOpen) return;
  hidePause(); state.inGameChat = true;
  game.setChatOpen(true);
  const bar = $('chat-bar'), input = $('chat-input');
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
  if (locked) { state.ignoreLockFailureUntil = 0; hidePause(); return; }
  if (performance.now() < state.ignoreLockFailureUntil) return;
  if (state.screen === 'game' && game.matchActive && !game.ended && !state.inGameChat && !state.resultsOpen) showPause();
}

function showPause() {
  if (state.resultsOpen) return;
  state.pauseOpen = true; syncSettingsUI();
  $('pause-overlay')?.classList.remove('hidden');
  $('pause-title').textContent = 'MOUSE RELEASED';
  $('pause-sub').textContent = 'The mission continues while this menu is open. Re-engage to get back in the fight.';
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
  const sens = $('set-sens'), vol = $('set-vol'), inv = $('set-invert'), mute = $('set-mute');
  if (sens) sens.value = String(s.sensitivity);
  if (vol) vol.value = String(s.volume);
  if (inv) inv.checked = !!s.invertY;
  if (mute) mute.checked = !!s.muted;
  if ($('set-sens-val')) $('set-sens-val').textContent = Number(s.sensitivity).toFixed(2);
  if ($('set-vol-val')) $('set-vol-val').textContent = String(Math.round(s.volume * 100));
  if ($('mute-btn')) $('mute-btn').textContent = s.muted ? 'SOUND OFF' : 'SOUND ON';
}

// ---------------------------------------------------------------------------
// Results and room-lobby UI
// ---------------------------------------------------------------------------
function sortedPlayers(summary) {
  const players = Array.isArray(summary?.players) ? [...summary.players] : [];
  if (summary?.mode === 'anarchy') players.sort((a, b) => (b.kills - a.kills) || (a.deaths - b.deaths) || (b.score - a.score));
  else players.sort((a, b) => (b.score - a.score) || (a.deaths - b.deaths) || String(a.callsign).localeCompare(String(b.callsign)));
  return players;
}

function outcomeText(summary) {
  const players = sortedPlayers(summary);
  const nameOfPid = (pid) => players.find((p) => p.pid === pid)?.callsign || 'A pilot';
  const escaped = players.find((p) => p.escaped || (p.pid && (p.pid === summary.escapedPid || p.pid === summary.detail)));
  if (summary.outcome === 'complete') return { title: 'MISSION COMPLETE', kicker: 'AFTER ACTION REPORT // ESCAPED', sub: `Reactor destroyed. ${escaped?.callsign || nameOfPid(summary.escapedPid || summary.detail)} cleared the exit pad before meltdown.`, cls: 'good' };
  if (summary.outcome === 'failed') return { title: 'MISSION FAILED', kicker: 'AFTER ACTION REPORT // MELTDOWN', sub: 'The reactor went critical before anyone reached the Landing Bay. The mine is lost.', cls: 'bad' };
  return { title: 'ANARCHY COMPLETE', kicker: 'AFTER ACTION REPORT // FREE-FOR-ALL', sub: `${nameOfPid(summary.winner)} takes the sector with ${KILL_LIMIT} kills.`, cls: 'gold' };
}

function fillStandings(root, summary) {
  if (!root || !summary) return;
  root.replaceChildren();
  const head = el('div', 'standing-row standing-head');
  head.append(el('span', 'st-rank', '#'), el('span', 'st-name', 'PILOT'), el('span', 'st-num', 'SCORE'), el('span', 'st-num', 'KILLS'), el('span', 'st-num', 'DEATHS'), el('span', 'st-badge', 'RESULT'));
  root.append(head);
  const isAnarchy = summary.mode === 'anarchy';
  sortedPlayers(summary).forEach((p, i) => {
    const isSelf = p.pid && p.pid === state.pid;
    const row = el('div', `standing-row${isSelf ? ' self' : ''}`);
    let badge = '—', badgeCls = 'st-badge';
    if (summary.outcome === 'complete' && p.escaped) { badge = 'ESCAPED'; badgeCls += ' badge-good'; }
    else if (summary.outcome === 'complete') { badge = 'DEBRIEFED'; }
    else if (isAnarchy && summary.winner && p.pid === summary.winner) { badge = 'WINNER'; badgeCls += ' badge-gold'; }
    else if (summary.outcome === 'failed') { badge = 'MELTDOWN'; badgeCls += ' badge-bad'; }
    row.append(
      el('span', 'st-rank', String(i + 1)),
      el('span', 'st-name', `${p.callsign || 'Pilot'}${isSelf ? ' (YOU)' : ''}`),
      el('span', 'st-num', String(p.score ?? 0)),
      el('span', 'st-num', String(p.kills ?? 0)),
      el('span', 'st-num', String(p.deaths ?? 0)),
      el('span', badgeCls, badge),
    );
    root.append(row);
  });
}

function showResultsOverlay(summary) {
  if (!summary) return;
  state.results = summary; state.resultsOpen = true;
  hidePause(); stopGameChatOnly(); game.releaseLock();
  const t = outcomeText(summary);
  $('results-kicker').textContent = t.kicker;
  $('results-title').textContent = t.title;
  $('results-title').className = t.cls;
  $('results-sub').textContent = t.sub;
  fillStandings($('results-table'), summary);
  const note = $('results-note');
  if (note) note.textContent = `${summary.mode === 'anarchy' ? 'Anarchy' : 'Mine Run'} · ${fmtTime(summary.duration)} mission time · ${summary.players?.length || 0} pilots logged. The host can launch another sortie from the crew lobby.`;
  $('results-overlay').classList.remove('hidden');
}

function closeResultsOverlay() {
  state.resultsOpen = false;
  $('results-overlay')?.classList.add('hidden');
}

function handleMissionEnd(summary) {
  if (!summary || !state.room) return;
  state.room.status = 'finished';
  showResultsOverlay(summary);
  const matchId = summary.matchId;
  if (!state.finishSent.has(matchId)) {
    state.finishSent.add(matchId);
    const code = state.room.code;
    api.finishRoom(code, summary).then((res) => {
      if (res?.summary && state.room?.code === code && state.results?.matchId === matchId) {
        updateResults(res.summary);
      }
    }).catch(() => { /* another pilot may have logged it, or the link dropped */ });
  }
}

function updateResults(summary) {
  if (!summary) return;
  if (state.room?.status !== 'finished') state.room.status = 'finished';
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
}

function crewIsOnline(member) {
  if (member.self) return true;
  if (state.presenceMembers && state.presenceMembers.length) {
    const names = new Set(state.presenceMembers.map((m) => m?.data?.n).filter(Boolean));
    return names.has(member.callsign);
  }
  return !!member.online;
}

function renderRoom() {
  const room = state.room; if (!room) return;
  const mode = MODES[room.mode] || MODES.coop; const diff = DIFFICULTIES[room.difficulty] || DIFFICULTIES.pilot;
  $('room-title').textContent = room.name.toUpperCase();
  $('room-mode-kicker').textContent = mode.name.toUpperCase();
  $('room-diff-kicker').textContent = diff.name.toUpperCase();
  $('room-code-big').textContent = room.code;
  $('room-brief-objective').textContent = room.mode === 'anarchy' ? `First pilot to ${KILL_LIMIT} kills wins` : 'Destroy the reactor, escape the meltdown';
  $('room-brief-mode').textContent = mode.name;
  $('room-brief-crew').textContent = `${room.members.length} / ${room.maxPlayers} pilots`;

  const clickable = room.status === 'lobby' || room.status === 'finished';
  const launchBtn = $('launch-btn');
  if (launchBtn) {
    const canLaunch = room.isHost && clickable && room.status !== 'playing';
    launchBtn.classList.toggle('hidden', !canLaunch);
    if (canLaunch) $('launch-btn-label').textContent = room.status === 'finished' ? 'Launch next sortie' : 'Launch mission';
  }
  const title = $('room-status-title'), text = $('room-status-text');
  if (room.status === 'playing') {
    title.textContent = 'MISSION IN PROGRESS';
    text.textContent = 'Your crew is inside the mine. Drop-in is enabled — linking you with the active host.';
  } else if (room.status === 'finished') {
    title.textContent = 'DEBRIEF COMPLETE';
    text.textContent = room.isHost ? 'The run is logged. Review the standings, then launch another sortie when the crew is ready.' : 'The run is logged. Waiting for the host to launch another sortie.';
  } else {
    title.textContent = 'STANDING BY';
    text.textContent = room.isHost ? 'Crew assembled. Share the room code, then launch when everyone is linked.' : 'Waiting for the host to launch the mission. Use crew comms to plan your route.';
  }
  const hint = $('room-host-hint');
  if (hint) hint.textContent = room.isHost ? 'You have launch authority. At least one pilot can fly solo to scout the mine.' : 'Only the room host can launch. If the host leaves, command passes to the next pilot.';

  // crew list
  const list = $('crew-list'); list.replaceChildren();
  $('crew-count').textContent = `${room.members.length} / ${room.maxPlayers}`;
  for (const m of room.members) {
    const color = PLAYER_COLORS[m.index % PLAYER_COLORS.length];
    const online = crewIsOnline(m);
    const row = el('div', `crew-row${m.self ? ' self' : ''}${online ? '' : ' offline'}`);
    row.dataset.name = m.callsign; row.dataset.self = m.self ? '1' : '0';
    row.style.setProperty('--c', color);
    const dot = el('span', 'crew-dot');
    const identity = el('div', 'crew-identity');
    const nm = el('b', '', m.callsign + (m.self ? ' (YOU)' : ''));
    const sub = el('span', '', `PILOT ${pad2(m.index + 1)}${m.host ? ' · ROOM HOST' : ''}`);
    identity.append(nm, sub);
    const badges = el('div', 'crew-badges');
    if (m.host) badges.append(el('span', 'chip chip-host', 'HOST'));
    if (m.self) badges.append(el('span', 'chip chip-you', 'YOU'));
    badges.append(el('span', 'crew-state', online ? 'LINKED' : 'AWAY'));
    row.append(dot, identity, badges); list.append(row);
  }
  $('room-brief-crew').textContent = `${room.members.length} / ${room.maxPlayers} pilots`;
  renderRoomResults();
}

// ---------------------------------------------------------------------------
// Leaving / cleanup
// ---------------------------------------------------------------------------
async function leaveRoom(silent = false) {
  const code = state.room?.code;
  // Leave locally first so room broadcasts triggered by our own departure are ignored.
  cleanupLocal();
  if (code) {
    try { await api.leaveRoom(code); } catch { /* ignore: stale membership is cleaned up on the next join */ }
    if (state.screen === 'home' && state.user) refreshHome();
  }
  void silent;
}

function closeResultsToRoom() {
  if (!state.room) return;
  closeResultsOverlay(); hidePause();
  state.resultsOpen = false;
  game.leaveSession();
  showScreen('room');
  renderRoom();
  refreshRoomSilent(true).then(() => { if (state.screen === 'room') renderRoom(); });
}

function cleanupLocal() {
  stopPing();
  if (state.socket) { try { state.socket.close(); } catch { /* ignore */ } state.socket = null; }
  state.connectionId = null; state.socketStatus = 'idle'; state.presenceMembers = [];
  closeResultsOverlay(); hidePause(); closeGameChat(false);
  state.room = null; state.results = null; state.resultsOpen = false; state.inGameChat = false;
  game.leaveSession();
  try { history.replaceState(null, '', location.pathname); } catch { /* ignore */ }
  showScreen('home');
  if (state.user) refreshHome();
  else showHero();
}

// ---------------------------------------------------------------------------
// UI event wiring
// ---------------------------------------------------------------------------
$('callsign-input')?.addEventListener('input', (e) => { const v = cleanCallsign(e.target.value); state.callsign = v; saveCallsign(v); const un = $('user-name'); if (un && state.user) un.textContent = (v || 'PILOT').toUpperCase(); });
$('create-mode')?.addEventListener('change', (e) => { const m = MODES[e.target.value] || MODES.coop; $('create-mode-desc').textContent = m.description; });
$('create-form')?.addEventListener('submit', createRoom);
$('join-form')?.addEventListener('submit', (e) => { e.preventDefault(); joinRoom($('join-code').value); });
$('join-code')?.addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4); });
$('refresh-rooms')?.addEventListener('click', () => { refreshHome(); });
$('leave-room-btn')?.addEventListener('click', () => leaveRoom());
$('copy-code-btn')?.addEventListener('click', async () => {
  if (!state.room) return;
  const url = `${location.origin}/?room=${state.room.code}`;
  try { await navigator.clipboard.writeText(url); appToast('Invite link copied. Send it to your crew.', 'good'); $('copy-code-btn').textContent = 'Copied!'; }
  catch { appToast(`Share this link: ${url}`, 'info'); $('copy-code-btn').textContent = url; }
  setTimeout(() => { const b = $('copy-code-btn'); if (b) b.textContent = 'Copy invite link'; }, 2600);
});
$('launch-btn')?.addEventListener('click', async () => {
  if (!state.room || state.busy) return;
  state.busy = true; const btn = $('launch-btn'); btn.disabled = true;
  $('room-error')?.classList.add('hidden');
  try {
    const res = await api.startRoom(state.room.code);
    if (res.room) state.room = { ...state.room, ...res.room };
    if (res.start) {
      const info = res.start; const code = state.room.code;
      setTimeout(() => {
        if (state.room?.code === code && state.room.matchId === info.matchId && state.screen === 'room' && state.room.status === 'playing') startMatch(info);
      }, 900);
    }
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
    const input = e.target; const text = String(input.value || '').trim();
    if (text) game.sendChat(text);
    input.value = ''; closeGameChat(true);
  } else if (e.code === 'Escape') {
    e.preventDefault(); e.stopPropagation(); closeGameChat(true);
  }
});
$('chat-input')?.addEventListener('blur', () => { if (state.inGameChat) closeGameChat(false); });
$('resume-btn')?.addEventListener('click', resumeFromPause);
$('pause-leave-btn')?.addEventListener('click', () => leaveRoom());
$('results-lobby-btn')?.addEventListener('click', closeResultsToRoom);
$('results-leave-btn')?.addEventListener('click', () => leaveRoom());
$('mute-btn')?.addEventListener('click', () => { game.updateSettings({ muted: !game.settings.muted }); syncSettingsUI(); });
$('set-sens')?.addEventListener('input', (e) => { game.updateSettings({ sensitivity: Number(e.target.value) }); syncSettingsUI(); });
$('set-vol')?.addEventListener('input', (e) => { game.updateSettings({ volume: Number(e.target.value) }); syncSettingsUI(); });
$('set-invert')?.addEventListener('change', (e) => { game.updateSettings({ invertY: e.target.checked }); syncSettingsUI(); });
$('set-mute')?.addEventListener('change', (e) => { game.updateSettings({ muted: e.target.checked }); syncSettingsUI(); });

window.addEventListener('keydown', (e) => {
  const t = e.target; const tag = (t?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || t?.isContentEditable) return;
  if (e.code === 'Escape' && state.screen === 'game' && !game.ended && !state.resultsOpen) {
    if (state.pauseOpen) resumeFromPause(); else if (!state.inGameChat) showPause();
  }
});

document.addEventListener('pointerdown', () => { game.audio.init(); }, { once: false, passive: true });
window.addEventListener('pagehide', () => { /* presence drops automatically; D1 host handover runs on next launch */ });
window.addEventListener('focus', () => { if (state.screen === 'room' && state.room) refreshRoomSilent(true).then(() => { if (state.screen === 'room') renderRoom(); }); });

boot().catch((err) => {
  console.error('boot failed', err);
  $('loading-overlay')?.classList.add('hidden');
  showHero();
});
