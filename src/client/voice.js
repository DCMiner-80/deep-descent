// Peer-to-peer WebRTC voice chat for online rooms.
// Signaling rides on the existing room socket (room broadcast event "voice").
// Audio flows directly between pilots; the server never records or relays voice.
// Keep signaling message counts low: the realtime room closes a socket that
// sends more than 20 messages per second (burst 40).

export const VOICE_SIGNAL_EVENT = 'voice';
export const VOICE_MAX_PILOTS = 8;
export const DEFAULT_ICE_SERVERS = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];

const PID_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SIGNAL_KINDS = new Set(['join', 'leave', 'state', 'offer', 'answer', 'ice']);
const URL_RE = /^(stun|turn|turns):[^\s]+$/i;
const TURN_RE = /^turns?:/i;
const MAX_SDP_CHARS = 12000;
const MAX_CANDS = 8;
const ICE_FALLBACK_COLOR = '#7fe6ff';
const BAD_PC_STATES = new Set(['failed', 'closed', 'disconnected']);

function cleanName(value) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
  return text || 'PILOT';
}

function cleanColor(value) {
  const text = String(value ?? '');
  return COLOR_RE.test(text) ? text : ICE_FALLBACK_COLOR;
}

export function normalizeIceServers(raw) {
  const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' && Array.isArray(raw.iceServers) ? raw.iceServers : []);
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || out.length >= 4) continue;
    const username = typeof entry.username === 'string' ? entry.username.trim() : '';
    const credential = typeof entry.credential === 'string' ? entry.credential.trim() : '';
    const hasCreds = username.length > 0 && credential.length > 0 && username.length <= 300 && credential.length <= 300;
    const rawUrls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
    const urls = [];
    for (const u of rawUrls) {
      const text = String(u ?? '').trim();
      if (!text || text.length > 300 || !URL_RE.test(text)) continue;
      if (TURN_RE.test(text) && !hasCreds) continue;
      if (!urls.includes(text)) urls.push(text);
      if (urls.length >= 6) break;
    }
    if (!urls.length) continue;
    const item = { urls };
    if (hasCreds) { item.username = username; item.credential = credential; }
    out.push(item);
  }
  if (out.length) return out;
  return DEFAULT_ICE_SERVERS.map((entry) => ({ urls: [...entry.urls] }));
}

export function voiceErrorMessage(err, scope = globalThis) {
  if (scope && scope.isSecureContext === false) return 'voice.err.insecure';
  const name = String(err?.name || '');
  if (name === 'SecurityError') return 'voice.err.insecure';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return 'voice.err.denied';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'voice.err.noMic';
  if (name === 'NotReadableError' || name === 'TrackStartError') return 'voice.err.busy';
  return 'voice.err.failed';
}

export function validateVoiceSignal(raw) {
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const k = String(raw.k ?? '');
    if (!SIGNAL_KINDS.has(k)) return null;
    const from = String(raw.from ?? '');
    if (!PID_RE.test(from)) return null;
    const out = { k, from };
    if (raw.to !== undefined && raw.to !== null && raw.to !== '') {
      const to = String(raw.to);
      if (!PID_RE.test(to)) return null;
      out.to = to;
    }
    if ((k === 'offer' || k === 'answer' || k === 'ice') && !out.to) return null;
    if (k === 'join' || k === 'offer') {
      out.n = cleanName(raw.n);
      out.c = cleanColor(raw.c);
      out.muted = raw.muted === true;
    } else if (k === 'state') {
      out.muted = raw.muted === true;
    }
    if (k === 'offer' || k === 'answer') {
      if (typeof raw.sdp !== 'string' || !raw.sdp || raw.sdp.length > MAX_SDP_CHARS) return null;
      out.sdp = raw.sdp;
    }
    if (k === 'ice') {
      if (!Array.isArray(raw.cands) || raw.cands.length < 1 || raw.cands.length > MAX_CANDS) return null;
      const cands = [];
      for (const c of raw.cands) {
        if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
        const candidate = typeof c.candidate === 'string' ? c.candidate : '';
        if (!candidate || candidate.length > 600) return null;
        const sdpMid = typeof c.sdpMid === 'string' && c.sdpMid.length <= 32 ? c.sdpMid : null;
        const line = Number(c.sdpMLineIndex);
        const sdpMLineIndex = c.sdpMLineIndex !== null && c.sdpMLineIndex !== undefined && Number.isInteger(line) && line >= 0 && line <= 64 ? line : null;
        const usernameFragment = typeof c.usernameFragment === 'string' ? c.usernameFragment.slice(0, 128) : null;
        cands.push({ candidate, sdpMid, sdpMLineIndex, usernameFragment });
      }
      out.cands = cands;
    }
    return out;
  } catch { return null; }
}

