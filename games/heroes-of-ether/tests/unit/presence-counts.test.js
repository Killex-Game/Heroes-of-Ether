"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const {PlayerPresence}=require('../../src/server/runtime/player-presence');
test('online counts deduplicate lobby tabs, prioritize arena, expire lobby, exclude test bots',()=>{
  let at=0;const p=new PlayerPresence({now:()=>at});p.touch('a');p.touch('a');p.touch('b');p.touch('bot');
  const humans=id=>id!=='bot';assert.deepEqual(p.counts(['a','a','c','bot'],humans),{arena:2,lobby:1,total:3});
  at=60000;assert.deepEqual(p.counts(['a'],humans),{arena:1,lobby:0,total:1});
  assert.deepEqual(p.counts([],humans),{arena:0,lobby:0,total:0});
});

test("event lobby refreshes count once, yield to an arena and expire after the last heartbeat",()=>{
 let now=0;const p=new PlayerPresence({now:()=>now});
 p.touch("p");now=59000;p.touch("p","joker-lobby");now=80000;
 assert.equal(p.location("p"),"joker-lobby");assert.deepEqual(p.counts([]),{arena:0,lobby:1,total:1});
 assert.deepEqual(p.counts(["p"]),{arena:1,lobby:0,total:1});
 p.touch("p");assert.equal(p.location("p"),"lobby");
 now+=60000;assert.equal(p.location("p"),null);assert.equal(p.counts([]).total,0);
});

test("collector reads both native room indexes and counts overlapping membership once",()=>{
 const p=new PlayerPresence({now:()=>10});
 for(const id of ["here","overlap","bot","guest"])p.touch(id);
 const ordinary=new Map([["player",{}],["overlap",{}],["bot",{}]]);
 const joker=new Map([["other",{}],["overlap",{}],["bot",{}],["guest",{}]]);
 assert.deepEqual(p.counts(ordinary,id=>id!=="bot",joker),{arena:4,lobby:1,total:5});
});
