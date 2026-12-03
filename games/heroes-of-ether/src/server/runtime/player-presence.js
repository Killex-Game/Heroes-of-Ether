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
  counts(arenaIds, isHuman = () => true, eventArena, winterArena) {
    const ordinary = arenaIds instanceof Map || arenaIds instanceof Set ? arenaIds : new Set(arenaIds);
    const at = this.now();
    let arena = 0, lobby = 0;
    for (const id of ordinary.keys()) if (isHuman(id)) arena++;
    if (eventArena) for (const id of eventArena.keys()) if (!ordinary.has(id) && isHuman(id)) arena++;
    if (winterArena) for (const id of winterArena.keys()) if (!ordinary.has(id) && !eventArena?.has(id) && isHuman(id)) arena++;
    for (const [id, entry] of this.seen) {
      if (at - entry.at < this.ttl && !ordinary.has(id) && !eventArena?.has(id) && !winterArena?.has(id) && isHuman(id)) lobby++;
    }
    return { arena, lobby, total: arena + lobby };
  }
}
module.exports = { PlayerPresence };
