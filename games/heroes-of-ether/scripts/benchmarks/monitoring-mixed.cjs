"use strict";

// Isolated replay of the arena snapshot benchmark and Joker combat parity fixture.
// Synthetic clients acknowledge every update. There is no wall-clock pacer or external database.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { EventEmitter } = require("node:events");
const { execFileSync } = require("node:child_process");

function quantile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(q * sorted.length) - 1];
}

async function replay(enabled) {
  const start = Date.UTC(2026, 11, 3, 8);
  let now = start, uuid = 0, seed = 12345;
  // Patch only the replay child, before loading the game. UUID lengths match real traffic.
  Date.now = () => now;
  crypto.randomUUID = () => "00000000-0000-4000-8000-" + (++uuid).toString(16).padStart(12, "0");
  Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

  const { Arena, radiusForMass } = require("../../src/server/arena/arena-simulation");
  const { JokerBattle } = require("../../src/server/events/joker-and-magician/joker-battle");
  const { BoosterError } = require("../../src/server/boosters/booster-catalog");
  const { ArenaStateStream } = require("../../src/server/arena/state-stream");
  const wire = require("../../public/shared/arena-wire");
  const jokerWire = require("../../public/shared/joker-wire");
  const { ChatService } = require("../../src/server/chat/chat-service");
  const { ScenarioMetrics } = require("../../src/server/runtime/scenario-metrics");
  const { MonitoringExport, smallJson } = require("../../src/server/admin/monitoring-export");
  const { render } = require("../monitoring/prometheus-exporter.cjs");
  const arena = new Arena({ random: Math.random, backgroundRandom: () => 0, etherCount: 400 });
  const ordinary = Array.from({length: 30}, (_, i) => arena.addPlayer(start, "ordinary-" + i));
  const battle = new JokerBattle(Array.from({length: 15}, (_, i) => ({id: "joker-" + i})), start, Math.random);
  for (const [mode, players] of [["ordinary", ordinary], ["joker", battle.players]]) {
    players.forEach((p, i) => {
      const x = 240 + i % 5 * 400, y = 200 + Math.floor(i / 5) * 350;
      Object.assign(p, { x, y, targetX:x, targetY:y, aimX:x, aimY:y, level:120, protectedUntil:0,
        guardUntil:0, mass:1000, radius:radiusForMass(1000), name:mode + i });
    });
  }
  const chat = new ChatService({now:() => now});
  const metrics = enabled ? new ScenarioMetrics() : null;
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "killex-monitor-replay-"));
  const source = path.join(scratch, "snapshot.json"), databaseFile = path.join(scratch, "database.json");
  await fs.writeFile(databaseFile, "{}");
  const monitor = enabled && new MonitoringExport({file: source, databaseFile, now:() => now,
    performance:() => ({ capturedAt:now, scenarios:metrics.snapshot([{arena}], [battle]) })});
  let ordinaryBytes=0, jokerBytes=0, chatBytes=0;
  const sampleMs = [], scrapeMs = [];
  const hash = crypto.createHash("sha256"), counts = {};
  function record(mode, kind) {
    const k = mode + "." + kind;
    counts[k] = (counts[k] || 0) + 1;
    if (kind !== "move" && kind !== "chat") metrics?.action(mode,kind);
  }
  function clients(mode, people) {
    return people.map(p => {
      const ws = Object.assign(new EventEmitter(), {playerId:p.id, protocol:wire.PROTOCOL, readyState:1, bufferedAmount:0});
      const socket = {bytesWritten:0};
      metrics?.socket(mode,ws,socket);
      return {ws,socket};
    });
  }
  const normalPeers = clients("ordinary",ordinary), jokerPeers = clients("joker",battle.players);
  const streams = normalPeers.map(({ws,socket}) => new ArenaStateStream(ws, (_ws,data) => {
    hash.update(data);
    const size=Buffer.byteLength(data);
    ordinaryBytes+=size; socket.bytesWritten+=size;
  }, () => now));
  let previousKeys, previousMotion;
  function emitFrames(tick) {
    const snap = arena.snapshot(now, [], tick % 20 === 0);
    for (const stream of streams) { stream.acknowledge(stream.sequence); stream.publish(snap); }
    const frame = battle.view(now), update = jokerWire.updates(frame,previousKeys);
    const packet = previousKeys ? jokerWire.motionUpdate(jokerWire.sparseUpdate(update.delta,previousKeys),previousMotion) : update.full;
    const text = JSON.stringify(packet), size = Buffer.byteLength(text);
    hash.update(text);
    for (const {socket} of jokerPeers) { socket.bytesWritten+=size; jokerBytes+=size; }
    previousKeys = update.keys; previousMotion = jokerWire.motionBase(frame);
  }
  async function inputs(mode, sim, players, peers, tick) {
    for (let i=0;i<players.length;i++) {
      const p=players[i];
      if (p.dead || p.respawnAt>now) continue;
      const x=400 + Math.round(Math.sin((tick+i)/37)*130) + (i%5)*360;
      const y=350 + Math.round(Math.cos((tick+i)/43)*110) + Math.floor(i/5)*300;
      const event=mode==="joker", msg={x,y,sequence:tick,spawnSerial:p.spawnSerial};
      if (tick%5===i%5) {
        if (event) battle.aim(p,x,y,now); else sim.handleInput(p.id,{type:"move",...msg},now);
        record(mode,"move");
      }
      if (tick%107===i && (event ? battle.split(p,now,tick) : sim.splitPlayer(p,msg,now))) record(mode,"split");
      if (tick%29===i%29 && (event ? battle.feed(p,now,tick) : sim.feedPlayer(p,msg,now))) record(mode,"feed");
      if (tick%87===i) {
        const id=(Math.floor(tick/87)+i)%2 ? "fire" : "rocket";
        let effect;
        try {effect=event ? battle.prepareUse(p,id,now,x,y) : sim.prepareBooster(p.id,{boosterId:id,spawnSerial:p.spawnSerial,aimX:x,aimY:y},now);}
        catch(err) {if (!(err instanceof BoosterError)) throw err;}
        if (effect) {effect();record(mode,"booster");}
      }
      if (i===tick%players.length && tick%18===0) {
        const began=performance.now();
        const result=await chat.send({id:p.id,name:p.name},null,null,{requestId:crypto.randomUUID(),text:"Сбор у края поля "+tick},mode);
        assert.ok(!result.duplicate);
        const data=JSON.stringify(result.message),size=Buffer.byteLength(data);
        hash.update(data);
        for(const {socket} of peers){socket.bytesWritten+=size;chatBytes+=size;}
        metrics?.chat(mode,peers.length,performance.now()-began);
        record(mode,"chat");
      }
    }
  }
  const durations=[];
  let cpuStart, baseRss, peakRss;
  try {
    for (let tick=1;tick<=800;tick++) {
      if (tick===101) {
        global.gc?.();cpuStart=process.cpuUsage();baseRss=process.memoryUsage.rss();peakRss=baseRss;
      }
      now=start+tick*50;
      const began=performance.now();
      await inputs("ordinary",arena,ordinary,normalPeers,tick);
      await inputs("joker",battle.physics,battle.players,jokerPeers,tick);
      arena.step(now);battle.step(now);
      if(tick%2===0)emitFrames(tick);
      if(enabled && tick%200===0) {
        const sampleStart=performance.now();
        await monitor.sample();
        sampleMs.push(performance.now()-sampleStart);
      }
      if(enabled && tick%300===0) {
        const scrapeStart=performance.now();
        const projected=await smallJson(source);
        assert.ok(render({game:projected,host:{}},now).includes("killex_actions_total"));
        scrapeMs.push(performance.now()-scrapeStart);
      }
      if(tick>100) {
        durations.push(performance.now()-began);
        if(tick%10===0)peakRss=Math.max(peakRss,process.memoryUsage.rss());
      }
    }
    const cpu=process.cpuUsage(cpuStart);
    for (const mode of ["ordinary","joker"]) for (const kind of ["move","split","feed","booster","chat"])
      assert.ok(counts[mode+"."+kind]>0, mode+"."+kind);
    return {enabled,ticks:durations.length,counts,ordinaryBytes,jokerBytes,chatBytes,hash:hash.digest("hex"),
      p95Ms:quantile(durations,.95),cpuMs:(cpu.user+cpu.system)/1000,
      baseRssMiB:baseRss/1048576,peakRssMiB:peakRss/1048576,sampleMs,scrapeMs};
  } finally {
    if(monitor)await monitor.close();
    await fs.rm(scratch,{recursive:true,force:true});
  }
}

if (["on","off"].includes(process.argv[2])) {
  replay(process.argv[2]==="on").then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e);process.exitCode=1;});
} else {
  const runs=[];
  for (const mode of ["off","on","on","off","on","off","off","on"]) {
    const raw = execFileSync(process.execPath,["--expose-gc",__filename,mode],{encoding:"utf8",windowsHide:true});
    const run=JSON.parse(raw);
    if(runs.length)for(const key of ["counts","ordinaryBytes","jokerBytes","chatBytes","hash"])assert.deepEqual(run[key],runs[0][key],key);
    runs.push(run);
  }
  console.log(JSON.stringify({node:process.version,platform:process.platform,runs},null,2));
}
