// Voice chat ICE config route: signed-in only, STUN defaults, optional TURN from env.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { voiceIceServers } from '../src/worker.js';
import { makeEnv, req, post } from './helpers/fake-d1.mjs';

test('GET /api/voice/ice requires sign-in', async () => {
  const { env } = makeEnv();
  const res = await worker.fetch(req('/api/voice/ice'), env);
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'sign_in_required' });
});

test('GET /api/voice/ice returns STUN defaults and no-store JSON for signed-in pilots', async () => {
  const { env } = makeEnv();
  const res = await worker.fetch(req('/api/voice/ice', { user: 'alice' }), env);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /application\/json/);
  assert.match(res.headers.get('cache-control') || '', /no-store/);
  assert.match(res.headers.get('cache-control') || '', /private/);
  const data = await res.json();
  assert.ok(Array.isArray(data.iceServers));
  assert.equal(data.iceServers.length, 1);
  assert.deepEqual(data.iceServers[0], { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] });
});

test('voiceIceServers adds one TURN entry from VOICE_TURN_URL, username and credential', () => {
  const data = voiceIceServers({
    VOICE_TURN_URL: 'turn:turn.example.com:3478?transport=udp, turns:turn.example.com:5349?transport=tcp',
    VOICE_TURN_USERNAME: '  pilot  ',
    VOICE_TURN_CREDENTIAL: '  s3cret-token  ',
  });
  assert.equal(data.iceServers.length, 2);
  assert.deepEqual(data.iceServers[1], {
    urls: ['turn:turn.example.com:3478?transport=udp', 'turns:turn.example.com:5349?transport=tcp'],
    username: 'pilot',
    credential: 's3cret-token',
  });
});

test('voiceIceServers ignores partial, invalid and duplicate TURN config', () => {
  assert.equal(voiceIceServers({ VOICE_TURN_URL: 'turn:turn.example.com:3478' }).iceServers.length, 1, 'URL only is not enough');
  assert.equal(voiceIceServers({ VOICE_TURN_URL: 'turn:turn.example.com:3478', VOICE_TURN_USERNAME: 'u' }).iceServers.length, 1, 'missing credential');
  assert.equal(voiceIceServers({ VOICE_TURN_URL: 'turn:turn.example.com:3478', VOICE_TURN_CREDENTIAL: 'c' }).iceServers.length, 1, 'missing username');
  assert.equal(voiceIceServers({ VOICE_TURN_URL: 'turn:turn.example.com:3478', VOICE_TURN_USERNAME: '   ', VOICE_TURN_CREDENTIAL: 'c' }).iceServers.length, 1, 'blank username');
  for (const bad of ['http://evil.example.com', 'turn:bad_host:3478', 'turn:bad/host:3478', 'turn:', 'turn:host:99999', 'turn:host:0', 'turn:host:3478?transport=sctp', 'javascript:alert(1)', 'turn:.example.com:3478', 'turn:-bad-:3478', 'turn:bad..host:3478']) {
    const out = voiceIceServers({ VOICE_TURN_URL: bad, VOICE_TURN_USERNAME: 'u', VOICE_TURN_CREDENTIAL: 'c' });
    assert.equal(out.iceServers.length, 1, `rejects ${bad}`);
  }
  const long = voiceIceServers({ VOICE_TURN_URL: 'turn:turn.example.com:3478', VOICE_TURN_USERNAME: 'u'.repeat(300), VOICE_TURN_CREDENTIAL: 'c' });
  assert.equal(long.iceServers.length, 1, 'overlong username is ignored');
});

test('voiceIceServers accepts bracketed IPv6 TURN hosts and strips control characters from credentials', () => {
  const data = voiceIceServers({
    VOICE_TURN_URL: 'turn:[2001:db8::1]:3478?transport=udp',
    VOICE_TURN_USERNAME: 'u\nX\u0000',
    VOICE_TURN_CREDENTIAL: 'tok\r\nen',
  });
  assert.equal(data.iceServers.length, 2);
  assert.deepEqual(data.iceServers[1].urls, ['turn:[2001:db8::1]:3478?transport=udp']);
  assert.equal(data.iceServers[1].username, 'uX');
  assert.equal(data.iceServers[1].credential, 'token');
});

test('voiceIceServers keeps at most three valid TURN URLs and removes duplicates', () => {
  const url = 'turn:turn.example.com:3478';
  const data = voiceIceServers({
    VOICE_TURN_URL: [url, 'turn:a.example.com:3478', 'turn:b.example.com:3478?transport=tcp', 'turn:c.example.com:5349', 'turn:d.example.com:3478', url].join(','),
    VOICE_TURN_USERNAME: 'u',
    VOICE_TURN_CREDENTIAL: 'c',
  });
  assert.equal(data.iceServers[1].urls.length, 3);
  assert.deepEqual(data.iceServers[1].urls, [url, 'turn:a.example.com:3478', 'turn:b.example.com:3478?transport=tcp']);
});

test('voiceIceServers returns fresh arrays each call', () => {
  const a = voiceIceServers({});
  const b = voiceIceServers({});
  assert.notEqual(a.iceServers, b.iceServers);
  assert.notEqual(a.iceServers[0].urls, b.iceServers[0].urls);
  assert.notEqual(a.iceServers[0], b.iceServers[0]);
  a.iceServers[0].urls.push('mutated');
  assert.equal(b.iceServers[0].urls.length, 2);
  assert.equal(voiceIceServers({}).iceServers[0].urls.length, 2);
});

test('POST /api/voice/ice is not a valid route', async () => {
  const { env } = makeEnv();
  const res = await worker.fetch(post('/api/voice/ice', 'alice', {}), env);
  assert.equal(res.status, 404);
});
