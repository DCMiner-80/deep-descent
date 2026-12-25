// Voice chat engine tests: signaling validation, ICE config, handshake, mute/deafen,
// presence pruning, peer cap, reconnection and batched late ICE candidates.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VoiceChat, VOICE_SIGNAL_EVENT, DEFAULT_ICE_SERVERS, VOICE_MAX_PILOTS,
  normalizeIceServers, voiceErrorMessage, validateVoiceSignal,
} from '../src/client/voice.js';

class FakeTrack {
  constructor(kind = 'audio') { this.kind = kind; this.enabled = true; this.stopped = false; }
  stop() { this.stopped = true; }
}

class FakeStream {
  constructor(tracks = []) { this.tracks = tracks; }
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
}

function makeMedia({ fail = null } = {}) {
  const calls = [];
  const tracks = [];
  const mediaDevices = {
    async getUserMedia(constraints) {
      calls.push(constraints);
      if (fail) throw fail;
      const track = new FakeTrack('audio');
      tracks.push(track);
      return new FakeStream([track]);
    },
  };
  return { mediaDevices, calls, tracks };
}

function makePcClass() {
  const instances = [];
  class FakePC {
    constructor(config) {
      this.config = config;
      this.connectionState = 'new';
      this.iceGatheringState = 'new';
      this.localDescription = null;
      this.remoteDescription = null;
      this.addedTracks = [];
      this.addedCandidates = [];
      this.closed = false;
      this.listeners = new Map();
      instances.push(this);
    }
    addTrack(track, stream) { this.addedTracks.push({ track, stream }); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.set(type, (this.listeners.get(type) || []).filter((f) => f !== fn));
    }
    emit(type) { for (const fn of [...(this.listeners.get(type) || [])]) fn(); }
    async createOffer() { return { type: 'offer', sdp: 'offer-sdp' }; }
    async createAnswer() { return { type: 'answer', sdp: 'answer-sdp' }; }
    async setLocalDescription(desc) {
      this.localDescription = desc;
      this.iceGatheringState = 'complete';
      queueMicrotask(() => this.emit('icegatheringstatechange'));
    }
    async setRemoteDescription(desc) { this.remoteDescription = desc; }
    async addIceCandidate(cand) { this.addedCandidates.push(cand); }
    close() { this.closed = true; this.connectionState = 'closed'; }
    pushRemoteTrack(stream) { this.ontrack?.({ streams: [stream], track: stream.getTracks()[0] }); }
    pushCandidate(candidate) { this.onicecandidate?.({ candidate }); }
    markConnected() { this.connectionState = 'connected'; this.onconnectionstatechange?.({}); }
  }
  return { FakePC, instances };
}

function makeDoc() {
  const created = [];
  const body = {
    children: [],
    appendChild(el) { this.children.push(el); el.parent = this; return el; },
  };
  const doc = {
    body,
    createElement(tag) {
      const el = {
        tag, srcObject: null, muted: false, autoplay: false, playsInline: false, className: '', paused: false, played: 0, attrs: {}, parent: null,
        play() { this.played++; return Promise.resolve(); },
        pause() { this.paused = true; },
        remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; },
        setAttribute(k, v) { this.attrs[k] = v; },
      };
      created.push(el);
      return el;
    },
  };
  return { doc, body, created };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settle(n = 6) { for (let i = 0; i < n; i++) await tick(); }

function makeNet() {
  const clients = new Map();
  const log = [];
  function make(id, { ctor = {}, media = makeMedia(), pc = makePcClass(), doc = makeDoc() } = {}) {
    const client = { vc: null, media, pcs: pc.instances, doc };
    const vc = new VoiceChat({
      selfId: id,
      mediaDevices: media.mediaDevices,
      RTCPeerConnection: pc.FakePC,
      document: doc.doc,
      ...ctor,
      signal: (data) => {
        const copy = JSON.parse(JSON.stringify(data));
        log.push({ from: id, ...copy });
        for (const [otherId, other] of clients) {
          if (otherId === id) continue;
          queueMicrotask(() => other.vc.handleSignal(JSON.parse(JSON.stringify(copy))));
        }
        return true;
      },
    });
    client.vc = vc;
    clients.set(id, client);
    return client;
  }
  return { make, log, clients };
}

