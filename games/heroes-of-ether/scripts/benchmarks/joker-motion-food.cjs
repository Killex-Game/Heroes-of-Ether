"use strict";
// Usage: node joker-motion-food.cjs path/to/original-joker-wire.cjs
const assert = require("node:assert/strict"), path = require("node:path"), os = require("node:os");
const before = require(path.resolve(process.argv[2])), after = require("../../public/shared/joker-wire");
const settings = {rounds:11,samples:60,batch:64,warmup:3000,frames:16};
function fixture(length,mode,frame) {
  const food = Array.from({length},(_,i) => [i*2,frame+i,5,"teal",15,null,null]);
  let current = food.map(tuple => tuple.slice());
  if (mode === "last" && length) current.at(-1)[1]++;
  if (mode === "all") for (const tuple of current) tuple[0]++;
  if (mode === "reorder") current.reverse();
  if (mode === "truncate") current = current.slice(0,Math.floor(length/2));
  if (mode === "append") current.push([200,12,8,"gold",10,null,22]);
  const players = Array.from({length:15},(_,i) => ({x:i*16,y:50,parts:[[i*16,50,1000,40]]}));
  const shots = Array.from({length:4},(_,i) => ({id:"s"+i,x:i,y:i,kind:"rocket"}));
  const first = {id:"r",hp:384000,boss:{x:90,y:60},bossParts:[],rays:[],ropes:[],food,players,shots};
  const next = {...first,food:current,players:players.map(p => ({...p,x:p.x+1,parts:[[p.x+1,50,1000,40]]})),
    shots:shots.map(s => ({...s,y:s.y+3}))};
  const old = before.updates(first), updated = before.updates(next,old.keys);
  return [before.sparseUpdate(updated.delta,old.keys),before.motionBase(first)];
}
let sink;
function time(fn, inputs, calls) {
  const start = process.hrtime.bigint();
  for (let i=0;i<calls;i++) { const [update,base] = inputs[i%inputs.length]; sink = fn(update,base); }
  return Number(process.hrtime.bigint()-start)/calls/1000;
}
function quantile(values,p) { return [...values].sort((a,b) => a-b)[Math.ceil(values.length*p)-1]; }
const results = [];
for (const [n,mode] of [[0,"same"],[16,"same"],[128,"same"],[128,"last"],[128,"all"],[128,"reorder"],[128,"truncate"],[0,"append"]]) {
  const inputs = Array.from({length:settings.frames},(_,i) => fixture(n,mode,i));
  let packetBytes = 0;
  for (const [update,base] of inputs) {
    const first = JSON.stringify(before.motionUpdate(update,base)), second = JSON.stringify(after.motionUpdate(update,base));
    assert.equal(first,second); packetBytes += Buffer.byteLength(first);
  }
  const old = [], next = [], functions = [before.motionUpdate,after.motionUpdate];
  for (const fn of functions) time(fn,inputs,settings.warmup);
  for (let round=0;round<settings.rounds;round++) {
    const samples = [[],[]];
    for (let sample=0;sample<settings.samples;sample++) {
      const first = (sample+round)%2;
      for (const id of [first,1-first]) samples[id].push(time(functions[id],inputs,settings.batch));
    }
    old.push(quantile(samples[0],.95)); next.push(quantile(samples[1],.95));
  }
  results.push({n,mode,bytes:packetBytes,oldP95:quantile(old,.5),newP95:quantile(next,.5),
    fasterRounds:next.filter((v,i) => v<old[i]).length,old,next});
}
assert.equal(sink.motion,1);
console.log(JSON.stringify({node:process.version,cpu:os.cpus()[0].model,platform:process.platform,settings,results},null,2));
