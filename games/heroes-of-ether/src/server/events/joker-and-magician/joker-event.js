"use strict";
const WebSocket=require("ws");
const {ArenaInputBudget}=require("../../arena/input-budget");
const {JokerBattle}=require("./joker-battle");
const rewards=require("./joker-rewards");
const {BoosterError}=require("../../boosters/booster-catalog");
const receipts=require("../../profiles/operation-receipts");
const loadout=require("./joker-loadout");
const abilities=require("./joker-abilities");
const rankings=require("../../rankings/event-leaderboards");
const identity=require("../../../../public/shared/player-identity");
const wire=require("../../../../public/shared/joker-wire");
const mechanics=require("../../runtime/game-mechanics");
const validRequestId = id => typeof id === "string" && /^[a-zA-Z0-9_-]{16,80}$/.test(id);
const castSignature = (mode, roomId, msg) => JSON.stringify([mode+"-use",roomId,msg.life,msg.key,msg.item]);
function declineFinishedChat(ws,msg) {
  if (validRequestId(msg.requestId) && ws.pendingBossChatId !== msg.requestId)
    ws.send(JSON.stringify({type:"chatResult",requestId:msg.requestId,ok:false,error:"Сеанс арены завершён. Сообщение не отправлено."}));
}
function finishedCastError(store, token, requestId, signature) {
  const profile = store.find(token);
  const recorded = profile ? receipts.read(profile, requestId) : receipts.MISSING;
  if (recorded === signature) return null;
  return new BoosterError(recorded === receipts.MISSING ? "Бой завершён." : "Этот номер уже использован для другой операции.",409);
}
const effectIcons = [...require("../../boosters/booster-catalog").BOOSTERS.values()]
  .map(({id,name,icon}) => ({id,name,icon}));
