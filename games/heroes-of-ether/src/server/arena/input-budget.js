"use strict";

// One budget per connection. Only movement can spend the allowance accumulated
// during a measured server stall. Chat and purchases always use normal tokens.
class ArenaInputBudget {
  constructor() {
    this.tokens = 80;
    this.at = null;
    this.stallAt = -Infinity;
    this.catchUp = 0;
    this.discardFrom = -Infinity;
    this.discarded = 0;
  }
  refresh(at, stallAt = -Infinity, allowance = 0) {
    if (this.at !== null) {
      this.tokens = Math.min(80, this.tokens + Math.max(0, at - this.at) * 0.04);
      if (stallAt !== this.stallAt) this.catchUp = allowance;
    }
    this.at = this.at === null ? at : Math.max(this.at, at);
    this.stallAt = stallAt;
  }
  discardReplaceable(tickOverloaded = false) {
    // When the server itself has stalled, do not spend the last reliability
    // tokens processing positions/camera samples superseded by later packets.
    // This never accepts extra commands and cannot renew on repeated stalls
    // in the same window. Non-replaceable controls still need normal tokens.
    if (this.at === null || this.tokens > 8) return false;
    const recentInputStall = this.at - this.stallAt < 1000;
    if ((!recentInputStall && !tickOverloaded) || (recentInputStall && this.catchUp > 0))
      return false;
    if (this.at - this.discardFrom >= 1000) {
      this.discardFrom = this.at;
      this.discarded = 0;
    }
    if (this.discarded >= 32) return false;
    this.discarded++;
    return true;
  }
  take(movement = false) {
    if (movement && this.catchUp > 0 && this.at - this.stallAt < 1000) {
      this.catchUp--;
      return true;
    }
    if (this.tokens < 1) return false;
    this.tokens--;
    return true;
  }
}
module.exports = { ArenaInputBudget };
