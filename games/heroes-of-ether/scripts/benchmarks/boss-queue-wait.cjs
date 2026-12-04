"use strict";

// Exclusive intervals until the first selection. Commit overlap is a second,
// independent measurement: a skipped turn may also spend time in a commit.
const reasons = ["arrival", "conflict", "full", "policy"];
function install(queuePrototype, now) {
  const clocks = new WeakMap(), tracked = new WeakMap();
  const commit = queuePrototype.commit, takeBatch = queuePrototype.takeBatch;
  function clock(queue) {
    let c = clocks.get(queue);
    if (!c) { c = {elapsed: 0, depth: 0, since: 0}; clocks.set(queue, c); }
    return c;
  }
  function busyAt(c, time) { return c.elapsed + (c.depth ? time - c.since : 0); }
  function interval(state, at, next) {
    state.ms[state.reason] += at - state.boundary;
    state.boundary = at;
    state.reason = next;
  }
  queuePrototype.commit = async function (...args) {
    const c = clock(this);
    if (c.depth === 0) c.since = now();
    c.depth++;
    try { return await commit.apply(this, args); }
    finally {
      c.depth--;
      if (c.depth === 0) c.elapsed += now() - c.since;
    }
  };
  queuePrototype.takeBatch = function (...args) {
    const original = this.waiting;
    const special = (original[0]?.gift && !this.deferred.has(original[0])) ||
      (this.fairRetries && original.some(cmd => this.deferred.has(cmd)));
    const batch = takeBatch.apply(this, args);
    const at = now(), busy = busyAt(clock(this), at);
    for (const cmd of batch) {
      const state = tracked.get(cmd);
      if (!state) continue;
      interval(state, at, null);
      state.ms.previousCommit = busy - state.busyStart;
      state.selected = true;
      tracked.delete(cmd);
    }
    // In the default selector a scanned, unselected command has an earlier
    // owner/target dependency. Once the group fills, the suffix is untouched.
    // The gift-only selector can splice the old array; use its remaining list.
    const full = !special && batch.length === this.maxBatchSize;
    const lastSelected = full ? batch.at(-1) : null;
    let beyondLimit = false;
    for (const cmd of (special ? this.waiting : original)) {
      if (cmd === lastSelected) beyondLimit = true;
      const state = tracked.get(cmd);
      if (state) {
        const reason = special ? "policy" : beyondLimit ? "full" : "conflict";
        interval(state, at, reason);
        state.skips[reason]++;
      }
    }
    return batch;
  };
  return {
    admit(queue, command, at) {
      const state = { reason: "arrival", boundary: at, busyStart: busyAt(clock(queue), at),
        selected: false, ms: { arrival: 0, conflict: 0, full: 0, policy: 0, previousCommit: 0 },
        skips: {conflict: 0, full: 0, policy: 0} };
      tracked.set(command, state);
      return state;
    },
    close() { queuePrototype.commit = commit; queuePrototype.takeBatch = takeBatch; },
  };
}
function add(totals, state) {
  if (!state?.selected) return;
  totals.selected++;
  for (const reason of reasons) totals.ms[reason] += state.ms[reason];
  totals.ms.previousCommit += state.ms.previousCommit;
  for (const reason of ["conflict","full","policy"]) totals.skips[reason] += state.skips[reason];
}
function empty() {
  return { selected: 0, ms: {arrival: 0, conflict: 0, full: 0, policy: 0, previousCommit: 0},
    skips: {conflict: 0, full: 0, policy: 0} };
}
module.exports = {install, add, empty};
