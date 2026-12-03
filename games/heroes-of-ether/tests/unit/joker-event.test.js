"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {JokerBattle,ELIXIR,HP,collect,strength,SHOTS,massForBoss}=require("../../src/server/events/joker-and-magician/joker-battle");
const {JokerEvent}=require("../../src/server/events/joker-and-magician/joker-event");
const {rollCard,mutate,payout,privateView,albumPictures,regalia}=require("../../src/server/events/joker-and-magician/joker-rewards");
const make=(n=1)=>new JokerBattle(Array.from({length:n},(_,i)=>({id:"p"+i,name:"Hero "+i})),1000,()=>.4);
test("Joker starts new lives at 1000 and carries warmup mass into the fight",()=>{
 const battle=make(), first=battle.players[0];
 const {radius}=require("../../src/server/events/joker-and-magician/joker-player-parts");
 assert.equal(first.mass,1000);assert.equal(first.radius,radius(1000));
 for(const orb of battle.food)orb.returnsAt=Infinity;
 first.mass=1250;first.radius=radius(first.mass);
 battle.begin(2000);assert.equal(first.mass,1250);
 const late=battle.addPlayer({id:"late",name:"Late"});
 assert.equal(late.mass,1000);assert.equal(late.radius,radius(1000));
 first.dead=true;first.respawnAt=2100;
 battle.advance(2100,0);
 assert.equal(first.mass,1000);assert.equal(first.radius,radius(1000));
});
test("boss arena keeps sandbox proportions; pickups and escape anchors stay inside the field",()=>{
 const b=make();assert.equal(b.width,2970);assert.equal(b.height,1980);
 for(const p of [...b.elixirs,...b.food])assert(p.x>0&&p.y>0&&p.x<b.width&&p.y<b.height);
 b.boss.x=b.width-150;b.boss.y=b.height-150;
 b.tactics.escape(4000,{x:b.boss.x-100,y:b.boss.y-100});
 const p=b.tactics.escapeGoal;assert(p.x>=150&&p.x<=b.width-150&&p.y>=150&&p.y<=b.height-150);
});
test("elixir ladder, whole salvo, invalid inputs and last permanent charge",()=>{
 const b=make(),p=b.players[0];p.level=120;b.aim(p,0,0);
 for(let i=0;i<5;i++)assert(collect(p));assert.equal(collect(p),false);
 const fire=(id,at)=>{b.physics.combat.shots=[];assert(b.shoot(p,id,at));return b.physics.combat.shots.map(s=>s.damage);};
 assert.deepEqual(fire("warheads",1100),Array(require("../../src/server/boosters/booster-catalog").BOOSTERS.get("warheads").fan).fill(5*SHOTS.warheads.damage));
 assert.equal(p.stacks,4);assert.equal(b.shoot(p,"warheads",1110),false);assert.equal(p.stacks,4);
 assert.equal(fire("rocket",5000)[0],SHOTS.rocket.damage*4);assert.equal(p.stacks,3);
 assert(collect(p));assert.equal(p.stacks,4);
 for(const [i,f] of [4,3,2,1,1].entries())assert.equal(fire("axe",10000+i*3000)[0],SHOTS.axe.damage*f);
 assert.equal(p.stacks,1);assert.equal(strength(p),1);
 b.aim(p,p.x,p.y);assert(!b.shoot(p,"axe",99999));assert.equal(p.stacks,1);
 const e=b.elixirs[0];Object.assign(p,{x:e.x,y:e.y,aimX:e.x,aimY:e.y,stacks:5});
 b.advance(99999,0);assert.equal(e.returnsAt,99999+ELIXIR.respawn);assert.equal(p.stacks,5);
 p.stacks=4;b.advance(100000,0);assert.equal(p.stacks,4);
});
test("eight player parts share mass and elixirs, survive individual bites and merge again",()=>{
 const b=make(),p=b.players[0];b.forming=true;b.aim(p,p.x+250,p.y);
 for(const at of [1100,1200,1300])assert(b.split(p,at));
 assert.equal(b.bodies(p).length,8);assert(!b.split(p,1500));assert.equal(p.mass,1000);
 const detached=p.parts[7];detached.x=100;detached.y=100;
 Object.assign(b.elixirs[0],{x:100,y:100,returnsAt:0});p.stacks=5;
 b.collectElixirs(p,1550);assert.equal(p.stacks,5);assert(b.elixirs[0].returnsAt>1550);
 b.hp=200000;b.tactics.eat(p,1600,detached);assert.equal(p.parts.length,7);
 assert.equal(p.stacks,5);
 assert.equal(p.mass,875);assert.equal(b.hp,200125);assert(!p.respawnAt);
 for(const c of p.parts)Object.assign(c,{x:500,y:500,vx:0,vy:0});
 for(const f of b.food)f.returnsAt=Infinity;
 p.nextMassDecayAt=36000; // Isolate the merge from the ordinary timed loss of mass.
 b.aim(p,500,500);b.advance(35000,0);assert.equal(b.bodies(p).length,1);assert.equal(p.mass,875);
});
test("natural ether is collected once in warmup and only after a confirmed credit",()=>{
 const b=make(),p=b.players[0],f=b.food[39];b.forming=true;
 for(const other of b.food)if(other!==f)other.returnsAt=Infinity;
 Object.assign(p,{x:f.x,y:f.y,aimX:f.x,aimY:f.y});let total=0;
 b.creditNatural=()=>false;b.advance(1100,0);assert(!f.returnsAt);assert.equal(p.mass,1000);
 b.creditNatural=(_p,n)=>{total+=n;return true;};
 b.advance(1200,0);b.advance(1300,0);
 assert.equal(f.value,10);assert.equal(total,10);assert.equal(p.mass,1010);assert.equal(f.returnsAt,4200);
});
test("boss HP, radius, credited damage and absorb floor",()=>{
 const b=make();assert.equal(b.hp,384000);assert.equal(massForBoss(HP),20000);assert.equal(massForBoss(60000),20000);assert.equal(massForBoss(15000),5000);
 const p=b.players[0];Object.assign(p,{x:b.boss.x,y:b.boss.y,mass:10000});assert(!b.tactics.bite(b.boss,p));
 b.hp=15000;assert(b.tactics.bite(b.boss,p));assert.equal(p.damage,15000);assert.equal(b.hp,0);
});
test("boss can split only three times, consume a single fragment and heal only once per player life",()=>{
 const b=make(),ai=b.tactics,p=b.players[0];for(let i=0;i<6;i++)ai.split(1000+i,p);
 assert.equal(ai.parts.length,2);assert.equal(ai.splitCount,1);
 ai.step(10999,0);assert.equal(ai.parts.length,2);ai.step(11000,0);assert.equal(ai.parts.length,1);
 ai.split(11001,p);ai.step(21001,0);assert.equal(ai.parts.length,1);
 ai.split(21002,p);assert.equal(ai.splitCount,3);assert.equal(ai.parts.reduce((s,v)=>s+v.share,0),1);
 b.hp=20000;Object.assign(p,{x:ai.parts[1].x,y:ai.parts[1].y,mass:10000});assert(ai.bite(ai.parts[1],p));
 assert.equal(ai.parts.length,1);ai.split(22000,p);assert.equal(ai.parts.length,1);assert(b.hp>0&&b.hp<20000);assert.equal(ai.parts.reduce((s,v)=>s+v.share,0),1);
 b.hp=HP-400;ai.eat(p,2000);assert.equal(b.hp,HP);assert.equal(ai.healed,400);ai.eat(p,2100);assert.equal(ai.healed,400);
});
test("close radial is conditional and signalled, rockets fan, single and multiple hooks, two escape pulls per match",()=>{
 const b=make(),p=b.players[0],t=b.tactics;Object.assign(p,{x:b.boss.x+180,y:b.boss.y});b.rng=()=>.1;
 t.fire(2000,[p]);assert(t.lasers);assert(!t.view(2100).rays.armed);assert(t.view(2800).rays.armed);
 b.rng=()=>.6;t.lasers=null;t.fire(3000,[p]);assert(!t.lasers);assert.equal(b.physics.combat.shots.filter(s=>s.boosterId==="hook").length,1);
 b.rng=()=>.72;t.fire(3100,[p]);assert.equal(b.physics.combat.shots.filter(s=>s.boosterId==="hook").length,6);
 p.x=300;b.rng=()=>.2;t.fire(3200,[p]);assert.equal(b.physics.combat.shots.filter(s=>s.boosterId==="rocket").length,11);
 b.hp=20000;t.step(4000,.1);assert.equal(t.escapes,1);b.hp=40000;t.step(5999,.1);assert.equal(t.escapes,1);
 t.step(6000,.1);b.hp=19999;t.step(12000,.1);assert.equal(t.escapes,2);
});
test("30 second hostile card draws three distinct debuffs per player",()=>{
 const b=make(3);b.cast(31000);assert.equal(b.castAt,61000);
 for(const p of b.players)assert.equal(Object.keys(p.effects).length,3);
});
test("queue caps, full room immediately, deadline with real players only, and test bot profiles cannot join",()=>{
 let now=2000;const run={id:"run",manifest:{contentPack:"joker-v1"}};
 const service=new JokerEvent({data:{profiles:{}},transactWorld:()=>({}),transactProfile:()=>({})},{active:()=>run},()=>now);
 try{
  const join=id=>service.join({id,name:id,skinId:"moon-dragon"},id);
  for(let i=0;i<16;i++)join("p"+i);
  service.tick();const first=[...service.rooms][0];assert.equal(first.players.length,15);assert.equal(service.waiting.size,1);
  service.waiting.get("p15").seen=now+59900;now+=59900;service.tick();assert.equal(service.waiting.size,1);
  now+=100;service.tick();const filled=[...service.rooms].at(-1);assert.equal(filled.players.length,1);assert.equal(filled.ranking().length,1);
  assert(filled.players.every(p=>!p.bot));assert.throws(()=>service.join({id:"autobot",testBot:true},"fake"),/только игрокам/);
 }finally{service.close();}
});
test("scratch distribution has exact percentage widths across all 100 outcomes",()=>{
 const tally={};for(let i=0;i<100;i++){let n=0;const r=rollCard(max=>n++?0:i);tally[r.kind]=(tally[r.kind]||0)+1;}
 assert.deepEqual(tally,{coins:35,gems:3,greatness:3,boosters:27,crystals:20,vip:2,empty:10});
});
test("scratch currency ranges include both endpoints and VIP always grants one hour",()=>{
 for(const [roll,kind,min,max] of [[0,"coins",30,150],[35,"gems",3,5],[38,"greatness",2,5],[68,"crystals",10,30],[88,"vip",3600000,3600000]]){
   for(const upper of [false,true]){
     let first=true;const card=rollCard(n=>{if(first){first=false;return roll;}return upper?n-1:0;});
     assert.deepEqual(card,{kind,amount:upper?max:min});
   }
 }
});
test("one selected card is credited including empty, other two are revealed only after committing",()=>{
 const p={wallet:{bucks:0,coins:0,crystals:0},inventory:{},joker:{runs:{r:{wins:0,gems:0,earned:0}},packs:1,chests:[]}};
 const store={transactProfile:(_t,_id,_sig,fn)=>fn(p)};const doIt=(action,input={})=>mutate(store,"t",{action,requestId:randomUUID(),...input},"r",1000);
 doIt("scratch");const id=p.joker.deck.id;assert.equal(privateView(p,"r").deck,id);assert(!JSON.stringify(privateView(p,"r")).includes('"cards"'));
 doIt("scratch");assert.equal(p.joker.deck.id,id);p.joker.deck.cards=[{kind:"coins",amount:500},{kind:"empty",amount:0},{kind:"vip",amount:3600000}];
 doIt("choose",{deck:id,slot:1});assert.equal(p.wallet.coins,0);assert.equal(p.account,undefined);assert.equal(p.joker.lastPrize.cards.length,3);
 assert.throws(()=>doIt("choose",{deck:id,slot:0}));doIt("dismiss",{deck:id});assert(p.joker.lastPrize.seen);
});
test("victory ×3 includes personal podium, expires after one hour, 100 wins unlock album and medal",()=>{
 const p={wallet:{bucks:250},inventory:{}},store={transactProfile:(t,i,s,fn)=>fn(p)};
 mutate(store,"t",{action:"boost",requestId:randomUUID()},"r",1000);assert.equal(p.wallet.bucks,0);
 const u=p.joker.runs.r;assert.equal(u.boostUntil,3601000);u.wins=98;
 assert.equal(privateView(p,"r").boostHours,1);
 payout(p,"r",1,{id:"a",end:3600999},100);assert.equal(u.gems,24);
 payout(p,"r",2,{id:"b",end:3601000},90);assert.equal(u.gems,31);assert.equal(u.earned,31);
 assert.equal(regalia(p).length,1);assert.equal(albumPictures(p)[0].progress,100);
});
test("Joker's ordinary-arena radius matches bites, shots and safe starting positions",()=>{
 const b=make(15),p=b.players[0],r=b.view(1000).bossParts[0].r;
 assert.equal(r,require("../../src/server/arena/arena-simulation").radiusForMass(20000));
 for(const actor of b.players)assert(Math.hypot(actor.x-b.boss.x,actor.y-b.boss.y)>r+45);
 b.hp=210000;
 const at=x=>Object.assign(p,{x,aimX:x,y:b.boss.y,aimY:b.boss.y});
 at(b.boss.x+r+80);b.aim(p,b.boss.x,b.boss.y);assert(b.shoot(p,"rocket",1100));b.step(1350);
 assert(p.damage>0);assert(!p.respawnAt);
 at(b.boss.x+r-60);b.advance(1400,0);assert(p.respawnAt>1400);
});
test("PvP uses each part, honours spawn protection and grants mass without boss damage",()=>{
 const b=make(2),[e,v]=b.players;
 v.stacks=3;
 assert(b.split(v,1100));const [first,other]=v.parts;
 Object.assign(e,{x:first.x,y:first.y,mass:9800});other.x=100;other.y=100;
 v.guardUntil=1200;b.resolvePlayerBites(1150);assert.equal(v.parts.length,2);
 b.resolvePlayerBites(1300);assert.equal(e.mass,10000);assert.equal(v.mass,500);assert(!v.parts&&!v.respawnAt);
 Object.assign(e,{x:v.x,y:v.y});b.resolvePlayerBites(1400);
 assert(v.respawnAt>1400);assert.equal(e.damage,0);assert.equal(b.hp,HP);
 assert.equal(v.stacks,3);
});

