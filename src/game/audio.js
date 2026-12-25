// Small WebAudio synthesizer: every sound is generated, no audio files needed.

// Original looping background track: D minor, 108 BPM, 8 bars (Dm - Bb - F - C twice).
const MUSIC_STEP = 60 / 108 / 4; // one 16th note
const MUSIC_STEPS = 128; // 8 bars x 16 steps
const MUSIC_LOOKAHEAD = 1.2; // long enough to bridge 1-second background-tab timer throttling
const mtof = (midi) => 440 * Math.pow(2, (midi - 69) / 12);
const MUSIC_BARS = [
  { root: 38, chord: [50, 53, 57, 62], arp: [62, 65, 69, 74] }, // Dm
  { root: 34, chord: [46, 50, 53, 58], arp: [58, 62, 65, 70] }, // Bb
  { root: 41, chord: [53, 57, 60, 65], arp: [65, 69, 72, 77] }, // F
  { root: 36, chord: [48, 52, 55, 60], arp: [60, 64, 67, 72] }, // C
];
const MUSIC_BASS_STEPS = [0, 0, 12, 0, 0, 12, 7, 12]; // semitone offsets on the eight 8th notes
const MUSIC_ARP_PATTERN = [0, 1, 2, 3, 2, 1, 0, 2, 1, 2, 3, 2, 1, 0, 1, 2];
const MUSIC_LEAD = [
  [[0, 69, 1.5], [1.5, 74, 0.5], [2, 72, 0.5], [2.5, 69, 1], [3.5, 65, 0.5]],
  [[0, 70, 1.5], [1.5, 74, 0.5], [2, 72, 0.5], [2.5, 70, 0.5], [3, 69, 1]],
  [[0, 69, 1], [1, 72, 0.5], [1.5, 77, 1], [2.5, 76, 0.5], [3, 72, 1]],
  [[0, 67, 1], [1, 72, 0.5], [1.5, 76, 1], [2.5, 74, 0.5], [3, 72, 0.5], [3.5, 67, 0.5]],
  [[0, 74, 1], [1, 77, 0.5], [1.5, 81, 1], [2.5, 79, 0.5], [3, 77, 0.5], [3.5, 76, 0.5]],
  [[0, 74, 1.5], [1.5, 77, 0.5], [2, 74, 0.5], [2.5, 70, 0.5], [3, 74, 1]],
  [[0, 72, 1], [1, 77, 0.5], [1.5, 81, 1], [2.5, 79, 0.5], [3, 77, 0.5], [3.5, 76, 0.5]],
  [[0, 76, 1], [1, 74, 0.5], [1.5, 72, 1], [2.5, 67, 0.5], [3, 69, 0.5], [3.5, 72, 0.5]],
];

