"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {Arena,radiusForMass}=require("../../src/server/arena/arena-simulation");
const {BOOSTERS}=require("../../src/server/boosters/booster-catalog");
const {JokerBattle,HP}=require("../../src/server/events/joker-and-magician/joker-battle");
const catalog=require("../../src/server/events/joker-and-magician/joker-loadout").catalog;
function place(p,x,y,mass){
  Object.assign(p,{x,y,targetX:x,targetY:y,aimX:x,aimY:y,level:120,protectedUntil:0,
    guardUntil:0,mass,radius:radiusForMass(mass)});
}
function pair(){
  const battle=new JokerBattle([{id:"a"},{id:"b"}],1000,()=>.5);
  const normal=new Arena({world:battle.physics.world,etherCount:0,random:()=>.5});
  normal.maxParts=battle.physics.maxParts; // The event caps both manual and forced splits at eight.
  for(const [i,p] of battle.players.entries()){
    place(p,400+300*i,450,800);
    place(normal.addPlayer(1000,p.id),p.x,p.y,p.mass);
  }
  return {battle,normal};
}
function shotState(combat){
  return combat.snapshot().map(({boosterId,x,y,dx,dy,landed,moving,motionVersion})=>({boosterId,x,y,dx,dy,landed,moving,motionVersion}));
}
test("every inventory projectile uses ordinary flight, contacts, arming, walls and cooldown during warmup",()=>{
  for(const item of catalog.values()){
    if(!(item.flightMs||item.kind==="vortex"))continue;
    const {battle,normal}=pair(),p=battle.players[0],a=normal.players.get(p.id);
    battle.forming=true;
    const t=1100,aim={aimX:1150,aimY:450};
    battle.aim(p,aim.aimX,aim.aimY,t);
    a.targetX=aim.aimX;a.targetY=aim.aimY;a.lastMoveAt=t;
    normal.prepareBooster(a.id,{boosterId:item.id,spawnSerial:a.spawnSerial,...aim},t)();
    battle.prepareUse(p,item.id,t,aim.aimX,aim.aimY)();
    assert.equal(p.itemReady[item.id],a.boosterItemReadyAt[item.id],item.id);
    for(let at=t;at<=t+5500;at+=100){
      normal.combat.update(at);battle.physics.combat.update(at);
      assert.deepEqual(shotState(battle.physics.combat),shotState(normal.combat),item.id+" at "+at);
      const v=battle.players[1],other=normal.players.get(v.id);
      assert.deepEqual(battle.bodies(v).map(b=>b.mass),normal.bodies(other).map(b=>b.mass),item.id);
      assert.deepEqual(v.effects,other.effects,item.id);
    }
    assert.equal(battle.hp,HP);
  }
});
test("rocket hits the nearer player in a live fight, while a piercing fire shot can reach both",()=>{
  for(const id of ["rocket","fire"]){
    const {battle}=pair(),[a,b]=battle.players;
    battle.boss.x=1200;battle.boss.y=450;battle.tactics.parts[0].x=1200;
    battle.prepareUse(a,id,1100,1500,450)();
    for(let at=1100;at<=4100;at+=50)battle.physics.combat.update(at);
    if(id==="rocket"){assert(b.parts.length>1);assert.equal(a.damage,0);}
    else{assert(b.mass<800);assert.equal(a.damage,4500);}
  }
});
test("warmup casts debit once across the start and lasers respect available event mass",()=>{
  const {battle}=pair(),[p,v]=battle.players;battle.forming=true;
  place(p,400,450,9999);place(v,400+p.radius+150,450,800);
  battle.aim(p,1200,450,1100);battle.prepareUse(p,"laser",1100,1200,450)();
  for(const at of [1100,1200,1300])battle.physics.combat.update(at);
  assert.equal(p.mass,10000);assert.equal(v.mass,799);assert.equal(p.uses.laser,1);
  battle.begin(1300);assert.equal(p.uses.laser,1);assert.throws(()=>battle.prepareUse(p,"laser",1400,1200,450));
});

