"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {once} = require("node:events");
const {randomUUID} = require("node:crypto");
const WebSocket = require("ws");
const {createGameServer} = require("../../src/server/game-server");
const {ProfileStore} = require("../../src/server/profiles/profile-store");
const {sessionCookie} = require("../../public/shared/platform-contract");
const {BossEvent} = require("../../src/server/events/joker-and-magician/joker-event");
const {Arena,radiusForMass} = require("../../src/server/arena/arena-simulation");
const winter = require("../../src/server/events/winter-bustle/winter-bustle");
const manifest = require("../../config/event-manifests/winter-bustle.json");

function nextFrame(ws) {
  return new Promise(resolve => {
    const read = raw => {
      const packet = JSON.parse(raw);
      if (!packet.battle && !packet.finished) return;
      ws.off("message",read);
      resolve(packet);
    };
    ws.on("message",read);
  });
}

test("winter admission uses live isolated parties of fifteen, gathering, late protection and the ordinary arena lock", {timeout:20000}, async t => {
  let at=Date.UTC(2026,1,1);
  const profiles=new ProfileStore({persist:false,now:()=>at});
  const app=createGameServer({profiles,autoTick:false,now:()=>at,wallNow:()=>at});
  app.httpServer.listen(0,"127.0.0.1");
  await once(app.httpServer,"listening");
  t.after(()=>app.close());
  const address="127.0.0.1:"+app.httpServer.address().port;
  const users=Array.from({length:17},()=>profiles.open());
  const cookie=u=>sessionCookie+"="+u.token;
  async function request(u,path,input) {
    const response=await fetch("http://"+address+path,{method:input?"POST":"GET",
      headers:{"Cookie":cookie(u),"Content-Type":"application/json"},body:input&&JSON.stringify(input)});
    return {status:response.status,body:await response.json()};
  }
  function connect(u) {
    const ws=new WebSocket("ws://"+address+"/ws/winter-bustle",{headers:{Cookie:cookie(u)}});
    t.after(()=>ws.terminate());
    return ws;
  }
  const api="/api/winter-bustle";
  assert.equal((await request(users[0],api,{action:"join"})).status,409);
  const manage=(action,extra)=>app.events.apply("owner",action,{requestId:randomUUID(),revision:app.events.data.revision,...extra});
  manage("upload",{manifest});
  manage("start",{eventId:manifest.id});
  const runId=app.events.active().id;
  const mitten={action:"mitten",runId,requestId:randomUUID()};
  profiles.find(users[16].token).wallet.bucks=250;
  const playerBefore = structuredClone(profiles.find(users[16].token));
  assert.equal((await request(users[16],api,{action:"mitten",requestId:mitten.requestId})).status,400);
  assert.equal((await request(users[16],api,{...mitten,runId:"previous-winter"})).status,409);
  assert.deepEqual(profiles.find(users[16].token),playerBefore);
  assert.equal((await request(users[16],api,mitten)).status,200);
  const [owner,neighbor] = await Promise.all([users[16],users[0]].map(user=>request(user,api)));
  assert.equal(owner.body.mittenUntil,at+3600000);
  assert.equal(neighbor.body.mittenUntil,0);
  profiles.find(users[16].token).testBot=true;
  assert.equal((await request(users[16],api,{action:"join"})).status,403);
  delete profiles.find(users[16].token).testBot;
  const entries=[];
  for(const user of users.slice(0,16)){
    const entry=await request(user,api,{action:"join"});
    assert.equal(entry.status,200,JSON.stringify(entry.body));
    entries.push(entry.body);
  }
  assert.equal(new Set(entries.slice(0,15).map(e=>e.room)).size,1);
  assert.notEqual(entries[15].room,entries[0].room);
  assert.equal(entries[15].deadline,at+60000);
  const sockets=users.slice(0,16).map(connect);
  await Promise.all(sockets.map(ws=>once(ws,"open")));
  const frames=[nextFrame(sockets[0]),nextFrame(sockets[15])];
  app.tick();
  const [full,forming]=await Promise.all(frames);
  assert.equal(full.battle.forming,false);assert.equal(full.battle.count,15);
  assert.equal(full.battle.hp,480000);assert.equal(full.battle.maxHp,480000);
  assert.equal(forming.battle.maxHp,480000);
  assert.equal(full.battle.fightEndsAt,at+300000);
  assert.equal(forming.battle.forming,true);assert.equal(forming.battle.count,1);
  assert.equal((await request(users[0],"/api/joker",{action:"join"})).status,409);
  assert.equal((await request(users[0],"/api/arena-reservations",{requestId:randomUUID()})).status,409);
  assert.equal((await request(users[0],api,{action:"leave"})).status,200);
  const late=await request(users[16],api,{action:"join"});
  assert.equal(late.body.room,entries[0].room);
  assert.equal(late.body.joiningFight,true);
  const lateSocket=connect(users[16]);
  await once(lateSocket,"open");
  const next=nextFrame(lateSocket);
  at+=100;app.tick();
  const battle=(await next).battle;
  const player=battle.players.find(p=>p.id===users[16].profile.id);
  assert.equal(player.guardUntil,at+4400);
  assert.equal(battle.players.some(p=>p.bot),false);
  const finished=nextFrame(lateSocket);
  at=full.battle.fightEndsAt;app.tick();
  assert.equal((await finished).timedOut,true);
  const state=(await request(users[16],api)).body;
  assert.equal(state.room,null);
  assert.equal(state.lastResult.timedOut,true);
  assert.equal(state.lastResult.tokens,0);
  assert.equal(profiles.find(users[16].token).joker,undefined);
  manage("stop",{runId});
  assert.equal((await request(users[16],api,mitten)).status,200);
  assert.equal((await request(users[16],api,{...mitten,requestId:randomUUID()})).status,409);
  assert.equal(profiles.find(users[16].token).wallet.bucks,0);
});