export class GameAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.engine = null;
    this.alarmNodes = null;
    this.volume = 0.65;
    this.muted = false;
    this.noiseBuffer = null;
    this.musicVolume = 0.5;
    this.musicBus = null;
    this.musicFx = null;
    this.music = null;
    this.musicPaused = false;
    // Adaptive soundtrack: 0 calm, 1 combat, 2 critical. Extra layers fade in on their own buses.
    this.intensity = 0;
    this.combatBus = null;
    this.criticalBus = null;
    // 3D listener for positioned sounds (updated from the camera every frame).
    this.listener = { x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: -1, ux: 0, uy: 1, uz: 0 };
  }

  // True when this AudioContext can place sounds in 3D (all modern browsers).
  hasPanner() {
    return !!(this.ctx && typeof this.ctx.createPanner === 'function');
  }

  // Store the camera position and orientation used for all positioned sounds.
  setListener(x, y, z, fx = 0, fy = 0, fz = -1, ux = 0, uy = 1, uz = 0) {
    if (![x, y, z, fx, fy, fz, ux, uy, uz].every(Number.isFinite)) return;
    const l = this.listener;
    l.x = x; l.y = y; l.z = z; l.fx = fx; l.fy = fy; l.fz = fz; l.ux = ux; l.uy = uy; l.uz = uz;
    this.applyListener();
  }

  // Copy the stored listener into the Web Audio listener (new AudioParam API or the old setPosition API).
  applyListener() {
    if (!this.ctx) return;
    try {
      const L = this.ctx.listener, l = this.listener;
      if (!L) return;
      if (L.positionX) {
        L.positionX.value = l.x; L.positionY.value = l.y; L.positionZ.value = l.z;
        L.forwardX.value = l.fx; L.forwardY.value = l.fy; L.forwardZ.value = l.fz;
        L.upX.value = l.ux; L.upY.value = l.uy; L.upZ.value = l.uz;
      } else if (L.setPosition) {
        L.setPosition(l.x, l.y, l.z);
        L.setOrientation(l.fx, l.fy, l.fz, l.ux, l.uy, l.uz);
      }
    } catch { /* listener is optional */ }
  }

  // Stereo pan fallback for a world position: -1 is left, +1 is right of the listener.
  panFor(pos) {
    if (!Array.isArray(pos) || pos.length < 3) return 0;
    const l = this.listener;
    const dx = pos[0] - l.x, dy = pos[1] - l.y, dz = pos[2] - l.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < 0.001) return 0;
    // Right vector = forward x up.
    const rx = l.fy * l.uz - l.fz * l.uy, ry = l.fz * l.ux - l.fx * l.uz, rz = l.fx * l.uy - l.fy * l.ux;
    return Math.max(-1, Math.min(1, (dx * rx + dy * ry + dz * rz) / d));
  }

  // Output chain for one sound: a PannerNode when a world position is given (true 3D panning and
  // distance fade), otherwise the old StereoPanner or a direct link to the master bus.
  outChain(pan = 0, pos = null, opts = {}) {
    const ctx = this.ctx;
    if (!ctx) return null;
    if (Array.isArray(pos) && pos.length >= 3 && this.hasPanner()) {
      try {
        const p = ctx.createPanner();
        p.panningModel = opts.panningModel === 'HRTF' ? 'HRTF' : 'equalpower';
        p.distanceModel = 'inverse';
        p.refDistance = Math.max(0.5, Number.isFinite(+opts.refDistance) && +opts.refDistance > 0 ? +opts.refDistance : 16);
        p.maxDistance = Math.max(p.refDistance + 1, Number.isFinite(+opts.maxDistance) ? +opts.maxDistance : 150);
        p.rolloffFactor = Number.isFinite(+opts.rolloff) ? Math.max(0, +opts.rolloff) : 0.9;
        if (p.positionX) {
          p.positionX.value = pos[0]; p.positionY.value = pos[1]; p.positionZ.value = pos[2];
        } else if (p.setPosition) p.setPosition(pos[0], pos[1], pos[2]);
        p.connect(this.master);
        return p;
      } catch { /* fall back to stereo pan below */ }
    }
    const fallbackPan = Number.isFinite(pan) && pan ? pan : (Array.isArray(pos) ? this.panFor(pos) : 0);
    if (fallbackPan && typeof ctx.createStereoPanner === 'function') {
      try {
        const sp = ctx.createStereoPanner();
        sp.pan.value = Math.max(-1, Math.min(1, fallbackPan));
        sp.connect(this.master);
        return sp;
      } catch { /* direct link below */ }
    }
    return null;
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    try {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : this.volume;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 1.2;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;
      // Music bus sits under the master gain, so mute and master volume apply to it too.
      this.musicBus = this.ctx.createGain();
      const t = this.ctx.currentTime;
      this.musicBus.gain.setValueAtTime(0.0001, t);
      // Stay silent if the landing trailer is already playing; otherwise fade the music in.
      const musicTarget = this.musicPaused ? 0.0001 : Math.max(0.0001, this.musicVolume);
      this.musicBus.gain.linearRampToValueAtTime(musicTarget, t + 1.6);
      this.musicBus.connect(this.master);
      // Dotted-8th echo shared by the arpeggio and lead.
      const delay = this.ctx.createDelay(1);
      delay.delayTime.value = MUSIC_STEP * 3;
      const feedback = this.ctx.createGain(); feedback.gain.value = 0.3;
      const wet = this.ctx.createGain(); wet.gain.value = 0.34;
      delay.connect(feedback); feedback.connect(delay); delay.connect(wet); wet.connect(this.musicBus);
      this.musicFx = { delay, feedback, wet };
      // Adaptive layers sit under the music bus, so music volume and pause apply to them too.
      this.combatBus = this.ctx.createGain();
      this.combatBus.gain.value = 0.0001;
      this.combatBus.connect(this.musicBus);
      this.criticalBus = this.ctx.createGain();
      this.criticalBus.gain.value = 0.0001;
      this.criticalBus.connect(this.musicBus);
      this.applyIntensity(true);
      this.applyListener();
      this.startMusic();
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    } catch { this.ctx = null; }
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master) this.master.gain.value = this.muted ? 0 : this.volume;
  }

  setMuted(m) {
    this.muted = !!m;
    if (this.master) this.master.gain.value = this.muted ? 0 : this.volume;
  }

  setMusicVolume(v) {
    const n = Number(v);
    this.musicVolume = Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0.5));
    if (this.musicBus && this.ctx) {
      const t = this.ctx.currentTime;
      this.musicBus.gain.cancelScheduledValues(t);
      this.musicBus.gain.setTargetAtTime(this.musicPaused ? 0.0001 : this.musicVolume, t, 0.06);
    }
  }

  // Silence or restore the music bus without touching sound effects or the trailer video.
  // The landing page calls this while the trailer plays so only the trailer audio is heard.
  setMusicPaused(paused) {
    this.musicPaused = !!paused;
    if (!this.musicBus || !this.ctx) return;
    const t = this.ctx.currentTime;
    const g = this.musicBus.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(this.musicPaused ? 0.0001 : Math.max(0.0001, this.musicVolume), t, this.musicPaused ? 0.04 : 0.18);
  }

  // Adaptive music layers: 0 calm (base track only), 1 combat, 2 critical.
  setIntensity(level) {
    const next = Math.max(0, Math.min(2, Math.floor(Number(level) || 0)));
    if (next === this.intensity) return;
    this.intensity = next;
    this.applyIntensity(false);
  }

  applyIntensity(immediate = false) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const combat = this.intensity >= 1 ? 1 : 0.0001;
    const critical = this.intensity >= 2 ? 1 : 0.0001;
    const set = (bus, target, tc) => {
      if (!bus || !bus.gain) return;
      const g = bus.gain;
      if (immediate) { if (g.setValueAtTime) g.setValueAtTime(target, t); else g.value = target; }
      else {
        if (g.cancelScheduledValues) g.cancelScheduledValues(t);
        if (g.setTargetAtTime) g.setTargetAtTime(target, t, tc); else g.value = target;
      }
    };
    set(this.combatBus, combat, 0.35);
    set(this.criticalBus, critical, 0.25);
  }

  tone({ type = 'sine', freq = 440, endFreq = null, dur = 0.15, gain = 0.08, delay = 0, pan = 0, pos = null, spatial = null }) {
    if (!this.ctx || this.muted) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    const out = this.outChain(pan, pos, spatial || {});
    g.connect(out || this.master);
    osc.start(t0); osc.stop(t0 + dur + 0.03);
  }

  noise({ dur = 0.25, gain = 0.12, freq = 900, endFreq = null, q = 0.8, type = 'lowpass', delay = 0, pan = 0, pos = null, spatial = null }) {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const t0 = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource(); src.buffer = this.noiseBuffer;
    const filt = this.ctx.createBiquadFilter(); filt.type = type; filt.Q.value = q;
    filt.frequency.setValueAtTime(freq, t0);
    if (endFreq) filt.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filt); filt.connect(g);
    const out = this.outChain(pan, pos, spatial || {});
    g.connect(out || this.master);
    src.start(t0); src.stop(t0 + dur + 0.05);
  }

  ui() { this.tone({ type: 'sine', freq: 880, endFreq: 1320, dur: 0.07, gain: 0.045 }); }

  laser(w = 0) {
    if (w === 0) {
      this.tone({ type: 'sawtooth', freq: 1800, endFreq: 620, dur: 0.09, gain: 0.032 });
      this.tone({ type: 'square', freq: 2600, endFreq: 900, dur: 0.055, gain: 0.012 });
    } else if (w === 1) {
      this.tone({ type: 'sawtooth', freq: 980, endFreq: 260, dur: 0.15, gain: 0.048 });
      this.noise({ dur: 0.11, gain: 0.035, freq: 1700, endFreq: 500, type: 'bandpass', q: 1.2 });
    } else {
      this.tone({ type: 'sawtooth', freq: 330, endFreq: 85, dur: 0.28, gain: 0.075 });
      this.tone({ type: 'sine', freq: 170, endFreq: 55, dur: 0.32, gain: 0.075 });
    }
  }

  // Robot shot. With a world position the PannerNode handles pan and distance fade.
  enemyShot(dist = 40, pos = null) {
    const positioned = this.hasPanner() && Array.isArray(pos) && pos.length >= 3;
    if (positioned) {
      if (dist > 140) return;
      this.tone({ type: 'square', freq: 540, endFreq: 190, dur: 0.13, gain: 0.028, pos });
      return;
    }
    const k = Math.max(0, 1 - dist / 95);
    if (k <= 0.02) return;
    this.tone({ type: 'square', freq: 540, endFreq: 190, dur: 0.13, gain: 0.028 * k, pos });
  }

  missile() {
    this.noise({ dur: 0.7, gain: 0.13, freq: 380, endFreq: 2400, type: 'bandpass', q: 0.8 });
    this.tone({ type: 'sawtooth', freq: 130, endFreq: 55, dur: 0.5, gain: 0.06 });
  }

  // Railgun: sharp noisy crack with a fast falling sweep.
  rail() {
    this.noise({ dur: 0.16, gain: 0.16, freq: 5200, endFreq: 320, type: 'bandpass', q: 1.6 });
    this.tone({ type: 'sawtooth', freq: 2400, endFreq: 180, dur: 0.22, gain: 0.085 });
    this.tone({ type: 'square', freq: 880, endFreq: 110, dur: 0.14, gain: 0.04, delay: 0.02 });
  }

  // Incoming missile warning beep.
  lockBeep() { this.tone({ type: 'square', freq: 1200, dur: 0.07, gain: 0.03 }); }

  // Field upgrade cards: a card offer and the pick confirmation.
  upgradeReady() {
    this.tone({ type: 'triangle', freq: 660, dur: 0.12, gain: 0.055 });
    this.tone({ type: 'triangle', freq: 990, dur: 0.14, gain: 0.055, delay: 0.1 });
    this.tone({ type: 'sine', freq: 1320, dur: 0.2, gain: 0.05, delay: 0.2 });
  }

  upgradeTake() {
    this.tone({ type: 'sine', freq: 520, endFreq: 1040, dur: 0.16, gain: 0.07 });
    this.tone({ type: 'triangle', freq: 1560, dur: 0.22, gain: 0.055, delay: 0.12 });
    this.noise({ dur: 0.16, gain: 0.03, freq: 3200, endFreq: 1600, type: 'bandpass', q: 1.1, delay: 0.02 });
  }

  // Weapon level up.
  levelUp() {
    this.tone({ type: 'square', freq: 880, endFreq: 1320, dur: 0.09, gain: 0.04 });
    this.tone({ type: 'square', freq: 1320, endFreq: 1760, dur: 0.12, gain: 0.04, delay: 0.08 });
  }

  // Explosion at a world position (pos = [x, y, z]) or, for old call sites, at a distance only.
  explosion(size = 1, dist = 0, pos = null) {
    const positioned = this.hasPanner() && Array.isArray(pos) && pos.length >= 3;
    const level = 0.55 + Math.min(1.2, size) * 0.55;
    let k;
    if (positioned) {
      if (dist > 150) return;
      k = level; // the PannerNode fades the sound with distance
    } else {
      k = Math.max(0, 1 - dist / 130) * level;
      if (k <= 0.02) return;
    }
    const p = positioned ? pos : null;
    this.noise({ dur: 0.55 + size * 0.25, gain: 0.22 * k, freq: 1100, endFreq: 90, q: 0.6, pos: p });
    this.tone({ type: 'sine', freq: 120, endFreq: 32, dur: 0.45 + size * 0.2, gain: 0.2 * k, pos: p });
  }

  hit() { this.tone({ type: 'sine', freq: 1250, endFreq: 900, dur: 0.045, gain: 0.035 }); }
  kill() { this.tone({ type: 'triangle', freq: 700, endFreq: 1500, dur: 0.16, gain: 0.05 }); }

  // Pickup chime; pass a world position for a supply pod picked up by another pilot.
  pickup(pos = null) {
    const p = Array.isArray(pos) && pos.length >= 3 ? pos : null;
    this.tone({ type: 'sine', freq: 520, dur: 0.1, gain: 0.06, pos: p });
    this.tone({ type: 'sine', freq: 780, dur: 0.11, gain: 0.06, delay: 0.08, pos: p });
    this.tone({ type: 'sine', freq: 1160, dur: 0.16, gain: 0.06, delay: 0.16, pos: p });
  }

  damage() {
    this.noise({ dur: 0.2, gain: 0.15, freq: 340, endFreq: 90 });
    this.tone({ type: 'square', freq: 190, endFreq: 80, dur: 0.16, gain: 0.065 });
  }

  denied() { this.tone({ type: 'square', freq: 190, endFreq: 140, dur: 0.14, gain: 0.04 }); }
  escape() { this.tone({ type: 'sine', freq: 300, endFreq: 1400, dur: 0.6, gain: 0.07 }); }

  // --- Epic expansion sound effects ---
  // Ship ultimate: rising power sweep with a low thump.
  ultimate() {
    this.tone({ type: 'sawtooth', freq: 140, endFreq: 620, dur: 0.45, gain: 0.075 });
    this.tone({ type: 'square', freq: 280, endFreq: 1240, dur: 0.35, gain: 0.035, delay: 0.03 });
    this.tone({ type: 'sine', freq: 70, endFreq: 34, dur: 0.5, gain: 0.11 });
    this.noise({ dur: 0.35, gain: 0.08, freq: 500, endFreq: 4200, type: 'bandpass', q: 0.9 });
  }

  // Weapon evolution: bright four-note rise.
  evolution() {
    this.tone({ type: 'triangle', freq: 660, dur: 0.1, gain: 0.06 });
    this.tone({ type: 'triangle', freq: 880, dur: 0.11, gain: 0.06, delay: 0.09 });
    this.tone({ type: 'triangle', freq: 1320, dur: 0.16, gain: 0.065, delay: 0.18 });
    this.tone({ type: 'sine', freq: 1760, dur: 0.28, gain: 0.055, delay: 0.26 });
    this.noise({ dur: 0.3, gain: 0.035, freq: 2800, endFreq: 7200, type: 'bandpass', q: 1.2, delay: 0.05 });
  }

  // Mine event warning stingers.
  eventAlert(kind = '') {
    if (kind === 'blackout') {
      this.tone({ type: 'sine', freq: 520, endFreq: 190, dur: 0.5, gain: 0.075 });
      this.tone({ type: 'sine', freq: 390, endFreq: 130, dur: 0.55, gain: 0.06, delay: 0.32 });
    } else if (kind === 'cavein') {
      this.noise({ dur: 0.7, gain: 0.14, freq: 220, endFreq: 70, type: 'lowpass', q: 1.1 });
      this.tone({ type: 'sine', freq: 85, endFreq: 32, dur: 0.6, gain: 0.14 });
    } else if (kind === 'grav') {
      this.tone({ type: 'sine', freq: 180, endFreq: 720, dur: 0.65, gain: 0.07 });
      this.tone({ type: 'triangle', freq: 240, endFreq: 960, dur: 0.7, gain: 0.035, delay: 0.08 });
    } else if (kind === 'lava') {
      this.tone({ type: 'sawtooth', freq: 150, endFreq: 420, dur: 0.4, gain: 0.075 });
      this.tone({ type: 'sawtooth', freq: 150, endFreq: 300, dur: 0.4, gain: 0.06, delay: 0.05 });
      this.noise({ dur: 0.55, gain: 0.09, freq: 700, endFreq: 2600, type: 'bandpass', q: 1.0 });
    } else {
      this.tone({ type: 'square', freq: 880, dur: 0.09, gain: 0.04 });
      this.tone({ type: 'square', freq: 660, dur: 0.12, gain: 0.04, delay: 0.1 });
    }
  }

  // Core Heist: the core locks onto the carrier.
  corePickup() {
    this.tone({ type: 'sine', freq: 520, dur: 0.1, gain: 0.07 });
    this.tone({ type: 'triangle', freq: 780, dur: 0.12, gain: 0.07, delay: 0.08 });
    this.tone({ type: 'triangle', freq: 1170, dur: 0.2, gain: 0.075, delay: 0.16 });
    this.tone({ type: 'sine', freq: 1560, dur: 0.28, gain: 0.055, delay: 0.25 });
  }

  // Leviathan boss roar and the Sudden Death wake-up.
  leviathanRoar() {
    this.tone({ type: 'sawtooth', freq: 82, endFreq: 38, dur: 1.1, gain: 0.16 });
    this.tone({ type: 'square', freq: 120, endFreq: 46, dur: 0.9, gain: 0.075, delay: 0.06 });
    this.tone({ type: 'sine', freq: 44, endFreq: 28, dur: 1.25, gain: 0.18 });
    this.noise({ dur: 1.0, gain: 0.13, freq: 420, endFreq: 130, type: 'bandpass', q: 0.7 });
    this.noise({ dur: 0.35, gain: 0.06, freq: 1100, endFreq: 300, type: 'bandpass', q: 1.2, delay: 0.2 });
  }

  // Finisher cam: slow-motion whoosh that lands with a low boom.
  finisher() {
    this.tone({ type: 'sine', freq: 880, endFreq: 110, dur: 0.8, gain: 0.1 });
    this.noise({ dur: 0.9, gain: 0.11, freq: 3600, endFreq: 180, type: 'bandpass', q: 0.9 });
    this.tone({ type: 'sine', freq: 60, endFreq: 30, dur: 0.9, gain: 0.14, delay: 0.35 });
  }

  startEngine() {
    if (!this.ctx || this.engine) return;
    try {
      const t = this.ctx.currentTime;
      const osc = this.ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 62;
      const osc2 = this.ctx.createOscillator(); osc2.type = 'triangle'; osc2.frequency.value = 93;
      const filt = this.ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 260; filt.Q.value = 1.4;
      const g = this.ctx.createGain(); g.gain.value = 0.0;
      const g2 = this.ctx.createGain(); g2.gain.value = 0.0;
      // gentle noisy thruster layer
      const src = this.ctx.createBufferSource(); src.buffer = this.noiseBuffer; src.loop = true;
      const nf = this.ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 180; nf.Q.value = 0.6;
      const ng = this.ctx.createGain(); ng.gain.value = 0.0;
      osc.connect(filt); osc2.connect(filt); filt.connect(g); g.connect(this.master);
      src.connect(nf); nf.connect(ng); ng.connect(this.master);
      osc.start(t); osc2.start(t); src.start(t);
      this.engine = { osc, osc2, filt, g, g2, src, nf, ng };
    } catch { this.engine = null; }
  }

  updateEngine(speedRatio = 0, boosting = false, active = true) {
    if (!this.ctx || !this.engine) return;
    try {
      const e = this.engine; const t = this.ctx.currentTime;
      const target = active ? 0.026 + Math.min(1.3, speedRatio) * 0.028 + (boosting ? 0.03 : 0) : 0;
      e.g.gain.setTargetAtTime(target, t, 0.12);
      e.ng.gain.setTargetAtTime(active ? 0.015 + speedRatio * 0.035 + (boosting ? 0.04 : 0) : 0, t, 0.12);
      e.osc.frequency.setTargetAtTime(52 + speedRatio * 42 + (boosting ? 22 : 0), t, 0.15);
      e.osc2.frequency.setTargetAtTime(82 + speedRatio * 55 + (boosting ? 25 : 0), t, 0.15);
      e.filt.frequency.setTargetAtTime(220 + speedRatio * 430 + (boosting ? 300 : 0), t, 0.15);
      e.nf.frequency.setTargetAtTime(150 + speedRatio * 360 + (boosting ? 250 : 0), t, 0.15);
    } catch { /* audio is optional */ }
  }

  setAlarm(on) {
    if (!this.ctx) return;
    if (on && !this.alarmNodes) {
      try {
        const t = this.ctx.currentTime;
        const osc = this.ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 540;
        const lfo = this.ctx.createOscillator(); lfo.type = 'triangle'; lfo.frequency.value = 1.7;
        const lfoGain = this.ctx.createGain(); lfoGain.gain.value = 150;
        lfo.connect(lfoGain); lfoGain.connect(osc.frequency);
        const filt = this.ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 980;
        const g = this.ctx.createGain(); g.gain.value = 0.0001;
        osc.connect(filt); filt.connect(g); g.connect(this.master);
        osc.start(t); lfo.start(t);
        g.gain.exponentialRampToValueAtTime(0.032, t + 0.3);
        this.alarmNodes = { osc, lfo, g };
      } catch { this.alarmNodes = null; }
    } else if (!on && this.alarmNodes) {
      try {
        const { osc, lfo, g } = this.alarmNodes; const t = this.ctx.currentTime;
        g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(0.0001, t, 0.08);
        osc.stop(t + 0.5); lfo.stop(t + 0.5);
      } catch { /* ignore */ }
      this.alarmNodes = null;
    }
  }

  // -------------------------------------------------------------------------
  // Background music: an original, fully synthesized retro track.
  // -------------------------------------------------------------------------
  startMusic() {
    if (!this.ctx || !this.musicBus || this.music) return;
    this.music = { step: 0, nextTime: this.ctx.currentTime + 0.08, timer: 0 };
    this.music.timer = setInterval(() => this.scheduleMusic(), 80);
    this.scheduleMusic();
  }

  scheduleMusic() {
    const ctx = this.ctx, m = this.music;
    if (!ctx || !m || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    // The loop keeps its place while muted or turned down, so it resumes in phase.
    if (m.nextTime < now - 0.25) m.nextTime = now + 0.06; // recover after a longer stall or throttled tab
    if (m.nextTime < now) m.nextTime = now + 0.03;
    try {
      while (m.nextTime < now + MUSIC_LOOKAHEAD) {
        this.musicStep(m.step, m.nextTime);
        m.step = (m.step + 1) % MUSIC_STEPS;
        m.nextTime += MUSIC_STEP;
      }
    } catch { /* music is optional */ }
  }

  musicStep(step, t) {
    const bar = Math.floor(step / 16), s = step % 16;
    const barIdx = bar % 8, chord = MUSIC_BARS[barIdx % 4];
    const fillBar = barIdx % 4 === 3;
    if (s === 0) {
      this.musicPad(chord.chord, t, MUSIC_STEP * 16 * 0.99);
      if (barIdx === 0 || barIdx === 4) this.musicCrash(t);
      for (const [beat, midi, beats] of MUSIC_LEAD[barIdx]) {
        this.musicLead(mtof(midi), t + beat * MUSIC_STEP * 4, beats * MUSIC_STEP * 4);
      }
    }
    if (s % 2 === 0) this.musicBass(mtof(chord.root + MUSIC_BASS_STEPS[s / 2]), t, MUSIC_STEP * 1.8);
    this.musicArp(mtof(chord.arp[MUSIC_ARP_PATTERN[s]]), t, s, barIdx);
    if (s % 4 === 0) this.musicKick(t);
    if (s === 4 || s === 12) this.musicSnare(t, 1);
    if (s === 14 && fillBar) this.musicHat(t, 0.08, true);
    else if (s % 4 === 2) this.musicHat(t, 0.036);
    else if (s % 2 === 1) this.musicHat(t, 0.018);
    if (fillBar) {
      if (s === 13) this.musicSnare(t, 0.5);
      if (s === 14) this.musicTom(t, 118, 70, 0.2);
      if (s === 15) this.musicTom(t, 92, 56, 0.22);
    }
    // Adaptive layers: combat adds drive (octave bass, extra kick and percussion);
    // critical adds urgent stabs and risers on top.
    if (this.intensity >= 1) {
      if (s % 4 === 0) this.musicCombatKick(t);
      if (s % 2 === 0) this.musicCombatBass(mtof(chord.root + 12 + MUSIC_BASS_STEPS[s / 2]), t, MUSIC_STEP * 1.7);
      if (s % 4 === 2) this.musicCombatPerc(t);
    }
    if (this.intensity >= 2) {
      if (s % 2 === 1 || s === 0) this.musicCriticalStab(mtof(chord.arp[(s + 2) % 4] + 12), t, s);
      if (s % 4 === 3) this.musicCriticalRiser(t);
    }
  }

  musicBass(freq, t, dur) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.setValueAtTime(freq, t);
    const sub = ctx.createOscillator(); sub.type = 'square'; sub.frequency.setValueAtTime(freq, t);
    const subGain = ctx.createGain(); subGain.gain.value = 0.35;
    const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.Q.value = 4.5;
    filt.frequency.setValueAtTime(240, t);
    filt.frequency.exponentialRampToValueAtTime(1000, t + 0.04);
    filt.frequency.exponentialRampToValueAtTime(300, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.17, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.1, t + dur * 0.7);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(filt); sub.connect(subGain); subGain.connect(filt);
    filt.connect(g); g.connect(this.musicBus);
    osc.start(t); sub.start(t); osc.stop(t + dur + 0.03); sub.stop(t + dur + 0.03);
  }

  musicArp(freq, t, stepInBar, barIdx) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator(); osc.type = 'square'; osc.frequency.setValueAtTime(freq, t);
    const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.Q.value = 3;
    const sweep = 0.5 - 0.5 * Math.cos((barIdx / 8) * Math.PI * 2); // filter opens across the 8-bar loop
    filt.frequency.setValueAtTime(820 + sweep * 1800 + (stepInBar % 4 === 0 ? 320 : 0), t);
    filt.frequency.exponentialRampToValueAtTime(420, t + 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.06, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
    osc.connect(filt); filt.connect(g);
    let out = g;
    if (ctx.createStereoPanner) {
      const pan = ctx.createStereoPanner(); pan.pan.value = stepInBar % 2 ? 0.32 : -0.32;
      g.connect(pan); out = pan;
    }
    out.connect(this.musicBus);
    if (this.musicFx) out.connect(this.musicFx.delay);
    osc.start(t); osc.stop(t + 0.17);
  }

  musicPad(midis, t, dur) {
    const ctx = this.ctx;
    for (const midi of midis) {
      const freq = mtof(midi);
      const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.Q.value = 1.1;
      filt.frequency.setValueAtTime(620, t);
      filt.frequency.linearRampToValueAtTime(1050, t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.03, t + 0.6);
      g.gain.setValueAtTime(0.03, t + Math.max(0.65, dur - 0.55));
      g.gain.linearRampToValueAtTime(0.0001, t + dur);
      filt.connect(g); g.connect(this.musicBus);
      for (const detune of [-7, 7]) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth'; osc.frequency.setValueAtTime(freq, t); osc.detune.setValueAtTime(detune, t);
        osc.connect(filt); osc.start(t); osc.stop(t + dur + 0.05);
      }
    }
  }

  musicLead(freq, t, dur) {
    const ctx = this.ctx;
    const end = t + dur;
    const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.Q.value = 1.3;
    filt.frequency.setValueAtTime(1500, t);
    filt.frequency.linearRampToValueAtTime(2600, t + Math.min(0.25, dur));
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.09, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.062, t + Math.max(0.05, dur * 0.65));
    g.gain.exponentialRampToValueAtTime(0.045, end);
    g.gain.exponentialRampToValueAtTime(0.0001, end + 0.1);
    const lfo = ctx.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 5.2;
    const lfoGain = ctx.createGain();
    lfoGain.gain.setValueAtTime(0, t); lfoGain.gain.linearRampToValueAtTime(8, t + 0.35);
    lfo.connect(lfoGain); lfo.start(t); lfo.stop(end + 0.15);
    for (const [type, detune, level] of [['sawtooth', -5, 0.6], ['square', 5, 0.5]]) {
      const osc = ctx.createOscillator(); osc.type = type; osc.frequency.setValueAtTime(freq, t); osc.detune.setValueAtTime(detune, t);
      lfoGain.connect(osc.detune);
      const mix = ctx.createGain(); mix.gain.value = level;
      osc.connect(mix); mix.connect(filt);
      osc.start(t); osc.stop(end + 0.13);
    }
    filt.connect(g); g.connect(this.musicBus);
    if (this.musicFx) {
      const send = ctx.createGain(); send.gain.value = 0.3;
      g.connect(send); send.connect(this.musicFx.delay);
    }
  }

  musicKick(t) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator(); osc.type = 'sine';
    osc.frequency.setValueAtTime(155, t);
    osc.frequency.exponentialRampToValueAtTime(46, t + 0.11);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.38, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.2, t + 0.11);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
    osc.connect(g); g.connect(this.musicBus);
    osc.start(t); osc.stop(t + 0.3);
  }

  musicSnare(t, level = 1) {
    const ctx = this.ctx;
    if (this.noiseBuffer) {
      const src = ctx.createBufferSource(); src.buffer = this.noiseBuffer;
      const filt = ctx.createBiquadFilter(); filt.type = 'bandpass'; filt.frequency.value = 1700; filt.Q.value = 0.7;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.13 * level, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.055 * level, t + 0.075);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      src.connect(filt); filt.connect(g); g.connect(this.musicBus);
      src.start(t, Math.random() * 0.9); src.stop(t + 0.22);
    }
    const osc = ctx.createOscillator(); osc.type = 'triangle';
    osc.frequency.setValueAtTime(190, t); osc.frequency.exponentialRampToValueAtTime(120, t + 0.08);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, t);
    og.gain.exponentialRampToValueAtTime(0.07 * level, t + 0.005);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
    osc.connect(og); og.connect(this.musicBus);
    osc.start(t); osc.stop(t + 0.13);
  }

  musicHat(t, gain = 0.036, open = false) {
    const ctx = this.ctx;
    if (!this.noiseBuffer) return;
    const len = open ? 0.22 : 0.055;
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuffer;
    const filt = ctx.createBiquadFilter(); filt.type = 'highpass'; filt.frequency.value = 6800; filt.Q.value = 0.6;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    src.connect(filt); filt.connect(g); g.connect(this.musicBus);
    src.start(t, Math.random() * 0.9); src.stop(t + len + 0.02);
  }

  musicTom(t, f0, f1, peak) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator(); osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, t); osc.frequency.exponentialRampToValueAtTime(f1, t + 0.16);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
    osc.connect(g); g.connect(this.musicBus);
    osc.start(t); osc.stop(t + 0.26);
  }

  musicCrash(t) {
    const ctx = this.ctx;
    if (!this.noiseBuffer) return;
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuffer;
    const filt = ctx.createBiquadFilter(); filt.type = 'highpass'; filt.frequency.value = 4200;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.055, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.1);
    src.connect(filt); filt.connect(g); g.connect(this.musicBus);
    src.start(t, 0); src.stop(t + 1.15);
  }

  // --- Adaptive music layer instruments (routed through the combat/critical buses) ---
  musicCombatKick(t) {
    const ctx = this.ctx, out = this.combatBus || this.musicBus;
    if (!ctx || !out) return;
    const osc = ctx.createOscillator(); osc.type = 'sine';
    osc.frequency.setValueAtTime(175, t);
    osc.frequency.exponentialRampToValueAtTime(52, t + 0.09);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.26, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    osc.connect(g); g.connect(out);
    osc.start(t); osc.stop(t + 0.22);
  }

  musicCombatBass(freq, t, dur) {
    const ctx = this.ctx, out = this.combatBus || this.musicBus;
    if (!ctx || !out) return;
    const osc = ctx.createOscillator(); osc.type = 'square'; osc.frequency.setValueAtTime(freq, t);
    const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.Q.value = 3.2;
    filt.frequency.setValueAtTime(520, t);
    filt.frequency.exponentialRampToValueAtTime(190, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.085, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(filt); filt.connect(g); g.connect(out);
    osc.start(t); osc.stop(t + dur + 0.03);
  }

  musicCombatPerc(t) {
    const ctx = this.ctx, out = this.combatBus || this.musicBus;
    if (!ctx || !out || !this.noiseBuffer) return;
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuffer;
    const filt = ctx.createBiquadFilter(); filt.type = 'bandpass'; filt.frequency.value = 2400; filt.Q.value = 1.4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.045, t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
    src.connect(filt); filt.connect(g); g.connect(out);
    src.start(t, Math.random() * 0.9); src.stop(t + 0.1);
  }

  musicCriticalStab(freq, t, stepInBar) {
    const ctx = this.ctx, out = this.criticalBus || this.musicBus;
    if (!ctx || !out) return;
    const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.setValueAtTime(freq, t);
    const osc2 = ctx.createOscillator(); osc2.type = 'square'; osc2.frequency.setValueAtTime(freq * 1.5, t);
    const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.Q.value = 5;
    filt.frequency.setValueAtTime(1800 + (stepInBar % 4 === 0 ? 900 : 0), t);
    filt.frequency.exponentialRampToValueAtTime(420, t + 0.11);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.05, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    osc.connect(filt); osc2.connect(filt); filt.connect(g); g.connect(out);
    osc.start(t); osc2.start(t); osc.stop(t + 0.16); osc2.stop(t + 0.16);
  }

  musicCriticalRiser(t) {
    const ctx = this.ctx, out = this.criticalBus || this.musicBus;
    if (!ctx || !out) return;
    const osc = ctx.createOscillator(); osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, t);
    osc.frequency.exponentialRampToValueAtTime(880, t + MUSIC_STEP * 2.2);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.035, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, t + MUSIC_STEP * 2.4);
    osc.connect(g); g.connect(out);
    osc.start(t); osc.stop(t + MUSIC_STEP * 2.5 + 0.02);
  }
}
