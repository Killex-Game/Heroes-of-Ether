"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { BOOSTERS } = require("../../src/server/boosters/booster-catalog");
const { JokerEvent } = require("../../src/server/events/joker-and-magician/joker-event");
const { JokerBattle, SHOTS } = require("../../src/server/events/joker-and-magician/joker-battle");
const { chestPool, chestBonuses, rollChest, rollCard, mutate, privateView } = require("../../src/server/events/joker-and-magician/joker-rewards");
const achievements = require("../../src/server/events/joker-and-magician/joker-achievements");
const { leaders, dayAt } = require("../../src/server/rankings/event-leaderboards");
const active = id => ({active:()=>({id,manifest:{contentPack:"joker-v1"}})});
test("room rewards survive a failed write and replay after a restart", async t => {
  const now = Date.now(), runId = "recovery-run";
  const filePath = require("node:path").join(require("../temp").temporary(t,"joker-reward"),"profiles.json");
  const options = {filePath, journal:true, incrementalSettlement:true, now:() => now};
  const store = new ProfileStore(options);
  const players = [store.open(),store.open()];
  const ids = players.map(p => p.profile.id), tokens = new Map(players.map((p,i) => [ids[i],p.token]));
  const room = {id:"recovery-room", runId, runStartsAt:now-300000, end:now, timedOut:true, tokens,
    ranking:() => ids.map((id,i) => ({id,damage:i ? 0 : 100,fieldGems:2}))};
  const service = new JokerEvent(store, active(runId), () => now);
  try {
    const failure = t.mock.method(store.journal, "commit", () => { throw Error("simulated disk failure"); });
    assert.throws(() => service.settle(room), /disk failure/);
    failure.mock.restore();
    for (const p of players) assert.equal(store.find(p.token).joker?.lastResult, undefined);
    service.settle(room);
  } finally { service.close(); await store.close(); }
  const restored = new ProfileStore(options);
  const retry = new JokerEvent(restored, active(runId), () => now);
  try {
    retry.settle(room);
    for (const [i,p] of players.entries()) {
      const joker = restored.find(p.token).joker;
      assert.equal(joker.packs, 1);
      assert.equal(joker.runs[runId].gems, i ? 0 : 10);
      assert.equal(joker.runs[runId].wins, 0);
    }
  } finally { retry.close(); await restored.close(); }
});
const flat = reward => ({...reward.items, ...Object.fromEntries(["coins","crystals","greatness","scratchPacks","vipMs"].filter(k => k in reward).map(k => [k,reward[k]]))});

test("every eligible scratch booster uses its tier's inclusive bounds", () => {
  for (const [tierIndex,[tier,min,max]] of [["common",20,50],["advanced",15,30],["rare",5,20]].entries()) {
    const eligible = [...BOOSTERS.values()].filter(b => b.ready && b.tier === tier);
    for (const [index,b] of eligible.entries()) {
      for (const amount of [min,max]) {
        const draws = [41,tierIndex,index,amount-min];
        assert.deepEqual(rollCard(n => { const v=draws.shift(); assert(v>=0 && v<n); return v; }),{kind:"boosters",id:b.id,amount});
      }
    }
  }
});

test("scratch awards only the chosen currency once and gems can buy an event chest",()=>{
  const store=new ProfileStore({persist:false});
  const now=Date.now(),runId="active";
  for(const [selected,active] of [[0,runId],[1,runId],[0,undefined]]){
    const {token}=store.open(), deck=randomUUID(), requestId=randomUUID();
    store.transactProfile(token,randomUUID(),"fixture",p=>{
      p.greatness=9;
      p.joker={packs:0,chests:[],runs:{active:{wins:0,earned:45,gems:45,boostUntil:now+3600000}},
        deck:{id:deck,cards:[{kind:"gems",amount:5},{kind:"greatness",amount:2},{kind:"vip",amount:3600000}]}};
    });
    const choose={action:"choose",deck,slot:selected,requestId};
    mutate(store,token,choose,active,now);
    mutate(store,token,choose,active,now);
    const p=store.find(token),view=privateView(p,runId);
    assert.equal(view.gems,selected===0?50:45);
    assert.equal(view.earned,45);
    assert.equal(p.greatness,selected===1?11:9);
    assert.equal(view.lastPrize.slot,selected);
    assert(!p.wallet.gems && !p.wallet.greatness);
    if(selected===0){
      mutate(store,token,{action:"buyChest",mode:"reserve",requestId:randomUUID()},runId,now);
      assert.equal(privateView(store.find(token),runId).gems,0);
      assert(privateView(store.find(token),runId).pendingChest);
    }
  }
});

