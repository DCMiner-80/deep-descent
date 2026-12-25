// Daily rival ghost helpers: pure path interpolation for [t, x, y, z] samples.
// The ghost ship follows the best run of the day and never affects the match.

export function normalizeGhostPoints(samples) {
  if (!Array.isArray(samples)) return [];
  const pts = [];
  for (const s of samples) {
    if (!Array.isArray(s) || s.length < 4) continue;
    const t = Number(s[0]), x = Number(s[1]), y = Number(s[2]), z = Number(s[3]);
    if (![t, x, y, z].every(Number.isFinite)) continue;
    pts.push([t, x, y, z]);
  }
  if (pts.length > 1) pts.sort((a, b) => a[0] - b[0]);
  return pts;
}

// Position at time t (seconds). Linear between samples, clamped at both ends.
// Returns [x, y, z] or null when there is no usable path or t is not finite.
export function ghostSampleAt(samples, t) {
  const pts = normalizeGhostPoints(samples);
  if (pts.length < 2) return null;
  const tt = Number(t);
  if (!Number.isFinite(tt)) return null;
  const first = pts[0], last = pts[pts.length - 1];
  if (tt <= first[0]) return [first[1], first[2], first[3]];
  if (tt >= last[0]) return [last[1], last[2], last[3]];
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid][0] <= tt) lo = mid; else hi = mid;
  }
  const a = pts[lo], b = pts[hi];
  const span = b[0] - a[0];
  const f = span > 0 ? (tt - a[0]) / span : 0;
  return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f];
}

// Total path duration in seconds (0 when unusable).
export function ghostDuration(samples) {
  const pts = normalizeGhostPoints(samples);
  if (pts.length < 2) return 0;
  return Math.max(0, pts[pts.length - 1][0] - pts[0][0]);
}
