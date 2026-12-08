"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const path = require("node:path"), {randomUUID} = require("node:crypto");
const {temporary} = require("../temp");
const {ProfileStore} = require("../../src/server/profiles/profile-store");
const {OwnerAccess} = require("../../src/server/admin/owner-access");
const studio = require("../../src/server/admin/studio-mechanics");
const {defaults} = require("../../src/server/runtime/game-mechanics");
const alchemy = require("../../src/server/events/ether-alchemy/ether-alchemy");
const {JokerEvent} = require("../../src/server/events/joker-and-magician/joker-event");
const now = () => Date.UTC(2026,11,3,12);
function fixture(options = {}) {
  const store = new ProfileStore({now, ...options}), {token} = store.open(), owner = store.find(token);
  const access = new OwnerAccess({ownerId:owner.id});
  const update = (changes, extra = {}) => ({
    revision:studio.view(store).revision, requestId:randomUUID(), reason:"Проверка правил", changes, ...extra
  });
  const save = input => studio.apply(store,access,owner,input);
  return {store,token,owner,access,update,save};
}
test("mechanics edits enforce owner, integer bounds, revision and idempotency; failed storage is atomic", t => {
  const f = fixture(), initial = studio.view(f.store);
  assert.deepEqual(initial.values, defaults); assert.equal(initial.revision, 0);
  const edit = f.update({exchangeYield:7,jokerHealth:240000});
  assert.throws(() => studio.apply(f.store,f.access,{id:"staff"},edit), /владельцу/);
  assert.throws(() => f.save({...edit,reason:" "}), /причину/);
  assert.throws(() => f.save(f.update({unknown:2})), /Неизвестный/);
  assert.throws(() => f.save(f.update({exchangeYield:3})), /уже действуют/);
  for (const field of initial.fields) for (const value of [field.min-1,field.max+1,field.min + (field.step ?? 1)/2,"7",null]) {
    assert.throws(() => f.save(f.update({[field.id]:value})), /шаг/);
  }
  const committed = f.store.data;
  const failure = t.mock.method(f.store,"save",() => { throw Error("fixture disk failure"); });
  assert.throws(() => f.save(edit), /disk failure/); assert.equal(f.store.data, committed);
  failure.mock.restore();
  const result = f.save(edit), audit = f.store.data.administration.audit;
  assert.equal(result.values.exchangeYield,7); assert.equal(result.revision,1);
  assert.equal(result.eventId,audit.at(-1).id); assert.equal(audit.at(-1).reason,edit.reason);
  assert.deepEqual(audit.at(-1).before.values,{exchangeYield:defaults.exchangeYield,jokerHealth:defaults.jokerHealth});
  assert.equal(audit.at(-1).after.values.jokerHealth,240000);
  assert.equal(f.save({...edit,changes:{jokerHealth:240000,exchangeYield:7}}).eventId,result.eventId);
  assert.throws(() => f.save({...edit,reason:"Другая причина"}), /уже использован/);
  assert.throws(() => f.save({...edit,requestId:randomUUID()}), /уже изменились/);
  assert.equal(f.store.data.administration.audit.length,audit.length);
  for (const bad of [null, {version:1, revision:1, values:{}},
    {version:1, revision:1, values:{...defaults,jokerFightSeconds:-5}}]) {
    assert.throws(() => require("../../src/server/admin/moderation").validate({
      ...committed, administration:{...f.store.data.administration,studioMechanics:bad}
    }), /Повреждены настройки/);
  }
});
test("generator uses the displayed price and yield, preserves historic exchanges and restores the owner edit from WAL", async t => {
  let store;
  t.after(() => store?.close());
  const options = {filePath:path.join(temporary(t,"studio-mechanics"),"profiles.json"),journal:true};
  const f = fixture(options);
  store = f.store;
  f.store.transact(f.token,randomUUID(),"fixture",p => alchemy.creditNatural(p,150000));
  const wallet = f.store.find(f.token).wallet.bucks;
  const legacy = {action:"exchange",requestId:randomUUID()};
  alchemy.mutate(f.store,f.token,legacy);
  const edit = f.update({exchangeCost:1234,exchangeYield:8});
  f.save(edit);
  assert.equal(alchemy.mutate(f.store,f.token,legacy).replay,true);
  const shown = f.store.view(f.store.find(f.token)).alchemy;
  assert.deepEqual([shown.exchangeCost, shown.exchangeYield, shown.exchangeCount],[1234,8,40]);
  const command = {action:"exchange",requestId:randomUUID(),quote:{cost:1234,yield:8}};
  assert.throws(() => alchemy.mutate(f.store,f.token,{...legacy,requestId:randomUUID()}), /Курс обмена/);
  assert.throws(() => alchemy.mutate(f.store,f.token,{...command,quote:{cost:100000,yield:3}}), /Курс обмена/);
  assert.deepEqual(alchemy.mutate(f.store,f.token,command).exchange,command.quote);
  f.save(f.update({exchangeYield:23}));
  const restored = new ProfileStore({filePath:options.filePath,now});
  assert.equal(studio.view(restored).values.exchangeYield,23);
  assert.equal(studio.apply(restored,f.access,f.owner,edit).replay,true);
  const replay = alchemy.mutate(restored,f.token,command);
  assert.deepEqual(replay.exchange,{cost:1234,yield:8}); assert.equal(replay.replay,true);
  assert.equal(replay.profile.wallet.bucks,wallet+3+8);
  assert.equal(replay.profile.alchemy.natural,50000-1234);
  assert.equal(replay.profile.alchemy.exchangeYield,23);
  assert.throws(() => alchemy.mutate(restored,f.token,{...command,quote:{cost:1234,yield:23}}), /уже использован/);
});
test("new Joker rooms bind mechanics at creation for queue, late arrivals, damage cap, life, cast and battle deadlines", t => {
  const f = fixture();
  const run = {id:"run",startsAt:now(),manifest:{contentPack:"joker-v1"}};
  const event = new JokerEvent(f.store,{active:() => run},now);
  t.after(() => event.close());
  event.join(f.owner,f.token);
  const first = event.positions.get(f.owner.id);
  const settings = {jokerHealth:123456,jokerStartMass:2200,jokerFightSeconds:42,jokerCastSeconds:7,jokerWaitSeconds:11};
  f.save(f.update(settings));
  const second = f.store.open(), secondProfile = f.store.find(second.token);
  event.join(secondProfile,second.token);
  assert.equal(first,event.positions.get(secondProfile.id));
  assert.equal(first.players[1].mass,1000); assert.equal(first.deadline,now()+60000);
  first.begin(now()); assert.equal(first.fightEndsAt,now()+300000);
  assert.equal(first.view(now()).maxHp,480000);
  event.leave(f.owner.id); event.leave(secondProfile.id);
  event.join(f.owner,f.token);
  const next = event.positions.get(f.owner.id), player = next.players[0];
  assert.equal(next.deadline,now()+11000); assert.equal(player.mass,2200);
  assert.equal(next.view(now()).maxHp,123456);
  next.begin(now()); assert.equal(next.fightEndsAt,now()+42000); assert.equal(next.castAt,now()+7000);
  next.cast(next.castAt); assert.equal(next.castAt,now()+14000);
  player.guardUntil = 0; next.hp = next.maxHp-8;
  next.tactics.eat(player,now());
  assert.equal(next.hp,123456); assert.equal(player.dead,true);
  player.nextMassDecayAt = player.respawnAt + 1000;
  next.collectFood = () => {}; next.advance(player.respawnAt,0.05);
  assert.equal(player.dead,false); assert.equal(player.mass,2200);
  next.step(next.fightEndsAt); assert.equal(next.timedOut,true);
});

