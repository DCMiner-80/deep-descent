// Epic expansion checks for src/game/game.js: pure-behavior spot checks on Game prototype
// methods (fake instances, no DOM) plus static wiring checks for the new features.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { Game } from '../src/game/game.js';
import {
  ULTIMATES, EVOLUTION_LEVEL, FINISHER, LEVIATHAN, HEIST, MINE_EVENTS, PROPS, SUDDEN_DEATH,
} from '../src/shared/epic.js';

const proto = Game.prototype;
const src = readFileSync(new URL('../src/game/game.js', import.meta.url), 'utf8');

test('game.js imports the shared epic rules and wires host extras', () => {
  assert.match(src, /from '\.\.\/shared\/epic\.js';/);
  for (const name of [
    'ULTIMATES', 'ultimateFor', 'ultChargeForDamage', 'ultChargeForKill', 'ultChargeAdd',
    'EVOLUTION_LEVEL', 'evolutionFor', 'isEvolvedWeapon', 'evolvedWeapon', 'weaponDisplayName',
    'FINISHER', 'RAID', 'LEVIATHAN', 'SUDDEN_DEATH', 'HEIST', 'isHeistObjective',
    'MINE_EVENTS', 'mineEventById', 'caveInImpacts', 'eventFlightTuning', 'eventHazardTuning',
    'PROPS', 'musicIntensityFor',
  ]) assert.ok(src.includes(name), `epic import missing ${name}`);
  assert.equal((src.match(/this\.applyHostExtras\(data\);/g) || []).length, 3, 'batch, sync and spectate batches apply host extras');
  assert.match(src, /batch\.pr = extra\.pr/);
  assert.match(src, /batch\.cr = extra\.cr/);
  assert.match(src, /batch\.mx = extra\.mx/);
  assert.match(src, /data\.pr = extra\.pr/);
  assert.match(src, /data\.cr = extra\.cr/);
  assert.match(src, /data\.mx = extra\.mx/);
  assert.match(src, /typeof this\.hostSim\.batchExtra === 'function'/);
});

test('new Game methods are defined with two-space indentation (scripts/check.mjs rule)', () => {
  const methods = [
    'triggerFinisher', 'clearFinisher', 'activeMineEvent', 'startMineEvent', 'clearMineEvent', 'scheduleCaveIn',
    'applyHostExtras', 'applyPropSnapshots', 'applyCoreSnapshot', 'markPropDown', 'resetPropsFromWorld',
    'bossDisplayName', 'raidBossState', 'updateMusicIntensity', 'activateUltimate', 'handleUltEvent',
    'announceWeaponEvolution',
  ];
  for (const m of methods) {
    assert.match(src, new RegExp(`^  ${m}\\([^)]*\\) \\{$`, 'm'), `Game.${m} must be a two-space-indented method`);
    assert.ok(src.includes(`this.${m}(`), `Game.${m} is called somewhere`);
  }
});

test('new HUD ids and event kinds are referenced as planned', () => {
  for (const ref of [
    'dom.ultPanel', 'dom.ultFill', 'dom.ultName', 'dom.ultKey',
    'dom.mineEventName', 'dom.mineEventDesc', 'dom.coreLine', 'dom.coreCarrier',
    'dom.primaryEvo', 'dom.secondaryEvo', 'dom.finisherOverlay', 'dom.finisherTitle',
  ]) assert.ok(src.includes(ref), `missing ${ref}`);
  assert.ok(src.includes("this.setVisible('mine-event', true);"));
  assert.ok(src.includes("this.setVisible('mine-event', false);"));
  for (const kind of [
    'ult', 'prop_hit_req', 'prop_hit', 'prop_down', 'core_take', 'core_drop', 'core_done',
    'mine_event', 'mine_event_end', 'boss_awake',
  ]) assert.match(src, new RegExp(`case '${kind}':|\\['${kind}'`), `event kind ${kind} is handled or sent`);
  assert.ok(src.includes("this.outEvents.push(['ult', u.id, this.pid, pos[0], pos[1], pos[2]]);"));
  assert.ok(src.includes("this.outEvents.push(['prop_hit_req', id, dmg, this.pid]);"));
  assert.ok(!src.includes("'KeyN'"), 'KeyN stays reserved for voice');
});

