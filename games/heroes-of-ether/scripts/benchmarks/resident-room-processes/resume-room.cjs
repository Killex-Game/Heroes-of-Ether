"use strict";

// Benchmark-only wake policy. The room's barrier has already been updated
// with any acknowledged progress or released cast reservation.
function resumeRoom(room, clocks, requireReady) {
  if (!room || (requireReady && room.barrier.reason)) return false;
  const clock = clocks.get(room.id);
  if (!clock) return false;
  clock.resume();
  return true;
}
module.exports = { resumeRoom };
