// 3D spectate: read-only live viewer. Worker route, client API, app wiring, game statics, HTML/i18n.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../src/worker.js';
import { DICTS } from '../src/client/i18n.js';
import { api } from '../src/game/net.js';
import { makeEnv, req, roomRow, memberRow, runCalls, ORIGIN } from './helpers/fake-d1.mjs';

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

function fakeRealtimeHub(captured) {
  return {
    idFromName: (name) => name,
    get: () => ({
      async fetch(request) {
        const body = JSON.parse(await request.text());
        captured.push({ path: new URL(request.url).pathname, body });
        return Response.json({
          ticket: 'a'.repeat(64), expiresAt: Date.now() + 30000,
          websocketUrl: `ws://127.0.0.1:8788/.well-known/freebuff/realtime?ticket=${'a'.repeat(64)}`,
        });
      },
    }),
  };
}

function spectateEnv(room, { members = [memberRow()], captured = [], realtime = true, suspendedUntil = 0 } = {}) {
  const made = makeEnv({
    first: [
      [/SELECT suspended_until FROM users WHERE sub = \?/i, () => (suspendedUntil ? { suspended_until: suspendedUntil } : null)],
      [/SELECT \* FROM rooms WHERE code = \?/i, () => room],
      [/SELECT 1 AS ok FROM room_members WHERE room_code = \? AND user_sub = \?/i, (args) => (members.some((m) => m.user_sub === args[1]) ? { ok: 1 } : null)],
    ],
    all: [
      [/FROM room_members WHERE room_code = \? ORDER BY joined_at ASC/i, () => ({ results: members })],
    ],
  });
  if (realtime) made.env.REALTIME = fakeRealtimeHub(captured);
  return made;
}

const spectateReq = (user, body = {}) => req('/api/rooms/ABCD/spectate', {
  method: 'POST', user, body, headers: { Origin: ORIGIN },
});

test('spectate route requires sign-in', async () => {
  const captured = [];
  const { env } = spectateEnv(roomRow({ status: 'playing', match_id: 3, seed: 77 }), { captured });
  const res = await worker.fetch(spectateReq('', {}), env);
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'sign_in_required' });
  assert.equal(captured.length, 0, 'no realtime ticket is minted for signed-out visitors');
});

test('spectate route rejects missing and finished rooms without a ticket', async () => {
  const captured = [];
  const missing = spectateEnv(null, { captured });
  const r1 = await worker.fetch(spectateReq('bob'), missing.env);
  assert.equal(r1.status, 404);
  assert.deepEqual(await r1.json(), { error: 'room_not_found' });

  const fin = spectateEnv(roomRow({ status: 'finished', match_id: 3, seed: 77 }), { captured });
  const r2 = await worker.fetch(spectateReq('bob'), fin.env);
  assert.equal(r2.status, 409);
  assert.deepEqual(await r2.json(), { error: 'room_finished' });
  assert.equal(captured.length, 0, 'finished rooms never mint spectator tickets');
});

test('private rooms only let members or the host spectate', async () => {
  const captured = [];
  const room = roomRow({ status: 'playing', is_private: 1, host_sub: 'dev:alice', match_id: 4, seed: 1234 });
  const outsider = spectateEnv(room, { members: [memberRow()], captured });
  const r1 = await worker.fetch(spectateReq('bob'), outsider.env);
  assert.equal(r1.status, 403);
  assert.deepEqual(await r1.json(), { error: 'not_member' });
  assert.equal(captured.length, 0);
  assert.equal(runCalls(outsider.calls, /INSERT INTO room_members/i).length, 0);

  const host = spectateEnv(room, { members: [memberRow()], captured });
  const r2 = await worker.fetch(spectateReq('alice'), host.env);
  assert.equal(r2.status, 200);
  assert.equal(captured.length, 1, 'the host may watch their own private room');
});

