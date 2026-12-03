"use strict";

// Boss HP per hit, per rocket, or per tick as indicated. Movement and support retain their own effects.
const weapons = Object.freeze({
  rocket: { damage: 500 },
  snowball: { damage: 500 },
  axe: { damage: 2000 },
  fire: { damage: 4500 },
  warheads: { damage: 500 },
  freeze: { damage: 0 },
  stone: { damage: 0, trap: true, durationMs: 2100, speedFactor: 0.5 },
  web: { damage: 0, trap: true, durationMs: 1400 },
  lock: { damage: 0 },
  hook: { damage: 0 },
  harpoon: { damage: 0, pullOwner: true },
  glove: { damage: 0 },
  mine: { damage: 1500, trap: true },
  knuckles: { damage: 3500 },
  fire_sword: { damage: 2250 },
  poison: { damage: 1000, ticks: 10, period: 1000 },
  mega_poison: { damage: 1500, ticks: 15, period: 1000 },
  laser: { damage: 12, period: 100, channel: true },
  vortex: { damage: 0, period: 500, channel: true },
  ice_shield: { damage: 0, aura: true },
  awl: { damage: 50 },
  magician_card: { damage: 500 },
  pet_fire: { damage: 4500 },
  pet_claw: { damage: 50 },
  pet_glove: { damage: 1750 },
});
module.exports = weapons;