test("the boss consumes one stored elixir once per fully absorbed life",()=>{
 for(const stock of [0,1,3,5,6]){
  const room=make(),player=room.players[0];
  player.boostUntil=30000;player.stacks=stock;
  for(const pickup of room.elixirs)pickup.returnsAt=Infinity;
  Object.assign(player,{x:room.boss.x,y:room.boss.y,aimX:room.boss.x,aimY:room.boss.y});
  room.advance(1200,0);
  assert(player.dead);
  const remaining=Math.max(0,stock-1);
  assert.equal(room.view(1200).players[0].stacks,remaining);
  room.tactics.eat(player,1200);
  room.advance(player.respawnAt,0);
  assert.equal(player.dead,false);
  assert.equal(player.stacks,remaining);
  assert.equal(strength(player,5000),Math.max(1,remaining));
 }
});
test("dense ether map is transmitted once per socket and a small availability mask tracks its return",()=>{
 const b=make(),p=b.players[0],f=b.food[39];b.forming=true;
 const map=JSON.parse(b.etherMap).etherMap;assert.equal(map.length,400);
 assert(map.every(x=>x.value>0));assert.equal(Buffer.from(b.view(1000).etherMask,"base64").length,50);
 for(const other of b.food)if(other!==f)other.returnsAt=Infinity;
 Object.assign(p,{x:f.x,y:f.y,aimX:f.x,aimY:f.y});b.collectFood(p,1200);
 const present=now=>(Buffer.from(b.view(now).etherMask,"base64")[39>>3]&(1<<(39%8)))!==0;
 assert(!present(1200));assert(present(4200));assert.equal(p.mass,1010);
 const frames=[],ws={readyState:1,bufferedAmount:0,send:s=>frames.push(JSON.parse(s))};
 b.tokens=new Map([[p.id,"t"]]);const sender={peers:new Map([[p.id,ws]])};
 for(let i=0;i<2;i++)JokerEvent.prototype.send.call(sender,b,{battle:b.view(4200)});
 assert.equal(frames.filter(row=>row.etherMap).length,1);assert.equal(frames.filter(row=>row.battle).length,2);
});


