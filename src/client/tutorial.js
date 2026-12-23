// Interactive Flight School onboarding. Self-contained DOM card + polling checks.
import { t } from './i18n.js';

export const TUTORIAL_KEY = 'dd_tutorial_done';
export const ADVANCED_KEY = 'dd_tutorial_advanced_done';
export const COOP_KEY = 'dd_tutorial_coop_done';

export function tutorialDone() {
  try { return localStorage.getItem(TUTORIAL_KEY) === '1'; } catch { return false; }
}

export function advancedTutorialDone() {
  try { return localStorage.getItem(ADVANCED_KEY) === '1'; } catch { return false; }
}

export function coopTutorialDone() {
  try { return localStorage.getItem(COOP_KEY) === '1'; } catch { return false; }
}

const BASIC_STEPS = [
  {
    id: 'lock', track: 'basic', title: 'Capture the view',
    text: 'Click (or tap) the game view to take control of your ship. On a computer this locks the mouse so you can aim.',
    hint: 'Click anywhere on the mine view.',
  },
  {
    id: 'thrust', track: 'basic', title: 'Light the engines',
    text: 'Hold W to thrust forward. A, S and D strafe. Space and C move you up and down. Q and E roll the hull.',
    hint: 'Hold [W] for a moment.',
  },
  {
    id: 'fire', track: 'basic', title: 'Weapons hot',
    text: 'Hold the left mouse button to fire your primary weapon. Right mouse fires your equipped missile. 1, 2 or 3 switches primaries you have in your loadout.',
    hint: 'Hold [Left Mouse] to fire.',
  },
  {
    id: 'map', track: 'basic', title: 'Read the tactical map',
    text: 'Press M to toggle the tactical map, or hold Tab to peek at it. It shows rooms, hostiles, relays and your objective.',
    hint: 'Press [M] or [Tab].',
  },
  {
    id: 'pause', track: 'basic', title: 'Pause and tune your ship',
    text: 'Press Esc to open settings. Rebind keys, pick a colorblind palette, scale the HUD or switch on performance mode.',
    hint: 'Press [Esc].',
  },
];

const ADVANCED_STEPS = [
  {
    id: 'boost', track: 'advanced', title: 'Light the afterburner',
    text: 'Hold Shift while you thrust to burn the afterburner. It drains the boost bar, then recharges when you let go. Use it to break off or reach the exit before meltdown.',
    hint: 'Hold [Shift] while you fly.',
  },
  {
    id: 'flare', track: 'advanced', title: 'Deploy a flare',
    text: 'Press F to drop a decoy flare. Incoming missiles chase flares instead of you. You carry four, and they recharge over time.',
    hint: 'Press [F] to drop a flare.',
  },
  {
    id: 'comms', track: 'advanced', title: 'Call it out',
    text: 'Press V to ping the spot ahead of you for the crew, or use the quick radio: Z (attack), G (defend), H (help) and J (nice). Radio lines show in the feed.',
    hint: 'Press [V] to ping, or [Z] / [G] / [H] / [J] for radio.',
  },
  {
    id: 'briefing', track: 'advanced', title: 'Know the mine',
    text: 'Relays shield the reactor until both are down. Core Warden Prime gets faster in each of its three phases. Hazards hurt any ship that lingers, and downed allies in Mine Run can be revived with R.',
    hint: 'Press [Finish training] when you are ready.',
  },
];

// Guided first Mine Run: a short co-op track driven by game.getCoopTutorialState().
function coopSteps() {
  return [
    { id: 'coop-move', track: 'coop', title: t('coop.step1.title'), text: t('coop.step1.text'), hint: t('coop.step1.hint') },
    { id: 'coop-relay', track: 'coop', title: t('coop.step2.title'), text: t('coop.step2.text'), hint: t('coop.step2.hint') },
    { id: 'coop-reactor', track: 'coop', title: t('coop.step3.title'), text: t('coop.step3.text'), hint: t('coop.step3.hint') },
    { id: 'coop-escape', track: 'coop', title: t('coop.step4.title'), text: t('coop.step4.text'), hint: t('coop.step4.hint') },
  ];
}

// Which lessons run for a given mode: "auto" gives the full course to new pilots
// and the advanced course to pilots who already finished the basics.
export function resolveTutorialSteps(track = 'auto', basicDone = tutorialDone()) {
  if (track === 'basic') return BASIC_STEPS.map((s) => ({ ...s }));
  if (track === 'advanced') return ADVANCED_STEPS.map((s) => ({ ...s }));
  if (track === 'coop') return coopSteps();
  const steps = basicDone ? ADVANCED_STEPS : [...BASIC_STEPS, ...ADVANCED_STEPS];
  return steps.map((s) => ({ ...s }));
}

