/* Ограничение частоты HTTP/WebSocket запросов. */
"use strict";

// Лимиты относятся к адресу TCP-соединения. X-Forwarded-For не доверяем:
// заголовок клиента не должен позволять обходить ограничения.
const HTTP_LIMITS = Object.freeze({
  api: Object.freeze({ capacity: 120, perSecond: 20 }),
  mutation: Object.freeze({ capacity: 40, perSecond: 8 }),
  registration: Object.freeze({ capacity: 32, perSecond: 0.1 }),
  upgrade: Object.freeze({ capacity: 40, perSecond: 10 }),
});
// Both public tables have room for 30,000 active senders and brief churn.
// The administration service keeps its separate, smaller default.
const PUBLIC_LIMIT_ENTRIES = 32768;

class RequestLimits {
  constructor({ now, limits = HTTP_LIMITS, maxAddresses = 4096, idleMs = 600000 } = {}) {
    if (
      typeof now !== "function" ||
      !Number.isInteger(maxAddresses) ||
      maxAddresses < 1 ||
      !Number.isFinite(idleMs) ||
      idleMs <= 0
    ) {
      throw new RangeError("Invalid request limiter configuration");
    }
    this.limits = Object.fromEntries(
      Object.entries(limits).map(([name, rule], index) => {
        if (
          !Number.isFinite(rule.capacity) ||
          rule.capacity < 1 ||
          !Number.isFinite(rule.perSecond) ||
          rule.perSecond <= 0
        ) {
          throw new RangeError("Invalid request budget");
        }
        return [name, { ...rule, offset: 1 + index * 2 }];
      }),
    );
    this.now = now;
    this.maxAddresses = maxAddresses;
    // Удаление записи допустимо только когда любой её бюджет уже восстановился.
    this.idleMs = Math.max(
      idleMs,
      ...Object.values(this.limits).map((r) => (r.capacity / r.perSecond) * 1000),
    );
    this.addresses = new Map();
    this.nextSweep = -Infinity;
    this.lastTime = -Infinity;
  }

  take(address, name) {
    if (!Object.hasOwn(this.limits, name)) throw new RangeError("Unknown request budget");
    const rule = this.limits[name];
    const time = Math.max(this.lastTime, this.now());
    if (!Number.isFinite(time)) throw new RangeError("Invalid limiter clock");
    if (time >= this.nextSweep) {
      if (time - this.lastTime >= this.idleMs) {
        this.addresses.clear();
      } else {
        for (const [key, entry] of this.addresses) {
          if (time - entry[0] >= this.idleMs) this.addresses.delete(key);
        }
      }
      this.nextSweep = time + Math.min(60000, this.idleMs);
    }
    this.lastTime = time;
    let entry = this.addresses.get(address);
    if (!entry) {
      // Не вытесняем активного клиента: иначе поток новых адресов сбрасывал бы лимиты.
      if (this.addresses.size >= this.maxAddresses)
        return {
          allowed: false,
          retryAfter: Math.max(1, Math.ceil((this.nextSweep - time) / 1000)),
        };
      // One numeric row holds last activity and a (balance, timestamp) pair
      // for each used budget. Chat needs just one pair per active author.
      entry = [time];
      this.addresses.set(address, entry);
    }
    entry[0] = time;
    const offset = rule.offset;
    let tokens = entry[offset];
    if (tokens === undefined) tokens = rule.capacity;
    else tokens = Math.min(rule.capacity, tokens + ((time - entry[offset + 1]) * rule.perSecond) / 1000);
    entry[offset + 1] = time;
    if (tokens < 1) {
      entry[offset] = tokens;
      return {
        allowed: false,
        retryAfter: Math.max(1, Math.ceil((1 - tokens) / rule.perSecond)),
      };
    }
    entry[offset] = tokens - 1;
    return { allowed: true, retryAfter: 0 };
  }
}

module.exports = { HTTP_LIMITS, PUBLIC_LIMIT_ENTRIES, RequestLimits };
