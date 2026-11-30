/* Кратковременное присутствие в лобби; соединение с ареной учитывается отдельно. */
"use strict";
class PlayerPresence {
  constructor({ now = Date.now, ttl = 60000 } = {}) {
    this.now = now;
    this.ttl = ttl;
    this.seen = new Map();
  }
  touch(id, location = "lobby") {
    const now = this.now();
    // Refreshing moves the player to the end so only expired entries are visited.
    for (const [key, entry] of this.seen) {
      if (now-entry.at < this.ttl) break;
      this.seen.delete(key);
    }
    this.seen.delete(id);
    this.seen.set(id,{at:now,location});
  }
  isOnline(id) {
    return this.location(id)!==null;
  }
  location(id) {
    const entry=this.seen.get(id);
    return entry && this.now()-entry.at < this.ttl ? entry.location : null;
  }
  counts(arenaIds, isHuman = () => true) {
    const arena = new Set([...arenaIds].filter(isHuman)), lobby = new Set(), at = this.now();
    for (const [id, entry] of this.seen) if (at - entry.at < this.ttl && !arena.has(id) && isHuman(id)) lobby.add(id);
    return { arena:arena.size, lobby:lobby.size, total:arena.size+lobby.size };
  }
}
module.exports = { PlayerPresence };
