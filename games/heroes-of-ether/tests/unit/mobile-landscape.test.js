const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const source = fs.readFileSync(require.resolve("../../public/ui/arena/landscape-entry.js"), "utf8");
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

function device({ touch = true, nativeLock = false, fullscreen = true, installed = false } = {}) {
  const calls = [], clicks = new Set();
  const document = {
    visibilityState: "visible", fullscreenEnabled: fullscreen,
    documentElement: { async requestFullscreen() { calls.push("fullscreen"); document.fullscreenElement = this; } },
    addEventListener(type, handler) { if (type === "click") clicks.add(handler); },
    removeEventListener(type, handler) { if (type === "click") clicks.delete(handler); },
  };
  const window = {};
  const screen = {orientation:{async lock(to) {
    calls.push(to);
    if (!nativeLock && !document.fullscreenElement) throw Error("User gesture required");
  }}};
  vm.runInNewContext(source,{window,document,screen,navigator:{maxTouchPoints:touch ? 5 : 0},AbortController,
    matchMedia:query => ({matches:query.includes("pointer") ? touch : query.includes("display-mode") ? installed : true})});
  return { calls, window, tap() {
    for (const handler of clicks) handler({isTrusted:true,target:{closest:()=>null}});
  }};
}
test("mobile launch requests landscape and uses the first tap when fullscreen is required",async () => {
  const mobile = device();
  await nextTurn();
  assert.deepEqual(mobile.calls,["landscape"]);
  mobile.tap(); await nextTurn();
  mobile.tap(); await nextTurn();
  assert.deepEqual(mobile.calls,["landscape","fullscreen","landscape"]);
  mobile.window.KillexArenaLandscape.stop();
});
test("standalone launch accepts the device lock and desktop does not request rotation",async () => {
  const app = device({nativeLock:true,installed:true}), pc = device({touch:false});
  await nextTurn();
  app.tap(); pc.tap(); await nextTurn();
  assert.deepEqual(app.calls,["landscape"]);
  assert.deepEqual(pc.calls,[]);
  const manifest = require("../../public/game-manifest.json");
  assert.equal(manifest.orientation,"landscape");
  assert.equal(manifest.display,"standalone");
});
test("portrait lobby stays interactive when the embed denies orientation and fullscreen",async () => {
  const mobile = device({fullscreen:false});
  await nextTurn();
  mobile.tap(); await nextTurn();
  assert.deepEqual(mobile.calls,["landscape","landscape"]);
});
