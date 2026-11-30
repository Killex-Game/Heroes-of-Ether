"use strict";
const { randomInt, randomUUID } = require("node:crypto");
const { BoosterError } = require("../boosters/booster-catalog");
const accounts = require("../accounts/account-benefits");
const bonuses = require("../progression/chest-bonuses");
const receipts = require("../profiles/operation-receipts");
const treasury = require("../progression/treasury-capacity");
const manifest = require("../../../config/event-manifests/joker-and-magician.json");
const art = "assets/events/joker/";
const HOUR = 3600000, CHEST = 50, BOOST = 250;
const CARD_ODDS = Object.freeze([["coins",30],["boosters",23],["crystals",20],["bucks",15],["vip",2],["empty",10]]);
const rewardBoosters=["axe","knuckles","mega_poison","harpoon","stone"];
function rollCard(int=randomInt){
  let ticket=int(100);
  for(const [kind,weight] of CARD_ODDS){
    if(ticket>=weight){ticket-=weight;continue;}
    if(kind==="boosters")return {kind,id:rewardBoosters[int(rewardBoosters.length)],amount:15+int(16)};
    if(kind==="coins")return {kind,amount:30+int(121)};
    if(kind==="crystals")return {kind,amount:10+int(21)};
    if(kind==="bucks")return {kind,amount:1+int(3)};
    return {kind,amount:kind==="vip"?HOUR:0};
  }
}
function grantCard(p,r,at){
  if(r.kind==="vip"){p.account ||= accounts.fresh();p.account.vipUntil=Math.max(at,p.account.vipUntil)+HOUR;}
  else if(r.kind==="boosters")p.inventory[r.id]=(p.inventory[r.id]||0)+r.amount;
  else if(r.kind!=="empty")p.wallet[r.kind]+=r.amount;
}
const emptyRun=()=>({wins:0,earned:0,gems:0,boostUntil:0});
function enter(p,id){
  p.joker ||= {runs:{},chests:[],packs:0};
  return p.joker.runs[id] ||= emptyRun();
}
function payout(p,runId,rank,battle,damage){
  const s=enter(p,runId), base=5+(damage>0?([3,2,1][rank-1]||0):0),factor=s.boostUntil>battle.end?3:1;
  const day=require("../rankings/event-leaderboards").dayAt(battle.end), gems=base*factor;
  s.dailyEarned ||= require("../rankings/event-leaderboards").jokerDays(p,runId,battle.runStartsAt);
  s.dailyEarned[day]=(s.dailyEarned[day]||0)+gems;
  s.wins++;s.gems+=gems;s.earned+=gems;p.joker.packs++;
  if(s.wins===100)s.medalAt=battle.end;
  p.joker.lastWin={id:battle.id,runId,gems,base,factor,rank,damage,at:battle.end};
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
  return {...run,pendingChest:j?.pendingChest?.id||null,ether:p.wallet.bucks,packs:j?.packs||0,deck:j?.deck?.id||null,
    lastPrize:j?.lastPrize||null,lastWin:j?.lastWin||null,medal:!!run.medalAt};
}
function rollChest(p,at){
  const choice=randomInt(100);
  const base=choice<35?{items:{magician_card:1+randomInt(3)}}:choice<65?{coins:400+randomInt(201)}:
    choice<85?{crystals:30+randomInt(21)}:{items:{[rewardBoosters[randomInt(rewardBoosters.length)]]:20+randomInt(11)}};
  return bonuses.scale(base,bonuses.multiplier(p,at));
}
function openChest(p,reward,store,at){
  for(const k of ["coins","crystals"])p.wallet[k]+=reward[k]||0;
  for(const [id,n] of Object.entries(reward.items||{}))p.inventory[id]=(p.inventory[id]||0)+n;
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
    }else reward=bonuses.preview(rollChest(player,at),player,store.rouletteConfig,at,store.events,"joker");
    signature=JSON.stringify([...identity,reward]);
  }
  const result=store.transactProfile(token,requestId,signature,p=>{
    if(action==="openChest"){
      const c=p.joker?.chests.find(x=>x.id===chestId);
      if(!c||c.expiresAt!=null&&c.expiresAt<=at)throw new BoosterError("Сундук недоступен.",409);
      openChest(p,reward,store,at);
      p.joker.chests=p.joker.chests.filter(x=>x.id!==chestId);return;
    }
    if(action==="claimPurchase"){
      const c=p.joker?.pendingChest;
      if(!c || c.id!==chestId)throw new BoosterError("Этот сундук уже получен.",409);
      if(mode==="open")openChest(p,reward,store,at);
      else if(mode==="store"){
        p.joker.chests.push({...c,stored:false,awaitingClaim:true,expiresAt:null});
        treasury.receive(p,c.id,at);
      }else throw new BoosterError("Выбери, как получить сундук.");
      delete p.joker.pendingChest;return;
    }
    if(action==="scratch"||action==="choose"||action==="dismiss"){
      const j=p.joker;
      if(action==="dismiss"){
        if(j?.lastPrize?.deck===deck)j.lastPrize.seen=true;
        return;
      }
      if(action==="scratch"){
        if(j?.deck)return;
        if(j?.lastPrize&&!j.lastPrize.seen)throw new BoosterError("Сначала посмотри открытые карты.",409);
        if(!j?.packs)throw new BoosterError("Скретч-наборы закончились.",409);
        j.packs--;j.deck={id:randomUUID(),cards:Array.from({length:3},()=>rollCard())};return;
      }
      if(!j?.deck || j.deck.id!==deck || !Number.isInteger(slot)||slot<0||slot>2)
        throw new BoosterError("Выбери одну из трёх карт.",409);
      const prize=j.deck.cards[slot];grantCard(p,prize,at);
      j.lastPrize={deck,slot,cards:j.deck.cards,seen:false,...prize};delete j.deck;return;
    }
    if(!runId)throw new BoosterError("Событие закончилось.",409);
    const s=enter(p,runId);
    if(action==="boost"){
      if(s.boostUntil>at)throw new BoosterError("Множитель уже действует.",409);
      if(p.wallet.bucks<BOOST)throw new BoosterError("Нужно 250 эфира.",409);
      p.wallet.bucks-=BOOST;s.boostUntil=at+3*HOUR;return;
    }
    if(action==="buyChest"){
      if(mode==="reserve" && p.joker.pendingChest)return;
      if(!["reserve","open","store"].includes(mode))throw new BoosterError("Выбери, как получить сундук.");
      if(s.gems<CHEST)throw new BoosterError("Нужно 50 драгоценных камней.",409);
      s.gems-=CHEST;
      if(mode==="reserve")p.joker.pendingChest={id:"joker-"+randomUUID(),runId,at};
      else if(mode==="open")openChest(p,reward,store,at);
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
module.exports={manifest,CARD_ODDS,rollCard,grantCard,payout,regalia,albumPictures,privateView,mutate,art};