test('normalizeIceServers keeps valid STUN/TURN entries and falls back to defaults', () => {
  assert.equal(VOICE_SIGNAL_EVENT, 'voice');
  const defaults = normalizeIceServers(null);
  assert.deepEqual(defaults, DEFAULT_ICE_SERVERS);
  assert.notEqual(defaults, DEFAULT_ICE_SERVERS, 'returns a copy');
  assert.notEqual(defaults[0], DEFAULT_ICE_SERVERS[0]);

  const mixed = normalizeIceServers({
    iceServers: [
      { urls: ['stun:stun.example.org:3478', 'http://bad.example', 'turn:turn.example.org:3478', 'stun:stun.example.org:3478'] },
      { urls: 'stun:stun2.example.org:3478' },
      { urls: ['turn:onlyturn.example.org:3478'] },
      { urls: ['turns:relay.example.org:5349'], username: 'user', credential: 'pass' },
      { urls: ['stun:stun3.example.org:3478'] },
      { urls: ['stun:stun4.example.org:3478'] },
      { urls: ['stun:stun5.example.org:3478'] },
    ],
  });
  assert.equal(mixed.length, 4, 'at most four entries');
  assert.deepEqual(mixed[0], { urls: ['stun:stun.example.org:3478'] }, 'TURN without credentials is dropped, http is dropped, duplicates removed');
  assert.deepEqual(mixed[1], { urls: ['stun:stun2.example.org:3478'] }, 'single URL string is accepted');
  assert.deepEqual(mixed[2], { urls: ['turns:relay.example.org:5349'], username: 'user', credential: 'pass' });
  assert.deepEqual(mixed[3], { urls: ['stun:stun3.example.org:3478'] });

  const rawArray = normalizeIceServers([{ urls: ['stun:stun.array.example.org:3478'] }]);
  assert.deepEqual(rawArray, [{ urls: ['stun:stun.array.example.org:3478'] }]);
  assert.deepEqual(normalizeIceServers({ iceServers: [{ urls: ['not a url'] }] }), DEFAULT_ICE_SERVERS);
});

test('voiceErrorMessage maps microphone errors to translation keys', () => {
  assert.equal(voiceErrorMessage({ name: 'NotAllowedError' }), 'voice.err.denied');
  assert.equal(voiceErrorMessage({ name: 'PermissionDeniedError' }), 'voice.err.denied');
  assert.equal(voiceErrorMessage({ name: 'NotFoundError' }), 'voice.err.noMic');
  assert.equal(voiceErrorMessage({ name: 'DevicesNotFoundError' }), 'voice.err.noMic');
  assert.equal(voiceErrorMessage({ name: 'NotReadableError' }), 'voice.err.busy');
  assert.equal(voiceErrorMessage({ name: 'TrackStartError' }), 'voice.err.busy');
  assert.equal(voiceErrorMessage({ name: 'SecurityError' }), 'voice.err.insecure');
  assert.equal(voiceErrorMessage(new Error('boom')), 'voice.err.failed');
  assert.equal(voiceErrorMessage(null), 'voice.err.failed');
  assert.equal(voiceErrorMessage({ name: 'NotAllowedError' }, { isSecureContext: false }), 'voice.err.insecure');
});

test('validateVoiceSignal accepts safe signals and rejects malformed or oversized ones', () => {
  const join = validateVoiceSignal({ k: 'join', from: 'p-a', n: 'Bad\u0000Name<script>', c: 'red', muted: 1, extra: 'drop' });
  assert.deepEqual(join, { k: 'join', from: 'p-a', n: 'BadName<script>', c: '#7fe6ff', muted: false });
  assert.ok(!('extra' in join), 'unknown fields are dropped');

  const offer = validateVoiceSignal({ k: 'offer', from: 'p-a', to: 'p-b', n: 'Alice', c: '#00ccff', muted: true, sdp: 'v=0 offer' });
  assert.deepEqual(offer, { k: 'offer', from: 'p-a', to: 'p-b', n: 'Alice', c: '#00ccff', muted: true, sdp: 'v=0 offer' });

  assert.deepEqual(validateVoiceSignal({ k: 'leave', from: 'p-a' }), { k: 'leave', from: 'p-a' });
  assert.deepEqual(validateVoiceSignal({ k: 'state', from: 'p-a', muted: 'yes' }), { k: 'state', from: 'p-a', muted: false });
  assert.deepEqual(validateVoiceSignal({ k: 'answer', from: 'p-b', to: 'p-a', sdp: 'v=0 answer' }), { k: 'answer', from: 'p-b', to: 'p-a', sdp: 'v=0 answer' });

  const ice = validateVoiceSignal({
    k: 'ice', from: 'p-a', to: 'p-b',
    cands: [{ candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'ufrag' }],
  });
  assert.equal(ice.k, 'ice');
  assert.deepEqual(ice.cands, [{ candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'ufrag' }]);

  assert.equal(validateVoiceSignal(null), null);
  assert.equal(validateVoiceSignal('join'), null);
  assert.equal(validateVoiceSignal([]), null);
  assert.equal(validateVoiceSignal({ k: 'shout', from: 'p-a' }), null);
  assert.equal(validateVoiceSignal({ k: 'join', from: 'p a!' }), null);
  assert.equal(validateVoiceSignal({ k: 'join', from: 'p-a', to: 'p b' }), null);
  assert.equal(validateVoiceSignal({ k: 'offer', from: 'p-a', sdp: 'v=0' }), null, 'offer needs a target');
  assert.equal(validateVoiceSignal({ k: 'answer', from: 'p-a', to: 'p-b', sdp: 'x'.repeat(12001) }), null, 'oversized SDP');
  assert.equal(validateVoiceSignal({ k: 'offer', from: 'p-a', to: 'p-b', sdp: '' }), null);
  assert.equal(validateVoiceSignal({ k: 'ice', from: 'p-a', to: 'p-b', cands: Array.from({ length: 9 }, () => ({ candidate: 'c' })) }), null, 'too many candidates');
  assert.equal(validateVoiceSignal({ k: 'ice', from: 'p-a', to: 'p-b', cands: [{ candidate: '' }] }), null);
  assert.equal(validateVoiceSignal({ k: 'ice', from: 'p-a', cands: [{ candidate: 'c' }] }), null);
});

