"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { temporary } = require("../temp");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { EventManager } = require("../../src/server/events/event-manager");
const { Arena } = require("../../src/server/arena/arena-simulation");
const { prepareRoomStep, finishRoomStep } = require("../../src/server/arena/room-step");
const { XP_DENOMINATOR } = require("../../src/server/arena/mass-accrual");

function fixture(t, options = {}) {
  let time = Date.UTC(2026, 11, 11, 12);
  const now = () => time, filePath = path.join(temporary(t, "winter-spouses"), "profiles.json");
  const store = new ProfileStore({filePath, now, ...options}), events = store.events = new EventManager({now});
  const [a, b, outsider] = Array.from({length:3}, () => store.open());
  const profile = who => store.find(who.token);
  const social = (who, input) => store.socialAction(who.token, {requestId:randomUUID(), ...input});
  for (const [who, gender] of [[a,"male"], [b,"female"], [outsider,"male"]])
    store.transactProfile(who.token, randomUUID(), "setup", p => {
      p.wallet.coins = 30000;
      p.personal.gender = gender;
    });
  function marry(from, to) {
    social(from, {action:"invite", targetId:to.profile.id, name:profile(to).name});
    social(to, {action:"accept", invitationId:profile(to).social.invitations[0].id});
  }
  marry(a, b);
  function event(action, fields) {
    time += 60000;
    events.apply("test", action, {revision:events.data.revision, requestId:randomUUID(), ...fields});
    return events.active()?.id;
  }
  const gift = (from, to, extra) => social(from, {action:"gift", confirmed:true,
    giftId:"chocolates", targetId:to.profile.id, ...extra});
  const score = (who, runId, key) => profile(who).winterBustle?.runs[runId]?.stats[key] || 0;
  return {store, events, a, b, outsider, profile, social, marry, event, gift, score, filePath, now};
}

test("Winter exchange requires a gift each way in one marriage and launch, and pays both once", t => {
  const f = fixture(t), {a,b,outsider} = f;
  f.gift(a,b);
  const first = f.event("start", {eventId:"winter-bustle"});
  f.gift(b,a);
  assert.equal(f.score(a, first, "spouse_gifts"), 0);
  f.event("stop", {runId:first});
  const run = f.event("start", {eventId:"winter-bustle"});
  f.gift(a,b);
  f.gift(a,b);
  f.gift(b,b);
  f.gift(b,outsider);
  assert.equal(f.score(b, run, "spouse_gifts"), 0);
  f.social(a, {action:"divorce", targetId:b.profile.id, marriageAt:f.profile(a).social.marriage.at, confirmed:true});
  f.marry(a,b);
  f.gift(b,a);
  assert.equal(f.score(a, run, "spouse_gifts"), 0, "old marriage cannot supply the return gift");
  const receipt = randomUUID(), balances = [a,b].map(who => f.profile(who).greatness);
  const reverse = () => f.gift(a,b,{requestId:receipt, anonymous:true});
  const original = f.store.data, snapshot = structuredClone(original);
  const failure = t.mock.method(f.store, "save", () => { throw Error("storage failure"); });
  assert.throws(reverse, /storage failure/);
  assert.deepEqual(original, snapshot);
  failure.mock.restore();
  reverse();
  assert.equal(reverse().replay, true);
  for (const [i,who] of [a,b].entries()) {
    assert.equal(f.score(who, run, "spouse_gifts"), 1);
    assert.equal(f.profile(who).greatness, balances[i] + 25);
    assert.equal(f.score(who, first, "spouse_gifts"), 0);
  }
  f.gift(b,a); f.gift(a,b);
  assert.equal(f.score(a, run, "spouse_gifts"), 1);
  assert.equal(f.score(outsider, run, "spouse_gifts"), 0);
  const restored = new ProfileStore({filePath:f.filePath, now:f.now});
  for (const who of [a,b]) assert.equal(restored.find(who.token).winterBustle.runs[run].stats.spouse_gifts, 1);
  f.social(a, {action:"divorce", targetId:b.profile.id, marriageAt:f.profile(a).social.marriage.at, confirmed:true});
  f.marry(outsider,b);
  f.gift(b,outsider); f.gift(outsider,b);
  assert.equal(f.score(outsider, run, "spouse_gifts"), 1, "a spouse who already earned the degree can help a new partner");
  assert.equal(f.score(b, run, "spouse_gifts"), 1);
});

