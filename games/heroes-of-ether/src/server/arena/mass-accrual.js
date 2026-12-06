/* Полный наблюдавшийся 30-секундный такт, масса и статус на момент выплаты. */
"use strict";
const { VIP_XP_MULTIPLIER } = require("../accounts/account-benefits");
const MASS_PER_XP = 200;
const BOUNDED_PAYOUT_VERSION = 8;
const MIN_PAYOUT_XP = 15, MAX_PAYOUT_XP = 350, MAX_PAYOUT_KILLS = 75;
const alchemy = require("./alchemy-effects");
// Старые знаменатели нужны для воспроизведения уже записанных событий и остатков.
const XP_DENOMINATOR = 90000000, KILL_DENOMINATOR = 300000000,
  PAYOUT_INTERVAL_MS = 30000;
const roundRatio = (units, denominator) =>
  Math.floor(units / denominator) + (units % denominator > denominator / 2 ? 1 : 0);
function reset(p, now) {
  p.massAccrual = { at: now, observedMs: 0, sequence: 0,
    roseMs: 0, xpUnits: 0, baseXpUnits: 0, killUnits: 0 };
}
function sample(p, now, force = false, playerCount = 1) {
  if (force) {
    if (p.massAccrual) Object.assign(p.massAccrual,
      { observedMs: 0, roseMs: 0, xpUnits: 0, baseXpUnits: 0, killUnits: 0 });
    return null;
  }
  if (p.dead || p.isRemnant || !Number.isFinite(now)) return null;
  if (!p.massAccrual) { reset(p, now); return null; }
  const s = p.massAccrual, elapsed = now - s.at;
  if (elapsed <= 0) return null;
  s.at = now;
  // Долгая пауза не даёт догоняющих наград. Незавершённое активное время сохраняется.
  if (elapsed > 250) return null;
  if (p.roseEndsAt > now - elapsed) s.roseMs = (s.roseMs || 0) +
    Math.max(0, Math.min(now, p.roseEndsAt) - Math.max(now - elapsed, p.roseStartedAt));
  s.observedMs += elapsed;
  if (s.observedMs < PAYOUT_INTERVAL_MS) return null;
  s.observedMs -= PAYOUT_INTERVAL_MS;
  const mass = Number.isFinite(p.mass) ? Math.max(0, p.mass) : 0,
    population = Number.isFinite(playerCount) ? Math.max(0, Math.floor(playerCount)) : 0,
    xpFactor = p.account?.vip ? VIP_XP_MULTIPLIER : 1,
    killFactor = p.account?.premium ? 2 : 1,
    xpEffects = (p.giftModifiers?.xp ?? 1) * (1 + (alchemy.modifiers(p).xp || 0)),
    roseFactor = 1 + 0.05 * Math.min(1, (s.roseMs || 0) / PAYOUT_INTERVAL_MS),
    baseXpUnits = Math.round(mass * (XP_DENOMINATOR / MASS_PER_XP) * xpEffects * roseFactor);
  s.roseMs = 0;
  return { type: "massAccrual", ruleVersion: BOUNDED_PAYOUT_VERSION, playerId: p.id, lifeId: p.lifeId,
    sequence: ++s.sequence, xpUnits: baseXpUnits, baseXpUnits, xpMultiplier: xpFactor,
    killUnits: Math.round((mass * (KILL_DENOMINATOR / 10000) + population * (KILL_DENOMINATOR / 2)) * killFactor) };
}
module.exports = { XP_DENOMINATOR, KILL_DENOMINATOR, PAYOUT_INTERVAL_MS, BOUNDED_PAYOUT_VERSION,
  MIN_PAYOUT_XP, MAX_PAYOUT_XP, MAX_PAYOUT_KILLS, roundRatio, reset, sample };