export class Tutorial {
  constructor(game, { onDone, onSkip } = {}) {
    this.game = game;
    this.onDone = onDone;
    this.onSkip = onSkip;
    this.active = false;
    this.step = 0;
    this.flags = {};
    this.timer = null;
    this.doneTimer = null;
    this.steps = resolveTutorialSteps('basic');
    this.includeBasic = true;
    this.includeAdvanced = false;
    this.includeCoop = false;
    this.basicRecorded = false;
    this.base = { shots: 0, speed: 0, flares: 0, boost: 100 };
    this._onKey = (e) => this._handleKey(e);
    this._build();
  }

  _build() {
    const card = document.createElement('div');
    card.id = 'tutorial-card';
    card.className = 'tutorial-card hidden';
    card.setAttribute('role', 'status');
    card.setAttribute('aria-live', 'polite');
    const head = document.createElement('div');
    head.className = 'tutorial-head';
    this.kicker = document.createElement('span');
    this.kicker.className = 'tutorial-kicker';
    this.kicker.textContent = 'FLIGHT SCHOOL';
    this.counter = document.createElement('span');
    this.counter.className = 'tutorial-count';
    head.append(this.kicker, this.counter);
    this.dots = document.createElement('div');
    this.dots.className = 'tutorial-dots';
    this.dotEls = [];
    this.titleEl = document.createElement('h3');
    this.titleEl.className = 'tutorial-title';
    this.textEl = document.createElement('p');
    this.textEl.className = 'tutorial-text';
    this.hintEl = document.createElement('p');
    this.hintEl.className = 'tutorial-hint';
    this.nextBtn = document.createElement('button');
    this.nextBtn.type = 'button';
    this.nextBtn.className = 'tutorial-next';
    this.nextBtn.textContent = 'Next lesson';
    this.nextBtn.style.cssText = 'font-family: var(--display); font-size: 11.5px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: #05131d; background: var(--gold); border: 1px solid var(--gold); padding: 6px 12px; cursor: pointer;';
    this.nextBtn.addEventListener('click', () => this._confirmStep());
    this.skipBtn = document.createElement('button');
    this.skipBtn.type = 'button';
    this.skipBtn.className = 'tutorial-skip';
    this.skipBtn.textContent = 'Skip tutorial';
    this.skipBtn.addEventListener('click', () => this.skip());
    const actions = document.createElement('div');
    actions.style.cssText = 'display: flex; flex-wrap: wrap; align-items: center; gap: 8px;';
    actions.append(this.nextBtn, this.skipBtn);
    card.append(head, this.dots, this.titleEl, this.textEl, this.hintEl, actions);
    document.body.append(card);
    this.card = card;
    this._buildDots(this.steps.length);
    this._render();
  }

  _buildDots(count) {
    this.dots.replaceChildren();
    this.dotEls = Array.from({ length: count }, () => {
      const d = document.createElement('span');
      d.className = 'tutorial-dot';
      this.dots.append(d);
      return d;
    });
  }

  start(track = 'auto') {
    this.stop();
    const steps = resolveTutorialSteps(track);
    this.steps = steps.length ? steps : resolveTutorialSteps('advanced');
    this.includeBasic = this.steps.some((s) => s.track === 'basic');
    this.includeAdvanced = this.steps.some((s) => s.track === 'advanced');
    this.includeCoop = this.steps.some((s) => s.track === 'coop');
    this.basicRecorded = false;
    this.active = true;
    this.flags = {};
    this.step = 0;
    this.kicker.textContent = this.includeCoop ? t('coop.kicker') : this.includeBasic ? 'FLIGHT SCHOOL' : 'ADVANCED FLIGHT SCHOOL';
    this.skipBtn.textContent = t('tutorial.skip');
    this.skipBtn.style.display = '';
    this._buildDots(this.steps.length);
    this.card.classList.remove('hidden', 'tutorial-done');
    this._enterStep();
    this.timer = setInterval(() => this.check(), 120);
    window.addEventListener('keydown', this._onKey);
    window.addEventListener('keyup', this._onKey);
  }

  notify(action) {
    if (!action) return;
    this.flags[action] = true;
    if (this.active) this.check();
  }

  _currentStep() {
    return this.steps[this.step] || null;
  }

