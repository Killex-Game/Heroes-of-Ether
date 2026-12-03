"use strict";
// Run against a saved copy of the previous public/shared/joker-wire.js.
const assert = require("node:assert/strict");
const path = require("node:path");
const baseline = require(path.resolve(process.argv[2]));
const candidate = require("../../public/shared/joker-wire");

function frame(cells, shots, tick) {
  return {
    id: "benchmark", hp: 384000, boss: {x: 10, y: 20}, bossParts: [], food: [], rays: [], ropes: [],
    players: Array.from({length: 15}, (_, i) => {
      const x = i * 20 + tick, y = i * 30;
      return {x, y, shield: (i + tick) % 4 === 0, parts: Array.from({length: cells}, (_, j) =>
        [x + j, y + j, 100 + j, 16 + j])};
    }),
    shots: Array.from({length: shots}, (_, i) => ({id: i % 2 ? i : "s" + i, x: i, y: i + tick, kind: "fire"})),
  };
}

function fixtures(cells, shots) {
  return Array.from({length: 16}, (_, tick) => {
    const first = frame(cells, shots, tick);
    const next = frame(tick % 5 === 0 ? 1 : cells, tick % 4 === 0 ? shots + 1 : shots, tick + 1);
    const prev = baseline.updates(first), update = baseline.updates(next, prev.keys);
    const sparse = baseline.sparseUpdate(update.delta, prev.keys), base = baseline.motionBase(first);
    const a = JSON.stringify(baseline.motionUpdate(sparse, base));
    const b = JSON.stringify(candidate.motionUpdate(sparse, base));
    assert.equal(b, a);
    const initial = baseline.readUpdate(JSON.parse(JSON.stringify(prev.full)));
    assert.deepEqual(candidate.readUpdate(JSON.parse(b), initial).frame, next);
    return {sparse, base};
  });
}

let sink;
function batch(fn, inputs, count) {
  const start = process.hrtime.bigint();
  for (let i = 0; i < count; i++) {
    const {sparse, base} = inputs[i % inputs.length];
    sink = fn(sparse, base);
  }
  return Number(process.hrtime.bigint() - start) / count / 1000;
}
function percentile(values, p) { return values.slice().sort((a,b) => a-b)[Math.ceil(p * values.length)-1]; }

const results = [];
for (const [cells, shots] of [[1,0],[4,16],[8,48]]) {
  const inputs = fixtures(cells, shots), methods = [baseline.motionUpdate, candidate.motionUpdate];
  for (const method of methods) batch(method, inputs, 2000);
  const rounds = [[],[]];
  for (let round = 0; round < 11; round++) {
    const samples = [[],[]];
    for (let sample = 0; sample < 50; sample++) {
      const first = (sample + round) % 2;
      for (const id of [first,1-first]) samples[id].push(batch(methods[id], inputs, 64));
    }
    for (let id = 0; id < methods.length; id++) rounds[id].push(percentile(samples[id],.95));
  }
  results.push({players:15, cellsPerPlayer:cells, shots, oldP95Us:percentile(rounds[0],.5),
    newP95Us:percentile(rounds[1],.5), faster:rounds[1].filter((v,i)=>v<rounds[0][i]).length, rounds:11});
}
assert.equal(sink.motion,1);
console.log(JSON.stringify({platform:process.platform,node:process.version,results},null,2));
