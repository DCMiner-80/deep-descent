// Web Push crypto: base64url helpers, VAPID (ES256) and RFC 8291 aes128gcm encryption.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  base64UrlEncode, base64UrlDecode, generateVapidKeys, vapidAuthHeader,
  derivePushKeys, encryptPushPayload, encryptPushPayloadWith,
} from '../src/worker.js';

const enc = new TextEncoder();

test('base64url encode/decode round-trips bytes without padding or unsafe characters', () => {
  const bytes = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255, 62, 63, 43, 47]);
  const encoded = base64UrlEncode(bytes);
  assert.match(encoded, /^[A-Za-z0-9_-]+$/);
  assert.equal(/=/.test(encoded), false);
  assert.deepEqual([...base64UrlDecode(encoded)], [...bytes]);
  assert.deepEqual([...base64UrlDecode(base64UrlEncode(new Uint8Array(0)))], []);
  // Accepts unpadded input of any length.
  assert.deepEqual([...base64UrlDecode('AQID')], [1, 2, 3]);
  assert.deepEqual([...base64UrlDecode('AQ')], [1]);
});

test('RFC 8291 Appendix A test vector encrypts to the exact header and ciphertext', async () => {
  const uaPublic = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
  const asPublic = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const asPrivate = 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw';
  const authSecret = 'BTBZMqHH6r4Tts7J_aSIgg';
  const salt = 'DGv6ra1nlYgDCS1FRnbzlw';
  assert.equal(base64UrlDecode(uaPublic).length, 65);
  assert.equal(base64UrlDecode(asPublic).length, 65);
  assert.equal(base64UrlDecode(salt).length, 16);
  assert.equal(base64UrlDecode(authSecret).length, 16);

  const out = await encryptPushPayloadWith('When I grow up, I want to be a watermelon', {
    uaPublic, authSecret, asPrivateJwk: asPrivate, asPublic, salt,
  });
  const headerB64 = 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const cipherB64 = '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ';
  assert.equal(out.length, 86 + base64UrlDecode(cipherB64).length);
  assert.equal(base64UrlEncode(out.slice(0, 86)), headerB64, '86-byte aes128gcm header (salt, rs=4096, idlen=65, keyid)');
  assert.equal(base64UrlEncode(out.slice(86)), cipherB64, 'AES-128-GCM ciphertext and tag match the RFC vector');
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  assert.equal(dv.getUint32(16, false), 4096);
  assert.equal(out[20], 65);
  assert.equal(out[21], 4);
});

test('derivePushKeys reproduces the RFC 8291 intermediate values', async () => {
  const uaPublic = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
  const uaPublicBytes = base64UrlDecode(uaPublic);
  const uaPrivateJwk = {
    kty: 'EC', crv: 'P-256', ext: false,
    x: base64UrlEncode(uaPublicBytes.slice(1, 33)), y: base64UrlEncode(uaPublicBytes.slice(33, 65)),
    d: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  };
  const asPublic = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const priv = await crypto.subtle.importKey('jwk', uaPrivateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const pub = await crypto.subtle.importKey('raw', base64UrlDecode(asPublic), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256));
  assert.equal(base64UrlEncode(ecdh), 'kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs', 'RFC shared ECDH secret');

  const { ikm, prk, cek, nonce } = await derivePushKeys(ecdh, 'BTBZMqHH6r4Tts7J_aSIgg', uaPublic, asPublic, 'DGv6ra1nlYgDCS1FRnbzlw');
  assert.equal(base64UrlEncode(ikm), 'S4lYMb_L0FxCeq0WhDx813KgSYqU26kOyzWUdsXYyrg', 'RFC IKM');
  assert.equal(base64UrlEncode(prk), '09_eUZGrsvxChDCGRCdkLiDXrReGOEVeSCdCcPBSJSc', 'RFC PRK');
  assert.equal(base64UrlEncode(cek), 'oIhVW04MRdy2XN9CiKLxTg', 'RFC CEK');
  assert.equal(base64UrlEncode(nonce), '4h_95klXJ5E_qnoN', 'RFC nonce');
});

