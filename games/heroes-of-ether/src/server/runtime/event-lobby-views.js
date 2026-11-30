"use strict";
const {BoosterError} = require("../boosters/booster-catalog");

class EventLobbyViews {
  constructor(now) {
    this.now = now;
    this.views = new Map();
  }
  current(id) {
    const entry = this.views.get(id);
    if (entry && entry.until > this.now()) return entry.view;
    this.views.delete(id);
    return null;
  }
  check(id, view) {
    const current = this.current(id);
    if (current && current !== view) {
      throw Object.assign(new BoosterError("Событие открыто в другой вкладке.", 409), {code:"EVENT_LOBBY_BUSY"});
    }
  }
  enter(id, view) {
    if (typeof view !== "string" || !/^[a-zA-Z0-9-]{20,64}$/.test(view)) throw new BoosterError("Обнови окно события.", 400);
    this.check(id, view);
    const now = this.now();
    if (this.views.size && this.views.values().next().value.until <= now) {
      for (const [key, entry] of this.views) {
        if (entry.until > now) break;
        this.views.delete(key);
      }
    }
    this.views.delete(id);
    this.views.set(id, {view, until:now + 90000});
  }
  leave(id, view) {
    if (this.current(id) === view) this.views.delete(id);
  }
}
module.exports = {EventLobbyViews};
