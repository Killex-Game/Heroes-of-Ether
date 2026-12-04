"use strict";
const { randomUUID } = require("node:crypto");
const { BoosterError } = require("../boosters/booster-catalog");
const accounts = require("../accounts/account-benefits");
const HOUR = 3600000;
const integer = (n) => Number.isSafeInteger(n) && n >= 0;
function capacity(p, at) {
  const a = accounts.benefits(p, at);
  return a.premium ? 12 : a.vip ? 10 : 7;
}
function waitingHours(p, at) {
  const a = accounts.benefits(p, at);
  return a.vip && a.premium ? 48 : a.vip || a.premium ? 24 : 3;
}
function entries(p) {
  return [
    ...(p.winterBustle?.chests || []).map(chest => ({chest,kind:"winter"})),
    ...(p.joker?.chests || []).map(chest=>({chest,kind:"joker"})),
    ...(p.clanChests?.items || []).map((chest) => ({ chest, kind: "clan" })),
    ...(p.quests?.pending || []).map((chest) => ({ chest, kind: "quest" })),
    ...(p.easter?.chests || []).map((chest) => ({ chest, kind: "easter" })),
    ...(p.blackFriday?.chests || []).map((chest) => ({ chest, kind: "friday" })),
    ...Object.values(p.honors?.storage || {}).map((chest) => ({ chest, kind: "title" })),
  ];
}
function isStored({ chest, kind }) {
  return kind === "quest" ? chest.stored !== false : chest.stored === true;
}
function earnedAt(c) {
  return c.earnedAt ?? c.at ?? c.createdAt ?? 0;
}
function stored(p) {
  return entries(p).filter(isStored).length;
}
const FULL = "Сокровищница заполнена, сундук не влазит!";
function receive(p, id, at) {
  if (typeof id !== "string" || !id || id.length > 100) throw new BoosterError("Выбери сундук.");
  fill(p, at);
  const all = entries(p);
  const entry = all.find(({ chest }) => chest.id === id || chest.titleId === id);
  if (!entry || !canAccess(p, entry.chest) || expired(entry.chest, at)) throw new BoosterError("Сундук больше недоступен.", 409);
  if (isStored(entry)) return;
  if (all.filter(isStored).length >= capacity(p, at)) throw new BoosterError(FULL, 409);
  const chest = entry.chest;
  chest.stored = true;
  chest.receivedAt ??= at;
  chest.storedAt = at;
  chest.storageOrder = 1 + all.reduce((max, {chest}) => Math.max(max, chest.storageOrder || 0), 0);
  chest.expiresAt = null;
  delete chest.awaitingClaim;
  if (p.clanChests?.battleReward?.chestId === id) {
    p.clanChests.battleReward.status = "stored";
    p.clanChests.battleReward.expiresAt = null;
  }
}
// Receiving/reloading cannot reset this origin. A later exit from storage can.
function queue(p, chest, at) {
  chest.stored = false;
  if (battleClaim(chest)) { chest.expiresAt = null; return; }
  chest.waitingSince = at;
  if (chest.titleId) {
    chest.expiresAt = null;
    delete chest.waitingHours;
    return;
  }
  chest.waitingHours = waitingHours(p, at);
  chest.expiresAt = at + chest.waitingHours * HOUR;
}
function validStorage(c) {
  if (c.storedAt !== undefined && !integer(c.storedAt)) return false;
  if (c.storageOrder !== undefined && (!integer(c.storageOrder) || c.storageOrder < 1))
    return false;
  if (c.expiresAt !== undefined && c.expiresAt !== null && !integer(c.expiresAt)) return false;
  if (c.waitingSince === undefined && c.waitingHours === undefined) return true; // legacy
  return (
    integer(c.waitingSince) &&
    [3, 24, 48].includes(c.waitingHours) &&
    (c.expiresAt === null || c.expiresAt === c.waitingSince + c.waitingHours * HOUR)
  );
}
function battleClaim(c) {
  return !!c.sourceClanId && !c.questReceipt && !c.stored && c.receivedAt === null && !c.statusOverflow;
}
function pendingBattleClan(p, chest) {
  if (chest.stored || chest.receivedAt != null || chest.statusOverflow || chest.questReceipt) return null;
  if (chest.sourceClanId) return chest.sourceClanId;
  const last = p.clanChests?.battleReward;
  return last?.chestId && last.chestId === chest.id ? last.clanId : null;
}
function canAccess(p, chest) {
  const id = pendingBattleClan(p, chest);
  return !id || p.clanId === id;
}
function expired(c, at) {
  return !c.titleId && !battleClaim(c) && c.stored === false && Number.isFinite(c.expiresAt) && c.expiresAt <= at;
}
function titleStorageDue(p) {
  const h = p.honors;
  if (!h) return false;
  return Object.entries(h.chests).some(([id,state]) =>
    state === "closed" ? !h.storage?.[id] : !!h.storage?.[id]) ||
    Object.keys(h.storage || {}).some(id => h.chests[id] !== "closed");
}
function syncTitles(p, at) {
  if (!p.honors) return;
  // Honors may be shared with a published arena profile. Detach every mutable
  // storage row before the shared treasury changes its placement.
  const h = p.honors;
  if (!h.storage && !Object.values(h.chests).includes("closed")) return;
  p.honors = {...h, storage:Object.fromEntries(Object.entries(h.chests)
    .filter(([,state]) => state === "closed")
    .map(([id]) => [id, h.storage?.[id] ? {...h.storage[id]} :
      {id:"title-"+id,titleId:id,earnedAt:h.medals?.[id] ?? at,
        receivedAt:at,stored:false,waitingSince:at,expiresAt:null}]))};
}
function fill(p, at) {
  // Most arena updates do not change storage. Inspect the existing rows before
  // allocating/sorting migration and queue lists; deadlines are still checked
  // on every call, including account expiry and newly completed quests.
  if (!needsFill(p, at)) return false;
  // Arena samples share the event archive. Only placement mutations need private chest rows.
  if (p.winterBustle?.chests.length) p.winterBustle = {...p.winterBustle,chests:p.winterBustle.chests.map(c=>({...c}))};
  let changed = titleStorageDue(p);
  syncTitles(p, at);
  let all = entries(p);
  const hours = waitingHours(p, at);
  let sequence = all.reduce((n, { chest }) => Math.max(n, chest.storageOrder || 0), 0);
  // Reconstruct legacy arrival order across all sources once. Future arrivals
  // use a shared sequence even when their timestamps are identical.
  for (const entry of [...all].sort((a, b) => earnedAt(a.chest) - earnedAt(b.chest))) {
    const c = entry.chest;
    if (isStored(entry)) {
      if (!c.storageOrder) {
        c.storageOrder = ++sequence;
        c.storedAt = earnedAt(c);
        changed = true;
      }
      if (c.expiresAt !== null) {
        c.expiresAt = null;
        changed = true;
      }
    } else {
      if (battleClaim(c)) {
        if (c.expiresAt !== null || c.waitingSince !== undefined || c.waitingHours !== undefined) changed = true;
        c.expiresAt = null;
        delete c.waitingSince;
        delete c.waitingHours;
        continue;
      }
      if (entry.kind === "title") {
        if (c.waitingSince === undefined) c.waitingSince = at;
        if (c.expiresAt !== null || c.waitingHours !== undefined) changed = true;
        c.expiresAt = null;
        delete c.waitingHours;
        continue;
      }
      if (c.waitingSince === undefined ||
          (entry.kind === "winter" && c.expiresAt === null && c.waitingHours === undefined)) {
        // Finite legacy clan queues retain their original start; formerly
        // endless quest/event queues get a full window at migration.
        c.waitingSince = Number.isFinite(c.expiresAt) ? earnedAt(c) : at;
        changed = true;
      }
      const deadline = c.waitingSince + hours * HOUR;
      if (c.waitingHours !== hours || c.expiresAt !== deadline) {
        c.waitingHours = hours;
        c.expiresAt = deadline;
        changed = true;
      }
    }
  }
  const burned = all.filter(({ chest }) => expired(chest, at));
  if (burned.length) {
    const ids = new Set(burned.map(({ chest }) => chest.id));
    if (p.clanChests) p.clanChests.items = p.clanChests.items.filter((c) => !ids.has(c.id));
    if (p.quests) {
      p.quests.items = p.quests.items.map(row => {
        const lost = burned.find(({chest, kind}) => kind === "quest" && chest.id === row.id);
        return lost ? {...row, expiredAt:lost.chest.expiresAt} : row;
      });
      p.quests.pending = p.quests.pending.filter((c) => !ids.has(c.id));
    }
    if (p.easter) p.easter.chests = p.easter.chests.filter((c) => !ids.has(c.id));
    if (p.blackFriday?.chests) p.blackFriday.chests = p.blackFriday.chests.filter(c => !ids.has(c.id));
    if (p.joker?.chests) p.joker.chests = p.joker.chests.filter(c => !ids.has(c.id));
    if (p.winterBustle?.chests) p.winterBustle.chests = p.winterBustle.chests.filter(c => !ids.has(c.id));
    const clan = (p.clanChests ||= { items: [], notices: [] });
    if (ids.has(clan.battleReward?.chestId)) {
      clan.battleReward.status = "expired";
      clan.battleReward.expiresAt = burned.find(
        ({ chest }) => chest.id === clan.battleReward.chestId,
      ).chest.expiresAt;
    }
    const expiredOverflow = burned.filter(({chest}) => chest.statusOverflow).length;
    if (expiredOverflow) clan.notices = [...clan.notices, {
      id: randomUUID(),
      at,
      statusOverflow:true,
      kind: "expired",
      text: "Истёк срок ожидания вне Сокровищницы. Сгорело сундуков: " + expiredOverflow + ".",
    }];
    clan.notices = clan.notices.slice(-40);
    all = all.filter(({ chest }) => !ids.has(chest.id));
    changed = true;
  }
  const inside = all.filter(isStored).sort((a, b) => b.chest.storageOrder - a.chest.storageOrder);
  let available = capacity(p, at) - inside.length;
  // Capacity loss evicts newest arrivals, without requiring another claim.
  if (available < 0) {
    const clan = (p.clanChests ||= {items:[],notices:[]});
    clan.notices = [...clan.notices, {id:randomUUID(), at, kind:"overflow", statusOverflow:true,
      text:"После окончания статуса за пределами сокровищницы оказалось сундуков: " + (-available) + "."}].slice(-40);
  }
  for (let i = 0; available < 0; i++, available++) {
    const c = inside[i].chest;
    c.statusOverflow = true;
    queue(p, c, at);
    c.receivedAt ??= at;
    changed = true;
  }
  const waiting = all
    .filter(
      (entry) => !isStored(entry) && !entry.chest.awaitingClaim && entry.chest.receivedAt !== null &&
        (entry.kind !== "clan" || !pendingBattleClan(p, entry.chest)) &&
        (entry.kind === "title" || entry.chest.expiresAt > at),
    )
    .sort(
      (a, b) =>
        a.chest.waitingSince - b.chest.waitingSince ||
        earnedAt(a.chest) - earnedAt(b.chest) ||
        (a.chest.storageOrder || 0) - (b.chest.storageOrder || 0),
    );
  for (const { chest } of waiting) {
    if (available <= 0) break;
    chest.stored = true;
    chest.storedAt = at;
    chest.storageOrder = ++sequence;
    chest.expiresAt = null;
    available--;
    changed = true;
  }
  const battle = p.clanChests?.battleReward;
  const chest = battle && p.clanChests.items.find((c) => c.id === battle.chestId);
  if (chest) {
    const status = chest.stored ? "stored" : "available";
    if (battle.status !== status || battle.expiresAt !== chest.expiresAt) {
      battle.status = status;
      battle.expiresAt = chest.expiresAt;
      changed = true;
    }
  }
  return changed;
}
function needsFill(p, at) {
  if (titleStorageDue(p)) return true;
  const sources = [p.clanChests?.items, p.quests?.pending, p.easter?.chests, p.blackFriday?.chests,
    Object.values(p.honors?.storage || {}),p.joker?.chests,p.winterBustle?.chests];
  if (!sources.some(rows => rows?.length)) return false;
  const a = accounts.benefits(p, at),
    limit = a.premium ? 12 : a.vip ? 10 : 7,
    hours = a.vip && a.premium ? 48 : a.vip || a.premium ? 24 : 3;
  let count = 0, receivedWaiting = false;
  for (let source = 0; source < sources.length; source++) {
    for (const c of sources[source] || []) {
      const inside = source === 1 ? c.stored !== false : c.stored === true;
      if (inside) {
        if (!c.storageOrder || c.expiresAt !== null || ++count > limit) return true;
      } else {
        if (source === 0 && battleClaim(c)) {
          if (c.expiresAt !== null || c.waitingSince !== undefined || c.waitingHours !== undefined) return true;
          continue;
        }
        if (source === 4) {
          if (c.waitingSince === undefined || c.expiresAt !== null || c.waitingHours !== undefined) return true;
          if (!c.awaitingClaim) receivedWaiting = true;
          continue;
        }
        if (c.waitingSince === undefined || c.waitingHours !== hours ||
            c.expiresAt !== c.waitingSince + hours * HOUR || expired(c, at)) return true;
        if (!c.awaitingClaim && c.receivedAt !== null && c.expiresAt > at &&
            (source !== 0 || !pendingBattleClan(p, c))) receivedWaiting = true;
      }
    }
  }
  if (count < limit && receivedWaiting) return true;
  const battle = p.clanChests?.battleReward;
  const chest = battle && p.clanChests.items.find((c) => c.id === battle.chestId);
  return (
    !!chest &&
    (battle.status !== (chest.stored ? "stored" : "available") ||
      battle.expiresAt !== chest.expiresAt)
  );
}
function fillDetached(p, at) {
  if (!needsFill(p, at)) return false;
  for (const [field, rows] of [["clanChests","items"],["quests","pending"],["easter","chests"],["blackFriday","chests"],["joker","chests"]])
    if (p[field]?.[rows]) p[field] = {...p[field], [rows]:p[field][rows].map(c=>({...c}))};
  if (p.clanChests?.battleReward) p.clanChests.battleReward = {...p.clanChests.battleReward};
  return fill(p, at);
}
module.exports = { receive, FULL, capacity, stored, fill, fillDetached, needsFill, waitingHours, queue, expired, battleClaim, pendingBattleClan, canAccess, validStorage };
