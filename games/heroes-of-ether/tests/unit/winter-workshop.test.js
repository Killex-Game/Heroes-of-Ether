"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const path = require("node:path");
const {temporary} = require("../temp");
const {ProfileStore,arenaCastDraft} = require("../../src/server/profiles/profile-store");
const {EventManager} = require("../../src/server/events/event-manager");
const winter = require("../../src/server/events/winter-bustle/winter-bustle");
const achievements = require("../../src/server/events/winter-bustle/achievements");
const rules = require("../../public/shared/winter-bustle");
const treasury = require("../../src/server/progression/treasury-capacity");
const clan = require("../../src/server/clans/clan-chest-rewards");
const album = require("../../src/server/events/event-album");
const at = Date.UTC(2026,11,3,11), HOUR = 3600000;
const manifest = require("../../config/event-manifests/winter-bustle.json");
function fixture(filePath) {
  const events = new EventManager({now:()=>at});
  const run = {id:randomUUID(),manifest,startsAt:at-1,endsAt:at+360*HOUR,stoppedAt:null};
  events.data.runs.push(run);
  const store = new ProfileStore({filePath,now:()=>at});
  store.events = events;
  const {token} = store.open(), p=()=>store.find(token);
  const input = (action,extra={})=>({action,runId:run.id,requestId:randomUUID(),
    ...(action === "upgrade" && {quotedRecipe:JSON.stringify(rules.stages[extra.stage-1].requires)}),...extra});
  const apply = req=>winter.mutate(store,token,req,run,at);
  return {events,run,store,token,p,input,apply};
}
test("the winter profile and installed event pack expose 25 achievements and 101 paid degrees",()=>{
  const f=fixture();
  const thresholds={
    make_ball:[5,10,15,30,50], make_snowman:[5,10,15,30,50],
    make_gift:[5,10,15,20,30], make_berry:[5,10,15,20,30],
    make_cane:[1,5,10,15,20], make_snowflake:[1,2,5,10,15], make_star:[1,2,3,4,5],
    craft:[5,15,30,60,120], natural:[1000,5000,10000,25000,50000],
    boosters:[1000,3000,5000,10000,20000], gifts:[5,10,15,30,50],
    stage_2:[1], stage_3:[1], stage_4:[1], stage_5:[1],
    battles:[1,3,6,10,20], wins:[1,3,6,10,20], podium:[1,2,4,8,15],
    tokens:[100,300,600,1200,2500], picks:[3,10,30,50,100],
    nuts:[100,300,600,1200,2500], snowballs:[100,300,600,1200,2500], mittens:[1,1,1,1,1],
    spouse_gifts:[1], spouse_levels:[1],
  };
  const catalogue=require("../../src/server/events/event-packs").packs["winter-bustle-v1"].achievements;
  const profileRows=f.store.view(f.p()).progress.achievements.filter(row=>row.id.startsWith("winter_"));
  assert.deepEqual(catalogue.filter(row => row.id.startsWith("lucky_")), require("../../src/server/events/lucky-week/lucky-week").achievements);
  for (const rows of [profileRows,catalogue.filter(row => row.id.startsWith("winter_"))]) {
    assert.deepEqual(Object.fromEntries(rows.map(row=>[row.key,row.thresholds])),thresholds);
    assert.equal(rows.reduce((sum,row)=>sum+row.thresholds.length,0),101);
    for (const row of rows)
      assert.deepEqual(row.rewards,row.key.startsWith("stage_")?[250]:[25,50,75,150,300].slice(0,row.thresholds.length));
  }
  assert(profileRows.every(row=>row.claimed===0 && row.value===0 && row.eventRunId===f.run.id));
});