test('ultimates: charge, dome absorb, quake slam and shared rules', () => {
  assert.equal(proto.isPve.call({ matchMode: 'raid' }), true);
  assert.equal(proto.isPve.call({ matchMode: 'coop' }), true);
  assert.equal(proto.isPve.call({ matchMode: 'anarchy' }), false);

  // Aegis Dome absorbs damage before the shield takes it.
  const g = Object.create(Game.prototype);
  const toasts = [];
  Object.assign(g, {
    ended: false, matchMode: 'anarchy', pid: 'p1', lastHitByEnemyAt: 0,
    me: { alive: true, p: new THREE.Vector3(), shield: 100, invulnUntil: 0, domeUntil: performance.now() + 5000, domeAbsorb: 50, lastDamageAt: 0 },
    identityClass: () => ({ shield: 1 }),
    effects: { spawnShockwave() {} },
    addToast: (text) => toasts.push(text),
    audio: { damage() {} },
    recordThreat() {},
    handleLocalDeath() { throw new Error('ship must survive'); },
  });
  g.applyLocalDamage(30, null, null, performance.now());
  assert.equal(g.me.domeAbsorb, 20);
  assert.equal(g.me.shield, 100);
  g.applyLocalDamage(35, null, null, performance.now());
  assert.equal(g.me.domeAbsorb, 0);
  assert.equal(g.me.shield, 85);
  assert.ok(toasts.some((m) => m.includes('AEGIS DOME')));

  // Juggernaut Quake Slam damages hostile bots through the host and spends the charge.
  const q = Object.create(Game.prototype);
  let area = null;
  Object.assign(q, {
    matchActive: true, ended: false, pendingJoin: false, upgradeOpen: false, isHost: true, offline: true,
    pid: 'p1', identity: { shipClass: 'juggernaut' }, settings: { keybinds: {} }, transport: null,
    me: { alive: true, ultCharge: 100, p: new THREE.Vector3(4, 2, -6), v: new THREE.Vector3(), domeUntil: 0, domeAbsorb: 0 },
    hostSim: { applyAreaDamage: (p, r, d, by) => { area = { p, r, d, by }; return 1; } },
    effects: { spawnShockwave() {} }, spawnSparkBurst() {}, addToast() {}, addFeed() {},
    audio: { ultimate() {}, upgradeReady() {} }, outEvents: [], shake: 0, players: new Map(),
    shipBasis: () => ({ fwd: new THREE.Vector3(0, 0, -1), right: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 1, 0) }),
    isPvp: () => false,
  });
  q.activateUltimate();
  assert.ok(area, 'host area damage called');
  assert.deepEqual(area.p, [4, 2, -6]);
  assert.equal(area.r, ULTIMATES.juggernaut.radius);
  assert.equal(area.d, ULTIMATES.juggernaut.dmg);
  assert.equal(area.by, 'p1');
  assert.equal(q.me.ultCharge, 0);

  // Not enough charge: nothing fires and the pilot is told why.
  const deny = Object.create(Game.prototype);
  const denyToasts = [];
  Object.assign(deny, {
    matchActive: true, ended: false, pendingJoin: false, upgradeOpen: false,
    identity: { shipClass: 'scout' }, settings: { keybinds: {} },
    me: { alive: true, ultCharge: 40, p: new THREE.Vector3(), v: new THREE.Vector3() },
    addToast: (text) => denyToasts.push(text), outEvents: [],
  });
  deny.activateUltimate();
  assert.equal(deny.me.ultCharge, 40);
  assert.ok(denyToasts[0].includes('PHASE DASH CHARGING'));

  // Remote Aegis gives the dome to a nearby friendly and not to a far one.
  const a = Object.create(Game.prototype);
  Object.assign(a, {
    ended: false, matchMode: 'team', team: 0, pid: 'p1',
    me: { alive: true, p: new THREE.Vector3(10, 0, 0), domeUntil: 0, domeAbsorb: 0 },
    effects: { spawnDome() {} }, spawnSparkBurst() {},
    isPve: () => false, isPvp: () => true, teamOf: () => 0,
  });
  a.handleUltEvent('aegis', 'p2', 0, 0, 0, 1000);
  assert.equal(a.me.domeAbsorb, ULTIMATES.vanguard.absorb, 'friendly pilot inside the radius gets the dome');
  const far = Object.create(Game.prototype);
  Object.assign(far, {
    ended: false, matchMode: 'coop', pid: 'p1',
    me: { alive: true, p: new THREE.Vector3(400, 0, 0), domeUntil: 0, domeAbsorb: 0 },
    effects: { spawnDome() {} }, spawnSparkBurst() {}, isPve: () => true,
  });
  far.handleUltEvent('aegis', 'p2', 0, 0, 0, 1000);
  assert.equal(far.me.domeAbsorb, 0, 'pilots outside the radius are not protected');
  const enemy = Object.create(Game.prototype);
  Object.assign(enemy, {
    ended: false, matchMode: 'anarchy', pid: 'p1',
    me: { alive: true, p: new THREE.Vector3(5, 0, 0), domeUntil: 0, domeAbsorb: 0 },
    effects: { spawnDome() {} }, spawnSparkBurst() {}, isPve: () => false, isPvp: () => true, teamOf: () => 0,
  });
  enemy.handleUltEvent('aegis', 'p2', 0, 0, 0, 1000);
  assert.equal(enemy.me.domeAbsorb, 0, 'an enemy dome gives no protection in PvP');
});

