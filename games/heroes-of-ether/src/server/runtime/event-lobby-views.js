"use strict";
const {BoosterError} = require("../boosters/booster-catalog");

class EventLobbyViews {
  constructor(now) {
    this.now = now;
    this.views = new Map();
  }
  current(id, eventKey) {
    const entry = this.views.get(id);
    if (entry && entry.until > this.now())
      return !eventKey || entry.eventKey === eventKey ? entry.view : null;
    this.views.delete(id);
    return null;
  }
  check(id, view, eventKey) {
    const current = this.current(id);
    if (current && (current !== view || (eventKey && this.views.get(id).eventKey !== eventKey))) {
      throw Object.assign(new BoosterError("Событие открыто в другой вкладке.", 409), {code:"EVENT_LOBBY_BUSY"});
    }
  }
  enter(id, view, eventKey) {
    if (typeof view !== "string" || !/^[a-zA-Z0-9-]{20,64}$/.test(view)) throw new BoosterError("Обнови окно события.", 400);
    this.check(id, view, eventKey);
    const now = this.now();
    if (this.views.size && this.views.values().next().value.until <= now) {
      for (const [key, entry] of this.views) {
        if (entry.until > now) break;
        this.views.delete(key);
      }
    }
    this.views.delete(id);
    this.views.set(id, {view, eventKey, until:now + 90000});
  }
  leave(id, view, eventKey) {
    if (view && this.current(id, eventKey) === view) this.views.delete(id);
  }
}
module.exports = {EventLobbyViews};