test("old winter degrees retain their paid places and remainder through retries, restart and a fresh run",t=>{
  const file=path.join(temporary(t,"winter-achievement-upgrade"),"profiles.json");
  const f=fixture(file);
  const legacy={stage:2,toys:{...rules.stages[2].requires},snowTokens:0,mittenUntil:0,
    stats:{craft:300,boosters:100000,make_snowman:5,mittens:5,hang_ball:10,stage_2:1}};
  f.store.transactProfile(f.token,randomUUID(),"legacy-winter-wallet",p=>{
    p.wallet.bucks=500;
    p.inventory.freeze=1400;
    p.greatness=5000;
    p.winterBustle={runs:{[f.run.id]:structuredClone(legacy),"old-season":structuredClone(legacy)},chests:[]};
  });
  const oldArchive=structuredClone(f.p().winterBustle.runs["old-season"]);
  const row=(store,key)=>store.view(store.find(f.token)).progress.achievements.find(a=>a.id==="winter_"+key);
  const progress=(store,key)=>{const a=row(store,key);return [a.claimed,a.value];};
  const before=structuredClone(f.p());
  assert.deepEqual(progress(f.store,"make_snowman"),[2,1]);
  assert.equal(row(f.store,"mittens").claimed,3);
  assert.equal(row(f.store,"stage_2").claimed,1);
  assert.equal(row(f.store,"hang_ball"),undefined);
  assert.deepEqual(f.p(),before,"reading old progress must leave the saved economy alone");
  const large=f.input("craft",{toy:"snowman",selection:[{id:"freeze",count:1300}]});
  const failed=t.mock.method(f.store,"save",()=>{throw Error("legacy migration write failed");});
  assert.throws(()=>f.apply(large),/write failed/);
  failed.mock.restore();
  assert.deepEqual(f.p(),before);
  f.apply(large);
  assert.equal(f.p().greatness,before.greatness);
  assert.deepEqual(progress(f.store,"make_snowman"),[2,14]);
  assert.equal(row(f.store,"mittens").claimed,3,"craft never pays a newly affordable mitten degree");

  const restored=new ProfileStore({filePath:file,now:()=>at});
  restored.events=f.events;
  const p=()=>restored.find(f.token);
  const apply=input=>winter.mutate(restored,f.token,input,f.run,at);
  assert.equal(apply(large).replay,true);
  assert.deepEqual(progress(restored,"make_snowman"),[2,14]);
  const last=f.input("craft",{toy:"snowman",selection:[{id:"freeze",count:100}]});
  apply(last);
  assert.equal(p().greatness,before.greatness+75);
  assert.deepEqual(progress(restored,"make_snowman"),[3,0]);
  const mitten=f.input("mitten");
  apply(mitten);
  assert.equal(row(restored,"mittens").claimed,5);
  assert.equal(p().greatness,before.greatness+75+150+300);
  const upgrade=f.input("upgrade",{stage:3});
  apply(upgrade);
  assert.equal(p().greatness,before.greatness+75+150+300+250);
  assert.equal(row(restored,"stage_3").claimed,1);
  assert.equal(p().winterBustle.chests.length,3);
  assert.deepEqual(p().winterBustle.runs["old-season"],oldArchive);
  const paid=structuredClone(p());
  const reopened=new ProfileStore({filePath:file,now:()=>at});
  reopened.events=f.events;
  for(const request of [last,mitten,upgrade])
    assert.equal(winter.mutate(reopened,f.token,request,null,at).replay,true);
  assert.deepEqual(reopened.find(f.token),paid);
  const next={...f.run,id:"winter-next"};
  const newSeason=achievements.view(reopened.find(f.token),next);
  assert(newSeason.every(a=>a.claimed===0 && a.value===0));
  assert.equal(reopened.find(f.token).greatness,paid.greatness);
});
test("batch snowmen charge exactly the chosen materials, count each toy, and replay after reopening the store",t=>{
  const file=path.join(temporary(t,"winter-batch"),"profiles.json");
  const f=fixture(file);
  Object.assign(f.p().inventory,{freeze:420,alchemy_strength:8});
  const request = f.input("craft",{toy:"snowman",selection:[{id:"freeze",count:420},{id:"alchemy_strength",count:8}]});
  const before = structuredClone(f.p());
  for (const selection of [[],[{id:"freeze",count:410}],[{id:"freeze",count:500}],
    [{id:"freeze",count:300},{id:"freeze",count:100}],[{id:"freeze",count:-100}],
    [{id:"alchemy_strength",count:Number.MAX_SAFE_INTEGER}]]) {
    assert.throws(()=>f.apply({...request,selection}));
    assert.deepEqual(f.p(),before);
  }
  const save = t.mock.method(f.store,"save",()=>{throw Error("disk full");});
  assert.throws(()=>f.apply(request),/disk full/);
  assert.deepEqual(f.p(),before);
  save.mock.restore();
  f.apply(request);
  const result=f.p().winterBustle.runs[f.run.id], totalGreatness=f.p().greatness;
  assert.equal(f.p().inventory.freeze,0);
  assert.equal(f.p().inventory.alchemy_strength,0);
  assert.equal(result.toys.snowman,5);
  assert.deepEqual(result.stats,{craft:5,make_snowman:5,boosters:500});
  const restored=new ProfileStore({filePath:file,now:()=>at});
  assert(winter.mutate(restored,f.token,{...request,selection:request.selection.slice().reverse()},null,at).replay);
  assert.throws(()=>winter.mutate(restored,f.token,{...request,selection:[{id:"freeze",count:100}]},f.run,at),/другой операции/);
  assert.deepEqual(restored.find(f.token).winterBustle.runs[f.run.id],result);
  assert.equal(restored.find(f.token).greatness,totalGreatness);
});
test("recipes debit shared generator, exchange inventory, coins and tokens exactly once; title floor is inclusive",()=>{
  const f=fixture(), w=()=>f.p().winterBustle.runs[f.run.id];
  require("../../src/server/events/ether-alchemy/ether-alchemy").creditNatural(f.p(),200);
  Object.assign(f.p().inventory,{freeze:40,alchemy_strength:6});
  f.p().quickSlots=["freeze"];
  f.p().wallet.coins=499;
  const ball=f.input("craft",{toy:"ball"});
  f.apply(ball); assert(f.apply(ball).replay);
  f.apply(f.input("craft",{toy:"berry"})); assert.equal(f.p().alchemy.natural,0);
  assert.throws(()=>f.apply(f.input("craft",{toy:"ball"})),/природного/);
  for (const selection of [[{id:"freeze",count:40},{id:"alchemy_strength",count:5}],
    [{id:"freeze",count:40},{id:"freeze",count:60}],[{id:"freeze",count:100}]]) {
    const before=structuredClone(f.p());
    assert.throws(()=>f.apply(f.input("craft",{toy:"snowman",selection})));assert.deepEqual(f.p(),before);
  }
  f.apply(f.input("craft",{toy:"snowman",selection:[{id:"freeze",count:40},{id:"alchemy_strength",count:6}]}));
  assert.equal(f.p().inventory.freeze,0);assert.equal(f.p().inventory.alchemy_strength,0);assert.equal(f.p().quickSlots[0],null);
  const gift=f.input("craft",{toy:"gift",quotedAmount:500});
  assert.throws(()=>f.apply(gift),/монет/);
  f.p().wallet.coins=500;
  assert.throws(()=>f.apply(f.input("craft",{toy:"gift"})),/цен/i);
  assert.throws(()=>f.apply({...gift,quotedAmount:50}),/цен/i);
  f.apply(gift); assert(f.apply(gift).replay); assert.equal(f.p().wallet.coins,0);
  w().snowTokens=150;
  for (const toy of ["cane","snowflake"]) f.apply(f.input("craft",{toy}));
  assert.equal(w().snowTokens,0);
  f.p().greatness=104;
  require("../../src/server/progression/title-chest-rewards").awardTitles(f.p(),at);
  assert.equal(f.p().honors.claimed,1);
  assert.throws(()=>f.apply(f.input("craft",{toy:"star"})),/титула/);
  f.p().greatness=105;
  const old=f.p().greatness;
  f.apply(f.input("craft",{toy:"star"}));
  assert.equal(f.p().greatness,old-5+25);
  assert.deepEqual(w().toys,Object.fromEntries(rules.recipes.map(t=>[t.id,1])));
  assert.equal(achievements.view(f.p(),f.run).length,25);
  assert(achievements.view(f.p(),{id:"next"}).every(d=>d.claimed===0 && d.value===0));
});
test("candy cane uses only the chosen wallet, and a retry belongs to that payment choice",()=>{
  const f=fixture(), state=()=>f.p().winterBustle.runs[f.run.id];
  f.p().wallet.crystals=49;
  winter.enter(f.p(),f.run).snowTokens=50;
  const purchase=f.input("craft",{toy:"cane",currency:"crystals"});
  const before=structuredClone(f.p());
  assert.throws(()=>f.apply(purchase),/кристаллов/);
  for (const currency of ["coins","",null,["crystals"]])
    assert.throws(()=>f.apply({...purchase,currency}));
  assert.throws(()=>f.apply({...purchase,toy:"snowflake"}));
  assert.deepEqual(f.p(),before);
  f.p().wallet.crystals=50;
  f.apply(purchase);
  assert(f.apply(purchase).replay);
  assert.throws(()=>f.apply({...purchase,currency:"snowTokens"}),/другой операции/);
  assert.equal(winter.view(f.p(),f.run).crystals,0);
  assert.equal(state().snowTokens,50);
  const oldClient=f.input("craft",{toy:"cane"});
  f.apply(oldClient);
  assert(f.apply({...oldClient,currency:"snowTokens"}).replay);
  assert.equal(state().toys.cane,2);
  assert.equal(state().snowTokens,0);
  assert.equal(state().stats.craft,2);
});
test("a paid gift at the previous price can still replay its original receipt",()=>{
  const f=fixture(), request=f.input("craft",{toy:"gift"});
  const identity=JSON.stringify(["winter-bustle","craft",f.run.id,"gift",null,[]]);
  f.store.transactProfile(f.token,request.requestId,identity,p=>{winter.enter(p,f.run).toys.gift=1;});
  const before=structuredClone(f.p());
  assert(f.apply(request).replay);
  assert.deepEqual(f.p(),before);
});
test("every tree upgrade requires its last snowflake before any toys are spent", () => {
  for (const stage of rules.stages.slice(1)) {
    const f = fixture();
    const state = winter.enter(f.p(), f.run);
    state.stage = stage.stage - 1;
    Object.assign(state.toys, stage.requires);
    state.toys.snowflake--;
    const before = structuredClone(f.p());
    assert.throws(() => f.apply(f.input("upgrade", {stage: stage.stage})), /не хватает игрушек/);
    assert.deepEqual(f.p(), before);
    state.toys.snowflake++;
    f.apply(f.input("upgrade", {stage: stage.stage}));
    assert.equal(winter.enter(f.p(), f.run).toys.snowflake, 0);
  }
});
test("four upgrades each issue three queued chests with a deadline and one permanent album image, including disk replay",t=>{
  const file=path.join(temporary(t,"winter-progress"),"profiles.json");
  const f=fixture(file);
  for (let i=0;i<7;i++) treasury.receive(f.p(),clan.grant(f.p(),"low",at).id,at);
  const stages=rules.stages.slice(1);
  assert.deepEqual(stages.map(stage=>stage.requires),[
    {ball:10,snowman:10,gift:10,snowflake:5},
    {ball:30,snowman:30,gift:30,berry:20,snowflake:10},
    {ball:40,snowman:40,gift:50,berry:40,cane:20,snowflake:15},
    {ball:50,snowman:50,gift:100,berry:75,cane:30,snowflake:30,star:10},
  ]);
  const s=winter.enter(f.p(),f.run);
  for(const stage of stages)for(const [id,n] of Object.entries(stage.requires))s.toys[id]=(s.toys[id] || 0)+n;
  for(const stage of stages){
    const request=f.input("upgrade",{stage:stage.stage});
    const response=f.apply(request);
    assert.equal(response.profile.winterBustle.stage,stage.stage);
    assert.equal(response.profile.winterBustle.chests.length,(stage.stage-1)*3);
    assert(f.apply(request).replay);
    assert.throws(()=>f.apply(f.input("upgrade",{stage:stage.stage})),/стадию/);
    assert.equal(winter.albumPictures(f.p()).filter(p=>p.progress>=p.target).length,stage.stage-1);
  }
  assert(f.p().winterBustle.chests.every(c=>!c.stored && c.expiresAt===at+3*HOUR));
  assert.equal(treasury.needsFill(f.p(),at+3*HOUR-1),false);
  assert.equal(treasury.needsFill(f.p(),at+3*HOUR),true);
  const archive=f.p().winterBustle;
  const cast=arenaCastDraft(f.p());
  assert.equal(cast.winterBustle,archive);
  cast.clanChests.items.shift();treasury.fill(cast,at+3*HOUR-1);
  assert(cast.winterBustle.chests.some(c=>c.stored));assert(archive.chests.every(c=>!c.stored));
  treasury.fill(cast,at+3*HOUR);
  assert.equal(cast.winterBustle.chests.length,1);assert.equal(cast.winterBustle.chests[0].expiresAt,null);
  const claim={eventId:"winter-bustle",requestId:randomUUID()},before=f.p().wallet.bucks;
  album.claim(f.store,f.token,claim); assert(album.claim(f.store,f.token,claim).replay);
  assert.equal(f.p().wallet.bucks,before+200);
  const restored=new ProfileStore({filePath:file,now:()=>at});
  assert.deepEqual(restored.find(f.token).winterBustle,archive);
  const closed=restored.view(restored.find(f.token));
  assert.equal(closed.winterBustle.active,false);assert.equal(closed.winterBustle.chests.length,12);
  assert.equal(closed.eventAlbum.find(s=>s.id==="winter-bustle").available,0);
});
test("winter chest grants both booster tiers and the four currencies at both endpoints for every status",()=>{
  const {draw,validReward}=require("../../src/server/events/winter-bustle/winter-chests");
  const {BOOSTERS}=require("../../src/server/boosters/booster-catalog");
  for (const vip of [false,true]) for (const premium of [false,true]) {
    const f=fixture(),p=f.p(), factor=vip?2:1, greatness=premium?10:5;
    p.account={...require("../../src/server/accounts/account-benefits").fresh(),
      vipUntil:vip?at+HOUR:0,premiumUntil:premium?at+HOUR:0};
    for (const max of [false,true]) {
      const r=draw(p,at,n=>max?n-1:0);
      assert(validReward(r));
      const counts={clan:0,rare:0};
      for (const [id,count] of Object.entries(r.items)) counts[BOOSTERS.get(id).tier]+=count;
      assert.deepEqual(counts,{clan:(max?10:5)*factor,rare:(max?50:30)*factor});
      assert.equal(r.coins,(max?50:30)*factor);assert.equal(r.crystals,(max?10:5)*factor);
      assert.equal(r.bucks,factor);assert.equal(r.greatness,greatness);
      assert(!validReward({...r,items:{...r.items,freeze:1}}));
    }
  }
});
test("formerly endless winter queue gets one full waiting period; status changes reuse the waiting origin and caches honor expiry",()=>{
  const f=fixture(),p=f.p(),later=at+9*HOUR;
  p.account={...require("../../src/server/accounts/account-benefits").fresh(),vipUntil:later+50*HOUR,premiumUntil:later+50*HOUR};
  for(let i=0;i<12;i++) treasury.receive(p,clan.grant(p,"low",at).id,at);
  const s=winter.enter(p,f.run);s.stage=2;
  const chest={id:"winter-"+randomUUID(),runId:f.run.id,stage:2,at,receivedAt:at,stored:false,waitingSince:at,expiresAt:null};
  p.winterBustle.chests.push(chest);winter.validate(p);
  treasury.fill(p,later);
  assert.equal(p.winterBustle.chests[0].waitingSince,later);
  assert.equal(p.winterBustle.chests[0].expiresAt,later+48*HOUR);
  p.account.vipUntil=0;treasury.fill(p,later+HOUR);
  assert.equal(p.winterBustle.chests[0].expiresAt,later+24*HOUR);
  p.account.premiumUntil=0;treasury.fill(p,later+2*HOUR);
  const until=later+3*HOUR;
  assert.equal(p.winterBustle.chests[0].expiresAt,until);
  const {SettlementCache}=require("../../src/server/profiles/settlement-cache");
  const cache=new SettlementCache(),clean={...p,winterBustle:{...p.winterBustle,chests:[]}};
  assert.equal(cache.chestExpiryDue(clean,later+2*HOUR,treasury.needsFill),false);
  assert.equal(cache.chestExpiryDue(p,later+2*HOUR,treasury.needsFill),false);
  assert.equal(cache.chestExpiryDue(p,until-1,treasury.needsFill),false);
  assert.equal(cache.chestExpiryDue(p,until,treasury.needsFill),true);
  treasury.fill(p,until);assert.equal(p.winterBustle.chests.length,0);
});
test("winter chest preview survives restart and status expiry; claiming after the event credits the saved contents once",t=>{
  const file=path.join(temporary(t,"winter-chest"),"profiles.json"), f=fixture(file);
  f.p().account={...require("../../src/server/accounts/account-benefits").fresh(),vipUntil:at+HOUR,premiumUntil:at+HOUR};
  Object.assign(winter.enter(f.p(),f.run).toys,rules.stages[1].requires);
  f.apply(f.input("upgrade",{stage:2}));
  const id=f.p().winterBustle.chests[0].id;
  assert.throws(()=>f.store.openChest(f.token,id,randomUUID()),/Сначала/);
  const prep=randomUUID(),identity=f.store.prepareChest(f.token,id,prep);
  assert(identity.profile.winterBustle.chests[0].reward.winterGifts);
  assert(f.store.prepareChest(f.token,id,prep).replay);
  const old=structuredClone(f.p().winterBustle.chests[0].reward);
  const store=new ProfileStore({filePath:file,now:()=>at+362*HOUR});
  const current=()=>store.find(f.token);
  const second=store.prepareChest(f.token,id,randomUUID());
  assert.deepEqual(current().winterBustle.chests[0].reward,old);
  assert.equal(second.profile.winterBustle.chests[0].reward.winterGifts,undefined);
  const request=randomUUID(),originalGreatness=current().greatness, inventory={...current().inventory},balance={...current().wallet};
  const failWrite=t.mock.method(store,"save",()=>{throw Error("disk full");});
  assert.throws(()=>store.openChest(f.token,id,request),/disk full/);
  assert.deepEqual(current().wallet,balance);
  assert(current().winterBustle.chests.find(c=>c.id===id));failWrite.mock.restore();
  store.openChest(f.token,id,request);
  assert.equal(current().greatness,originalGreatness+old.greatness);
  for (const [k,v] of Object.entries(balance)) assert.equal(current().wallet[k],v+old[k]);
  for (const [k,v] of Object.entries(old.items)) assert.equal(current().inventory[k],(inventory[k] || 0)+v);
  assert.equal(current().winterBustle.chests.some(c=>c.id===id),false);
  const final=new ProfileStore({filePath:file,now:()=>at+362*HOUR});
  assert(final.openChest(f.token,id,request).replay);
  assert.deepEqual(final.find(f.token).inventory,current().inventory);
  assert.throws(()=>final.openChest(f.token,id,randomUUID()),/недоступен/);
});
test("winter chest grants one event gift or one active Lite ticket in the appropriate event, including with both statuses",()=>{
  const f=fixture(),p=f.p();
  p.account={...require("../../src/server/accounts/account-benefits").fresh(),vipUntil:at+HOUR,premiumUntil:at+HOUR};
  Object.assign(winter.enter(p,f.run).toys,rules.stages[1].requires);
  f.apply(f.input("upgrade",{stage:2}));
  const [first,second]=f.p().winterBustle.chests.map(c=>c.id);
  f.store.prepareChest(f.token,first,randomUUID());
  const firstRequest=randomUUID();
  f.store.openChest(f.token,first,firstRequest);f.store.openChest(f.token,first,firstRequest);
  assert.equal(f.p().winterBustle.runs[f.run.id].toys.gift,1);
  const next={...f.run,id:randomUUID(),manifest:require("../../config/event-manifests/lucky-week.json")};
  f.events.data={...f.events.data,runs:[{...f.run,stoppedAt:at},next]};
  require("../../src/server/accounts/lite-account").activate(f.p(),f.store.rouletteConfig,at,next.id);
  const tickets=f.p().roulette.tickets;
  const cakesBeforeClose=f.p().inventory.cake || 0;
  const preview=f.store.prepareChest(f.token,second,randomUUID()).profile.winterBustle.chests.find(c=>c.id===second).reward;
  assert.equal(preview.tickets,1);assert.equal(preview.winterGifts,undefined);
  const secondRequest=randomUUID();
  f.store.openChest(f.token,second,secondRequest);f.store.openChest(f.token,second,secondRequest);
  assert.equal(f.p().roulette.tickets,tickets+1);
  assert.equal(f.p().winterBustle.runs[f.run.id].toys.gift,undefined);
  assert.equal(f.p().winterBustle.runs[f.run.id].toySettlement.toys,1);
  assert.equal(f.p().inventory.cake,cakesBeforeClose+1+(preview.items.cake || 0));
});
test("each real title/secret chest gives one gift only at opening, regardless of VIP/Premium; new launches start clean",()=>{
  const f=fixture(), p=f.p;
  const accounts=require("../../src/server/accounts/account-benefits");
  p().account={...accounts.fresh(),vipUntil:at+HOUR,premiumUntil:at+HOUR};
  p().greatness=100;
  require("../../src/server/progression/title-chest-rewards").awardTitles(p(),at);
  const prepare=f.store.prepareChest(f.token,"novice",randomUUID());
  assert.equal(prepare.profile.honors.pending.winterGifts,1);
  assert.equal(p().winterBustle,undefined);
  const request=randomUUID();f.store.openChest(f.token,"novice",request);f.store.openChest(f.token,"novice",request);
  assert.equal(p().winterBustle.runs[f.run.id].toys.gift,1);
  require("../../src/server/progression/exchange-achievements").record(p(),false);
  const id=clan.grant(p(),"secret",at).id;
  const cmd=action=>({action,chestId:id,requestId:randomUUID()});
  const preview=f.store.clanChestAction(f.token,cmd("prepare")).profile;
  assert.equal(preview.clanChests.items.find(c=>c.id===id).reward.winterGifts,1);
  const open=cmd("open");
  f.store.clanChestAction(f.token,open);f.store.clanChestAction(f.token,open);
  assert.equal(p().winterBustle.runs[f.run.id].toys.gift,2);
  const after=p().greatness;
  winter.gift(p(),f.events,f.run.endsAt);
  assert.equal(p().winterBustle.runs[f.run.id].toys.gift,2);assert.equal(p().greatness,after);
  assert.equal(winter.view(p(),{id:"new"}).toys.gift,0);
});
test("mitten triples ranked plus capped field tokens and both victory boosters; timeout and zero damage have distinct results",()=>{
  const f=fixture(), p=f.p, run=f.run;
  p().wallet.bucks=250;
  const purchase=f.input("mitten");
  f.apply(purchase);assert(f.apply(purchase).replay);
  assert.equal(p().wallet.bucks,0);assert.throws(()=>f.apply(f.input("mitten")),/ещё действует/);
  const battle={id:"won",end:at+1,timedOut:false};
  winter.payout(p(),run.id,1,battle,10,4);
  const state=p().winterBustle.runs[run.id];
  assert.equal(state.snowTokens,(8+3)*3);
  assert.equal(state.presents,3); assert.equal(state.presentsEarned,3);
  assert.equal(winter.view(p(),run).lastResult.presents,3);
  assert.equal(state.stats.picks,3);assert.equal(p().inventory.nut,30);assert.equal(p().inventory.snowball,30);
  winter.payout(p(),run.id,2,{id:"timeout",end:at+HOUR,timedOut:true},5,2);
  assert.equal(state.snowTokens,42);assert.equal(state.stats.wins,1);assert.equal(state.stats.battles,2);
  winter.payout(p(),run.id,3,{id:"none",end:at+HOUR+1,timedOut:false},0,3);
  assert.equal(winter.view(p(),null).lastResult,null);
  const latest=winter.view(p(),run).lastResult;
  assert.equal(latest.id,"none");assert.equal(latest.tokens,0);assert.equal(latest.nuts,0);
  assert.equal(latest.presents,0); assert.equal(state.presents,3);
  assert.equal(state.stats.battles,2);
  winter.payout(p(),run.id,4,{id:"expired-mitten",end:at+HOUR,timedOut:false},1);
  assert.equal(winter.view(p(),run).lastResult.presents,1);
  assert.equal(state.presents,4); assert.equal(state.presentsEarned,4);
  assert.equal(state.presentProgress,undefined);
  assert.equal(state.toys.gift,undefined);
});
test("failed disk write leaves the previous stage and receipt intact; committed retry survives event close",t=>{
  const f=fixture(path.join(temporary(t,"winter-durable"),"world.json"));
  Object.assign(winter.enter(f.p(),f.run).toys,rules.stages[1].requires);
  const request=f.input("upgrade",{stage:2});
  const original=structuredClone(f.p());
  const save=t.mock.method(f.store,"save",()=>{throw Error("disk full");});
  assert.throws(()=>f.apply(request),/disk full/);
  assert.deepEqual(f.p(),original);
  save.mock.restore();
  f.apply(request);
  const committed=structuredClone(f.p());
  assert(winter.mutate(f.store,f.token,request,null,f.run.endsAt).replay);
  assert.deepEqual(f.p(),committed);
  assert.throws(()=>winter.mutate(f.store,f.token,{...request,requestId:randomUUID()},null,f.run.endsAt),/закончился/);
  assert.throws(()=>f.apply({...request,stage:3}),/другой операции/);
  assert.deepEqual(f.p(),committed);
});