test('weapon evolutions wire firing, colors and HUD names', () => {
  assert.ok(src.includes('evolvedWeapon(baseSpec, baseSpec.id, this.weaponLevel(w))'), 'primary and secondary firing use evolved stats');
  assert.ok(src.includes('this.effects.createPlayerShotVisual(w, spec.evolved ? spec.color : undefined)'));
  assert.ok(src.includes('this.announceWeaponEvolution(w)'));
  assert.ok(src.includes('EVOLVED · ${pEvo.name.toUpperCase()}'));
  assert.ok(src.includes('weaponDisplayName(pSpec.name, pSpec.id, pLvl)'));
  // Remote shot entries keep the original 7-8 element network format.
  const entryLine = src.split('\n').find((l) => l.includes('const entry = [r2(origin.x)')) || '';
  assert.ok(entryLine.includes('w];'), 'remote shot format unchanged');
  // Evolution announcement uses the shared table and only fires at level 5.
  assert.match(src, /if \(next >= EVOLUTION_LEVEL && cur < EVOLUTION_LEVEL\) this\.announceWeaponEvolution\(w\);/);
  assert.equal(EVOLUTION_LEVEL, 5);
  const g = Object.create(Game.prototype);
  const toasts = [];
  Object.assign(g, { addToast: (m) => toasts.push(m), addFeed() {}, audio: { evolution() {} }, weaponEvolvedFlash: null, me: null });
  g.announceWeaponEvolution(5); // railgun index
  assert.ok(toasts.some((m) => m.includes('RAILGUN EVOLVED') && m.includes('NOVA LANCE')));
});