test("an unfinished legacy pack reveals coins instead of ether and persists the same prize on retry", t => {
  const filePath = require("node:path").join(require("../temp").temporary(t,"legacy-scratch"),"profiles.json");
  const store = new ProfileStore({filePath});
  const {token} = store.open();
  const deck = randomUUID(), at = Date.now();
  const cards = [{kind:"bucks",amount:3},{kind:"crystals",amount:17},{kind:"bucks",amount:1}];
  store.transactProfile(token,randomUUID(),"legacy-pack",p=>{
    p.wallet.bucks = 9;
    p.joker = {runs:{},chests:[],packs:0,deck:{id:deck,cards}};
  });
  const request = {action:"choose",deck,slot:0,requestId:randomUUID()};
  const before = store.find(token).wallet.coins;
  mutate(store,token,request,undefined,at);
  const prize = store.find(token).joker.lastPrize;
  for(const i of [0,2]){
    assert.equal(prize.cards[i].kind,"coins");
    assert.ok(prize.cards[i].amount>=30 && prize.cards[i].amount<=150);
  }
  assert.deepEqual(prize.cards[1],cards[1]);
  const restored = new ProfileStore({filePath});
  mutate(restored,token,request,undefined,at+500);
  const p = restored.find(token);
  assert.deepEqual(p.joker.lastPrize,prize);
  assert.equal(p.wallet.coins,before+prize.cards[0].amount);
  assert.equal(p.wallet.bucks,9);
});

test("two distinct bonus rows have their assigned inclusion odds, in every chest",()=>{
  const counts={};
  for(let point=0;point<10000;point++){
    const drawn=chestBonuses(n=>n===10000?point:n-1);
    assert.equal(new Set(drawn.map(row=>row.id)).size,2);
    for(const row of drawn)counts[row.id]=(counts[row.id]||0)+1;
  }
  assert.deepEqual(counts,Object.fromEntries(chestPool.map(row=>[row.id,row.chance])));
});
test("guaranteed currencies and greatness respect their own status and every chest has five rows",()=>{
  const reached=new Set();
  for(const upper of [false,true])for(let point=0;point<10000;point+=10){
    const random=n=>n===10000?point:upper?n-1:0;
    const ordinary=flat(rollChest({},2000,random));
    assert.equal(Object.keys(ordinary).length,5);
    assert.equal(ordinary.coins,upper?100:50);assert.equal(ordinary.crystals,upper?40:15);assert.equal(ordinary.greatness,3);
    for(const [vip,premium] of [[true,false],[false,true],[true,true]]){
      const reward=flat(rollChest({account:{vipUntil:vip?3000:0,premiumUntil:premium?3000:0}},2000,random));
      for(const [id,n] of Object.entries(ordinary)){
        reached.add(id);
        const multiplier=id==="greatness"?(premium?2:1):id==="scratchPacks"||id==="vipMs"?1:vip?2:1;
        assert.equal(reward[id],n*multiplier,id);
      }
    }
  }
  assert(reached.has("scratchPacks")&&reached.has("vipMs")&&reached.has("magician_card"));
});

