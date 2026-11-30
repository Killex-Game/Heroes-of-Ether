"use strict";
const { BOOSTERS } = require("../boosters/booster-catalog");
const volley = BOOSTERS.get("warheads");

// Boss HP per hit, per rocket, or per tick as indicated. Movement and support retain their own effects.
const weapons = Object.freeze({
  rocket: { damage: 1200, cooldown: 1250, speed: 790, reach: 700 },
  axe: { damage: 2200, cooldown: 2200, speed: 600, reach: 530 },
  fire: { damage: 850, cooldown: 800, speed: 780, reach: 445 },
  warheads: { damage: 420, cooldown: 2400, speed: 700, reach: 660, fan: volley.fan, spread: volley.fanAngleDegrees * Math.PI / 180 },
  freeze: { damage: 620, slow: 3000 },
  stone: { damage: 980, slow: 2100, trap: true },
  web: { damage: 580, root: 1400, trap: true },
  lock: { damage: 720, lock: 3500 },
  hook: { damage: 680, pull: 85 },
  harpoon: { damage: 760, pullOwner: true },
  glove: { damage: 940, push: 100 },
  mine: { damage: 3100, trap: true },
  knuckles: { damage: 2350 },
  fire_sword: { damage: 1920 },
  poison: { damage: 160, ticks: 10, period: 1000 },
  mega_poison: { damage: 215, ticks: 15, period: 1000 },
  laser: { damage: 24, period: 100, channel: true },
  vortex: { damage: 150, period: 500, channel: true },
  ice_shield: { damage: 450, aura: true },
  awl: { damage: 1050 },
  magician_card: { damage: 1450, trick: true },
  pet_fire: { damage: 1110, reach: 600 },
  pet_claw: { damage: 810, reach: 450 },
  pet_glove: { damage: 1670, reach: 400 },
});
module.exports = weapons;
