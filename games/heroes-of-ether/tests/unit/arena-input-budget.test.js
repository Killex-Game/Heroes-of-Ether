"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {ArenaInputBudget} = require("../../src/server/arena/input-budget");

test("Socket budgets refill monotonically and a server stall grants only movement", () => {
  const b = new ArenaInputBudget();
  b.refresh(100);
  for(let i = 0; i < 80; i++) assert.equal(b.take(), true);
  assert.equal(b.take(), false);
  b.refresh(125, 125, 2);
  assert.equal(b.take(), true);
  assert.equal(b.take(), false);
  assert.equal(b.take(true), true);
  b.refresh(110, 125, 2);
  assert.equal(b.take(true), true);
  assert.equal(b.take(true), false);
  b.refresh(150, 125, 2);
  assert.equal(b.take(), true);
  const joined = new ArenaInputBudget();
  joined.refresh(150, 125, 2);
  assert.equal(joined.catchUp, 0);
});

test("shedding is bounded during measured stalls and never grants another accepted command", () => {
  const b = new ArenaInputBudget();
  b.refresh(0);
  for (let i = 0; i < 80; i++) assert(b.take());
  assert.equal(b.discardReplaceable(), false);
  b.refresh(175, 175, 2);
  assert.equal(b.discardReplaceable(), false); // Consume catch-up before shedding.
  assert(b.take(true)); assert(b.take(true));
  for (let i = 0; i < 32; i++) assert(b.discardReplaceable());
  assert.equal(b.discardReplaceable(), false);
  b.refresh(176, 176, 0);
  assert.equal(b.discardReplaceable(), false); // Another stall cannot reset the discard window.
  for (let i = 0; i < 7; i++) assert(b.take());
  assert.equal(b.take(), false); // Discard did not refill the action budget.
  b.refresh(1176, 176, 0);
  assert.equal(b.discardReplaceable(), false);
});

test("late simulation ticks can shed replaceable inputs even if callbacks are still being serviced", () => {
  const b = new ArenaInputBudget();
  b.refresh(0);
  for (let i = 0; i < 80; i++) assert(b.take());
  for (let t = 25; t <= 300; t += 25) {
    b.refresh(t); // No individual input callback stall.
    assert(b.take());
  }
  assert.equal(b.discardReplaceable(), false);
  assert.equal(b.discardReplaceable(true), true);
  assert.equal(b.take(), false);
});

test("shedding requires an initialized clock and preserves the exact eight-token boundary", () => {
  const b = new ArenaInputBudget();
  for (let i = 0; i < 72; i++) assert.equal(b.take(), true);
  assert.equal(b.discardReplaceable(true), false);
  b.refresh(5000);
  assert.equal(b.discardReplaceable(true), true);
  b.refresh(5025);
  assert.equal(b.discardReplaceable(true), false);
  assert.equal(b.take(), true);
  assert.equal(b.discardReplaceable(true), true);
});

test("a full cosmetic discard window renews at 1000 ms, not before or after", () => {
  const b = new ArenaInputBudget();
  const drain = () => { while (b.take()) {} };
  b.refresh(5000);
  drain();
  for (let i = 0; i < 32; i++) assert.equal(b.discardReplaceable(true), true);
  assert.equal(b.discardReplaceable(true), false);
  b.refresh(5999);
  drain();
  assert.equal(b.discardReplaceable(true), false);
  b.refresh(6000);
  assert.equal(b.discardReplaceable(true), true);
});

test("a recent input stall expires at the exact 1000 ms boundary", () => {
  const b = new ArenaInputBudget();
  const drain = () => { while (b.take()) {} };
  b.refresh(4999);
  drain();
  b.refresh(5000, 5000);
  drain();
  b.refresh(5999, 5000);
  drain();
  assert.equal(b.discardReplaceable(), true);
  b.refresh(6000, 5000);
  assert.equal(b.discardReplaceable(), false);
});