function room(f, id) {
  const arena = new Arena({etherCount:0}), current = {id, arena};
  prepareRoomStep(current, 1000, f.now(), f.store);
  function join(who) {
    const p = arena.addPlayer(1000);
    p.profileId = who.profile.id;
    f.store.startLife(p.profileId, p.lifeId);
    return p;
  }
  function leave(p) {
    f.store.applyArenaProgress(randomUUID(), [{type:"lifeEnded",profileId:p.profileId,lifeId:p.lifeId,
      reason:"left",durationSeconds:30}], f.now());
    arena.removePlayer(p.id);
  }
  function level(p) {
    const event = {type:"massAccrual", playerId:p.id, lifeId:p.lifeId, sequence:1, ruleVersion:9,
      xpUnits:500*XP_DENOMINATOR, xpMultiplier:1, killUnits:0};
    arena.progressEvents = [event];
    return finishRoomStep(current, 31000, f.store, []).progress.filter(e => e.type === "massAccrual");
  }
  return {join, leave, level, refresh:() => prepareRoomStep(current, 31000, f.now(), f.store)};
}

test("A winter level from a previous launch cannot complete the pair in a later launch", t => {
  const f = fixture(t), first = f.event("start", {eventId:"winter-bustle"});
  const arena = room(f, "alpha"), a = arena.join(f.a), b = arena.join(f.b);
  const apply = events => f.store.applyArenaProgress(randomUUID(), events, f.now());
  apply(arena.level(a));
  assert.equal(f.profile(f.a).social.marriage.winterLevelVisit.runId, first);
  f.event("stop", {runId:first});
  const second = f.event("start", {eventId:"winter-bustle"});
  arena.refresh();
  apply(arena.level(b));
  assert.equal(f.profile(f.b).social.marriage.winterLevelVisit.runId, second);
  for (const who of [f.a,f.b]) for (const run of [first,second]) assert.equal(f.score(who,run,"spouse_levels"),0);
});

test("Winter arena counts matching room visits only and awards both profiles in one journal write", async t => {
  const f = fixture(t, {journal:true, arenaProgressShards:2});
  try {
    const run = f.event("start", {eventId:"winter-bustle"}), arena = room(f, "alpha"), other = room(f, "beta");
    const apply = (actions, id=randomUUID()) => f.store.applyArenaGroup([{id, at:f.now(), progress:actions}]);
    let a = arena.join(f.a), b = other.join(f.b);
    const solo = arena.level(a);
    assert.equal(solo[0].winterLevelVisit, undefined);
    await apply(solo);
    other.leave(b);
    b = arena.join(f.b);
    await apply(arena.level(b));
    assert.equal(f.score(f.a, run, "spouse_levels"), 0, "an earlier solo level cannot complete the pair");
    arena.leave(a);
    a = arena.join(f.a);
    await apply(arena.level(a));
    assert.equal(f.score(f.b, run, "spouse_levels"), 0, "a repeat entry has a new visit even in the same room");
    arena.leave(b);
    arena.leave(a);
    a = arena.join(f.a);
    b = arena.join(f.b);
    const nearLevel = who => f.store.transactProfile(who.token, randomUUID(), "near-level", p => {
      p.progress.session.xp = p.progress.arenaXpTarget - p.progress.xp - 1;
    });
    nearLevel(f.a); nearLevel(f.b);
    const first = arena.level(a), second = arena.level(b);
    await apply(first);
    assert.equal(f.score(f.a, run, "spouse_levels"), 0);
    const original = f.store.data, before = structuredClone(original), receipt = randomUUID();
    const fail = t.mock.method(f.store, "flushArenaSnapshot", () => { throw Error("storage failure"); });
    await assert.rejects(async () => apply(second, receipt), /storage failure/);
    fail.mock.restore();
    assert.deepEqual(original, before);
    const [changed] = await apply(second, receipt);
    assert.deepEqual(new Set(changed), new Set([a.profileId,b.profileId]));
    assert.deepEqual(await apply(second, receipt), [[]]);
    await apply([...first,...second]);
    const saved = require("../../src/server/profiles/profile-journal").recover(f.filePath).data;
    for (const who of [f.a,f.b]) {
      assert.equal(f.score(who, run, "spouse_levels"), 1);
      assert.equal(Object.values(saved.profiles).find(p => p.id === who.profile.id).winterBustle.runs[run].stats.spouse_levels, 1);
    }
  } finally { await f.store.close(); }
});