test('unsupported or insecure browsers fail join with a clear error', async () => {
  const unsupported = new VoiceChat({ selfId: 'p-a', mediaDevices: {}, RTCPeerConnection: undefined });
  assert.equal(unsupported.supported, false);
  assert.equal(await unsupported.join({ name: 'Alice' }), false);
  let snap = unsupported.getSnapshot();
  assert.equal(snap.joined, false);
  assert.equal(snap.connecting, false);
  assert.equal(snap.error, 'voice.err.unsupported');

  const insecure = new VoiceChat({ selfId: 'p-a', isSecureContext: false, mediaDevices: makeMedia().mediaDevices, RTCPeerConnection: makePcClass().FakePC });
  assert.equal(insecure.supported, false);
  assert.equal(await insecure.join({ name: 'Alice' }), false);
  snap = insecure.getSnapshot();
  assert.equal(snap.error, 'voice.err.insecure');
});

test('a rejected microphone request returns false with the mapped error', async () => {
  const err = new Error('blocked');
  err.name = 'NotAllowedError';
  const media = makeMedia({ fail: err });
  const vc = new VoiceChat({ selfId: 'p-a', mediaDevices: media.mediaDevices, RTCPeerConnection: makePcClass().FakePC, document: makeDoc().doc });
  const ok = await vc.join({ name: 'Alice' });
  assert.equal(ok, false);
  const snap = vc.getSnapshot();
  assert.equal(snap.joined, false);
  assert.equal(snap.connecting, false);
  assert.equal(snap.muted, false);
  assert.equal(snap.error, 'voice.err.denied');
  assert.equal(media.calls.length, 1);
  assert.equal(media.calls[0].video, false);
  assert.equal(media.calls[0].audio.echoCancellation, true);
  assert.equal(vc.joined, false);
});

test('join loads ICE servers from the config callback and falls back to STUN defaults on failure', async () => {
  const pcs = makePcClass();
  let fetched = 0;
  const vc = new VoiceChat({
    selfId: 'p-a', mediaDevices: makeMedia().mediaDevices, RTCPeerConnection: pcs.FakePC, document: makeDoc().doc, signal: () => true,
    fetchIceConfig: async () => {
      fetched++;
      return { iceServers: [{ urls: ['stun:stun.example.org:3478'] }, { urls: ['turn:turn.example.org:3478'], username: 'u', credential: 'p' }] };
    },
  });
  await vc.join({ name: 'Alice' });
  assert.equal(fetched, 1);
  vc.handleSignal({ k: 'join', from: 'p-b', n: 'Bob', c: '#00ccff', muted: false });
  await settle();
  assert.equal(pcs.instances.length, 1);
  assert.deepEqual(pcs.instances[0].config.iceServers[0], { urls: ['stun:stun.example.org:3478'] });
  assert.equal(pcs.instances[0].config.iceServers[1].username, 'u');
  vc.leave();

  const pcs2 = makePcClass();
  const vc2 = new VoiceChat({
    selfId: 'p-a', mediaDevices: makeMedia().mediaDevices, RTCPeerConnection: pcs2.FakePC, signal: () => true,
    fetchIceConfig: async () => { throw new Error('network down'); },
  });
  await vc2.join({ name: 'Alice' });
  vc2.handleSignal({ k: 'join', from: 'p-b', n: 'Bob', c: '#00ccff', muted: false });
  await settle();
  assert.ok(pcs2.instances[0].config.iceServers[0].urls.includes('stun:stun.cloudflare.com:3478'));
  vc2.leave();
});

