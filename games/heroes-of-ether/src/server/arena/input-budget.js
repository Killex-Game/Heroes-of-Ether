"use strict";

// One budget per connection. Only movement can spend the allowance accumulated
// during a measured server stall. Chat and purchases always use normal tokens.
class ArenaInputBudget {
  constructor() {
    this.tokens = 80;
    this.at = null;
    this.stallAt = -Infinity;
    this.catchUp = 0;
  }
  refresh(at, stallAt = -Infinity, allowance = 0) {
    if (this.at !== null) {
      this.tokens = Math.min(80, this.tokens + Math.max(0, at - this.at) * 0.04);
      if (stallAt !== this.stallAt) this.catchUp = allowance;
    }
    this.at = this.at === null ? at : Math.max(this.at, at);
    this.stallAt = stallAt;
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
