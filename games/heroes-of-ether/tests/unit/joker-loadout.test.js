"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { ArenaBoosterQueue } = require("../../src/server/profiles/arena-booster-queue");
const { JokerEvent } = require("../../src/server/events/joker-and-magician/joker-event");
const { JokerBattle, SHOTS } = require("../../src/server/events/joker-and-magician/joker-battle");
const kit = require("../../src/server/events/joker-and-magician/joker-loadout");
const abilities = require("../../src/server/events/joker-and-magician/joker-abilities");

test("event loadout enforces ownership, levels, swaps, Premium and excludes potions",()=>{
  const profile={level:1, inventory:{rocket:2,candy:6,fire:5,alchemy_strength:3},quickSlots:["candy"]};
  assert.equal(kit.selected(profile)[0],"candy");
  kit.equip(profile,1,"rocket",100);
  kit.equip(profile,0,"rocket",100);
  assert.deepEqual(kit.selected(profile).slice(0,2),["rocket","candy"]);
  assert.deepEqual(profile.quickSlots,kit.selected(profile));
  for(const args of [[2,"axe"],[2,"alchemy_strength"],[2,"fire"],[4,"rocket"],[5,"rocket"]])
    assert.throws(()=>kit.equip(profile,...args,100));
  profile.level=12;profile.account={vipUntil:10000,premiumUntil:0};kit.equip(profile,4,"fire",100);
  assert.throws(()=>kit.equip(profile,5,"rocket",100));
  profile.account.premiumUntil=500;kit.equip(profile,5,"rocket",100);
  assert.throws(()=>kit.equippedItem(profile,kit.selected(profile),5,500));
});

test("an ongoing fight admits late entrants until full and reopens a vacant seat",()=>{
  let at=1000;
  const event=new JokerEvent({data:{profiles:{}},transactWorld(){},transactProfile(){}},{active:()=>({id:"one",manifest:{contentPack:"joker-v1"}})},()=>at);
  try {
    const join=i=>event.join({id:"p"+i,name:"hero "+i,level:1,inventory:{}},"token"+i);
    join(0);const room=event.positions.get("p0"),p=room.players[0];assert(room.forming);
    for(const vial of room.elixirs)vial.returnsAt=Infinity;
    room.elixirs[0]={x:p.x,y:p.y,returnsAt:0};const x=p.x;room.aim(p,x+250,p.y);at+=100;event.tick();
    assert(p.x>x);assert.equal(p.stacks,1);assert.equal(p.damage,0);assert(room.shoot(p,"rocket",at));
    for(let i=1;i<12;i++)join(i);
    at+=100;event.tick();assert(room.forming);
    assert.equal(event.nextRoom("one",at),room);
    at=room.deadline;
    for(const entry of event.waiting.values())entry.seen=at;
    // Keep this controlled pickup from respawning during the skipped minute.
    room.elixirs[0].returnsAt=Infinity;
    event.tick();
    assert(!room.forming);assert.equal(room.players.length,12);assert.equal(room.castAt,at+30000);
    const deadline=room.fightEndsAt, health=room.hp-3000;room.hp=health;
    at+=1000;join(12);join(13);join(14);
    assert.equal(event.positions.get("p12"),room);assert(!event.waiting.has("p12"));
    assert.equal(room.players.length,15);assert.equal(room.hp,health);assert.equal(room.fightEndsAt,deadline);
    assert.equal(room.players.at(-1).damage,0);assert.equal(room.players.at(-1).guardUntil,at+4500);
    join(15);const next=event.positions.get("p15");assert.notEqual(next,room);assert(next.forming);
    event.leave("p12");join(16);assert.equal(event.positions.get("p16"),room);
    assert.equal(room.players[0],p);assert.equal(p.stacks,1);
    at=deadline;join(17);assert.notEqual(event.positions.get("p17"),room);
  } finally {event.close();}
});

test("inventory debit, action and record are idempotent across retries; specials do not use inventory",()=>{
  let now=50000;
  const store=new ProfileStore({now:()=>now}),{token}=store.open(),p=store.find(token);
  p.inventory.candy=3;p.inventory.rocket=10;p.quickSlots=["candy"];
  p.account=require("../../src/server/accounts/account-benefits").fresh();p.account.vipUntil=now+100000;
  const ev=new JokerEvent(store,{active:()=>({id:"one",manifest:{contentPack:"joker-v1"}})},()=>now);
  ev.actions=new ArenaBoosterQueue(store);const messages=[];
  const ws={readyState:1,bufferedAmount:0,send:x=>messages.push(JSON.parse(x)),close(){}};
  try{
    ev.join(p,token);const room=ev.positions.get(p.id),actor=room.players[0];ev.peers.set(p.id,ws);
    room.begin(now);const initial=actor.mass;
    const send=(key,item,extra={})=>({x:0,y:0,room:room.id,life:actor.life,requestId:randomUUID(),key,item,...extra});
    ev.activate(room,actor,send("A","rocket"),ws);assert(messages.at(-1).error);assert.equal(store.find(token).inventory.rocket,10);
    const cmd=send("A","candy"),record=p.progress.boosterUses;ev.activate(room,actor,cmd,ws);ev.activate(room,actor,cmd,ws);
    assert.equal(store.find(token).inventory.candy,2);assert.equal(store.find(token).progress.boosterUses,record+1);assert.equal(actor.mass,initial+150);
    actor.accessoryAbilities.stock=[{accessoryId:"hat",boosterId:"rocket",count:1}];
    const temporary=send("E","rocket");ev.activate(room,actor,temporary,ws);ev.activate(room,actor,temporary,ws);
    assert.equal(actor.accessoryAbilities.stock[0].count,0);assert.equal(room.physics.combat.shots.length,1);assert.equal(store.find(token).inventory.rocket,10);
    ev.activate(room,actor,send("T","turbo",{sequence:1,active:true}),ws);assert(actor.turbo.active);
    now+=1500;abilities.turbo.update(actor,now);assert.equal(actor.turbo.usedMs,1500);
    ev.activate(room,actor,send("Z","alchemy_strength"),ws);assert(messages.at(-1).error);
  } finally {ev.close();}
});

