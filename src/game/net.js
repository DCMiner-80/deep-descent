// HTTP API helper + realtime room connection.
import { connectRealtime } from '../../freebuff-realtime/browser.js';

const DEV_KEY = 'dd_dev_user';

export function devUser() {
  try {
    const q = new URLSearchParams(location.search).get('dev');
    if (q) { sessionStorage.setItem(DEV_KEY, q); return q; }
    return sessionStorage.getItem(DEV_KEY) || '';
  } catch { return ''; }
}

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request(path, { method = 'GET', body = undefined, timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const du = devUser();
  if (du) headers['X-DD-Dev-User'] = du;
  try {
    const res = await fetch(path, {
      method, credentials: 'same-origin', cache: 'no-store', headers,
      body: body !== undefined ? JSON.stringify(body) : undefined, signal: controller.signal,
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok) {
      const code = data?.error || 'request_failed';
      const messages = {
        sign_in_required: 'Sign in to continue.',
        room_not_found: 'That room code does not exist.',
        room_full: 'That room is full.',
        not_host: 'Only the room host can do that.',
        not_member: 'Join the room first.',
        bad_request: 'That request was not valid.',
        room_finished: 'The mission already ended. Launch a new one from the lobby.',
        rate_limited: 'Too many requests. Wait a moment and try again.',
        room_exists: 'Could not make a room code. Try again.',
        already_playing: 'The mission is already running.',
        room_playing: 'Change room settings after the mission ends.',
        bad_match: 'That mission is no longer active.',
        invalid_result: 'The server rejected that result.',
        friend_not_found: 'No pilot uses that friend code.',
        cannot_kick_host: 'The room host cannot be vote-kicked.',
        not_friends: 'Add that pilot as a friend first.',
        request_not_found: 'That friend request is no longer pending.',
        invite_not_found: 'That crew invite expired.',
        already_imported: 'Offline progress was already imported to this account.',
        nothing_to_import: 'No offline runs to import.',
        suspended: 'This account is suspended from online play.',
        cannot_join: 'You cannot join that room.',
        pilot_not_found: 'That pilot could not be found. Try again from the crew list.',
        daily_expired: 'That daily run expired. Start today\'s run again.',
      };
      throw new ApiError(messages[code] || `Request failed (${res.status}).`, res.status, code);
    }
    return data;
  } catch (err) {
    if (err.name === 'AbortError') throw new ApiError('The server took too long to answer.', 0, 'timeout');
    throw err;
  } finally { clearTimeout(timer); }
}

export const api = {
  session: () => request('/api/session'),
  me: () => request('/api/me'),
  listRooms: () => request('/api/rooms'),
  createRoom: (payload) => request('/api/rooms', { method: 'POST', body: payload }),
  joinRoom: (code, payload) => request(`/api/rooms/${encodeURIComponent(code)}/join`, { method: 'POST', body: payload }),
  getRoom: (code) => request(`/api/rooms/${encodeURIComponent(code)}`),
  leaveRoom: (code) => request(`/api/rooms/${encodeURIComponent(code)}/leave`, { method: 'POST', body: {} }),
  startRoom: (code) => request(`/api/rooms/${encodeURIComponent(code)}/start`, { method: 'POST', body: {} }),
  finishRoom: (code, payload) => request(`/api/rooms/${encodeURIComponent(code)}/finish`, { method: 'POST', body: payload }),
  pingRoom: (code) => request(`/api/rooms/${encodeURIComponent(code)}/ping`, { method: 'POST', body: {} }),
  updateSettings: (code, payload) => request(`/api/rooms/${encodeURIComponent(code)}/settings`, { method: 'POST', body: payload }),
  setReady: (code, ready) => request(`/api/rooms/${encodeURIComponent(code)}/ready`, { method: 'POST', body: ready === undefined ? {} : { ready } }),
  pickTeam: (code, team) => request(`/api/rooms/${encodeURIComponent(code)}/team`, { method: 'POST', body: { team } }),
  kickMember: (code, callsign, index) => request(`/api/rooms/${encodeURIComponent(code)}/kick`, { method: 'POST', body: { callsign, index } }),
  leaderboard: (params = {}) => {
    const q = new URLSearchParams();
    if (params && params.map) q.set('map', params.map);
    if (params && params.mode) q.set('mode', params.mode);
    if (params && params.season) q.set('season', params.season);
    const qs = q.toString();
    return request(`/api/leaderboard${qs ? `?${qs}` : ''}`);
  },
  queueJoin: (payload = {}) => request('/api/queue/join', { method: 'POST', body: payload }),
  queueStatus: () => request('/api/queue'),
  queueLeave: () => request('/api/queue/leave', { method: 'POST', body: {} }),
  daily: () => request('/api/daily'),
  dailyStart: () => request('/api/daily/start', { method: 'POST', body: {} }),
  dailyFinish: (payload) => request('/api/daily/finish', { method: 'POST', body: payload }),
  blocks: () => request('/api/blocks'),
  blockPilot: (payload) => request('/api/blocks', { method: 'POST', body: payload }),
  unblockPilot: (sub) => request('/api/blocks/remove', { method: 'POST', body: { sub } }),
  profile: () => request('/api/me/profile'),
  confirmRoom: (code, payload) => request(`/api/rooms/${encodeURIComponent(code)}/confirm`, { method: 'POST', body: payload }),
  metric: (event) => request('/api/metrics', { method: 'POST', body: { event } }),
  social: () => request('/api/social'),
  sendFriendRequest: (payload) => request('/api/social/request', { method: 'POST', body: typeof payload === 'string' ? { code: payload } : payload }),
  respondFriend: (sub, accept) => request('/api/social/respond', { method: 'POST', body: { sub, accept: !!accept } }),
  removeFriend: (sub) => request('/api/social/remove', { method: 'POST', body: { sub } }),
  inviteFriend: (sub) => request('/api/social/invite', { method: 'POST', body: { sub } }),
  respondInvite: (id, accept) => request('/api/social/invite/respond', { method: 'POST', body: { id, accept: !!accept } }),
  challenges: () => request('/api/challenges'),
  saveLoadout: (payload) => request('/api/me/loadout', { method: 'POST', body: payload }),
  report: (payload) => request('/api/reports', { method: 'POST', body: payload }),
  importOffline: (runs) => request('/api/me/import-offline', { method: 'POST', body: { runs } }),
  voteKick: (code, payload) => request(`/api/rooms/${encodeURIComponent(code)}/vote-kick`, { method: 'POST', body: payload }),
  syncState: (code, payload) => request(`/api/rooms/${encodeURIComponent(code)}/state`, { method: 'POST', body: payload }),
  tickets: () => request('/api/tickets'),
};

// Thin wrapper around the managed Freebuff realtime socket.
export class RoomSocket {
  constructor({ code, onMessage, onStatus }) {
    this.code = code;
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.conn = null;
    this.status = 'idle';
    this.lastPresence = null;
  }

  connect() {
    if (this.conn) return;
    this.conn = connectRealtime({
      room: `room:${this.code}`,
      // In a hosted VM preview the page is https while the local helper is loopback;
      // route its socket through the app Worker so the browser only needs same-origin wss.
      websocketUrl: (url) => {
        try {
          const u = new URL(url);
          if (location.protocol === 'https:' && u.protocol === 'ws:' && ['127.0.0.1', 'localhost'].includes(u.hostname)) {
            return `wss://${location.host}/api/realtime/socket${u.search}`;
          }
        } catch { /* use the ticket URL unchanged */ }
        return url;
      },
      onMessage: (message) => this.onMessage?.(message),
      onStatus: (status) => {
        this.status = status;
        if (status === 'connected') this.sendPresence(this.lastPresence);
        this.onStatus?.(status);
      },
    });
  }

  broadcast(event, data) {
    if (!this.conn) return false;
    return this.conn.broadcast(event, data);
  }

  sendPresence(data) {
    if (data) this.lastPresence = data;
    const payload = data || this.lastPresence;
    if (!payload) return false;
    return this.conn ? this.conn.presence(payload) : false;
  }

  close() {
    if (this.conn) { this.conn.close(); this.conn = null; }
    this.status = 'closed';
  }
}
