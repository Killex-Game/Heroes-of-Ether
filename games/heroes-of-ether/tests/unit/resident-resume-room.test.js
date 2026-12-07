"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { resumeRoom } = require("../../scripts/benchmarks/resident-room-processes/resume-room.cjs");
test("a progress receipt does not wake a room still blocked by casts or progress", () => {
  const calls = [], room = { id:"a", barrier:{reason:"casts"} };
  const clocks = new Map([["a",{resume:()=>calls.push("a")}], ["b",{resume:()=>calls.push("b")}]]);
  assert.equal(resumeRoom(room,clocks,true),false);
  room.barrier.reason="progress";
  assert.equal(resumeRoom(room,clocks,true),false);
  assert.deepEqual(calls,[]);
  room.barrier.reason=null;
  assert.equal(resumeRoom(room,clocks,true),true);
  assert.deepEqual(calls,["a"]);
});
test("the legacy policy and unknown rooms retain their original behavior", () => {
  let calls=0;
  const clocks=new Map([["a",{resume:()=>calls++}]]);
  assert.equal(resumeRoom({id:"a",barrier:{reason:"progress"}},clocks,false),true);
  assert.equal(resumeRoom(null,clocks,false),false);
  assert.equal(resumeRoom({id:"x",barrier:{reason:null}},clocks,true),false);
  assert.equal(calls,1);
});