test('two pilots complete one offer/answer handshake, attach remote audio and report connected', async () => {
  const net = makeNet();
  const statesA = [];
  const a = net.make('p-a', { ctor: { onState: (s) => statesA.push(s) } });
  const b = net.make('p-b');
  const [okA, okB] = await Promise.all([a.vc.join({ name: 'Alice', color: '#ff8800' }), b.vc.join({ name: 'Bob', color: '#00ccff' })]);
  assert.equal(okA, true);
  assert.equal(okB, true);
  await settle();

  const offers = net.log.filter((m) => m.k === 'offer');
  const answers = net.log.filter((m) => m.k === 'answer');
  assert.equal(offers.length, 1, 'exactly one offer (no glare)');
  assert.equal(answers.length, 1, 'exactly one answer');
  assert.equal(offers[0].from, 'p-a', 'the smaller pid offers');
  assert.equal(offers[0].to, 'p-b');
  assert.equal(answers[0].from, 'p-b');
  assert.equal(answers[0].to, 'p-a');
  assert.ok(net.log.length <= 8, `signaling stays small (${net.log.length} messages)`);
  assert.equal(net.log.filter((m) => m.k === 'ice').length, 0, 'no trickle spam');
  assert.equal(a.pcs.length, 1);
  assert.equal(b.pcs.length, 1);
  const pcA = a.pcs[0];
  const pcB = b.pcs[0];
  assert.equal(pcA.addedTracks.length, 1, 'local mic track added');
  assert.equal(pcB.addedTracks.length, 1);
  assert.equal(pcA.localDescription?.type, 'offer');
  assert.equal(pcA.remoteDescription?.type, 'answer');
  assert.equal(pcB.localDescription?.type, 'answer');
  assert.equal(pcB.remoteDescription?.type, 'offer');
  assert.ok(pcA.config.iceServers[0].urls[0].startsWith('stun:'));

  // Simulate the transports connecting and delivering the remote audio tracks.
  const streamForA = new FakeStream([new FakeTrack('audio')]);
  const streamForB = new FakeStream([new FakeTrack('audio')]);
  pcA.pushRemoteTrack(streamForA);
  pcB.pushRemoteTrack(streamForB);
  pcA.markConnected();
  pcB.markConnected();
  await settle();

  const snapA = a.vc.getSnapshot();
  const snapB = b.vc.getSnapshot();
  assert.equal(snapA.joined, true);
  assert.equal(snapA.count, 2);
  assert.equal(snapA.peers[0].self, true);
  assert.equal(snapA.peers[0].name, 'Alice');
  assert.equal(snapA.peers[0].color, '#ff8800');
  assert.equal(snapA.peers[1].id, 'p-b');
  assert.equal(snapA.peers[1].name, 'Bob');
  assert.equal(snapA.peers[1].connected, true);
  assert.equal(snapA.peers[1].self, false);
  assert.equal(snapB.peers[1].name, 'Alice');
  assert.equal(snapB.peers[1].connected, true);

  assert.equal(a.doc.body.children.length, 1, 'remote audio element attached');
  assert.equal(a.doc.body.children[0].tag, 'audio');
  assert.equal(a.doc.body.children[0].srcObject, streamForA);
  assert.equal(a.doc.body.children[0].played, 1);
  assert.equal(a.doc.body.children[0].muted, false);
  assert.equal(b.doc.body.children[0].srcObject, streamForB);

  assert.equal(statesA[0].connecting, true);
  assert.equal(statesA[0].joined, false);
  assert.equal(statesA[statesA.length - 1].joined, true);
  assert.equal(statesA[statesA.length - 1].count, 2);

  a.vc.leave();
  b.vc.leave();
});

test('mute toggles the mic track and peers see it; deafen mutes remote audio locally', async () => {
  const net = makeNet();
  const a = net.make('p-a');
  const b = net.make('p-b');
  await a.vc.join({ name: 'Alice' });
  await b.vc.join({ name: 'Bob' });
  await settle();
  a.pcs[0].pushRemoteTrack(new FakeStream([new FakeTrack('audio')]));
  assert.equal(a.doc.body.children.length, 1);

  assert.equal(a.vc.setMuted(false), false, 'no change when already unmuted');
  assert.equal(a.vc.toggleMute(), true);
  assert.equal(a.media.tracks[0].enabled, false, 'local mic track disabled');
  await settle();
  assert.equal(a.vc.getSnapshot().muted, true);
  assert.equal(a.vc.getSnapshot().peers[0].muted, true);
  assert.equal(b.vc.getSnapshot().peers.find((p) => p.id === 'p-a').muted, true);

  assert.equal(a.vc.toggleMute(), false);
  assert.equal(a.media.tracks[0].enabled, true);
  await settle();
  assert.equal(b.vc.getSnapshot().peers.find((p) => p.id === 'p-a').muted, false);

  assert.equal(a.vc.setDeafened(true), true);
  assert.equal(a.doc.body.children[0].muted, true, 'remote audio muted');
  assert.equal(a.vc.getSnapshot().deafened, true);
  assert.equal(a.vc.toggleDeafen(), false);
  assert.equal(a.doc.body.children[0].muted, false);
  assert.equal(a.vc.getSnapshot().deafened, false);

  a.vc.leave();
  b.vc.leave();
});

test('leave broadcasts, closes peer connections, stops the mic and removes audio on both sides', async () => {
  const net = makeNet();
  const a = net.make('p-a');
  const b = net.make('p-b');
  await a.vc.join({ name: 'Alice' });
  await b.vc.join({ name: 'Bob' });
  await settle();
  a.pcs[0].pushRemoteTrack(new FakeStream([new FakeTrack('audio')]));
  b.pcs[0].pushRemoteTrack(new FakeStream([new FakeTrack('audio')]));
  assert.equal(a.doc.body.children.length, 1);
  assert.equal(b.doc.body.children.length, 1);

  a.vc.leave();
  await settle();
  assert.equal(a.vc.joined, false);
  const snapA = a.vc.getSnapshot();
  assert.deepEqual(snapA.peers, []);
  assert.equal(snapA.count, 0);
  assert.equal(snapA.joined, false);
  assert.equal(a.pcs[0].closed, true);
  assert.equal(a.media.tracks[0].stopped, true);
  assert.equal(a.doc.body.children.length, 0);
  assert.ok(net.log.some((m) => m.k === 'leave' && m.from === 'p-a'), 'leave signal sent');

  const snapB = b.vc.getSnapshot();
  assert.equal(snapB.count, 1);
  assert.ok(!snapB.peers.some((p) => p.id === 'p-a'));
  assert.equal(b.pcs[0].closed, true, 'peer closes the connection when a pilot leaves');
  assert.equal(b.doc.body.children.length, 0, 'peer removes the remote audio element');
  assert.equal(b.vc.joined, true);
  b.vc.leave();
  assert.equal(b.media.tracks[0].stopped, true);
});