test("new and legacy boss clients receive the same ordered ether map once per visit", () => {
  const wire = require("../../public/shared/joker-wire");
  const [modern, legacy] = [true, false].map(packedEtherMap => ({
    packedEtherMap, readyState: 1, bufferedAmount: 0, maps: [],
    send(packet) {
      const message = JSON.parse(packet);
      if (message.etherLayout) this.maps.push(wire.unpackEtherMap(message.etherLayout));
      if (message.etherMap) this.maps.push(message.etherMap);
    },
  }));
  const host = {peers: new Map([["p0", modern], ["p1", legacy]])};
  for (let visit = 1; visit <= 2; visit++) {
    const battle = make(2);
    const expected = battle.food.map(({x, y, radius, value, color}) => ({x, y, radius, value, color}));
    battle.tokens = new Map([["p0", "t0"]]);
    const send = () => JokerEvent.prototype.send.call(host, battle, {now:1000}, true);
    send();
    assert.equal(battle.legacyEtherMap, null);
    battle.tokens.set("p1", "t1");
    send();
    send();
    assert.equal(modern.maps.length, visit);
    assert.equal(legacy.maps.length, visit);
    assert.deepEqual(modern.maps.at(-1), expected);
    assert.deepEqual(legacy.maps.at(-1), expected);
    assert(Buffer.byteLength(battle.packedEtherMap) < Buffer.byteLength(battle.etherMap) / 5);
  }
});

