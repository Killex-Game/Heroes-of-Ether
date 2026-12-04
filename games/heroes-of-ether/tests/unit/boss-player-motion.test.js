"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const wire = require("../../public/shared/joker-wire");
const { packPlayerMotion } = require("../../src/server/events/joker-and-magician/boss-motion-packing");

const initial = {
  context:{id:"winter-room"}, food:[], shots:[],
  players:[[1,2,[[1,2,10,3]],{damage:0}],[8,4,[[8,4,90,10]],{damage:12}]]
};
const baseline = wire.readUpdate(initial);
const parts = baseline.frame.players.map(player=>player.parts);

test("packed cells reproduce the original motion frame through splits, spawn and removal", () => {
  const next={motion:1,shots:[],players:[
    [-1.2,4.5,[[1.1,2.2,5,2],[-3.2,6.8,5,2]],[{damage:6}]],
    [[[8.1,4.1]]],
    [5.5,-9.2,[],{damage:0}]
  ]};
  const packed=packPlayerMotion(next,parts);
  assert.equal(typeof packed.bodies,"string");
  assert.equal(packed.players,undefined);
  const actual=wire.readUpdate(packed,baseline);
  assert.deepEqual(actual,wire.readUpdate(next,baseline));
  const following={motion:1,shots:[],players:[[[0]],[10,12,[],[{},["damage"]]]]};
  const nextParts=actual.frame.players.map(player=>player.parts);
  assert.deepEqual(wire.readUpdate(packPlayerMotion(following,nextParts),actual),wire.readUpdate(following,actual));
});

test("unrepresentable coordinates, solo and full keyframes retain their original representation", () => {
  const unrounded={motion:1,players:[[[[8.125,9]]],[[0]]]};
  assert.equal(packPlayerMotion(unrounded,parts),unrounded);
  const solo={motion:1,players:[[[0]]]};
  assert.equal(packPlayerMotion(solo,parts),solo);
  assert.deepEqual(wire.readUpdate(initial),baseline);
});

test("truncation or status outside the player list cannot apply a partial motion frame", () => {
  const packed=packPlayerMotion({motion:1,shots:[],players:[[[0]],[[0]]]},parts);
  for(const edit of [
    {bodies:"!"},{bodies:Buffer.from([128]).toString("base64")},
    {bodies:Buffer.from([2,2,0]).toString("base64")},
    {bodies:Buffer.from(packed.bodies,"base64").subarray(0,-2).toString("base64")},
    {bodies:Buffer.concat([Buffer.from(packed.bodies,"base64"),Buffer.from([0])]).toString("base64")},
    {bodyStatuses:[20,{}]}, {bodyStatuses:[0]}
  ]) assert.equal(wire.readUpdate({...packed,...edit},baseline),null);
  assert.equal(wire.readUpdate(packed,null),null);
});

test("generated groups, splits and respawns recover the authoritative presentation after every update", () => {
  let seed=0xa41f9;
  function integer(limit) {
    seed=(Math.imul(seed,1664525)+1013904223) >>> 0;
    return Math.floor(seed / 0x100000000 * limit);
  }
  const position=()=>(integer(150001)-50000)/10;
  let prior, keys, state, packedFrames=0;
  for (let step=0;step<360;step++) {
    const size=step%16;
    const players=Array.from({length:size},(_,i)=>{
      const old=prior?.players[i]?.parts || [], count=integer(9);
      const cells=Array.from({length:count},(_,j)=>{
        if (old[j] && integer(3)===0) return old[j].slice();
        if (old[j] && integer(2)===0) return [position(),position(),...old[j].slice(2)];
        return [position(),position(),integer(90000)/10,integer(1600)/10];
      });
      const centered=count===1 && integer(2)===0;
      return {x:centered?cells[0][0]:position(),y:centered?cells[0][1]:position(),
        parts:cells,damage:integer(2000),...(integer(2)?{respawnAt:1700000000000+step}:{})};
    });
    const frame={id:"boss",hp:1000,boss:{x:11,y:12},bossParts:[],shots:[],rays:[],ropes:[],food:[],players};
    const update=wire.updates(frame,keys);
    if (prior) {
      const base=wire.motionBase(prior);
      const compact=wire.motionUpdate(wire.sparseUpdate(update.delta,keys),base);
      const packed=packPlayerMotion(compact,base.parts);
      if (packed.bodies !== undefined) packedFrames++;
      state=wire.readUpdate(JSON.parse(JSON.stringify(packed)),state);
    } else state=wire.readUpdate(update.full);
    assert.deepEqual(state.frame,frame,`generated step ${step}`);
    prior=frame;keys=update.keys;
  }
  assert(packedFrames>300);
});