test("the fifth stage permanently unlocks the regalia, wardrobe and ice fir for its sender",t=>{
  const file=path.join(temporary(t,"winter-finale"),"profiles.json");
  const f=fixture(file), receiver=f.store.open(), gift=rules.finale.gift;
  const {token,store}=f;
  const input={action:"gift",giftId:gift.id,confirmed:true,targetId:receiver.profile.id,requestId:randomUUID()};
  const shelf=()=>album.view(f.p()).find(x=>x.id==="winter-bustle").sendingGift;
  store.transactProfile(token,randomUUID(),"prepare-final-tree",p=>{
    const s=winter.enter(p,f.run);
    s.stage=4; s.toys={...rules.stages[4].requires}; p.wallet.crystals=200;
  });
  assert.equal(shelf().unlocked,false);
  assert.throws(()=>store.setAccessory(token,{slot:"hat",accessoryId:"polar_hat",requestId:randomUUID()}),/пятой стадии/);
  assert.throws(()=>store.socialAction(token,input),/пятой стадии/);
  const target=f.input("upgrade",{stage:5}), before=structuredClone(f.p());
  const disk=t.mock.method(store,"save",()=>{throw Error("disk full");});
  assert.throws(()=>f.apply(target),/disk full/); disk.mock.restore(); assert.deepEqual(f.p(),before);
  f.apply(target); f.apply(target);
  assert.throws(()=>f.apply(f.input("upgrade",{stage:5})),/стадию/);
  assert.equal(shelf().unlocked,true);
  assert.equal(f.p().winterBustle.chests.length,3);
  assert.deepEqual(store.view(f.p()).eventRegalia,store.publicPlayer(f.p().id).eventRegalia);
  assert.equal(store.publicPlayer(f.p().id).eventRegalia[0].awardedAt,at);
  for (const id of rules.finale.accessories) {
    const item=require("../../public/shared/accessory-catalog").item(id);
    assert.equal(item.eventId,"winter-bustle");
    assert.ok(store.view(f.p()).wardrobe.owned.includes(id));
    store.setAccessory(token,{slot:item.slot,accessoryId:id,requestId:randomUUID()});
  }
  const reloaded=new ProfileStore({filePath:file,now:()=>at});
  assert.equal(reloaded.socialState(token).catalog.find(g=>g.id===gift.id).unlocked,true);
  assert.equal(reloaded.view(reloaded.find(token)).eventRegalia.length,1);
  assert.deepEqual(reloaded.view(reloaded.find(token)).wardrobe.equipped,{hat:"polar_hat",bow:"snow_pattern"});
  reloaded.socialAction(token,input); assert.equal(reloaded.socialAction(token,input).replay,true);
  assert.equal(reloaded.find(token).wallet.crystals,100);
  assert.equal(reloaded.find(receiver.token).social.gifts.find(g=>g.id===gift.id).count,1);
  assert.equal(reloaded.socialState(receiver.token).catalog.find(g=>g.id===gift.id).unlocked,false);
  assert.throws(()=>reloaded.socialAction(receiver.token,{...input,targetId:f.p().id,requestId:randomUUID()}),/пятой стадии/);
  const legacy=structuredClone(f.p()); delete legacy.winterBustle.runs[f.run.id].completedAt;
  legacy.winterBustle.chests=[];
  assert.equal(winter.regalia(legacy)[0].awardedAt,null);
  assert.ok(rules.finale.accessories.every(id=>reloaded.view(legacy).wardrobe.owned.includes(id)));
});

