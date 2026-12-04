"use strict";
const WebSocket = require("ws");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { randomUUID } = require("node:crypto");
const { createHistogram } = require("node:perf_hooks");
const { sessionCookie } = require("../../public/shared/platform-contract");
const wire = require("../../public/shared/joker-wire");
const {selectedBoss, checkWinterResult} = require("./boss-load-event.cjs");
const boss = selectedBoss();

// Only the coordinator prepares these synthetic profiles. The driver plays over HTTP and WS.
function prepareParty(profiles, tokens, count = 15) {
  if (!Number.isInteger(count) || count < 1 || count > 15) throw Error("Expected 1-15 boss participants");
  return Array.from({length:count}, (_,i) => {
    const auth = profiles.open(tokens?.[i]);
    profiles.transact(auth.token,randomUUID(),"synthetic-" + boss.key,p => {
      p.inventory.rocket = process.env.LOAD_JOKER_REJOIN === "1" ? 1000 : 100;
      p.quickSlots[0] = "rocket";
    });
    const seeded = profiles.byId(auth.profile.id);
    return {id:auth.profile.id,token:auth.token,...(boss.winter && {baseline:{
      nuts:seeded.inventory.nut || 0, snowballs:seeded.inventory.snowball || 0, initialRockets:seeded.inventory.rocket
    }})};
  });
}
function resultsFor(profiles, members) {
  const results=[];
  for (const p of members) {
    const profile = profiles.byId(p.id);
    const result = (boss.winter ? profile?.winterBustle : profile?.joker)?.lastResult;
    if(result?.id===p.room) results.push(result);
  }
  if (boss.winter) return {results:results.length, earnedTokens:results.reduce((n,r)=>n+r.tokens,0)};
  return {results:results.length,zeroDamageWithStones:results.filter(r=>r.damage===0&&r.gems>0).length,
    earnedStones:results.reduce((n,r)=>n+r.gems,0)};
}
async function joinParty(base,profiles,tokens,count=15) {
  const party=await connectParty(base,prepareParty(profiles,tokens,count));
  return {...party,sample(){const {members,...sample}=party.sample();return {...sample,...resultsFor(profiles,members)};}};
}
// A real client can enter its next room without waiting for another player to
// read a reward. Keep the serialized schedule for comparisons with older runs.
function trackReentries(mode, onError) {
  if (mode !== "serial" && mode !== "independent") throw Error("Unknown boss reentry mode");
  const pending = new Set();
  let tail = Promise.resolve();
  return {
    start(task) {
      const previous = mode === "serial" ? tail : Promise.resolve();
      const settled = previous.then(task).catch(onError);
      if (mode === "serial") tail = settled;
      pending.add(settled);
      settled.then(() => pending.delete(settled));
    },
    async drain() {
      while (pending.size) await Promise.all(pending);
    },
  };
}
function trackBossFramePhases() {
  const empty = () => ({frames:0, elapsedMs:0});
  let window = {fight:empty(), forming:empty()};
  let phase, since;
  function change(next, at) {
    if (phase === next) return;
    if (phase) window[phase].elapsedMs += at - since;
    phase = next;
    since = at;
  }
  function reading(key, at) {
    const {frames, elapsedMs} = window[key];
    const duration = elapsedMs + (key === phase ? at - since : 0);
    return {frames, elapsedMs:duration, hz:duration > 0 ? frames * 1000 / duration : null};
  }
  return {
    frame(forming, at) {
      change(forming ? "forming" : "fight", at);
      window[phase].frames++;
    },
    stop(at) { change(undefined, at); },
    reset(at) { since = at; window = {fight:empty(), forming:empty()}; },
    sample(at) { return {fight:reading("fight", at), forming:reading("forming", at)}; },
  };
}
async function connectParty(base, participants) {
  const repeat = process.env.LOAD_JOKER_REJOIN === "1";
  const protocol = process.env.LOAD_JOKER_PROTOCOL || (wire.etherMapProtocol ? "v4" : "v3");
  const useFeed = process.env.LOAD_JOKER_FEED === "1";
  const packedFood = protocol === "v4-food-roster-bodies-food-motion";
  const packedBodies = packedFood || protocol === "v4-food-roster-bodies";
  const rosterEdits = packedBodies || protocol === "v4-food-roster";
  const orderedFood = rosterEdits || protocol === "v4-food-order";
  if (!["v3", "v4", "v4-food-order", "v4-food-roster", "v4-food-roster-bodies", "v4-food-roster-bodies-food-motion"].includes(protocol)) throw Error("Unknown boss client protocol");
  if (protocol !== "v3" && (!wire.motionUpdate || !wire.etherMapProtocol))
    throw Error("This build cannot reproduce the v4 boss client");
  if (orderedFood && !wire.foodOrderProtocol) throw Error("Ordered food decoder unavailable");
  if (rosterEdits && !wire.rosterEditProtocol) throw Error("Roster patch decoder unavailable");
  if (packedBodies && !wire.playerMotionProtocol) throw Error("Packed player decoder unavailable");
  if (packedFood && !wire.foodMotionProtocol) throw Error("Packed food decoder unavailable");
  const people = [];
  const reentryMode = process.env.LOAD_JOKER_REENTRY_MODE || "serial";
  let stopping = false, transitionError;
  const transitions = trackReentries(reentryMode, error => { transitionError ||= error; });
  let timer, errors = 0, gaps = [], frames = 0, accepted = 0, chatAccepted = 0;
  let started=performance.now(), receivedBytes=0;
  let waitingGaps = [], fightGaps = [], maxParts = 0;
  // Per received frame pair, only within the same room and battle phase.
  const newStepSample = () => ({pairs:0, same:0, backwards:0, over50ms:0,
    maxMs:0, clientOver100ms:0, clientOver100msWithServerAtMost50ms:0});
  let serverSteps = newStepSample(), queueWait = [], reentryToFrame = [];
  let feedSent = 0, feedSeen = 0, foodPackets = 0, rosterPackets = 0;
  let bodyPackets = 0, bodyPacketBytes = 0;
  let movingFoodPackets = 0;
  let requestsSent = 0, replies = 0, rejected = 0, unexpectedReplies = 0;
  const replyHistograms = process.env.LOAD_BOSS_CAST_TIMING === "1" ? new Map() : null;
  function recordReply(action, failed) {
    const key = action.type + (failed ? ".failed" : ".accepted");
    let hist = replyHistograms.get(key);
    if (!hist) replyHistograms.set(key, hist = createHistogram());
    hist.record(Math.max(1, Math.round((performance.now() - action.at) * 1000)));
  }
  // Lifetime totals include replies received after input stops, even if a
  // request crossed the minute boundary or the sender's life ended.
  function replyTiming() {
    if (!replyHistograms) return {};
    return { actionLatencyMs: Object.fromEntries([...replyHistograms].map(([key, hist]) => [key, {
      count: hist.count, p50Ms: hist.percentile(50) / 1000,
      p95Ms: hist.percentile(95) / 1000, maxMs: hist.max / 1000,
    }])) };
  }
  let rateLimitedAtJoin = 0, recoveredFinishes = 0;
  const lease = {attempts:0, renewed:0, rejected:0, reopened:0};
  function close() {
    stopping = true;
    clearInterval(timer);
    for (const p of people) p.ws?.terminate();
  }
  try {
    for (const auth of participants) {
      const view = randomUUID(), audit=require("./load-ack-audit.cjs").createAckAudit(auth.token);
      const headers = { Cookie: sessionCookie + "=" + auth.token, "Content-Type":"application/json", "X-Killex-Event-View":view };
      async function request(path, body) {
        const options = body ? { method: "POST", headers, body: JSON.stringify(body) } : { headers };
        let waitedMs = 0;
        for (let attempt = 0; ; attempt++) {
          const res = await fetch(base + path, { ...options, signal: AbortSignal.timeout(5000) });
          if (res.ok) return res.json();
          const seconds = Number(res.headers.get("Retry-After"));
          const errorBody = await res.json().catch(() => ({}));
          if (res.status === 429) rateLimitedAtJoin++;
          // Avoid synchronizing simulated clients when the server asks them to wait.
          const minimum = seconds * 1000;
          const jitter = Math.floor(Math.random() * Math.min(minimum, 1000));
          const waitMs = minimum * 2 ** attempt + jitter;
          if (res.status !== 429 || attempt >= 3 || !(seconds > 0) || waitedMs + waitMs > 60000) {
            const method = options.method || "GET";
            throw Object.assign(Error(`Synthetic boss ${method} ${path} HTTP ${res.status} after ${attempt + 1} attempts (Retry-After ${seconds}s)`), {code:errorBody.code});
          }
          waitedMs += waitMs;
          await delay(waitMs);
        }
      }
      await request(boss.api + "/lobby",{action:"enter",view});
      const player = {id:auth.id, times:[], framePhases:trackBossFramePhases(), acknowledged:0, pending:new Map(), reentryFrames:0};
      player.lastLeaseAt = performance.now();
      player.nextRenew = player.lastLeaseAt + 15000;
      player.renew = async () => {
        const sentAt = performance.now();
        lease.attempts++;
        try {
          const response = await fetch(base + boss.api + "/lobby", {method:"POST", headers,
            body:JSON.stringify({action:"enter",view}),signal:AbortSignal.timeout(5000)});
          await response.arrayBuffer();
          if (response.ok) {lease.renewed++;player.lastLeaseAt=sentAt;}
          else lease.rejected++;
        } catch { lease.rejected++; }
        finally { player.renewing = null; }
      };
      people.push(player);
      async function join() {
        const state = await request(boss.api,{action:"join",requestId:randomUUID()});
        if (!state.room || state.room === player.room) throw Error("Boss join did not assign a new room");
        if (repeat && !player.proof) player.proof = {profileId:auth.id, runId:state.runId,
          ...(boss.winter ? {boss:"winter", ...auth.baseline, snowTokens:state.snowTokens,
            mittenUntil:state.mittenUntil, wins:0, acceptedRockets:0} : {earned:state.earned, packs:state.packs, wins:state.wins}), results:[]};
        const protocols=["view."+view,"joker-frame-v1"];
        if(typeof wire.readUpdate==="function")protocols.push("joker-frame-v2");
        if(typeof wire.sparseUpdate==="function")protocols.push("joker-frame-v3");
        if (protocol !== "v3") protocols.push("joker-frame-v4", wire.etherMapProtocol);
        if (orderedFood) protocols.push(wire.foodOrderProtocol);
        if (rosterEdits) protocols.push(wire.rosterEditProtocol);
        if (wire.finishReceiptProtocol) protocols.push(wire.finishReceiptProtocol);
        if (packedBodies) protocols.push(wire.playerMotionProtocol);
        if (packedFood) protocols.push(wire.foodMotionProtocol);
        const ws = new WebSocket(base.replace("http:", "ws:") + boss.socket,protocols,{headers:{Cookie:headers.Cookie}});
        Object.assign(player,{ws,room:state.room,index:-1,sequence:0,issuedFeed:0,seenFeed:0,life:undefined,finished:false,
          finishedAt:undefined,target:null,rocketSlot:null,wireState:null,roster:null,rosterText:null,previous:undefined});
        ws.once("close",(code)=>{
          if (player.ws !== ws) return;
          player.framePhases.stop(performance.now());
          if (!repeat) return;
          if (!player.finished && stopping) return;
          const receivedFinish = player.finished;
          if (!receivedFinish && (code !== 1000 || player.decodeError)) {
            transitionError ||= Error("Boss socket closed before settlement: code=" + code + ", decode=" + (player.decodeError || "ok"));
            return;
          }
          for (const action of player.pending.values()) {
            action.finishedAt ??= player.finishedAt;
          }
          const queuedAt = performance.now();
          transitions.start(async () => {
            queueWait.push(performance.now() - queuedAt);
            let final;
            try { final = await request(boss.api); }
            catch (error) {
              if (error.code !== "EVENT_VIEW_EXPIRED") throw error;
              await request(boss.api + "/lobby",{action:"enter",view});
              player.lastLeaseAt = performance.now();
              lease.reopened++;
              final = await request(boss.api);
            }
            const r = final.lastResult, proof = player.proof;
            if (!receivedFinish) {
              if (final.room || r?.id !== player.room || r.runId !== proof.runId)
                throw Error("Boss closed normally without a matching durable result; activeRoom=" + Boolean(final.room));
              recoveredFinishes++;
            }
            if (boss.winter) checkWinterResult(proof, final, player.room);
            else {
              if (final.id !== auth.id || !r || r.id !== player.room || r.runId !== proof.runId ||
                !Number.isSafeInteger(r.gems) || r.gems < 0 || final.earned !== proof.earned + r.gems ||
                final.packs !== proof.packs + 1 || final.wins !== proof.wins + Number(!r.timedOut))
                throw Error("Boss result disagrees with the event profile");
              Object.assign(proof,{earned:final.earned,packs:final.packs,wins:final.wins});
              proof.results.push({room:r.id,rank:r.rank,gems:r.gems});
            }
            if (!stopping && !transitionError) {
              player.reentryStarted = queuedAt;
              await join();
            }
          });
        });
        ws.on("error",()=>errors++);
        ws.on("message", bytes=>{
          receivedBytes+=bytes.length;
          const msg=JSON.parse(bytes);
          const replyId = msg.used || (msg.type === "chatResult" && msg.requestId);
          if (replyId) {
            const action = player.pending.get(replyId);
            if (action) {
              player.pending.delete(replyId);
              replies++;
              if (replyHistograms) recordReply(action, Boolean(msg.error) || msg.ok === false);
            }
            else unexpectedReplies++;
            if (msg.error || msg.ok === false) rejected++;
          }
          if(msg.finished){
            player.finished=true;
            player.finishedAt??=performance.now();
            player.framePhases.stop(player.finishedAt);
            if(typeof msg.confirmRoom==="string" && msg.confirmRoom===player.room && ws.readyState===WebSocket.OPEN)
              ws.send(JSON.stringify({type:"bossFinishSeen",room:player.room}));
          }
          if (repeat && msg.hud) player.rocketSlot = msg.hud.find(slot=>slot.key==="A" && slot.id==="rocket");
          if(msg.used && !msg.error){
            accepted++;player.acknowledged++;
            if (player.proof?.boss === "winter") player.proof.acceptedRockets++;
            audit(msg.used,boss.key + ":rocket",{room:player.room});
          }
          if(msg.type==="chatResult" && msg.ok){
            chatAccepted++;
            audit(msg.requestId,boss.key + ":chat",{room:player.room});
          }
          if(msg.roster){
            player.roster=msg.roster;player.rosterText=null;
            player.index=msg.roster.findIndex(p=>p.id===player.id);
            if(!msg.keepWireState)player.wireState=null;
          }
          if(msg.rosterEdit){
            if(!rosterEdits || !player.roster || !player.wireState){player.decodeError="roster context";errors++;ws.terminate();return;}
            player.rosterText=wire.applyRosterEdit(player.rosterText ?? JSON.stringify(player.roster),msg.rosterEdit);
            try {player.roster=JSON.parse(player.rosterText);} catch {player.roster=null;}
            if(!Array.isArray(player.roster)){player.decodeError="roster edit";errors++;ws.terminate();return;}
            player.index=player.roster.findIndex(p=>p.id===player.id);
            rosterPackets++;
          }
          if (msg.etherLayout) wire.unpackEtherMap(msg.etherLayout);
          if(msg.battleUpdate){
            if (msg.battleUpdate.foodDeltas !== undefined) {
              if (!packedFood) { errors++; ws.terminate(); return; }
              movingFoodPackets++;
            }
            if (msg.battleUpdate.bodies !== undefined) {
              if (!packedBodies) { errors++; ws.terminate(); return; }
              bodyPackets++;
              bodyPacketBytes += bytes.length;
            }
            if (msg.battleUpdate.foodOps !== undefined) foodPackets++;
            player.wireState=wire.readUpdate(msg.battleUpdate,player.wireState);
            if(!player.wireState){player.decodeError="frame update";errors++;ws.terminate();return;}
          }
          const frame=msg.battleUpdate ? player.wireState.frame : msg.battleFrame;
          if(!frame)return;
          const self=frame.players[player.index];
          if(!self)return;
          const at=performance.now();
          if (!player.finished) player.framePhases.frame(frame.forming, at);
          if (player.reentryStarted !== undefined) {
            reentryToFrame.push(at - player.reentryStarted);
            delete player.reentryStarted;
          }
          if (repeat && !player.target && player.proof.results.length) player.reentryFrames++;
          player.times.push(at);
          if(player.previous!==undefined) {
            const gap=at-player.previous;
            gaps.push(gap);
            if (player.forming===frame.forming) {
              (frame.forming ? waitingGaps : fightGaps).push(gap);
              if (Number.isFinite(msg.now) && Number.isFinite(player.serverNow)) {
                const step = msg.now - player.serverNow;
                serverSteps.pairs++;
                if (step === 0) serverSteps.same++;
                if (step < 0) serverSteps.backwards++;
                if (step > 50) serverSteps.over50ms++;
                if (step > serverSteps.maxMs) serverSteps.maxMs = step;
                if (gap > 100) {
                  serverSteps.clientOver100ms++;
                  if (step >= 0 && step <= 50) serverSteps.clientOver100msWithServerAtMost50ms++;
                }
              }
            }
          }
          player.forming=frame.forming;
          maxParts=Math.max(maxParts,self.parts.length);
          if (useFeed) {
            if (player.life !== self.life) player.issuedFeed = self.feedSequence;
            else if (self.feedSequence > player.seenFeed) feedSeen++;
            player.seenFeed = self.feedSequence;
          }
          player.previous=at;frames++;player.life=self.life;player.target=frame.boss;
          player.canUseRocket = self.respawnAt == null || self.respawnAt <= msg.now;
          player.serverNow = msg.now;
        });
        await once(ws,"open");
      }
      await join();
    }
    let beat=0;
    timer=setInterval(()=>{
      beat++;
      for (const [i,p] of people.entries()) {
        if (repeat && !p.renewing && performance.now() >= p.nextRenew) {
          p.nextRenew = performance.now() + 15000;
          if (performance.now() - p.lastLeaseAt >= 24000) p.renewing = p.renew();
        }
        if(!p.target||p.finished||p.ws.readyState!==WebSocket.OPEN)continue;
        const packet={room:p.room,life:p.life,x:p.target.x+Math.cos(beat/12+i)*500,y:p.target.y+Math.sin(beat/12+i)*500};
        const available = !repeat || (p.canUseRocket && p.rocketSlot?.count > 0 && p.rocketSlot.readyAt <= p.serverNow);
        if((beat+i)%53===0 && available)Object.assign(packet,{key:"A",item:"rocket",requestId:randomUUID()});
        else if((beat+i)%71===0)Object.assign(packet,{key:"Space",sequence:++p.sequence});
        else if(useFeed && (beat+i)%13===0 && p.canUseRocket) {
          p.issuedFeed = Math.max(p.issuedFeed,p.seenFeed)+1;
          Object.assign(packet,{key:"W",sequence:p.issuedFeed});
          feedSent++;
        }
        if (packet.requestId) { p.pending.set(packet.requestId,{type:boss.key + ":rocket",at:performance.now()}); requestsSent++; }
        p.ws.send(JSON.stringify(packet));
        if ((beat+i*9)%250===0) {
          const requestId = randomUUID();
          p.pending.set(requestId,{type:boss.key + ":chat",at:performance.now()});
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
      stopping = true;
      clearInterval(timer);
      if (repeat) {
        await Promise.all(people.map(p=>p.renewing));
        // A finish packet and its close event can arrive in separate turns.
        await Promise.all(people.filter(p => p.finished && p.ws.readyState !== WebSocket.CLOSED)
          .map(p => once(p.ws,"close",{signal:AbortSignal.timeout(10000)})));
        await transitions.drain();
        if (transitionError) throw transitionError;
      }
      const pending = () => people.reduce((n, player) => n + player.pending.size, 0);
      const startedAt = performance.now();
      while (pending() && performance.now() - startedAt < 10000)
        await new Promise(resolve => setTimeout(resolve, 20));
      return { ...replyTiming(), recoveredFinishes, requestsSent, replies, rejected, unexpectedReplies, rateLimitedAtJoin, pending: pending(),
        ...(process.env.LOAD_ACK_DIR && {unconfirmed:people.flatMap(player=>
          Array.from(player.pending, ([id, action])=>({profileId:player.id,id,type:action.type,
            socketClosed:action.finishedAt!==undefined || player.ws.readyState===WebSocket.CLOSED,
            msBeforeFinish:(action.finishedAt??player.finishedAt)===undefined?null:Math.round((action.finishedAt??player.finishedAt)-action.at)})))}),
        ...(repeat && {reentryMode, lease, settlements:people.map(p=>p.proof), reentryFrames:people.map(p=>p.reentryFrames)}),
      };
    }
    return { close, drain, reset(){
        gaps=[];waitingGaps=[];fightGaps=[];
        queueWait=[];reentryToFrame=[];serverSteps=newStepSample();
        movingFoodPackets=bodyPackets=bodyPacketBytes=0;
        frames=accepted=errors=chatAccepted=maxParts=receivedBytes=feedSent=feedSeen=foodPackets=rosterPackets=0;
        started=performance.now();
        for(const p of people){delete p.previous;p.times=[];p.framePhases.reset(started);}
      },
      sample(){const sorted=gaps.sort((a,b)=>a-b);
        const now=performance.now();
        const {cadence}=require('./resident-room-processes/client-cadence.cjs');
        if (transitionError) throw transitionError;
        const stateByClient=people.filter(p=>repeat || (p.finishedAt??now)>started).map(p=>cadence(p.times,started,repeat ? now : p.finishedAt??now));
        return {...replyTiming(),bossEvent:boss.key,protocol,players:people.length,frames,receivedBytes,stateByClient,
        phaseCadenceByClient:people.map(p=>p.framePhases.sample(now)),accepted,chatAccepted,errors,maxParts,feedSent,feedSeen,foodPackets,rosterPackets,bodyPackets,bodyPacketBytes,movingFoodPackets,
        waiting:phaseSample(waitingGaps),fight:phaseSample(fightGaps),
        serverSteps:{...serverSteps}, reentryQueueMs:phaseSample(queueWait), reentryCloseToFirstFrameMs:phaseSample(reentryToFrame),
        finishNotices:people.filter(p=>p.finished).length,members:people.map(p=>({id:p.id,room:p.room})),
        auditVersion:1,totalAcknowledged:people.reduce((n,p)=>n+p.acknowledged,0),
        ...(repeat && {reentryMode, completedByClient:people.map(p=>p.proof.results.length), reentryFrames:people.map(p=>p.reentryFrames)}),
        connected:people.filter(p=>p.ws.readyState===WebSocket.OPEN).length,gapP99:sorted[Math.ceil(sorted.length*.99)-1]??null,gapMax:sorted.at(-1)??null};} };
  } catch(error) {close();throw error;}
}
module.exports={joinParty,prepareParty,connectParty,resultsFor,trackReentries,trackBossFramePhases};