test("the squirrel removes one elixir on the final bite; her mitten and the reserve have separate lifetimes", t => {
  const at=Date.UTC(2026,1,1), run={id:"winter-elixirs",startsAt:at,endsAt:at+86400000,manifest};
  const profiles=new ProfileStore({persist:false,now:()=>at});
  const service=new BossEvent(profiles,{data:{runs:[run],revision:0}},()=>at,{...winter,key:"winter"});
  t.after(()=>service.close());
  const {token}=profiles.open();
  profiles.find(token).wallet.bucks=250;
  winter.mutate(profiles,token,{action:"mitten",runId:run.id,requestId:randomUUID()},run,at);
  const join=()=>{
    const profile=profiles.find(token);
    service.join(profile,token);
    return service.positions.get(profile.id);
  };
  const wire=require("../../public/shared/joker-wire");
  function gauge(room,now) {
    const {frame,roster}=wire.pack(room.view(now));
    const [player]=wire.expand(frame,JSON.parse(roster)).players;
    return [player.stacks,player.stackLimit];
  }
  const room=join(), actor=room.players[0], hitAt=at+5000;
  room.begin(at);
  assert.deepEqual(gauge(room,at),[0,6]);
  for(const vial of room.elixirs)Object.assign(vial,{x:actor.x,y:actor.y});
  room.collectElixirs(actor,at);
  assert.deepEqual(gauge(room,at),[6,6]);
  room.aim(actor,actor.x+100,actor.y);
  assert.ok(room.split(actor,hitAt));
  room.tactics.eat(actor,hitAt,actor.parts[1]);
  assert.deepEqual(gauge(room,hitAt),[6,6]);
  room.tactics.eat(actor,hitAt+1);
  room.tactics.eat(actor,hitAt+2);
  assert.ok(actor.dead);
  assert.deepEqual(gauge(room,hitAt+2),[5,6]);
  room.advance(actor.respawnAt,0);
  assert.equal(actor.dead,false);
  assert.deepEqual(gauge(room,hitAt+3501),[5,6]);
  service.leave(actor.id);
  const next=join();
  assert.deepEqual(gauge(next,at),[0,6]);
  next.begin(at);
  next.tactics.eat(next.players[0],hitAt);
  assert.ok(next.players[0].dead);
  assert.deepEqual(gauge(next,hitAt),[0,6]);
  assert.deepEqual(gauge(next,at+3600000),[0,5]);
});

