// Regression tests for batch delivery when the realtime socket buffer is full.
// The socket drops a batch (broadcast returns false) when it is not open or its send
// buffer is over 64 KiB; sendBatch must keep gameplay events for the next batch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/game/game.js';
import { RoomSocket } from '../src/game/net.js';

const proto = Game.prototype;

function makeFake(transport) {
  return {
    transport, me: { p: {} }, pid: 'p1', joinOrder: 1, matchId: 2, team: 0, isHost: false,
    outShots: [], outEvents: [], packSelf: () => [0, 0, 0],
  };
}

function fakeTransport(results) {
  const queue = Array.isArray(results) ? [...results] : [results];
  const sent = [];
  return {
    connected: true,
    sent,
    broadcast(event, data) {
      const ok = queue.length > 1 ? queue.shift() : queue[0];
      if (ok !== false) sent.push({ event, data: JSON.parse(JSON.stringify(data)) });
      return ok;
    },
  };
}

test('sendBatch retries gameplay events in order when a full socket buffer drops the batch', () => {
  const transport = fakeTransport([false, true]);
  const fake = makeFake(transport);
  const events = [['r_kill', 3, 'p1', 'wasp', 130], ['wave_clear', 2]];
  fake.outEvents.push(...events);

  proto.sendBatch.call(fake, true);
  assert.equal(transport.sent.length, 0);
  assert.deepEqual(fake.outEvents, events, 'events stay queued after a dropped batch');

  proto.sendBatch.call(fake, true);
  assert.equal(transport.sent.length, 1);
  assert.deepEqual(transport.sent[0].data.ev, events, 'next batch carries the events in the original order');
  assert.equal(fake.outEvents.length, 0);

  proto.sendBatch.call(fake, true);
  assert.equal(transport.sent.length, 2);
  assert.equal(transport.sent[1].data.ev, undefined, 'events are sent only once after success');
});

test('sendBatch drops events when the transport is not connected', () => {
  const transport = fakeTransport(false);
  transport.connected = false;
  const fake = makeFake(transport);
  fake.outEvents.push(['r_kill', 0, 'p1', 'drone', 100]);

  proto.sendBatch.call(fake, true);
  assert.equal(fake.outEvents.length, 0);
  assert.equal(transport.sent.length, 0);
});

test('sendBatch leaves a successful batch unchanged and keeps the queue empty', () => {
  const transport = fakeTransport(true);
  const fake = makeFake(transport);
  fake.outEvents.push(['r_kill', 1, 'p2', 'drone', 100]);

  proto.sendBatch.call(fake, true);
  assert.equal(transport.sent.length, 1);
  assert.deepEqual(transport.sent[0].data.ev, [['r_kill', 1, 'p2', 'drone', 100]]);
  assert.equal(fake.outEvents.length, 0);
});

test('sendBatch drops events without a transport connected flag (fake transports, link state unknown)', () => {
  const transport = { broadcast: () => false };
  const fake = makeFake(transport);
  fake.outEvents.push(['r_kill', 0, 'p1', 'drone', 100]);
  proto.sendBatch.call(fake, true);
  assert.equal(fake.outEvents.length, 0);
});

test('sendBatch keeps the queued events bounded when the buffer stays full', () => {
  const transport = fakeTransport(false);
  const fake = makeFake(transport);
  for (let i = 0; i < 450; i++) fake.outEvents.push(['r_kill', i, 'p1', 'drone', 100]);

  proto.sendBatch.call(fake, true);
  assert.equal(fake.outEvents.length, 400);
  assert.equal(fake.outEvents[0][1], 50, 'the oldest events are dropped first');
  assert.equal(fake.outEvents[399][1], 449);
});

test('RoomSocket.connected is true only with an open socket', () => {
  const sock = new RoomSocket({ code: 'ABCD', onMessage() {}, onStatus() {} });
  assert.equal(sock.connected, false);
  sock.conn = {};
  assert.equal(sock.connected, false, 'no connected status yet');
  sock.status = 'connected';
  assert.equal(sock.connected, true);
  sock.status = 'disconnected';
  assert.equal(sock.connected, false);
  sock.status = 'connected';
  sock.conn = null;
  assert.equal(sock.connected, false);
});