test('finisher cam: slow motion, overlay, triggers and delayed PvP results', () => {
  assert.match(src, /if \(now < this\.finisherUntil\) dt \*= FINISHER\.slowScale;/);
  assert.match(src, /finNow \? FINISHER\.fovKick : 0/);
  assert.ok(src.includes("this.triggerFinisher('REACTOR CRITICAL');"));
  assert.ok(src.includes('this.triggerFinisher(`${bossName} DOWN`);'));
  assert.ok(src.includes("this.triggerFinisher('FINAL BLOW');"));
  assert.match(src, /this\.finisherTimer = setTimeout\(\(\) => \{[\s\S]*?this\.opts\.onMissionEnd\?\.\(summary\);[\s\S]*?\}, FINISHER\.durationMs\);/);
  assert.ok(src.includes('ov.classList.add(\'on\')') && src.includes('ov.classList.remove(\'on\')'));
  assert.ok(FINISHER.slowScale < 1 && FINISHER.durationMs > 0);
  // triggerFinisher works with a fake instance.
  const g = Object.create(Game.prototype);
  const classes = new Set();
  g.dom = {
    finisherOverlay: { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } },
    finisherTitle: { textContent: '' },
  };
  g.audio = { finisher() {} };
  g.triggerFinisher('FINAL BLOW');
  assert.ok(g.finisherUntil > performance.now());
  assert.equal(g.dom.finisherTitle.textContent, 'FINAL BLOW');
  assert.ok(classes.has('on'));
  g.clearFinisher();
  assert.equal(g.finisherUntil, 0);
  assert.ok(!classes.has('on'));
});

test('mine events: start, refresh, end and DOM panel', () => {
  const g = Object.create(Game.prototype);
  Object.assign(g, {
    screenMode: 'match', matchActive: true, ended: false,
    dom: { mineEventName: { textContent: '' }, mineEventDesc: { textContent: '' } },
    addToast() {}, addFeed() {}, audio: { eventAlert() {} }, me: null,
    world: { cells: [] }, caveInTimers: [], mineEvent: null, mineEventTimer: null,
    setVisible: proto.setVisible,
  });
  const ev = g.startMineEvent('blackout', 7, 4000, false);
  assert.equal(ev.id, 'blackout');
  assert.equal(g.dom.mineEventName.textContent, 'BLACKOUT');
  assert.equal(g.dom.mineEventDesc.textContent, MINE_EVENTS.blackout.desc);
  assert.equal(g.activeMineEvent(), 'blackout');
  assert.equal(g.mineEvent.announced, true);
  // A silent refresh (from a host batch) keeps the same event and does not re-announce.
  g.startMineEvent('blackout', 7, 3900, true);
  assert.equal(g.mineEvent.announced, true);
  assert.equal(g.activeMineEvent(), 'blackout');
  g.clearMineEvent();
  assert.equal(g.mineEvent, null);
  assert.equal(g.activeMineEvent(), '');
  assert.equal(g.startMineEvent('nope', 1, 1000, false), null);
});

test('props and Core Heist snapshots update local state', () => {
  const g = Object.create(Game.prototype);
  g.propState = new Map([
    ['prop-1', { hp: PROPS.fuel.hp, alive: true, type: 'fuel', pos: [0, 0, 0] }],
    ['prop-2', { hp: PROPS.fuel.hp, alive: false, type: 'crate', pos: [1, 0, 0] }],
  ]);
  g.propVisuals = new Map([['prop-1', { visible: true }], ['prop-2', { visible: false }]]);
  g.applyPropSnapshots([['prop-1', 0], ['prop-2', PROPS.crate.hp], ['missing', 5]]);
  assert.equal(g.propState.get('prop-1').alive, false);
  assert.equal(g.propVisuals.get('prop-1').visible, false);
  assert.equal(g.propState.get('prop-2').alive, true);
  assert.equal(g.propVisuals.get('prop-2').visible, true);

  const c = Object.create(Game.prototype);
  c.hostSim = { core: {} };
  c.applyCoreSnapshot(['carried', 3, 4, 5, 'p9']);
  assert.equal(c.coreState, 'carried');
  assert.equal(c.coreCarrier, 'p9');
  assert.deepEqual(c.corePos, [3, 4, 5]);
  assert.equal(c.hostSim.core.state, 'carried');
  assert.equal(c.hostSim.core.carrier, 'p9');
  c.applyCoreSnapshot(['loose', 1, 2, 3, 'p9']);
  assert.equal(c.coreState, 'loose');
  assert.equal(c.coreCarrier, '');
  assert.equal(c.hostSim.core.carrier, null);
  c.applyCoreSnapshot(['bogus', 0, 0, 0, '']);
  assert.equal(c.coreState, 'sealed');
  assert.equal(HEIST.carrySpeedMult < 1, true);
});