for (const eventKey of ["joker", "winter"]) {
  test(eventKey + " equipment spends the entire inventory, including the last item exactly once", t => {
    let now = Date.UTC(2026, 1, 1);
    const store = new ProfileStore({persist: false, now: () => now});
    t.after(() => store.close());
    const {token} = store.open(), profile = store.find(token);
    const formerLimit = require("../../src/server/arena/arena-simulation").boosterLimitForLevel(profile.level);
    const stock = formerLimit + 2;
    profile.inventory.rocket = stock;
    profile.quickSlots = ["rocket"];
    const manifest = require("../../config/event-manifests/" + (eventKey === "winter" ? "winter-bustle" : "joker-and-magician") + ".json");
    const run = {id:"test-run", startsAt:now, endsAt:now + 3600000, manifest};
    const events = {active: () => run, data: {runs:[run], revision:0}};
    const rules = eventKey === "winter" ? {...require("../../src/server/events/winter-bustle/winter-bustle"), key:"winter"} : undefined;
    const event = new JokerEvent(store, events, () => now, rules);
    t.after(() => event.close());
    event.actions = new ArenaBoosterQueue(store);
    const packets = [];
    const ws = {readyState:1, bufferedAmount:0, send:raw => packets.push(JSON.parse(raw)), close(){}};
    event.join(profile, token);
    const room = event.positions.get(profile.id), player = room.players[0];
    room.begin(now);
    event.peers.set(player.id, ws);
    const hud = () => abilities.hud(player,store.find(token),now).find(s => s.key === "A").count;
    const command = () => ({key:"A", item:"rocket", room:room.id, life:player.life, requestId:randomUUID(), x:0, y:0});
    assert.equal(hud(), stock);
    let last;
    for (let remaining = stock; remaining > 0; remaining--) {
      now += 1000;
      last = command();
      event.activate(room, player, last, ws);
      assert.equal(packets.at(-1).error, null);
      assert.equal(hud(), remaining - 1);
      assert.equal(store.find(token).inventory.rocket || 0, remaining - 1);
    }
    event.activate(room, player, last, ws);
    assert.equal(packets.at(-1).error, null);
    now += 1000;
    event.activate(room, player, command(), ws);
    assert(packets.at(-1).error);
    assert.equal(hud(), 0);
    assert.equal(player.uses.rocket, stock);
  });
}

test("every event weapon applies its configured boss damage or control under its own trigger",()=>{
  const expected={"rocket":500,"snowball":500,"axe":2000,"fire":4500,"warheads":500,"freeze":0,"stone":0,"web":0,"lock":0,"hook":0,"harpoon":0,"glove":0,"mine":1500,"knuckles":3500,"fire_sword":2250,"poison":1000,"mega_poison":1500,"laser":12,"vortex":0,"ice_shield":0,"awl":50,"magician_card":500,"pet_fire":4500,"pet_claw":50,"pet_glove":1750};
  assert.deepEqual(Object.fromEntries(Object.entries(SHOTS).map(([id,s])=>[id,s.damage])),expected);
  for(const [id,s] of Object.entries(SHOTS)){
    const b=new JokerBattle([{id:"a",name:"a"}],1000,()=>.5),p=b.players[0];
    Object.assign(p,{x:b.boss.x-180,y:b.boss.y,guardUntil:200000,stacks:3,level:120});
    b.aim(p,id==="mine"?p.x-250:b.boss.x,b.boss.y);assert(b.shoot(p,id,1100),id);assert.equal(p.stacks,s.damage?2:3,id);
    // Traps must finish their real flight and arm before the boss can trigger them.
    for(let at=1150;at<=6500;at+=50){
      if(s.trap){const fired=b.physics.combat.shots[0];if(fired){b.boss.x=fired.x;b.boss.y=fired.y;}}
      b.advance(at,.05);
    }
    assert.equal(p.damage>0,s.damage>0,id);
  }
});

test("boss poison hits deal one tick per second and stop at four or eight ticks", () => {
  for (const [id, seconds, damage] of [["poison", 4, 1000], ["mega_poison", 8, 1500]]) {
    const hitAt = 1000;
    const battle = new JokerBattle([{id: "attacker", name: "hero"}], hitAt, () => 0.5);
    const player = battle.players[0];
    const hpBefore = battle.hp;
    battle.impact({boosterId: id, damage: battle.weapons[id].damage}, battle.boss, hitAt, player);
    for (let elapsed = 50; elapsed <= (seconds + 2) * 1000; elapsed += 50) {
      battle.advance(hitAt + elapsed, 0.05);
      const total = Math.min(Math.floor(elapsed / 1000), seconds) * damage;
      assert.equal(player.damage, total, id);
      assert.equal(battle.hp, hpBefore - total, id);
    }
    assert.equal(battle.burns.length, 0, id);
  }
});
