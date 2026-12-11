"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { Worker } = require("node:worker_threads");
const { ProfileJournal, recover } = require("../../src/server/profiles/profile-journal");

function fixture(t, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "killex-booster-deadline-")), name = path.join(dir, "profiles.json");
  const journal = new ProfileJournal(name, options);
  t.after(async () => { if (!journal.closed) await journal.close(); fs.rmSync(dir, {recursive:true, force:true}); });
  return { name, journal };
}

test("a hung booster staging job stays unpublished and bounds the next retry until it retires", async t => {
  let retired, hungFile;
  const exit = new Promise(resolve => { retired = resolve; });
  let first = true;
  class SlowStage extends EventEmitter {
    ref() {}
    unref() {}
    postMessage(bytes) { fs.writeFileSync(hungFile, bytes); }
    terminate() { return exit; }
  }
  const old = new SlowStage();
  const { journal, name } = fixture(t, {
    boosterStageTimeoutMs: 25,
    boosterWorkerFactory(temporary) {
      if (first) { first = false; hungFile = temporary; return old; }
      assert.notEqual(temporary, hungFile);
      return new Worker(require.resolve("../../src/server/profiles/profile-booster-worker"), {
        workerData:temporary,
      });
    },
  });
  const next = {profiles:{p:{coins:99}}};
  await assert.rejects(journal.stage(next), /staging deadline exceeded/);
  assert.equal(journal.boosterStageTimeouts, 1);
  assert.equal(journal.revision, 0);
  assert(!recover(name).data?.profiles?.p);
  await assert.rejects(journal.stage(next), /recovering/);
  old.emit("message", null);
  assert.equal(journal.revision, 0);
  assert.equal(old.listenerCount("message"), 0);
  const completed = journal.boosterRetirement;
  retired();
  await completed;
  journal.boosterStageTimeoutMs = 1000;
  const entry = await journal.stage(next);
  assert(journal.publishStaged(entry, next));
  assert.equal(recover(name).data.profiles.p.coins, 99);
});

test("only the latest returned staging handle can publish at a shared revision", async t => {
  const { journal, name } = fixture(t);
  const initial = {profiles:{p:{coins:15}}}, latest = {profiles:{p:{coins:20}}};
  const first = await journal.stage(initial), second = await journal.stage(latest);
  assert.equal(first.revision, second.revision);
  assert.equal(journal.publishStaged(first, initial), false);
  assert.equal(journal.publishStaged(second, latest), true);
  assert.equal(journal.publishStaged(second, latest), false);
  assert.equal(recover(name).data.profiles.p.coins, 20);
});

test("a reply dispatched after the elapsed deadline cannot win ahead of the timer", async t => {
  class DelayedReply extends EventEmitter {
    ref() {}
    unref() {}
    postMessage() {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
      this.emit("message",null);
    }
    terminate() { return Promise.resolve(0); }
  }
  const { journal, name } = fixture(t, {boosterStageTimeoutMs:5,boosterWorkerFactory:()=>new DelayedReply()});
  await assert.rejects(journal.stage({profiles:{p:{coins:99}}}), /staging deadline exceeded/);
  assert.equal(journal.boosterStageTimeouts,1);
  assert.equal(recover(name).revision,0);
});

test("startup clears only orphaned staging files in the own journal namespace", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"killex-stage-orphans-"));
  const file = path.join(dir,"profiles.json"), other = file + ".booster-pending-not-a-generation";
  const stage = file + ".booster-pending-" + require("node:crypto").randomUUID();
  fs.writeFileSync(stage,"unpublished");
  fs.writeFileSync(other,"unrelated");
  const journal = new ProfileJournal(file);
  t.after(async () => { await journal.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  assert.equal(fs.existsSync(stage),false);
  assert.equal(fs.readFileSync(other,"utf8"),"unrelated");
  assert.equal(recover(file).revision,0);
});
