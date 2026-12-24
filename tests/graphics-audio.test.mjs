// Graphics and audio pass: quality-gated shadows, bump textures and 3D positioned sound.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { GameAudio } from '../src/game/audio.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const game = read('src/game/game.js');
const models = read('src/game/models.js');
const audio = read('src/game/audio.js');

test('shadow pass is quality gated', () => {
  assert.match(game, /renderer\.shadowMap\.enabled\s*=\s*false/);
  assert.match(game, /renderer\.shadowMap\.type\s*=\s*THREE\.PCFShadowMap/);
  assert.match(game, /applyShadows\(shadowsOn\)/);
  assert.match(game, /const shadowsOn = s\.effectsQuality === 'high' && !lowFx && !\(Number\(auto\.factor\) < 0\.999\)/);
  assert.match(game, /sl\.castShadow = want/);
  assert.match(game, /if \(this\.shadowsOn === want\) return;/);
  assert.match(game, /this\.updateShadowLight\(\);/);
  assert.match(game, /new THREE\.SpotLight\(/);
});

test('shadows are cast and received by the right objects', () => {
  assert.match(game, /if \(o\.isMesh\) o\.receiveShadow = true/);
  assert.match(game, /if \(o\.isMesh\) o\.castShadow = true/);
  assert.match(game, /shadowLight\.shadow\.mapSize\.set\(1024, 1024\)/);
});

test('mine surfaces use cached bump textures', () => {
  assert.match(models, /function bumpArt\(/);
  assert.match(models, /textureCanvas\(`\$\{kind\}:wallBump`/);
  assert.match(models, /linear: true/);
  assert.match(models, /THREE\.NoColorSpace/);
  assert.match(models, /bumpMap: wallBump, bumpScale: 0\.85/);
  assert.match(models, /bumpMap: floorBump, bumpScale: 1\.0/);
  assert.match(models, /bumpMap: ceilBump, bumpScale: 0\.7/);
  assert.match(models, /tex\.wrapS = tex\.wrapT = THREE\.RepeatWrapping/);
  assert.match(models, /function hullBumpTexture\(/);
  assert.match(models, /m\.bumpMap = hullBump; m\.bumpScale = 0\.32/);
  // Shared textures are cached and reused, so disposeObject must not free them.
  assert.match(models, /tex\.userData\.shared = true/);
});

test('audio exposes a 3D listener and panner nodes', () => {
  assert.match(audio, /setListener\(x, y, z, fx/);
  assert.match(audio, /createPanner\(\)/);
  assert.match(audio, /p\.distanceModel = 'inverse'/);
  assert.match(audio, /p\.panningModel/);
  assert.match(audio, /forwardX\.value = l\.fx/);
  assert.match(audio, /applyListener\(\)/);
  assert.match(game, /this\.audio\.setListener\(/);
  assert.match(game, /this\.updateAudioListener\(\);/);
});

test('world sounds receive positions', () => {
  assert.match(game, /this\.audio\.explosion\(2\.4, dist, p\)/);
  assert.match(game, /this\.audio\.explosion\(1\.7, dist, pos\)/);
  assert.match(game, /this\.audio\.explosion\(1\.1, d, \[bx, by, bz\]\)/);
  assert.match(game, /this\.audio\.enemyShot\(pos\.distanceTo\(this\.me\.p\), \[pos\.x, pos\.y, pos\.z\]\)/);
  assert.match(game, /this\.audio\.pickup\(bp\)/);
  assert.match(game, /this\.audio\.pickup\(ip\)/);
});

test('GameAudio pans positioned sounds using the listener direction', () => {
  const a = new GameAudio();
  assert.equal(a.hasPanner(), false);
  a.setListener(0, 0, 0, 0, 0, -1, 0, 1, 0);
  assert.ok(a.panFor([10, 0, 0]) > 0.99, 'a sound to the right pans right');
  assert.ok(a.panFor([-10, 0, 0]) < -0.99, 'a sound to the left pans left');
  assert.equal(a.panFor([0, 0, -10]), 0, 'a sound ahead stays centered');
  a.setListener(0, 0, 0, 0, 0, 1, 0, 1, 0);
  assert.ok(a.panFor([10, 0, 0]) < -0.99, 'turning around flips the side');
  a.setListener(0, 0, 0, 0, 0, -1, 0, 1, 0);
  // Safe before any AudioContext exists, and bad input is ignored.
  a.setListener(NaN, 0, 0);
  a.applyListener();
  assert.equal(a.panFor(null), 0);
});

test('changed game files pass node --check', () => {
  for (const rel of ['src/game/audio.js', 'src/game/game.js', 'src/game/models.js', 'src/game/effects.js', 'src/game/level.js']) {
    const res = spawnSync(process.execPath, ['--check', path.join(ROOT, rel)], { encoding: 'utf8' });
    assert.equal(res.status, 0, `${rel}: ${res.stderr || res.stdout}`);
  }
});
