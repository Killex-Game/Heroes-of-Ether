"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("every game entry and the offline fallback use the same browser tab name", () => {
  const game = path.resolve(__dirname, "../..");
  const pages = fs.readdirSync(path.join(game, "public"))
    .filter(name => name.endsWith(".html"))
    .map(name => path.join("public", name));
  pages.push("deployment/maintenance/maintenance.html");

  for (const file of pages) {
    const html = fs.readFileSync(path.join(game, file), "utf8");
    const titles = [...html.matchAll(/<title>([^<]*)<\/title>/gi)].map(match => match[1]);
    assert.deepEqual(titles, ["Герои Эфира"], file);
  }
});
