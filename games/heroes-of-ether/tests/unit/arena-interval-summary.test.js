"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeArenaIntervals } = require("../../scripts/benchmarks/summarize-arena-intervals.cjs");

const interval = (requests, hz, errors = {}) => ({
  elapsed: 60002, updatesPerClient: 20, boosters: 3,
  joker: { stateByClient: [{ hz: 20 }, { hz }] },
  lobby: { clanPoll: { requests, clocks: 8, errors: 0 }, errors },
});

test("an hour includes the first minute and uses the slowest boss client for each interval", () => {
  const rows = Array.from({ length: 60 }, () => interval(24, 19));
  rows[0] = interval(20, 18.9, { "lobby unavailable": 1 });
  const summary = summarizeArenaIntervals(rows);
  assert.deepEqual(summary, { intervals: 60, seconds: 3600.12, ordinaryBoosters: 180,
    healthyCadenceIntervals: 59, clanPoll: { requests: 1436, clocks: 480, errors: 0 },
    lobbyErrors: { "lobby unavailable": 1 } });
});

test("a partial or malformed record cannot silently count as a complete interval", () => {
  assert.throws(() => summarizeArenaIntervals([]));
  assert.throws(() => summarizeArenaIntervals([{ ...interval(22, 20), lobby: {} }]));
  assert.throws(() => summarizeArenaIntervals([interval(-1, 20)]));
  assert.throws(() => summarizeArenaIntervals([{ ...interval(22, 20), elapsed: NaN }]));
});
