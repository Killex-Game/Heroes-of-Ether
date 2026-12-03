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
      const compact = wire.relativeBodyUpdate(wire.sparseUpdate(next.delta,oldWire.keys),baseline,true);
      assert.deepEqual(wire.readUpdate(copyPacket(compact),stateBefore).frame,copyPacket(nextFrame),label);
      assert.deepEqual(wire.readUpdate(copyPacket(result),stateBefore).frame,copyPacket(nextFrame),label);
    }
  }
});

test("boss food offsets stay opt-in and preserve long jumps, boundary steps and replacement pellets", () => {
  const pellet = (x,y,color="gold") => [x,y,4,color,1,null,1];
  const before = frame(Array.from({length:6},() => pellet(100,100)));
  const after = frame([pellet(74.4,125.5),pellet(74.3,100),pellet(100,125.6),pellet(100.05,100),pellet(101,102,"blue"),pellet(100,100)]);
  const previous = wire.updates(before), next = wire.updates(after,previous.keys);
  const sparse = wire.sparseUpdate(next.delta,previous.keys), base = wire.motionBase(before);
  const compact = wire.relativeBodyUpdate(sparse,base,true), legacy = wire.relativeBodyUpdate(sparse,base);
  assert.equal(typeof compact.food[0],"number");
  assert.deepEqual(legacy.food[0],[74.4,125.5]);
  assert.deepEqual(compact.food.slice(1),[[74.3,100],[100,125.6],[100.05,100],after.food[4],0]);
  assert.deepEqual(wire.readUpdate(copyPacket(compact),wire.readUpdate(copyPacket(previous.full))).frame,copyPacket(after));
  assert.equal(wire.readUpdate(compact,null),null);
});