test("only new crafts build tree presents, carrying incomplete tens across upgrades",()=>{
  const {p,run,apply,input} = fixture();
  const s = winter.enter(p(),run);
  s.stats.craft = 120;
  s.toys.gift = 10;
  s.toys.snowflake = 5;
  require("../../src/server/events/ether-alchemy/ether-alchemy").creditNatural(p(),900);
  p().inventory.hook = 3200;
  for (let i=0;i<9;i++) apply(input("craft",{toy:"ball"}));
  const balance = () => winter.view(p(),run);
  assert.deepEqual([balance().presents,balance().presentProgress],[0,9]);
  const batch = input("craft",{toy:"snowman",selection:[{id:"hook",count:3100}]});
  apply(batch); apply(batch);
  assert.deepEqual([balance().presents,balance().presentProgress],[4,0]);
  assert.throws(()=>apply(input("openPresent")),/улучши/);
  p().alchemy.natural = 100;
  apply(input("craft",{toy:"ball"}));
  apply(input("upgrade",{stage:2}));
  for (let stage=2;stage<=5;stage++) {
    const current = winter.enter(p(),run);
    current.stage = stage;
    p().inventory.hook = 2000;
    const before = current.presents;
    apply(input("craft",{toy:"snowman",selection:[{id:"hook",count:2000}]}));
    assert.deepEqual([balance().presents,balance().presentProgress],[before+stage*2,1]);
  }
  winter.gift(p(), {data:{runs:[run]}}, at);
  assert.equal(balance().presentProgress,1);
});
test("tree present credits its exact draw once, restores receipts, scopes tokens and presents to the run",t=>{
  for (const [vip,premium] of [[false,false],[true,false],[false,true],[true,true]]) {
    const file=path.join(temporary(t,"winter-present"),"profiles.json");
    const f=fixture(file), p=f.p(), s=winter.enter(p,f.run);
    s.stage=2; s.presents=1; s.presentsEarned=1;
    p.account = {...require("../../src/server/accounts/account-benefits").fresh(),vipUntil:vip?at+HOUR:0,premiumUntil:premium?at+HOUR:0};
    const request=f.input("openPresent"), before=structuredClone(p);
    const {presentPrize:r}=f.apply(request), after=f.p();
    const factor=vip?2:1, greatness=premium?2:1;
    for(const [key,count] of [["coins",100],["crystals",10],["bucks",1]])
      assert.equal(after.wallet[key]-before.wallet[key],count*factor);
    assert.equal(after.greatness-before.greatness,3*greatness);
    assert.equal(after.roulette.tickets-before.roulette.tickets,1);
    assert.equal(after.winterBustle.runs[f.run.id].snowTokens,3*factor);
    assert.equal(after.winterBustle.runs[f.run.id].presentsEarned,1);
    assert.equal(Object.values(r.items).reduce((a,b)=>a+b),100*factor);
    assert(Object.keys(r.items).length >= 1 && Object.keys(r.items).length <= 10);
    for(const [id,count] of Object.entries(r.items)) assert.equal(after.inventory[id]-(before.inventory[id]||0),count);
    assert.throws(()=>f.apply(f.input("openPresent")),/нет подарков/);
    const restarted=new ProfileStore({filePath:file,now:()=>at});
    const replay=winter.mutate(restarted,f.token,request,null,at+HOUR);
    assert(replay.replay); assert.deepEqual(replay.presentPrize,r);
    const next={...f.run,id:"next-run"};
    for (const key of ["snowTokens","presents","presentsEarned","presentProgress"]) assert.equal(winter.view(after,next)[key],0);
    assert.equal(winter.view(after,null).snowTokens,0);
    assert.throws(()=>winter.mutate(restarted,f.token,{...request,requestId:randomUUID()},next,at+HOUR),/закончился/);
  }
});

