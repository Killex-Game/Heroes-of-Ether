"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { castFunnel } = require("../../scripts/benchmarks/resident-room-processes/cast-funnel.cjs");
function fixture() {
  const shard = (attempts, forwarded, applied, meanAlive, elapsed) => ({
    roomCount:1, elapsed, measuredRooms:[{meanAlive}],
    rooms:[{inputs:{booster:attempts},durableCasts:{submitted:forwarded,applied}}],
  });
  const peer = (attempts, successful, rejected, pending) => ({
    inputs:{offered:{booster:attempts},successful,pending,failures:{"rejected":rejected}},
  });
  return { admitted:10, shards:[shard(6,5,4,4,30000),shard(5,3,2,3,40000)],
    peers:[peer(6,4,2,0),peer(5,2,2,1)],
    writer:{submitted:8,completed:6,rejected:1,replays:0,failures:0,waiting:1} };
}
test("a cast funnel distinguishes gameplay rejections and pending from lost events",()=>{
  const r = castFunnel(fixture());
  assert.deepEqual(Object.values(r.checks),[true,true,true,true,true]);
  assert.equal(r.sampledFighterMinutes,4);
  assert.equal(r.attemptsPerSampledFighterMinute,2.75);
  assert.equal(r.confirmed,6);
  assert.equal(r.pending,1);
});
test("a missing durable effect is not hidden by matching gross client totals",()=>{
  const f=fixture();f.shards[0].rooms[0].durableCasts.applied--;
  const r=castFunnel(f);
  assert.equal(r.checks.writerOutcomesReconcile,true);
  assert.equal(r.checks.clientOutcomesReconcile,true);
  assert.equal(r.checks.durableMatchesAppliedAndConfirmed,false);
});
