// On-screen touch controls for phones and tablets. Writes into game.touch;
// Game.updateLocalControls reads and clears those fields each frame.

export function isTouchDevice() {
  try {
    return (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches)
      || (typeof navigator !== 'undefined' && (navigator.maxTouchPoints || 0) > 0);
  } catch { return false; }
}

function ensureTouchState(game) {
  if (!game.touch || typeof game.touch !== 'object') {
    game.touch = {
      active: false, lookDx: 0, lookDy: 0, moveX: 0, moveY: 0, vertical: 0, roll: 0,
      boost: false, fire: false, secondary: false,
    };
  } else {
    const t = game.touch;
    for (const k of ['lookDx', 'lookDy', 'moveX', 'moveY', 'vertical', 'roll']) if (typeof t[k] !== 'number') t[k] = 0;
    for (const k of ['boost', 'fire', 'secondary', 'active']) if (typeof t[k] !== 'boolean') t[k] = false;
  }
  return game.touch;
}

const HOLDS = ['fire', 'secondary', 'boost', 'up', 'down', 'rollL', 'rollR'];
const TAPS = ['flare', 'cycle', 'map', 'pause'];

export class TouchControls {
  constructor(game, { onPause } = {}) {
    this.game = game;
    this.opts = { onPause };
    this.enabled = false;
    this.visible = true;
    this.held = new Set();
    this.pads = new Map(); // zone name -> { id, lastX, lastY, centerX, centerY }
    this.abort = new AbortController();
    this.touchState = ensureTouchState(game);
    this._build();
    this._bind();
  }

  _build() {
    const root = document.createElement('div');
    root.id = 'touch-controls';
    root.className = 'touch-controls hidden';
    root.setAttribute('aria-label', 'Touch flight controls');
    root.style.touchAction = 'none';

    const makePad = (cls, label, zone) => {
      const pad = document.createElement('div');
      pad.className = `touch-zone ${cls}`;
      pad.dataset.zone = zone;
      pad.style.touchAction = 'none';
      const tag = document.createElement('span');
      tag.className = 'touch-zone-label';
      tag.textContent = label;
      const stick = document.createElement('div');
      stick.className = 'touch-stick';
      pad.append(tag, stick);
      return pad;
    };
    this.lookPad = makePad('touch-look', 'AIM', 'look');
    this.movePad = makePad('touch-move', 'FLY', 'move');

    const buttons = document.createElement('div');
    buttons.className = 'touch-buttons';
    const defs = [
      { act: 'fire', label: 'FIRE', cls: 'touch-fire', aria: 'Fire primary weapon' },
      { act: 'secondary', label: 'MSL', cls: 'touch-missile', aria: 'Fire secondary missile' },
      { act: 'boost', label: 'BOOST', cls: 'touch-boost', aria: 'Hold to boost' },
      { act: 'flare', label: 'FLARE', cls: 'touch-util', aria: 'Deploy flare' },
      { act: 'cycle', label: 'NEXT', cls: 'touch-util', aria: 'Next primary weapon' },
      { act: 'map', label: 'MAP', cls: 'touch-util', aria: 'Toggle tactical map' },
      { act: 'up', label: '▲', cls: 'touch-small', aria: 'Ascend' },
      { act: 'down', label: '▼', cls: 'touch-small', aria: 'Descend' },
      { act: 'rollL', label: '↺', cls: 'touch-small', aria: 'Roll left' },
      { act: 'rollR', label: '↻', cls: 'touch-small', aria: 'Roll right' },
      { act: 'pause', label: 'II', cls: 'touch-small touch-pause', aria: 'Pause and settings' },
    ];
    this.buttons = new Map();
    for (const d of defs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `touch-btn ${d.cls}`;
      b.dataset.act = d.act;
      b.textContent = d.label;
      b.setAttribute('aria-label', d.aria);
      b.style.touchAction = 'none';
      buttons.append(b);
      this.buttons.set(d.act, b);
    }
    root.append(this.lookPad, this.movePad, buttons);
    document.body.append(root);
    this.root = root;
  }

  _bind() {
    const signal = this.abort.signal;
    for (const pad of [this.lookPad, this.movePad]) {
      const zone = pad.dataset.zone;
      pad.addEventListener('pointerdown', (e) => this._padDown(e, pad, zone), { signal, passive: false });
      pad.addEventListener('pointermove', (e) => this._padMove(e, pad, zone), { signal, passive: false });
      const end = (e) => this._padUp(e, pad, zone);
      pad.addEventListener('pointerup', end, { signal });
      pad.addEventListener('pointercancel', end, { signal });
      pad.addEventListener('lostpointercapture', end, { signal });
      pad.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    }
    for (const [act, btn] of this.buttons) {
      btn.addEventListener('pointerdown', (e) => this._btnDown(e, act, btn), { signal, passive: false });
      const end = (e) => this._btnUp(e, act, btn);
      btn.addEventListener('pointerup', end, { signal });
      btn.addEventListener('pointercancel', end, { signal });
      btn.addEventListener('lostpointercapture', end, { signal });
      btn.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    }
    this.root.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    window.addEventListener('blur', () => this.resetInputs(), { signal });
  }

