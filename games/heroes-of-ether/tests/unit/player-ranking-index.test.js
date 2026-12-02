"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {PlayerRankingIndex, rank} = require("../../src/server/rankings/player-ranking-index");
const {remember} = require("../../src/server/profiles/immutable-table-delta");

test("a rotated session key keeps the ranked profile reachable on its page", () => {
  const index = new PlayerRankingIndex(1);
  const p = {id:"p",score:9}, second = {id:"q",score:7};
  const before = {old:p,other:second};
  remember(before,{},Object.keys(before));
  const read = t => index.read("score",t,(p,key)=>({key,id:p.id,score:p.score,secondary:0}),true);
  read(before);
  const after = {other:second,fresh:p};
  remember(after,before,["fresh","old"]);
  assert.deepEqual(read(after).map(row=>[row.key,after[row.key]?.id]),[["fresh","p"],["other","q"]]);
});

test("exact ranks survive ties, sparse edits, bulk replacements and mutable stores", () => {
  const index = new PlayerRankingIndex(2);
  const make = (id, score) => ({id: String(id).padStart(5,"0"), score});
  const table = Object.fromEntries(Array.from({length:5439}, (_,i) => [i, make(i,5439-i)]));
  remember(table, {}, Object.keys(table));
  let projected = 0;
  const project = (p,key) => {
    projected++;
    return {key,id:p.id,score:p.score,secondary:0};
  };
  const read = t => index.read("g",t,project,true);
  const first = read(table);
  assert.equal(rank(first,project(table[2377])),2378);
  projected = 0;
  assert.equal(read(table), first);
  assert.equal(projected,0);
  const rename = {...table,2377:{...table[2377],name:"new"}};
  remember(rename,table,["2377"],true);
  assert.equal(read(rename),first);
  assert.equal(projected,2);
  const edit = {...rename,2377:make(2377,5439)};
  delete edit[5438];
  remember(edit,rename,["2377","5438"]);
  assert.equal(rank(read(edit),project(edit[2377])),2);
  const bulk = {...edit};
  for (let i=1;i<32;i++) bulk[i]=make(i,10000+i);
  remember(bulk,edit,Array.from({length:31},(_,i)=>String(i+1)));
  const expected = Object.values(bulk).sort((a,b)=>b.score-a.score || a.id.localeCompare(b.id)).map(p=>p.id);
  assert.deepEqual(read(bulk).map(row=>row.id),expected);
  const mutable = {a:make(1,20),b:make(2,30)};
  remember(mutable,{},["a","b"]);
  assert.equal(index.read("g",mutable,project,false)[0].id,mutable.b.id);
  mutable.a.score = 50;
  assert.equal(index.read("g",mutable,project,false)[0].id,mutable.a.id);
});
