/* Deterministic presentation-only replay. No listeners, profiles or game data.
 * BASELINE_STREAM, BASELINE_WIRE and BASELINE_VISIBILITY can select saved implementations.
 * Hashing is outside the timed region; no browser rendering or socket I/O here. */
"use strict";
const fs = require("node:fs"), path = require("node:path"), Module = require("node:module");
const { createHash } = require("node:crypto"), { performance } = require("node:perf_hooks");
const wire = require("../../public/shared/arena-wire");
const baselineWire = process.env.BASELINE_WIRE ? require(path.resolve(process.env.BASELINE_WIRE)) : wire;
const filename = require.resolve("../../src/server/arena/state-stream");
const current = require(filename).ArenaStateStream;
const { RoomFoodEncoder } = require(filename);
const protocol = process.env.REPLAY_PROTOCOL || wire.PROTOCOL;
const baselineProtocol = process.env.REPLAY_BASELINE_PROTOCOL || protocol;
for (const selected of [protocol, baselineProtocol]) {
  if (!Object.entries(wire).some(([key,value]) => key.endsWith("PROTOCOL") && key !== "LIFE_PROFILE_PROTOCOL" && value === selected))
    throw Error("Unknown arena state protocol: " + selected);
}
const compareDecoded = baselineProtocol !== protocol;
const digest = compareDecoded ? "decoded-delivery-v2" : "delivery-v1";
function decodedPayload(state) {
  // The decoder keeps the transport patches alongside the reconstructed scene.
  // Compare what the client receives, including the owner's HUD and food updates.
  const { playersDelta, selfDelta, foodDelta, hazardsDelta, projectilesDelta, ...scene } = state;
  return JSON.stringify(scene, (_, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
}
let baseline = current;
let BaselineFoodEncoder = RoomFoodEncoder;
if (process.env.BASELINE_STREAM || process.env.BASELINE_VISIBILITY || process.env.BASELINE_WIRE) {
  const mod = new Module(filename, module);
  mod.filename = filename; mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = mod.require.bind(mod);
  mod.require = id => {
    if (id === "./visibility" && process.env.BASELINE_VISIBILITY)
      return require(path.resolve(process.env.BASELINE_VISIBILITY));
    if (id === "../../../public/shared/arena-wire" && process.env.BASELINE_WIRE)
      return baselineWire;
    return originalRequire(id);
  };
  mod._compile(fs.readFileSync(process.env.BASELINE_STREAM || filename, "utf8"), filename);
  baseline = mod.exports.ArenaStateStream;
  BaselineFoodEncoder = mod.exports.RoomFoodEncoder || RoomFoodEncoder;
}
const rooms = Number(process.env.REPLAY_ROOMS || 10), frames = Number(process.env.REPLAY_FRAMES || 80);
const trace = process.env.REPLAY_TRACE ? JSON.parse(fs.readFileSync(process.env.REPLAY_TRACE,"utf8")) : null;
if (trace && (trace.version !== 1 || trace.ownerIds?.length !== 35 || !Array.isArray(trace.frames)))
  throw Error("Invalid room snapshot trace");
const masses = [20, 50, 150, 1000, 5000, 25000, 40000, 75000, 120000, 480000];
function scene(tick, room, staticFood) {
  if (trace) return structuredClone(trace.frames[tick-1]);
  const players = Array.from({length:35}, (_,i) => {
    const mass = masses[i % masses.length], count = Math.max(1, Math.min(16, Math.ceil(mass / 5000)));
    const x = 400 + i % 7 * 700 + tick * 2, y = 400 + Math.floor(i / 7) * 650;
    const parts = Array.from({length: count + Number(i === 0 && tick % 15 > 5)}, (_,j) => ({
      id: `p${i}c${j}`, x:x+(j%4)*50, y:y+Math.floor(j/4)*50+tick,
      mass:mass/count, radius:16+Math.sqrt(mass/count)*2.5,
      mergeVersion:1, mergeMs:Math.max(0,30000-tick*50), burnMs:i%3?0:1000-tick,
      ...(tick % 15 === 6 ? {birth:{x,y,at:tick*50}} : {}),
    }));
    return { id:`p${i}`, name:`Тест ${room}-${i}`, x,y,mass,radius:parts[0].radius,parts,
      viewRadius:400, mainPartId:parts[0].id, spawnSerial:1, skinId:"default-1",
      outfit:{hat:"",bow:""}, clanPrefix:"TEST", clanId:`clan-${room}`, level:600,
      account:{vip:true,premium:true}, color:"#d6aaff", arenaFrame:"premium",
      lifeSeconds:Math.floor(tick/20), lifeElapsedMs:tick*50, canFeed:true, canSplit:count<16,
      boosterUses:{meat:tick%24}, boosterLimit:30, boosterCooldownMs:0,
      shieldCooldowns:{clan_shield:30000-tick*50}, boosterCooldowns:{}, massLimit:30000,
      accessoryAbilities:[{id:"easter_egg",count:3,source:"hat"}],
      effects:[{id:"clan_shield",remainingMs:30000-tick*50}],
      pet:{id:"manya",level:5,active:true,vitality:98,stock:{fire:11},cooldowns:{}},
      turbo:{active:false,remainingMs:180000,sequence:0},
    };
  });
  const ether = staticFood.filter((_,i)=>i%60!==tick%60);
  for(let i=0;i<Number(process.env.REPLAY_DROPS || 500);i++) ether.push({id:"e"+(300+i).toString(36),x:(i*37+tick*8)%6000,
    y:(i*61+tick*2)%4000,radius:7.5,value:5,artValue:5,ejected:true});
  return {type:"state",tick,world:{width:6120,height:4080},players,ether,
    projectiles:Array.from({length:60},(_,i)=>({id:"shot"+i,x:(i*101+tick*5)%6000,
      y:(i*71+tick*3)%4000,boosterId:i%2?"knuckles":"poison",radius:10,ownerId:`p${i%35}`})),
    hazards:Array.from({length:40},(_,i)=>({id:"hazard"+i,x:i*137,y:i*91,radius:24})),
    events:[{type:"split",playerId:"p0",tick}],audioEvents:[],visualEvents:[],
    ...(tick%20===1?{leaderboard:players.slice(0,10).map(p=>({id:p.id,mass:p.mass}))}:{}),
  };
}
function run(Stream, name, frameCount = frames, FoodEncoder = RoomFoodEncoder, selectedProtocol = protocol, Decoder = wire.Decoder, observePacket) {
  if (trace && frameCount > trace.frames.length) throw Error("Trace is shorter than replay/warmup");
  const hash=createHash("sha256"), durations=[], times=[];
  const delivery = Buffer.allocUnsafe(16);
  const groups=Array.from({length:rooms},(_,room)=>{
    const foodEncoder = process.env.REPLAY_MAIN_THREAD === "1" ? null : new FoodEncoder();
    return {
    food:Array.from({length:Number(process.env.REPLAY_FOOD || 300)},(_,i)=>Object.freeze({id:"f"+i,x:i*17%6000,y:i*11%4000,radius:5,value:1})),
    peers:Array.from({length:35},(_,i)=>{
      const ws={playerId:trace ? trace.ownerIds[i] : `p${i}`,protocol:selectedProtocol,readyState:1,bufferedAmount:0};
      const packets=[];
      const stream=new Stream(ws,(_,data)=>packets.push(data),()=>times[0],foodEncoder);
      return {ws,stream,packets,decoder:compareDecoded ? new Decoder() : null};
    }),
    };
  });
  let bytes=0,packets=0,decodeMs=0;
  for(let tick=1;tick<=frameCount;tick++) {
    times[0]=tick*50;
    const states=groups.map((g,i)=>{
      const state = scene(tick,i,g.food);
      return process.env.REPLAY_CLONE === "1" ? structuredClone(state) : state;
    });
    const traceViews = trace && states.map(state=>new Map(state.players.map(p=>[p.id,
      {x:p.x,y:p.y,width:1800,height:1200}])));
    const at=performance.now();
    for(let r=0;r<groups.length;r++) for(let i=0;i<35;i++) {
      const p=groups[r].peers[i];
      // Shared views, unique views, full map and slow peers all occur.
      const same=i%3===0;
      p.stream.viewport=trace ? (traceViews[r].get(p.ws.playerId) || p.stream.viewport) :
        i===34?null:{x:same?2000:600+i%7*700,y:same?1800:500+Math.floor(i/7)*650,
        width:2400,height:1600};
      p.ws.bufferedAmount=i%11===0&&tick%13<3?100000:0;
      if(tick%5!==0) p.stream.acknowledge(p.stream.sequence);
      p.stream.publish(states[r]);
    }
    durations.push(performance.now()-at);
    for(const [roomIndex,g] of groups.entries()) for(const [peerIndex,p] of g.peers.entries()) for(const packet of p.packets.splice(0)) {
      if (observePacket) observePacket(tick, packet);
      let payload = packet;
      if (compareDecoded) {
        const start = performance.now();
        const decoded = p.decoder.decode(JSON.parse(packet));
        decodeMs += performance.now() - start;
        payload = decodedPayload(decoded);
      }
      // Delivery is part of the result. The same bytes routed to another
      // camera, delayed a tick or divided into other messages must differ.
      delivery.writeUInt32LE(tick, 0);
      delivery.writeUInt32LE(roomIndex, 4);
      delivery.writeUInt32LE(peerIndex, 8);
      delivery.writeUInt32LE(Buffer.byteLength(payload), 12);
      hash.update(delivery);
      hash.update(payload);
      bytes+=Buffer.byteLength(packet);packets++;
    }
  }
  const sorted=[...durations].sort((a,b)=>a-b);
  return {name,protocol:selectedProtocol,rooms,players:rooms*35,frames:frameCount,ms:durations.reduce((a,b)=>a+b,0),
    ...(compareDecoded ? {decodeMs} : {}),
    p95:sorted[Math.floor(sorted.length*.95)],bytes,packets,hash:hash.digest("hex")};
}
if (process.env.REPLAY_COMPOSITION === "1") {
  // Attribute packets outside the timed comparison. Keep only byte counters.
  const { PacketCost } = require("./wire-sample-cost.cjs");
  const opening = new PacketCost(), steady = new PacketCost();
  const afterTick = Number(process.env.REPLAY_OPENING_TICKS || 5);
  if (!Number.isSafeInteger(afterTick) || afterTick < 0) throw Error("Invalid opening tick count");
  const result = run(current, "composition", frames, RoomFoodEncoder, protocol, wire.Decoder, (tick, packet) => {
    const cost = tick <= afterTick ? opening : steady;
    cost.add(JSON.parse(packet), Buffer.byteLength(packet));
  });
  console.log(JSON.stringify({protocol, frames, afterTick, packets:result.packets, bytes:result.bytes,
    digest, comparison:compareDecoded ? "decoded" : "wire", hash:result.hash,
    opening:opening.report(), steady:steady.report()}));
} else {
  const warmup = Number(process.env.REPLAY_WARMUP || 12);
  const order = process.env.REPLAY_ORDER || "BAAB";
  if (!Number.isSafeInteger(warmup) || warmup < 1 || !/^[AB]{2,16}$/.test(order) || !order.includes("A") || !order.includes("B"))
    throw Error("Invalid replay warmup/order");
  run(baseline,"warmup",warmup,BaselineFoodEncoder,baselineProtocol,baselineWire.Decoder); run(current,"warmup",warmup);
  const results = [...order].map(variant => variant === "B"
    ? run(baseline,"before",frames,BaselineFoodEncoder,baselineProtocol,baselineWire.Decoder) : run(current,"after"));
  if(results.some(r=>r.hash!==results[0].hash||r.packets!==results[0].packets)) throw Error("Arena replay output differs");
  console.log(JSON.stringify({identical:true,comparison:compareDecoded?"decoded":"wire",digest,results}));
}
