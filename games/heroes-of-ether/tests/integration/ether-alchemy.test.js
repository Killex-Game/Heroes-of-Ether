"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),{once}=require("node:events"),{randomUUID}=require("node:crypto");
const {ProfileStore}=require("../../src/server/profiles/profile-store"),{temporary}=require("../temp"),{EventManager}=require("../../src/server/events/event-manager"), A=require("../../src/server/events/ether-alchemy/ether-alchemy");
const {createGameServer}=require("../../src/server/game-server"),{Arena}=require("../../src/server/arena/arena-simulation"),WS=require("ws");
function setup(t,options={}){
 const filePath=path.join(temporary(t,"ether-alchemy"),"profiles.json"),at=Date.UTC(2026,10,16,12),store=new ProfileStore({...options,filePath,now:()=>at});
 const events=store.events=new EventManager({now:()=>at});events.apply("test","start",{eventId:A.manifest.id,revision:events.data.revision,requestId:randomUUID()});
 const user=store.open();store.transact(user.token,randomUUID(),"fixture",p=>{
  p.level=25;p.progress=require("../../src/server/progression/experience-progression").freshProgress(25);
  p.alchemy={version:1,natural:150000,ingredients:{mushroom:3,leaf:3,berries:5},learned:[],equipped:"strength"};
  p.inventory.alchemy_strength=2;p.inventory.alchemy_swiftness=2;
 });
 return{filePath,at,store,events,user,p:()=>store.find(user.token)};
}
test("brew and exchange roll back on save failure, survive restart and replay exactly once",t=>{
 const f=setup(t),save=f.store.save;
 for(const input of [{action:"brew",potionId:"strength",runId:f.events.active().id,requestId:randomUUID()},{action:"exchange",requestId:randomUUID()}]){
  const before=structuredClone(f.store.data);f.store.save=()=>{throw Error("fsync failure")};
  assert.throws(()=>A.mutate(f.store,f.user.token,input),/fsync failure/);assert.deepEqual(f.store.data,before);
  f.store.save=save;A.mutate(f.store,f.user.token,input);const onceOnly=structuredClone(f.p());
  const restored=new ProfileStore({filePath:f.filePath,now:()=>f.at});restored.events=f.events;
  assert.equal(A.mutate(restored,f.user.token,input).replay,true);assert.deepEqual(restored.find(f.user.token),onceOnly);
 }
 assert.equal(f.p().alchemy.natural,50000);assert.equal(f.p().inventory.alchemy_strength,7);
});
test("arena results report credited ingredients from this life, including a change of event run", t => {
  const f = setup(t);
  let at = f.at;
  const progress = (type, lifeId, fields = {}) => f.store.applyArenaProgress(randomUUID(),
    [{ type, profileId: f.p().id, lifeId, ...fields }], at);
  const firstRun = f.events.active().id;
  progress("lifeStarted", "visit");
  const pickup = { runId: firstRun, natural: 9, ingredients: { mushroom: 3, leaf: 1, dew: 0 } };
  progress("alchemyGather", "visit", pickup);
  progress("alchemyGather", "visit", pickup);
  const command = (action, fields) => f.events.apply("test", action,
    { revision: f.events.data.revision, requestId: randomUUID(), ...fields });
  command("stop", { runId: firstRun });
  command("start", { eventId: A.manifest.id });
  const nextRun = f.events.active().id;
  at++;
  progress("alchemyGather", "visit", { runId: nextRun, natural: 9, ingredients: { leaf: 2, berries: 1 } });
  progress("lifeEnded", "visit", { reason: "absorbed", durationSeconds: 12 });
  const items = f.p().progress.lastLife.eventItems;
  assert.deepEqual(items.map(i => [i.itemId, i.count, i.runId]), [
    ["mushroom", 3, firstRun], ["leaf", 1, firstRun], ["leaf", 2, nextRun], ["berries", 1, nextRun],
  ]);
  assert.equal(f.p().alchemy.ingredients.mushroom, 6);
  assert.deepEqual(new ProfileStore({ filePath: f.filePath }).find(f.user.token).progress.lastLife.eventItems, items);
  progress("lifeStarted", "empty");
  progress("alchemyGather", "visit", pickup);
  progress("alchemyGather", "empty", { runId: nextRun, natural: 7, ingredients: {} });
  progress("lifeEnded", "empty", { reason: "left", durationSeconds: 1 });
  assert.deepEqual(f.p().progress.lastLife.eventItems, []);
});
test("network Z slot enforces selected potion and one per life; laboratory requires lobby",async t=>{
 const f=setup(t),arena=new Arena({etherCount:0}),app=createGameServer({profiles:f.store,events:f.events,arena,autoTick:false,wallNow:()=>f.at,now:()=>5000,testBots:{enabled:false}});
 t.after(()=>app.close());app.httpServer.listen(0,"127.0.0.1");await once(app.httpServer,"listening");const url="http://127.0.0.1:"+app.httpServer.address().port;
 const ws=new WS(url.replace("http","ws"),{headers:{Cookie:"sferorumiya_session="+f.user.token}});t.after(()=>ws.terminate());
 const messages=[];ws.on("message",raw=>messages.push(JSON.parse(raw)));
 async function wait(type,from=0){const signal=AbortSignal.timeout(5000);for(;;){const m=messages.slice(from).find(m=>m.type===type);if(m)return m;await once(ws,"message",{signal});}}
 const welcome=await wait("welcome"),p=arena.players.get(welcome.id);p.protectedUntil=0;
 async function use(id,requestId=randomUUID()){const from=messages.length;ws.send(JSON.stringify({type:"useBooster",requestId,boosterId:id,spawnSerial:p.spawnSerial}));return wait("boosterResult",from);}
 assert.equal((await use("alchemy_swiftness")).ok,false);assert.equal(f.p().inventory.alchemy_swiftness,2);
 const id=randomUUID();assert.equal((await use("alchemy_strength",id)).ok,true);assert.equal(p.potion.id,"strength");assert.equal(f.p().inventory.alchemy_strength,1);
 assert.equal((await use("alchemy_strength",id)).replay,true);assert.equal(f.p().inventory.alchemy_strength,1);
 assert.equal((await use("alchemy_strength")).ok,false);assert.equal(f.p().inventory.alchemy_strength,1);
 const r=await fetch(url+"/api/alchemy/action",{method:"POST",headers:{"Content-Type":"application/json",Cookie:"sferorumiya_session="+f.user.token,Origin:url},body:JSON.stringify({action:"exchange",requestId:randomUUID()})});
 assert.equal(r.status,409);assert.equal(f.p().alchemy.natural,150000);
});

