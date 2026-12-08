"use strict";
const { capture, restore, install } = require("../../../src/server/arena/resident/arena-image");

// Reserve random numbers without losing unused values. If a worker fails,
// the synchronous step consumes exactly the same prefix, once.
class RandomTape {
  constructor(arena) {
    this.source = arena.random;
    this.values = [];
    this.offset = 0;
    arena.random = () => this.offset < this.values.length
      ? this.values[this.offset++] : this.source();
  }
  reserve(count) {
    this.values = this.values.slice(this.offset);
    this.offset = 0;
    while (this.values.length < count) this.values.push(this.source());
    return this.values;
  }
  consume(count) {
    if (!Number.isInteger(count) || count < 0 || count > this.values.length)
      throw Error("Invalid worker entropy count");
    this.offset = count;
  }
}
module.exports = { capture, restore, install, RandomTape };
