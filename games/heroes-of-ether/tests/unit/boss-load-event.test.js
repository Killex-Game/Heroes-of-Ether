"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {selectedBoss, checkWinterResult, verifyWinterInventory} = require("../../scripts/benchmarks/boss-load-event.cjs");

const initial = () => ({
  profileId:"synthetic", runId:"season", snowTokens:4, nuts:2, snowballs:3,
  initialRockets:20, acceptedRockets:3, wins:0, mittenUntil:100, results:[]
});

test("each synthetic party uses the matching event, API and socket", () => {
  for (const [boss, path] of [["joker","joker"],["winter","winter-bustle"]]) {
    const selection = selectedBoss(boss);
    assert.equal(selection.api, "/api/" + path);
    assert.equal(selection.socket, "/ws/" + path);
    assert.equal(selection.eventId, boss === "winter" ? path : "joker-and-magician");
  }
  assert.throws(() => selectedBoss("other"));
});

test("winter match receipts reconcile timeouts, the mitten boundary and victories with restored inventory", () => {
  const proof = initial();
  const events = [
    {id:"one", rank:2, at:80, damage:10, timedOut:true, factor:3, base:7, fieldTokens:2, tokens:27, nuts:0, snowballs:0},
    {id:"two", rank:1, at:100, damage:15, timedOut:false, factor:1, base:8, fieldTokens:1, tokens:9, nuts:10, snowballs:10},
    {id:"three", rank:15, at:150, damage:0, timedOut:false, factor:1, base:0, fieldTokens:0, tokens:0, nuts:0, snowballs:0}
  ];
  let balance = proof.snowTokens;
  for (const event of events) {
    const r = {...event, runId:proof.runId};
    balance += r.tokens;
    checkWinterResult(proof, {id:proof.profileId, snowTokens:balance, lastResult:r}, r.id);
  }
  const recovered = {inventory:{nut:12,snowball:13,rocket:17}, winterBustle:{
    runs:{season:{stats:{wins:1},snowTokens:40}},lastResult:{...events[2], runId:"season"}
  }};
  verifyWinterInventory(proof, recovered);
  for (const key of ["nut","snowball","rocket"]) {
    const changed = structuredClone(recovered);
    changed.inventory[key]++;
    assert.throws(() => verifyWinterInventory(proof, changed), assert.AssertionError);
  }
  for (const change of [{tokens:28},{nuts:30},{snowballs:30},{rank:0},{factor:1},{runId:"old"}]) {
    const r = {...events[0],runId:"season",...change};
    assert.throws(() => checkWinterResult(initial(), {id:"synthetic",snowTokens:4+r.tokens,lastResult:r},r.id), assert.AssertionError);
  }
});

test("boss lobbies only request actions available during that boss event", () => {
  const plan = require("../../scripts/benchmarks/realistic-lobby-plan.cjs");
  const actor = {slot:1};
  for (const [bossEvent,url] of [["joker","/api/joker"],["winter","/api/winter-bustle"]]) {
    const required = plan.required(false,bossEvent);
    assert(required.includes("boss-view"));
    assert.deepEqual(required.filter(name=>name.startsWith("roulette-")), []);
    assert.deepEqual(plan.extra(actor,13,{bossEvent}), ["boss-view",url]);
    assert.deepEqual(plan.extra(actor,14,{bossEvent}), ["profile","/api/profile"]);
  }
  assert.equal(plan.extra(actor,13)[0],"roulette-prepare");
});
