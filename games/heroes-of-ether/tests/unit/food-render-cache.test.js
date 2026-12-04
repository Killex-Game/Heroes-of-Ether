"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const filename = require.resolve("../../public/arena/food-and-frame-renderer.js");
const window = { KillexMotionPreference: { matches: false } };
vm.runInNewContext(fs.readFileSync(filename, "utf8"), { window, Image: class {} }, { filename });
const { FoodRenderer } = window.KillexArenaArt;

for (const [field, next] of Object.entries({
  x: 25, y: 29, radius: 8, value: 5, artValue: "nut-cluster", color: "red",
})) {
  test("Stationary ether repaints a tile when only " + field + " changes", () => {
    const renderer = new FoodRenderer();
    const orb = { id: "drop", x: 20, y: 21, radius: 5, value: 1, artValue: 1, color: "gold" };
    const neighbor = { ...orb, id: "neighbor", x: 40 };
    renderer.sync([orb, neighbor]);
    const cell = [...renderer.cells.values()][0];
    cell.dirty = false;
    renderer.sync([{ ...orb }, neighbor]);
    assert.equal(cell.dirty, false);
    orb[field] = next;
    renderer.sync([orb, neighbor]);
    assert.equal(cell.dirty, true);
    assert.equal(cell.orbs.get(orb.id)[field], next);
    assert.equal(cell.orbs.get(neighbor.id), neighbor);
    renderer.sync([]);
    assert.equal(renderer.cells.size, 0);
  });
}