function cleanCandidate(cand) {
  try {
    const candidate = typeof cand?.candidate === 'string' ? cand.candidate : '';
    if (!candidate || candidate.length > 600) return null;
    const line = Number(cand.sdpMLineIndex);
    return {
      candidate,
      sdpMid: typeof cand.sdpMid === 'string' && cand.sdpMid.length <= 32 ? cand.sdpMid : null,
      sdpMLineIndex: cand.sdpMLineIndex !== null && cand.sdpMLineIndex !== undefined && Number.isInteger(line) && line >= 0 && line <= 64 ? line : null,
      usernameFragment: typeof cand.usernameFragment === 'string' ? cand.usernameFragment.slice(0, 128) : null,
    };
  } catch { return null; }
}

export class VoiceChat {
  constructor(opts = {}) {
    const g = globalThis;
    this.selfId = String(opts.selfId || '');
    this._signal = typeof opts.signal === 'function' ? opts.signal : () => false;
    this._fetchIceConfig = typeof opts.fetchIceConfig === 'function' ? opts.fetchIceConfig : null;
    this._explicitIce = Array.isArray(opts.iceServers) ? normalizeIceServers(opts.iceServers) : null;
    this._isPeerBlocked = typeof opts.isPeerBlocked === 'function' ? opts.isPeerBlocked : null;
    this._onState = typeof opts.onState === 'function' ? opts.onState : null;
    const nav = opts.navigator !== undefined ? opts.navigator : g.navigator;
    this._mediaDevices = opts.mediaDevices !== undefined ? opts.mediaDevices : nav?.mediaDevices;
    this._RTCPeerConnection = opts.RTCPeerConnection !== undefined ? opts.RTCPeerConnection : g.RTCPeerConnection;
    this._AudioContextCtor = opts.AudioContext !== undefined ? opts.AudioContext : (g.AudioContext || g.webkitAudioContext);
    this._document = opts.document !== undefined ? opts.document : g.document;
    this._audioContainer = opts.audioContainer !== undefined ? opts.audioContainer : null;
    this._createAudioElement = typeof opts.createAudioElement === 'function' ? opts.createAudioElement : null;
    this._setTimeout = opts.setTimeout || g.setTimeout?.bind(g);
    this._clearTimeout = opts.clearTimeout || g.clearTimeout?.bind(g);
    this._setInterval = opts.setInterval || g.setInterval?.bind(g);
    this._clearInterval = opts.clearInterval || g.clearInterval?.bind(g);
    this._now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    this._secureContext = opts.isSecureContext !== undefined ? opts.isSecureContext : g.isSecureContext;
    this._iceGatherTimeoutMs = Math.max(50, Number(opts.iceGatherTimeoutMs) || 1200);
    this._speakPollMs = Math.max(20, Number(opts.speakPollMs) || 150);
    this._speakThreshold = Number.isFinite(Number(opts.speakThreshold)) ? Number(opts.speakThreshold) : 6;
    this._speakHoldMs = Math.max(0, Number(opts.speakHoldMs ?? 450));
    this._presenceGraceMs = Math.max(0, Number(opts.presenceGraceMs ?? 8000));
    this._iceServers = this._explicitIce || normalizeIceServers(null);

    this._joined = false;
    this._connecting = false;
    this._muted = false;
    this._deafened = false;
    this._error = '';
    this._localName = 'PILOT';
    this._localColor = ICE_FALLBACK_COLOR;
    this._localStream = null;
    this._peers = new Map();
    this._presenceNames = new Map();
    this._hadPresence = false;
    this._audioCtx = null;
    this._pollTimer = null;
    this._speakBuf = null;
    this._lastEmitted = '';
    this._joining = null;
    this._joinSeq = 0;
    this._joiningSeq = -1;
  }