  _padDown(e, pad, zone) {
    if (!this.enabled || !this.visible) return;
    e.preventDefault();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const rect = pad.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    this.pads.set(zone, { id: e.pointerId, lastX: e.clientX, lastY: e.clientY, centerX, centerY });
    try { pad.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    this._moveKnob(pad, e.clientX - centerX, e.clientY - centerY, zone === 'look' ? 30 : 42);
    if (zone === 'move') this._updateMoveFromPoint(e.clientX, e.clientY);
  }

  _padMove(e, pad, zone) {
    const p = this.pads.get(zone);
    if (!p || p.id !== e.pointerId) return;
    e.preventDefault();
    if (zone === 'look') {
      const dx = e.clientX - p.lastX, dy = e.clientY - p.lastY;
      p.lastX = e.clientX; p.lastY = e.clientY;
      this.touchState.lookDx += dx * 1.15;
      this.touchState.lookDy += dy * 1.15;
      // clamp accumulated look in case the game loop is paused
      this.touchState.lookDx = Math.max(-260, Math.min(260, this.touchState.lookDx));
      this.touchState.lookDy = Math.max(-260, Math.min(260, this.touchState.lookDy));
      this._moveKnob(pad, e.clientX - p.centerX, e.clientY - p.centerY, 30);
    } else {
      this._updateMoveFromPoint(e.clientX, e.clientY);
      this._moveKnob(pad, e.clientX - p.centerX, e.clientY - p.centerY, 42);
    }
  }

  _padUp(e, pad, zone) {
    const p = this.pads.get(zone);
    if (!p || (e.pointerId !== undefined && p.id !== e.pointerId)) return;
    this.pads.delete(zone);
    this._resetKnob(pad);
    if (zone === 'move') { this.touchState.moveX = 0; this.touchState.moveY = 0; }
  }

  _updateMoveFromPoint(x, y) {
    const p = this.pads.get('move');
    if (!p) return;
    const max = 48;
    let dx = (x - p.centerX) / max, dy = (y - p.centerY) / max;
    const len = Math.hypot(dx, dy);
    if (len > 1) { dx /= len; dy /= len; }
    if (Math.abs(dx) < 0.08) dx = 0;
    if (Math.abs(dy) < 0.08) dy = 0;
    this.touchState.moveX = Math.max(-1, Math.min(1, dx));
    this.touchState.moveY = Math.max(-1, Math.min(1, -dy)); // up = thrust forward
  }

  _moveKnob(pad, dx, dy, max) {
    const knob = pad.querySelector('.touch-stick');
    if (!knob) return;
    const len = Math.hypot(dx, dy);
    if (len > max) { dx = (dx / len) * max; dy = (dy / len) * max; }
    knob.style.transform = `translate(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${dy.toFixed(1)}px))`;
  }

  _resetKnob(pad) {
    const knob = pad.querySelector('.touch-stick');
    if (knob) knob.style.transform = 'translate(-50%, -50%)';
  }

  _btnDown(e, act, btn) {
    if (!this.enabled || !this.visible) return;
    e.preventDefault();
    e.stopPropagation();
    try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    if (HOLDS.includes(act)) {
      this.held.add(act);
      btn.classList.add('held');
      this._syncHeld();
    } else if (TAPS.includes(act)) {
      btn.classList.add('held');
      this._tap(act);
    }
  }

  _btnUp(e, act, btn) {
    btn.classList.remove('held');
    if (HOLDS.includes(act)) {
      this.held.delete(act);
      this._syncHeld();
    }
  }

  _syncHeld() {
    const h = this.held;
    this.touchState.fire = h.has('fire');
    this.touchState.secondary = h.has('secondary');
    this.touchState.boost = h.has('boost');
    this.touchState.vertical = (h.has('up') ? 1 : 0) - (h.has('down') ? 1 : 0);
    this.touchState.roll = (h.has('rollR') ? 1 : 0) - (h.has('rollL') ? 1 : 0);
  }

  _tap(act) {
    const g = this.game || {};
    try {
      if (act === 'flare') g.fireFlare?.();
      else if (act === 'cycle') g.cyclePrimary?.(1);
      else if (act === 'map') { g.mapOpen = !g.mapOpen; }
      else if (act === 'pause') this.opts.onPause?.();
    } catch (err) { console.warn('touch action failed', act, err); }
  }

  resetInputs() {
    this.held.clear();
    for (const pad of [this.lookPad, this.movePad]) { pad && this._resetKnob(pad); }
    this.pads.clear();
    for (const btn of this.buttons?.values() || []) btn.classList.remove('held');
    if (this.touchState) {
      this.touchState.lookDx = 0; this.touchState.lookDy = 0;
      this.touchState.moveX = 0; this.touchState.moveY = 0;
      this.touchState.vertical = 0; this.touchState.roll = 0;
      this.touchState.boost = false; this.touchState.fire = false; this.touchState.secondary = false;
    }
  }

  setEnabled(on) {
    this.enabled = !!on;
    this.touchState.active = this.enabled;
    this.root.classList.toggle('hidden', !this.enabled);
    this.root.style.display = this.enabled ? '' : 'none';
    document.body.classList.toggle('touch-on', this.enabled);
    if (this.game) this.game.touchEnabled = this.enabled;
    if (this.enabled) this.setVisible(this.visible);
    else this.resetInputs();
  }

  setVisible(visible) {
    this.visible = !!visible;
    if (!this.root) return;
    const show = this.enabled && this.visible;
    this.root.style.visibility = show ? '' : 'hidden';
    this.root.style.pointerEvents = show ? '' : 'none';
    if (!show) this.resetInputs();
  }

  destroy() {
    try { this.abort.abort(); } catch { /* ignore */ }
    this.root?.remove();
    document.body.classList.remove('touch-on');
    if (this.game) this.game.touchEnabled = false;
    this.root = null;
  }
}
