// Shared rules for the growth features: chaos rule, Mine Night rewards, season track,
// daily ghost samples and the named bot pilot roster.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MODIFIERS } from '../src/shared/config.js';
import {
  normalizeModifier, chaosConfig, CHAOS_RULES, mineNightRange, mineNightActive, mineNightXp,
  MINE_NIGHT_SKIN, MINE_NIGHT_XP_MULT, seasonTrack, SEASON_TRACK, seasonKey,
  normalizeGhostSamples, ghostFromReplay, GHOST_MAX_POINTS, BOT_PILOT_ROSTER, BOT_PILOT_SKILLS,
  resolveSelection, profileFromRow, COSMETICS,
} from '../src/shared/features.js';

const utc = (y, mo, d, h = 0, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s);

test('rail and lowg are valid modifiers in every mode; meltdown stays co-op only', () => {
  assert.ok(MODIFIERS.rail && MODIFIERS.lowg);
  for (const mode of ['coop', 'anarchy', 'team', 'survival']) {
    assert.equal(normalizeModifier('rail', mode), 'rail');
    assert.equal(normalizeModifier('lowg', mode), 'lowg');
  }
  assert.equal(normalizeModifier('meltdown', 'anarchy'), 'none');
  assert.equal(normalizeModifier('meltdown', 'coop'), 'meltdown');
  assert.equal(normalizeModifier('bogus', 'coop'), 'none');
});

test('chaos rule rotates each ISO week and names a valid modifier and map', () => {
  const a = chaosConfig(utc(2026, 12, 21, 12, 0, 0)); // Monday of one week
  const b = chaosConfig(utc(2026, 12, 22, 12, 0, 0)); // same week, same rule
  assert.deepEqual(a, b);
  assert.match(a.weekKey, /^\d{4}-W\d{2}$/);
  assert.ok(CHAOS_RULES.some((r) => r.id === a.id));
  assert.equal(MODIFIERS[a.modifier]?.id, a.modifier);
  assert.ok(['abyss', 'arena', 'circuit', 'trench', 'spire'].includes(a.mapId));
  assert.equal(a.mode, 'anarchy');
  assert.ok(a.bots >= 1 && a.bots <= 6);
  assert.ok(a.endsAt > a.startsAt);
  const seen = new Set();
  for (let w = 0; w < CHAOS_RULES.length; w++) seen.add(chaosConfig(utc(2026, 1, 5) + w * 7 * 86400000).id);
  assert.equal(seen.size, CHAOS_RULES.length, 'every rule appears across one rotation');
});

test('Mine Night doubles XP only inside the Saturday window', () => {
  assert.equal(MINE_NIGHT_XP_MULT, 2);
  assert.equal(mineNightActive(utc(2026, 12, 26, 19, 30, 0)), true);
  assert.equal(mineNightActive(utc(2026, 12, 26, 18, 59, 0)), false);
  assert.equal(mineNightXp(300, utc(2026, 12, 26, 19, 30, 0)), 600);
  assert.equal(mineNightXp(300, utc(2026, 12, 26, 12, 0, 0)), 300);
  assert.equal(mineNightXp(4000, utc(2026, 12, 26, 20, 0, 0)), 5000, 'bonus stays capped');
  assert.equal(mineNightXp(-5, utc(2026, 12, 26, 20, 0, 0)), 0);
  assert.equal(MINE_NIGHT_SKIN, 'minenight');
  assert.ok(mineNightRange(utc(2026, 12, 26, 19, 30, 0)).active);
});

test('the Mine Night skin is grant-only and selection accepts granted ids', () => {
  const conf = COSMETICS.skins.find((s) => s.id === 'minenight');
  assert.ok(conf && conf.unlockLevel > 50);
  assert.equal(resolveSelection({ skin: 'minenight' }, 50).skin, 'standard');
  assert.equal(resolveSelection({ skin: 'minenight' }, 1, ['minenight']).skin, 'minenight');
  const p = profileFromRow({ skin: 'minenight', xp: 0 }, ['minenight']);
  assert.equal(p.cosmetics.skin, 'minenight');
  assert.ok(p.unlocked.skin.includes('minenight'));
});