test('public live room spectate returns a view-only ticket without joining the crew', async () => {
  const captured = [];
  const room = roomRow({ status: 'playing', match_id: 5, seed: 987654, mode: 'coop', map: 'trench', launch_crew: 3 });
  const { env, calls } = spectateEnv(room, { members: [memberRow()], captured });
  const res = await worker.fetch(spectateReq('bob'), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.code, 'ABCD');
  assert.equal(body.room.code, 'ABCD');
  assert.equal(body.room.status, 'playing');
  assert.equal(body.room.matchId, 5);
  assert.equal(body.room.seed, 987654);
  assert.equal(body.room.mode, 'coop');
  assert.equal(typeof body.realtime.websocketUrl, 'string');
  assert.equal(body.room.selfIndex, -1, 'the viewer is not listed as a member');

  assert.equal(captured.length, 1);
  assert.equal(captured[0].path, '/ticket');
  assert.equal(captured[0].body.room, 'room:ABCD');
  assert.equal(captured[0].body.publish, true, 'spectators may send the read-only hello that asks for a sync');
  assert.equal(captured[0].body.presence, false, 'spectators never send presence, so the crew list does not change');
  assert.ok(String(captured[0].body.userId).includes('bob'));
  assert.equal(captured[0].body.origin, ORIGIN);

  assert.equal(runCalls(calls, /INSERT INTO room_members/i).length, 0, 'spectating never inserts a room member');
  assert.equal(runCalls(calls, /DELETE FROM match_queue/i).length, 0, 'spectating never touches the queue');
  assert.equal(runCalls(calls, /UPDATE rooms SET/i).length, 0, 'spectating never updates the room');
});

test('spectate route reports realtime unavailability and suspensions cleanly', async () => {
  const room = roomRow({ status: 'lobby', match_id: 0, seed: 0 });
  const noRt = spectateEnv(room, { realtime: false });
  const r1 = await worker.fetch(spectateReq('bob'), noRt.env);
  assert.equal(r1.status, 503);
  assert.deepEqual(await r1.json(), { error: 'realtime_unavailable' });

  const captured = [];
  const suspended = spectateEnv(room, { captured, suspendedUntil: Date.now() + 60000 });
  const r2 = await worker.fetch(spectateReq('bob'), suspended.env);
  assert.equal(r2.status, 403);
  assert.equal((await r2.json()).error, 'suspended');
  assert.equal(captured.length, 0);
});

