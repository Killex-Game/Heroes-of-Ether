"use strict";
const rules = require("../../../public/shared/arena-emotes");
const BATCH_MS = 40, MAX_BATCH = 32;
// Cooldowns and membership remain per arena. Legacy sockets keep individual
// immediate messages; opted-in sockets share one short cosmetic packet.
class ArenaEmotes {
  constructor() {
    this.peers = new WeakMap();
    this.accepted = new WeakMap();
    this.pending = new WeakMap();
    this.stats = { accepted: 0, singleFrames: 0, batchFrames: 0, deliveredEmotes: 0 };
  }
  join(room, ws, batch = false) {
    // A joining socket must not receive emotes from before it entered.
    if (batch) this.flush(room);
    let peers = this.peers.get(room);
    if (!peers) this.peers.set(room, peers = { legacy: new Set(), batched: new Set() });
    peers.legacy.delete(ws);
    peers.batched.delete(ws);
    (batch ? peers.batched : peers.legacy).add(ws);
  }
  leave(room, ws) {
    const peers = this.peers.get(room);
    peers?.legacy.delete(ws);
    peers?.batched.delete(ws);
  }
  static writable(peer) {
    return peer.readyState === 1 && peer.bufferedAmount <= 16384;
  }
  deliver(peer, packet, count, send, batch = false) {
    if (!ArenaEmotes.writable(peer)) return;
    if (send(peer, packet) === false) return;
    this.stats[batch ? "batchFrames" : "singleFrames"]++;
    this.stats.deliveredEmotes += count;
  }
  flush(room) {
    const current = this.pending.get(room);
    if (!current) return;
    this.pending.delete(room);
    clearTimeout(current.timer);
    const { packets, send } = current;
    const batch = packets.length > 1;
    const packet = batch ? '{"type":"emoteBatch","emotes":[' + packets.join(",") + "]}" : packets[0];
    for (const peer of this.peers.get(room)?.batched || [])
      this.deliver(peer, packet, packets.length, send, batch);
  }
  send(room, player, input, at, send, premium = false) {
    if (!player?.profileId || player.dead || player.isRemnant ||
        (player.parts ? !player.parts.length : !(player.mass > 0)) || !rules.valid(input?.index) ||
        !Number.isSafeInteger(input.spawnSerial) || input.spawnSerial !== player.spawnSerial ||
        !Number.isFinite(at)) return false;
    const previous = this.accepted.get(player);
    if (previous !== undefined && at - previous < rules.COOLDOWN_MS) return false;
    this.accepted.set(player, at);
    this.stats.accepted++;
    const packet = JSON.stringify({ type: "emote", playerId: player.id,
      spawnSerial: player.spawnSerial, index: input.index, variant: premium === true ? "pets" : "basic" });
    const peers = this.peers.get(room);
    for (const peer of peers?.legacy || []) this.deliver(peer, packet, 1, send);
    if (!peers?.batched.size) return true;
    let current = this.pending.get(room);
    if (!current) {
      current = { packets: [], send, timer: setTimeout(() => this.flush(room), BATCH_MS) };
      this.pending.set(room, current);
    }
    current.packets.push(packet);
    if (current.packets.length >= MAX_BATCH) this.flush(room);
    return true;
  }
}
function supportsEmoteBatch(req) {
  return (req.headers["sec-websocket-protocol"] || "").split(",")
    .some(name => name.trim() === rules.BATCH_PROTOCOL);
}
module.exports = { ArenaEmotes, supportsEmoteBatch };