test("fresh profile, warmup, battle, payout, scratch and both chest routes are credited once", () => {
  let now=Date.now();
  const run={id:"joker-test",startsAt:now,manifest:{contentPack:"joker-v1"}};
  const events={active:()=>run};
  const store=new ProfileStore({persist:false,now:()=>now});
  const service=new JokerEvent(store,events,()=>now);
  const [winner,idle]=[store.open().token,store.open().token];
  const view=t=>privateView(store.find(t),run.id);
  const act=(token,action,args={},requestId=randomUUID())=>mutate(store,token,{action,...args,requestId},run.id,now);
  try {
    assert.equal(view(idle).packs,0);
    assert.throws(()=>act(idle,"scratch"),/закончились/);
    for(const t of [winner,idle])service.join(store.find(t),t);
    const room=[...service.rooms][0];
    assert.equal(room.deadline-now,60000);
    assert(!store.find(idle).joker?.achievements);
    store.transactProfile(idle,randomUUID(),"fund-multiplier",p=>{p.wallet.bucks=250;});
    act(idle,"boost");
    now=room.deadline;
    for(const w of service.waiting.values())w.seen=now;
    service.tick();
    assert.equal(room.forming,false);
    assert.equal(store.find(idle).joker.runs[run.id].achievements.joker_pursuit,0);
    assert.equal(view(idle).packs,0);
    room.players.find(p=>p.id===store.find(winner).id).damage=1;
    room.hp=0; room.end=now+1000; now=room.end;
    service.settle(room);
    service.settle(room);
    assert.equal(store.find(idle).joker.runs[run.id].achievements.joker_pursuit,1);
    assert.equal(view(winner).gems,8);
    assert.equal(view(idle).lastWin.rank,2);
    assert.equal(view(idle).lastWin.factor,3);
    assert.equal(view(idle).lastWin.gems,0);
    assert.equal(view(idle).gems,0);
    assert.equal(view(idle).earned,0);
    assert.equal(view(idle).packs,1);
    assert.deepEqual(leaders(store.data,run,dayAt(now)).map(r=>r.score),[8]);
    assert.equal(store.find(idle).joker.runs[run.id].achievements.joker_podium,0);
    assert.equal(store.find(winner).joker.runs[run.id].achievements.joker_podium,1);
    const request=randomUUID();
    act(winner,"scratch",{},request);
    act(winner,"scratch",{},request);
    act(winner,"scratch");
    const deck=view(winner).deck;
    act(winner,"choose",{deck,slot:1});
    assert.equal(view(winner).packs,0);
    assert.equal(store.find(winner).joker.runs[run.id].achievements.joker_scratch,1);
    store.transactProfile(winner,randomUUID(),"test-chest-funds",p=>{p.joker.runs[run.id].gems=100;});
    for(const mode of ["open","store"]){
      act(winner,"buyChest",{mode:"reserve"});
      const chestId=view(winner).pendingChest;
      const progress=store.find(winner).joker.runs[run.id].achievements.joker_chests;
      const id=randomUUID();
      const a=act(winner,"claimPurchase",{mode,chestId},id);
      const opened=mode==="open"?a:act(winner,"openChest",{chestId},id+"-open");
      const replay=mode==="open"?act(winner,"claimPurchase",{mode,chestId},id):act(winner,"openChest",{chestId},id+"-open");
      assert.equal(Object.keys(flat(opened.lastChest)).length,5);
      assert.deepEqual(opened.lastChest,replay.lastChest);
      assert.equal(store.find(winner).joker.runs[run.id].achievements.joker_chests,progress+1);
    }
  }finally{service.close();}
});

test("legacy confirmed wins and earned gems survive spent balances; staged rewards pay only once",()=>{
  const p={greatness:20,joker:{runs:{old:{wins:5,earned:60,gems:0}},packs:0,chests:[]}};
  achievements.record(p,p.joker.runs.old,{joker_pursuit:1});
  const rows=achievements.view(p,active("old"),0);
  assert.equal(rows.length,7);
  assert.equal(rows.find(r=>r.id==="joker_wins").claimed,1);
  assert.equal(rows.find(r=>r.id==="joker_gems").claimed,2);
  const before=p.greatness;
  achievements.record(p,p.joker.runs.old,{});
  assert.equal(p.greatness,before);
});

test("unlisted control effects leave the boss mobile and physical absorption available",()=>{
  const b=new JokerBattle([{id:"player"}],1000), p=b.players[0], part=b.tactics.parts[0];
  const before={...part};
  for(const id of ["glove","lock","freeze","magician_card"])
    b.impact({boosterId:id,damage:SHOTS[id].damage},part,1100,p);
  assert.deepEqual(part,before);
  assert.equal(p.damage,SHOTS.magician_card.damage);
  assert.equal(b.hp,b.maxHp-p.damage);
  b.hp=15000;Object.assign(p,{x:part.x,y:part.y,mass:10000});
  assert(b.tactics.bite(part,p));assert.equal(b.hp,0);
});

test("existing degrees stay paid when thresholds move",()=>{
  const p={greatness:75,joker:{runs:{old:{}},packs:0,chests:[],achievements:{joker_wins:5}}};
  achievements.migrate(p.joker);
  achievements.record(p,p.joker.runs.old,{joker_wins:3});
  assert.equal(p.greatness,75);
  assert.equal(achievements.view(p,active("old"),0).find(row=>row.id==="joker_wins").claimed,2);
  achievements.record(p,p.joker.runs.old,{joker_wins:15});assert.equal(p.greatness,150);
});
test("a field ruby moves immediately, belongs to one participant and caps each visit at three",()=>{
  const b=new JokerBattle([{id:"a"},{id:"b"}],1000);
  const [a,other]=b.players;
  for(let i=0;i<3;i++){
    const prev=b.ruby;Object.assign(a,{x:prev.x,y:prev.y});Object.assign(other,{x:prev.x,y:prev.y});
    b.collectRuby(a,2000);b.collectRuby(other,2000);assert.equal(a.fieldGems,i+1);
    assert.equal(other.fieldGems||0,0);
    assert(Math.hypot(b.ruby.x-prev.x,b.ruby.y-prev.y)>b.width*.23);
  }
  Object.assign(a,{x:b.ruby.x,y:b.ruby.y});b.collectRuby(a,3000);assert.equal(a.fieldGems,3);
  Object.assign(other,{x:b.ruby.x,y:b.ruby.y});b.collectRuby(other,3000);assert.equal(other.fieldGems,1);
});

