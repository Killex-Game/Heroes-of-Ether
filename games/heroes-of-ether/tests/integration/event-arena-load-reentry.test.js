"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { WebSocketServer } = require("ws");
const { createEventArenaClients } = require("../../scripts/benchmarks/event-arena-clients.cjs");

test("the soak client rejoins after a finished boss fight and still exposes a lost connection", {timeout: 8000}, async t => {
  let admissions = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/api/winter-bustle");
    res.writeHead(200, {"Content-Type": "application/json"});
    res.end(JSON.stringify({room: "room-" + ++admissions}));
  });
  const sockets = new WebSocketServer({server});
  t.after(() => {
    for (const peer of sockets.clients) peer.terminate();
    sockets.close();
    server.closeAllConnections();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const driver = await createEventArenaClients({url: "ws://127.0.0.1:" + server.address().port,
    kind: "winter-bustle", users: [{id: "player", token: "fixture-session"}], repeatFinishedBattles: true});
  t.after(() => driver.stop());
  const [first] = sockets.clients;
  const next = once(sockets, "connection");
  first.send(JSON.stringify({finished: true, timedOut: true}));
  first.close(1000);
  const [second] = await next;
  while (driver.stats().rejoins !== 1) await delay(5);
  assert.equal(driver.stats().completedVisits, 1);
  assert.equal(driver.stats().connected, 1);
  second.terminate();
  while (driver.stats().connected) await delay(5);
  await delay(50);
  assert.equal(admissions, 2);
  assert.equal(driver.stats().rejoinErrors, 0);
});