test("Z waits for durable journal; a life ending during fsync keeps the potion",async t=>{
 let app;t.after(()=>app?.close());
 const f=setup(t,{journal:true}),arena=new Arena({etherCount:0});app=createGameServer({profiles:f.store,events:f.events,arena,autoTick:false,wallNow:()=>f.at,now:()=>5000,testBots:{enabled:false}});
 app.httpServer.listen(0,"127.0.0.1");await once(app.httpServer,"listening");
 const ws=new WS("ws://127.0.0.1:"+app.httpServer.address().port,{headers:{Cookie:"sferorumiya_session="+f.user.token}});t.after(()=>ws.terminate());
 const messages=[];ws.on("message",raw=>messages.push(JSON.parse(raw)));
 async function wait(type){const signal=AbortSignal.timeout(5000);for(;;){const m=messages.find(m=>m.type===type);if(m)return m;await once(ws,"message",{signal});}}
 const welcome=await wait("welcome"),p=arena.players.get(welcome.id);p.protectedUntil=0;
 let entered,release;const gate=new Promise(r=>release=r),staged=new Promise(r=>entered=r),stage=f.store.journal.stage.bind(f.store.journal);
 t.after(()=>release());let count=0;
 t.mock.method(f.store.journal,"stage",async next=>{const result=await stage(next);if(++count===1){entered();await gate;}return result;});
 ws.send(JSON.stringify({type:"useBooster",requestId:randomUUID(),boosterId:"alchemy_strength",spawnSerial:p.spawnSerial}));
 await staged;assert.equal(p.potion,null);assert.equal(f.p().inventory.alchemy_strength,2);
 p.dead=true;release();assert.equal((await wait("boosterResult")).ok,false);
 assert.equal(f.p().inventory.alchemy_strength,2);assert.equal(p.potion,null);
});

for (const mode of ['disconnect-after-write-failure', 'absorbed-in-collection-tick'])
test('generator credits raw collected ether exactly once on '+mode, async t=>{
 const f=setup(t),arena=new Arena({etherCount:0});let mono=5000;
 const app=createGameServer({profiles:f.store,events:f.events,arena,autoTick:false,wallNow:()=>f.at,now:()=>mono,testBots:{enabled:false}});
 t.after(()=>app.close());app.httpServer.listen(0,'127.0.0.1');await once(app.httpServer,'listening');
 const ws=new WS('ws://127.0.0.1:'+app.httpServer.address().port,{headers:{Cookie:'sferorumiya_session='+f.user.token}});
 t.after(()=>ws.terminate());const messages=[];ws.on('message',raw=>messages.push(JSON.parse(raw)));
 const wait=async predicate=>{const signal=AbortSignal.timeout(4000);for(;;){const m=messages.find(predicate);if(m)return m;await once(ws,'message',{signal});}};
 const welcome=await wait(m=>m.type==='welcome'),p=arena.players.get(welcome.id);
 Object.assign(p,{x:500,y:500,targetX:500,targetY:500,protectedUntil:0});
 p.potion={id:'prosperity',readyAt:0};
 arena.ether=[{id:'natural-test',x:500,y:500,radius:2,value:4},{id:'ejected-test',x:500,y:500,radius:2,value:5,ejected:true}];
 arena.etherIndex=null;
 if(mode==='absorbed-in-collection-tick'){
   const collect=arena.collectEther.bind(arena);let arrived=false;
   arena.collectEther=at=>{collect(at);if(arrived)return;arrived=true;
     const enemy=arena.addPlayer(mono,'enemy');Object.assign(enemy,{x:500,y:500,targetX:500,targetY:500,mass:10000,radius:Math.sqrt(10000)*4,protectedUntil:0});
   };
 }
 const save=f.store.save;
 if(mode==='disconnect-after-write-failure')f.store.save=()=>{throw Error('generator fixture disk failure');};
 mono+=50;app.tick();
 assert.equal(p.alchemyNatural,4,'only raw natural orbs count, without ejected mass or potion bonus');
 if(mode==='disconnect-after-write-failure'){
   assert.equal(f.p().alchemy.natural,150000);
   f.store.save=save;const closed=once([...app.wss.clients][0],'close');ws.close();await closed;
   mono+=50;app.tick();
 }else assert.equal(p.dead,true);
 assert.equal(f.p().alchemy.natural,150004);
 assert.equal(f.p().progress.session,null);
 mono+=50;app.tick();assert.equal(f.p().alchemy.natural,150004);
 const restored=new ProfileStore({filePath:f.filePath,now:()=>f.at});
 assert.equal(restored.find(f.user.token).alchemy.natural,150004);
});
