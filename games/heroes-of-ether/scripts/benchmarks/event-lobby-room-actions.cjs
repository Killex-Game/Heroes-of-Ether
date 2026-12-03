"use strict";

// Run from a game checkout. The only network target is the loopback server created below.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const WebSocket = require("ws");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { sessionCookie } = require("../../public/shared/platform-contract");
const workshop = require("../../src/server/events/winter-bustle/workshop");
const joker = require("../../src/server/events/joker-and-magician/joker-rewards");

async function benchmark(kind) {
  assert(["winter", "joker"].includes(kind));
  const winter = kind === "winter";
  const api = winter ? "/api/winter-bustle" : "/api/joker";
  const manifest = require("../../config/event-manifests/" + (winter ? "winter-bustle" : "joker-and-magician") + ".json");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "killex-event-profile-"));
  const filePath = path.join(scratch, "profiles.json");
  const start = Math.floor(Date.now()/60000)*60000;
  let wallStart;
  const wallNow = () => start + (wallStart === undefined ? 0 : Date.now() - wallStart);
  const profiles = new ProfileStore({filePath, journal:true,now:wallNow});
  const app = createGameServer({profiles,wallNow,testBots:{enabled:false}});
  const sockets = [];
  const participants = [];
  let restored, movement, frames = 0;
  const elapsed = [], sample = {views:0, viewMs:0, writes:0, retries:0};
  try {
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const base = "http://127.0.0.1:" + app.httpServer.address().port;
    const send = async (user, route, body) => {
      const res = await fetch(base + route, {method:"POST",headers:{
        "Content-Type":"application/json",Cookie:sessionCookie + "=" + user.token,
      },body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
      const out = await res.json();
      assert.equal(res.status,200,JSON.stringify({route,status:res.status,error:out.error}));
      return out;
    };
    app.events.apply("bench","start",{eventId:manifest.id,revision:app.events.data.revision,requestId:randomUUID()});
    wallStart = Date.now();
    const run = app.events.active();
    const writers = Array.from({length:4}, () => profiles.open());
    for (const user of writers) profiles.transactProfile(user.token,randomUUID(),"seed-bench",p => {
      p.wallet.coins = 5000;
      p.inventory.rocket = 10;
      if (!winter) joker.creditGems(p,run.id,500,Date.now(),run.startsAt);
    });
    for (const boss of [false,true]) {
      for (let i=0;i<4;i++) {
        const user=profiles.open();
        const entry = await send(user,boss ? api : "/api/arena-reservations",
          boss ? {action:"join",requestId:randomUUID()} : {requestId:randomUUID()});
        const socket = new WebSocket(base.replace("http:", "ws:") + (boss ? "/ws/" + (winter ? "winter-bustle" : "joker") : entry.wsPath),
          boss ? [] : ["ticket." + entry.ticket], {headers:{Cookie:sessionCookie + "=" + user.token}});
        sockets.push(socket);
        const peer = {socket,boss,id:user.profile.id,room:entry.room,frames:0,life:1,split:0,feed:0};
        participants.push(peer);
        socket.on("message", data => {
          const msg=JSON.parse(data);
          if(msg.type==="welcome")peer.arenaId=msg.id;
          if(msg.type==="state"){
            const self=msg.players?.find(p=>p.id===peer.arenaId);
            if(self)peer.life=self.spawnSerial;
          }
          if (msg.battle) {
            const self = msg.battle.players.find(p=>p.id===user.profile.id);
            if (self) {
              peer.life=self.life;
              peer.split=Math.max(peer.split,self.splitSequence);
              peer.feed=Math.max(peer.feed,self.feedSequence);
            }
          }
          if (msg.battle || msg.type==="state") { frames++;peer.frames++; }
        });
        await once(socket,"open");
      }
    }
    wallStart-=60000;
    let step=0;
    movement=setInterval(()=>{
      step++;
      participants.forEach((p,index)=>{
        if(p.socket.readyState!==WebSocket.OPEN)return;
        const aim={x:600 + 110*index + (step%10)*7,y:500 + (step%7)*13};
        if(p.boss)p.socket.send(JSON.stringify({...aim,life:p.life,room:p.room,
          key:step===1 ? "Space" : "W",sequence:step}));
        else p.socket.send(JSON.stringify({...aim,type:step===1 ? "split" : "feed",
          sequence:step,spawnSerial:p.life}));
      });
    },220);
    await wait(500);
    const writerIds=new Set(writers.map(u=>u.profile.id));
    const view=profiles.view.bind(profiles);
    profiles.view=(p,...args)=>{
      if(!writerIds.has(p?.id))return view(p,...args);
      const start=performance.now();
      try{return view(p,...args);}
      finally{sample.views++;sample.viewMs+=performance.now()-start;}
    };
    const checkpoint = new Map();
    for(let round=0;round<4;round++){
      await Promise.all(writers.map(async user=>{
        const purchase={action:winter?"craft":"buyChest",...(winter?{toy:"gift"}:{mode:"open"}),runId:run.id,requestId:randomUUID()};
        for(const cmd of [purchase, purchase, {action:"equip",index:0,id:round%2===0?"rocket":null,requestId:randomUUID()}]){
          const start=performance.now();
          const result=await send(user,api,cmd);
          elapsed.push(performance.now()-start);
          assert.equal(result.active,true);
          if(cmd===purchase && !winter) {
            assert(result.lastChest);
            if(checkpoint.has(purchase.requestId))assert.deepEqual(result.lastChest,checkpoint.get(purchase.requestId));
            else checkpoint.set(purchase.requestId,result.lastChest);
          }
        }
        sample.writes+=2;sample.retries++;
      }));
      if (round < 3) await wait(1600);
    }
    clearInterval(movement); await wait(250);
    assert(participants.every(p=>p.frames>0),JSON.stringify(participants.map(p=>[p.boss,p.frames])));
    const confirmed={ordinary:{split:0,feed:0},boss:{split:0,feed:0}};
    for(const peer of participants){
      if(peer.boss){
        confirmed.boss.split+=Number(peer.split>0);
        confirmed.boss.feed+=Number(peer.feed>0);
      }else{
        const player=[...app.rooms.values()].map(room=>room.arena.players.get(peer.arenaId)).find(Boolean);
        assert(player);
        confirmed.ordinary.split+=Number(player.splitSequence>0);
        confirmed.ordinary.feed+=Number(player.feedSequence>0);
      }
    }
    assert(Object.values(confirmed).every(mode=>mode.split>0 && mode.feed>0),JSON.stringify(confirmed));
    const settled = writers.map(u=>{
      const p=profiles.find(u.token);
      return structuredClone({wallet:p.wallet,inventory:p.inventory,greatness:p.greatness,joker:p.joker,winter:p.winterBustle});
    });
    for(const ws of sockets)ws.close();
    await Promise.all(sockets.filter(s=>s.readyState!==WebSocket.CLOSED).map(s=>once(s,"close")));
    await app.close();
    restored=new ProfileStore({filePath,journal:true});
    for(const [i,u] of writers.entries()){
      const p=restored.find(u.token);assert.equal(p.quickSlots[0],null);
      assert.deepEqual({wallet:p.wallet,inventory:p.inventory,greatness:p.greatness,joker:p.joker,winter:p.winterBustle},settled[i]);
      if(winter){assert.equal(workshop.view(p,run).toys.gift,4);assert.equal(p.wallet.coins,4800);}
      else assert.equal(p.joker.runs[run.id].gems,300);
    }
    elapsed.sort((a,b)=>a-b);
    console.log(JSON.stringify({kind,players:participants.length,writers:writers.length,arenaFrames:frames,requests:elapsed.length,
      ...sample,confirmed,restored:true,p50Ms:elapsed[Math.ceil(elapsed.length*.50)-1],p95Ms:elapsed[Math.ceil(elapsed.length*.95)-1]}));
  } finally {
    clearInterval(movement);
    for(const ws of sockets)ws.terminate();
    if(app.httpServer.listening)await app.close();
    if(restored)await restored.close();
    fs.rmSync(scratch,{recursive:true,force:true});
  }
}
benchmark(process.argv[2] || "winter").catch(error=>{console.error(error);process.exitCode=1;});

