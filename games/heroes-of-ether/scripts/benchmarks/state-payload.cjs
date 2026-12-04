/* Offline packet-size diagnostic with real room physics and all booster types.
 * No sockets, saved profiles or inventory claims. Not a capacity benchmark. */
"use strict";
const { EventEmitter } = require("node:events");
const fs = require("node:fs"), path = require("node:path");
const { RoomFixture } = require("./resident-room-processes/room-fixture.cjs");
const wire = require("../../public/shared/arena-wire");
const protocol = process.env.PAYLOAD_PROTOCOL || wire.PROTOCOL;
if (!Object.entries(wire).some(([key, value]) => key.endsWith("PROTOCOL") && key !== "LIFE_PROFILE_PROTOCOL" && value === protocol))
  throw Error("Unknown arena state protocol: " + protocol);
const frames = Number(process.env.PAYLOAD_FRAMES || 240);
if (!Number.isSafeInteger(frames) || frames < 1 || frames > 2400) throw Error("Invalid frame count");
const at = Date.UTC(2026, 10, 13, 12);
const profiles = Array.from({ length:35 }, (_, i) => ({ id:"p"+i, name:"Тест "+i,
  level:600, skinId:"default-1", appearance:{}, account:{vipUntil:at+86400000,premiumUntil:at+86400000} }));
const room = new RoomFixture("room-1", profiles, 1000, () => {}, "payload");
const traceFile = process.env.PAYLOAD_TRACE && path.resolve(process.env.PAYLOAD_TRACE);
if (traceFile && fs.existsSync(traceFile)) throw Error("Use a new trace file");
const trace = traceFile && { version:1, ownerIds:room.players.map(p=>p.id), frames:[] };
let captured;
if (trace) {
  const snapshot=room.arena.snapshot.bind(room.arena);
  room.arena.snapshot=(...args)=>(captured=snapshot(...args));
}
const packets = [], fields = {}, playerFields = {}, foodMetadata = {};
const steady = {afterTick:20, bytes:0, packets:0, fields:{}, playerFields:{}, partFormats:{}, formationFields:{}};
let bytes = 0, count = 0, births = 0, binaryMotionBytes = 0, maximum = 0;
function add(target, key, value, subtotal) {
  const json = JSON.stringify(value);
  if (json === undefined) return;
  const size = Buffer.byteLength(json);
  target[key] = (target[key] || 0) + size;
  if (subtotal) subtotal[key] = (subtotal[key] || 0) + size;
}
for (let i=0; i<35; i++) {
  const ws = new EventEmitter();
  Object.assign(ws, { protocol, readyState:1, bufferedAmount:0,
    send(data,options,done){packets.push(data);done?.();}, close(){this.emit("close");}, terminate(){this.emit("close");} });
  room.connect(ws,i);
}
for (let tick=1; tick<=frames; tick++) {
  for (const stream of room.clients) {
    const p=room.arena.players.get(stream.ws.playerId);
    stream.viewport={x:p.x,y:p.y,width:1800,height:1200};
    stream.acknowledge(stream.sequence);
  }
  room.tick(1000+tick*50);
  if (trace) trace.frames.push(structuredClone(captured));
  room.outbox.length=0; room.inFlight.clear();
  for (const raw of packets.splice(0)) {
    const packet=JSON.parse(raw), size=Buffer.byteLength(raw);
    bytes+=size;count++;maximum=Math.max(maximum,size);
    const ongoing = tick > steady.afterTick;
    for (const [key,value] of Object.entries(packet)) add(fields,key,value,ongoing && steady.fields);
    if (ongoing) {
      steady.packets++;
      steady.bytes += size;
    }
    for (const row of packet.playersDelta?.upsert || []) {
      // Only the encoded ID size matters here. Reading the field mask does
      // not require retaining a previous player list for each camera.
      const packed = Array.isArray(row);
      const player = packed ? wire.playerWireFields(["", ...row.slice(1)]) : row;
      if (packed) add(playerFields, "fieldMask", row[1], ongoing && steady.playerFields);
      for (const [key,value] of Object.entries(player))
        add(playerFields,key,packed && key === "id" ? row[0] : value,ongoing && steady.playerFields);
      if (ongoing && player.parts !== undefined) {
        const parts = player.parts;
        const format = typeof parts === "string" ? (parts.startsWith("~") || parts.startsWith("!") ? "groupedMotion" : "motion")
          : Array.isArray(parts) ? "full" : Object.hasOwn(parts, "data") ? "formation" : "fieldDeltas";
        add(steady.partFormats, format, parts);
        if (format === "formation") for (const [key,value] of Object.entries(parts)) add(steady.formationFields,key,value);
      }
    }
    for(const row of packet.foodDelta?.upsert||[]) if(row.length>3) {
      births++;for(const [key,value] of Object.entries(wire.unpackFoodMetadata(row[3])||{}))add(foodMetadata,key,value);
    }
    const moves = packet.foodDelta?.relativeMoves || packet.foodDelta?.moves;
    if (moves) binaryMotionBytes+=Buffer.from(moves,"base64").length;
  }
}
const sort = value => Object.fromEntries(Object.entries(value).sort((a,b)=>b[1]-a[1]));
if (trace) fs.writeFileSync(traceFile,JSON.stringify(trace),{flag:"wx"});
console.log(JSON.stringify({scope:"offline packet composition; no durability or network load",protocol,frames,players:35,packets:count,
  bytes,averagePacketBytes:bytes/count,maximumPacketBytes:maximum,fields:sort(fields),playerFields:sort(playerFields),
  steady:{...steady,fields:sort(steady.fields),playerFields:sort(steady.playerFields)},
  foodMetadata:sort(foodMetadata),births,binaryMotionBytes,room:room.report()},null,2));
