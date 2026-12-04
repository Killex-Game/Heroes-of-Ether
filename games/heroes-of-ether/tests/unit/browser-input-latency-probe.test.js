"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { observeControls } = require("../../scripts/benchmarks/browser-input-latency.cjs");

test("a reversal crossing the same distance is visible at both low and high frame rates", () => {
  for (const sign of [-1, 1]) {
    for (const step of [0.125, 0.025]) {
      let pointerMove;
      const window = { addEventListener(type, cb) { if (type === "pointermove") pointerMove = cb; } };
      class WebSocket { addEventListener() {} send() {} }
      vm.runInNewContext(`(${observeControls.toString()})()`, { window, WebSocket, performance, innerWidth: 100 });
      const ws = new window.WebSocket(), probe = window.arenaLatency;
      probe.decode(0, 1);
      probe.draw(0);
      probe.timeline(100, 0, 1150, 200, 1.08);
      probe.arm(sign);
      pointerMove({ isTrusted: true, clientX: 50 + sign * 30 });
      ws.send(JSON.stringify({ type: "move", x: sign * 30 }));

      // The old movement continues briefly, then stops. Neither is the reversal.
      probe.decode(-sign, 2);
      probe.draw(-sign);
      probe.draw(-sign);
      assert.equal(probe.samples.length, 0);
      probe.decode(-sign + 0.5 * sign, 3);
      probe.timeline(250, 50, 1200, 200, 1.08);
      for (let i = 1; i <= Math.ceil(0.125 / step); i++) {
        const distance = i * step;
        probe.draw(sign * (-1 + distance));
        if (distance < 0.1) assert.equal(probe.samples.length, 0);
      }
      assert.equal(probe.samples.length, 1);
      assert.equal(probe.samples[0].sequence, 3);
      assert.equal(probe.samples[0].bufferAtSend.distanceMs, 1050);
      assert.equal(probe.samples[0].bufferAtDraw.distanceMs, 950);
    }
  }
});
