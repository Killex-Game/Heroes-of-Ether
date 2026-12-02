"use strict";
const { createHash, randomUUID } = require("node:crypto");
const { BoosterError } = require("../boosters/booster-catalog");
const rules = require("../runtime/game-mechanics");
const fail = (message, status = 400) => { throw new BoosterError(message, status); };

function view(store) {
  const saved = store.data.administration?.studioMechanics;
  return {revision: saved?.revision ?? 0, values: rules.values(store.data), fields: rules.fields};
}
function apply(store, access, actor, input) {
  if (!access.isOwner(actor)) fail("Настройки игровых механик доступны только владельцу.", 403);
  if (!rules.record(input) || Object.keys(input).some(k => !["revision","requestId","reason","changes"].includes(k)) ||
      !Number.isSafeInteger(input.revision) || input.revision < 0 ||
      typeof input.requestId !== "string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(input.requestId) ||
      typeof input.reason !== "string" || input.reason.trim().length < 3 || input.reason.length > 500 ||
      !rules.record(input.changes) || !Object.keys(input.changes).length)
    fail("Укажи изменения, версию, номер операции и причину от 3 до 500 символов.");
  const changes = {};
  for (const field of rules.fields) {
    if (!Object.hasOwn(input.changes, field.id)) continue;
    const n = input.changes[field.id];
    if (!rules.inRange(n, field)) fail(`${field.label} - от ${field.min} до ${field.max}, шаг ${field.step ?? 1}.`);
    changes[field.id] = n;
  }
  if (Object.keys(changes).length !== Object.keys(input.changes).length) fail("Неизвестный игровой параметр.");
  const admin = store.data.administration ?? {version: 1, receipts: {}, audit: []};
  const reason = input.reason.trim();
  const signature = createHash("sha256").update(JSON.stringify(["studioMechanics", actor.id, input.revision, changes, reason])).digest("hex");
  const previous = Object.hasOwn(admin.receipts, input.requestId) && admin.receipts[input.requestId];
  if (previous) {
    if (previous.signature !== signature || previous.actorId !== actor.id) fail("Этот номер операции уже использован.", 409);
    return {...view(store), replay: true, eventId: previous.eventId};
  }
  const current = view(store);
  if (current.revision !== input.revision) fail("Настройки уже изменились. Обнови раздел.", 409);
  if (Object.keys(changes).every(id => changes[id] === current.values[id])) fail("Значения уже действуют.");
  if (!Number.isSafeInteger(current.revision + 1)) fail("Исчерпан предел версий.", 409);
  const updated = {version: 1, revision: current.revision + 1, values: {...current.values, ...changes}};
  try { rules.validateCombination(updated.values); }
  catch (error) { fail(error.message); }
  const before = Object.fromEntries(Object.keys(changes).map(id => [id, current.values[id]]));
  const at = store.now(), eventId = randomUUID();
  const event = {id: eventId, at, actorId: actor.id, actorName: actor.name || actor.login,
    action: "studioMechanics", targetId: "studioMechanics", targetName: "Игровые механики",
    label: "Изменение игровых механик", reason, before: {revision: current.revision, values:before},
    after: {revision: updated.revision, values:changes}};
  store.save({...store.data, administration: {...admin, studioMechanics: updated, audit: [...admin.audit, event],
    receipts: {...admin.receipts, [input.requestId]: {signature, eventId, actorId: actor.id}}}}, at);
  return {...view(store), replay: false, eventId};
}
module.exports = { view, apply };