test('presence updates prune removed voice peers after a grace window and ignore an early empty presence', async () => {
  const net = makeNet();
  const a = net.make('p-a', { ctor: { presenceGraceMs: 5 } });
  await a.vc.join({ name: 'Alice' });
  a.vc.handleSignal({ k: 'join', from: 'p-b', n: 'Bob', c: '#00ccff', muted: false });
  a.vc.handleSignal({ k: 'join', from: 'p-c', n: 'Cara', c: '#ff0000', muted: false });
  await settle();
  assert.equal(a.vc.getSnapshot().count, 3);
  const pcForB = a.pcs[0];

  a.vc.handlePresence([]);
  assert.equal(a.vc.getSnapshot().count, 3, 'empty presence before any snapshot does not prune');
  a.vc.handlePresence([{ data: { i: 'p-a', n: 'Alice' } }, { data: { i: 'p-b', n: 'Bob' } }]);
  let snap = a.vc.getSnapshot();
  assert.equal(snap.count, 3, 'missing pilot is kept during the grace window');
  assert.equal(snap.peers.find((p) => p.id === 'p-b').name, 'Bob');
  await new Promise((resolve) => setTimeout(resolve, 30));
  snap = a.vc.getSnapshot();
  assert.equal(snap.count, 2);
  assert.ok(!snap.peers.some((p) => p.id === 'p-c'), 'pilot missing from presence is dropped after the grace window');
  assert.equal(pcForB.closed, false, 'remaining peer keeps its connection');
  assert.ok(a.pcs[1].closed, 'removed peer connection is closed');

  a.vc.handlePresence(null);
  assert.equal(a.vc.getSnapshot().count, 2, 'non-array presence is ignored');

  a.vc.handlePresence([{ data: { i: 'p-a', n: 'Alice' } }]);
  assert.equal(a.vc.getSnapshot().count, 2, 'last remote peer is kept during the grace window');
  await new Promise((resolve) => setTimeout(resolve, 30));
  snap = a.vc.getSnapshot();
  assert.equal(snap.count, 1, 'last remote peer pruned when presence is only self');
  assert.equal(pcForB.closed, true);
  a.vc.leave();
});

test('blocked pilots cannot join voice and the room caps at eight pilots', async () => {
  const vc = new VoiceChat({
    selfId: 'p-0', mediaDevices: makeMedia().mediaDevices, RTCPeerConnection: makePcClass().FakePC, document: makeDoc().doc,
    isPeerBlocked: (name) => name === 'Mallory', signal: () => true,
  });
  await vc.join({ name: 'Host' });
  vc.handleSignal({ k: 'join', from: 'p-m', n: 'Mallory', c: '#ff0000', muted: false });
  assert.ok(!vc.getSnapshot().peers.some((p) => p.name === 'Mallory'), 'blocked pilot is ignored');
  vc.handleSignal({ k: 'offer', from: 'p-m2', to: 'p-0', n: 'Mallory', c: '#ff0000', muted: false, sdp: 'v=0 blocked' });
  assert.ok(!vc.getSnapshot().peers.some((p) => p.name === 'Mallory'), 'blocked offer is ignored');

  for (let i = 1; i <= 8; i++) vc.handleSignal({ k: 'join', from: `p-${i}`, n: `Pilot${i}`, c: '#00ccff', muted: false });
  await settle();
  const snap = vc.getSnapshot();
  assert.equal(VOICE_MAX_PILOTS, 8);
  assert.equal(snap.count, 8, 'self plus seven remote pilots');
  assert.ok(snap.peers.some((p) => p.id === 'p-7'));
  assert.ok(!snap.peers.some((p) => p.id === 'p-8'), 'the eighth remote pilot is ignored');
  vc.leave();
});

test('handleSocketReady re-announces voice with one join broadcast; leave stops it', async () => {
  const events = [];
  const media = makeMedia();
  const vc = new VoiceChat({
    selfId: 'p-a', mediaDevices: media.mediaDevices, RTCPeerConnection: makePcClass().FakePC, document: makeDoc().doc,
    signal: (data) => { events.push(JSON.parse(JSON.stringify(data))); return true; },
  });
  vc.handleSocketReady();
  assert.equal(events.length, 0, 'nothing to announce before joining');
  await vc.join({ name: 'Alice' });
  assert.equal(events.length, 1);
  assert.equal(events[0].k, 'join');
  events.length = 0;
  vc.handleSocketReady();
  assert.equal(events.length, 1, 'one join broadcast after reconnect');
  assert.equal(events[0].k, 'join');
  assert.equal(events[0].from, 'p-a');
  assert.equal(events[0].n, 'Alice');
  assert.equal(vc.getSnapshot().count, 1, 're-announcing keeps state');
  vc.leave();
  events.length = 0;
  vc.handleSocketReady();
  assert.equal(events.length, 0, 'no announcement after leave');
});