test("early exit drops all field gems and a rejoined player only earns new pickups at settlement",()=>{
  let now=1700000000000;
  const run={id:"ruby-run",startsAt:now,manifest:{contentPack:"joker-v1"}};
  const store=new ProfileStore({persist:false,now:()=>now});
  const service=new JokerEvent(store,{active:()=>run},()=>now);
  const token=store.open().token;
  try {
    service.join(store.find(token),token);
    const second=store.open().token;service.join(store.find(second),second);
    const room=[...service.rooms][0];let actor=room.players[0];
    Object.assign(actor,{x:room.ruby.x,y:room.ruby.y});
    room.collectRuby(actor,now);
    assert.equal(store.find(token).joker?.runs[run.id]?.gems||0,0);
    service.leave(actor.id);service.join(store.find(token),token);
    actor=room.players.find(p=>p.id===store.find(token).id);
    assert.equal(actor.fieldGems||0,0);
    for(const p of room.players){Object.assign(p,{x:room.ruby.x,y:room.ruby.y});room.collectRuby(p,now);}
    assert.equal(store.find(token).joker?.runs[run.id]?.achievements?.joker_gems||0,0);
    room.end=++now;room.timedOut=true;actor.damage=10;
    service.settle(room);service.settle(room);
    const j=store.find(token).joker;
    assert.equal(j.runs[run.id].gems,9);assert.equal(j.runs[run.id].wins,0);
    assert.equal(j.lastResult.fieldGems,1);assert.equal(store.find(second).joker.runs[run.id].gems,0);
    assert.equal(j.packs,1);assert.equal(j.runs[run.id].achievements.joker_podium,0);
    assert.equal(j.runs[run.id].achievements.joker_gems,9);
    assert.equal(j.runs[run.id].achievements.joker_pursuit,1);
    assert.deepEqual(Object.values(j.runs[run.id].dailyEarned),[9]);
  } finally {service.close();}
});


test("seasonal achievements reset, old chests retain real rewards and read notices are scoped to the run",()=>{
  const store=new ProfileStore({persist:false}),{token}=store.open(),at=Date.now();
  let runId="first";
  const request=(action,args={})=>mutate(store,token,{action,requestId:randomUUID(),...args},runId,at);
  const profile=()=>store.find(token);
  store.transactProfile(token,randomUUID(),"legacy fixture",p=>{
    p.wallet.bucks=500;p.greatness=125;
    p.joker={runs:{first:{wins:0,earned:100,gems:100,boostUntil:0}},chests:[],packs:1,
      achievements:{joker_chests:1},paidDegrees:{joker_chests:1}};
  });
  request("boost");
  assert.equal(profile().greatness,225);
  for(let i=0;i<2;i++)request("buyChest",{mode:"store"});
  const prior=structuredClone(profile().joker.runs.first.achievements);
  const [one,two]=profile().joker.chests.map(c=>c.id);
  runId=undefined;
  assert.deepEqual(achievements.view(profile(),{active:()=>null},at),[]);
  const oldBalance=profile().wallet.coins;
  request("openChest",{chestId:one});
  assert(profile().wallet.coins>oldBalance);
  request("scratch");
  assert.deepEqual(profile().joker.runs.first.achievements,prior);
  runId="next";
  const fresh=()=>achievements.view(profile(),active(runId),at);
  assert.equal(fresh().length,7);
  assert(fresh().every(d=>d.value===0 && d.claimed===0 && d.eventRunId==="next"));
  request("openChest",{chestId:two});
  assert(fresh().every(d=>d.claimed===0 && d.value===0));
  const before=profile().greatness;
  request("boost");
  assert.equal(profile().greatness,before+100);
  assert.equal(fresh().find(d=>d.id==="joker_multiplier").claimed,1);
  assert.deepEqual(profile().joker.runs.first.achievements,prior);
});