test("durable winter settlement pays only its own run and survives failed writes, replay and restart", async t=>{
  const at=Date.UTC(2026,1,1), run={id:"winter-run",startsAt:at,endsAt:at+3600000,manifest};
  const filePath=require("node:path").join(require("../temp").temporary(t,"winter-boss"),"profiles.json");
  const profiles=new ProfileStore({filePath,journal:true,now:()=>at});
  t.after(()=>profiles.close());
  const events={data:{runs:[run],revision:0}};
  const rules={...winter,key:"winter"};
  const service=new BossEvent(profiles,events,()=>at,rules);
  t.after(()=>service.close());
  const user=profiles.open(), p=profiles.find(user.token);
  Object.assign(p.wallet,{bucks:250});
  winter.mutate(profiles,user.token,{action:"mitten",runId:run.id,requestId:randomUUID()},run,at);
  service.join(profiles.find(user.token),user.token);
  const room=service.positions.get(p.id), actor=room.players[0];
  assert.equal(JSON.parse(room.etherMap).etherMap.length,200);
  for(let i=0;i<5;i++){room.ruby={x:actor.x,y:actor.y};room.collectRuby(actor,at);}
  assert.equal(actor.fieldGems,3);
  room.end=at+1000;
  actor.damage=50;
  const save=profiles.save;
  profiles.save=()=>{throw Error("simulated write failure");};
  assert.throws(()=>service.settle(room),/write failure/);
  assert.equal(profiles.find(user.token).winterBustle.runs[run.id].snowTokens,0);
  profiles.save=save;
  service.settle(room);service.settle(room);
  const paid=profiles.find(user.token);
  assert.equal(paid.winterBustle.runs[run.id].snowTokens,33);
  assert.equal(paid.inventory.nut,30);assert.equal(paid.inventory.snowball,30);
  assert.equal(paid.winterBustle.runs[run.id].stats.wins,1);
  assert.equal(paid.joker,undefined);
  const receipt=structuredClone(paid.winterBustle.lastResult);
  await profiles.close();
  const restored=new ProfileStore({filePath,journal:true,now:()=>at});
  t.after(()=>restored.close());
  const resumed=new BossEvent(restored,events,()=>at,rules);
  t.after(()=>resumed.close());
  resumed.settle(room);
  const saved=restored.find(user.token);
  assert.deepEqual(saved.winterBustle.lastResult,receipt);
  assert.equal(receipt.presents,3);
  assert.equal(saved.winterBustle.runs[run.id].presents,3);
  assert.equal(saved.winterBustle.runs[run.id].presentsEarned,3);
  assert.equal(saved.winterBustle.runs[run.id].snowTokens,33);
  assert.equal(saved.inventory.nut,30);assert.equal(saved.inventory.snowball,30);
});

test("a flying snowball splits and freezes on contact, and a shield blocks both effects",()=>{
  for(const shield of [false,true]){
    const arena=new Arena({etherCount:0});
    const owner=arena.addPlayer(0,"thrower"),target=arena.addPlayer(0,"target");
    Object.assign(owner,{x:500,y:500,level:25,protectedUntil:0});
    Object.assign(target,{x:700,y:500,mass:100,radius:radiusForMass(100),protectedUntil:0});
    if(shield)target.effects.golden_shield=10000;
    arena.prepareBooster(owner.id,{boosterId:"snowball",spawnSerial:owner.spawnSerial,aimX:target.x,aimY:target.y},5000)();
    for(let at=5050;at<6250;at+=50)arena.combat.update(at);
    assert.equal(arena.bodies(target).length,shield?1:3);
    assert.equal(target.effects.freeze>6250,!shield);
    if(!shield)assert.equal(target.effectStrengths.freeze,.7);
    assert.equal(owner.boosterUses.snowball,1);
  }
});

test("boss snowball damage, freezing, expiry and reflection use the shared encounter",()=>{
  const {JokerBattle}=require("../../src/server/events/joker-and-magician/joker-battle");
  function encounter(shield){
    const room=new JokerBattle([{id:"thrower"}],1000,()=>.4);
    const player=room.players[0],boss=room.physics.combat.bossTarget;
    Object.assign(player,{x:room.boss.x-180,y:room.boss.y,guardUntil:15000,stacks:2,level:25});
    if(shield)boss.effects.clan_shield=12000;
    room.prepareUse(player,"snowball",1100,room.boss.x,room.boss.y)();
    room.physics.combat.update(1150);
    return {room,player,boss};
  }
  const hit=encounter(false);
  assert.equal(hit.player.damage,1000);
  assert.deepEqual(hit.room.tactics.view(1150).bossControls,["freeze"]);
  assert.equal(hit.boss.effectStrengths.freeze,.7);
  assert.deepEqual(hit.room.tactics.view(11150).bossControls,[]);
  const reflected=encounter(true);
  assert.equal(reflected.player.damage,0);
  assert.equal(reflected.boss.effects.freeze,undefined);
  assert.equal(reflected.room.physics.combat.shots[0].ownerId,reflected.boss.id);
});

test("the off-season secret chest keeps its event pool and earned snowballs remain exchangeable",()=>{
  const secret=require("../../src/server/shop/secret-chest");
  const exchange=require("../../src/server/shop/booster-exchange");
  const expected=["laser","nut","ice_shield","rose","magician_card","easter_egg"];
  const found=[];
  for(let i=0;i<expected.length;i++){
    let draw=0;
    const prize=secret.draw(bound=>{
      draw++;
      if(draw===3)return bound-1;
      if(draw===6){assert.equal(bound,expected.length);return i;}
      return 0;
    });
    assert(secret.valid(prize));
    found.push(Object.keys(prize.slots[2])[0]);
  }
  assert.deepEqual(found,expected);
  const profile={inventory:{snowball:20},quickSlots:["snowball"]};
  const selected=exchange.selection([{id:"snowball",count:10}]);
  exchange.spendSelection(profile,selected);
  assert.equal(profile.inventory.snowball,10);
});
