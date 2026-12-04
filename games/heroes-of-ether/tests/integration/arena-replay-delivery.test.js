"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, writeFileSync, rmSync } = require("node:fs");
const os = require("node:os"), path = require("node:path");

test("the broadcast replay detects a packet delivered to the wrong camera", t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "killex-camera-replay-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stream = require.resolve("../../src/server/arena/state-stream");
  const fixture = path.join(dir, "camera.cjs");
  writeFileSync(fixture, `
    const normal = require(${JSON.stringify(stream)});
    let firstCamera;
    class CameraFixture extends normal.ArenaStateStream {
      constructor(ws, send, ...args) {
        if (ws.playerId === "p0") firstCamera = send;
        let first = true;
        super(ws, (peer, data) => {
          if (ws.playerId === "p1" && first) {
            first = false;
            firstCamera(peer, data);
          } else send(peer, data);
        }, ...args);
      }
    }
    module.exports = { ...normal, ArenaStateStream: CameraFixture };
  `);
  const env = { ...process.env, REPLAY_PROTOCOL: "sferorumiya-state-v19", REPLAY_FRAMES: "3",
    REPLAY_WARMUP: "1", REPLAY_ORDER: "AB", REPLAY_ROOMS: "1", REPLAY_FOOD: "12", REPLAY_DROPS: "4" };
  for (const key of ["REPLAY_BASELINE_PROTOCOL", "REPLAY_TRACE", "BASELINE_WIRE", "BASELINE_STREAM", "BASELINE_VISIBILITY"])
    delete env[key];
  const script = require.resolve("../../scripts/benchmarks/state-broadcast.cjs");
  const run = (baseline, options) => spawnSync(process.execPath, [script], {
    encoding: "utf8", timeout: 30000, env: { ...env, BASELINE_STREAM: baseline, ...options },
  });
  const control = run(stream);
  assert.equal(control.status, 0, control.stderr);
  assert.equal(JSON.parse(control.stdout).digest, "delivery-v1");
  // p0 is stalled on the first tick. Moving p1's first packet to p0 leaves
  // the byte stream and packet count intact when flattened across cameras.
  const wrongCamera = run(fixture);
  assert.equal(wrongCamera.status, 1, wrongCamera.stderr);
  assert.match(wrongCamera.stderr, /Arena replay output differs/);
  const sameScene = run(stream, { REPLAY_PROTOCOL: "sferorumiya-state-v22", REPLAY_BASELINE_PROTOCOL: "sferorumiya-state-v18", REPLAY_FRAMES: "8" });
  assert.equal(sameScene.status, 0, sameScene.stderr);
  assert.equal(JSON.parse(sameScene.stdout).digest, "decoded-delivery-v2");
  const baselineWire = path.join(dir, "wire.cjs");
  writeFileSync(baselineWire, `
    const wire = require(${JSON.stringify(require.resolve("../../public/shared/arena-wire"))});
    class DifferentDecoder extends wire.Decoder {
      decode(frame) { return { ...super.decode(frame), baselineOnly: true }; }
    }
    module.exports = { ...wire, Decoder: DifferentDecoder };
  `);
  const differentClient = run(stream, { REPLAY_BASELINE_PROTOCOL: "sferorumiya-state-v18", BASELINE_WIRE: baselineWire });
  assert.equal(differentClient.status, 1, differentClient.stderr);
  assert.match(differentClient.stderr, /Arena replay output differs/);
});
