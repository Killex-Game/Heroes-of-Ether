/* Выдача, получение, хранение и открытие клановых сундуков. */
"use strict";
const { randomInt, randomUUID, createHash } = require("node:crypto");
const { BoosterError, BOOSTERS } = require("../boosters/booster-catalog");
const accounts = require("../accounts/account-benefits"),
  { randomItems, awardTitles, POOLS } = require("../progression/title-chest-rewards");
const { CHESTS, DAY } = require("../../../public/shared/clan-competition-rules");
// Prepared prizes are immutable promises: validate older rolls against their own ranges.
const LEGACY_RANGES = {
  low: { coins: [100, 200], crystals: [10, 30] },
  medium: { coins: [200, 350], crystals: [20, 40] },
  high: { coins: [300, 500], crystals: [30, 50] },
};
const integer = (n) => Number.isSafeInteger(n) && n >= 0;
const history = require("../profiles/transaction-history");
const treasury = require("../progression/treasury-capacity");
const bonuses = require("../progression/chest-bonuses");
const { capacity } = treasury;
const secretChest = require("../shop/secret-chest");
const chestTypes = { ...CHESTS, secret: { name:"Секретный сундук", icon:"assets/shop/exchange/portrait-v1/secret.webp?art=20261128-secret" } };
function add(a, b) {
  if (!integer(a) || !integer(b) || !integer(a + b))
    throw new BoosterError("Награда превышает допустимый баланс.", 409);
  return a + b;
}
function inventory(p) {
  return (p.clanChests ||= { items: [], notices: [] });
}
// Rebalance unopened rewards without rerolling items or reading a newer account state.
function currentReward(item) {
  const r = item.reward;
  if (!r || r.version !== 2) return r;
  const greatnessBonus = r.greatnessBonus / 2;
  return {
    ...r,
    version: 3,
    greatnessBonus,
    greatness: CHESTS[item.tier].greatness + greatnessBonus,
  };
}
function notice(p, text, at, kind = "reward") {
  const c = inventory(p);
  c.notices.push({ id: randomUUID(), text, at, kind });
  c.notices = c.notices.slice(-40);
}
function resultNotice(p, result, text, at) {
  const c = inventory(p);
  if (c.notices.some(n => n.result?.sourceId === result.sourceId)) return;
  notice(p, text, at);
  // Stable UUIDv5: identical settlement/recovery paths produce identical data.
  const bytes = createHash("sha1").update(Buffer.alloc(16)).update(JSON.stringify([p.id,result.sourceId])).digest().subarray(0,16);
  bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;
  const hex=bytes.toString("hex");
  c.notices[c.notices.length - 1].id=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
  c.notices[c.notices.length - 1].result = {...result};
}
const liveNotice = (n, at) => (n.result && n.notifiedAt === undefined) || n.at + DAY > at;
function needsExpiry(p, at) {
  return treasury.needsFill(p, at) || !!p.clanChests?.notices.some((n) => !liveNotice(n, at));
}
function expire(p, at) {
  const notices = (p.clanChests?.notices || []).filter((n) => liveNotice(n, at));
  const noticesChanged = notices.length !== (p.clanChests?.notices.length || 0);
  if (noticesChanged) p.clanChests.notices = notices;
  return treasury.fill(p, at) || noticesChanged;
}
function grant(p, tier, at, { clanId = null, questReceipt = null } = {}) {
  treasury.fill(p, at);
  const c = inventory(p),
    stored = false;
  const item = {
    id: "clan-" + randomUUID(),
    tier,
    earnedAt: at,
    receivedAt: null,
    stored,
  };
  if (clanId) item.sourceClanId = clanId;
  if (questReceipt) item.questReceipt = questReceipt;
  treasury.queue(p, item, at);
  if (treasury.battleClaim(item)) c.items = c.items.filter(chest => !treasury.battleClaim(chest));
  c.items.push(item);
  return item;
}
function battleNotice(n) {
  if (n.result?.kind !== "battle") return null;
  const match = /^battle:(\d+):([^:]+)$/.exec(n.result.sourceId);
  return match && { clanId:match[2], start:Number(match[1]) };
}
// Old seasons sometimes stamped all daily rewards with the season start. The
// battle notice preserves the actual round in its source identifier.
function reconcileBattleMembership(p, clan) {
  const c = p.clanChests;
  if (!c) return false;
  const departedAt = clan?.memberHistory?.findLast(entry => entry.target.id === p.id &&
    (entry.action === "left" || entry.action === "kicked"))?.at;
  const former = (id, time) => id !== p.clanId || (departedAt !== undefined && time <= departedAt);
  function lost(id, tier, earnedAt) {
    if (id !== p.clanId) return true;
    if (departedAt === undefined || earnedAt > departedAt) return false;
    const label = CHESTS[tier]?.name + " ждёт получения.";
    const kept = c.notices.some(n => {
      if (n.at !== earnedAt || n.text !== label) return false;
      const battle = battleNotice(n);
      return battle?.clanId === id && battle.start > departedAt;
    });
    return !kept;
  }
  const items = c.items.filter(chest => {
    const id = treasury.pendingBattleClan(p, chest);
    return !id || !lost(id, chest.tier, chest.earnedAt);
  });
  const notices = c.notices.filter(n => {
    const battle = battleNotice(n);
    return !battle || !former(battle.clanId, Math.max(n.at, battle.start));
  });
  const last = c.battleReward;
  const removeLast = last && ["available","expired"].includes(last.status) &&
    !items.some(item => item.id === last.chestId) && lost(last.clanId,last.tier,last.endedAt);
  if (items.length === c.items.length && notices.length === c.notices.length && !removeLast) return false;
  p.clanChests = {...c, items, notices};
  if (removeLast) delete p.clanChests.battleReward;
  return true;
}
function migrateBattleClaim(p) {
  const inventory = p.clanChests, last = inventory?.battleReward;
  if (!last || last.clanId !== p.clanId || last.status !== "expired" || !Object.hasOwn(CHESTS, last.tier)) return false;
  // Only the old waiting period starting at the award itself is recoverable.
  if (![3, 24, 48].includes((last.expiresAt - last.endedAt) / 3600000)) return false;
  if (inventory.items.some(chest => chest.id === last.chestId ||
      (chest.sourceClanId && !chest.questReceipt && chest.earnedAt >= last.endedAt))) return false;
  const operations = new Set([JSON.stringify(["store-chest", last.chestId]),
    ...["claim", "prepare", "open"].map(action => JSON.stringify(["clan-chest", action, last.chestId]))]);
  for (const bucket of [p.receipts, ...Object.values(p.arenaReceipts || {})])
    if (bucket && Object.values(bucket).some(signature => operations.has(signature))) return false;
  inventory.items.push({id:last.chestId, tier:last.tier, sourceClanId:last.clanId,
    earnedAt:last.endedAt, receivedAt:null, stored:false, expiresAt:null});
  last.status = "available";
  last.expiresAt = null;
  return true;
}
function award(p, reward, at, { multiply = true, label = "", result = null } = {}) {
  const before = history.snapshot(p);
  const benefits = accounts.benefits(p, at),
    factor = multiply ? benefits.weeklyRewardMultiplier : 1;
  for (const currency of ["coins", "crystals", "bucks"])
    p.wallet[currency] = add(p.wallet[currency], (reward[currency] || 0) * factor);
  p.greatness = add(
    p.greatness,
    (reward.greatness || 0) * (multiply ? benefits.greatnessMultiplier : 1),
  );
  awardTitles(p, at);
  history.record(p, before, at, { kind: "reward", label: label || "Награда клана" });
  if (label) {
    if (result) resultNotice(p, result, label, at);
    else notice(p, label, at);
  }
}
function chestNotice(n) {
  return n.kind !== "expired" && n.text.startsWith("Клановый сундук");
}
function noticeChest(n, items) {
  return items.find((c) => n.chestId
    ? c.id === n.chestId
    : c.earnedAt === n.at && n.text.startsWith(chestTypes[c.tier].name));
}
function noticeText(n, items) {
  let text = require("../profiles/legacy-currency-text").currencyText(n.text);
  if (!chestNotice(n)) return text;
  const item = noticeChest(n, items);
  if (item && treasury.battleClaim(item)) return CHESTS[item.tier].name + " доступен до следующего боевого сундука. Нажми «Получить».";
  if (item)
    return (
      CHESTS[item.tier].name +
      (item.stored
        ? " уже в Сокровищнице. Хранится без срока открытия."
        : item.receivedAt === null
          ? " доступен. Нажми «Получить». Срок вне Сокровищницы: " +
            (item.waitingHours ?? 48) +
            " ч."
          : " ожидает свободного места в Сокровищнице. Срок ожидания: " +
            (item.waitingHours ?? 48) +
            " ч.")
    );
  // Old notification text must not imply a deadline for safe storage.
  return text
    .replace(/ Нажми «Получить», чтобы зачислить его в Сокровищницу\./g, "")
    .replace(/ Открой в течение 48 часов\./g, " Срок ожидания вне Сокровищницы указан в очереди.");
}
function view(p, at, config, manager) {
  const c = p.clanChests || { items: [], notices: [] };
  const available = c.items.filter(x => treasury.canAccess(p, x) && !treasury.expired(x, at));
  return {
    capacity: capacity(p, at),
    waitingHours: treasury.waitingHours(p, at),
    stored: c.items.filter((x) => x.stored).length,
    queued: available.filter(x => !x.stored && x.expiresAt > at).length,
    totalStored: treasury.stored(p, at),
    battleReward: structuredClone(c.battleReward && c.battleReward.clanId === p.clanId ? c.battleReward : null),
    notices: c.notices
      // Availability is not history: an old notice cannot advertise a consumed chest.
      .filter(n => {
        const battle = battleNotice(n);
        return (!battle || battle.clanId === p.clanId) && liveNotice(n, at) && (!chestNotice(n) || noticeChest(n, available));
      })
      .map((n) => ({
        ...structuredClone(n),
        text: noticeText(n, available),
      })),
    items: available
      .map((x) => ({
        ...structuredClone(x),
        expiresAt: x.stored || treasury.battleClaim(x) ? null : x.expiresAt,
        ...(treasury.battleClaim(x) && {battleClaim:true}),
        ...chestTypes[x.tier],
        chestName: chestTypes[x.tier].name,
        ...(x.secretPrize && {reward:bonuses.preview(secretChest.preview(x.id,x.secretPrize),p,config,at,manager,"secret")}),
        ...(x.reward ? { reward: bonuses.preview(currentReward(x), p, config, at, manager, "clan") } : {}),
      })),
  };
}
function act(p, action, id, at, config) {
  treasury.fill(p, at);
  const c = inventory(p);
  if (action === "dismiss") {
    c.notices = c.notices.filter((x) => x.id !== id);
    return;
  }
  const item = c.items.find((x) => x.id === id);
  if (!item || !treasury.canAccess(p,item) || treasury.expired(item, at))
    throw new BoosterError("Сундук уже открыт или срок хранения закончился.", 409);
  if (action === "claim") {
    if (item.stored) return;
    treasury.receive(p, item.id, at);
    return;
  }
  if (item.tier === "secret") {
    if (action === "prepare") { item.secretPrize ||= secretChest.draw(); return; }
    if (action !== "open" || !item.secretPrize) throw new BoosterError("Сначала открой секретный сундук.", 409);
    const reward = secretChest.preview(id, item.secretPrize);
    const tickets = bonuses.ticketBonus(p,config,at);
    if (tickets) require("../accounts/lite-account").grantTickets(p,tickets);
    for (const key of ["coins", "crystals"]) p.wallet[key] = add(p.wallet[key], reward[key]);
    p.greatness = add(p.greatness, reward.greatness);
    for (const [key, count] of Object.entries(reward.items)) p.inventory[key] = add(p.inventory[key] || 0, count);
    if (reward.vipMs) {
      p.account ||= accounts.fresh();
      p.account.vipUntil = add(Math.max(at, p.account.vipUntil || 0), reward.vipMs);
    }
    c.items = c.items.filter(chest => chest.id !== id);
    require("../progression/exchange-achievements").opened(p);
    treasury.fill(p, at);
    awardTitles(p, at);
    return;
  }
  if (item.reward && ["prepare", "open"].includes(action)) item.reward = currentReward(item);
  if (action === "prepare") {
    if (item.reward) return;
    const spec = CHESTS[item.tier],
      benefits = accounts.benefits(p, at),
      multiplier = bonuses.multiplier(p, at);
    item.reward = {
      id: item.id,
      version: 5,
      multiplier,
      greatnessBonus: benefits.clanChestGreatnessBonus,
      coins: (spec.coins[0] + randomInt(spec.coins[1] - spec.coins[0] + 1)) * multiplier,
      crystals:
        (spec.crystals[0] + randomInt(spec.crystals[1] - spec.crystals[0] + 1)) * multiplier,
      bucks: 0,
      greatness: spec.greatness + benefits.clanChestGreatnessBonus,
      items: Object.fromEntries(
        Object.entries(randomItems(spec)).map(([id, n]) => [id, n * multiplier]),
      ),
    };
    return;
  }
  if (action !== "open") throw new BoosterError("Неизвестное действие сундука.");
  if (!item.reward) throw new BoosterError("Сначала подтверди открытие сундука.", 409);
  const r = item.reward;
  for (const currency of ["coins", "crystals", "bucks"])
    p.wallet[currency] = add(p.wallet[currency], r[currency]);
  p.greatness = add(p.greatness, r.greatness);
  for (const [key, n] of Object.entries(r.items)) p.inventory[key] = add(p.inventory[key] || 0, n);
  c.items = c.items.filter((x) => x.id !== id);
  c.notices = c.notices.filter((n) => !chestNotice(n) || noticeChest(n, c.items));
  if (c.battleReward?.chestId === id) c.battleReward.status = "opened";
  treasury.fill(p, at);
  awardTitles(p, at);
}
// Переход сохранений v9 → v10: сохраняем случайный состав, меняем только бонусы.
function rebalanceAccountBonuses(p) {
  validate(p);
  for (const item of p.clanChests?.items || []) {
    const reward = item.reward;
    if (!reward || [2, 3, 4, 5].includes(reward.version)) continue;
    const oldMultiplier = reward.multiplier;
    const bonus =
      oldMultiplier === 4
        ? 15
        : reward.greatnessMultiplier === 3
          ? 10
          : reward.greatnessMultiplier === 2
            ? 5
            : 0;
    if (oldMultiplier === 4) {
      for (const currency of ["coins", "crystals"]) reward[currency] = (reward[currency] / 4) * 3;
      for (const id of Object.keys(reward.items)) reward.items[id] = (reward.items[id] / 4) * 3;
      reward.multiplier = 3;
    }
    reward.version = 3;
    reward.greatnessBonus = bonus;
    reward.greatness = CHESTS[item.tier].greatness + bonus;
    delete reward.greatnessMultiplier;
  }
  validate(p);
}
function validate(p) {
  if (!p.clanChests) return;
  const c = p.clanChests,
    broken = () => {
      throw Error("Повреждены клановые сундуки. Сохранение не перезаписано.");
    };
  if (
    !Array.isArray(c.items) ||
    !Array.isArray(c.notices) ||
    c.notices.length > 40 ||
    new Set(c.items.map((x) => x.id)).size !== c.items.length
  )
    broken();
  const b = c.battleReward;
  if (b !== undefined) {
    if (!b || typeof b.clanId !== "string" || !integer(b.endedAt)) broken();
    if (b.tier === "fixed") {
      if (b.status !== "credited" || b.chestId !== null || b.expiresAt !== null) broken();
      if (
        b.fixedReward !== undefined &&
        (!b.fixedReward ||
          ["coins", "crystals", "greatness"].some((key) => !integer(b.fixedReward[key])))
      )
        broken();
    } else {
      if (
        !CHESTS[b.tier] ||
        !/^clan-[a-f0-9-]{36}$/.test(b.chestId) ||
        !(
          integer(b.expiresAt) ||
          (b.expiresAt === null && (["stored", "opened"].includes(b.status) ||
            (b.status === "available" && c.items.some(x => x.id === b.chestId && treasury.battleClaim(x)))))
        ) ||
        !["available", "stored", "opened", "expired"].includes(b.status)
      )
        broken();
      if (
        ["available", "stored"].includes(b.status) &&
        !c.items.some(
          (x) => x.id === b.chestId && x.tier === b.tier && (b.status !== "stored" || x.stored),
        )
      )
        broken();
    }
  }
  for (const x of c.items) {
    if (
      !/^clan-[a-f0-9-]{36}$/.test(x.id) ||
      !Object.hasOwn(chestTypes, x.tier) ||
      !integer(x.earnedAt) ||
      !treasury.validStorage(x) ||
      !(integer(x.expiresAt) || ((x.stored || treasury.battleClaim(x)) && x.expiresAt === null)) ||
      typeof x.stored !== "boolean" ||
      (x.receivedAt !== undefined && x.receivedAt !== null && !integer(x.receivedAt))
    )
      broken();
    if (x.tier === "secret" && (x.reward || (x.secretPrize !== undefined && !secretChest.valid(x.secretPrize)))) broken();
    if (x.sourceClanId !== undefined && typeof x.sourceClanId !== "string") broken();
    if (x.reward) {
      const r = x.reward,
        s = [4, 5].includes(r.version) ? CHESTS[x.tier] : { ...CHESTS[x.tier], ...LEGACY_RANGES[x.tier] },
        m = r.multiplier;
      const validGreatness = r.version === 5
        ? ((m === 1 && [0, 10].includes(r.greatnessBonus)) ||
            (m === 2 && [5, 15].includes(r.greatnessBonus))) &&
          r.greatness === s.greatness + r.greatnessBonus && r.greatnessMultiplier === undefined
        : [2, 3, 4].includes(r.version)
        ? [1, 2, 3].includes(m) &&
          (m === 1
            ? r.greatnessBonus === 0
            : m === 2
              ? r.greatnessBonus === (r.version >= 3 ? 5 : 10)
              : (r.version >= 3 ? [10, 15] : [20, 30]).includes(r.greatnessBonus)) &&
          r.greatness === s.greatness + r.greatnessBonus &&
          r.greatnessMultiplier === undefined
        : r.version === undefined &&
          [1, 2, 3, 4].includes(m) &&
          r.greatnessMultiplier === Math.min(m, 3) &&
          r.greatness === s.greatness * r.greatnessMultiplier;
      if (r.id !== x.id || !validGreatness || r.bucks !== 0 || !r.items) broken();
      for (const currency of ["coins", "crystals"])
        if (
          !integer(r[currency]) ||
          r[currency] % m ||
          r[currency] < s[currency][0] * m ||
          r[currency] > s[currency][1] * m
        )
          broken();
      const totals = {};
      for (const [id, n] of Object.entries(r.items)) {
        const tier = Object.keys(POOLS).find((t) => POOLS[t].includes(id));
        if (!BOOSTERS.has(id) || !tier || !integer(n) || !n || n % m) broken();
        totals[tier] = (totals[tier] || 0) + n;
      }
      if (
        Object.keys(totals).length !== Object.keys(s.rarityShares).length ||
        Object.entries(s.rarityShares).some(
          ([tier, share]) => totals[tier] !== ((s.boosters * share) / 100) * m,
        )
      )
        broken();
    }
  }
  for (const n of c.notices)
    if (
      typeof n.id !== "string" ||
      typeof n.text !== "string" ||
      !integer(n.at) ||
      (n.notifiedAt !== undefined && !integer(n.notifiedAt)) ||
      (n.result !== undefined && (!n.result || typeof n.result !== "object" ||
        !["battle","quests","season","league"].includes(n.result.kind) ||
        typeof n.result.positive !== "boolean" ||
        ["sourceId","title","headline","detail","clanName"].some(key =>
          typeof n.result[key] !== "string" || n.result[key].length > 500)))
    )
      broken();
}
module.exports = {
  inventory,
  capacity,
  notice,
  resultNotice,
  migrateBattleClaim,
  reconcileBattleMembership,
  needsExpiry,
  expire,
  grant,
  award,
  view,
  act,
  validate,
  rebalanceAccountBonuses,
};