test('encryptPushPayload produces a body a receiver can decrypt back to the plaintext', async () => {
  const receiver = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPublic = new Uint8Array(await crypto.subtle.exportKey('raw', receiver.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const payload = JSON.stringify({ title: 'Deep Descent', body: 'Party ready. Code ABCD.', url: '/', tag: 'party-ABCD' });

  const out = await encryptPushPayload(payload, base64UrlEncode(uaPublic), base64UrlEncode(auth));
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const salt = out.slice(0, 16);
  assert.equal(dv.getUint32(16, false), 4096);
  assert.equal(out[20], 65);
  const asPublic = out.slice(21, 86);
  assert.equal(asPublic[0], 4);
  const ciphertext = out.slice(86);

  const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, receiver.privateKey, 256));
  const { cek, nonce } = await derivePushKeys(ecdh, auth, uaPublic, asPublic, salt);
  const aes = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aes, ciphertext));
  assert.equal(plain[plain.length - 1], 2, 'padding delimiter is 0x02');
  assert.equal(new TextDecoder().decode(plain.slice(0, -1)), payload);

  // Random encryption must use a fresh salt and fresh sender key each time.
  const again = await encryptPushPayload(payload, base64UrlEncode(uaPublic), base64UrlEncode(auth));
  assert.notEqual(base64UrlEncode(out.slice(0, 16)), base64UrlEncode(again.slice(0, 16)));
  assert.notEqual(base64UrlEncode(asPublic), base64UrlEncode(again.slice(21, 86)));
});

test('generateVapidKeys and vapidAuthHeader build a signed ES256 JWT with the right claims', async () => {
  const keys = await generateVapidKeys();
  assert.match(keys.publicKey, /^[A-Za-z0-9_-]{87}$/);
  const pub = base64UrlDecode(keys.publicKey);
  assert.equal(pub.length, 65);
  assert.equal(pub[0], 4);
  assert.equal(keys.privateJwk.kty, 'EC');
  assert.equal(keys.privateJwk.crv, 'P-256');
  assert.equal(keys.privateJwk.d.length, 43);
  assert.equal(keys.privateJwk.x, base64UrlEncode(pub.slice(1, 33)));
  assert.equal(keys.privateJwk.y, base64UrlEncode(pub.slice(33, 65)));

  const now = 1_800_000_000_000;
  const endpoint = 'https://fcm.googleapis.com/fcm/send/abc123';
  const header = await vapidAuthHeader(endpoint, keys.publicKey, keys.privateJwk, now);
  const m = /^vapid t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(header);
  assert.ok(m, 'Authorization header uses the vapid scheme with t and k');
  assert.equal(m[2], keys.publicKey);
  const [h64, p64, s64] = m[1].split('.');
  const jwtHeader = JSON.parse(new TextDecoder().decode(base64UrlDecode(h64)));
  const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(p64)));
  assert.deepEqual(jwtHeader, { typ: 'JWT', alg: 'ES256' });
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.exp, Math.floor(now / 1000) + 12 * 3600);
  assert.match(claims.sub, /^mailto:/);
  const sig = base64UrlDecode(s64);
  assert.equal(sig.length, 64, 'raw r||s ECDSA signature');
  const verifyKey = await crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', ext: true,
    x: base64UrlEncode(pub.slice(1, 33)), y: base64UrlEncode(pub.slice(33, 65)),
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: { name: 'SHA-256' } }, verifyKey, sig, enc.encode(`${h64}.${p64}`));
  assert.equal(ok, true, 'JWT signature verifies with the public key');

  // Accepts the private JWK as a JSON string too.
  const fromString = await vapidAuthHeader(endpoint, keys.publicKey, JSON.stringify(keys.privateJwk), now);
  assert.ok(fromString.startsWith('vapid t='));
});
