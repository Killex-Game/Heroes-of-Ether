"use strict";

// Run each measurement in a fresh process. The fixture is synthetic and does
// not open the live world or submit transactions to the game.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const [mode, directory, countArg, sourceArg] = process.argv.slice(2);
const count = Number(countArg);
assert(Number.isSafeInteger(count) && count >= 128);
const file = path.join(path.resolve(directory), "profiles.json");
const segment = file + ".wal-" + count;
const digest = value => createHash("sha256").update(value).digest("hex");
const profiles = 128;
const playerId = revision => "p" + ((revision - 1) % profiles);

function values(revision) {
  return { coins: revision * 3, splits: revision % 16, inventory: { fire: revision % 31 },
    lastReceipt: { id: "receipt-" + revision, source: "arena", message: "Награда героя 🐲 " + revision,
      parts: [1, 3, 7, 15], gifts: ["Кольцо", "Маска"], clan: "Север" } };
}
if (mode === "prepare") {
  fs.mkdirSync(directory);
  const rows = Object.fromEntries(Array.from({ length: profiles }, (_, i) => ["p" + i, {}]));
  fs.writeFileSync(file, JSON.stringify({ profiles: rows }), { flag: "wx" });
  const fd = fs.openSync(segment, "wx");
  try {
    for (let revision = 1; revision <= count; revision++) {
      const edit = { set: values(revision), remove: [] };
      const body = JSON.stringify({ revision, change: { set: {}, remove: [], tables: {
        profileEdits: { [playerId(revision)]: edit } } } });
      fs.writeSync(fd, digest(body) + " " + body + "\n");
    }
  } finally { fs.closeSync(fd); }
} else {
  assert(["recover", "pinned"].includes(mode));
  const source = path.resolve(sourceArg);
  const { recover } = require(path.join(source, "profiles/profile-journal"));
  const { PinnedWorldReader } = require(path.join(source, "persistence/pinned-world-reader"));
  const reader = new PinnedWorldReader();
  if (mode === "pinned") reader.read({ file, revision: 0, files: [] });
  const start = performance.now();
  const saved = mode === "recover" ? recover(file, false, [segment])
    : reader.read({ file, revision: count, files: [segment] });
  const elapsedMs = performance.now() - start;
  const maxRssKiB = process.resourceUsage().maxRSS;
  assert.equal(saved.revision, count);
  assert.equal(Object.keys(saved.data.profiles).length, profiles);
  for (let i = count - profiles + 1; i <= count; i++)
    assert.deepEqual(saved.data.profiles[playerId(i)], values(i));
  if (mode === "pinned") assert.deepEqual(reader.stats, { incremental: true, replayed: count, readFiles: 1 });
  console.log(JSON.stringify({ mode, commits: count, bytes: fs.statSync(segment).size, elapsedMs,
    maxRssKiB, sha256: digest(JSON.stringify(saved.data)) }));
}
