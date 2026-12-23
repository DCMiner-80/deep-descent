// Interactive Flight School onboarding. Self-contained DOM card + polling checks.
export const TUTORIAL_KEY = 'dd_tutorial_done';

export function tutorialDone() {
  try { return localStorage.getItem(TUTORIAL_KEY) === '1'; } catch { return false; }
}

const STEPS = [
  {
    id: 'lock', title: 'Capture the view',
    text: 'Click (or tap) the game view to take control of your ship. On a computer this locks the mouse so you can aim.',
    hint: 'Click anywhere on the mine view.',
  },
  {
    id: 'thrust', title: 'Light the engines',
    text: 'Hold W to thrust forward. A, S and D strafe. Space and C move you up and down. Q and E roll the hull.',
    hint: 'Hold [W] for a moment.',
  },
  {
    id: 'fire', title: 'Weapons hot',
    text: 'Hold the left mouse button to fire your primary weapon. Right mouse fires your equipped missile. 1, 2 or 3 switches primaries you have in your loadout.',
    hint: 'Hold [Left Mouse] to fire.',
  },
  {
    id: 'map', title: 'Read the tactical map',
    text: 'Press M to toggle the tactical map, or hold Tab to peek at it. It shows rooms, hostiles, relays and your objective.',
    hint: 'Press [M] or [Tab].',
  },
  {
    id: 'pause', title: 'Pause and tune your ship',
    text: 'Press Esc to open settings. Rebind keys, pick a colorblind palette, scale the HUD or switch on performance mode.',
    hint: 'Press [Esc].',
  },
];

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
    this.base = { shots: 0, speed: 0 };
    this._onKey = () => this.check();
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
    this.dotEls = STEPS.map(() => {
      const d = document.createElement('span');
      d.className = 'tutorial-dot';
      this.dots.append(d);
      return d;
    });
    this.titleEl = document.createElement('h3');
    this.titleEl.className = 'tutorial-title';
    this.textEl = document.createElement('p');
    this.textEl.className = 'tutorial-text';
    this.hintEl = document.createElement('p');
    this.hintEl.className = 'tutorial-hint';
    this.skipBtn = document.createElement('button');
    this.skipBtn.type = 'button';
    this.skipBtn.className = 'tutorial-skip';
    this.skipBtn.textContent = 'Skip tutorial';
    this.skipBtn.addEventListener('click', () => this.skip());
    card.append(head, this.dots, this.titleEl, this.textEl, this.hintEl, this.skipBtn);
    document.body.append(card);
    this.card = card;
    this._render();
  }

  start() {
    this.stop();
    clearTimeout(this.doneTimer); this.doneTimer = null;
    this.active = true;
    this.flags = {};
    this.step = 0;
    this.card.classList.remove('hidden', 'tutorial-done');
    this.card.style.display = '';
    this.skipBtn.style.display = '';
    this._enterStep();
    this.timer = setInterval(() => this.check(), 120);
    window.addEventListener('keydown', this._onKey);
  }

  notify(action) {
    if (!action) return;
    this.flags[action] = true;
    if (this.active) this.check();
  }

  _enterStep() {
    const g = this.game || {};
    this.base = {
      shots: Array.isArray(g.localShots) ? g.localShots.length : 0,
      speed: g.me?.v && typeof g.me.v.length === 'function' ? g.me.v.length() : 0,
    };
    this._render();
  }

  _render() {
    const i = Math.min(this.step, STEPS.length - 1);
    const s = STEPS[i];
    this.titleEl.textContent = s.title;
    this.textEl.textContent = s.text;
    this.hintEl.textContent = s.hint;
    this.counter.textContent = `STEP ${i + 1} / ${STEPS.length}`;
    this.dotEls.forEach((d, idx) => {
      d.classList.toggle('done', idx < this.step);
      d.classList.toggle('current', idx === this.step && this.active);
    });
  }

  _condition(stepId) {
    const g = this.game || {};
    const f = this.flags;
    if (stepId === 'lock') {
      return !!(g.screenMode === 'match' && g.matchActive && (g.locked || f.lock || g.touchEnabled));
    }
    if (stepId === 'thrust') {
      if (f.thrust) return true;
      const keys = g.keys;
      if (keys && typeof keys.has === 'function') {
        if (keys.has('KeyW') || keys.has('ArrowUp') || keys.has('ShiftLeft')) return true;
      }
      const speed = g.me?.v && typeof g.me.v.length === 'function' ? g.me.v.length() : 0;
      return speed > 5 && speed > this.base.speed + 1.2;
    }
    if (stepId === 'fire') {
      if (f.fire) return true;
      const shots = Array.isArray(g.localShots) ? g.localShots.length : 0;
      return shots > this.base.shots;
    }
    if (stepId === 'map') return !!(g.mapOpen || g.mapHeld || f.map);
    if (stepId === 'pause') return !!f.pause;
    return true;
  }

  check() {
    if (!this.active) return;
    let guard = 0;
    while (this.active && guard < STEPS.length + 1) {
      guard++;
      const stepId = STEPS[this.step]?.id;
      if (!stepId || !this._condition(stepId)) break;
      if (this.step >= STEPS.length - 1) { this._finish(); return; }
      this.step++;
      this._enterStep();
    }
  }

  _finish() {
    if (!this.active) return;
    this.active = false;
    this._stopPolling();
    try { localStorage.setItem(TUTORIAL_KEY, '1'); } catch { /* ignore */ }
    this.dotEls.forEach((d) => { d.classList.add('done'); d.classList.remove('current'); });
    this.card.classList.add('tutorial-done');
    this.kicker.textContent = 'FLIGHT SCHOOL COMPLETE';
    this.counter.textContent = `${STEPS.length} / ${STEPS.length}`;
    this.titleEl.textContent = 'You are cleared to launch';
    this.textEl.textContent = 'Nice flying. Destroy the relays, break the reactor, then escape before meltdown. Good hunting, pilot.';
    this.hintEl.textContent = '✓ Training complete';
    this.skipBtn.style.display = 'none';
    try { this.game?.addToast?.('FLIGHT SCHOOL COMPLETE — GOOD HUNTING, PILOT', 'good'); } catch { /* ignore */ }
    clearTimeout(this.doneTimer);
    this.doneTimer = setTimeout(() => {
      this.doneTimer = null;
      this._hide();
      this.onDone?.();
    }, 1700);
  }

  skip() {
    if (!this.active) { this._hide(); return; }
    this.active = false;
    this._stopPolling();
    this._hide();
    this.onSkip?.();
  }

  stop() {
    this.active = false;
    this._stopPolling();
    clearTimeout(this.doneTimer); this.doneTimer = null;
    this._hide();
  }

  _stopPolling() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    window.removeEventListener('keydown', this._onKey);
  }

  _hide() {
    this.card?.classList.add('hidden');
    if (this.card) this.card.style.display = 'none';
  }

  destroy() {
    this.stop();
    this.card?.remove();
    this.card = null;
  }
}