test("all damaging boss casts, including snowball, use their edited per-hit or per-tick values and leave existing rooms intact", () => {
  const {JokerBattle,SHOTS} = require("../../src/server/events/joker-and-magician/joker-battle");
  const f = fixture(), before = new JokerBattle([],1000);
  const weapons = Object.entries(SHOTS).filter(([,rule]) => rule.damage > 0);
  const changes = Object.fromEntries(weapons.map(([id],index) => ["damage_" + id, 70 + index]));
  f.save(f.update(changes));
  assert.equal(weapons.length,16);
  assert.ok(weapons.some(([id]) => id === "snowball"));
  for (const [id,rule] of weapons) {
    const room = new JokerBattle([{id:"player",name:"Герой"}],1000,() => 0.4,studio.view(f.store).values);
    const [player] = room.players, part = room.tactics.parts[0], combat = room.physics.combat;
    const t = 1100, value = changes["damage_" + id];
    Object.assign(player,{x:part.x-room.tactics.radius(part)-player.radius-35,y:part.y,level:120,stacks:2});
    room.aim(player,part.x,part.y,t);
    room.prepareUse(player,id,t,part.x,part.y)();
    assert.ok(combat.shots.length,id);
    assert.ok(combat.shots.every(s => s.damage === value*2),id);
    if (id === "laser") {
      combat.update(t+rule.period);
      assert.equal(player.damage,value*2,id);
    } else if (id === "rocket") {
      for (let at=t;at<=t+1200;at+=50) combat.update(at);
      assert.equal(player.damage,value*2,id);
    } else {
      const shots = [...combat.shots];
      for (const shot of shots) combat.impact(shot,combat.bossTarget,t,part);
      if (rule.ticks) {
        assert.equal(player.damage,0,id);
        assert.equal(room.burns[0].remaining,rule.ticks,id);
        combat.shots = []; player.respawnAt = t + rule.ticks * rule.period + 1000;
        for (let n=1;n<=rule.ticks;n++) room.advance(t+n*rule.period,0.05);
        assert.equal(player.damage,value*2*rule.ticks,id);
      } else {
        if (id === "warheads") assert.equal(shots.length,5);
        assert.equal(player.damage,value*2*shots.length,id);
      }
    }
    assert.equal(room.hp,room.maxHp-player.damage,id);
    assert.equal(before.weapons[id].damage,rule.damage,id);
  }
});