test("three gifts are one operation with separate draws and receipts survive reopening", t => {
  const file = path.join(temporary(t,"winter-three-presents"),"profiles.json");
  const f = fixture(file);
  f.store.transact(f.token,randomUUID(),"pre-batch save",p=>{
    Object.assign(winter.enter(p,f.run),{stage:2,presentsEarned:502,presents:4});
    p.account = {...require("../../src/server/accounts/account-benefits").fresh(),vipUntil:at+HOUR,premiumUntil:at+HOUR};
  });
  const req = f.input("openPresent",{quantity:3}), before = structuredClone(f.p()), save = f.store.save;
  for (const quantity of [0,2,4,3.5,"3",null])
    assert.throws(()=>f.apply({...req,quantity}), /один или три/);
  f.store.save = () => { throw Error("failed batch write"); };
  assert.throws(()=>f.apply(req), /failed batch write/);
  f.store.save = save;
  assert.deepEqual(f.p(),before);
  const {presentPrizes} = f.apply(req), after = structuredClone(f.p());
  assert.equal(presentPrizes.length,3);
  const inventory = {...before.inventory};
  for (const [i,prize] of presentPrizes.entries()) {
    if (i===2) assert.deepEqual(prize,{items:{cake:10}});
    else {
      assert.equal(prize.coins,200);
      assert.equal(prize.greatness,6);
      assert.equal(prize.winterGifts,1);
      assert.equal(Object.values(prize.items).reduce((a,b)=>a+b,0),200);
    }
    for (const [id,count] of Object.entries(prize.items)) inventory[id]=(inventory[id]||0)+count;
  }
  assert.deepEqual(after.inventory,inventory);
  assert.equal(after.wallet.coins-before.wallet.coins,400);
  assert.equal(after.greatness-before.greatness,12);
  assert.equal(after.roulette.tickets-before.roulette.tickets,2);
  const state = winter.view(after,f.run);
  assert.equal(state.fullPresentsOpened,500);
  assert.equal(state.presents,1);
  assert.equal(state.toys.gift,2);
  assert.equal(state.snowTokens,12);
  assert.throws(()=>f.apply({...req,quantity:1}),/уже использован/);
  assert.throws(()=>f.apply({...req,requestId:randomUUID()}),/меньше трёх/);
  const reopened = new ProfileStore({filePath:file,now:()=>at});
  const replay = winter.mutate(reopened,f.token,req,null,at+HOUR);
  assert.equal(replay.replay,true);
  assert.deepEqual(replay.presentPrizes,presentPrizes);
  assert.deepEqual(reopened.find(f.token),after);
});

