"use strict";
const { createHash } = require("node:crypto");
const { BOOSTERS } = require("../boosters/booster-catalog");
const deltas = require("../profiles/immutable-table-delta");
const ID = "arena-specials-20261128-1000";
const ITEMS = Object.freeze(["laser", "nut", "ice_shield", "rose", "magician_card"]);
const QUANTITY = 1000;
const signature = createHash("sha256").update(JSON.stringify([ID, ITEMS, QUANTITY])).digest("hex");

function apply(world, at) {
  const prior = world.administration || { version: 1, receipts: {}, audit: [] };
  const receipt = prior.receipts[ID];
  if (receipt) {
    if (receipt.signature !== signature) throw Error("Несовпадение квитанции выдачи бустеров.");
    return world;
  }
  if (!ITEMS.every(id => BOOSTERS.get(id)?.ready)) throw Error("Каталог новых бустеров не готов.");
  const profiles = { ...world.profiles }, changed = [];
  for (const [key, p] of Object.entries(profiles)) {
    if (p.testBot) continue;
    if (!p.inventory || !Number.isSafeInteger(p.revision + 1)) throw Error("Некорректная версия профиля.");
    const inventory = { ...p.inventory };
    for (const id of ITEMS) {
      const previous = inventory[id] ?? 0;
      if (!Number.isSafeInteger(previous) || previous < 0 || !Number.isSafeInteger(previous + QUANTITY))
        throw Error("Невозможно начислить бустеры. Проверь инвентарь.");
      inventory[id] = previous + QUANTITY;
    }
    profiles[key] = { ...p, inventory, revision: p.revision + 1 };
    changed.push(key);
  }
  const event = { id: ID, requestId: ID, at, actorId: "system:owner-approved-grant", actorName: "Герои Эфира",
    targetId: "players", targetName: "Игроки", action: "boosterGrant", label: "Новые бустеры для тестирования",
    reason: "Разовая выдача по решению владельца", before: {},
    after: { playerIds: changed.map(key => profiles[key].id), count: changed.length,
      items: Object.fromEntries(ITEMS.map(id => [id, QUANTITY])) } };
  deltas.remember(profiles, world.profiles, changed, true);
  return { ...world, profiles, administration: { ...prior, audit: [...prior.audit, event],
    receipts: { ...prior.receipts, [ID]: { signature, eventId: ID, actorId: event.actorId } } } };
}
function issue(store) {
  const now = store.now(), next = apply(store.data, now);
  if (next !== store.data) store.save(next, now);
}
module.exports = { ID, ITEMS, QUANTITY, apply, issue };