test('late ICE candidates are batched, never sent one message per candidate', async () => {
  const net = makeNet();
  const a = net.make('p-a');
  const b = net.make('p-b');
  await a.vc.join({ name: 'Alice' });
  await b.vc.join({ name: 'Bob' });
  await settle();
  net.log.length = 0;
  const pcA = a.pcs[0];
  const pcB = b.pcs[0];
  const cand = (i) => ({ candidate: `candidate:${i} 1 udp 2122260223 192.168.1.${i} 50000 typ host`, sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'abcd' });

  pcA.pushCandidate(cand(1));
  pcA.pushCandidate(cand(2));
  pcA.pushCandidate(cand(3));
  await settle();
  assert.equal(net.log.filter((m) => m.k === 'ice').length, 0, 'candidates wait for the batch window');
  await new Promise((resolve) => setTimeout(resolve, 320));
  await settle();
  const iceMsgs = net.log.filter((m) => m.k === 'ice');
  assert.equal(iceMsgs.length, 1, 'three candidates go in one message');
  assert.equal(iceMsgs[0].to, 'p-b');
  assert.equal(iceMsgs[0].from, 'p-a');
  assert.equal(iceMsgs[0].cands.length, 3);
  assert.equal(pcB.addedCandidates.length, 3, 'peer applied every candidate');

  net.log.length = 0;
  pcB.addedCandidates.length = 0;
  for (let i = 0; i < 10; i++) pcA.pushCandidate(cand(10 + i));
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 320));
  await settle();
  const batches = net.log.filter((m) => m.k === 'ice');
  assert.ok(batches.length <= 2, `ten candidates use at most two messages (got ${batches.length})`);
  assert.equal(batches.reduce((n, m) => n + m.cands.length, 0), 10);
  assert.equal(pcB.addedCandidates.length, 10);

  a.vc.leave();
  b.vc.leave();
});

test('speaking flags follow remote audio level and clear after the hold window', async () => {
  let level = 0;
  let poll = null;
  let now = 1000;
  class FakeAnalyser {
    getByteTimeDomainData(buf) { for (let i = 0; i < buf.length; i++) buf[i] = 128 + level; }
  }
  class FakeAudioContext {
    constructor() { this.closed = false; }
    resume() { return Promise.resolve(); }
    close() { this.closed = true; return Promise.resolve(); }
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() { return new FakeAnalyser(); }
  }
  const net = makeNet();
  const a = net.make('p-a', {
    ctor: {
      AudioContext: FakeAudioContext,
      setInterval: (fn) => { poll = fn; return 1; },
      clearInterval: () => { poll = null; },
      now: () => now,
      speakHoldMs: 100,
    },
  });
  const b = net.make('p-b');
  await a.vc.join({ name: 'Alice' });
  await b.vc.join({ name: 'Bob' });
  await settle();
  assert.equal(typeof poll, 'function', 'speaking poll timer registered');
  a.pcs[0].pushRemoteTrack(new FakeStream([new FakeTrack('audio')]));
  assert.equal(a.vc.getSnapshot().peers.find((p) => p.id === 'p-b').speaking, false);

  level = 20;
  poll();
  assert.equal(a.vc.getSnapshot().peers.find((p) => p.id === 'p-b').speaking, true);
  level = 0;
  now = 1050;
  poll();
  assert.equal(a.vc.getSnapshot().peers.find((p) => p.id === 'p-b').speaking, true, 'short pause keeps the speaking flag');
  now = 1200;
  poll();
  assert.equal(a.vc.getSnapshot().peers.find((p) => p.id === 'p-b').speaking, false, 'flag clears after the hold window');

  a.vc.leave();
  assert.equal(poll, null, 'leave clears the speaking timer');
  b.vc.leave();
});

test('a pilot whose socket renews gets a fresh offer even when its old connection still looks healthy', async () => {
  const net = makeNet();
  const a = net.make('p-a', { ctor: { presenceGraceMs: 60 } });
  const b = net.make('p-b', { ctor: { presenceGraceMs: 60 } });
  await a.vc.join({ name: 'Alice' });
  await b.vc.join({ name: 'Bob' });
  await settle();
  const presenceBoth = [{ data: { i: 'p-a', n: 'Alice' } }, { data: { i: 'p-b', n: 'Bob' } }];
  a.vc.handlePresence(presenceBoth);
  b.vc.handlePresence(presenceBoth);
  a.pcs[0].markConnected();
  b.pcs[0].markConnected();
  a.pcs[0].pushRemoteTrack(new FakeStream([new FakeTrack('audio')]));
  b.pcs[0].pushRemoteTrack(new FakeStream([new FakeTrack('audio')]));
  await settle();
  assert.equal(a.vc.getSnapshot().peers.find((p) => p.id === 'p-b').connected, true);
  const offersBefore = net.log.filter((m) => m.k === 'offer').length;
  const answersBefore = net.log.filter((m) => m.k === 'answer').length;

  // A's realtime socket renews: B first sees a presence snapshot without A, then A announces itself.
  b.vc.handlePresence([{ data: { i: 'p-b', n: 'Bob' } }]);
  assert.equal(b.vc.getSnapshot().count, 2, 'peer kept during the presence grace window');
  assert.equal(b.pcs[0].closed, false, 'no teardown during the grace window');
  a.vc.handleSocketReady();
  await settle(12);

  assert.equal(b.vc.getSnapshot().count, 2, 'fresh join cancels the grace timer');
  const offers = net.log.filter((m) => m.k === 'offer');
  const answers = net.log.filter((m) => m.k === 'answer');
  assert.equal(offers.length, offersBefore + 1, 'smaller pid sends one fresh offer');
  assert.equal(offers[offers.length - 1].from, 'p-a');
  assert.equal(offers[offers.length - 1].to, 'p-b');
  assert.equal(answers.length, answersBefore + 1, 'the other pilot answers the fresh offer');
  assert.equal(a.pcs.length, 2);
  assert.equal(b.pcs.length, 2);
  assert.equal(a.pcs[0].closed, true, 'old offerer connection closed');
  assert.equal(b.pcs[0].closed, true, 'old answerer connection closed');

  a.pcs[1].markConnected();
  b.pcs[1].markConnected();
  a.pcs[1].pushRemoteTrack(new FakeStream([new FakeTrack('audio')]));
  b.pcs[1].pushRemoteTrack(new FakeStream([new FakeTrack('audio')]));
  await settle();
  assert.equal(a.vc.getSnapshot().peers.find((p) => p.id === 'p-b').connected, true);
  assert.equal(b.vc.getSnapshot().peers.find((p) => p.id === 'p-a').connected, true);
  assert.equal(a.doc.body.children.length, 1, 'one remote audio element after renegotiation');
  assert.equal(b.doc.body.children.length, 1);
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(b.vc.getSnapshot().count, 2, 'peer stays after the old grace deadline');
  a.vc.leave();
  b.vc.leave();
});

