"use strict";

const { randomUUID, createHash } = require("node:crypto");
const { BoosterError } = require("../boosters/booster-catalog");
const defaults = require("../../../config/arena-rooms.json");

const fields = [
  ["arenaCapacity", "Мест в обычной комнате", 1, 256],
  ["maximumArenaPlayers", "Общий лимит игроков (0 — по вместимости комнат)", 0, 65536],
  ["spareSeatsBeforeExpansion", "Свободных мест для открытия следующих комнат", 0, 4096],
  ["lobbyReserve", "Дополнительных мест в лобби", 1, 65536],
  ["reservationTtlMs", "Время брони входа, мс", 1000, 180000],
];

function values(policy) {
  return Object.fromEntries(fields.map(([key]) => [key, policy[key]]));
}
function validateShape(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).length !== fields.length ||
      fields.some(([key, , min, max]) => !Object.hasOwn(input, key) ||
        !Number.isSafeInteger(input[key]) || input[key] < min || input[key] > max))
    throw new BoosterError("Проверь значения полей и допустимые пределы.", 400);
}
function compatible(input, base) {
  return input.maximumArenaPlayers <= input.arenaCapacity * base.maximumArenas &&
    input.spareSeatsBeforeExpansion < input.arenaCapacity * base.minimumArenas;
}
function validateSaved(saved) {
  if (saved === undefined) return;
  if (!saved || !Number.isSafeInteger(saved.revision) || saved.revision < 1)
    throw new Error("Повреждена версия настроек обычных арен.");
  if (saved.values !== null) validateShape(saved.values);
}

// Take the active policy once, at the same boundary as the room directory.
// Comparing values also clears the notice if the owner withdraws a pending edit.
class StudioRooms {
  constructor(store, options) {
    this.store = store;
    this.base = Object.freeze({ ...defaults, ...options });
    const saved = this.saved();
    const overrides = saved.values && compatible(saved.values, this.base) ? saved.values : null;
    this.active = Object.freeze({ ...this.base, ...overrides });
  }
  saved() {
    return this.store.data.administration?.studioRooms || { revision: 0, values: null };
  }
  view() {
    const saved = this.saved(), desired = values(saved.values || this.base);
    const pending = fields.filter(([key]) => desired[key] !== this.active[key]).map(([key]) => key);
    const needsCorrection = !!saved.values && !compatible(desired, this.base);
    return { fields, revision: saved.revision, active: values(this.active), desired, defaults: values(this.base),
      maximumArenas: this.base.maximumArenas, minimumArenas: this.base.minimumArenas,
      pending, needsCorrection, restartRequired: pending.length > 0 && !needsCorrection, customized: !!saved.values };
  }
  apply(access, actor, input) {
    if (!access.isOwner(actor)) throw new BoosterError("Настройки комнат доступны владельцу.", 403);
    if (!["save", "reset"].includes(input?.action) ||
        Object.keys(input).some(key => !["action","values","revision","reason","requestId"].includes(key)) ||
        (input.action === "reset" && Object.hasOwn(input, "values")) ||
        !Number.isSafeInteger(input.revision) || input.revision < 0 ||
        typeof input.requestId !== "string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(input.requestId) ||
        typeof input.reason !== "string" || input.reason.trim().length < 3 || input.reason.length > 500)
      throw new BoosterError("Проверь правку и укажи причину.", 400);
    if (input.action === "save") {
      validateShape(input.values);
      if (!compatible(input.values, this.base))
        throw new BoosterError("Предел игроков превышает число мест или порог открытия превышает вместимость стартовых комнат.", 400);
    }
    const nextValues = input.action === "save" ? values(input.values) : null;
    const reason = input.reason.trim(), before = this.saved();
    const data = this.store.data, admin = data.administration || { version: 1, receipts: {}, audit: [] };
    const signature = createHash("sha256").update(JSON.stringify(["studioRooms", actor.id, input.revision, nextValues, reason])).digest("hex");
    const receipt = admin.receipts[input.requestId];
    if (receipt) {
      if (receipt.actorId !== actor.id || receipt.signature !== signature) throw new BoosterError("Номер запроса уже использован.", 409);
      return this.view();
    }
    if (input.revision !== before.revision) throw new BoosterError("Настройки комнат изменились. Обнови форму.", 409);
    const after = { revision: before.revision + 1, values: nextValues };
    const at = this.store.now(), event = { id: randomUUID(), at, actorId: actor.id, actorName: actor.name || actor.login,
      targetId: "studioRooms", targetName: "Обычные арены", action: "studioRooms", label: "Правила обычных арен",
      reason, requestId: input.requestId, before: values(before.values || this.base), after: values(nextValues || this.base) };
    this.store.save({ ...data, administration: { ...admin, studioRooms: after, audit: [...admin.audit, event],
      receipts: { ...admin.receipts, [input.requestId]: { actorId: actor.id, signature, eventId: event.id } } } }, at);
    return this.view();
  }
}
module.exports = { StudioRooms, validateSaved };