  get supported() {
    if (this._secureContext === false) return false;
    return typeof this._mediaDevices?.getUserMedia === 'function' && typeof this._RTCPeerConnection === 'function';
  }

  get joined() { return this._joined; }

  getSnapshot() {
    const peers = [];
    if (this._joined) {
      peers.push({ id: this.selfId, name: this._localName, color: this._localColor, muted: this._muted, speaking: false, connected: true, self: true });
      const list = [...this._peers.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)) || String(a.id).localeCompare(String(b.id)));
      for (const p of list) {
        peers.push({ id: p.id, name: p.name, color: p.color, muted: !!p.muted, speaking: !!p.speaking, connected: p.pc?.connectionState === 'connected', self: false });
      }
    }
    return {
      supported: this.supported,
      joined: this._joined,
      connecting: this._connecting,
      muted: this._muted,
      deafened: this._deafened,
      error: this._error,
      count: peers.length,
      peers,
    };
  }

  _emit(force = false) {
    const snap = this.getSnapshot();
    const key = JSON.stringify(snap);
    if (!force && key === this._lastEmitted) return;
    this._lastEmitted = key;
    try { this._onState?.(snap); } catch { /* listener errors must not break voice */ }
  }

  _send(data) {
    try { return this._signal(data) !== false; } catch { return false; }
  }

  async join({ name = 'PILOT', color = ICE_FALLBACK_COLOR } = {}) {
    if (this._joined) return true;
    if (this._joining && this._joiningSeq === this._joinSeq) return this._joining;
    if (!this.supported) {
      this._error = this._secureContext === false ? 'voice.err.insecure' : 'voice.err.unsupported';
      this._emit(true);
      return false;
    }
    const seq = ++this._joinSeq;
    this._joiningSeq = seq;
    this._joining = (async () => {
      this._connecting = true;
      this._error = '';
      this._localName = cleanName(name);
      this._localColor = cleanColor(color);
      this._emit();
      if (!this._explicitIce) {
        let raw = null;
        try { raw = this._fetchIceConfig ? await this._fetchIceConfig() : null; } catch { raw = null; }
        if (seq !== this._joinSeq) return false;
        this._iceServers = normalizeIceServers(raw);
      } else {
        this._iceServers = this._explicitIce;
      }
      let stream = null;
      try {
        stream = await this._mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false,
        });
      } catch (err) {
        if (seq !== this._joinSeq) return false;
        this._connecting = false;
        this._error = voiceErrorMessage(err, globalThis);
        this._emit(true);
        return false;
      }
      if (seq !== this._joinSeq) {
        try { stream?.getTracks?.().forEach((tr) => { try { tr.stop?.(); } catch { /* ignore */ } }); } catch { /* ignore */ }
        return false;
      }
      if (!stream) {
        this._connecting = false;
        this._error = 'voice.err.failed';
        this._emit(true);
        return false;
      }
      this._localStream = stream;
      for (const tr of stream.getTracks?.() || []) {
        try { if (tr && (tr.kind === 'audio' || tr.kind === undefined)) tr.enabled = true; } catch { /* ignore */ }
      }
      this._joined = true;
      this._connecting = false;
      this._muted = false;
      this._deafened = false;
      this._error = '';
      this._peers.clear();
      this._startSpeaking();
      this._send({ k: 'join', from: this.selfId, n: this._localName, c: this._localColor, muted: this._muted });
      this._emit(true);
      return true;
    })();
    try {
      return await this._joining;
    } finally {
      if (this._joiningSeq === seq) { this._joining = null; this._joiningSeq = -1; }
    }
  }

  leave() {
    this._joinSeq++;
    this._joining = null;
    this._joiningSeq = -1;
    if (this._joined) { try { this._send({ k: 'leave', from: this.selfId }); } catch { /* ignore */ } }
    this._resetAllPeers();
    this._peers.clear();
    const tracks = this._localStream?.getTracks?.() || [];
    for (const tr of tracks) { try { tr.stop?.(); } catch { /* ignore */ } }
    this._localStream = null;
    if (this._pollTimer) {
      try { this._clearInterval?.(this._pollTimer); } catch { /* ignore */ }
      this._pollTimer = null;
    }
    if (this._audioCtx) {
      try { const r = this._audioCtx.close?.(); r?.catch?.(() => {}); } catch { /* ignore */ }
      this._audioCtx = null;
    }
    this._speakBuf = null;
    this._joined = false;
    this._connecting = false;
    this._muted = false;
    this._deafened = false;
    this._error = '';
    this._hadPresence = false;
    this._presenceNames.clear();
    this._emit();
  }

  setMuted(muted) {
    if (!this._joined) return false;
    const next = !!muted;
    if (this._muted === next) return next;
    this._muted = next;
    const tracks = this._localStream?.getAudioTracks?.() || (this._localStream?.getTracks?.() || []).filter((tr) => tr?.kind === 'audio' || tr?.kind === undefined);
    for (const tr of tracks) { try { tr.enabled = !next; } catch { /* ignore */ } }
    this._send({ k: 'state', from: this.selfId, muted: next });
    this._emit();
    return next;
  }

  toggleMute() { return this.setMuted(!this._muted); }

  setDeafened(deafened) {
    const next = !!deafened;
    if (this._deafened === next) return next;
    this._deafened = next;
    for (const p of this._peers.values()) {
      try { if (p.audio) p.audio.muted = next; } catch { /* ignore */ }
    }
    this._emit();
    return next;
  }

  toggleDeafen() { return this.setDeafened(!this._deafened); }

  handlePresence(members) {
    if (!Array.isArray(members)) return;
    const ids = new Set();
    for (const m of members) {
      const data = m?.data;
      const id = data && typeof data.i === 'string' ? data.i : '';
      if (!PID_RE.test(id)) continue;
      ids.add(id);
      const presenceName = typeof data.n === 'string' && data.n.trim() ? cleanName(data.n) : '';
      const presenceColor = typeof data.c === 'string' && COLOR_RE.test(data.c) ? data.c : '';
      if (id !== this.selfId) {
        const prev = this._presenceNames.get(id);
        const nextName = presenceName || prev?.name || '';
        const nextColor = presenceColor || prev?.color || '';
        if (nextName || nextColor) this._presenceNames.set(id, { name: nextName, color: nextColor });
      }
      const p = this._peers.get(id);
      if (p) {
        if (presenceName) p.name = presenceName;
        if (presenceColor) p.color = presenceColor;
      }
    }
    const had = this._hadPresence;
    if (ids.size > 0) this._hadPresence = true;
    if (ids.size === 0 && !had) return;
    let changed = false;
    for (const id of [...this._peers.keys()]) {
      const p = this._peers.get(id);
      if (!p) continue;
      if (ids.has(id)) {
        if (p.missingTimer) { try { this._clearTimeout?.(p.missingTimer); } catch { /* ignore */ } p.missingTimer = null; }
        continue;
      }
      if (p.missingTimer) continue;
      if (this._presenceGraceMs <= 0) {
        this._dropPeer(id, false);
        changed = true;
        continue;
      }
      // The room socket renews about every 5 minutes and sends a presence snapshot
      // without us for a moment. Keep the peer during a short grace window; a fresh
      // signal from it cancels the timer, and an explicit leave drops it at once.
      const timer = this._setTimeout(() => {
        p.missingTimer = null;
        if (this._peers.get(id) !== p || !this._joined) return;
        this._dropPeer(id);
      }, this._presenceGraceMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
      p.missingTimer = timer;
    }
    const dropped = this.enforceBlocks();
    if (changed && !dropped) this._emit();
  }

  enforceBlocks() {
    if (!this._isPeerBlocked) return false;
    let dropped = false;
    for (const id of [...this._peers.keys()]) {
      const p = this._peers.get(id);
      if (!p) continue;
      let blocked = false;
      try { blocked = !!this._isPeerBlocked(p.name); } catch { blocked = false; }
      if (blocked) { this._dropPeer(id, false); dropped = true; }
    }
    if (dropped) this._emit();
    return dropped;
  }

  handleSocketReady() {
    if (!this._joined) return;
    this._send({ k: 'join', from: this.selfId, n: this._localName, c: this._localColor, muted: this._muted });
    this._emit();
  }

  handleSignal(raw) {
    const s = validateVoiceSignal(raw);
    if (!s || s.from === this.selfId) return;
    if (s.to && s.to !== this.selfId) return;
    if (!this._joined) return;
    const existing = this._peers.get(s.from);
    if (existing && existing.missingTimer && s.k !== 'leave') {
      try { this._clearTimeout?.(existing.missingTimer); } catch { /* ignore */ }
      existing.missingTimer = null;
    }
    if ((s.k === 'join' || s.k === 'offer') && this._isPeerBlocked) {
      const known = this._presenceNames.get(s.from);
      const effName = known?.name || s.n;
      let blocked = false;
      try { blocked = !!this._isPeerBlocked(effName); } catch { blocked = false; }
      if (blocked) {
        if (this._peers.has(s.from)) this._dropPeer(s.from);
        return;
      }
    }
    switch (s.k) {
      case 'join': {
        const p = this._ensurePeer(s.from, s);
        if (!p) return;
        this._emit();
        const healthy = !!p.pc && !BAD_PC_STATES.has(p.pc.connectionState);
        if (this.selfId < s.from) {
          // A targeted join reply means the other pilot's socket reconnected (or it
          // just saw us): re-offer even if the old connection still looks healthy.
          const targetedReply = s.to === this.selfId;
          if (!p.makingOffer && (targetedReply || !healthy)) { this._startOffer(s.from).catch(() => {}); }
        } else if (!s.to) {
          // The smaller pid offers; tell it we are here so it can start the handshake.
          this._send({ k: 'join', from: this.selfId, to: s.from, n: this._localName, c: this._localColor, muted: this._muted });
        }
        break;
      }
      case 'state': {
        const p = this._peers.get(s.from);
        if (p) { p.muted = !!s.muted; this._emit(); }
        break;
      }
      case 'leave': {
        if (this._peers.has(s.from)) this._dropPeer(s.from);
        break;
      }
      case 'offer': {
        const p = this._ensurePeer(s.from, s);
        if (!p) return;
        this._emit();
        this._handleOffer(p, s.sdp).catch(() => {});
        break;
      }
      case 'answer': {
        const p = this._peers.get(s.from);
        if (p) this._handleAnswer(p, s.sdp).catch(() => {});
        break;
      }
      case 'ice': {
        const p = this._peers.get(s.from);
        if (p) this._handleIce(p, s.cands).catch(() => {});
        break;
      }
      default: break;
    }
  }

  // -------------------------------------------------------------------------
  // Peer registry / connection lifecycle
  // -------------------------------------------------------------------------

  _ensurePeer(id, meta = {}) {
    const known = this._presenceNames.get(id);
    const sigName = typeof meta.n === 'string' && meta.n ? cleanName(meta.n) : '';
    const sigColor = typeof meta.c === 'string' && COLOR_RE.test(meta.c) ? meta.c : '';
    // A presence name is authoritative over the name a signal claims.
    const effName = known?.name || sigName;
    const effColor = known?.color || sigColor;
    let p = this._peers.get(id);
    if (p) {
      if (effName) p.name = effName;
      if (effColor) p.color = effColor;
      if (meta.muted !== undefined) p.muted = meta.muted === true;
      return p;
    }
    if (this._peers.size >= VOICE_MAX_PILOTS - 1) return null;
    p = {
      id,
      name: effName || 'PILOT',
      color: effColor || ICE_FALLBACK_COLOR,
      muted: meta.muted === true,
      pc: null,
      audio: null,
      speaking: false,
      speakingUntil: 0,
      cands: [],
      makingOffer: false,
      offerSeq: 0,
      sdpSent: false,
      late: [],
      lateTimer: null,
      retryTimer: null,
      missingTimer: null,
      analyser: null,
      sourceNode: null,
      remoteStream: null,
    };
    this._peers.set(id, p);
    return p;
  }

  _dropPeer(id, emit = true) {
    const p = this._peers.get(id);
    if (!p) return;
    this._peers.delete(id);
    this._resetPeerConnection(p);
    if (emit) this._emit();
  }

  _resetAllPeers() {
    for (const p of [...this._peers.values()]) this._resetPeerConnection(p);
  }

  _resetPeerConnection(p) {
    if (p.lateTimer) { try { this._clearTimeout?.(p.lateTimer); } catch { /* ignore */ } p.lateTimer = null; }
    if (p.retryTimer) { try { this._clearTimeout?.(p.retryTimer); } catch { /* ignore */ } p.retryTimer = null; }
    if (p.missingTimer) { try { this._clearTimeout?.(p.missingTimer); } catch { /* ignore */ } p.missingTimer = null; }
    const pc = p.pc;
    if (pc) {
      try {
        pc.onicecandidate = null;
        pc.ontrack = null;
        pc.onconnectionstatechange = null;
        pc.onicegatheringstatechange = null;
      } catch { /* ignore */ }
      try { pc.close?.(); } catch { /* ignore */ }
    }
    p.pc = null;
    this._removeAudio(p);
    p.cands = [];
    p.late = [];
    p.sdpSent = false;
    p.remoteStream = null;
    p.speaking = false;
    p.speakingUntil = 0;
  }

  _newPeerConnection(p) {
    this._resetPeerConnection(p);
    let pc = null;
    try { pc = new this._RTCPeerConnection({ iceServers: this._iceServers }); } catch { return null; }
    if (!pc) return null;
    p.pc = pc;
    this._addLocalTracks(pc);
    pc.onicecandidate = (ev) => {
      const cand = cleanCandidate(ev?.candidate);
      if (!cand || p.pc !== pc || !p.sdpSent) return;
      p.late.push(cand);
      if (p.late.length >= MAX_CANDS) this._flushLate(p);
      else if (!p.lateTimer) {
        p.lateTimer = this._setTimeout(() => { p.lateTimer = null; this._flushLate(p); }, 250);
        if (p.lateTimer && typeof p.lateTimer.unref === 'function') p.lateTimer.unref();
      }
    };
    pc.ontrack = (ev) => {
      if (p.pc !== pc) return;
      let stream = ev?.streams?.[0] || null;
      if (!stream && ev?.track) {
        try { stream = new MediaStream([ev.track]); } catch { stream = null; }
      }
      if (!stream) return;
      p.remoteStream = stream;
      this._attachRemoteAudio(p, stream);
      this._watchRemoteAudio(p, stream);
      this._emit();
    };
    pc.onconnectionstatechange = () => {
      if (p.pc !== pc) return;
      if (pc.connectionState === 'connected') {
        if (this._error === 'voice.err.failed') this._error = '';
      } else if (pc.connectionState === 'failed') {
        this._scheduleRetry(p, pc, 1500, false);
      } else if (pc.connectionState === 'disconnected') {
        this._scheduleRetry(p, pc, 4000, true);
      }
      this._emit();
    };
    return pc;
  }

  _addLocalTracks(pc) {
    try {
      const stream = this._localStream;
      if (!stream) return;
      const tracks = typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks() : (stream.getTracks?.() || []);
      for (const track of tracks) {
        if (!track) continue;
        try { pc.addTrack(track, stream); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }

  _isCurrent(p, seq, pc) {
    return this._joined && this._peers.get(p.id) === p && p.offerSeq === seq && p.pc === pc;
  }

  _waitForIce(pc) {
    return new Promise((resolve) => {
      if (!pc || pc.iceGatheringState === 'complete') { resolve(); return; }
      let done = false;
      let timer = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) { try { this._clearTimeout?.(timer); } catch { /* ignore */ } }
        try { pc.removeEventListener?.('icegatheringstatechange', check); } catch { /* ignore */ }
        resolve();
      };
      const check = () => { if (pc.iceGatheringState === 'complete') finish(); };
      timer = this._setTimeout(finish, this._iceGatherTimeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
      try {
        if (typeof pc.addEventListener === 'function') pc.addEventListener('icegatheringstatechange', check);
        else finish();
      } catch { finish(); }
      if (pc.iceGatheringState === 'complete') finish();
    });
  }

  _hasConnectedPeer() {
    for (const p of this._peers.values()) {
      if (p.pc?.connectionState === 'connected') return true;
    }
    return false;
  }

  // Drop a failed outgoing offer/answer attempt. Surface an error only when the
  // pilot has no working connection at all.
  _failAttempt(p, seq, pc) {
    const current = this._isCurrent(p, seq, pc);
    p.offerSeq++;
    if (current || p.pc === pc) this._resetPeerConnection(p);
    if (!this._hasConnectedPeer()) this._error = 'voice.err.failed';
  }

  async _startOffer(peerId) {
    const p = this._peers.get(peerId);
    if (!p || !this._joined || !this._localStream) return;
    p.makingOffer = true;
    const seq = ++p.offerSeq;
    try {
      const pc = this._newPeerConnection(p);
      if (!pc) return;
      const offer = await pc.createOffer();
      if (!this._isCurrent(p, seq, pc)) return;
      await pc.setLocalDescription(offer);
      await this._waitForIce(pc);
      if (!this._isCurrent(p, seq, pc)) return;
      const sdp = pc.localDescription?.sdp || offer?.sdp || '';
      if (!sdp) return;
      if (sdp.length > MAX_SDP_CHARS) {
        this._failAttempt(p, seq, pc);
        this._emit(true);
        return;
      }
      p.sdpSent = true;
      const sent = this._send({ k: 'offer', from: this.selfId, to: peerId, n: this._localName, c: this._localColor, muted: this._muted, sdp });
      if (!sent) {
        p.sdpSent = false;
        this._failAttempt(p, seq, pc);
        return;
      }
      this._flushLate(p);
    } catch { /* peer can retry later */ }
    finally {
      p.makingOffer = false;
      this._emit();
    }
  }

  async _handleOffer(p, sdp) {
    if (!this._joined || !this._localStream) return;
    const seq = ++p.offerSeq;
    const pc = this._newPeerConnection(p);
    if (!pc) return;
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp });
      if (!this._isCurrent(p, seq, pc)) return;
      await this._addQueuedIce(p, pc);
      const answer = await pc.createAnswer();
      if (!this._isCurrent(p, seq, pc)) return;
      await pc.setLocalDescription(answer);
      await this._waitForIce(pc);
      if (!this._isCurrent(p, seq, pc)) return;
      const outSdp = pc.localDescription?.sdp || answer?.sdp || '';
      if (!outSdp) return;
      if (outSdp.length > MAX_SDP_CHARS) {
        this._failAttempt(p, seq, pc);
        this._emit();
        return;
      }
      p.sdpSent = true;
      const sent = this._send({ k: 'answer', from: this.selfId, to: p.id, sdp: outSdp });
      if (!sent) {
        p.sdpSent = false;
        this._failAttempt(p, seq, pc);
      } else {
        this._flushLate(p);
      }
    } catch { /* ignore a broken negotiation; a fresh join signal retries */ }
    this._emit();
  }

  async _handleAnswer(p, sdp) {
    const pc = p.pc;
    if (!pc || pc.connectionState === 'closed' || pc.remoteDescription) return;
    try {
      await pc.setRemoteDescription({ type: 'answer', sdp });
      await this._addQueuedIce(p, pc);
    } catch { /* ignore */ }
    this._emit();
  }

  async _handleIce(p, cands) {
    const pc = p.pc;
    if (!pc || !Array.isArray(cands)) return;
    for (const cand of cands) {
      if (!pc.remoteDescription) {
        if (p.cands.length < 64) p.cands.push(cand);
        continue;
      }
      try { await pc.addIceCandidate(cand); } catch { /* ignore bad candidate */ }
    }
  }

  async _addQueuedIce(p, pc) {
    if (!p.cands.length) return;
    const queued = p.cands.splice(0);
    for (const cand of queued) {
      try { await pc.addIceCandidate(cand); } catch { /* ignore bad candidate */ }
    }
  }

  _flushLate(p) {
    if (p.lateTimer) { try { this._clearTimeout?.(p.lateTimer); } catch { /* ignore */ } p.lateTimer = null; }
    if (!p.late.length || !this._joined || !p.pc) return;
    const cands = p.late.splice(0, MAX_CANDS);
    this._send({ k: 'ice', from: this.selfId, to: p.id, cands });
    if (p.late.length && !p.lateTimer) {
      p.lateTimer = this._setTimeout(() => { p.lateTimer = null; this._flushLate(p); }, 250);
      if (p.lateTimer && typeof p.lateTimer.unref === 'function') p.lateTimer.unref();
    }
  }

  _scheduleRetry(p, pc, delayMs = 1500, allowDisconnected = false) {
    if (this.selfId >= p.id || p.retryTimer || !this._joined || p.makingOffer) return;
    p.retryTimer = this._setTimeout(() => {
      p.retryTimer = null;
      if (!this._joined || this._peers.get(p.id) !== p || p.pc !== pc || p.makingOffer) return;
      const st = pc?.connectionState;
      if (st === 'failed') { /* retry */ }
      else if (st === 'disconnected' && allowDisconnected) { /* retry */ }
      else return;
      p.offerSeq++;
      this._startOffer(p.id).catch(() => {});
    }, Math.max(50, Number(delayMs) || 1500));
    if (p.retryTimer && typeof p.retryTimer.unref === 'function') p.retryTimer.unref();
  }

  // -------------------------------------------------------------------------
  // Remote audio playback + speaking levels
  // -------------------------------------------------------------------------

  _attachRemoteAudio(p, stream) {
    try {
      if (p.audio) {
        try { p.audio.srcObject = stream; } catch { /* ignore */ }
        try {
          p.audio.muted = this._deafened;
          const r = p.audio.play?.();
          r?.catch?.(() => {});
        } catch { /* ignore */ }
        return;
      }
      let audio = null;
      if (this._createAudioElement) {
        audio = this._createAudioElement(stream);
        if (audio) {
          try { if (!audio.srcObject) audio.srcObject = stream; } catch { /* ignore */ }
        }
      } else if (this._document?.createElement) {
        audio = this._document.createElement('audio');
        try {
          audio.autoplay = true;
          audio.playsInline = true;
          audio.className = 'voice-audio';
          audio.setAttribute?.('playsinline', '');
          audio.srcObject = stream;
        } catch { /* ignore */ }
        const container = this._audioContainer || this._document.body || this._document.documentElement;
        try { container?.appendChild?.(audio); } catch { /* ignore */ }
      }
      if (!audio) return;
      try { audio.muted = this._deafened; } catch { /* ignore */ }
      try { const r = audio.play?.(); r?.catch?.(() => {}); } catch { /* ignore */ }
      p.audio = audio;
    } catch { /* audio playback is best effort */ }
  }

  _disconnectAnalyser(p) {
    try { p.sourceNode?.disconnect?.(); } catch { /* ignore */ }
    try { p.analyser?.disconnect?.(); } catch { /* ignore */ }
    p.sourceNode = null;
    p.analyser = null;
  }

  _removeAudio(p) {
    this._disconnectAnalyser(p);
    const audio = p.audio;
    p.audio = null;
    if (!audio) return;
    try { audio.pause?.(); } catch { /* ignore */ }
    try { audio.srcObject = null; } catch { /* ignore */ }
    try { audio.remove?.(); } catch { /* ignore */ }
  }

  _startSpeaking() {
    if (this._pollTimer || !this._AudioContextCtor) return;
    try {
      const ctx = new this._AudioContextCtor();
      this._audioCtx = ctx;
      try { const r = ctx.resume?.(); r?.catch?.(() => {}); } catch { /* ignore */ }
      this._speakBuf = typeof Uint8Array === 'function' ? new Uint8Array(256) : null;
      this._pollTimer = this._setInterval(() => {
        if (!this._joined) return;
        const now = this._now();
        let changed = false;
        for (const p of this._peers.values()) {
          let level = 0;
          if (p.analyser && this._speakBuf) {
            try {
              p.analyser.getByteTimeDomainData(this._speakBuf);
              let sum = 0;
              for (let i = 0; i < this._speakBuf.length; i++) {
                const d = this._speakBuf[i] - 128;
                sum += d * d;
              }
              level = Math.sqrt(sum / this._speakBuf.length);
            } catch { level = 0; }
          }
          if (level > this._speakThreshold) p.speakingUntil = now + this._speakHoldMs;
          const speaking = p.speakingUntil > now;
          if (p.speaking !== speaking) { p.speaking = speaking; changed = true; }
        }
        if (changed) this._emit();
      }, this._speakPollMs);
      if (this._pollTimer && typeof this._pollTimer.unref === 'function') this._pollTimer.unref();
    } catch {
      this._audioCtx = null;
      this._pollTimer = null;
    }
  }

  _watchRemoteAudio(p, stream) {
    if (!stream || !this._audioCtx) return;
    try {
      const source = this._audioCtx.createMediaStreamSource(stream);
      const analyser = this._audioCtx.createAnalyser();
      try { analyser.fftSize = 512; analyser.smoothingTimeConstant = 0.4; } catch { /* ignore */ }
      source.connect(analyser);
      p.sourceNode = source;
      p.analyser = analyser;
    } catch { p.sourceNode = null; p.analyser = null; }
  }
}
