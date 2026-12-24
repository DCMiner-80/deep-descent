// Shared rules: weekly Mine Night window (Saturday 19:00-21:00 UTC).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MINE_NIGHT, mineNightRange, weeklyRange } from '../src/shared/features.js';

const utc = (y, mo, d, h = 0, mi = 0, s = 0, ms = 0) => Date.UTC(y, mo - 1, d, h, mi, s, ms);
const HOUR = 3600000;

test('MINE_NIGHT defines the weekly Saturday window', () => {
  assert.deepEqual(MINE_NIGHT, { weekday: 6, startHourUtc: 19, durationMs: 2 * HOUR });
});

test('Wednesday points to the upcoming Saturday 19:00-21:00 UTC window', () => {
  const now = utc(2026, 12, 23, 12, 0, 0); // Wednesday
  const r = mineNightRange(now);
  assert.equal(r.active, false);
  assert.equal(r.start, utc(2026, 12, 26, 19, 0, 0)); // Saturday
  assert.equal(r.end, utc(2026, 12, 26, 21, 0, 0));
  assert.equal(r.nextStart, r.start);
  assert.equal(r.nextEnd, r.end);
});

test('just before the window: not active, starts in one second', () => {
  const now = utc(2026, 12, 26, 18, 59, 59);
  const r = mineNightRange(now);
  assert.equal(r.active, false);
  assert.equal(r.start, utc(2026, 12, 26, 19, 0, 0));
  assert.equal(r.end, utc(2026, 12, 26, 21, 0, 0));
  assert.equal(r.nextStart, r.start);
});

test('window start is inclusive and active', () => {
  const now = utc(2026, 12, 26, 19, 0, 0);
  const r = mineNightRange(now);
  assert.equal(r.active, true);
  assert.equal(r.start, now);
  assert.equal(r.end, utc(2026, 12, 26, 21, 0, 0));
  assert.equal(r.nextStart, utc(2027, 1, 2, 19, 0, 0), 'nextStart is next week');
  assert.equal(r.nextEnd, utc(2027, 1, 2, 21, 0, 0));
});

test('one second before the end is still active', () => {
  const now = utc(2026, 12, 26, 20, 59, 59);
  const r = mineNightRange(now);
  assert.equal(r.active, true);
  assert.equal(r.start, utc(2026, 12, 26, 19, 0, 0));
  assert.equal(r.end, utc(2026, 12, 26, 21, 0, 0));
  assert.equal(r.nextStart, utc(2027, 1, 2, 19, 0, 0));
});

test('window end is exclusive: at 21:00 it points to next Saturday', () => {
  const now = utc(2026, 12, 26, 21, 0, 0);
  const r = mineNightRange(now);
  assert.equal(r.active, false);
  assert.equal(r.start, utc(2027, 1, 2, 19, 0, 0));
  assert.equal(r.end, utc(2027, 1, 2, 21, 0, 0));
  assert.equal(r.nextStart, r.start);
  assert.equal(r.nextEnd, r.end);
});

test('Sunday points to the following Saturday', () => {
  const now = utc(2026, 12, 27, 8, 30, 0);
  const r = mineNightRange(now);
  assert.equal(r.active, false);
  assert.equal(r.start, utc(2027, 1, 2, 19, 0, 0));
  assert.equal(r.end, utc(2027, 1, 2, 21, 0, 0));
  assert.equal(r.nextStart, r.start);
});

test('window stays inside one weekly community mine and nextStart wraps by 7 days', () => {
  for (let day = 19; day <= 26; day++) {
    const now = utc(2026, 12, day, 20, 0, 0);
    const r = mineNightRange(now);
    if (!r.active) continue;
    const week = weeklyRange(r.start);
    assert.equal(weeklyRange(r.end - 1).key, week.key, 'window sits inside one ISO week');
    assert.ok(r.end <= week.end, 'window ends before the next weekly seed');
    assert.equal(r.nextStart - r.start, 7 * 24 * HOUR);
    assert.equal(r.nextEnd - r.end, 7 * 24 * HOUR);
  }
  // Saturday 2026-12-26 19:30 UTC is inside the window and in the same ISO week as Dec 21-27.
  const r = mineNightRange(utc(2026, 12, 26, 19, 30, 0));
  assert.equal(r.active, true);
  assert.equal(weeklyRange(r.start).key, weeklyRange(r.end - 1).key);
});

test('every day over two weeks gives a Saturday 19:00-21:00 UTC window', () => {
  for (let offset = 0; offset < 14; offset++) {
    const now = utc(2026, 12, 20, 12, 0, 0) + offset * 24 * HOUR;
    const r = mineNightRange(now);
    assert.equal(r.end - r.start, MINE_NIGHT.durationMs);
    assert.equal(r.nextEnd - r.nextStart, MINE_NIGHT.durationMs);
    for (const win of [r.start, r.nextStart]) {
      const d = new Date(win);
      assert.equal(d.getUTCDay(), 6, 'window starts on Saturday');
      assert.equal(d.getUTCHours(), 19);
      assert.equal(d.getUTCMinutes(), 0);
    }
    assert.ok(r.start > now || (now >= r.start && now < r.end), 'current or upcoming window is not in the past');
    assert.ok(r.nextStart > now, 'nextStart is strictly after now');
    assert.equal(r.active, now >= r.start && now < r.end);
  }
});

test('bad input falls back to the current time and preserves the invariants', () => {
  const r = mineNightRange('not a time');
  assert.equal(typeof r.start, 'number');
  assert.equal(r.end - r.start, MINE_NIGHT.durationMs);
  assert.ok(r.nextStart > Date.now() - 1000);
});