test('presence grace prune drops a vanished peer after the window, and a fresh join cancels it', async () => {
  const net = makeNet();
  const a = net.make('p-a', { ctor: { presenceGraceMs: 25 } });
  const b = net.make('p-b', { ctor: { presenceGraceMs: 25 } });
  await a.vc.join({ name: 'Alice' });
  await b.vc.join({ name: 'Bob' });
  await settle();
  const presenceBoth = [{ data: { i: 'p-a', n: 'Alice' } }, { data: { i: 'p-b', n: 'Bob' } }];
  a.vc.handlePresence(presenceBoth);
  b.vc.handlePresence(presenceBoth);
  assert.equal(a.vc.getSnapshot().count, 2);

  a.vc.handlePresence([{ data: { i: 'p-a', n: 'Alice' } }]);
  assert.equal(a.vc.getSnapshot().count, 2, 'kept during the grace window');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(a.vc.getSnapshot().count, 1, 'dropped after the grace window');
  assert.ok(a.pcs.every((pc) => pc.closed), 'connection closed on prune');

  a.vc.handlePresence(presenceBoth);
  b.vc.handleSocketReady();
  await settle(10);
  assert.equal(a.vc.getSnapshot().count, 2, 'peer returns');
  const pcsBefore = a.pcs.length;
  a.vc.handlePresence([{ data: { i: 'p-a', n: 'Alice' } }]);
  b.vc.handleSocketReady();
  await settle(10);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(a.vc.getSnapshot().count, 2, 'fresh join cancels the pending grace prune');
  assert.equal(a.pcs.length, pcsBefore, 'healthy peer is not renegotiated by a broadcast join');
  a.vc.leave();
  b.vc.leave();
});

test('enforceBlocks drops connected pilots that become blocked and presence names beat signal names', async () => {
  let blockedNames = new Set();
  const net = makeNet();
  const a = net.make('p-a', { ctor: { isPeerBlocked: (name) => blockedNames.has(name) } });
  const b = net.make('p-b');
  await a.vc.join({ name: 'Alice' });
  await b.vc.join({ name: 'Bob' });
  await settle();
  const presenceBoth = [{ data: { i: 'p-a', n: 'Alice' } }, { data: { i: 'p-b', n: 'Bob' } }];
  const presenceSelf = [{ data: { i: 'p-a', n: 'Alice' } }];
  a.vc.handlePresence(presenceBoth);
  assert.equal(a.vc.getSnapshot().count, 2);
  a.pcs[0].pushRemoteTrack(new FakeStream([new FakeTrack('audio')]));

  blockedNames = new Set(['Bob']);
  assert.equal(a.vc.enforceBlocks(), true, 'blocks the connected pilot');
  assert.equal(a.vc.getSnapshot().count, 1);
  assert.equal(a.pcs[0].closed, true, 'connection closed');
  assert.equal(a.doc.body.children.length, 0, 'remote audio removed');

  a.vc.handlePresence(presenceBoth);
  a.vc.handleSignal({ k: 'join', from: 'p-b', n: 'Innocent', c: '#00ccff', muted: false });
  assert.equal(a.vc.getSnapshot().count, 1, 'presence name is used for the block check, not the signal name');
  a.vc.handleSignal({ k: 'offer', from: 'p-b', to: 'p-a', n: 'Innocent', c: '#00ccff', muted: false, sdp: 'v=0 x' });
  assert.equal(a.vc.getSnapshot().count, 1, 'offer with a fake name is ignored too');

  blockedNames = new Set();
  a.vc.handlePresence(presenceBoth);
  a.vc.handleSignal({ k: 'join', from: 'p-b', n: 'Bob', c: '#00ccff', muted: false });
  await settle();
  assert.equal(a.vc.getSnapshot().count, 2, 'unblocked pilot connects again');
  assert.equal(a.vc.getSnapshot().peers.find((p) => p.id === 'p-b').name, 'Bob');
  a.vc.handleSignal({ k: 'join', from: 'p-b', n: 'NotBob', c: '#00ccff', muted: false });
  assert.equal(a.vc.getSnapshot().peers.find((p) => p.id === 'p-b').name, 'Bob', 'signal cannot rename a pilot who is in presence');
  blockedNames = new Set(['Bob']);
  a.vc.handlePresence(presenceBoth);
  assert.equal(a.vc.getSnapshot().count, 1, 'enforceBlocks runs on handlePresence');
  a.vc.leave();
  b.vc.leave();
});

