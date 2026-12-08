"use strict";
// The two authorized ends of an isolated benchmark. Only the room and load-client
// fixtures can run here. No live account, HTTP game handler or database credentials.
const fs = require("node:fs");
const https = require("node:https");
const path = require("node:path");
const { fork } = require("node:child_process");
const { once, EventEmitter } = require("node:events");
const { WebSocket, WebSocketServer } = require("ws");

const roles = new Map([["room", "child.cjs"], ["players", "peers.cjs"]]);
const maxPayload = 8 * 1024 * 1024;

function identity() {
  const dir = process.env.ROOM_BENCH_TLS;
  if (!dir) throw Error("Set the isolated benchmark TLS directory");
  return Object.fromEntries(["ca", "cert", "key"].map(name =>
    [name, fs.readFileSync(path.join(dir, name + ".pem"))]));
}

// TCP can stay open across a silent network partition. Both ends retire the
// old simulation channel when it stops answering within the room lease.
function watchRoomChannel(ws, ttl = require("../../../config/arena-rooms.json").workerHeartbeatTtlMs) {
  let lastPong = performance.now();
  ws.on("pong", () => { lastPong = performance.now(); });
  const timer = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (performance.now() - lastPong >= ttl) ws.terminate();
    else ws.ping();
  }, Math.max(10, Math.floor(ttl / 4)));
  timer.unref();
  ws.once("close", () => clearInterval(timer));
}

async function connect(role) {
  const endpoint = new URL(process.env.ROOM_BENCH_REMOTE);
  if (endpoint.protocol !== "wss:" || !roles.has(role)) throw Error("Invalid fixture endpoint");
  endpoint.pathname = "/" + role;
  const ws = new WebSocket(endpoint, { ...identity(), handshakeTimeout:6000, perMessageDeflate:false, maxPayload });
  await once(ws, "open");
  if (role === "room") watchRoomChannel(ws);
  const channel = new EventEmitter();
  channel.connected = true;
  channel.send = message => ws.send(JSON.stringify(message));
  channel.kill = () => ws.terminate();
  ws.on("message", raw => {
    let message;
    try { message = JSON.parse(raw); } catch { ws.terminate(); return; }
    channel.emit("message", message);
  });
  ws.on("error", () => ws.terminate());
  ws.on("close", () => {
    channel.connected = false;
    channel.emit("exit");
  });
  return channel;
}

async function serve() {
  const port = Number(process.env.ROOM_BENCH_PORT || 0);
  const server = https.createServer({ ...identity(), requestCert:true, rejectUnauthorized:true,
    minVersion:"TLSv1.2", handshakeTimeout:4000 }, (_req,res) => res.writeHead(404).end());
  const wss = new WebSocketServer({ noServer:true, perMessageDeflate:false, maxPayload });
  const active = new Map();
  const allowedAddress = process.env.ROOM_BENCH_PEER_ADDRESS;
  if ((process.env.ROOM_BENCH_BIND || "127.0.0.1") !== "127.0.0.1" && !allowedAddress)
    throw Error("A non-loopback test listener requires a coordinator address");
  server.on("connection", socket => {
    if (allowedAddress && socket.remoteAddress?.replace(/^::ffff:/, "") !== allowedAddress) socket.destroy();
  });
  server.on("upgrade", (request, socket, head) => {
    const role = request.url.slice(1);
    if (!socket.authorized || !roles.has(role) || active.has(role)) return socket.destroy();
    wss.handleUpgrade(request, socket, head, ws => {
      if (role === "room") watchRoomChannel(ws);
      const child = fork(path.join(__dirname, roles.get(role)), [], {
        stdio:["ignore","ignore","inherit","ipc"], serialization:"advanced"
      });
      active.set(role, child);
      child.on("message", message => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
      });
      const end = () => { if (active.get(role) === child) active.delete(role); ws.close(); };
      child.once("exit", end);
      child.once("error", () => { child.kill(); end(); });
      ws.on("message", raw => {
        if (!child.connected) return;
        try { child.send(JSON.parse(raw), error => { if (error) ws.terminate(); }); }
        catch { ws.terminate(); }
      });
      ws.on("error", () => ws.terminate());
      ws.once("close", () => child.kill());
    });
  });
  server.listen(port, process.env.ROOM_BENCH_BIND || "127.0.0.1");
  await once(server, "listening");
  console.log(JSON.stringify({fixture:true, port:server.address().port}));
  function stop() {
    for (const ws of wss.clients) ws.terminate();
    for (const child of active.values()) child.kill();
    server.close();
  }
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

module.exports = {connect,identity,watchRoomChannel};
if (require.main === module) serve().catch(error => { console.error(error.message); process.exitCode=1; });
