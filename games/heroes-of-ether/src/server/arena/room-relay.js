"use strict";
const http = require("node:http");
const {createHash} = require("node:crypto");
const wire = require("../../../public/shared/arena-wire");
const emotes = require("../../../public/shared/arena-emotes");
const publicProtocols = new Set(Object.entries(wire).filter(([key,v]) =>
  key.endsWith("PROTOCOL") && typeof v === "string").map(([,v]) => v));
publicProtocols.add(require("../../../public/shared/platform-contract").stateProtocol(1));
publicProtocols.add(emotes.BATCH_PROTOCOL);

// Owners are reached through a loopback listener or an authenticated private tunnel.
// Only negotiated game protocols and a single-use seat ticket reach this listener.
function relayRoom({port, path, ticket, request, socket, head, isCurrent, track}) {
  const key = request.headers["sec-websocket-key"];
  const offers = (request.headers["sec-websocket-protocol"] || "").split(",").map(x=>x.trim());
  const protocols = offers.filter(p=>publicProtocols.has(p));
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !protocols.length ||
      request.headers["sec-websocket-version"] !== "13" || typeof key !== "string" ||
      !/^[a-zA-Z0-9+/]{22}==$/.test(key) || !/^[\w-]{43}$/.test(ticket)) {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    return;
  }
  const expected = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  const upstream = http.request({hostname:"127.0.0.1",port,path,agent:false,headers:{
    Upgrade:"websocket",Connection:"Upgrade","Sec-WebSocket-Key":key,"Sec-WebSocket-Version":"13",
    "Sec-WebSocket-Protocol":protocols.concat("ticket."+ticket).join(", ")
  }});
  let remote, upgraded = false;
  const stop = () => { upstream.destroy(); remote?.destroy(); socket.destroy(); };
  const timeout = setTimeout(stop,4000);
  track.add(socket);
  socket.once("close", () => { clearTimeout(timeout); track.delete(socket); upstream.destroy(); remote?.destroy(); });
  socket.on("error",stop);
  upstream.on("error", () => {
    clearTimeout(timeout);
    if (!socket.destroyed && !upgraded) socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
    else stop();
  });
  upstream.on("response", res => {
    clearTimeout(timeout); res.resume();
    const code = res.statusCode === 409 ? "409 Conflict" : "503 Service Unavailable";
    socket.end("HTTP/1.1 "+code+"\r\nConnection: close\r\n\r\n");
  });
  upstream.on("upgrade",(res,peer,remaining) => {
    clearTimeout(timeout);
    remote = peer;
    peer.once("error",stop);
    const selected = res.headers["sec-websocket-protocol"];
    if (socket.destroyed || !isCurrent() || res.headers["sec-websocket-accept"] !== expected ||
        !protocols.includes(selected)) return stop();
    upgraded = true;
    peer.once("close",()=>socket.destroy());
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: "+
      expected+"\r\nSec-WebSocket-Protocol: "+selected+"\r\n\r\n");
    if (remaining.length) socket.write(remaining);
    if (head.length) peer.write(head);
    socket.pipe(peer).pipe(socket);
  });
  upstream.end();
}
module.exports = {relayRoom};