test("new boss clients can also receive ether coordinates outside the packed range", () => {
  class ExtendedBattle extends JokerBattle {
    naturalPickup(i) { return {...super.naturalPickup(i), x: i ? 65536 : 0.25}; }
  }
  const room = new ExtendedBattle([], 1000);
  assert.equal(room.packedEtherMap, null);
  const map = JSON.parse(room.etherMap).etherMap;
  assert.equal(map[0].x, 0.25);
  assert.equal(map[1].x, 65536);
});

test("large stalls resume with at most six physics substeps and wall-clock deadlines",()=>{
 const b=make();let steps=0;b.advance=()=>{steps++};const now=b.last+30000;b.step(now);
 assert(steps>0&&steps<=6);assert.equal(b.last,now);
});
test("queued pickups are reserved, released on failure and credited exactly once after commit",()=>{
 const b=make(),p=b.players[0],f=b.food[0];b.forming=true;
 for(const food of b.food)food.returnsAt=Infinity;
 f.returnsAt=0;Object.assign(p,{x:f.x,y:f.y});
 let resolve,requests=0;b.queueNatural=(_p,amount,cb)=>{requests++;assert(amount>0);resolve=cb;};
 b.collectFood(p,1000);b.collectFood(p,1010);assert.equal(requests,1);assert.equal(p.mass,1000);
 resolve(false);assert(!f.reserved&&!f.returnsAt);
 b.collectFood(p,1020);resolve(true);assert(p.mass>1000 && f.returnsAt>1020);
 b.collectFood(p,1030);assert.equal(requests,2);
});