test('season track lists rewards by level and reports the next reward', () => {
  const now = utc(2026, 12, 24, 12, 0, 0);
  const t1 = seasonTrack(now, 1);
  assert.equal(t1.season, seasonKey(now));
  assert.equal(t1.total, SEASON_TRACK.length);
  assert.equal(t1.unlockedCount, 0);
  assert.equal(t1.next.id, SEASON_TRACK[0].id);
  const t5 = seasonTrack(now, 5);
  assert.ok(t5.unlockedCount >= 4);
  assert.ok(t5.items.filter((i) => i.level <= 5).every((i) => i.unlocked));
  const all = seasonTrack(now, 50);
  assert.equal(all.unlockedCount, all.total);
  assert.equal(all.next, null);
  assert.ok(t5.items.every((i) => i.name && i.kind && i.field && i.tier >= 1));
});

test('ghost samples validate, round and reject bad input', () => {
  const good = normalizeGhostSamples([[0, 1.04, 2.46, -3], [1.5, 4, 5, 6], [3, 7, 8, 9]]);
  assert.deepEqual(good, [[0, 1, 2.5, -3], [1.5, 4, 5, 6], [3, 7, 8, 9]]);
  assert.equal(normalizeGhostSamples([[0, 1, 2, 3]]), null, 'needs at least two points');
  assert.equal(normalizeGhostSamples([[0, 1, 2, 3], [1, 99999, 2, 3]]), null);
  assert.equal(normalizeGhostSamples([[5, 1, 2, 3], [2, 4, 5, 6]]), null, 'time must not go back');
  assert.equal(normalizeGhostSamples([[0, 1, 2], [1, 4, 5]]), null);
  assert.equal(normalizeGhostSamples('nope'), null);
  const big = Array.from({ length: GHOST_MAX_POINTS + 1 }, (_, i) => [i, 0, 0, 0]);
  assert.equal(normalizeGhostSamples(big), null, 'too many points');
});

test('ghostFromReplay takes the first pilot path and downsamples to the cap', () => {
  const replay = {
    samples: [
      { t: 0, p: [[0, 0, 0]] },
      { t: 1.5, p: [[10, 0, 5]] },
      { t: 3, p: [[20, 0, 10], [99, 99, 99]] },
    ],
  };
  assert.deepEqual(ghostFromReplay(replay), [[0, 0, 0, 0], [1.5, 10, 0, 5], [3, 20, 0, 10]]);
  const long = { samples: Array.from({ length: 1000 }, (_, i) => ({ t: i * 1.5, p: [[i, 0, 0]] })) };
  const thin = ghostFromReplay(long, 50);
  assert.equal(thin.length, 50);
  assert.equal(thin[0][0], 0);
  assert.equal(thin[thin.length - 1][0], 1498.5);
  assert.equal(ghostFromReplay({ samples: [] }), null);
  assert.equal(ghostFromReplay({ samples: [{ t: 0, p: [[0, 0, 0]] }] }), null);
  assert.equal(ghostFromReplay(null), null);
});

test('bot pilot roster has six named pilots with valid skills and ships', () => {
  assert.equal(BOT_PILOT_ROSTER.length, 6);
  assert.equal(new Set(BOT_PILOT_ROSTER.map((b) => b.name)).size, 6);
  for (const b of BOT_PILOT_ROSTER) {
    assert.ok(b.name && b.taunt);
    assert.ok(Object.hasOwn(BOT_PILOT_SKILLS, b.skill), b.skill);
    assert.ok(['scout', 'vanguard', 'juggernaut'].includes(b.shipClass), b.shipClass);
  }
  assert.ok(BOT_PILOT_SKILLS.ace.dmg > BOT_PILOT_SKILLS.pilot.dmg);
  assert.ok(BOT_PILOT_SKILLS.cadet.dmg < BOT_PILOT_SKILLS.pilot.dmg);
});
