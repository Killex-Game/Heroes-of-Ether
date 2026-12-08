"use strict";
// Visual load for isolated browser measurements. These bodies exist only inside the test process.
function fillRenderCrowd(arena, count, now = performance.now()) {
  for (let i = 0; i < count; i++) {
    const id = "render-fixture-" + i;
    const p = arena.players.get(id);
    if (p && !p.dead) continue;
    if (p) arena.removePlayer(id);
    const body = arena.addPlayer(now, id);
    body.mass = 150;
    body.radius = require("../../src/server/arena/arena-simulation").radiusForMass(body.mass);
  }
  return count;
}
module.exports = { fillRenderCrowd };
