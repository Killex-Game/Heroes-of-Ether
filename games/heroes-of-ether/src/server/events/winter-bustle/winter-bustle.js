"use strict";
const workshop = require("./workshop");
const achievements = require("./achievements");
const catalog = require("../../../../public/shared/winter-bustle");
const { BoosterError } = require("../../boosters/booster-catalog");
const treePresents = require("./tree-presents");
const activity = require("../../progression/activity-achievements");
const exchange = require("../../shop/booster-exchange");
const boostUntil = (p,runId) => p.winterBustle?.runs?.[runId]?.mittenUntil || 0;

function mutate(store,token,input,run,at,batch) {
  const {action,requestId,runId,toy,stage,selection=[],currency,quotedAmount,quotedRecipe} = input;
  if (typeof runId !== "string" || !runId || runId.length > 80)
    throw new BoosterError("Неизвестный запуск зимнего события.");
  if (action === "exchangeToys" || action === "buyWinterChest")
    return require("./toy-exchange").mutate(store,token,input,run,at,batch);
  if (!["craft","upgrade","mitten","openPresent","finishGuide"].includes(action))
    throw new BoosterError("Неизвестное действие зимнего события.");
  const recipe = action === "craft" && catalog.recipes.find(r=>r.id===toy);
  if ((action==="craft" && !recipe) || (action!=="craft" && toy!==undefined) ||
      (action==="upgrade" ? !Number.isInteger(stage) || stage<2 || stage>5 : stage!==undefined) ||
      !Array.isArray(selection) || (toy!=="snowman" && selection.length))
    throw new BoosterError("Проверь выбранную игрушку и стадию ёлки.");
  if (currency !== undefined && !recipe?.currencies?.includes(currency))
    throw new BoosterError("Выбери доступную валюту для этой игрушки.",400);
  if (quotedAmount !== undefined && (toy !== "gift" || quotedAmount !== recipe.amount))
    throw new BoosterError("Цена изменилась. Обнови мастерскую.",409);
  if (quotedRecipe !== undefined && (action !== "upgrade" || typeof quotedRecipe !== "string" || quotedRecipe.length > 256))
    throw new BoosterError("Проверь выбранный набор игрушек.");
  const items = exchange.selection(selection);
  if (action === "openPresent") return treePresents.open(store,token,input,run,at,batch);
  const operation = ["winter-bustle",action,runId,toy,stage,items];
  if (currency !== undefined && currency !== recipe.cost) operation.push(currency);
  if (quotedAmount !== undefined) operation.push(quotedAmount);
  if (quotedRecipe !== undefined) operation.push(quotedRecipe);
  const identity = JSON.stringify(operation);
  return store.transactProfile(token,requestId,identity,p => {
    if (run?.id !== runId) throw new BoosterError("Этот запуск события уже закончился.",409);
    if (action === "craft") {
      // Old receipts replay above. An open client still showing the old price must refresh.
      if (toy === "gift" && quotedAmount === undefined) throw new BoosterError("Цена изменилась. Обнови мастерскую.",409);
      return workshop.craft(p,run,toy,selection,at,currency);
    }
    if (action === "upgrade") {
      // A receipt still replays after a price change. Only stage 2 kept its original recipe.
      if ((stage > 2 || quotedRecipe !== undefined) && quotedRecipe !== JSON.stringify(catalog.stages[stage-1].requires))
        throw new BoosterError("Набор игрушек для улучшения изменился. Обнови страницу и проверь новый набор.",409);
      return workshop.upgrade(p,run,stage,at);
    }
    const state = workshop.enter(p,run);
    if (action === "finishGuide") {
      p.winterBustle.guideComplete = true;
      return;
    }
    if (state.mittenUntil>at) throw new BoosterError("Варежка ещё действует.",409);
    if (p.wallet.bucks<catalog.mittenCost) throw new BoosterError("Для варежки нужно 250 Эфира.",409);
    p.wallet.bucks -= catalog.mittenCost;
    activity.spend(p,"bucks",catalog.mittenCost,at);
    state.mittenUntil = at + catalog.mittenDuration;
    achievements.record(p,state,{mittens:1});
  },undefined,undefined,batch);
}
// The boss host records this entire settlement under the unique battle receipt.
function payout(p,runId,rank,battle,damage,collected=0,activeRunId=runId,creditedAt=battle.end,dailyResults,sourceRun) {
  if (!Number.isFinite(damage) || damage<0) throw Error("Некорректный урон босса.");
  const s = workshop.enter(p,{id:runId});
  const factor = s.mittenUntil>battle.end ? catalog.mittenFactor : 1;
  const base = require("../joker-and-magician/joker-rewards").rankedBase(damage,rank);
  const fieldTokens = damage>0 ? Math.min(3,collected) : 0;
  if (!Number.isSafeInteger(fieldTokens) || fieldTokens<0) throw Error("Некорректный сбор снежных жетонов.");
  const tokens = (base+fieldTokens)*factor;
  const won = !battle.timedOut && damage>0, boosters = won ? 10*factor : 0;
  workshop.add(s,"snowTokens",tokens);
  const presents = won ? factor : 0;
  if (won) {
    treePresents.grant(s,presents);
    workshop.add(p.inventory,"nut",boosters);
    workshop.add(p.inventory,"snowball",boosters);
  }
  if (damage>0 && activeRunId===runId) achievements.record(p,s,{battles:1,wins:Number(won),podium:Number(won && rank<=3),
    tokens,picks:fieldTokens,nuts:boosters,snowballs:boosters});
  const inRun = sourceRun ? sourceRun.id===runId && sourceRun.startsAt<=battle.end &&
    battle.end<Math.min(sourceRun.endsAt,sourceRun.stoppedAt ?? sourceRun.endsAt) : activeRunId===runId;
  if (tokens && inRun) {
    const rankings = require("../../rankings/event-leaderboards");
    const closed = at => dailyResults?.[rankings.resultKey(runId,rankings.dayAt(at),"arena")];
    if (!closed(battle.end)) workshop.recordDaily(s,"tokens",tokens,battle.end);
    else if (activeRunId===runId && !closed(creditedAt)) workshop.recordDaily(s,"tokens",tokens,creditedAt);
  }
  p.winterBustle.lastResult = {id:battle.id,runId,rank,damage,at:battle.end,timedOut:!!battle.timedOut,base,factor,
    fieldTokens,tokens,nuts:boosters,snowballs:boosters,presents};
}
module.exports = {...workshop, privateView:(p,run,host,at)=>workshop.view(p,run,host.store,at), mutate,payout,boostUntil};
