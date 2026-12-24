// Expedition carry: pure helpers, Game.getExpeditionCarry and startOffline wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Game } from '../src/game/game.js';
import {
  CARRY_MIN_SHIELD_PCT, normalizeUpgrades, carriedShield, shieldFraction,
} from '../src/game/carry.js';
import { UPGRADES, UPGRADE_IDS } from '../src/shared/features.js';

const proto = Game.prototype;
const maxes = Object.fromEntries(UPGRADE_IDS.map((id) => [id, UPGRADES[id].max]));
const gameSrc = await readFile(new URL('../src/game/game.js', import.meta.url), 'utf8');

test('normalizeUpgrades keeps known ids, floors counts and clamps to each max', () => {
  assert.deepEqual(normalizeUpgrades({ damage: 2.9, shield: 99, speed: -3, bogus: 4, regen: '2' }, UPGRADE_IDS, maxes), { damage: 2, shield: 3, regen: 2 });
  assert.deepEqual(normalizeUpgrades({ damage: 0, ammo: null, firerate: 'x' }, UPGRADE_IDS, maxes), {});
  assert.deepEqual(normalizeUpgrades(null, UPGRADE_IDS, maxes), {});
  assert.deepEqual(normalizeUpgrades([1, 2], UPGRADE_IDS, maxes), {}, 'arrays are rejected');
  assert.deepEqual(normalizeUpgrades({ damage: 2 }, ['damage'], {}), {}, 'missing max means the id is dropped');
});

test('carriedShield clamps to the minimum share, the cap and whole numbers', () => {
  assert.equal(CARRY_MIN_SHIELD_PCT, 0.25);
  assert.equal(carriedShield(100, 0.5), 50);
  assert.equal(carriedShield(100, 0.05), 25, 'never below 25% of the cap');
  assert.equal(carriedShield(100, 2), 100, 'never above the cap');
  assert.equal(carriedShield(125, 0.6), 75);
  assert.equal(carriedShield(100, Number.NaN), 100, 'bad pct falls back to full shield');
  assert.equal(carriedShield(100, undefined), 100);
  assert.equal(carriedShield(100, 0.333), 33);
  assert.equal(carriedShield(0, 0.5), 0);
  assert.equal(carriedShield(55, 0.5, 0.5), 28);
  assert.equal(carriedShield(100, 0.4, 0.5), 50, 'custom minimum applies');
});

test('shieldFraction returns a clamped 0..1 share', () => {
  assert.equal(shieldFraction(50, 100), 0.5);
  assert.equal(shieldFraction(0, 100), 0);
  assert.equal(shieldFraction(-10, 100), 0);
  assert.equal(shieldFraction(150, 100), 1);
  assert.equal(shieldFraction(50, 0), 0);
  assert.equal(shieldFraction(Number.NaN, 100), 0);
});

test('getExpeditionCarry returns shield share and a copy of upgrades after the match ends', () => {
  const fake = {
    ended: true,
    upgrades: { damage: 2, shield: 1 },
    world: { maxShield: 100 },
    me: { shield: 75 },
    upgradeCount: proto.upgradeCount,
    maxShield: proto.maxShield,
  };
  const carry = proto.getExpeditionCarry.call(fake);
  assert.deepEqual(carry, { shieldPct: 0.6, upgrades: { damage: 2, shield: 1 } });
  assert.notEqual(carry.upgrades, fake.upgrades, 'upgrades are copied');
  carry.upgrades.damage = 99;
  assert.equal(fake.upgrades.damage, 2, 'changing the snapshot does not change the run');

  // A dead pilot carries no shield; the next mine still applies its minimum share.
  const dead = { ...fake, me: { shield: 0 } };
  assert.equal(proto.getExpeditionCarry.call(dead).shieldPct, 0);
  const noShip = { ...fake, me: null };
  assert.equal(proto.getExpeditionCarry.call(noShip).shieldPct, 0);
});

test('startOffline wires optional carry and expedition inputs without changing the normal banner', () => {
  assert.match(gameSrc, /import \{[^}]*normalizeUpgrades, carriedShield, shieldFraction[^}]*\} from '\.\/carry\.js'/);
  assert.match(gameSrc, /const carry = opts\.carry && typeof opts\.carry === 'object' \? opts\.carry : null/);
  assert.match(gameSrc, /this\.me\.shield = carriedShield\(this\.maxShield\(\), carryPct\)/);
  assert.match(gameSrc, /const expedition = opts\.expedition && typeof opts\.expedition === 'object' \? opts\.expedition : null/);
  assert.match(gameSrc, /opts\.bannerTitle \? String\(opts\.bannerTitle\) : expedition \?/);
  assert.match(gameSrc, /EXPEDITION CARRY — UPGRADES AND SHIELD DAMAGE CARRIED OVER/);
  assert.match(gameSrc, /EXPEDITION — \$\{expTag\}/);
  // The carry block must run after resetMe and before the shield cap is used for the banner.
  const resetAt = gameSrc.indexOf('this.resetMe(spawnPointForMatch(world, mode, 0, this.team), now);');
  const carryAt = gameSrc.indexOf('const carry = opts.carry');
  const bannerAt = gameSrc.indexOf('this.showBanner(bannerTitle, bannerSub, 3.0);', resetAt);
  const carryMethodAt = gameSrc.indexOf('getExpeditionCarry() {');
  assert.ok(resetAt > 0 && carryAt > resetAt && bannerAt > carryAt && carryMethodAt > bannerAt, 'carry runs after resetMe and before the banner');
  // getExpeditionCarry must be a Game method so scripts/check.mjs resolves it.
  assert.match(gameSrc, /^  getExpeditionCarry\(\) \{/m);
});