  // The mission can end in the same frame the pilot escapes, before the poll sees cs.escaped.
  completeCoop() {
    if (!this.active || !this.includeCoop) return;
    this.step = this.steps.length - 1;
    this._finish();
  }

  _confirmStep() {
    if (!this.active) return;
    const step = this._currentStep();
    if (!step || step.track !== 'advanced') return;
    this.flags[`ok:${step.id}`] = true;
    this.check();
  }

  _enterStep() {
    const g = this.game || {};
    this.base = {
      shots: Array.isArray(g.localShots) ? g.localShots.length : 0,
      speed: g.me?.v && typeof g.me.v.length === 'function' ? g.me.v.length() : 0,
      flares: Number.isFinite(g.me?.flares) ? g.me.flares : 0,
      boost: Number.isFinite(g.me?.boost) ? g.me.boost : 100,
    };
    this._render();
  }

  _render() {
    const i = Math.min(this.step, this.steps.length - 1);
    const s = this.steps[i] || this.steps[0];
    if (!s) return;
    this.titleEl.textContent = s.title;
    this.textEl.textContent = s.text;
    this.hintEl.textContent = s.hint;
    this.counter.textContent = this.includeCoop ? t('tutorial.step', { n: i + 1, total: this.steps.length }) : `STEP ${i + 1} / ${this.steps.length}`;
    this.dotEls.forEach((d, idx) => {
      d.classList.toggle('done', idx < this.step);
      d.classList.toggle('current', idx === this.step && this.active);
    });
    const showNext = s.track === 'advanced' && this.active;
    this.nextBtn.style.display = showNext ? '' : 'none';
    this.nextBtn.textContent = i === this.steps.length - 1 ? t('tutorial.finish') : t('tutorial.next');
  }

  // Detect the keys the advanced lessons ask for. The listener only lives while the tutorial is active.
  _handleKey(e) {
    if (!this.active) return;
    const step = this._currentStep();
    if (!step || step.track !== 'advanced') return;
    const t = e.target;
    const tag = (t?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || t?.isContentEditable) return;
    const g = this.game || {};
    if (g.chatOpen) return;
    const code = e.code || '';
    const action = typeof g.actionForCode === 'function' ? g.actionForCode(code) : null;
    let hit = false;
    if (code === 'ShiftLeft' || code === 'ShiftRight' || action === 'boosting') {
      this.flags.boost = true; if (step.id === 'boost') hit = true;
    }
    if (code === 'KeyF' || action === 'flare') {
      this.flags.flare = true; if (step.id === 'flare') hit = true;
    }
    if (code === 'KeyV' || action === 'ping') {
      this.flags.ping = true; if (step.id === 'comms') hit = true;
    }
    if (code === 'KeyZ' || code === 'KeyG' || code === 'KeyH' || code === 'KeyJ') {
      this.flags.radio = true; if (step.id === 'comms') hit = true;
    }
    if (hit) this.check();
  }

  _condition(step) {
    const g = this.game || {};
    const f = this.flags;
    if (f[`ok:${step.id}`] && step.track === 'advanced') return true;
    if (step.track === 'coop') {
      const cs = typeof g.getCoopTutorialState === 'function' ? g.getCoopTutorialState() : null;
      if (!cs) return false;
      if (step.id === 'coop-move') return !!cs.moved;
      if (step.id === 'coop-relay') {
        // Relays only weaken the reactor, so skip past this lesson once the reactor is already down.
        if (cs.exitUnlocked || Number(cs.reactorHpFrac) <= 0.02) return true;
        return Number(cs.relaysTotal) > 0 ? Number(cs.relaysBroken || 0) >= Number(cs.relaysTotal) : Number(cs.kills || 0) >= 1;
      }
      if (step.id === 'coop-reactor') return !!cs.exitUnlocked || Number(cs.reactorHpFrac) <= 0.02;
      if (step.id === 'coop-escape') return !!cs.escaped;
      return false;
    }
    if (step.id === 'lock') {
      return !!(g.screenMode === 'match' && g.matchActive && (g.locked || f.lock || g.touchEnabled));
    }
    if (step.id === 'thrust') {
      const speed = g.me?.v && typeof g.me.v.length === 'function' ? g.me.v.length() : 0;
      return speed > 5 && speed > this.base.speed + 1.2;
    }
    if (step.id === 'fire') {
      const shots = Array.isArray(g.localShots) ? g.localShots.length : 0;
      return shots > this.base.shots;
    }
    if (step.id === 'map') return !!(g.mapOpen || g.mapHeld || f.map);
    if (step.id === 'pause') return !!f.pause;
    if (step.id === 'boost') {
      if (f.boost || g.touch?.boost) return true;
      if (typeof g.isDown === 'function' && g.isDown('boosting', 'ShiftLeft')) return true;
      return Number.isFinite(g.me?.boost) && g.me.boost < this.base.boost - 0.5;
    }
    if (step.id === 'flare') {
      if (f.flare) return true;
      return Number.isFinite(g.me?.flares) && g.me.flares < this.base.flares;
    }
    if (step.id === 'comms') return !!(f.ping || f.radio);
    if (step.id === 'briefing') return false;
    return true;
  }

