// Pure helpers for the railgun-duel and low-gravity match modifiers.
// Kept apart from game.js so the rules can be tested without a renderer.
import { PRIMARY_WEAPONS } from '../shared/config.js';

export const RAIL_WEAPON = 5; // railgun index in WEAPONS / primarySlot()
export const RAIL_DAMAGE_MULT = 1.25;
export const RAIL_RATE_MULT = 0.8;
export const LOWG = {
  speedMult: 1.25,
  accelMult: 1.15,
  dampingMult: 0.55,
  botSpeedMult: 1.15,
};

// Weapon indexes a pilot may fire as a primary under this modifier.
export function modifierPrimaryWeapons(modifier, loadoutPrimaries = []) {
  const base = Array.isArray(loadoutPrimaries) && loadoutPrimaries.length ? loadoutPrimaries.slice() : [0];
  if (modifier === 'rail') return [RAIL_WEAPON];
  return base;
}

// Slots into PRIMARY_WEAPONS ([0, 1, 2, 5]) that are usable under this modifier.
export function allowedPrimarySlots(modifier, loadoutPrimaries = []) {
  const allowed = modifierPrimaryWeapons(modifier, loadoutPrimaries);
  return PRIMARY_WEAPONS.map((w, i) => (allowed.includes(w) ? i : -1)).filter((i) => i >= 0);
}

// Flight tuning multipliers for the local ship and bot moves.
export function lowGravityTuning(modifier) {
  if (modifier !== 'lowg') return { speedMult: 1, accelMult: 1, dampingMult: 1, botSpeedMult: 1 };
  return { ...LOWG };
}

// Offline bot fire tuning for a modifier (railguns hit harder and cycle slower).
export function botFireTuning(modifier) {
  if (modifier === 'rail') return { damageMult: RAIL_DAMAGE_MULT, rateMult: RAIL_RATE_MULT };
  return { damageMult: 1, rateMult: 1 };
}
