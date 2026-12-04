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

test("default browser re-entry honors one short Retry-After with the same request id", async t => {
  const names = ["LOAD_ARENA_ENTRY", "LOAD_COMBINED_ENTRY", "LOAD_ENTRY_WAITS"];
  const old = names.map(name => process.env[name]);
  t.after(() => names.forEach((name,i) => {
    if (old[i] === undefined) delete process.env[name]; else process.env[name] = old[i];
  }));
  process.env.LOAD_ARENA_ENTRY = "browser";
  process.env.LOAD_COMBINED_ENTRY = "1";
  delete process.env.LOAD_ENTRY_WAITS;
  const attempts = [];
  const server = http.createServer(async (req, res) => {
    if (req.url === "/api/profile") {
      res.end(JSON.stringify({profile:{id:"p",quickSlots:[],progress:{achievements:[]}},catalog:{},catalogVersion:"1",supportsArenaEntry:true}));
      return;
    }
    if (req.url !== "/api/arena-entry") { res.writeHead(404); res.end("{}"); return; }
    let text = "";
    for await (const part of req) text += part;
    attempts.push(JSON.parse(text).requestId);
    res.writeHead(429, {"Retry-After":"1"}); res.end(JSON.stringify({code:"RATE_LIMIT"}));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const setup = {url:"ws://127.0.0.1:" + server.address().port, profileId:"p", token:"fixture", roomId:"arena-1"};
  const lobby = lobbySession({}, setup, () => {}, () => {});
  lobby.metrics.welcomes = 1;
  await assert.rejects(lobby.enter(), /429.*RATE_LIMIT/);
  assert.equal(lobby.metrics.retriesAfterRefusal,1);
  assert.equal(lobby.metrics.secondWaits,0);
  assert.equal(attempts.length,2);
  assert.equal(attempts[0],attempts[1]);
});
