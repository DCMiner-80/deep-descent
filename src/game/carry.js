// Pure helpers for carrying progress between Expedition mines.
// No three.js or DOM imports, so node tests can load this file directly.

// A living pilot always starts the next mine with at least this share of max shield.
export const CARRY_MIN_SHIELD_PCT = 0.25;

// Keep only known upgrade ids, with integer counts clamped to 0..max for each id.
export function normalizeUpgrades(carryUpgrades, validIds, maxes) {
  const out = {};
  if (!carryUpgrades || typeof carryUpgrades !== 'object' || Array.isArray(carryUpgrades)) return out;
  const valid = new Set(Array.isArray(validIds) ? validIds : []);
  for (const id of valid) {
    const raw = carryUpgrades[id];
    if (raw === undefined || raw === null) continue;
    const max = Math.max(0, Math.floor(Number(maxes?.[id]) || 0));
    const count = Math.max(0, Math.min(max, Math.floor(Number(raw) || 0)));
    if (count > 0) out[id] = count;
  }
  return out;
}

// Shield value for the next mine: pct of the shield cap, never below minPct and never above the cap.
// A missing or non-numeric pct falls back to a full shield.
export function carriedShield(maxShield, shieldPct, minPct = CARRY_MIN_SHIELD_PCT) {
  const max = Math.max(0, Math.floor(Number(maxShield) || 0));
  if (max <= 0) return 0;
  const pct = Number(shieldPct);
  if (!Number.isFinite(pct)) return max;
  const min = Math.max(0, Math.min(1, Number.isFinite(Number(minPct)) ? Number(minPct) : CARRY_MIN_SHIELD_PCT));
  const clamped = Math.max(min, Math.min(1, pct));
  return Math.max(1, Math.min(max, Math.round(max * clamped)));
}

// Current shield as a 0..1 share of the shield cap.
export function shieldFraction(shield, maxShield) {
  const max = Number(maxShield);
  if (!Number.isFinite(max) || max <= 0) return 0;
  const s = Number(shield);
  if (!Number.isFinite(s) || s <= 0) return 0;
  return Math.max(0, Math.min(1, s / max));
}
