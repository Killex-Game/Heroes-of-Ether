"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const wire = require("../../public/shared/joker-wire");
const copyPacket = packet => JSON.parse(JSON.stringify(packet));
const frame = food => ({
  id:"room", hp:200, boss:{x:500,y:300}, bossParts:[], rays:[], ropes:[],
  players:[{x:100,y:55,parts:[[100,55,900,20]]}], shots:[{id:"fire",x:111,y:222,kind:"fire"}], food
});
// Independent wire oracle. Equal lists disappear, equal rows are zero,
// coordinate-only edits send two numbers, all other edits send complete rows.
function reference(current,previous) {
  const same = (a,b) => b && a.length === b.length && a.every((v,i) => v === b[i]);
  if (current.length === previous.length && current.every((v,i) => same(v,previous[i]))) return undefined;
  return current.map((v,i) => {
    const old = previous[i];
    if (same(v,old)) return 0;
    if (old && same(v.slice(2),old.slice(2))) return v.slice(0,2);
    return v;
  });
}

test("ordered food survives pickup, movement, insertion and reordering on the same tick", () => {
  const old = Array.from({length:125}, (_,i) => [i,i+1,6,"gold",5,1,null]);
  const keys = old.map(() => ({}));
  const oldFrame = frame(old);
  const baseline = wire.motionBase(oldFrame);
  const encoded = wire.updates(oldFrame);
  const state = wire.readUpdate(copyPacket(encoded.full));
  function check(rows, order) {
    const next = frame(rows);
    const sparse = wire.sparseUpdate(wire.updates(next, encoded.keys).delta, encoded.keys);
    const packet = copyPacket(wire.motionUpdate(sparse, baseline, order, keys));
    assert.deepEqual(wire.readUpdate(packet,state).frame, copyPacket(next));
    assert.deepEqual(state.frame.food, old);
    return packet;
  }
  assert.equal(check(old,keys).foodOps, undefined);
  assert.deepEqual(check([],[]).foodOps, []);
  assert.deepEqual(check(old.slice(3),keys.slice(3)).foodOps, [[3],122]);
  assert.deepEqual(check(old.slice(0,10),keys.slice(0,10)).foodOps, [10]);
  for(let start=0;start<old.length;start++) {
    const indexes=[start,...Array.from({length:60},(_,i)=>(start+7+i*2)%125)];
    const rows=indexes.map((v,i)=>i%3===0 ? [v+0.5,v+3,...old[v].slice(2)] : old[v]);
    const order=indexes.map(v=>keys[v]);
    rows.splice(2,0,[20,21,9,"blue",9,4,null]);
    order.splice(2,0,{});
    rows[5]=[5,6,8,"red",3,2,7];
    check(rows,order);
  }
  const packet = check(old.slice(0,4),keys.slice(0,4));
  for (const invalid of [null, {}, [126], [[-1]], [[0.5]], [[125]], [[124],2], [[124],[0,0],[0,0]]]) {
    assert.equal(wire.readUpdate({...packet,foodOps:invalid},state),null);
  }
});
test("generated Joker food deltas match wire bytes and decode to the complete next frame", () => {
  const makeRow = (random,index) => [random(10000)/10,random(10000)/10,1+random(6),"c"+random(4),index+1,null,random(12)];
  for (let seed=1;seed<=400;seed++) {
    let state = seed;
    const random = limit => {
      state = (Math.imul(state,1664525)+1013904223) >>> 0;
      return Math.floor(state/4294967296*limit);
    };
    const length = seed % 41;
    const previous = Array.from({length},(_,i) => makeRow(random,i));
    const oldFrame = frame(previous), oldWire = wire.updates(oldFrame);
    const stateBefore = wire.readUpdate(copyPacket(oldWire.full)), baseline = wire.motionBase(oldFrame);
    const changed = previous.map(row => row.slice());
    if (length) changed[random(length)][2] += 2;
    const finalMove = previous.map(row => row.slice());
    if (length) finalMove[length-1][1]++;
    const scenarios = [
      previous, previous.map(row => row.slice()), [], previous.slice(0,Math.floor(length/2)),
      [...previous,makeRow(random,length)], previous.slice().reverse(), changed, finalMove,
      previous.map(([x,y,...tail]) => [x+1,y-3,...tail]),
      previous.map(row => [...row,1]), Array.from({length},(_,i) => makeRow(random,i)),
    ];
    for (const [scenario,food] of scenarios.entries()) {
      const nextFrame = frame(food), label = "seed="+seed+" scenario="+scenario;
      nextFrame.players[0].x++;
      nextFrame.players[0].parts[0][0]++;
      nextFrame.shots[0].y++;
      const next = wire.updates(nextFrame,oldWire.keys);
      const result = wire.motionUpdate(wire.sparseUpdate(next.delta,oldWire.keys),baseline);
      assert.equal(JSON.stringify(result.food),JSON.stringify(reference(food,previous)),label);
      assert.deepEqual(wire.readUpdate(copyPacket(result),stateBefore).frame,copyPacket(nextFrame),label);
    }
  }
});
