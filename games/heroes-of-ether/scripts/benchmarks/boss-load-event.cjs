"use strict";

const assert = require("node:assert/strict");

function selectedBoss(value = process.env.LOAD_BOSS_EVENT || "joker") {
  assert(["winter", "joker"].includes(value), "Unsupported synthetic boss event");
  const winter = value === "winter";
  const path = winter ? "winter-bustle" : "joker";
  return {key:value, winter, api:"/api/" + path, socket:"/ws/" + path,
    eventId:winter ? path : "joker-and-magician"};
}

function checkWinterResult(proof, final, room) {
  const r = final.lastResult;
  assert.equal(final.id, proof.profileId);
  assert.equal(r.id, room);
  assert.equal(r.runId, proof.runId);
  assert(Number.isSafeInteger(r.damage) && r.damage >= 0);
  assert(Number.isSafeInteger(r.rank) && r.rank >= 1 && r.rank <= 15);
  assert(Number.isSafeInteger(r.fieldTokens) && r.fieldTokens >= 0 && r.fieldTokens <= 3);
  assert.equal(typeof r.timedOut, "boolean");
  assert.equal(r.factor, proof.mittenUntil > r.at ? 3 : 1);
  assert.equal(r.base, r.damage > 0 ? 5 + ([3,2,1][r.rank - 1] || 0) : 0);
  if (!r.damage) assert.equal(r.fieldTokens, 0);
  assert.equal(r.tokens, (r.base + r.fieldTokens) * r.factor);
  const won = r.damage > 0 && !r.timedOut;
  assert.equal(r.nuts, won ? 10 * r.factor : 0);
  assert.equal(r.snowballs, r.nuts);
  assert.equal(final.snowTokens, proof.snowTokens + r.tokens);
  proof.snowTokens = final.snowTokens;
  proof.nuts += r.nuts;
  proof.snowballs += r.snowballs;
  proof.wins += Number(won);
  proof.results.push({room:r.id, rank:r.rank, tokens:r.tokens, nuts:r.nuts, snowballs:r.snowballs,
    damage:r.damage, timedOut:r.timedOut});
}

function verifyWinterInventory(proof, player) {
  const state = player.winterBustle?.runs?.[proof.runId];
  assert.equal(state?.snowTokens || 0, proof.snowTokens);
  assert.equal(state?.stats?.wins || 0, proof.wins);
  assert.equal(player.inventory.nut || 0, proof.nuts);
  assert.equal(player.inventory.snowball || 0, proof.snowballs);
  assert.equal(player.inventory.rocket, proof.initialRockets - proof.acceptedRockets);
  const last = proof.results.at(-1);
  if (last) {
    const saved = player.winterBustle.lastResult;
    assert.equal(saved.id, last.room);
    assert.equal(saved.runId, proof.runId);
    for (const key of ["rank","tokens","nuts","snowballs","damage","timedOut"])
      assert.equal(saved[key], last[key]);
  }
}

module.exports = {selectedBoss, checkWinterResult, verifyWinterInventory};
