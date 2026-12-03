"use strict";
const WebSocket = require("ws");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { randomUUID } = require("node:crypto");
const { sessionCookie } = require("../../public/shared/platform-contract");
const wire = require("../../public/shared/joker-wire");

// Only the coordinator prepares these synthetic profiles. The driver plays over HTTP and WS.
function prepareParty(profiles, tokens, count = 15) {
  if (!Number.isInteger(count) || count < 1 || count > 15) throw Error("Expected 1–15 Joker participants");
  return Array.from({length:count}, (_,i) => {
    const auth = profiles.open(tokens?.[i]);
    profiles.transact(auth.token,randomUUID(),"synthetic-joker",p => {
      p.inventory.rocket = 100;
      p.quickSlots[0] = "rocket";
    });
    return {id:auth.profile.id,token:auth.token};
  });
}
function resultsFor(profiles, members) {
  const results=[];
  for (const p of members) {
    const result=profiles.byId(p.id)?.joker?.lastResult;
    if(result?.id===p.room) results.push(result);
  }
  return {results:results.length,zeroDamageWithStones:results.filter(r=>r.damage===0&&r.gems>0).length,
    earnedStones:results.reduce((n,r)=>n+r.gems,0)};
}
async function joinParty(base,profiles,tokens,count=15) {
  const party=await connectParty(base,prepareParty(profiles,tokens,count));
  return {...party,sample(){const {members,...sample}=party.sample();return {...sample,...resultsFor(profiles,members)};}};
}
async function connectParty(base, participants) {
  const protocol = process.env.LOAD_JOKER_PROTOCOL || "v3";
  if (!["v3", "v4"].includes(protocol)) throw Error("Expected LOAD_JOKER_PROTOCOL=v3 or v4");
  if (protocol === "v4" && (!wire.motionUpdate || !wire.etherMapProtocol))
    throw Error("This build cannot reproduce the v4 boss client");
  const sockets = [], people = [];
  let timer, errors = 0, gaps = [], frames = 0, accepted = 0, chatAccepted = 0;
  let started=performance.now(), receivedBytes=0;
  let waitingGaps = [], fightGaps = [], maxParts = 0;
  let requestsSent = 0, replies = 0, rejected = 0, unexpectedReplies = 0;
  let rateLimitedAtJoin = 0;
  function close() {
    clearInterval(timer);
    for (const ws of sockets) ws.terminate();
  }
  try {
    for (const auth of participants) {
      const view = randomUUID(), audit=require("./load-ack-audit.cjs").createAckAudit(auth.token);
      const headers = { Cookie: sessionCookie + "=" + auth.token, "Content-Type":"application/json", "X-Killex-Event-View":view };
      async function post(path, body) {
        const options = { method: "POST", headers, body: JSON.stringify(body) };
        for (let attempt = 0; ; attempt++) {
          const res = await fetch(base + path, { ...options, signal: AbortSignal.timeout(5000) });
          if (res.ok) return res.json();
          const seconds = Number(res.headers.get("Retry-After"));
          await res.arrayBuffer();
          if (res.status !== 429 || attempt >= 3 || !(seconds > 0 && seconds <= 60))
            throw Error("Synthetic Joker setup " + path + " HTTP " + res.status);
          rateLimitedAtJoin++;
          await delay(seconds * 1000);
        }
      }
      await post("/api/joker/lobby",{action:"enter",view});
      const state = await post("/api/joker",{action:"join",requestId:randomUUID()});
      const protocols=["view."+view,"joker-frame-v1"];
      if(typeof wire.readUpdate==="function")protocols.push("joker-frame-v2");
      if(typeof wire.sparseUpdate==="function")protocols.push("joker-frame-v3");
      if (protocol === "v4") protocols.push("joker-frame-v4", wire.etherMapProtocol);
      const ws = new WebSocket(base.replace("http:", "ws:") + "/ws/joker",protocols,{headers:{Cookie:headers.Cookie}});
      sockets.push(ws);
      const player={ws,id:auth.id,room:state.room,index:-1,sequence:0,times:[],acknowledged:0,pending:new Map()};
      people.push(player);
      ws.on("error",()=>errors++);
      ws.on("message", bytes=>{
        receivedBytes+=bytes.length;
        const msg=JSON.parse(bytes);
        const replyId = msg.used || (msg.type === "chatResult" && msg.requestId);
        if (replyId) {
          if (player.pending.delete(replyId)) replies++;
          else unexpectedReplies++;
          if (msg.error || msg.ok === false) rejected++;
        }
        if(msg.finished){player.finished=true;player.finishedAt??=performance.now();}
        if(msg.used && !msg.error){
          accepted++;player.acknowledged++;
          audit(msg.used,"joker:rocket",{room:player.room});
        }
        if(msg.type==="chatResult" && msg.ok){
          chatAccepted++;
          audit(msg.requestId,"joker:chat",{room:player.room});
        }
        if(msg.roster){player.index=msg.roster.findIndex(p=>p.id===player.id);if(!msg.keepWireState)player.wireState=null;}
        if (msg.etherLayout) wire.unpackEtherMap(msg.etherLayout);
        if(msg.battleUpdate){
          player.wireState=wire.readUpdate(msg.battleUpdate,player.wireState);
          if(!player.wireState){errors++;ws.terminate();return;}
        }
        const frame=msg.battleUpdate ? player.wireState.frame : msg.battleFrame;
        if(!frame)return;
        const self=frame.players[player.index];
        if(!self)return;
        const at=performance.now();
        player.times.push(at);
        if(player.previous!==undefined) {
          const gap=at-player.previous;
          gaps.push(gap);
          if (player.forming===frame.forming) (frame.forming ? waitingGaps : fightGaps).push(gap);
        }
        player.forming=frame.forming;
        maxParts=Math.max(maxParts,self.parts.length);
        player.previous=at;frames++;player.life=self.life;player.target=frame.boss;
      });
      await once(ws,"open");
    }
    let beat=0;
    timer=setInterval(()=>{
      beat++;
      for (const [i,p] of people.entries()) {
        if(!p.target||p.finished||p.ws.readyState!==WebSocket.OPEN)continue;
        const packet={room:p.room,life:p.life,x:p.target.x+Math.cos(beat/12+i)*500,y:p.target.y+Math.sin(beat/12+i)*500};
        if((beat+i)%53===0)Object.assign(packet,{key:"A",item:"rocket",requestId:randomUUID()});
        else if((beat+i)%71===0)Object.assign(packet,{key:"Space",sequence:++p.sequence});
        if (packet.requestId) { p.pending.set(packet.requestId,{type:"joker:rocket",at:performance.now()}); requestsSent++; }
        p.ws.send(JSON.stringify(packet));
        if ((beat+i*9)%250===0) {
          const requestId = randomUUID();
          p.pending.set(requestId,{type:"joker:chat",at:performance.now()});
          requestsSent++;
          p.ws.send(JSON.stringify({type:"chatSend",text:"Атакуем босса "+beat,requestId}));
        }
      }
    },100);
    function phaseSample(gaps) {
      const ordered=gaps.slice().sort((a,b)=>a-b);
      return {intervals:ordered.length,p99:ordered[Math.ceil(ordered.length*.99)-1]??null,max:ordered.at(-1)??null};
    }
    async function drain() {
      clearInterval(timer);
      const pending = () => people.reduce((n, player) => n + player.pending.size, 0);
      const startedAt = performance.now();
      while (pending() && performance.now() - startedAt < 10000)
        await new Promise(resolve => setTimeout(resolve, 20));
      return { requestsSent, replies, rejected, unexpectedReplies, rateLimitedAtJoin, pending: pending(),
        ...(process.env.LOAD_ACK_DIR && {unconfirmed:people.flatMap(player=>
          Array.from(player.pending, ([id, action])=>({profileId:player.id,id,type:action.type,
            socketClosed:player.ws.readyState===WebSocket.CLOSED,
            msBeforeFinish:player.finishedAt===undefined?null:Math.round(player.finishedAt-action.at)})))}),
      };
    }
    return { close, drain, reset(){gaps=[];waitingGaps=[];fightGaps=[];frames=accepted=errors=chatAccepted=maxParts=receivedBytes=0;started=performance.now();for(const p of people){delete p.previous;p.times=[];}},
      sample(){const sorted=gaps.sort((a,b)=>a-b);
        const now=performance.now();
        const {cadence}=require('./resident-room-processes/client-cadence.cjs');
        const stateByClient=people.filter(p=>(p.finishedAt??now)>started).map(p=>cadence(p.times,started,p.finishedAt??now));
        return {protocol,players:people.length,frames,receivedBytes,stateByClient,accepted,chatAccepted,errors,maxParts,
        waiting:phaseSample(waitingGaps),fight:phaseSample(fightGaps),
        finishNotices:people.filter(p=>p.finished).length,members:people.map(p=>({id:p.id,room:p.room})),
        auditVersion:1,totalAcknowledged:people.reduce((n,p)=>n+p.acknowledged,0),
        connected:sockets.filter(s=>s.readyState===WebSocket.OPEN).length,gapP99:sorted[Math.ceil(sorted.length*.99)-1]??null,gapMax:sorted.at(-1)??null};} };
  } catch(error) {close();throw error;}
}
module.exports={joinParty,prepareParty,connectParty,resultsFor};