test("compact snapshots initialize new peers and replace the roster on splits",()=>{
  const b=make(),p=b.players[0],frames=[];
  const ws={readyState:1,bufferedAmount:0,compactJoker:true,send:s=>frames.push(JSON.parse(s))};
  b.tokens=new Map([[p.id,"token"]]);
  const send=()=>JokerEvent.prototype.send.call({peers:new Map([[p.id,ws]])},b,{now:1000},true);
  send();send();assert.equal(frames.filter(f=>f.roster).length,1);
  b.split(p,1200);send();assert.equal(frames.filter(f=>f.roster).length,2);
  const wire=require("../../public/shared/joker-wire"), original=b.view(1000);
  const restored=wire.expand(frames.at(-1).battleFrame,frames.filter(f=>f.roster).at(-1).roster);
  assert.deepEqual(restored.players.map(p=>p.parts.map(c=>c.id)),original.players.map(p=>p.parts.map(c=>c.id)));
  assert.equal(restored.hp,original.hp);
  for(const [i,player] of original.players.entries())for(const [j,cell] of player.parts.entries())
    assert(Math.abs(cell.x-restored.players[i].parts[j].x)<=.051);
});

for(const motionVersion of [1,2,3,4])
test("boss frame updates match complete snapshots after skips, splits and reconnects, motion " + motionVersion,()=>{
  const wire=require("../../public/shared/joker-wire");
  const room=make(2),[a,b]=room.players;
  room.tokens=new Map([[a.id,"a"],[b.id,"b"]]);
  function client(sparseJoker = true){
    return {readyState:1,bufferedAmount:0,compactJoker:true,deltaJoker:true,sparseJoker,
      send(text){
        const msg=JSON.parse(text);
        if(msg.roster){this.receivedRoster=msg.roster;this.kept=!!msg.keepWireState;if(!this.kept)this.state=null;}
        if(msg.rosterEdit){
          assert(this.editsRoster && this.state);
          this.receivedRoster=JSON.parse(wire.applyRosterEdit(JSON.stringify(this.receivedRoster),msg.rosterEdit));
          this.editCount=(this.editCount||0)+1;
        }
        if(msg.battleUpdate){
          this.update=msg.battleUpdate;
          this.state=wire.readUpdate(this.update,this.state);
          assert(this.state);
          this.battle=wire.expand(this.state.frame,this.receivedRoster);
        }
      }};
  }
  const first=client(),second=client(),peers=new Map([[a.id,first],[b.id,second]]);
  second.motionJoker=true;second.editsRoster=true;
  second.compactStepsJoker=motionVersion>=2;
  second.relativeBodyJoker=motionVersion>=3;
  second.foodStepsJoker=motionVersion===4;
  function send(at){
    JokerEvent.prototype.send.call({peers},room,{now:at},true);
    const expected=wire.pack(room.view(at));
    const full=wire.expand(JSON.parse(JSON.stringify(expected.frame)),JSON.parse(expected.roster));
    for(const peer of peers.values())if(!peer.bufferedAmount)assert.deepEqual(peer.battle,full);
  }
  send(1000);
  send(1100);
  assert.equal(second.update.motion,motionVersion);
  assert(!Object.hasOwn(first.update,"context"));
  assert.equal(first.update.players[0].length,3);
  second.bufferedAmount=65536;
  a.damage+=10;
  room.ruby.x+=1;
  send(1200);
  assert.equal(first.update.players[0].length,4);
  assert.deepEqual(first.update.players[0][3], [{damage:a.damage}]);
  assert.deepEqual(first.update.context, [{ruby:room.ruby}]);
  second.bufferedAmount=0;
  send(1300);
  assert(second.update.context);
  assert.equal(second.update.motion,undefined);
  room.split(a,1400);
  send(1400);
  assert.equal(second.editCount,1);
  a.name="Север ❄️🐿️";
  send(1410);
  assert.equal(second.receivedRoster[0].name,a.name);
  second.bufferedAmount=65536;
  a.name="Север 🐾";
  send(1420);
  const sentEdits=second.editCount;
  second.bufferedAmount=0;
  send(1430);
  assert.equal(second.editCount,sentEdits);
  assert.equal(second.kept,false);
  assert.equal(second.receivedRoster[0].name,a.name);
  assert(first.kept);
  peers.set(b.id,client(false));
  send(1500);
  assert(peers.get(b.id).update.context);
  room.players.reverse();
  send(1600);
  assert(first.kept);
  assert.equal(peers.get(b.id).kept,false);
  first.bufferedAmount=65536;
  room.players.reverse();
  send(1700);
  first.bufferedAmount=0;
  send(1800);
  assert(!first.kept);
  assert(first.update.context && !Array.isArray(first.update.context));
  assert.equal(wire.readUpdate({players:[[1,2,[]]]},null),null);
  assert.equal(wire.readUpdate({context:[{count:1}],players:[],shots:[]},null),null);
});

