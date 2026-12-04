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
  rows[0].lobby.httpFailuresByAction = { "gift-read HTTP 429": 1 };
  const summary = summarizeArenaIntervals(rows);
  assert.deepEqual(summary, { intervals: 60, seconds: 3600.12, ordinaryBoosters: 180,
    healthyCadenceIntervals: 59, clanPoll: { requests: 1436, clocks: 480, errors: 0 },
    lobbyErrors: { "lobby unavailable": 1 }, lobbyHttpFailuresByAction: { "gift-read HTTP 429": 1 } });
});

test("a partial or malformed record cannot silently count as a complete interval", () => {
  assert.throws(() => summarizeArenaIntervals([]));
  assert.throws(() => summarizeArenaIntervals([{ ...interval(22, 20), lobby: {} }]));
  assert.throws(() => summarizeArenaIntervals([interval(-1, 20)]));
  assert.throws(() => summarizeArenaIntervals([{ ...interval(22, 20), elapsed: NaN }]));
});

test("one slow ordinary client remains visible behind a healthy room average", () => {
  const slow = {...interval(24,20), ordinaryCadence:{clients:60,minimumHz:17.5,belowTarget:1}};
  const boundary = {...interval(24,20), ordinaryCadence:{clients:60,minimumHz:19,belowTarget:0}};
  const summary = summarizeArenaIntervals([slow,boundary,interval(24,20)]);
  assert.equal(summary.healthyCadenceIntervals,2);
  assert.equal(summary.ordinaryIntervalsWithClientMeasurements,2);
  assert.throws(()=>summarizeArenaIntervals([{...slow,ordinaryCadence:{...slow.ordinaryCadence,belowTarget:0}}]));
});

test("a real lobby client records which purchase was rate limited", async () => {
  const http = require("node:http"), { once } = require("node:events"), { fork } = require("node:child_process");
  const { setTimeout: delay } = require("node:timers/promises");
  let rejected = 0;
  const server = http.createServer((req,res)=>{
    if (req.url === "/api/shop/buy") { res.statusCode=429; rejected++; }
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify(res.statusCode===429 ? {error:"test limit"} : {}));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("LOAD_")));
  const driver = fork(require.resolve("../../scripts/benchmarks/room-lobby-clients.cjs"),[],{
    env:{...env,LOAD_LOBBY_INTERVAL:"15"},execArgv:[],stdio:["ignore","ignore","inherit","ipc"]
  });
  let id=0;
  async function ask(type,extra={}) {
    const response=once(driver,"message",{signal:AbortSignal.timeout(5000)});
    driver.send({id:++id,type,...extra});
    const [message]=await response;
    assert.equal(message.id,id);
    return message.result;
  }
  try {
    await ask("setup",{base:"http://127.0.0.1:"+server.address().port,tokens:["synthetic"]});
    await ask("phase");
    const end=Date.now()+4000;
    while (!rejected && Date.now()<end) await delay(15);
    const result=await ask("drain");
    assert(rejected>0);
    assert.deepEqual(result.httpFailuresByAction,{"purchase HTTP 429":rejected});
    assert.equal(result.errors["429: test limit"],rejected);
    assert.equal(result.pending,0);
  } finally {
    if (driver.exitCode===null && driver.signalCode===null) {
      const exit=once(driver,"exit");
      if (driver.connected) driver.disconnect();
      await exit;
    }
    await new Promise(resolve=>server.close(resolve));
  }
});
