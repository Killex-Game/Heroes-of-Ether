"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { readJournalLines } = require("../../src/server/profiles/journal-line-reader");

test("journal byte boundaries preserve long Unicode records and discard only an uncommitted active tail", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "journal-boundary-"));
  const file = path.join(dir, "log");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const block = 256 * 1024;
  const long = "x".repeat(block - 3) + "🐲" + "ю".repeat(block + 9);
  const lines = [long, "ёж", "a".repeat(block), "ок"];
  const complete = Buffer.from("\n" + lines.join("\n\n") + "\n");
  const rejected = () => { throw Error("truncated"); };
  for (const tail of [Buffer.alloc(0), Buffer.from([0xf0, 0x9f]), Buffer.alloc(3 * block + 9, 120)]) {
    fs.writeFileSync(file, Buffer.concat([complete, tail]));
    const seen = [];
    assert.equal(readJournalLines(file, line => seen.push(line)), complete.length);
    assert.deepEqual(seen, lines);
    if (tail.length) {
      assert.throws(() => readJournalLines(file, () => assert.fail("applied a torn seal"), rejected), /truncated/);
    } else {
      assert.throws(() => readJournalLines(file, () => { throw Error("stop"); }, rejected), /stop/);
    }
  }
  fs.writeFileSync(file, Buffer.alloc(block + 11, 120));
  assert.equal(readJournalLines(file, () => assert.fail("uncommitted")), 0);
  fs.writeFileSync(file, "");
  assert.equal(readJournalLines(file, () => assert.fail("empty"), rejected), 0);
});