  check() {
    if (!this.active) return;
    let guard = 0;
    while (this.active && guard < this.steps.length + 1) {
      guard++;
      const step = this._currentStep();
      if (!step || !this._condition(step)) break;
      // Record the basic course as soon as its last lesson is cleared, even when advanced lessons follow.
      if (this.includeBasic && !this.basicRecorded && step.track === 'basic' && this.steps[this.step + 1]?.track !== 'basic') {
        this.basicRecorded = true;
        try { localStorage.setItem(TUTORIAL_KEY, '1'); } catch { /* ignore */ }
      }
      if (this.step >= this.steps.length - 1) { this._finish(); return; }
      this.step++;
      this._enterStep();
    }
  }

  _finish() {
    if (!this.active) return;
    this.active = false;
    this._stopPolling();
    if (this.includeCoop) {
      try { localStorage.setItem(COOP_KEY, '1'); } catch { /* ignore */ }
      this.dotEls.forEach((d) => { d.classList.add('done'); d.classList.remove('current'); });
      this.card.classList.add('tutorial-done');
      this.counter.textContent = `${this.steps.length} / ${this.steps.length}`;
      this.nextBtn.style.display = 'none';
      this.skipBtn.style.display = 'none';
      this.kicker.textContent = t('coop.complete.kicker');
      this.titleEl.textContent = t('coop.complete.title');
      this.textEl.textContent = t('coop.complete.text');
      this.hintEl.textContent = '✓';
      clearTimeout(this.doneTimer);
      this.doneTimer = setTimeout(() => {
        this.doneTimer = null;
        this._hide();
        this.onDone?.();
      }, 1700);
      return;
    }
    if (this.includeBasic) { try { localStorage.setItem(TUTORIAL_KEY, '1'); } catch { /* ignore */ } }
    if (this.includeAdvanced) { try { localStorage.setItem(ADVANCED_KEY, '1'); } catch { /* ignore */ } }
    this.dotEls.forEach((d) => { d.classList.add('done'); d.classList.remove('current'); });
    this.card.classList.add('tutorial-done');
    this.counter.textContent = `${this.steps.length} / ${this.steps.length}`;
    this.nextBtn.style.display = 'none';
    this.skipBtn.style.display = 'none';
    if (this.includeBasic) {
      this.kicker.textContent = 'FLIGHT SCHOOL COMPLETE';
      this.titleEl.textContent = 'You are cleared to launch';
      this.textEl.textContent = 'Nice flying. Destroy the relays, break the reactor, then escape before meltdown. Good hunting, pilot.';
    } else {
      this.kicker.textContent = 'ADVANCED FLIGHT SCHOOL COMPLETE';
      this.titleEl.textContent = 'Cleared for advanced duty';
      this.textEl.textContent = 'You know the afterburner, flares and crew comms. Watch the relay shields, the hazards and Core Warden Prime. Good hunting, pilot.';
    }
    this.hintEl.textContent = '✓ Training complete';
    try { this.game?.addToast?.(`${this.includeBasic ? 'FLIGHT SCHOOL' : 'ADVANCED FLIGHT SCHOOL'} COMPLETE — GOOD HUNTING, PILOT`, 'good'); } catch { /* ignore */ }
    clearTimeout(this.doneTimer);
    this.doneTimer = setTimeout(() => {
      this.doneTimer = null;
      this._hide();
      this.onDone?.();
    }, 1700);
  }

  skip() {
    const wasActive = this.active;
    this.stop();
    if (wasActive) this.onSkip?.();
  }

  stop() {
    this.active = false;
    this._stopPolling();
    clearTimeout(this.doneTimer); this.doneTimer = null;
    this.nextBtn.style.display = 'none';
    this._hide();
  }

  _stopPolling() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    window.removeEventListener('keydown', this._onKey);
    window.removeEventListener('keyup', this._onKey);
  }

  _hide() {
    this.card?.classList.add('hidden');
  }
}
