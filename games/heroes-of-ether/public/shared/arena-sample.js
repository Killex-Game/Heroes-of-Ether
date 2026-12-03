"use strict";
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.KillexArenaSample = factory();
})(typeof window !== "undefined" ? window : globalThis, () => {
  const bounds = [16, 33, 50, 100, 250, 500, 1000, 3000];
  function histogram() {
    return { bins: Array(bounds.length + 1).fill(0), sum: 0 };
  }
  function add(h, ms) {
    if (!Number.isFinite(ms) || ms < 0) return;
    ms = Math.min(60000, ms);
    let i = 0;
    while (i < bounds.length && ms > bounds[i]) i++;
    h.bins[i]++;
    h.sum += Math.round(ms);
  }
  function start(socket, reconnect = false) {
    if (Math.random() >= 1 / 16) return null;
    let raf = histogram(),
      state = histogram(),
      lastRaf,
      lastState;
    let joinedAt = performance.now(),
      next = joinedAt + 30000;
    const reset = () => {
      lastRaf = lastState = undefined;
      if (document.hidden) joinedAt = undefined;
    };
    if (document.hidden) joinedAt = undefined;
    document.addEventListener("visibilitychange", reset);
    socket.addEventListener(
      "close",
      () => document.removeEventListener("visibilitychange", reset),
      { once: true },
    );
    function send(value) {
      if (socket.readyState !== 1 || socket.bufferedAmount > 32768) return false;
      try {
        socket.send(JSON.stringify({ type: "clientTiming", ...value }));
        return true;
      } catch {
        return false;
      }
    }
    return {
      raf(now) {
        if (document.hidden) return;
        if (lastRaf !== undefined) add(raf, now - lastRaf);
        lastRaf = now;
      },
      state() {
        if (document.hidden) return;
        const now = performance.now();
        if (joinedAt !== undefined) {
          send({ first: Math.min(60000, Math.round(now - joinedAt)), reconnect });
          joinedAt = undefined;
        }
        if (lastState !== undefined) add(state, now - lastState);
        lastState = now;
        if (now >= next) {
          send({ raf, state });
          raf = histogram();
          state = histogram();
          next = now + 30000;
        }
      },
    };
  }
  return { bounds, histogram, add, start };
});