test('net.js exposes the spectate API and a renewable spectator ticket URL', () => {
  assert.equal(typeof api.spectateRoom, 'function');
  const net = read('src/game/net.js');
  assert.match(net, /spectateRoom: \(code\) => request\(`\/api\/rooms\/\$\{encodeURIComponent\(code\)\}\/spectate`/);
  assert.ok(net.includes('this.ticketUrl = ticketUrl || \'\';'));
  assert.ok(net.includes('...(this.ticketUrl ? { ticketUrl: this.ticketUrl } : {}),'));
});

test('main.js wires Watch Live, the spectate session flow and its guards', () => {
  const main = read('src/client/main.js');
  for (const fn of ['async function watchRoom(codeRaw)', 'function spectateInfoFromRoom(room)', 'function startSpectate(res)',
    'function handleSpectateRoomEvent(data)', 'function leaveSpectate()']) {
    assert.ok(main.includes(fn), `main.js has ${fn}`);
  }
  assert.ok(main.includes('const res = await api.spectateRoom(code);'));
  assert.ok(main.includes("const ticketUrl = `/api/rooms/${encodeURIComponent(room.code)}/spectate`;"));
  assert.ok(main.includes('new RoomSocket({ code: room.code, ticketUrl, onStatus: handleSocketStatus, onMessage: handleSocketMessage })'));
  assert.ok(main.includes('game.spectate(spectateInfoFromRoom(room));'));
  assert.ok(main.includes('game.spectateStart({ matchId: data.matchId'));
  assert.ok(main.includes('game.spectateEnded(data.summary || null);'));
  assert.ok(main.includes("$('spectate-exit')?.addEventListener('click', () => leaveSpectate());"));

  const listStart = main.indexOf('function renderRoomList(');
  const listEnd = main.indexOf('function recordRow(', listStart);
  const listBody = main.slice(listStart, listEnd);
  assert.ok(listBody.includes("t('rooms.watch')"), 'Open Mines shows a WATCH LIVE button');
  assert.ok(listBody.includes('watchRoom(r.code)'), 'the watch button starts the spectate flow');
  assert.ok(listBody.includes("r.status === 'lobby' || r.status === 'playing'"), 'only lobby and live rooms can be watched');

  assert.match(main, /function sendPresence\(\) \{\n  \/\/ Spectator tickets cannot send presence[\s\S]*?if \(state\.spectating\) return;/);
  assert.ok(main.includes("if (state.spectating) handleSpectateRoomEvent(data); else handleServerRoomEvent(data);"));
  assert.ok(main.includes('if (state.room && !state.offline && !state.spectating && payload?.matchId) api.syncState'));
  assert.ok(main.includes('if (state.spectating) {\n    if (e.code === \'Escape\') { e.preventDefault(); leaveSpectate(); }\n    return;\n  }'));
  assert.ok(main.includes('state.touch?.setVisible(state.screen === \'game\' && game.screenMode === \'match\' && !state.spectating);'));
  assert.ok(main.includes('state.touch?.setVisible(name === \'game\' && game.screenMode === \'match\' && !state.spectating);'));
  assert.ok(main.includes('state.spectating = false;\n  game.leaveSession();'), 'cleanupLocal clears the spectate flag');
  assert.ok(main.includes("if (game.touchEnabled || state.spectating) return;"));
  assert.ok(main.includes('if (state.spectating) leaveSpectate(); else leaveRoom();'));
});

test('game.js spectate mode is read-only, readies via sync and never ends the match locally', () => {
  const src = read('src/game/game.js');
  const methods = ['spectate(info = {})', 'spectateAttach(info = {})', 'spectateStart(info = {})', 'spectateEnded(summary = null)',
    'activateSpectateFromSync(data, now)', 'handleSpectateBatch(data, from, rec, now)', 'spectateEventVisible(ev)',
    'syncSpectateState()', 'spectateRoster()', 'ensureSpectateTarget(force = false)', 'cycleSpectateTarget(dir = 1)',
    'updateSpectateBar()', 'updateSpectateCamera(dt)', 'updateSpectate(dt, now)', 'sendSpectateHello()', 'resetSpectate()'];
  for (const sig of methods) assert.ok(src.includes(`\n  ${sig} {`), `game.js defines ${sig}`);

  assert.ok(src.includes("this.transport.broadcast('hello', { i: this.pid, j: 999, n: this.name, c: this.color, t: 0, a: 0, w: 1, spec: 1 });"),
    'spectators send a spec-only hello that asks for a sync');
  assert.ok(src.includes('if (this.spectating) { this.updateSpectate(dt, now); return; }'), 'updateMatch routes spectators to updateSpectate');
  assert.ok(src.includes('if (this.ended || this.spectating) return;'), 'endMatchLocal is blocked while spectating');
  assert.ok(src.includes('  triggerFinisher(title) {\n    if (this.spectating) return 0;'));
  assert.ok(src.includes('  queueUpgradePick(reason = \'PICK ONE CARD — IT LASTS FOR THIS RUN\') {\n    if (this.spectating) return;'));
  assert.ok(src.includes('if (this.spectating) { this.outShots.length = 0; this.outEvents.length = 0; return; }'), 'sendBatch is blocked for spectators');
  assert.ok(src.includes('if (this.spectating) { this.handleSpectateBatch(data, from, rec, now); return; }'));
  assert.ok(src.includes('if (this.spectating) { this.activateSpectateFromSync(data, now); return; }'));
  assert.ok(src.includes('if (this.spectating) {\n      this.helloCooldown = 0; this.syncRetryAt = 0;\n      if (this.screenMode === \'match\' && !this.spectateWaiting) this.sendSpectateHello();\n      return;\n    }'), 'socket ready re-asks for a sync');
  assert.ok(src.includes('this.cycleSpectateTarget(back ? -1 : 1);'), 'arrow keys cycle the watched pilot');

  // Spectate hello: answer with a sync only, never add the viewer to the roster.
  const helloStart = src.indexOf('  handleHello(data) {');
  const helloBody = src.slice(helloStart, src.indexOf('\n  handleBatch(data) {', helloStart));
  const specAt = helloBody.indexOf('if (data.spec) {');
  const ensureAt = helloBody.indexOf('this.ensurePlayer(pid');
  assert.ok(specAt > 0 && ensureAt > specAt, 'spec hellos return before ensurePlayer');

  // The spectate block never writes gameplay messages, spawns a ship, or ends matches.
  const blockStart = src.indexOf('// 3D spectate: watch a live room read-only.');
  const blockEnd = src.indexOf('// Identity, scores and host election', blockStart);
  assert.ok(blockStart > 0 && blockEnd > blockStart);
  const block = src.slice(blockStart, blockEnd);
  for (const banned of ['outEvents.push', 'outShots.push', 'resetMe(', 'hostEndMatch(', 'endMatchLocal(', 'sendBatch(', 'applyLocalDamage(', 'sendHello(true', 'ensurePlayer(']) {
    assert.equal(block.includes(banned), false, `spectate block must not call ${banned}`);
  }
  const visibleStart = block.indexOf('spectateEventVisible(ev) {');
  const visibleBody = block.slice(visibleStart, block.indexOf('syncSpectateState() {', visibleStart));
  for (const banned of ["'mission'", "'exit'", "'survival_win'", "_req'"]) {
    assert.equal(visibleBody.includes(banned), false, `spectate events exclude ${banned}`);
  }
  assert.ok(visibleBody.includes("'core_take'") && visibleBody.includes("'mine_event'") && visibleBody.includes("'prop_down'"));
});

test('spectate bar markup, ids, styles and translations are present', () => {
  const html = read('public/index.html');
  for (const id of ['spectate-bar', 'spectate-name', 'spectate-hint', 'spectate-exit']) {
    const hits = html.match(new RegExp(`id="${id}"`, 'g')) || [];
    assert.equal(hits.length, 1, `index.html has #${id} once`);
  }
  assert.ok(html.includes('data-i18n="spectate.exit"') && html.includes('data-i18n="spectate.hint"') && html.includes('data-i18n="spectate.live"'));

  const css = read('src/client/styles.css');
  assert.ok(css.includes('.spectate-bar {'));
  assert.ok(css.includes('#hud.spectating .hud-tl'));
  assert.ok(css.includes('#hud.spectating #finisher-overlay'));
  assert.ok(css.includes('display: none !important;'));

  const keys = ['spectate.exit', 'spectate.live', 'spectate.hint', 'spectate.connecting', 'spectate.waitingStart',
    'spectate.noPilots', 'spectate.watching', 'spectate.ended', 'spectate.endedHint'];
  for (const key of keys) {
    assert.ok(Object.hasOwn(DICTS.en, key), `en has ${key}`);
    assert.ok(Object.hasOwn(DICTS.es, key), `es has ${key}`);
    assert.ok(Object.hasOwn(DICTS.pt, key), `pt has ${key}`);
    assert.notEqual(DICTS.es[key], DICTS.en[key], `es translates ${key}`);
    assert.notEqual(DICTS.pt[key], DICTS.en[key], `pt translates ${key}`);
  }
  assert.ok(DICTS.en['spectate.watching'].includes('{name}'));
});
