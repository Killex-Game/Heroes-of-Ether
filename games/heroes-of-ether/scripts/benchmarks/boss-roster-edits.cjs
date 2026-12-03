"use strict";

const assert = require("node:assert/strict");
const { JokerBattle } = require("../../src/server/events/joker-and-magician/joker-battle");
const { BossEvent } = require("../../src/server/events/joker-and-magician/joker-event");
const wire = require("../../public/shared/joker-wire");

function receiver(editsRoster) {
  return {
    readyState: 1, bufferedAmount: 0, compactJoker: true, deltaJoker: true,
    sparseJoker: true, motionJoker: true, editsRoster, bytes: 0, rosterBytes: 0, edits: 0,
    send(text) {
      const bytes = Buffer.byteLength(text);
      this.bytes += bytes;
      const packet = JSON.parse(text);
      if (packet.roster) {
        this.rosterBytes += bytes;
        this.received = packet.roster;
        this.text = null;
        if (!packet.keepWireState) this.decoded = null;
      } else if (packet.rosterEdit) {
        assert(this.editsRoster && this.decoded);
        this.rosterBytes += bytes;
        this.edits++;
        this.text = wire.applyRosterEdit(this.text ?? JSON.stringify(this.received), packet.rosterEdit);
        this.received = JSON.parse(this.text);
      } else if (packet.battleUpdate) {
        this.decoded = wire.readUpdate(packet.battleUpdate, this.decoded);
        assert(this.decoded);
      }
    },
  };
}

function measure(count, seed) {
  let value = seed;
  const rng = () => ((value = (Math.imul(1664525, value) + 1013904223) >>> 0) / 2 ** 32);
  const actors = Array.from({length:count}, (_, i) => ({
    id:"11111111-0000-432a-8aaa-" + String(i).padStart(12, "0"),
    name:"Герой " + i, skinId:"moon-dragon", level:45, clanPrefix:"Игра",
    portrait:"assets/avatars/default/128.webp",
  }));
  const room = new JokerBattle(actors, 100000, rng);
  const before = receiver(false), after = receiver(true);
  const peers = new Map([["baseline", before], ["candidate", after]]);
  room.tokens = new Map(peers);
  let frames = 0;
  for (let tick = 0; tick < 850 && !room.end; tick++) {
    const now = 100000 + tick * 50;
    if (tick % 2 === 0) for (const [i, player] of room.players.entries()) {
      const x = room.boss.x + 400 * Math.cos(tick / 58 + i);
      const y = room.boss.y + 600 * Math.sin(tick / 52 - i);
      room.aim(player, x, y, now);
      if ((tick / 2 + i) % 47 === 0) room.shoot(player, "rocket", now, x, y);
      if ((tick / 2 + i) % 61 === 0) room.split(player, now, tick + 1);
      if ((tick / 2 + i) % 29 === 0) room.feed(player, now, tick + 1);
    }
    room.step(now);
    BossEvent.prototype.send.call({peers}, room, {now}, true);
    assert.deepEqual(after.received, before.received);
    assert.deepEqual(after.decoded.frame, before.decoded.frame);
    frames++;
  }
  assert(after.edits > 0 && after.bytes < before.bytes);
  return {players:count, frames, edits:after.edits, beforeBytes:before.bytes, afterBytes:after.bytes,
    beforeRosterBytes:before.rosterBytes, afterRosterBytes:after.rosterBytes};
}

console.log(JSON.stringify([[15,907], [4,163], [1,199]].map(([count, seed]) => measure(count, seed)), null, 2));