test("the 500th full tree present and the following cakes retain their own receipts across writes and runs", t => {
  const file = path.join(temporary(t, "winter-present-limit"), "profiles.json");
  const f = fixture(file);
  const old = f.input("openPresent");
  const oldPrize = {items:{hook:100}, coins:100, crystals:10, bucks:1, greatness:3, tickets:1, snowTokens:3, winterGifts:1};
  f.store.transact(f.token, randomUUID(), "pre-limit save", p => {
    Object.assign(winter.enter(p, f.run), {stage:2, presentsEarned:503, presents:5});
    p.account = {...require("../../src/server/accounts/account-benefits").fresh(), vipUntil:at+HOUR, premiumUntil:at+HOUR};
    p.receipts[old.requestId] = JSON.stringify(["winter-bustle","openPresent",f.run.id,oldPrize]);
  });
  const state = () => winter.view(f.p(), f.run);
  assert.equal(rules.fullPresentLimit, 500);
  assert.equal(state().fullPresentsOpened, 498);
  const full = [];
  for (const opened of [499,500]) {
    const input = f.input("openPresent");
    const result = f.apply(input);
    assert.equal(state().fullPresentsOpened, opened);
    assert.equal(result.presentPrize.coins, 200);
    assert.equal(result.presentPrize.greatness, 6);
    assert.equal(result.presentPrize.winterGifts, 1);
    full.push([input, result.presentPrize]);
  }
  const input = f.input("openPresent"), before = structuredClone(f.p()), save = f.store.save;
  f.store.save = () => { throw Error("failed write"); };
  assert.throws(() => f.apply(input), /failed write/);
  f.store.save = save;
  assert.deepEqual(f.p(), before);
  const cake = {items:{cake:10}};
  const result = f.apply(input);
  assert.deepEqual(result.presentPrize, cake);
  const after = f.p();
  assert.equal(state().fullPresentsOpened, 500);
  assert.equal(state().presents, 2);
  assert.deepEqual(after.inventory, {...before.inventory, cake:(before.inventory.cake || 0)+10});
  for (const field of ["wallet","greatness","roulette","blackFriday","transactions"]) assert.deepEqual(after[field], before[field], field);
  const oldRun = before.winterBustle.runs[f.run.id], changedRun = after.winterBustle.runs[f.run.id];
  assert.deepEqual(changedRun, {...oldRun, presents:oldRun.presents-1});
  assert.deepEqual(f.apply(f.input("openPresent")).presentPrize, cake);
  const reopened = new ProfileStore({filePath:file,now:()=>at});
  const saved = structuredClone(reopened.find(f.token));
  const next = {...f.run,id:"next-run"};
  for (const [req, prize] of [[old,oldPrize],...full,[input,cake]]) {
    const replay = winter.mutate(reopened, f.token, req, next, at);
    assert.equal(replay.replay, true);
    assert.deepEqual(replay.presentPrize, prize);
  }
  assert.deepEqual(reopened.find(f.token), saved);
  assert.equal(winter.view(saved, null).fullPresentsOpened, 0);
  assert.equal(winter.view(saved, next).fullPresentsOpened, 0);
  reopened.transact(f.token, randomUUID(), "next launch", p => {
    Object.assign(winter.enter(p, next), {stage:2,presentsEarned:1,presents:1});
  });
  assert.equal(winter.mutate(reopened,f.token,{...f.input("openPresent"),runId:next.id},next,at).presentPrize.coins,200);
  assert.equal(winter.view(reopened.find(f.token), next).fullPresentsOpened, 1);
});
