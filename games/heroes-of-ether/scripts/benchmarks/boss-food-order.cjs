"use strict";

const assert = require("node:assert/strict");
const { JokerBattle } = require("../../src/server/events/joker-and-magician/joker-battle");
const { BossEvent } = require("../../src/server/events/joker-and-magician/joker-event");
const wire = require("../../public/shared/joker-wire");

function sample(ordered) {
  return {
    readyState: 1, bufferedAmount: 0, compactJoker: true, deltaJoker: true, sparseJoker: true,
    motionJoker: true, packedEtherMap: true, indexedFoodJoker: ordered,
    bytes: 0, frames: 0, foodBytes: 0, rosterBytes: 0, packetBytes: 0,
    send(data) {
      this.packetBytes += Buffer.byteLength(data);
      const packet = JSON.parse(data);
      if (packet.etherLayout) this.map = wire.unpackEtherMap(packet.etherLayout);
      if (packet.roster) {
        this.roster = packet.roster;
        this.rosterBytes += Buffer.byteLength(data);
        if (!packet.keepWireState) this.state = null;
      }
      if (packet.battleUpdate) {
        const food = packet.battleUpdate.foodOps ?? packet.battleUpdate.food;
        if (food !== undefined) this.foodBytes += Buffer.byteLength(JSON.stringify(food));
        this.state = wire.readUpdate(packet.battleUpdate, this.state);
        assert(this.state);
        this.frames++;
      }
      this.bytes += Buffer.byteLength(data);
    },
  };
}

function percentile(samples, ratio) {
  return samples.slice().sort((a,b) => a-b)[Math.ceil(samples.length*ratio)-1];
}

function replay() {
  const start = 10000, players = 15;
  let seed = 9041;
  const random = () => (seed = (Math.imul(seed,1664525)+1013904223) >>> 0) / 4294967296;
  const room = new JokerBattle(Array.from({length:players}, (_,i)=>({id:"hero"+i,name:"Игрок "+i})), start, random);
  const legacy = sample(false), ordered = sample(true);
  room.tokens = new Map([["legacy",1],["ordered",2]]);
  const event = {peers:new Map([["legacy",legacy],["ordered",ordered]])};
  const updatedBytes = {legacy:[],ordered:[]};
  let feeds = 0, splits = 0, shots = 0, maxPoints = 0;
  for (let tick = 0; tick < 1200; tick++) {
    const now = start+50*tick;
    for (const [i, player] of room.players.entries()) {
      if ((tick+i)%2 === 0)
        room.aim(player,room.boss.x+Math.sin(tick/25+i)*450,room.boss.y+Math.cos(tick/25+i)*450,now);
      if ((tick+i)%83 === 0 && room.split(player,now,player.splitSequence+1)) splits++;
      if ((tick+i)%17 === 0 && room.feed(player,now,player.feedSequence+1)) feeds++;
      if ((tick+i)%107 === 0 && !room.end) {
        try {
          room.shoot(player,"rocket",now,room.boss.x,room.boss.y,true);
          shots++;
        } catch (err) { if (err.name !== "BoosterError") throw err; }
      }
    }
    room.step(now);
    legacy.packetBytes = ordered.packetBytes = 0;
    BossEvent.prototype.send.call(event,room,{now},true);
    assert.deepEqual(legacy.state.frame,ordered.state.frame);
    assert.deepEqual(legacy.roster,ordered.roster);
    maxPoints = Math.max(maxPoints, legacy.state.frame.food.length);
    updatedBytes.legacy.push(legacy.packetBytes);
    updatedBytes.ordered.push(ordered.packetBytes);
  }
  assert.equal(ordered.frames,1200);
  assert.equal(legacy.frames,1200);
  assert.deepEqual(ordered.map,legacy.map);
  assert(feeds > 0 && splits > 0 && shots > 0 && maxPoints > 100);
  assert(ordered.bytes < legacy.bytes);
  function sizes(peer, packets) {
    return {bytes:peer.bytes, foodBytes:peer.foodBytes, rosterBytes:peer.rosterBytes,
      p95Bytes:percentile(packets,.95), p99Bytes:percentile(packets,.99)};
  }
  return {players, frames:ordered.frames, feeds, splits, shots, maxPoints,
    legacy:sizes(legacy,updatedBytes.legacy), ordered:sizes(ordered,updatedBytes.ordered)};
}

if (require.main === module) console.log(JSON.stringify(replay(),null,2));
