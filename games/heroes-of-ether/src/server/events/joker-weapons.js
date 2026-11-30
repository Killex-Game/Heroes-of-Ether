"use strict";
const { BOOSTERS } = require("../boosters/booster-catalog");
const volley = BOOSTERS.get("warheads");

// Boss HP per hit, per rocket, or per tick as indicated. Movement and support retain their own effects.
const weapons = Object.freeze({
  rocket: { damage: 500, cooldown: 1250, speed: 790, reach: 700 },
  axe: { damage: 2000, cooldown: 2200, speed: 600, reach: 530 },
  fire: { damage: 4500, cooldown: 800, speed: 780, reach: 445 },
  warheads: { damage: 500, cooldown: 2400, speed: 700, reach: 660, fan: volley.fan, spread: volley.fanAngleDegrees * Math.PI / 180 },
  freeze: { damage: 0, slow: 3000 },
  stone: { damage: 0, slow: 2100, trap: true },
  web: { damage: 0, root: 1400, trap: true },
  lock: { damage: 0, lock: 3500 },
  hook: { damage: 0, pull: 85 },
  harpoon: { damage: 0, pullOwner: true },
  glove: { damage: 0, push: 100 },
  mine: { damage: 1500, trap: true },
  knuckles: { damage: 3500 },
  fire_sword: { damage: 2250 },
  poison: { damage: 1000, ticks: 10, period: 1000 },
  mega_poison: { damage: 1500, ticks: 15, period: 1000 },
  laser: { damage: 12, period: 100, channel: true },
  vortex: { damage: 0, period: 500, channel: true },
  ice_shield: { damage: 0, aura: true },
  awl: { damage: 50 },
  magician_card: { damage: 500, trick: true },
  pet_fire: { damage: 4500, reach: 600 },
  pet_claw: { damage: 50, reach: 450 },
  pet_glove: { damage: 1750, reach: 400 },
});
module.exports = weapons;
