"use strict";
const workshop = require("./workshop");
const achievements = require("./achievements");
const catalog = require("../../../../public/shared/winter-bustle");
const { BoosterError } = require("../../boosters/booster-catalog");
const activity = require("../../progression/activity-achievements");
const exchange = require("../../shop/booster-exchange");
const boostUntil = (p,runId) => p.winterBustle?.runs?.[runId]?.mittenUntil || 0;

function mutate(store,token,input,run,at,batch) {
  const {action,requestId,runId,toy,stage,selection=[]} = input;
  if (!["craft","upgrade","mitten","openPresent"].includes(action) || typeof runId !== "string" || !runId || runId.length > 80)
    throw new BoosterError("Неизвестное действие зимнего события.");
  if ((action==="craft" && !catalog.recipes.some(r=>r.id===toy)) || (action!=="craft" && toy!==undefined) ||
      (action==="upgrade" ? !Number.isInteger(stage) || stage<2 || stage>5 : stage!==undefined) ||
      !Array.isArray(selection) || (toy!=="snowman" && selection.length))
    throw new BoosterError("Проверь выбранную игрушку и стадию ёлки.");
  const items = exchange.selection(selection);
  if (action === "openPresent") return require("./tree-presents").open(store,token,input,run,at,batch);
  const identity = JSON.stringify(["winter-bustle",action,runId,toy,stage,items]);
  return store.transactProfile(token,requestId,identity,p => {
    if (run?.id !== runId) throw new BoosterError("Этот запуск события уже закончился.",409);
    if (action === "craft") return workshop.craft(p,run,toy,selection,at);
    if (action === "upgrade") return workshop.upgrade(p,run,stage,at);
    const state = workshop.enter(p,run);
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
  if (boosters) {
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
    fieldTokens,tokens,nuts:boosters,snowballs:boosters};
}
module.exports = {...workshop, privateView:(p,run,host,at)=>workshop.view(p,run,host.store,at), mutate,payout,boostUntil};