test('host extras: mx starts a mine event, ignore junk', () => {
  const g = Object.create(Game.prototype);
  const started = [];
  Object.assign(g, {
    propState: new Map(), hostSim: {},
    screenMode: 'match', matchActive: true, ended: false, dom: {}, me: null, world: { cells: [] },
    caveInTimers: [], mineEvent: null, mineEventTimer: null,
    setVisible: proto.setVisible, addToast() {}, addFeed() {}, audio: { eventAlert() {} },
    startMineEvent: (...a) => { started.push(a); return {}; },
  });
  g.applyHostExtras(null);
  g.applyHostExtras({ mx: ['blackout', 5, 0] });
  g.applyHostExtras({ mx: ['nope', 5, 1000] });
  g.applyHostExtras({ mx: ['grav', 5, 2500] });
  assert.equal(started.length, 1);
  assert.deepEqual(started[0], ['grav', 5, 2500, true]);
});

test('raid helpers: boss name, live HP state and raid music phase', () => {
  const g = Object.create(Game.prototype);
  g.world = { bots: [{ kind: 'warden' }, { kind: 'leviathan', maxHp: 3000 }], reactorPos: [0, 0, 0] };
  g.hostSim = { bots: [{ alive: false, hp: 0, maxHp: 1 }, { alive: true, hp: 1500, maxHp: 3000 }] };
  g.botRender = [null, { pos: new THREE.Vector3(1, 2, 3) }];
  assert.equal(g.bossDisplayName(1), LEVIATHAN.name.toUpperCase());
  assert.equal(g.bossDisplayName(0), 'CORE WARDEN PRIME');
  const st = g.raidBossState();
  assert.equal(st.id, 1);
  assert.equal(st.hp, 1500);
  assert.equal(st.maxHp, 3000);
  assert.equal(st.frac, 0.5);
  assert.deepEqual(st.pos, [1, 2, 3]);
  // No Leviathan in the roster -> null.
  const none = Object.create(Game.prototype);
  none.world = { bots: [{ kind: 'drone' }] };
  none.hostSim = { bots: [] };
  none.botRender = [];
  assert.equal(none.raidBossState(), null);
  assert.ok(src.includes('this.matchMode === \'raid\''));
  assert.ok(src.includes('DUMMY') === false);
});

test('adaptive soundtrack picks calm, combat and critical levels', () => {
  const calls = [];
  const g = Object.create(Game.prototype);
  Object.assign(g, {
    audio: { setIntensity: (l) => calls.push(l) },
    matchActive: true, ended: false, screenMode: 'match', matchMode: 'coop',
    botRender: [], hostSim: { escapeActive: false, bots: [] }, bossPhase: 0, escapeActive: false,
    me: { alive: true, shield: 100 }, maxShield: () => 100, musicIntensity: -1, lastHitByEnemyAt: -99999,
  });
  const now = performance.now();
  g.updateMusicIntensity(now);
  assert.deepEqual(calls, [0]);
  g.updateMusicIntensity(now);
  assert.deepEqual(calls, [0], 'no duplicate call when the level is unchanged');
  g.lastHitByEnemyAt = now; // enemy fired recently -> combat
  g.updateMusicIntensity(now);
  assert.deepEqual(calls, [0, 1]);
  g.escapeActive = true; // meltdown -> critical
  g.updateMusicIntensity(now);
  assert.deepEqual(calls, [0, 1, 2]);
  g.ended = true;
  g.updateMusicIntensity(now);
  assert.deepEqual(calls, [0, 1, 2, 0], 'match end returns the music to calm');
});

