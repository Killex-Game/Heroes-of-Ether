"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const {KillLobbyDetector} = require("../../src/server/arena/kill-lobby-detector");
const {validate} = require("../../src/server/arena/kill-gift-evidence");

test("coordinated successful gifts create distinct review cases, with lag, replays, test bots and unrelated cohorts excluded",async()=>{
  const players=Array.from({length:3},()=>({id:randomUUID()}));
  async function run(mode) {
    const cases=[];
    const detector=new KillLobbyDetector({profiles:{data:{}},report:(id,e)=>cases.push([id,e])});
    for(let round=0;round<21;round++)for(const [i,p] of players.entries()){
      const at=1000000+round*6000+i*(mode==="independent"?650:50);
      detector.accept({...p,testBot:mode==="bots"}, "/api/social/action",
        {action:i===1?"gift-anonymous":"gift",giftId:"clover",requestId:randomUUID(),targetId:players[(i+1)%3].id},
        {replay:mode==="retry"},at,{address:mode==="different-networks"?String(i):"fake",agent:"test",stalled:mode==="lag"});
    }
    await new Promise(r=>setImmediate(r));return cases;
  }
  for(const mode of ["independent","different-networks","bots","retry","lag"])assert.deepEqual(await run(mode),[]);
  const cases=await run("sync");assert.deepEqual(new Set(cases.map(c=>c[0])),new Set(players.map(p=>p.id)));
  for(const [id,e] of cases){
    validate({...e,id:randomUUID(),version:1,status:"new",createdAt:2000000});
    assert(!e.giftEvidence.relatedIds.includes(id));assert(e.giftEvidence.synchronizedRounds>=12);
    assert(!JSON.stringify(e).includes('"fake"'));
  }
});
