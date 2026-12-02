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
