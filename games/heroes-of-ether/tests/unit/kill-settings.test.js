"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const settings = require("../../src/server/admin/kill-settings");
const { KillDetector } = require("../../src/server/arena/kill-detector");

test("owner setting is durable in the journal and moderator writes are refused", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kill-settings-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const options = { filePath: path.join(dir, "profiles.json"), journal: true };
  let store = new ProfileStore(options);
  const access = { isOwner: actor => actor.id === "owner" };
  for (const enabled of [true, false]) {
    const input = { enabled, revision: settings.read(store).revision };
    assert.throws(() => settings.apply(store, access, { id: "moderator" }, input), /владелец/);
    const changed = settings.apply(store, access, { id: "owner", name: "Owner" }, input);
    await store.close();
    store = new ProfileStore(options);
    assert.deepEqual(settings.read(store), changed);
  }
  assert.equal(store.data.administration.audit.length, 2);
  await store.close();
});

test("stopping Kill discards pending reports before their queued write", async () => {
  let queued;
  const detector = new KillDetector({ profiles: { journal: {}, data: {} }, actionQueue: { use: item => { queued = item; } } });
  const pending = detector.report("player", {});
  await Promise.resolve();
  assert.ok(queued);
  detector.stopped = true;
  queued.prepare({}).finish();
  assert.equal(await pending, false);
});