test("the room damage setting also applies when a shield reflects the boss's own rocket", () => {
  const {JokerBattle} = require("../../src/server/events/joker-and-magician/joker-battle");
  const room = new JokerBattle([{id:"defender"}],1000,() => .5,{...defaults,damage_rocket:73});
  const player = room.players[0], part = room.tactics.parts[0], combat = room.physics.combat;
  Object.assign(player,{x:part.x+room.tactics.radius(part)+player.radius+50,y:part.y,protectedUntil:0});
  player.effects.clan_shield = 5000;
  combat.bossVolley(part,0,"rocket",1100);
  for (let at=1100;at<=3500;at+=50) combat.update(at);
  assert.equal(player.damage,73); assert.equal(room.hp,room.maxHp-73);
});
test("all sixteen recipes can change ingredients and yield; the ordinary profile payload contains no recipe catalog", () => {
  const f = fixture(), editor = require("../../src/server/admin/studio-recipes");
  const recipes = require("../../src/server/events/ether-alchemy/alchemy-recipes");
  const original = JSON.stringify(f.store.view(f.store.find(f.token)));
  assert.equal(recipes.view(f.store.data).recipes.length,16);
  let revision = 0;
  for (const potion of alchemy.rules.potions) {
    const command = {id:potion.id,revision,requestId:randomUUID(),reason:"Проверка состава",yield:17,
      ingredients:[{id:"frost",count:4},{id:"dew",count:10}]};
    const saved = editor.apply(f.store,f.access,f.owner,command);
    assert.equal(saved.revision,++revision);
    const row = recipes.current(f.store.data,potion.id);
    assert.equal(row.revision,revision); assert.equal(row.yield,17);
    assert.deepEqual(row.ingredients,[{id:"dew",count:10},{id:"frost",count:4}]);
  }
  assert.equal(JSON.stringify(f.store.view(f.store.find(f.token))),original);
  const command = {id:"strength",revision,requestId:randomUUID(),reason:"Причина",yield:1,ingredients:[{id:"leaf",count:1}]};
  assert.throws(() => editor.apply(f.store,f.access,{id:"staff"},command),/владелец/);
  for (const extra of [{id:"x"},{reason:""},{revision:0},{yield:0},{yield:1001},{ingredients:[]},
    {ingredients:[{id:"leaf",count:1},{id:"leaf",count:2}]},{ingredients:[{id:"bad",count:4}]},
    {ingredients:[{id:"leaf",count:1.5}]}]) {
    assert.throws(() => editor.apply(f.store,f.access,f.owner,{...command,...extra}));
  }
  assert.throws(() => recipes.validate({version:1,revision:1,items:{invalid:{revision:1}}}),/Повреждён/);
});
test("brewing rejects an old quote before spending; a committed brew keeps its original payout on retry after restore", async t => {
  const editor = require("../../src/server/admin/studio-recipes");
  const {EventManager} = require("../../src/server/events/event-manager");
  let store;
  t.after(() => store?.close());
  const filePath = path.join(temporary(t,"studio-recipes"),"profiles.json"), f = fixture({filePath,journal:true});
  store = f.store;
  const manager = store.events = new EventManager({now});
  manager.apply("fixture","start",{eventId:"ether-alchemy",requestId:randomUUID(),revision:0});
  const runId = manager.active().id;
  store.transact(f.token,randomUUID(),"fixture",p => {
    alchemy.creditNatural(p,0);
    p.alchemy.ingredients = {mushroom:10,leaf:10,berries:10,amber:10};
  });
  const edit = {id:"strength",yield:7,ingredients:[{id:"leaf",count:4},{id:"amber",count:3}],
    revision:0,requestId:randomUUID(),reason:"Проверка варки"};
  const failure = t.mock.method(store,"save",() => { throw Error("disk failure"); });
  assert.throws(() => editor.apply(store,f.access,f.owner,edit),/disk failure/); failure.mock.restore();
  assert.equal(editor.view(store).revision,0);
  editor.apply(store,f.access,f.owner,edit);
  const p = () => store.find(f.token), input = {action:"brew",potionId:"strength",runId,requestId:randomUUID()};
  for (const quote of [undefined,{revision:0,yield:5},{revision:1,yield:5}]) {
    const before = JSON.stringify(p());
    assert.throws(() => alchemy.mutate(store,f.token,{...input,brewQuote:quote}),/Рецепт изменился/);
    assert.equal(JSON.stringify(p()),before);
  }
  input.brewQuote = {revision:1,yield:7};
  const brewed = alchemy.mutate(store,f.token,input);
  assert.deepEqual(brewed.brew,input.brewQuote);
  const day = require("../../src/server/rankings/event-leaderboards").dayAt(now());
  assert.equal(p().alchemy.dailyBrewed[runId][day],7);
  assert.equal(p().inventory.alchemy_strength,7); assert.deepEqual(p().alchemy.ingredients,{mushroom:10,leaf:6,berries:10,amber:7});
  editor.apply(store,f.access,f.owner,{...edit,yield:8,requestId:randomUUID(),revision:1});
  const restored = new ProfileStore({filePath,now}); restored.events = manager;
  assert.equal(editor.apply(restored,f.access,f.owner,edit).replay,true);
  assert.equal(editor.view(restored).revision,2);
  assert.equal(alchemy.mutate(restored,f.token,input).brew.yield,7);
  assert.deepEqual(restored.find(f.token).alchemy.ingredients,p().alchemy.ingredients);
  assert.equal(restored.find(f.token).inventory.alchemy_strength,7);
  assert.throws(() => alchemy.mutate(restored,f.token,{...input,brewQuote:{revision:2,yield:8}}),/номер уже использован/i);
});
