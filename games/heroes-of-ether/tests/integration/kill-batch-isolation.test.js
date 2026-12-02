"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { temporary } = require("../temp");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { recover } = require("../../src/server/profiles/profile-journal");
const { ArenaBoosterQueue } = require("../../src/server/profiles/arena-booster-queue");
const { KillDetector } = require("../../src/server/arena/kill-detector");

test("another player's invalid review cannot cancel or repeat a durable booster cast", async t => {
  const filePath = path.join(temporary(t, "review-cast"), "profiles.json");
  const store = new ProfileStore({ filePath, journal:true });
  try {
    const actor = store.open(), subject = store.open();
    store.transact(actor.token, randomUUID(), "fixture", p => { p.inventory.meat = 2; });
    const queue = new ArenaBoosterQueue(store);
    const prepare = t.mock.method(queue, "prepare");
    const detector = new KillDetector({ profiles:store, actionQueue:queue });
    const request = randomUUID();
    const cast = () => new Promise((resolve,reject) => queue.use({
      owner:actor.profile.id, fail:reject,
      prepare(batch) {
        const result = store.consume(actor.token, "meat", request, "review-test-life",
          () => ({mass:500}), true, batch);
        return { finish:() => resolve(result.replay) };
      }
    }));
    const [first] = await Promise.all([cast(), assert.rejects(
      detector.report(subject.profile.id, {reason:"arena-repeated-patterns"}), /Kill/
    )]);
    assert.equal(first,false);
    assert.deepEqual(prepare.mock.calls[0].arguments[0].map(cmd=>cmd.owner), [actor.profile.id,subject.profile.id]);
    assert.equal(await cast(),true);
    await queue.running;
    const disk = recover(filePath).data;
    const stored = id => Object.values(disk.profiles).find(p=>p.id===id);
    assert.deepEqual(stored(actor.profile.id),store.byId(actor.profile.id));
    assert.equal(stored(actor.profile.id).inventory.meat,1);
    assert.equal(stored(subject.profile.id).kill,undefined);
    assert.deepEqual(stored(subject.profile.id),store.byId(subject.profile.id));
  } finally { await store.close(); }
});
