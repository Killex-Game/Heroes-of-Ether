"use strict";
const { randomUUID } = require("node:crypto");
const { BOOSTERS, BoosterError } = require("../../boosters/booster-catalog");
const { TITLES } = require("../../progression/title-chest-rewards");
const treasury = require("../../progression/treasury-capacity");
const activity = require("../../progression/activity-achievements");
const exchange = require("../../shop/booster-exchange");
const catalog = require("../../../../public/shared/winter-bustle");
const achievements = require("./achievements");
const winterChests = require("./winter-chests");
const chestBonuses = require("../../progression/chest-bonuses");
const treePresents = require("./tree-presents");
const { findRunAt } = require("../event-run-lookup");
const runAt = (manager, at) => findRunAt(manager, at, "winter-bustle-v1");
const integer = n => Number.isSafeInteger(n) && n >= 0;
const object = value => !!value && typeof value === "object" && !Array.isArray(value);
const fail = (message,status=409) => { throw new BoosterError(message,status); };
const fresh = () => ({stage:1, toys:{}, snowTokens:0, mittenUntil:0, stats:{}, achievementVersion:achievements.version});
function enter(p, run) {
  if (!run?.id) fail("Событие уже завершилось.");
  p.winterBustle ||= {runs:{},chests:[]};
  return p.winterBustle.runs[run.id] ||= fresh();
}
function add(object, key, amount) {
  const value = (object[key] || 0) + amount;
  if (!integer(value)) fail("Достигнут предел баланса.");
  object[key] = value;
}
function recordDaily(state, metric, quantity, at) {
  if (!quantity) return;
  const day = require("../../rankings/event-leaderboards").dayAt(at);
  state.daily ||= {};
  const scores = state.daily[day] ||= {};
  add(scores, metric, quantity);
}
function greatnessFloor(p) {
  return TITLES[(p.honors?.claimed || 0)-1]?.threshold || 0;
}
function view(p, run, store, now) {
  const chests = (p.winterBustle?.chests || []).map(({id,runId,stage,at,stored,expiresAt,reward}) =>
    ({id,runId,stage,at,stored,expiresAt,
      ...(reward && {reward:chestBonuses.preview({id,...reward},p,store?.rouletteConfig,now,store?.events,"winter")})}));
  const savedResult = p.winterBustle?.lastResult;
  const lastResult = run && savedResult?.runId === run.id ? savedResult : null;
  if (!run) return {active:false,snowTokens:0,toyExchangesUsed:0,fullPresentsOpened:0,chests,lastResult};
  const s = p.winterBustle?.runs?.[run.id] || fresh();
  return {active:true, guideComplete:p.winterBustle?.guideComplete === true, runId:run.id, startsAt:run.startsAt, endsAt:run.endsAt, stage:s.stage,
    toys:Object.fromEntries(catalog.recipes.map(({id})=>[id,s.toys[id] || 0])), snowTokens:s.snowTokens,
    toyExchangesUsed:s.toyExchangesUsed ?? 0, fullPresentsOpened:treePresents.fullPresentsOpened(s),
    presents:s.presents || 0, presentsEarned:s.presentsEarned || 0, presentProgress:s.presentProgress || 0,
    mittenUntil:s.mittenUntil, natural:p.alchemy?.natural || 0, coins:p.wallet.coins, crystals:p.wallet.crystals, ether:p.wallet.bucks,
    greatness:p.greatness || 0, greatnessFloor:greatnessFloor(p), inventory:exchange.ingredients(p), chests,
    lastResult};
}
function craft(p,run,toyId,selection=[],at=Date.now(),currency) {
  const toy = catalog.recipes.find(({id})=>id === toyId);
  if (!toy) fail("Выбери игрушку из мастерской.",400);
  if (!Array.isArray(selection) || (toy.cost !== "boosters" && selection.length)) fail("Проверь выбранные бустеры.",400);
  if (currency !== undefined && !toy.currencies?.includes(currency)) fail("Выбери доступную валюту для этой игрушки.",400);
  const payment = currency ?? toy.cost;
  const s = enter(p,run), cost = toy.amount;
  const changes = {};
  let quantity = 1;
  if (toy.cost === "boosters") {
    const rows = exchange.selection(selection);
    const points = rows.reduce((sum,[id,n])=>sum+n*(BOOSTERS.get(id).tier === "potion" ? 10 : 1),0);
    if (!Number.isSafeInteger(points) || points < cost || points % cost !== 0)
      fail("На каждого снеговика нужно " + cost + " очков бустеров и зелий.");
    quantity = points / cost;
    exchange.spendSelection(p,rows);
    exchange.clearExhausted(p,rows);
    changes.boosters = points;
  } else if (toy.cost === "natural") {
    if ((p.alchemy?.natural || 0) < cost) fail("Недостаточно природного эфира в генераторе.");
    p.alchemy.natural -= cost;
    changes.natural = cost;
  } else if (toy.cost === "greatness") {
    if (p.greatness-cost < greatnessFloor(p)) fail("Нужно 5 величия сверх порога текущего титула.");
    p.greatness -= cost;
  } else if (payment === "coins" || payment === "crystals") {
    if (p.wallet[payment] < cost) fail(payment === "coins" ? "Недостаточно монет." : "Недостаточно кристаллов.");
    p.wallet[payment] -= cost;
    activity.spend(p,payment,cost,at);
  } else {
    if (s.snowTokens < cost) fail("Недостаточно снежных жетонов.");
    s.snowTokens -= cost;
  }
  add(s.toys,toyId,quantity);
  treePresents.addCraft(s,quantity);
  achievements.record(p,s,{...changes,craft:quantity,["make_"+toyId]:quantity});
  recordDaily(s,"craft",quantity,at);
}
function queueWinterChest(p,run,origin,at) {
  const chest = {id:"winter-"+randomUUID(),runId:run.id,...origin,at,receivedAt:at};
  treasury.queue(p,chest,at);
  p.winterBustle.chests.push(chest);
}
function upgrade(p,run,target,at=Date.now()) {
  const s = enter(p,run);
  if (!Number.isInteger(target) || target !== s.stage+1 || target > catalog.stages.length)
    fail("Эту стадию ёлки сейчас нельзя получить.");
  const needs = Object.entries(catalog.stages[target-1].requires);
  if (needs.some(([id,amount])=>(s.toys[id] || 0)<amount)) fail("Для украшения ёлки не хватает игрушек.");
  for (const [id,n] of needs) s.toys[id] -= n;
  s.stage = target;
  if (target === catalog.stages.length) s.completedAt = at;
  for (let i=0; i<3; i++) queueWinterChest(p,run,{stage:target},at);
  achievements.record(p,s,{["stage_"+target]:1});
  treasury.fill(p,at);
}
function gift(p,manager,at) {
  const run = runAt(manager,at);
  if (!run) return;
  const s = enter(p,run);
  add(s.toys,"gift",1);
  achievements.record(p,s,{gifts:1});
}
// Arena progress shares winter history with the committed profile. Detach just
// the credited run and toy balance, leaving other runs, chests and ranks shared.
function collectFieldGifts(p, manager, event, at) {
  const life = p.progress.session;
  if (p.testBot || !life || life.id !== event.lifeId) return;
  const run = runAt(manager, at);
  if (!run || run.id !== event.runId) return;
  if (!integer(event.count)) throw Error("Некорректное количество собранных игрушек.");
  const gain = event.count - (life.winterGifts?.[run.id] || 0);
  if (gain <= 0) return;
  const winter = p.winterBustle || { runs: {}, chests: [] };
  const state = winter.runs[run.id] || fresh();
  const toys = { ...state.toys };
  add(toys, "gift", gain);
  p.winterBustle = { ...winter, runs: { ...winter.runs, [run.id]: { ...state, toys } } };
  life.winterGifts = { ...life.winterGifts, [run.id]: event.count };
}
function regalia(p) {
  const runId = require("../../../../public/shared/accessory-catalog").completedWinterRun(p);
  if (!runId) return [];
  const w = p.winterBustle;
  const awardedAt = w.runs[runId].completedAt ?? w.chests.find(c => c.runId === runId && c.stage === 5)?.at ?? null;
  return [{...catalog.finale.regalia, runId, awardedAt, description:"За пятую стадию ёлки в «Новогодней суете»."}];
}
function albumPictures(p) {
  let stage = 1;
  for (const s of Object.values(p.winterBustle?.runs || {})) stage = Math.max(stage,s.stage);
  return catalog.stages.slice(1).map(s => ({
    id:"fir-"+s.stage, name:"Новогодняя ёлка - стадия "+s.stage, image:s.albumImage,
    target:s.stage,progress:Math.min(stage,s.stage),
  }));
}
function validate(p) {
  const w = p.winterBustle;
  if (w === undefined) return;
  const bad = () => { throw Error("Повреждены данные зимнего события."); };
  if (!object(w) || !object(w.runs) || !Array.isArray(w.chests)) bad();
  if (w.guideComplete !== undefined && typeof w.guideComplete !== "boolean") bad();
  if (w.lastResult !== undefined) {
    const r = w.lastResult;
    if (!object(r) || typeof r.id !== "string" || !r.id || !Object.hasOwn(w.runs,r.runId) ||
        !integer(r.at) || !integer(r.rank) || r.rank<1 || !Number.isFinite(r.damage) || r.damage<0 ||
        typeof r.timedOut !== "boolean" || ![1,3].includes(r.factor) ||
        [r.base,r.fieldTokens,r.tokens,r.nuts,r.snowballs].some(n=>!integer(n)) || r.fieldTokens>3 ||
        r.tokens !== (r.base+r.fieldTokens)*r.factor || r.nuts !== r.snowballs ||
        r.nuts !== (!r.timedOut && r.damage>0 ? 10*r.factor : 0) ||
        (r.presents !== undefined && r.presents !== (!r.timedOut && r.damage>0 ? r.factor : 0))) bad();
  }
  for (const [id,s] of Object.entries(w.runs)) {
    if (!id || !object(s) || !Number.isInteger(s.stage) || s.stage<1 || s.stage>5 || !integer(s.snowTokens) ||
      !integer(s.mittenUntil) || !object(s.toys) || !object(s.stats) ||
      Object.entries(s.toys).some(([key,n])=>!catalog.recipes.some(r=>r.id===key) || !integer(n)) ||
      !achievements.validStats(s)) bad();
    if (s.toyExchangesUsed !== undefined && (!integer(s.toyExchangesUsed) || s.toyExchangesUsed > catalog.toyExchangeLimit)) bad();
    if ((s.presents !== undefined && !integer(s.presents)) ||
        (s.presentsEarned !== undefined && !integer(s.presentsEarned)) ||
        (s.presents || 0) > (s.presentsEarned || 0) ||
        (s.presentProgress !== undefined && (!integer(s.presentProgress) || s.presentProgress > 9))) bad();
    if (s.toySettlement !== undefined && !require("./settlement-notices").valid(s)) bad();
    if (s.completedAt !== undefined && (s.stage !== catalog.stages.length || !integer(s.completedAt))) bad();
    if (s.daily !== undefined) {
      if (!object(s.daily)) bad();
      const totals = {craft:0,tokens:0};
      for (const [day,scores] of Object.entries(s.daily)) {
        if (!/^(0|[1-9]\d{0,7})$/.test(day) || !object(scores)) bad();
        for (const [metric,n] of Object.entries(scores)) {
          if (!Object.hasOwn(totals,metric) || !integer(n) || !n) bad();
          totals[metric] += n;
          if (!integer(totals[metric]) || (metric === "craft" && totals.craft > (s.stats.craft || 0))) bad();
        }
      }
    }
  }
  const seen = new Set();
  for (const c of w.chests) {
    if (!object(c) || typeof c.id !== "string" || !c.id.startsWith("winter-") || seen.has(c.id) ||
        !Object.hasOwn(w.runs,c.runId) ||
        (c.source === undefined ? !Number.isInteger(c.stage) || c.stage<2 || c.stage>w.runs[c.runId].stage :
          c.source !== "snowTokens" || c.stage !== undefined) ||
        !integer(c.at) || typeof c.stored !== "boolean" || !integer(c.receivedAt) ||
        !integer(c.waitingSince) ||
        (!(c.expiresAt === null && c.waitingHours === undefined) && !treasury.validStorage(c)) ||
        (c.stored && c.expiresAt !== null) ||
        (c.reward !== undefined && !winterChests.validReward(c.reward)) ||
        (c.storedAt !== undefined && !integer(c.storedAt)) ||
        (c.storageOrder !== undefined && (!integer(c.storageOrder) || c.storageOrder<1))) bad();
    seen.add(c.id);
  }
}
module.exports = {runAt,view,enter,add,recordDaily,craft,queueWinterChest,upgrade,gift,collectFieldGifts,regalia,albumPictures,validate};