test("mass decay, idle input and joystick release follow the same rules as on the ordinary arena",()=>{
  const {battle,normal}=pair(),p=battle.players[0],a=normal.players.get(p.id);
  battle.forming=true;
  for(const f of battle.food)f.returnsAt=Infinity;
  for(const player of [p,a])player.nextMassDecayAt=1500;
  battle.aim(p,1000,450,1100);
  normal.handleInput(a.id,{type:"move",x:1000,y:450},1100);
  normal.decayMass(a,4000);normal.moveActivePlayer(a,4000,1);
  battle.advance(4000,0.05);
  assert.equal(p.mass,a.mass);assert(p.mass<800);
  assert(p.stopped&&a.stopped);
  battle.aim(p,1000,450,4100,true);
  normal.handleInput(a.id,{type:"move",x:1000,y:450,keepDirection:true},4100);
  assert.deepEqual(p.moveDirection,a.moveDirection);
  for(const arena of [battle.physics,normal])arena.handleInput(p.id,{type:"stop",spawnSerial:arena.players.get(p.id).spawnSerial},4150);
  assert.equal(p.moveDirection,null);assert(p.stopped&&a.stopped);
});

test("Joker rockets split players, hooks pull toward the caster and radial rays drain exposed bodies",()=>{
  for (const id of ["rocket","hook","laser"]) {
    const {battle}=pair(), p=battle.players[0], part=battle.tactics.parts[0], combat=battle.physics.combat;
    Object.assign(part,{x:1100,y:1000});
    place(p,part.x+battle.tactics.radius(part)+125,part.y,800);
    battle.hp-=500;
    if(id==="laser")combat.radialLasers(part,0,1100,1950);
    else battle.tactics.volley(part,p,id,1,0,1100);
    const start=p.x, before=battle.hp;
    for(let at=1100;at<1900;at+=50) {
      combat.update(at);
      if(id==="hook")combat.movePull(p,at);
    }
    if(id==="rocket")assert(p.parts?.length>1);
    if(id==="hook")assert(p.x<start-30);
    if(id==="laser"){
      assert(p.mass<800);assert.equal(battle.hp-before,800-p.mass);
      assert(combat.laserSlowed.has(p));
      combat.update(2000);assert(!combat.laserSlowed.has(p));
    }
  }
});

test("event equipment mirrors usable ordinary boosters except potions, and the field has no thorns",()=>{
  assert.deepEqual([...catalog.keys()].sort(),[...BOOSTERS.values()].filter(item=>item.ready&&item.kind!=="potion").map(item=>item.id).sort());
  const {battle}=pair();
  assert.equal(battle.physics.hazards?.items.length || 0,0);
  assert(battle.elixirs.length>0);
});

test("winter pickup relocates away from the previous token, including when a player stands at the centre",()=>{
  for(const sample of [0,.5,.999999]){
    const battle=new JokerBattle([],1000,()=>sample,undefined,"winter");
    let last={x:battle.width/2,y:battle.height/2};
    for(let i=0;i<20;i++){
      const next=battle.spawnRuby(last);
      assert(Math.hypot(next.x-last.x,next.y-last.y)>=.4*Math.hypot(battle.width,battle.height));
      assert(next.x>0 && next.x<battle.width && next.y>0 && next.y<battle.height);
      last=next;
    }
  }
});
test("boss shield feedback records the player whose shield actually blocked a projectile",()=>{
  const {battle}=pair(),[shooter,target]=battle.players;
  battle.forming=true;
  battle.prepareUse(target,"golden_shield",1100,target.x,target.y)();
  assert.equal(battle.shieldHits.size,0);
  battle.prepareUse(shooter,"rocket",1150,target.x,target.y)();
  for(let t=1150;t<=3600;t+=50)battle.physics.combat.update(t);
  assert.deepEqual([...battle.shieldHits],[[target.id,target.life]]);
});
