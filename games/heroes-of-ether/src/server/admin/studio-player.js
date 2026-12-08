"use strict";
const { BOOSTERS, BoosterError } = require("../boosters/booster-catalog");
const accounts = require("../accounts/account-benefits");
const lite = require("../accounts/lite-account");
const roulette = require("../roulette/roulette-service");
const experience = require("../progression/experience-progression");
const honors = require("../progression/title-chest-rewards");
const activity = require("../progression/activity-achievements");
const alchemy = require("../events/ether-alchemy/ether-alchemy");
const pets = require("../pets/pet-service");
const petRules = require("../../../public/shared/pet-rules");
const slots = require("../../../public/shared/quick-slot-rules");
const identity = require("../../../public/shared/player-identity");

const accessoryAccess = require("../profiles/accessory-access");
const events = require("./studio-player-events");
const money = { coins: "Монеты", crystals: "Кристаллы", bucks: "Концентрированный эфир" };
const error = (message, status = 400) => { throw new BoosterError(message, status); };

function requireOwner(access, actor) {
  if (!access.isOwner(actor) || actor.role === "moderator") error("Кабинет игрока доступен только владельцу.", 403);
}
function setExperience(p, xp) {
  if (p.progress.session || p.quests?.session) error("Дождись сохранения прогресса арены.", 409);
  const level = experience.levelProgress(xp).level;
  if (p.clanId && level < 12) error("Участнику клана нельзя установить уровень ниже 12.");
  try { experience.xpForLevel(level + 1); } catch { error("Превышен допустимый размер опыта."); }
  p.progress.xp = xp;
  p.level = level;
  p.progress.arenaXpTarget = null;
  if (p.progress.levelOffers) p.progress.levelOffers = Object.fromEntries(
    Object.entries(p.progress.levelOffers).filter(([required]) => Number(required) <= level));
  p.roulette.levelGrantedThrough = Math.max(p.roulette.levelGrantedThrough, level);
  if (p.quickSlots) p.quickSlots = p.quickSlots.map((id, i) =>
    id && (!p.inventory[id] || (i === slots.levelSlot && level < 12) || !slots.itemAllowed(BOOSTERS.get(id), level)) ? null : id);
  experience.validateProgress(p);
  roulette.validate(p);
}
function setInventory(p, id, n) {
  p.inventory[id] = n;
  if (n) return;
  for (const key of ["quickSlots", "jokerSlots"]) {
    if (p[key]?.includes(id)) p[key] = p[key].map(item => item === id ? null : item);
  }
  const potion = alchemy.rules.get(id);
  if (potion && alchemy.rules.equipped(p.alchemy).includes(potion.id)) {
    p.alchemy.queue = alchemy.rules.equipped(p.alchemy).filter(key => key !== potion.id);
    p.alchemy.equipped = p.alchemy.queue[0] || null;
    alchemy.validate(p);
  }
}
function readOnly(group, label, value, format) { return { group, label, value, format }; }
function fields(p, store, at) {
  const list = [];
  function add(id, group, label, value, write, options = {}) {
    list.push({ id, group, label, value, write, ...options });
  }
  for (const [key, label] of Object.entries(money))
    add("wallet." + key, "Экономика", label, p.wallet[key] || 0, n => { p.wallet[key] = n; });
  add("natural", "Экономика", "Природный эфир", p.alchemy?.natural || 0, n => {
    alchemy.creditNatural(p, 0);
    p.alchemy.natural = n;
    alchemy.validate(p);
  });
  add("tickets", "Экономика", "Билеты рулетки", p.roulette.tickets, n => {
    const earned = p.roulette.spent + n;
    if (!Number.isSafeInteger(earned)) error("Превышен допустимый баланс билетов.");
    p.roulette.tickets = n;
    p.roulette.earned = earned;
    roulette.validate(p);
  });
  add("greatness", "Прогресс", "Личное величие", p.greatness, n => {
    p.greatness = n;
    honors.awardTitles(p, at);
    honors.validateHonors(p);
  });
  add("level", "Прогресс", "Уровень", p.level, n => {
    let xp;
    try { xp = experience.xpForLevel(n); } catch { error("Недопустимый уровень."); }
    setExperience(p, xp);
  }, { min: 1 });
  add("xp", "Прогресс", "Общий опыт", p.progress.xp, n => setExperience(p, n));
  add("kills", "Прогресс", "Киллы", p.progress.kills, n => { p.progress.kills = n; });
  add("bestAbsorptions", "Прогресс", "Рекорд поглощений за жизнь", p.progress.bestAbsorptions || 0,
    n => { p.progress.bestAbsorptions = n; });
  for (const def of experience.ACHIEVEMENTS) {
    const stat = def.stat;
    const names = { absorbedMass: "Поглощено массы", absorptionKills: "Полные поглощения",
      maxMass: "Рекорд массы", boosterUses: "Применено бустеров" };
    add("progress." + stat, "Прогресс", names[stat], p.progress[stat], n => {
      p.progress[stat] = n;
      try { experience.validateProgress(p); }
      catch { error("Значение ниже прогресса уже полученной степени достижения.", 409); }
      experience.awardAchievements(p, at);
    });
  }
  for (const [key, label] of [["vipUntil", "VIP до"], ["premiumUntil", "Premium до"]]) {
    add(key, "Статусы", label, p.account?.[key] || 0, n => {
      p.account ||= accounts.fresh();
      p.account[key] = n;
      accounts.validate(p);
    }, { format: "date", max: 8640000000000000 });
  }
  for (const def of alchemy.rules.ingredients)
    add("ingredient." + def.id, "Ингредиенты", def.name, p.alchemy?.ingredients[def.id] || 0, n => {
      alchemy.creditNatural(p, 0);
      p.alchemy.ingredients = { ...p.alchemy.ingredients, [def.id]: n };
      alchemy.validate(p);
    });
  for (const b of BOOSTERS.values())
    add("inventory." + b.id, alchemy.rules.get(b.id) ? "Зелья" : "Бустеры", b.name,
      p.inventory[b.id] || 0, n => setInventory(p, b.id, n));
  add("food", "Питомцы", "Порции корма", p.pets.food, n => { p.pets.food = n; }, { max: 1000000 });
  const currentPets = pets.view(p, at);
  for (const [id, value] of Object.entries(currentPets.owned)) {
    const label = petRules.get(id).name;
    add("petGames." + id, "Питомцы", label + " - игры", value.games, n => {
      const total = p.pets.games - value.games + n;
      if (!Number.isSafeInteger(total) || total < 0) error("Недопустимое общее число игр питомцев.");
      pets.refresh(p, at);
      p.pets.owned[id].games = n;
      p.pets.games = total;
      p.pets.owned[id].vitalityMs = Math.min(p.pets.owned[id].vitalityMs, petRules.capacityMs(id, n));
      pets.syncAchievements(p, at);
      try { activity.validateActivity(p); } catch { error("Значение противоречит уже полученным достижениям питомца.", 409); }
      pets.validate(p);
    });
    add("petVitality." + id, "Питомцы", label + " - запас сил, мс", value.vitalityMs, n => {
      pets.refresh(p, at);
      p.pets.owned[id].vitalityMs = n;
      pets.validate(p);
    }, { max: petRules.capacityMs(id, value.games) });
  }
  events.fields(p, store, at, add);
  require("./studio-player-activity").fields(p, store, at, add);
  require("./studio-player-wardrobe").fields(p, store, at, add);
  return list;
}
function detail(service, actor, id) {
  requireOwner(service.access, actor);
  const p = service.profiles.byId(id);
  if (!p) error("Игрок не найден.", 404);
  const store = service.profiles, at = service.now(), progress = experience.levelProgress(p.progress.xp);
  const currentLite = lite.view(p, store.rouletteConfig, at);
  const summary = service.summary(p);
  const facts = [
    readOnly("Профиль", "Регистрация", p.activity.registeredAt, "date"),
    readOnly("Профиль", "Источник регистрации", summary.registrationSource),
    readOnly("Профиль", "Аватар", identity.lookupSkin(p.skinId)?.name || p.skinId),
    readOnly("Профиль", "Титул", honors.publicTitle(p)?.name || "Нет"),
    readOnly("Профиль", "Уровень - опыт до перехода", progress.nextLevelXp - progress.levelXp),
    readOnly("Профиль", "Время на арене, с", p.activity.arenaSeconds),
    readOnly("Профиль", "Серия дней входа", p.activity.streak),
    readOnly("Профиль", "Супруг", p.social?.marriage ? store.byId(p.social.marriage.partnerId)?.name || p.social.marriage.partnerId : "Нет"),
    readOnly("Профиль", "Вращений рулетки", p.roulette.spent),
    readOnly("Профиль", "Lite", currentLite.active ? "Действует" : "Выключен"),
  ];
  const moderation = require("../chat/chat-rules").ownerView(p, at);
  facts.push(readOnly("Профиль", "Мут до", moderation.mute?.until || 0, "date"),
    readOnly("Профиль", "Нарушения - флуд", moderation.flood.strikes),
    readOnly("Профиль", "Нарушения - лексика", moderation.profanity.strikes));
  if (currentLite.active) {
    facts.push(readOnly("Профиль", "Lite - оставшиеся билеты за монеты", currentLite.remaining.coins),
      readOnly("Профиль", "Lite - оставшиеся билеты за кристаллы", currentLite.remaining.crystals));
  }
  const quests = require("../progression/personal-quests");
  for (const row of p.quests?.items || []) {
    const def = quests.CATALOG.find(item => item.id === row.questId);
    if (def) facts.push(readOnly("Личные задания", def.name || def.description,
      row.claimedAt != null ? "Награда получена" : row.completedAt != null ? "Выполнено" : row.progress + " / " + def.target));
  }
  const giftCatalog = require("../profiles/gift-catalog");
  for (const gift of giftCatalog.groups(p.social))
    facts.push(readOnly("Подарки", giftCatalog.find(store.data, gift.id)?.name || gift.id, gift.count));
  const wardrobeCatalog = store.accessoryCatalog();
  for (const item of wardrobeCatalog.items.filter(item => accessoryAccess.isOwned(p,item.id,wardrobeCatalog)))
    facts.push(readOnly("Гардероб", item.name, Object.values(p.outfit || {}).includes(item.id) ? "Надето" : "В наличии"));
  for (const id of p.grantedSkins || [])
    facts.push(readOnly("Гардероб", identity.lookupSkin(id)?.name || id, "Полученный портрет"));
  for (const id of p.purchasedSkinCollections || [])
    facts.push(readOnly("Гардероб", require("../../../public/shared/skin-collection-preview").get(id)?.name || id, "Купленный набор"));
  for (const pack of p.avatarPackPurchases || [])
    facts.push(readOnly("Гардероб", pack.name, "Купленный набор - " + pack.members.map(m => m.name || m.id).join(", ")));
  const achievements = [...experience.publicProgress(p).achievements, ...events.achievements(p, store.events, at)];
  for (const item of achievements.filter(x => x.available !== false)) {
    const max = item.thresholds.length, done = item.claimed || 0;
    const value = done < max ? item.value + " / " + item.thresholds[done] + " - " : "";
    facts.push(readOnly("Достижения", item.name, value + "степень " + done + " / " + max));
  }
  facts.push(...events.history(p, store.events));
  return { ...summary, capturedAt: at, pendingArena: !!(p.progress.session || p.quests?.session || store.residentRecoveryProfiles?.has(id)),
    fields: fields(p, store, at).map(({write, ...field}) => field), facts,
    ownerGiftSkins: identity.ownerGiftSkins.map(s => ({id: s.id, name: s.name, owned: !!p.grantedSkins?.includes(s.id)})) };
}
function normalize(input) {
  if (typeof input.field !== "string" || input.field.length > 180 ||
      !Number.isSafeInteger(input.value) || input.value < 0) error("Выбери параметр и целое неотрицательное значение.");
  return { field: input.field, value: input.value };
}
function set(p, command, store, at) {
  if (p.progress.session || p.quests?.session || store.residentRecoveryProfiles?.has(p.id)) error("Дождись сохранения прогресса арены.", 409);
  const field = fields(p, store, at).find(item => item.id === command.field);
  if (!field) error("Параметр недоступен. Обнови кабинет и проверь активное событие.", 409);
  if (command.value < (field.min ?? 0) || command.value > (field.max ?? Number.MAX_SAFE_INTEGER)) error("Значение выходит за допустимые границы.");
  if (command.value === field.value) error("Эта правка не меняет данные.", 409);
  field.write(command.value);
  const actual = fields(p, store, at).find(item => item.id === field.id)?.value ?? 0;
  const before = { [field.id]: field.value }, after = { [field.id]: actual };
  return { before, after, label: "Правка игрока - " + field.label };
}
module.exports = { requireOwner, detail, normalize, set, setExperience, setInventory };
