"use strict";
const { randomInt, randomUUID } = require("node:crypto");
const { BOOSTERS, BoosterError } = require("../../boosters/booster-catalog");
const achievements = require("./joker-achievements");
const accounts = require("../../accounts/account-benefits");
const bonuses = require("../../progression/chest-bonuses");
const receipts = require("../../profiles/operation-receipts");
const treasury = require("../../progression/treasury-capacity");
const manifest = require("../../../../config/event-manifests/joker-and-magician.json");
const art = "assets/events/joker/";
const HOUR = 3600000, CHEST = 50, BOOST = 250;
const CARD_ODDS = Object.freeze([["coins",35],["gems",3],["greatness",3],["boosters",27],["crystals",20],["vip",2],["empty",10]]);
const scratchTiers = [
  {tier:"common", min:20, max:50},
  {tier:"advanced", min:15, max:30},
  {tier:"rare", min:5, max:20},
].map(range => ({...range, items:[...BOOSTERS.values()].filter(item => item.ready && item.tier === range.tier)}));

// Two distinct bonuses per chest. Marginal inclusion probabilities in basis points.
const chestPool = [
  {id:"magician_card", chance:9890, min:1, max:3},
  {id:"common", chance:3869, min:20, max:30},
  {id:"advanced", chance:2937, min:20, max:30},
  {id:"rare", chance:2004, min:20, max:30},
  {id:"scratchPacks", chance:1150},
  {id:"vipMs", chance:150},
];
function chestBonuses(int) {
  const rows=chestPool.slice();
  for(let i=rows.length-1;i>0;i--){
    const j=int(i+1);
    [rows[i],rows[j]]=[rows[j],rows[i]];
  }
  // The intervals cover exactly 20,000 points. Both markers cannot hit the same row.
  const first=int(10000);
  let start=0;
  return rows.filter(row=>{
    const end=start+row.chance;
    const selected=(start<=first && first<end) || (start<=first+10000 && first+10000<end);
    start=end;
    return selected;
  });
}
function coinCard(int=randomInt){
  return {kind:"coins",amount:30+int(121)};
}
function rollCard(int=randomInt){
  let ticket=int(100);
  for(const [kind,weight] of CARD_ODDS){
    if(ticket>=weight){ticket-=weight;continue;}
    if(kind==="boosters"){
      const tier=scratchTiers[int(scratchTiers.length)];
      const item=tier.items[int(tier.items.length)];
      return {kind,id:item.id,amount:tier.min+int(tier.max-tier.min+1)};
    }
    if(kind==="coins")return coinCard(int);
    if(kind==="gems")return {kind,amount:3+int(3)};
    if(kind==="greatness")return {kind,amount:2+int(4)};
    if(kind==="crystals")return {kind,amount:10+int(21)};
    return {kind,amount:kind==="vip"?HOUR:0};
  }
}
function grantCard(p,r,at,runId){
  if(r.kind==="vip"){p.account ||= accounts.fresh();p.account.vipUntil=Math.max(at,p.account.vipUntil)+HOUR;}
  else if(r.kind==="boosters")p.inventory[r.id]=(p.inventory[r.id]||0)+r.amount;
  else if(r.kind==="greatness")p.greatness+=r.amount;
  else if(r.kind==="gems"){
    if(!runId) throw new BoosterError("Событие закончилось.",409);
    enter(p,runId).gems+=r.amount;
  }
  else if(r.kind==="coins" || r.kind==="crystals")p.wallet[r.kind]+=r.amount;
}
const emptyRun=()=>({wins:0,earned:0,gems:0,boostUntil:0});
// Legacy packs had no run key. Only associate them with an identifiable
// existing run, before the next run can be created on this profile.
function legacyScratchRun(j) {
  if (!j || !(j.packs || j.deck || j.lastPrize)) return null;
  const ids = Object.keys(j.runs);
  return ids.length === 1 ? ids[0] : null;
}
function scratchState(p,id) {
  if (!id) return null;
  const j = p.joker;
  return legacyScratchRun(j) === id ? j : j?.runs?.[id];
}
function packCount(p,run) {
  if (run?.manifest?.contentPack !== "joker-v1") return 0;
  const s = scratchState(p,run.id);
  return (s?.packs || 0) + Number(!!(s?.deck || (s?.lastPrize && !s.lastPrize.seen)));
}
function enter(p,id){
  p.joker ||= {runs:{},chests:[]};
  const j = p.joker;
  const previous = legacyScratchRun(j);
  for (const key of ["packs","deck","lastPrize"]) {
    if (previous && j[key] !== undefined) j.runs[previous][key] = j[key];
    delete j[key];
  }
  delete j.pendingGems;
  achievements.migrate(j);
  return p.joker.runs[id] ||= emptyRun();
}
function creditGems(p,runId,amount,at,runStart) {
  if (!amount) return;
  const run=enter(p,runId);
  const rankings=require("../../rankings/event-leaderboards");
  run.dailyEarned ||= rankings.jokerDays(p,runId,runStart);
  const day=rankings.dayAt(at);
  run.dailyEarned[day]=(run.dailyEarned[day] || 0)+amount;
  run.gems+=amount;
  run.earned+=amount;
}
function rankedBase(damage,rank){
  return damage>0 ? 5+([3,2,1][rank-1]||0) : 0;
}
function payout(p,runId,rank,battle,damage,collected=0,activeRunId=runId){
  const s=enter(p,runId);
  const base=rankedBase(damage,rank);
  const factor=s.boostUntil>battle.end?3:1;
  const fieldGems=damage>0 ? collected : 0;
  const gems=base*factor+fieldGems;
  if (activeRunId===runId) achievements.record(p,s,{joker_pursuit:1,joker_wins:Number(!battle.timedOut),
    joker_podium:Number(!battle.timedOut && damage>0 && rank>=1 && rank<=3),joker_gems:gems});
  creditGems(p,runId,gems,battle.end,battle.runStartsAt);
  const result={id:battle.id,runId,gems,base,factor,fieldGems,rank,damage,at:battle.end,timedOut:!!battle.timedOut};
  if (activeRunId === runId) s.packs = (s.packs || 0) + 1;
  p.joker.lastResult=result;
  if (!battle.timedOut) {
    if (++s.wins===100) s.medalAt=battle.end;
    p.joker.lastWin=result;
  }
}
function regalia(p){
  return Object.entries(p.joker?.runs||{}).filter(([,r])=>r.medalAt!=null).map(([runId,r])=>({
    id:"joker-tamer",runId,name:"Укротитель Джокера",image:art+"medal.webp",awardedAt:r.medalAt,description:"100 побед над Джокером."}));
}
function albumPictures(p){
  return [{id:"returned-jewels",name:"После последнего фокуса",image:art+"album-illustration.webp",target:100,
    progress:Math.min(100,Math.max(0,...Object.values(p.joker?.runs||{}).map(r=>r.wins)))}];
}
function privateView(p,id){
  const j=p.joker,run=j?.runs?.[id]||emptyRun();
  const scratch = scratchState(p,id);
  const last = scratch?.lastPrize;
  const lastPrize = last && {...last,cards:last.cards.map(card=>{
    const item=card.kind==="boosters" && BOOSTERS.get(card.id);
    return item ? {...card,name:item.name,icon:item.icon} : card;
  })};
  const lastWin = id && j?.lastWin?.runId === id ? j.lastWin : null;
  const lastResult = id && j?.lastResult?.runId === id ? j.lastResult : lastWin;
  return {wins:run.wins,earned:run.earned,gems:run.gems,boostUntil:run.boostUntil,boostHours:1,
    pendingChest:j?.pendingChest?.id||null,ether:p.wallet.bucks,packs:scratch?.packs||0,deck:scratch?.deck?.id||null,
    lastPrize:lastPrize||null,lastWin,lastResult,medal:!!run.medalAt};
}
function rollChest(p,at,int=randomInt){
  const base={items:{},coins:50+int(51),crystals:15+int(26),greatness:3};
  for(const row of chestBonuses(int)){
    if(row.id==="vipMs")base.vipMs=HOUR;
    else if(row.id==="scratchPacks")base.scratchPacks=1;
    else {
      const tier=scratchTiers.find(t=>t.tier===row.id);
      const id=tier ? tier.items[int(tier.items.length)].id : row.id;
      base.items[id]=row.min+int(row.max-row.min+1);
    }
  }
  return bonuses.scale(base,bonuses.multiplier(p,at),bonuses.greatnessMultiplier(p,at));
}
function openChest(p,reward,store,at,sourceRunId,activeRunId){
  for(const k of ["coins","crystals"])p.wallet[k]+=reward[k]||0;
  for(const [id,n] of Object.entries(reward.items||{}))p.inventory[id]=(p.inventory[id]||0)+n;
  if (activeRunId && activeRunId===sourceRunId) achievements.record(p,enter(p,activeRunId),{joker_chests:1});
  p.greatness+=reward.greatness||0;
  if(reward.scratchPacks && activeRunId && activeRunId===sourceRunId) {
    const s = enter(p,activeRunId);
    s.packs = (s.packs || 0) + reward.scratchPacks;
  }
  if(reward.vipMs){
    p.account ||= accounts.fresh();
    p.account.vipUntil=Math.max(at,p.account.vipUntil||0)+reward.vipMs;
  }
  p.joker.lastChest=reward;
  bonuses.opened(p,store.rouletteConfig,at,store.events,"joker");
}
function mutate(store,token,input,runId,at,batch){
  const {action,requestId,deck,slot,chestId,mode}=input;
  const opening=action==="openChest" || (action==="buyChest" || action==="claimPurchase") && mode==="open";
  const identity=["joker",action,action==="openChest"||action==="claimPurchase"?null:runId,deck,slot,chestId,mode];
  let reward,signature=JSON.stringify(identity);
  if(opening){
    const player=store.find(token,batch?.next);
    const recorded=receipts.read(player,requestId);
    if(recorded!==receipts.MISSING){
      const saved=JSON.parse(recorded);
      if(!Array.isArray(saved)||JSON.stringify(saved.slice(0,identity.length))!==signature||!saved[identity.length])
        throw new BoosterError("Этот номер уже использован.",409);
      reward=saved[identity.length];
    }else {
      reward=bonuses.preview(rollChest(player,at),player,store.rouletteConfig,at,store.events,"joker");
      const source = action === "openChest" ? player.joker?.chests.find(c=>c.id===chestId)?.runId :
        action === "claimPurchase" ? player.joker?.pendingChest?.runId : runId;
      if (!runId || source !== runId) delete reward.scratchPacks;
    }
    signature=JSON.stringify([...identity,reward]);
  }
  const result=store.transactProfile(token,requestId,signature,p=>{
    if(action==="openChest"){
      const c=p.joker?.chests.find(x=>x.id===chestId);
      if(!c||c.expiresAt!=null&&c.expiresAt<=at)throw new BoosterError("Сундук недоступен.",409);
      openChest(p,reward,store,at,c.runId,runId);
      p.joker.chests=p.joker.chests.filter(x=>x.id!==chestId);return;
    }
    if(action==="claimPurchase"){
      const c=p.joker?.pendingChest;
      if(!c || c.id!==chestId)throw new BoosterError("Этот сундук уже получен.",409);
      if(mode==="open")openChest(p,reward,store,at,c.runId,runId);
      else if(mode==="store"){
        p.joker.chests.push({...c,stored:false,awaitingClaim:true,expiresAt:null});
        treasury.receive(p,c.id,at);
      }else throw new BoosterError("Выбери, как получить сундук.");
      delete p.joker.pendingChest;return;
    }
    if(action==="scratch"||action==="choose"||action==="dismiss"){
      if (!runId || (input.runId !== undefined && input.runId !== runId))
        throw new BoosterError("Этот запуск события уже закончился.",409);
      const j=enter(p,runId);
      if(action==="dismiss"){
        if(j?.lastPrize?.deck===deck)j.lastPrize.seen=true;
        return;
      }
      if(action==="scratch"){
        if(j?.deck)return;
        if(j?.lastPrize&&!j.lastPrize.seen)throw new BoosterError("Сначала посмотри открытые карты.",409);
        if(!j?.packs)throw new BoosterError("Скретч-наборы закончились.",409);
        if (runId) achievements.record(p,enter(p,runId),{joker_scratch:1});
        j.packs--;j.deck={id:randomUUID(),cards:Array.from({length:3},()=>rollCard())};return;
      }
      if(!j?.deck || j.deck.id!==deck || !Number.isInteger(slot)||slot<0||slot>2)
        throw new BoosterError("Выбери одну из трёх карт.",409);
      // Unrevealed decks from older saves can still contain ether. Convert those
      // cards before recording the choice so all three revealed faces agree.
      for (let i=0;i<j.deck.cards.length;i++) {
        if (j.deck.cards[i].kind==="bucks") j.deck.cards[i]=coinCard();
      }
      const prize=j.deck.cards[slot];grantCard(p,prize,at,runId);
      j.lastPrize={deck,slot,cards:j.deck.cards,seen:false,...prize};delete j.deck;return;
    }
    if(!runId)throw new BoosterError("Событие закончилось.",409);
    const s=enter(p,runId);
    if(action==="boost"){
      if(s.boostUntil>at)throw new BoosterError("Множитель уже действует.",409);
      if(p.wallet.bucks<BOOST)throw new BoosterError("Нужно 250 эфира.",409);
      p.wallet.bucks-=BOOST;s.boostUntil=at+HOUR;
      achievements.record(p,s,{joker_multiplier:1});return;
    }
    if(action==="buyChest"){
      if(mode==="reserve" && p.joker.pendingChest)return;
      if(!["reserve","open","store"].includes(mode))throw new BoosterError("Выбери, как получить сундук.");
      const available=s.gems;
      if(available<CHEST)throw new BoosterError("Нужно 50 драгоценных камней.",409);
      s.gems=available-CHEST;
      if(mode==="reserve")p.joker.pendingChest={id:"joker-"+randomUUID(),runId,at};
      else if(mode==="open")openChest(p,reward,store,at,runId,runId);
      else {
        const c={id:"joker-"+randomUUID(),runId,at,stored:false,awaitingClaim:true,expiresAt:null};
        p.joker.chests.push(c);treasury.receive(p,c.id,at);
      }
      return;
    }
    throw new BoosterError("Неизвестное действие события.");
  },undefined,undefined,batch);
  return opening?{...result,lastChest:reward}:result;
}
module.exports={enter,scratchState,packCount,manifest,CARD_ODDS,chestPool,chestBonuses,rollChest,rollCard,grantCard,creditGems,rankedBase,payout,regalia,albumPictures,privateView,mutate,art};
