"use strict";
const { CircleIndex } = require("./spatial-collision-index");
const roomIndices = new WeakMap();

// Food moves between ticks but does not move during the pickup pass.
// Keep one bounded array of cell lists per room and rebuild only its links.
class FoodPickupIndex {
  constructor(room, columns, rows, size) {
    this.room = room;
    this.columns = columns;
    this.rows = rows;
    this.size = size;
    this.heads = new Uint32Array(columns * rows);
    this.visited = new Uint32Array(columns * rows);
    this.next = new Uint32Array(0);
    this.words = new Uint32Array(0);
    this.serial = 0;
  }
  rebuild(food) {
    this.heads.fill(0);
    if (food.length > this.next.length) {
      const capacity = 2 ** Math.ceil(Math.log2(food.length));
      this.next = new Uint32Array(capacity);
      this.words = new Uint32Array(Math.ceil(capacity / 32));
    }
    let largestRadius = 0;
    for (let i = 0; i < food.length; i++) {
      const orb = food[i], radius = orb.radius || 5.5;
      const x = Math.floor(orb.x / this.size), y = Math.floor(orb.y / this.size);
      if (!(Number.isFinite(orb.x) && Number.isFinite(orb.y) && x >= 0 && x < this.columns &&
          y >= 0 && y < this.rows && Number.isFinite(radius) && radius > 0 && radius <= this.size)) return false;
      largestRadius = Math.max(largestRadius, radius);
      const cell = y * this.columns + x;
      this.next[i] = this.heads[cell];
      this.heads[cell] = i + 1;
    }
    this.largestRadius = largestRadius;
    this.usedWords = Math.ceil(food.length / 32);
    return true;
  }
  queryOrdinals(regions, result) {
    if (++this.serial === 0xffffffff) { this.visited.fill(0); this.serial = 1; }
    this.words.fill(0, 0, this.usedWords);
    result.length = 0;
    for (const region of regions) {
      const radius = region.radius + this.largestRadius;
      // Preserve the general index's validation of unusual caller bounds.
      if (!(Number.isFinite(region.x) && Number.isFinite(region.y) && region.radius >= 0 &&
          Number.isFinite(radius) && radius < this.size * 30 &&
          Number.isSafeInteger(Math.floor(region.x / this.size)) && Number.isSafeInteger(Math.floor(region.y / this.size))))
        return new CircleIndex(this.room.ether, this.size, false, 5.5).queryOrdinals(regions, result);
      const left = Math.max(0, Math.floor((region.x - radius) / this.size));
      const right = Math.min(this.columns - 1, Math.floor((region.x + radius) / this.size));
      const top = Math.max(0, Math.floor((region.y - radius) / this.size));
      const bottom = Math.min(this.rows - 1, Math.floor((region.y + radius) / this.size));
      for (let y = top; y <= bottom; y++) {
        for (let x = left; x <= right; x++) {
          const cell = y * this.columns + x;
          if (this.visited[cell] === this.serial) continue;
          this.visited[cell] = this.serial;
          for (let link = this.heads[cell]; link; link = this.next[link - 1]) {
            const ordinal = link - 1;
            this.words[ordinal >>> 5] |= 1 << (ordinal & 31);
          }
        }
      }
    }
    for (let i = 0; i < this.usedWords; i++) {
      for (let mask = this.words[i]; mask; mask &= mask - 1)
        result.push((i << 5) + 31 - Math.clz32(mask & -mask));
    }
    return result;
  }
}
function forBoundedRoom(room, size) {
  const columns = Math.floor(room.world.width / size) + 1;
  const rows = Math.floor(room.world.height / size) + 1;
  if (columns > 0 && rows > 0 && columns * rows <= 4096 && room.ether.length <= 65536) {
    let grid = roomIndices.get(room);
    if (!grid || grid.columns !== columns || grid.rows !== rows || grid.size !== size) {
      grid = new FoodPickupIndex(room, columns, rows, size);
      roomIndices.set(room, grid);
    }
    if (grid.rebuild(room.ether)) return grid;
  }
}
function forRoom(room, size) {
  return forBoundedRoom(room, size) || new CircleIndex(room.ether, size, false, 5.5);
}
module.exports = { forRoom, forBoundedRoom };
