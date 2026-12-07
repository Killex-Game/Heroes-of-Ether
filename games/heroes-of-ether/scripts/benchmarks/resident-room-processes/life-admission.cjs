"use strict";

// Benchmark-only spawn gate for independently owned rooms. The actor is not
// playable or visible until the writer confirms this exact life.
class LifeAdmission {
  constructor() {
    this.pending = new Map();
    this.waitMs = [];
    this.maxPending = 0;
  }
  hold(player, at) {
    if (this.pending.has(player.id)) throw Error("Another life is awaiting durability");
    this.pending.set(player.id, { player, lifeId: player.lifeId, at });
    this.maxPending = Math.max(this.maxPending, this.pending.size);
    player.dead = true;
  }
  waiting(player) {
    return this.pending.get(player.id)?.lifeId === player.lifeId;
  }
  confirm(lifeId, player, at) {
    if (!player) return false;
    const pending = this.pending.get(player.id);
    if (!pending || pending.player !== player || pending.lifeId !== lifeId || player.lifeId !== lifeId) return false;
    this.pending.delete(player.id);
    this.waitMs.push(Math.max(0, at - pending.at));
    // If the fixture preserves normal spawn protection, count it only
    // while the player is actually playable, not while persistence is pending.
    if (player.protectedUntil > pending.at)
      player.protectedUntil += Math.max(0, at - pending.at);
    player.lifeStartedAt = at;
    player.dead = false;
    return true;
  }
}
module.exports = { LifeAdmission };
