"use strict";
const {createHash, randomUUID} = require("node:crypto");
const items = require("../shop/studio-items");
const {fail, fields, integer, plain} = items;

function view(store) {
  const state = items.state(store.data);
  const groups = {};
  for (const domain of items.domains) {
    const ids = new Set([...items.original[domain].keys(), ...Object.keys(state[domain])]);
    groups[domain] = [...ids].map(id => items.definition(state, domain, id));
  }
  return {revision:state.revision, groups, rewards:[...items.rewards.values()].map(({id,name}) => ({id,name})),
    giftIcons:require("../profiles/gift-catalog").gifts.map(({id,name,icon}) => ({id,name,icon}))};
}
function apply(store, access, actor, input) {
  if (!access.isOwner(actor)) fail("Только владелец может менять каталог.", 403);
  fields(input, ["action","domain","id","values","reason","revision","requestId"]);
  const {action, domain, revision, requestId} = input;
  if (!items.domains.includes(domain) || !["create","edit","hide","restore","delete"].includes(action))
    fail("Неизвестное действие каталога.");
  if (action === "create" ? (domain === "booster" || input.id !== undefined) :
      (typeof input.id !== "string" || input.id.length > 80)) fail("Неверный идентификатор товара.");
  if (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(requestId) ||
      !integer(revision, 0, Number.MAX_SAFE_INTEGER - 1)) fail("Обнови версию и номер операции.");
  const reason = plain(input.reason, 3, 500);
  const changes = action === "edit" || action === "create";
  if (!changes && input.values !== undefined) fail("Это действие не меняет поля товара.");
  const customGift = domain === "gift" && (action === "create" || !items.original.gift.has(input.id));
  const values = changes ? items.normalize(domain, input.values, customGift && action === "create") : null;
  const signature = createHash("sha256").update(JSON.stringify(["studioCatalog",actor.id,domain,action,
    input.id,values,reason,revision])).digest("hex");
  const admin = store.data.administration || {version:1, audit:[], receipts:{}};
  const receipt = Object.hasOwn(admin.receipts, requestId) && admin.receipts[requestId];
  if (receipt) {
    if (receipt.signature !== signature) fail("Номер операции уже использован.", 409);
    return {...view(store), replay:true, itemId:receipt.targetId};
  }
  const previous = items.state(store.data);
  if (previous.revision !== revision) fail("Каталог изменился в другой вкладке. Обнови список.", 409);
  const id = action === "create" ? "studio-" + randomUUID() : input.id;
  const before = items.definition(previous, domain, id);
  if (!before && action !== "create") fail("Товар не найден.", 404);
  if ((action === "hide" && before.hidden) || (action === "restore" && !before.hidden)) fail("Статус товара уже изменился.", 409);
  if (action === "delete" && (!before.custom || domain === "gift")) fail("Этот товар можно снять с продажи.", 409);
  const table = {...previous[domain]};
  const next = {...previous, revision:revision + 1, [domain]:table};
  if (action === "delete") delete table[id];
  else {
    let saved = values;
    if (!saved) {
      const {id:ignoredId, custom, hidden, revision:oldRevision, name, ...properties} = before;
      saved = items.normalize(domain, domain === "exchange" || customGift ? {...properties, name} : properties, customGift);
    }
    if (action === "edit" && customGift) saved = {...saved, name:before.name, iconId:before.iconId, description:before.description};
    table[id] = {...saved, hidden:action === "hide" || (action === "edit" && before.hidden), revision:next.revision};
  }
  items.validate({administration:{studioCatalog:next}});
  const after = items.definition(next, domain, id);
  const event = {id:randomUUID(), at:store.now(), actorId:actor.id, targetId:"catalog:" + domain + ":" + id,
    targetName:(after || before).name, action:"studioCatalog", label:"Каталог игры", reason, requestId,
    before, after};
  store.save({...store.data, administration:{...admin, studioCatalog:next, audit:[...admin.audit, event],
    receipts:{...admin.receipts, [requestId]:{signature, eventId:event.id, targetId:id}}}}, event.at);
  return {...view(store), replay:false, itemId:id};
}
module.exports = {view, apply};
