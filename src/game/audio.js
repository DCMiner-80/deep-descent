// Small WebAudio synthesizer: every sound is generated, no audio files needed.
export class GameAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.engine = null;
    this.alarmNodes = null;
    this.volume = 0.65;
    this.muted = false;
    this.noiseBuffer = null;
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

  tone({ type = 'sine', freq = 440, endFreq = null, dur = 0.15, gain = 0.08, delay = 0, pan = 0 }) {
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
    let out = g;
    if (pan && this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan)); g.connect(p); out = p;
    }
    osc.connect(g); out.connect(this.master);
    osc.start(t0); osc.stop(t0 + dur + 0.03);
  }

  noise({ dur = 0.25, gain = 0.12, freq = 900, endFreq = null, q = 0.8, type = 'lowpass', delay = 0 }) {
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
    src.connect(filt); filt.connect(g); g.connect(this.master);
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

  enemyShot(dist = 40) {
    const k = Math.max(0, 1 - dist / 95);
    if (k <= 0.02) return;
    this.tone({ type: 'square', freq: 540, endFreq: 190, dur: 0.13, gain: 0.028 * k });
  }

  missile() {
    this.noise({ dur: 0.7, gain: 0.13, freq: 380, endFreq: 2400, type: 'bandpass', q: 0.8 });
    this.tone({ type: 'sawtooth', freq: 130, endFreq: 55, dur: 0.5, gain: 0.06 });
  }

  explosion(size = 1, dist = 0) {
    const k = Math.max(0, 1 - dist / 130) * (0.55 + Math.min(1.2, size) * 0.55);
    if (k <= 0.02) return;
    this.noise({ dur: 0.55 + size * 0.25, gain: 0.22 * k, freq: 1100, endFreq: 90, q: 0.6 });
    this.tone({ type: 'sine', freq: 120, endFreq: 32, dur: 0.45 + size * 0.2, gain: 0.2 * k });
  }

  hit() { this.tone({ type: 'sine', freq: 1250, endFreq: 900, dur: 0.045, gain: 0.035 }); }
  kill() { this.tone({ type: 'triangle', freq: 700, endFreq: 1500, dur: 0.16, gain: 0.05 }); }

  pickup() {
    this.tone({ type: 'sine', freq: 520, dur: 0.1, gain: 0.06 });
    this.tone({ type: 'sine', freq: 780, dur: 0.11, gain: 0.06, delay: 0.08 });
    this.tone({ type: 'sine', freq: 1160, dur: 0.16, gain: 0.06, delay: 0.16 });
  }

  damage() {
    this.noise({ dur: 0.2, gain: 0.15, freq: 340, endFreq: 90 });
    this.tone({ type: 'square', freq: 190, endFreq: 80, dur: 0.16, gain: 0.065 });
  }

  denied() { this.tone({ type: 'square', freq: 190, endFreq: 140, dur: 0.14, gain: 0.04 }); }
  escape() { this.tone({ type: 'sine', freq: 300, endFreq: 1400, dur: 0.6, gain: 0.07 }); }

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
}
