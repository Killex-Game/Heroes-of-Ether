"use strict";
const { randomUUID } = require("node:crypto");
const { BoosterError } = require("../boosters/booster-catalog");

const initial = Object.freeze({ enabled: false, revision: 0 });
function read(store) {
  return store.data.administration?.killSettings ?? initial;
}
function apply(store, access, actor, input) {
  if (!access.isOwner(actor)) throw new BoosterError("Управлять Kill может только владелец.", 403);
  if (typeof input?.enabled !== "boolean" || !Number.isSafeInteger(input.revision) || input.revision < 0)
    throw new BoosterError("Некорректные параметры Kill.", 400);
  const before = read(store);
  if (before.enabled === input.enabled) return before;
  if (before.revision !== input.revision) throw new BoosterError("Состояние Kill изменилось. Обнови раздел.", 409);
  const after = { enabled: input.enabled, revision: before.revision + 1 };
  const at = store.now();
  const auditEvent = { id: randomUUID(), at, actorId: actor.id, actorName: actor.name || actor.login,
    targetId: "killSettings", targetName: "Kill", action: "killSettings", label: "Состояние Kill",
    reason: after.enabled ? "Включён сбор подозрений" : "Выключен сбор подозрений", before, after };
  const admin = store.data.administration || { version: 1, audit: [], receipts: {} };
  store.save({ ...store.data, administration: { ...admin, killSettings: after, audit: [...admin.audit, auditEvent] } }, at);
  return after;
}
module.exports = { read, apply };
