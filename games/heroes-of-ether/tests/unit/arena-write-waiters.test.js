"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { ArenaWriteWaiters } = require("../../src/server/arena/arena-write-waiters");

test("durable waits are bounded globally and per peer and release on disconnect", async () => {
  const waiters = new ArenaWriteWaiters({limit: 2, perTransport: 1});
  const first = new EventEmitter(), second = new EventEmitter(), batch = {};
  let wake = 0;
  const resume = () => wake++;
  const lost = waiters.wait(batch, first, resume);
  assert.equal(waiters.wait(batch, first, resume), false);
  const completed = waiters.wait(batch, second, resume);
  assert.equal(waiters.wait(batch, new EventEmitter(), resume), false);
  assert.equal(wake, 2);
  first.emit("close");
  assert.equal(await lost, false);
  assert.equal(first.listenerCount("close"), 0);
  waiters.finish(batch, true);
  assert.equal(await completed, true);
  assert.equal(second.listenerCount("close"), 0);
  assert.deepEqual(waiters.stats(), {pending: 0, rejected: 2, timedOut: 0, disconnected: 1});
});

test("expiring an HTTP wait does not cancel the underlying commit", async () => {
  const waiters = new ArenaWriteWaiters({timeoutMs: 10}), batch = {}, socket = new EventEmitter();
  assert.equal(await waiters.wait(batch, socket, () => {}), false);
  assert.equal(socket.listenerCount("close"), 0);
  waiters.finish(batch, true);
  assert.equal(waiters.stats().timedOut, 1);
  assert.equal(waiters.stats().pending, 0);
  const closed = waiters.wait({}, socket, () => {});
  waiters.close();
  assert.equal(await closed, false);
  assert.equal(socket.listenerCount("close"), 0);
});