test('raid, heist and sudden death are wired through the match flow', () => {
  assert.match(src, /isPve\(\) \{ return this\.matchMode === 'coop' \|\| this\.matchMode === 'survival' \|\| this\.matchMode === 'raid'; \}/);
  assert.ok(src.includes("this.matchMode === 'raid' ? 'LEVIATHAN RAID'"), 'offline mode label');
  assert.ok(src.includes("relays: raidMode ? true : (mode === 'coop' && opts.relays !== false)"));
  assert.ok(src.includes("opts.objective === 'heist' || OBJECTIVE_IDS.includes(opts.objective)"));
  assert.ok(src.includes("else if (this.matchMode === 'raid') this.showBanner('LEVIATHAN RAID'"));
  assert.ok(src.includes("if (this.matchMode === 'raid') this.showBanner(SUDDEN_DEATH.label") === false);
  assert.ok(src.includes('if (this.matchMode === \'survival\' && n >= SUDDEN_DEATH.wave) {'));
  assert.ok(src.includes("else if (this.matchMode === 'raid') {\n      const relaysAlive = this.hostSim.relays.filter((r) => r.alive).length;"));
  assert.ok(src.includes("objTitle = 'LEVIATHAN RAID — BREACH';"));
  assert.ok(src.includes("objTitle = 'LEVIATHAN';"));
  assert.ok(src.includes("dom.reactorValue.textContent = live ? `${Math.ceil(raidBoss.hp)} / ${raidBoss.maxHp}`"));
  assert.ok(src.includes('const coopMode = this.matchMode === \'coop\' || this.matchMode === \'raid\';'), 'raid results count escaped pilots');
  assert.ok(src.includes('if (this.matchMode === \'coop\' && objective === \'heist\')') === false);
  assert.ok(src.includes("if (objective === 'heist') {"), 'heist objective HUD branch');
  assert.ok(src.includes("if (dom.coreLine) {"));
  assert.ok(src.includes('const carrying = this.matchMode === \'coop\' && isHeistObjective(this.world?.objective) && this.coreState === \'carried\' && this.coreCarrier === this.pid;'));
  assert.ok(src.includes('carryK ? HEIST.carrySpeedMult : 1') === false);
  assert.ok(src.includes('const carryK = carrying ? HEIST.carrySpeedMult : 1;'));
});

test('meltdown spectacle and cleanup handlers exist', () => {
  assert.ok(src.includes("this.effects.spawnShockwave?.(base, 0xff5a2a, 18, 0.9);"));
  assert.ok(src.includes('this.effects.spawnEmbers?.(this.world.reactorPos, 0xff7a3d, 12, 2.6);'));
  assert.ok(src.includes('for (const mark of [30, 15, 5]) {'));
  assert.ok(src.includes("this.addToast(`MELTDOWN IN ${mark} SECONDS`, 'danger');"));
  assert.ok(src.includes('const sh = this.settings.screenShake === false ? 0 : this.shake + (meltNow ? 0.1 + 0.04 * Math.sin(this.time * 7) : 0);'));
  assert.ok(src.includes("this.triggerFinisher('REACTOR CRITICAL');"));
  // Cleanup on leave/enter and at match reset.
  assert.ok(src.includes('this.clearFinisher(); this.clearMineEvent();'));
  assert.ok(src.includes('clearTimeout(this.finisherTimer); this.finisherTimer = null; this.finisherPending = false;'));
  assert.ok(src.includes("try { this.audio.setIntensity?.(0); } catch { /* audio is optional */ }"));
  assert.ok(src.includes('this.resetPropsFromWorld();'));
  // Embers and music are throttled in updateMatch.
  assert.ok(src.includes('if (this.musicAcc >= 0.5) { this.musicAcc = 0; this.updateMusicIntensity(now); }'));
});