test('audio analyser nodes are disconnected when a peer resets or the session leaves', async () => {
  let sources = 0;
  let analysers = 0;
  let disconnectedSources = 0;
  let disconnectedAnalysers = 0;
  class FakeAnalyser {
    getByteTimeDomainData() {}
    disconnect() { disconnectedAnalysers++; }
  }
  class FakeAudioContext {
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
    createMediaStreamSource() { sources++; return { connect() {}, disconnect() { disconnectedSources++; } }; }
    createAnalyser() { analysers++; return new FakeAnalyser(); }
  }
  const net = makeNet();
  const a = net.make('p-a', { ctor: { AudioContext: FakeAudioContext, setInterval: () => 1, clearInterval: () => {} } });
  const b = net.make('p-b');
  await a.vc.join({ name: 'Alice' });
  await b.vc.join({ name: 'Bob' });
  await settle();
  a.pcs[0].pushRemoteTrack(new FakeStream([new FakeTrack('audio')]));
  assert.equal(sources, 1);
  assert.equal(analysers, 1);
  assert.equal(disconnectedSources, 0);

  // A targeted join reply makes the smaller pid re-offer, replacing the old connection.
  a.vc.handleSignal({ k: 'join', from: 'p-b', to: 'p-a', n: 'Bob', c: '#00ccff', muted: false });
  await settle(12);
  assert.equal(a.pcs.length, 2, 'connection was replaced');
  assert.equal(disconnectedSources, 1, 'old media stream source disconnected');
  assert.equal(disconnectedAnalysers, 1, 'old analyser disconnected');

  a.pcs[1].pushRemoteTrack(new FakeStream([new FakeTrack('audio')]));
  assert.equal(sources, 2);
  a.vc.leave();
  assert.equal(disconnectedSources, 2, 'leave disconnects the active source');
  assert.equal(disconnectedAnalysers, 2, 'leave disconnects the active analyser');
  b.vc.leave();
});

test('leave during a pending microphone prompt lets a new join start right away', async () => {
  const resolvers = [];
  const mediaDevices = {
    getUserMedia() { return new Promise((resolve) => resolvers.push(resolve)); },
  };
  const pcs = makePcClass();
  const vc = new VoiceChat({ selfId: 'p-a', mediaDevices, RTCPeerConnection: pcs.FakePC, document: makeDoc().doc, signal: () => true });
  const first = vc.join({ name: 'Alice' });
  assert.equal(resolvers.length, 1);
  vc.leave();
  const second = vc.join({ name: 'Alice' });
  assert.equal(resolvers.length, 2, 'second join asks for the mic immediately');
  const firstTrack = new FakeTrack('audio');
  resolvers[0](new FakeStream([firstTrack]));
  assert.equal(await first, false, 'stale join resolves false');
  assert.equal(firstTrack.stopped, true, 'stale join stops its late mic track');
  const goodTrack = new FakeTrack('audio');
  resolvers[1](new FakeStream([goodTrack]));
  assert.equal(await second, true, 'new join succeeds');
  assert.equal(vc.joined, true);
  assert.equal(vc.getSnapshot().count, 1);
  assert.equal(goodTrack.stopped, false);
  vc.leave();
  assert.equal(goodTrack.stopped, true);
});

test('an oversized outgoing offer is not sent and surfaces a failure when no peer is connected', async () => {
  const pc = makePcClass();
  class BigSdpPC extends pc.FakePC {
    async createOffer() { return { type: 'offer', sdp: 'x'.repeat(12001) }; }
    async setLocalDescription(desc) { this.localDescription = desc; this.iceGatheringState = 'complete'; }
  }
  const sent = [];
  const vc = new VoiceChat({
    selfId: 'p-a', mediaDevices: makeMedia().mediaDevices, RTCPeerConnection: BigSdpPC, document: makeDoc().doc,
    signal: (data) => { sent.push(JSON.parse(JSON.stringify(data))); return true; },
  });
  await vc.join({ name: 'Alice' });
  vc.handleSignal({ k: 'join', from: 'p-b', n: 'Bob', c: '#00ccff', muted: false });
  await settle();
  assert.equal(sent.filter((m) => m.k === 'offer').length, 0, 'oversized offer is never sent');
  const snap = vc.getSnapshot();
  assert.equal(snap.error, 'voice.err.failed');
  assert.equal(snap.peers.find((p) => p.id === 'p-b').connected, false);
  vc.leave();
  assert.equal(vc.getSnapshot().error, '', 'leave clears the error');
});