test("motion frames restore changed food, single cell centres, reordered shots and numeric IDs exactly",()=>{
  const wire=require("../../public/shared/joker-wire");
  const first={id:"r",hp:10,boss:{x:0,y:0},bossParts:[],rays:[],ropes:[],
    players:[{x:1,y:2,parts:[[1,2,30,6]],shield:"gold"}],
    shots:[{id:8,x:7,y:3,kind:"rocket"},{id:"b",x:5,y:9,kind:"fire"}],
    food:[[1,2,4,"a",5,null,null],[4,5,3,"b",1,1,null]]};
  const second={...first,players:[{x:2,y:2,parts:[[2,2,30,6]],shield:null}],
    shots:[{id:"b",x:8,y:4,kind:"fire"},{id:0,x:2,y:1,kind:"hook"},{id:8,x:9,y:4,kind:"rocket"}],
    food:[[1,2,4,"a",5,null,null],[7,8,3,"b",1,1,null],[1,5,6,"new",9,3,null]]};
  const base=wire.updates(first),now=wire.updates(second,base.keys);
  const wireCopy=x=>JSON.parse(JSON.stringify(x));
  const oldState=wire.readUpdate(wireCopy(base.full));
  const delta=wire.motionUpdate(wire.sparseUpdate(now.delta,base.keys),wire.motionBase(first));
  assert.deepEqual(delta.food.slice(0,2),[0,[7,8]]);
  assert.deepEqual(delta.shots.map(s=>s[0]),[1,[0],0]);
  assert.equal(wire.readUpdate(wireCopy(delta),null),null);
  assert.deepEqual(wire.readUpdate(wireCopy(delta),oldState).frame,wire.readUpdate(wireCopy(now.full)).frame);
  const last=wire.updates(second,now.keys),same=wire.motionUpdate(wire.sparseUpdate(last.delta,now.keys),wire.motionBase(second));
  assert.equal(same.food,undefined);
  const current=wire.readUpdate(wireCopy(now.full));
  assert.deepEqual(wire.readUpdate(wireCopy(same),current).frame,current.frame);
});
test("short signed body steps preserve the published body and fall back outside their domain",()=>{
  const wire=require("../../public/shared/joker-wire");
  const makeFrame=(x,y,mass)=>({players:[{x,y,parts:[[x,y,mass,6]]}],shots:[],food:[]});
  const copy=value=>JSON.parse(JSON.stringify(value));
  for(const [from,x,y,mass,packed] of [
    [100,74.4,125.5,30,true],[100,125.5,74.4,30,true],[1,1.1,.9,30,true],
    [100,74.3,125.6,30,false],[1.23,1.5,2,30,false],[1,1.22,2,30,false],
    [5,4,3,40,false],[0,-2.5,4.8,30,true],
  ]){
    const before=makeFrame(from,from,30),after=makeFrame(x,y,mass);
    const baseline=wire.updates(before), state=wire.readUpdate(copy(baseline.full));
    const next=wire.updates(after,baseline.keys);
    const sparse=wire.sparseUpdate(next.delta,baseline.keys);
    const packet=wire.motionUpdate(sparse,wire.motionBase(before),true);
    assert.equal(typeof packet.players[0][0][0]==="number",packed);
    const old=copy(state.frame);
    assert.equal(wire.readUpdate(copy(packet),null),null);
    assert.deepEqual(wire.readUpdate(copy(packet),state).frame,wire.readUpdate(copy(next.full)).frame);
    assert.deepEqual(state.frame,old);
    for(const bad of [-1,1.3,262145]){
      packet.players[0][0][0]=bad;
      assert.equal(wire.readUpdate(copy(packet),state),null);
    }
  }
});
test("relative body steps reset at stationary, resized and teleported parts and at player boundaries",()=>{
  const wire=require("../../public/shared/joker-wire");
  const row=parts=>({x:parts[0][0],y:parts[0][1],parts});
  const frame=parts=>({players:[row(parts),row(parts.slice().reverse())],food:[],shots:[]});
  const original=frame(Array.from({length:8},()=>[100,100,50,6]));
  const changed=frame([[74.4,125.5,50,6],[125.5,74.4,50,6],[100,100,50,6],[101,99,50,6],
    [95,95,52,7],[97,99,50,6],[180,180,50,6],[101,98,50,6]]);
  const copy=v=>JSON.parse(JSON.stringify(v));
  const prev=wire.updates(original),next=wire.updates(changed,prev.keys);
  const state=wire.readUpdate(copy(prev.full));
  const packet=wire.relativeBodyUpdate(wire.sparseUpdate(next.delta,prev.keys),wire.motionBase(original));
  const saved=copy(packet);
  assert.deepEqual(wire.readUpdate(copy(packet),state).frame,wire.readUpdate(copy(next.full)).frame);
  assert.deepEqual(copy(packet),saved);
  assert.deepEqual(state.frame,wire.readUpdate(copy(prev.full)).frame);
  assert.equal(wire.readUpdate(packet,null),null);
  for(const invalid of [-1,0.5,1023*1023+1]) {
    const bad=copy(packet);
    bad.players[0][2][0]=invalid;
    assert.equal(wire.readUpdate(bad,state),null);
  }
});
test("a status field removed from the next sparse frame disappears from the decoded state",()=>{
  const wire=require("../../public/shared/joker-wire");
  const context={id:"room",old:true},status={hp:3,old:true};
  const previous=wire.readUpdate({context,players:[[1,2,[],status]],shots:[]});
  const next=wire.sparseUpdate({context:{id:"room"},players:[[2,3,[],{hp:3}]],shots:[]},
    {contextKey:JSON.stringify(context),playerKeys:[JSON.stringify(status)]});
  const actual=wire.readUpdate(next,previous);
  assert.deepEqual(actual.context,{id:"room"});
  assert.deepEqual(actual.statuses,[{hp:3}]);
  assert.deepEqual(previous.statuses,[{hp:3,old:true}]);
});
