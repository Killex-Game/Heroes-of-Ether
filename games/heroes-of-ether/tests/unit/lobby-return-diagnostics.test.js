"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { EventEmitter, once } = require("node:events");
const { lobbySession } = require("../../scripts/benchmarks/arena-lobby-session.cjs");

test("return failures identify the failed step even after reservation cleanup", async t => {
  const server = http.createServer((req, res) => {
    if (req.url === "/api/profile" || req.url === "/api/profile/loadout") {
      res.end(JSON.stringify({profile:{id:"p",quickSlots:[],progress:{achievements:[]}},catalog:{},catalogVersion:"1"}));
    } else if (req.url.endsWith("/cancel")) {
      res.end("{}");
    } else {
      res.writeHead(503); res.end(JSON.stringify({code:"TEST_RESERVATION"}));
    }
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const setup = {url:"ws://127.0.0.1:" + server.address().port, profileId:"p", token:"fixture", roomId:"arena-1"};
  const old = new EventEmitter();
  old.close = () => old.emit("close");
  const client = {ws:old, lastLifeEndAt:performance.now()};
  const lobby = lobbySession(client, setup, () => {}, () => {});
  const frame = {profile:{id:"p",progress:{lastLife:{id:"one"}}},result:{id:"one"}};
  await lobby.finishLife(frame);
  assert.equal(lobby.metrics.failedReturn.stage,"reservation");
  assert.match(lobby.metrics.failedReturn.message,/503.*TEST_RESERVATION/);
  assert(lobby.metrics.failedReturn.elapsedMs >= 0);
  assert.equal(lobby.metrics.errors,1);
  assert.equal(lobby.metrics.returned,0);
  assert.equal(lobby.metrics.results,1);
  assert(lobby.transitioning());
  old.close = () => old.emit("error", Error("controlled socket failure"));
  const other = lobbySession(client, setup, () => {}, () => {});
  await other.finishLife(frame);
  assert.equal(other.metrics.failedReturn.stage,"close-socket");
  assert.equal(other.metrics.results,1);
});