effectIcons.push({id:"turbo",name:"Турбо",icon:"assets/boosters/turbo/icon.svg"});
function syncAppearance(actor,profile,store,now,boostUntil){
  actor.boostUntil=boostUntil;
  const appearance=store.arenaAppearance?.(profile);
  if (actor.sourceOutfit !== profile.outfit || actor.accessoryRevision !== store.data?.administration?.studioAccessories?.revision) {
    actor.outfit=require("../../profiles/accessory-access").outfit(profile,store.accessoryCatalog?.());
    actor.sourceOutfit=profile.outfit;
    actor.accessoryRevision=store.data?.administration?.studioAccessories?.revision;
  }
  actor.giftModifiers=require("../../profiles/gift-effects").modifiers(profile,now);
  const skinId=appearance?.skinId || profile.skinId || "moon-dragon";
  if(actor.skinId!==skinId){actor.skinId=skinId;actor.portrait=identity.skinSource(skinId,128);}
  actor.level=profile.level || 1;
  actor.clanPrefix=store.data.clans?.[profile.clanId]?.prefix || "";
  actor.title=profile.honors ? require("../../progression/title-chest-rewards").publicTitle(profile) : null;
  actor.account = require("../../accounts/account-benefits").benefits(profile,now);
  actor.vipUntil=profile.account?.vipUntil || 0;
  actor.premiumUntil=profile.account?.premiumUntil || 0;
}
const keys=require("../../../../public/shared/quick-slot-rules").keys;
const jokerRules = {
  key:"joker",
  runAt(events,at){const run=events.active(at);return run?.manifest.contentPack==="joker-v1"?run:null;},
  boostUntil:(p,id)=>p.joker?.runs?.[id]?.boostUntil || 0,
  privateView(p,run,host,at){
    const day=rankings.dayAt(at),cached=host.topCache;
    if(run && (!cached || cached.id!==run.id || cached.day!==day || cached.until<=at)){
      const rows=rankings.liveStandings(host.store,run,day).top.map(r=>({...r,name:host.store.byId(r.id)?.name || "Игрок"}));
      host.topCache={id:run.id,day,until:at+5000,rows};
    }
    return {...rewards.privateView(p,run?.id),rankingEndsAt:rankings.dayEnd(day),prizes:rankings.jokerPrizes,
      top:run?host.topCache.rows:[]};
  },
  payout:rewards.payout,
};
class BossEvent {
  constructor(store,events,clock,rules=jokerRules){
    this.rules=rules;
    this.store=store;this.events=events;this.clock=clock;
    this.refreshInputBudget=budget=>budget.refresh(this.clock());
    this.openFights=new Set();this.formingRooms=new Set();this.waiting=new Map();this.rooms=new Set();this.positions=new Map();this.peers=new Map();
    this.ws=new WebSocket.Server({noServer:true,maxPayload:4096,perMessageDeflate:false});
    this.emotes=new (require("../../arena/emotes").ArenaEmotes)();
    this.topCache=null;this.nextStep=0;this.blocked=()=>false;
  }
  run(){return this.rules.runAt(this.events,this.clock());}
  occupied(id){return this.waiting.has(id)||this.positions.has(id);}
  canEquip(id){
    if(this.occupied(id)||!this.run())throw new BoosterError("Снарядиться можно в лобби события до начала поиска.",409);
  }
  equip(token,input,batch){
    return this.store.transactProfile(token,input.requestId,JSON.stringify([this.rules.key+"-slot",input.index,input.id]),p=>{
      this.canEquip(p.id);loadout.equip(p,input.index,input.id,this.clock());
    },undefined,undefined,batch);
  }
  nextRoom(runId,now){
    const owner=this.privateRoomOwner?.();
    for(const room of this.openFights){
      if(owner && room.ownerVisit!==owner)continue;
      if(room.runId===runId && !room.end && room.hp>0 && now<room.fightEndsAt && room.players.length<15)return room;
    }
    for(const room of this.formingRooms){
      if(owner && room.ownerVisit!==owner)continue;
      if(room.runId===runId && room.players.length<15)return room;
    }
    return null;
  }
  state(p){
    const at=this.clock(),run=this.run(),wait=this.waiting.get(p.id),room=this.positions.get(p.id);
    if(wait)wait.seen=at;
    const queue=room || (run && this.nextRoom(run.id,at));
    return {now:at,active:!!run,id:p.id,accessoryCatalogRevision:this.store.data.administration?.studioAccessories?.revision || 0,
      uiTheme:this.store.arenaAppearance?.(p)?.appearance?.uiTheme || "default",runId:run?.id,queued:!!wait,count:queue?.players.length||0,joiningFight:!!queue && !queue.forming,
      deadline:queue?.forming?queue.deadline:0,waitSeconds:mechanics.values(this.store.data).jokerWaitSeconds,
      room:room?.id||null,loadout:loadout.view(p,at),...this.rules.privateView(p,run,this,at)};
  }
  join(p,token){
    if(p.testBot)throw new BoosterError("Эта арена доступна только игрокам.",403);
    const run=this.run(),at=this.clock();
    if(!run)throw new BoosterError("Событие сейчас закрыто.",409);
    if(this.occupied(p.id))return;
    let room=this.nextRoom(run.id,at);
    if(!room){
      const settings=mechanics.values(this.store.data);
      room=new JokerBattle([],at,Math.random,settings,this.rules.key);room.runId=run.id;room.runStartsAt=run.startsAt;room.tokens=new Map();room.forming=true;room.deadline=at+settings.jokerWaitSeconds*1000;
      room.ownerVisit=this.privateRoomOwner?.();
      room.queueNatural = (actor,amount,complete) => {
        const token = room.tokens.get(actor.id);
        const operation = this.rules.key+"-ether";
        const requestId = operation+"-" + actor.etherVisit + "-" + ((actor.etherSeq || 0) + 1);
        const command = {owner:actor.id, prepare:batch => {
          this.store.transactProfile(token,requestId,JSON.stringify([operation,room.id,amount]),
            profile => require("../ether-alchemy/ether-alchemy").creditNatural(profile,amount), () => null,
            require("../../profiles/profile-store").arenaCastDraft,batch);
          return {finish:() => {actor.etherSeq=(actor.etherSeq||0)+1;complete(true);}};
        }, fail:() => complete(false)};
        if (this.actions) this.actions.use(command);
        else try { command.prepare().finish(); } catch (error) { command.fail(error); }
      };
      this.rooms.add(room);this.formingRooms.add(room);
    }
    const actor=room.addPlayer({id:p.id,profileId:p.id,name:p.name,equipped:loadout.selected(p)});
    syncAppearance(actor,p,this.store,at,this.rules.boostUntil(p,room.runId));
    if (room.players.length===15) {this.formingRooms.delete(room);this.openFights.delete(room);}
    if (!room.forming) actor.protectedUntil=actor.guardUntil=at+4500;
    actor.etherVisit=require("node:crypto").randomUUID();
    abilities.start(actor,p,at);
    require("../../arena/accessory-passives").start(room.physics,actor,at);
    room.tokens.set(p.id,token);this.positions.set(p.id,room);
    if (room.forming) this.waiting.set(p.id,{at,seen:at,runId:run.id});
  }
  leave(id){
    this.waiting.delete(id);
    const room=this.positions.get(id);
    if(room && !room.end){
      const player=room.players.find(p=>p.id===id);player.abandoned=true;room.physics.removePlayer(id);
      this.positions.delete(id);room.tokens.delete(id);
      room.players=room.players.filter(p=>p!==player);
      if (!room.players.length) this.clean(room);
      else if (room.forming) this.formingRooms.add(room);
      else this.openFights.add(room);
    }
    const ws=this.peers.get(id);if(ws)ws.close(1000);
  }
  attach(req,socket,head,profile){
    if(!profile || !this.occupied(profile.id) || this.blocked(profile.id)){
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");return;
    }
    this.ws.handleUpgrade(req,socket,head,ws=>{
      const id=profile.id,old=this.peers.get(id);if(old)old.close(1000);
      const protocols=(req.headers["sec-websocket-protocol"] || "").split(",").map(name=>name.trim());
      ws.motionJoker=protocols.includes("joker-frame-v4");
      ws.indexedFoodJoker=ws.motionJoker && protocols.includes(wire.foodOrderProtocol);
      ws.packedEtherMap = protocols.includes(wire.etherMapProtocol);
      ws.confirmBossFinish = protocols.includes(wire.finishReceiptProtocol);
      ws.editsRoster = ws.motionJoker && protocols.includes(wire.rosterEditProtocol);
      ws.sparseJoker=ws.motionJoker || protocols.includes("joker-frame-v3");
      ws.deltaJoker=ws.sparseJoker || protocols.includes("joker-frame-v2");
      ws.compactJoker=ws.deltaJoker || protocols.includes("joker-frame-v1");
      ws.bossMode=this.rules.key;
      this.metrics?.socket(ws.bossMode,ws,req.socket);
      this.peers.set(id,ws);let lastInput=-Infinity;
      const joined=this.positions.get(id);
      ws.send(JSON.stringify({effectIcons}));
      if(joined){this.chatHistory?.(ws,profile,joined.id);this.emotes.join(joined,ws,require("../../arena/emotes").supportsEmoteBatch(req));}
      ws.on("error",()=>ws.terminate());
      const inputBudget=new ArenaInputBudget();
      this.refreshInputBudget(inputBudget);
      ws.on("message",(raw,isBinary)=>{
        const room=this.positions.get(id),now=this.clock();
        if(ws.readyState!==WebSocket.OPEN || (!ws.finishingBoss && (!room || this.peers.get(id)!==ws)))return;
        if(isBinary || this.blocked(id)){ws.terminate();return;}
        if(this.disabled?.(id))return;
        this.refreshInputBudget(inputBudget);
        let msg;
        try{msg=JSON.parse(raw);}catch{if(!inputBudget.take())ws.terminate();return;}
        const movement = msg?.type==="stop" || (Number.isFinite(msg?.x) && Number.isFinite(msg?.y) &&
          !msg.type && (!msg.key || msg.key==="Space" || msg.key==="W"));
        if(!inputBudget.take(movement)){ws.terminate();return;}
        if (ws.finishingBoss) {
          this.replyAfterFinish(ws, msg);
          return;
        }
        if (room.end) {
          if (msg?.type === "chatSend") declineFinishedChat(ws,msg);
          else if (msg?.requestId && msg.key && msg.key!=="Space" && msg.key!=="W") {
            const actor=room.players.find(player=>player.id===id);
            if (actor) this.activate(room,actor,msg,ws);
          }
          return;
        }
        if(msg?.type==="clientTiming"){if(raw.length<=900)this.metrics?.client(ws.bossMode,ws,msg,now);return;}
        if(msg?.type==="emote"){
          const actor=room.players.find(p=>p.id===id);
          if(actor && !this.disabled?.(id)&&!this.blocked(id))
            this.emotes.send(room,actor,msg,now,(peer,packet)=>peer.send(packet),actor.premiumUntil>now);
          return;
        }
        if(msg?.type==="chatSend"){
          const valid=()=>this.peers.get(id)===ws && this.positions.get(id)===room && !room.end &&
            !this.disabled?.(id) && !this.blocked(id) && ws.readyState===WebSocket.OPEN;
          if(valid()&&!ws.pendingBossChat && this.sendChat){
            ws.pendingBossChatId=msg.requestId;
            ws.pendingBossChat=this.sendChat(ws,id,room.id,msg,valid,packet=>{
              let recipients=0;
              for(const peerId of room.tokens.keys()){
                const peer=this.peers.get(peerId);
                if(this.positions.get(peerId)===room && peer?.readyState===WebSocket.OPEN && peer.bufferedAmount<65536){peer.send(packet);recipients++;}
              }
              return recipients;
            }).finally(()=>{ws.pendingBossChat=null;ws.pendingBossChatId=null;});
          }
          return;
        }
        const actor=room.players.find(p=>p.id===id);
        if(msg?.type==="stop"){
          if(msg.room===room.id && actor.life===msg.life)room.physics.handleInput(id,{type:"stop",spawnSerial:actor.life},now);
          return;
        }
        if(!msg||!Number.isFinite(msg.x)||!Number.isFinite(msg.y))return;
        if(!msg.key && now-lastInput<40)return;
        lastInput=now;room.aim(actor,msg.x,msg.y,now,msg.keepDirection===true&&!msg.key);
        if(msg.key==="Space" || msg.key==="W"){
          if(msg.room!==room.id || actor.life!==msg.life || !Number.isSafeInteger(msg.sequence) || this.disabled?.(id))return;
          const split=msg.key==="Space";
          if (split ? room.split(actor,now,msg.sequence) : room.feed(actor,now,msg.sequence)) this.metrics?.action(ws.bossMode,split?"split":"feed");
          return;
        }
        if(msg.key)this.activate(room,actor,msg,ws);
      });
      ws.on("close",()=>{
        if(joined)this.emotes.leave(joined,ws);
        if(this.peers.get(id)!==ws)return;
        this.peers.delete(id);const room=this.positions.get(id);
        if(room)room.players.find(p=>p.id===id).offline=this.clock();
      });
      const room=this.positions.get(id);if(room)delete room.players.find(p=>p.id===id).offline;
    });
  }
  tick(owner){
    if(!this.rooms.size&&!this.waiting.size)return;
    const at=this.clock();
    const publish=at>=this.nextStep;
    if(publish){
      this.nextStep = at - this.nextStep >= 100 ? at + 100 : this.nextStep + 100;
      if(this.waiting.size){
        const run=this.run();
        for(const [id,w] of this.waiting)if((!owner||id===owner) && (w.runId!==run?.id || this.blocked(id) || !this.peers.has(id)&&at-w.seen>20000))this.leave(id);
      }
    }
    for(const room of this.rooms){
      if(owner && room.ownerVisit!==owner)continue;
      if(room.resumeAt>at)continue;
      try {
        if (publish) this.tickRoom(room,at);
        else if (!room.end && !(room.retryAt>at) && !(room.forming && at>=room.deadline)) {
          const previous = room.last;
          room.step(at);
          if (room.last > previous && !room.end) this.send(room,{now:room.last},true);
        }
      }
      catch(error) {
        // Do not replay a partially advanced step or stall neighbouring rooms.
        room.last=at;room.resumeAt=at+1000;
        if(!room.reportedAt || at-room.reportedAt>=30000){
          room.reportedAt=at;
          console.error(this.rules.key+" room tick:",room.id,error.name,error.message);
        }
      }
    }
  }
  tickRoom(room,at){
    if(room.forming && room.players.length && (room.players.length>=15 || at>=room.deadline)){
      room.step(Math.min(at,room.deadline));
      for(const p of room.players){
        this.waiting.delete(p.id);
        if(!this.peers.has(p.id))p.offline=at;
      }
      this.formingRooms.delete(room);room.begin(at);
      if (room.players.length<15) this.openFights.add(room);
    }
    for(const p of room.players){
      if(p.bot||p.abandoned||room.end)continue;
      if(!this.peers.has(p.id))p.offline??=at;
      if(this.blocked(p.id)||!room.forming&&p.offline!=null&&at-p.offline>45000)this.leave(p.id);
    }
    if(!room.players.some(p=>!p.bot&&!p.abandoned)){this.clean(room);return;}
    room.step(at);
    if(room.end){
      if(room.retryAt>at)return;
      try{this.settle(room);}catch(e){room.retryAt=at+2000;console.error(this.rules.key+" reward settlement:",e.name);return;}
      if (room.pendingCastReplies) for (const reply of room.pendingCastReplies) reply();
      this.clean(room,{finished:true,timedOut:!!room.timedOut});this.topCache=null;
    }else{
      this.send(room,{now:room.last},true);
      for(const actor of room.players)if(!actor.bot&&!actor.abandoned)this.updateHud(room,actor,at);
    }
  }
  updateHud(room,actor,now,force=false){
    const ws=this.peers.get(actor.id);
    if(ws?.readyState!==WebSocket.OPEN||ws.bufferedAmount>=65536||(!force&&ws.nextHud>now))return;
    ws.nextHud=now+250;
    const profile=this.store.find(room.tokens.get(actor.id));
    if(profile)syncAppearance(actor,profile,this.store,now,this.rules.boostUntil(profile,room.runId));
    const hud=JSON.stringify(abilities.hud(actor,profile,now,room.physics.boosters,actor.account));
    if(ws.hud!==hud||force){ws.hud=hud;ws.send('{"hud":'+hud+'}');}
  }
  activate(room,actor,msg,ws){
    const token=room.tokens.get(actor.id),index=keys.indexOf(msg.key),special=index<0;
    if(!validRequestId(msg.requestId)||msg.room!==room.id)return;
    const signature=castSignature(this.rules.key,room.id,msg);
    let answered=false;
    const notify=error=>{
      if (answered) return;
      answered=true;
      room.pendingCastReplies?.delete(replyAtEnd);
      if (ws.readyState===WebSocket.OPEN)
        ws.send(JSON.stringify({used:msg.requestId,error:error instanceof BoosterError?error.message:error?"Не удалось сохранить действие.":null}));
    };
    const replyAtEnd=()=>notify(finishedCastError(this.store,token,msg.requestId,signature));
    if (room.end) {replyAtEnd();return;}
    let applyCast;
    const validate=()=>{
      const now=this.clock(),p=this.store.find(token);
      if(!p||this.disabled?.(actor.id)||this.blocked(actor.id)||this.peers.get(actor.id)!==ws||
          this.positions.get(actor.id)!==room||room.end||(!room.forming && now>=room.fightEndsAt)||actor.abandoned||actor.life!==msg.life||actor.respawnAt>now)
        throw new BoosterError("Этот бой или жизнь уже завершились.",409);
      if(!special){
        const item=loadout.equippedItem(p,actor.equipped,index,now);
        if(item.id!==msg.item)throw new BoosterError("Сейчас этот бустер применить нельзя.",409);
        applyCast=room.prepareUse(actor,item.id,now,msg.x,msg.y);
        return item;
      }
      const slot=abilities.specialSlots(actor,now,room.physics.boosters).find(s=>s.key===msg.key);
      if(!slot || slot.id!==msg.item || !slot.count || slot.readyAt>now)
        throw new BoosterError("Способность сейчас недоступна.",409);
      if(msg.key!=="T")applyCast=room.prepareUse(actor,slot.id,now,msg.x,msg.y,true);
      return slot;
    };
    if(msg.key==="T"){
      try{
        validate();
        abilities.turbo.set(actor,{spawnSerial:actor.life,active:msg.active,sequence:msg.sequence},this.clock());
        this.updateHud(room,actor,this.clock(),true);notify();
      }catch(e){notify(e);}
      return;
    }
    (room.pendingCastReplies ??= new Set()).add(replyAtEnd);
    this.actions.use({owner:actor.id,prepare:batch=>{
      if (answered) throw new BoosterError("Бой завершён.",409);
      let item;
      const check=()=>{item=validate();};
      const result=special
        ? this.store.transactProfile(token,msg.requestId,signature,p=>{
          check();require("../../progression/experience-progression").successfulBooster(p,undefined,this.clock());
        },undefined,require("../../profiles/profile-store").arenaCastDraft,batch)
        : this.store.consume(token,msg.item,msg.requestId,signature,check,true,batch);
      return {valid:result.replay?undefined:()=>{try{check();return true;}catch{return false;}},finish:()=>{
        const now=this.clock();
        if(!result.replay){
          applyCast();
          this.metrics?.action(this.rules.key,"booster");
          if(special)abilities.useSpecial(actor,msg.key,item,now);
        }
        this.updateHud(room,actor,now,true);notify();
      }};
    },fail:notify});
  }
  send(room,payload,snapshot=Boolean(payload.battle)){
    let out,view=payload.battle,packed,frame;
    const previous=room.lastWireFrame;
    let next,updates,fullPacket,deltaPacket,sparse,sparsePacket,motionPacket,foodPacket;
    let rosterUpdate, rosterWithState, rosterReset;

    for(const id of room.tokens.keys()){
      const ws=this.peers.get(id);
      if(ws?.readyState!==WebSocket.OPEN || ws.bufferedAmount>=65536)continue;
      if(snapshot){
        const life=room.shieldHits?.get(id);
        if(life!=null && this.positions.get(id)===room) ws.send(JSON.stringify({type:"shieldHit",room:room.id,life}));
        view ||= room.view(payload.now);
        if (ws.etherRoom !== room.id) {
          ws.send((ws.packedEtherMap && room.packedEtherMap) || room.etherMap);
          ws.etherRoom = room.id;
          ws.roster = null;
        }
        if(ws.compactJoker){
          packed ||= wire.pack(view);
          const continuous = previous && ws.lastWireToken === previous.token && ws.roster === previous.roster;
          if(ws.roster!==packed.roster){
            const keep = ws.sparseJoker && continuous;
            if (keep) {
              rosterWithState ??= '{"keepWireState":true,"roster":'+packed.roster+'}';
              if (ws.editsRoster && rosterUpdate === undefined) {
                const edit = JSON.stringify({rosterEdit:wire.rosterEdit(previous.roster,packed.roster)});
                rosterUpdate = Buffer.byteLength(edit) < Buffer.byteLength(rosterWithState) ? edit : rosterWithState;
              }
              ws.send(ws.editsRoster ? rosterUpdate : rosterWithState);
            } else {
              rosterReset ??= '{"roster":'+packed.roster+'}';
              ws.send(rosterReset);
            }
            ws.roster=packed.roster;
          }
          if(ws.deltaJoker){
            if(!updates){
              updates=wire.updates(packed.frame,previous?.keys);
              next={token:Symbol(),roster:packed.roster,keys:updates.keys};
            }
            if(ws.motionJoker)next.motion ||= wire.motionBase(packed.frame);
            if(ws.indexedFoodJoker && !payload.battle)next.foodOrder ??= room.looseFoodOrder();
            if(continuous && (ws.sparseJoker || previous.roster===packed.roster)){
              if (ws.sparseJoker) {
                sparse ||= wire.sparseUpdate(updates.delta,previous.keys);
                if(ws.motionJoker&&previous.motion){
                  // All peers on this baseline receive the same UTF-8 text frame.
                  if(ws.indexedFoodJoker && next.foodOrder && previous.foodOrder){
                    foodPacket ||= Buffer.from(JSON.stringify({battleUpdate:wire.motionUpdate(sparse,previous.motion,next.foodOrder,previous.foodOrder),now:payload.now}));
                    ws.send(foodPacket, {binary:false});
                  }else{
                    motionPacket ||= Buffer.from(JSON.stringify({battleUpdate:wire.motionUpdate(sparse,previous.motion),now:payload.now}));
                    ws.send(motionPacket, {binary:false});
                  }
                }else{
                  sparsePacket ||= Buffer.from(JSON.stringify({battleUpdate:sparse,now:payload.now}));
                  ws.send(sparsePacket, {binary:false});
                }
              } else {
                deltaPacket ||= Buffer.from(JSON.stringify({battleUpdate:updates.delta,now:payload.now}));
                ws.send(deltaPacket, {binary:false});
              }
            }else{
              fullPacket ||= Buffer.from(JSON.stringify({battleUpdate:updates.full,now:payload.now}));
              ws.send(fullPacket, {binary:false});
            }
            ws.lastWireToken=next.token;
            continue;
          }
          frame ||= JSON.stringify({battleFrame:packed.frame,now:payload.now});
          ws.send(frame);continue;
        }
      }
      out ||= JSON.stringify(snapshot?{battle:view,now:payload.now}:payload);
      ws.send(out);
    }
    if(snapshot)room.shieldHits?.clear();
    if(next)room.lastWireFrame=next;
  }
  replyAfterFinish(ws, msg) {
    const end = ws.finishingBoss;
    if (msg?.type === "bossFinishSeen" && msg.room === end.roomId && end.sent) {
      ws.close(1000);
      return;
    }
    if (!validRequestId(msg?.requestId)) return;
    if (msg.type === "chatSend") {
      declineFinishedChat(ws,msg);
    } else if (msg.room === end.roomId && typeof msg.key === "string" && typeof msg.item === "string") {
      const error = finishedCastError(this.store,end.token,msg.requestId,castSignature(this.rules.key,end.roomId,msg));
      ws.send(JSON.stringify({used:msg.requestId,error:error?.message || null}));
    }
  }
  clean(room,result){
    const packet=result && JSON.stringify(result);
    let confirmedPacket;
    for(const id of room.tokens.keys()){
      if(this.positions.get(id)!==room)continue;
      this.positions.delete(id);
      const ws=this.peers.get(id);
      if(!ws)continue;
      // A player can reserve the next room while this socket drains its reply.
      this.peers.delete(id);
      // The room can be reused now. The old socket can only look up this
      // player's receipts until its ordered acknowledgement or the deadline.
      if (packet && ws.confirmBossFinish) ws.finishingBoss = {roomId:room.id,token:room.tokens.get(id),sent:false};
      const finish=()=>{
        // Unlike a replaceable snapshot, the final result is queued once, before the close frame.
        if (ws.finishingBoss && ws.readyState===WebSocket.OPEN) {
          confirmedPacket ??= JSON.stringify({...result, confirmRoom:room.id});
          ws.finishingBoss.sent = true;
          ws.send(confirmedPacket);
          const timer = setTimeout(()=>ws.close(1000),2000);
          timer.unref();
          ws.once("close",()=>{clearTimeout(timer);ws.finishingBoss=null;});
          return;
        }
        if(packet && ws.readyState===WebSocket.OPEN)ws.send(packet);
        ws.close(1000);
      };
      // Release the room immediately. Only a sender awaiting a chat receipt needs
      // its old socket until the writer reports the accepted or declined command.
      if(packet && ws.pendingBossChat)ws.pendingBossChat.then(finish,finish);
      else finish();
    }
    this.formingRooms.delete(room);this.openFights.delete(room);this.rooms.delete(room);
  }
  settle(room){
    const ranked=room.ranking(),token=room.tokens.get(ranked[0].id),ids=ranked.map(p=>p.id);
    const started=performance.now();
    const operation=this.rules.key+"-win";
    const result=this.store.transactWorld(token,operation+"-"+room.id,operation+":"+room.id,(_p,world,participants)=>{
      const byId=new Map(participants.map(p=>[p.id,p]));
      const activeRun=this.run();
      const battleRun=activeRun?.id===room.runId ? activeRun : this.events?.data?.runs?.find(run=>run.id===room.runId);
      const creditedAt=this.clock();
      ranked.forEach((p,i)=>this.rules.payout(byId.get(p.id),room.runId,i+1,room,p.damage,p.fieldGems,
        activeRun?.id || null,creditedAt,world?.eventDailyRankingResults,battleRun));
    },()=>({profileIds:ids,clanIds:[],profileDraft:"owned"}));
    if (!result?.replay) { this.metrics?.action(this.rules.key,"reward",ids.length); this.metrics?.elapsed(this.rules.key,"reward",performance.now()-started); }
  }
  close(){for(const ws of this.ws.clients)ws.terminate();this.ws.close();}
}
module.exports={BossEvent,JokerEvent:BossEvent};
