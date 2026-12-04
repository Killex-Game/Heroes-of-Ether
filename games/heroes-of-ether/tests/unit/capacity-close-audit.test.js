"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { audit } = require("../../scripts/benchmarks/audit-capacity.cjs");

test("boss chat and casts without a final reply use their own durable receipts", t => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), "killex-close-receipts-"));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  for (const folder of ["local-1-1", "data", "acks"]) fs.mkdirSync(path.join(output, folder));
  const write = (name, value) => fs.writeFileSync(path.join(output, name), JSON.stringify(value));
  const profileId = "simulated-player";
  const profile = { id: profileId, testFixture: "database-capacity-20261110", inventory: {}, receipts: {} };
  const messages = {};
  const chatKey = id => createHash("sha256").update(JSON.stringify([profileId, id])).digest("hex");
  const acks = Array.from({ length: 101 }, (_, i) => {
    const id = "chat-with-reply-" + i;
    messages[chatKey(id)] = { id };
    return JSON.stringify({ key: "fixture", id, type: "joker:chat" });
  });
  messages[chatKey("chat-committed")] = { id: "chat-committed" };
  profile.receipts["cast-committed"] = "rocket";
  // A receipt in the other ledger must not turn a dropped chat into a success.
  profile.receipts["chat-dropped"] = "unrelated";
  write("data/profiles.json", { version: 14, profiles: { fixture: profile } });
  write("data/clan-chat.json", { messageReceipts: messages });
  fs.writeFileSync(path.join(output, "acks", "peer.ndjson"), acks.join("\n") + "\n");
  const action = (id, type) => ({ profileId, id, type });
  write("local-1-1/summary.json", { code: 0, evidence: output, rows: [{
    lobbyDrain: [{ unconfirmed: [action("ordinary-dropped")] }],
    jokerDrain: { unconfirmed: [action("chat-with-reply-0", "joker:chat"),
      action("chat-committed", "joker:chat"),
      { ...action("cast-committed", "joker:rocket"), socketClosed: true, msBeforeFinish: 0 },
      { ...action("chat-dropped", "joker:chat"), socketClosed: false, msBeforeFinish: null }] },
  }] });
  const result = audit(output);
  assert.equal(result.types["joker:chat"], acks.length);
  assert.deepEqual(result.unconfirmed, { confirmedDuringClose: 1, committedWithoutReply: 2, noReceipt: 2 });
  assert.deepEqual(result.unconfirmedActions, [
    { type: "unknown", outcome: "noReceipt" },
    { type: "joker:chat", outcome: "confirmedDuringClose" },
    { type: "joker:chat", outcome: "committedWithoutReply" },
    { type: "joker:rocket", outcome: "committedWithoutReply", socketClosed: true, msBeforeFinish: 0 },
    { type: "joker:chat", outcome: "noReceipt", socketClosed: false },
  ]);
  delete messages[chatKey("chat-with-reply-0")];
  write("data/clan-chat.json", { messageReceipts: messages });
  assert.throws(() => audit(output), /Chat ACK absent/);
});
