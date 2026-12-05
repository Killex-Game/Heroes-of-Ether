"use strict";
const { PICKUP_RADIUS } = require("../../../public/shared/alchemy-rules");
const { FIELD_REFILL_MS, FIELD_REFILL_COUNT } = require("./alchemy-field");
const CAPACITY = 5;

function refill(arena, field, limit) {
  const count = Math.min(limit, CAPACITY - field.items.length);
  if (!count) return;
  const items = field.items.slice();
  for (let i = 0; i < count; i++) {
    items.push({
      id: "gift:" + field.runId + ":" + ++field.serial,
      x: PICKUP_RADIUS + Math.round(arena.random() * (arena.world.width - 2 * PICKUP_RADIUS)),
      y: PICKUP_RADIUS + Math.round(arena.random() * (arena.world.height - 2 * PICKUP_RADIUS)),
      radius: PICKUP_RADIUS,
    });
  }
  field.items = items;
}

function setRun(arena, run, now) {
  if ((arena.winterGiftField?.runId || null) === (run?.id || null)) return;
  arena.winterGiftField = run ? { runId: run.id, serial: 0, items: [], nextSpawnAt: now + FIELD_REFILL_MS } : null;
  if (run) refill(arena, arena.winterGiftField, CAPACITY);
}

function tick(arena, now) {
  const field = arena.winterGiftField;
  if (now < field.nextSpawnAt) return;
  field.nextSpawnAt = now + FIELD_REFILL_MS;
  refill(arena, field, FIELD_REFILL_COUNT);
}

function touches(parts, gift) {
  for (const part of parts) {
    const radius = part.radius + gift.radius;
    const dx = part.x - gift.x, dy = part.y - gift.y;
    if (Math.abs(dx) < radius && Math.abs(dy) < radius && dx * dx + dy * dy < radius * radius) return true;
  }
  return false;
}

// Follows the ordinary food pass's mass/id ordering and lock/death checks.
// A new array preserves every snapshot already queued for a receiver.
function collect(arena, p, parts) {
  if (!p.profileId || p.isTestBot) return;
  const field = arena.winterGiftField;
  let remaining;
  for (let i = field.items.length - 1; i >= 0; i--) {
    if (!touches(parts, field.items[i])) continue;
    remaining ||= field.items.slice();
    remaining.splice(i, 1);
  }
  if (!remaining) return;
  const gain = field.items.length - remaining.length;
  field.items = remaining;
  p.winterGifts = (p.winterGiftRun === field.runId ? p.winterGifts : 0) + gain;
  p.winterGiftRun = field.runId;
  arena.progressEvents.push({ type: "winterGiftGather", playerId: p.id, lifeId: p.lifeId,
    runId: field.runId, count: p.winterGifts });
}

module.exports = { setRun, tick, collect };
