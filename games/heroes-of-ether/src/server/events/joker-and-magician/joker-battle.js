"use strict";
const { randomUUID } = require("node:crypto");
const { JokerTactics,eligible }=require("./joker-tactics");

const sandbox = require("../../arena/arena-names").groups.find(group=>group.id==="sandbox").world;
const {defaults,battleWeapons} = require("../../runtime/game-mechanics");
const WIDTH = Math.round(sandbox.width*33/34), HEIGHT = Math.round(sandbox.height*33/34), HP = defaults.jokerHealth;
const ELIXIR = Object.freeze({ count: 8, max: 5, respawn: 8000 });
const { ETHER_TYPES, ETHER_COLORS, canAbsorb, absorptionGain, RULES } = require("../../arena/arena-simulation");
const ETHER_COLS = 20, ETHER_ROWS = 10, ETHER_COUNT = ETHER_COLS * ETHER_ROWS;
const {catalogFor} = require("../../boosters/arena-booster-rules");
const { BOOSTERS, BoosterError } = require("../../boosters/booster-catalog");
const wire = require("../../../../public/shared/joker-wire");
const SHOTS = require("./joker-weapons");
const abilities = require("./joker-abilities");
const NEGATIVES = Object.freeze(["freeze", "poison", "stone", "web", "lock"]);
const { deal } = require("../../arena/event-specials");
const limit = (x,min,max) => Math.min(max,Math.max(min,x));
const {CircleIndex}=require("../../arena/spatial-collision-index");
const within=(a,b,r)=>(a.x-b.x)**2+(a.y-b.y)**2<r*r;
const dist = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
const massForBoss = health => Math.min(20000,Math.max(0,health)/3);
const parts = require("./joker-player-parts");
const {radius,MASS_CAP} = parts;
const {JokerCombat}=require("./joker-combat");
const passives=require("../../arena/accessory-passives");
const elixirLimit = (p,now) => ELIXIR.max + Number(p.boostUntil > now);
const strength = (p,now) => Math.max(1,Math.min(p.stacks,elixirLimit(p,now)));
function collect(p,now) {
  if(p.stacks>=elixirLimit(p,now))return false;
  p.stacks++;
  return true;
}
function damage(battle,p,amount) {
  const taken = Math.min(battle.hp,Math.max(0,Math.round(amount)));
  battle.hp -= taken;
  p.damage += taken;
}
function newActor(person,index,{x,y},mass) {
  return {...person,x,y,aimX:x,aimY:y,mass,damage:0,stacks:0,ready:0,
    radius:radius(mass),mainPartId:person.id+"-main",mergeAt:0,mergeVersion:0,splitSequence:0,feedSequence:0,feedReadyAt:0,
    effects:{},itemReady:{},uses:{},nextContact:0,botChoice:index,abandoned:false,life:1,spawnSerial:1};
}
// Each ordinal also identifies a bit in etherMask. Preserve the order and exact coordinates.
function packEtherMap(food) {
  const styles = [], points = Buffer.allocUnsafe(food.length * 5);
  for (let i = 0; i < food.length; i++) {
    const {x, y, radius, value, color} = food[i];
    if (!Number.isInteger(x) || x < 0 || x > 65535 || !Number.isInteger(y) || y < 0 || y > 65535)
      return null;
    let index = styles.findIndex(style => style[0] === radius && style[1] === value && style[2] === color);
    if (index === -1) {
      index = styles.length;
      if (index > 255) return null;
      styles.push([radius, value, color]);
    }
    points.writeUInt16LE(x, i * 5);
    points.writeUInt16LE(y, i * 5 + 2);
    points[i * 5 + 4] = index;
  }
  return JSON.stringify({etherLayout: {styles, points: points.toString("base64")}});
}
class JokerBattle {
  constructor(people,start,rng=Math.random,mechanics=defaults,eventKey="joker") {
    this.eventKey=eventKey;
    this.shieldHits=new Map();
    this.startMass=mechanics.jokerStartMass;
    this.weapons=battleWeapons(mechanics);
    this.fightMs=mechanics.jokerFightSeconds*1000;
    this.castMs=mechanics.jokerCastSeconds*1000;
    this.id=randomUUID(); this.rng=rng; this.start=start; this.last=start; this.fightEndsAt=start+this.fightMs;
    this.width=WIDTH;this.height=HEIGHT;
    this.physics=new parts.JokerPhysics({width:WIDTH,height:HEIGHT},rng,mechanics);
    this.physics.boosters=catalogFor(mechanics);
    this.maxHp=mechanics.jokerHealth;this.hp=this.maxHp; this.boss={x:WIDTH/2,y:HEIGHT/2}; this.castAt=start+this.castMs;this.castNumber=0;
    this.players=[];
    this.physics.combat=new JokerCombat(this);
    this.burns=[];this.end=0;this.sequence=0;
    this.tactics=new JokerTactics(this,start);
    for(const person of people)this.addPlayer(person);
    this.elixirs=Array.from({length:ELIXIR.count},(_,i)=>this.pickup(i,ELIXIR.count));
    this.food=Array.from({length:ETHER_COUNT},(_,i)=>this.naturalPickup(i));
    this.ruby=this.spawnRuby();
    this.packedEtherMap = packEtherMap(this.food);
    this.legacyEtherMap = this.packedEtherMap ? null : JSON.stringify({
      etherMap: this.food.map(({x,y,radius,value,color}) => ({x,y,radius,value,color})),
    });
  }
  get etherMap() {
    // Keep the larger representation only in rooms visited by a legacy client.
    return this.legacyEtherMap ??= JSON.stringify({
      etherMap: wire.unpackEtherMap(JSON.parse(this.packedEtherMap).etherLayout),
    });
  }
  pickup(i,count) {
    const cols=count===ELIXIR.count?4:8,rows=Math.ceil(count/cols);
    return {x:80+((i%cols)+.15+.7*this.rng())*(WIDTH-160)/cols,
      y:80+(Math.floor(i/cols)+.15+.7*this.rng())*(HEIGHT-160)/rows,returnsAt:0};
  }
  naturalPickup(i){
    const grade=(i*9+8)%20;
    const type=ETHER_TYPES[grade<5?0:grade<10?1:grade<16?2:3];
    const x=Math.round((i%ETHER_COLS+.2+.6*this.rng())*WIDTH/ETHER_COLS);
    const y=Math.round((Math.floor(i/ETHER_COLS)+.2+.6*this.rng())*HEIGHT/ETHER_ROWS);
    return {x,y,value:type.value,radius:type.radius,color:ETHER_COLORS[i%ETHER_COLORS.length],returnsAt:0};
  }
  looseCandidates(cells,factor) {
    const orbs=this.physics.ether;
    if(orbs.length<48)return orbs;
    if(this.etherIndexTick!==this.physics.tick || this.etherIndex?.bodies!==orbs || this.etherIndexSize!==orbs.length){
      this.etherIndex=new CircleIndex(orbs);
      this.etherIndexTick=this.physics.tick;
      this.etherIndexSize=orbs.length;
    }
    const areas=cells.map(c=>({x:c.x,y:c.y,radius:radius(c.mass)*Math.max(1,factor)}));
    return this.etherIndex.queryMany(areas);
  }
  collectFood(p,now){
    if(p.effects.lock>now || p.pickupPending)return;
    const cells=this.bodies(p),picked=new Map(),pickupRadius=this.physics.foodPickupFactor(p);
    let natural=0;
    for(const cell of cells){
      const r=radius(cell.mass)*pickupRadius,reach=r+9;
      const xmin=Math.max(0,Math.floor((cell.x-reach)*ETHER_COLS/WIDTH)),xmax=Math.min(ETHER_COLS-1,Math.floor((cell.x+reach)*ETHER_COLS/WIDTH));
      const ymin=Math.max(0,Math.floor((cell.y-reach)*ETHER_ROWS/HEIGHT)),ymax=Math.min(ETHER_ROWS-1,Math.floor((cell.y+reach)*ETHER_ROWS/HEIGHT));
      for(let y=ymin;y<=ymax;y++)for(let x=xmin;x<=xmax;x++){
        const f=this.food[y*ETHER_COLS+x];
        if(!f || f.reserved || f.returnsAt>now || picked.has(f) || !within(cell,f,r+f.radius))continue;
        picked.set(f,cell);natural+=f.value;
      }
      for(let i=ETHER_COUNT;i<this.food.length;i++){
        const f=this.food[i];if(!f.reserved&&!picked.has(f)&&within(cell,f,r+7))picked.set(f,cell);
      }
    }
    const loose=[];
    for(const orb of this.looseCandidates(cells,pickupRadius)){
      if(orb.reserved)continue;
      if(orb.ejected&&orb.sourceId===p.id&&now<orb.sourcePickupAt)continue;
      const factor=orb.ejected?1:pickupRadius;
      const cell=cells.find(c=>within(c,orb,radius(c.mass)*factor+orb.radius));
      if(!cell)continue;
      loose.push(orb);picked.set(orb,cell);
      if(!orb.ejected)natural+=orb.value;
    }
    if (!picked.size) return;
    const life = p.life;
    const foodPercent = this.physics.foodPercent(p);
    const apply = () => {
      const current = this.bodies(p);
      if (loose.length) {
        const removed = new Set(loose);
        this.physics.ether = this.physics.ether.filter(f => !removed.has(f));
      }
      for (const [f, original] of picked) {
        if (!p.abandoned && !p.dead && p.life === life) {
          const cell = current.includes(original) ? original : this.physics.mainBody(p);
          this.physics.gainMass(p, f.amount || this.physics.foodMass(p,f,foodPercent),cell,now);
        }
        if (f.amount) {
          const index = this.food.indexOf(f);
          if (index >= 0) this.food.splice(index,1);
        } else if (f.returnsAt !== undefined) f.returnsAt = now + (this.forming ? 3000 : 6000);
      }
    };
    if (!natural || p.bot || (!this.queueNatural && !this.creditNatural)) { apply(); return; }
    const amount = this.physics.naturalEtherCredit(p,natural);
    if (!this.queueNatural) {
      if (this.creditNatural(p,amount)) apply();
      return;
    }
    p.pickupPending = true;
    for (const f of picked.keys()) f.reserved = true;
    this.queueNatural(p,amount,committed => {
      p.pickupPending = false;
      for (const f of picked.keys()) delete f.reserved;
      if (committed) apply();
    });
  }
  spawnFor(id){
    const occupants=this.physics.players;

    const bossParts=this.tactics.parts.map(part=>({x:part.x,y:part.y,radius:this.tactics.radius(part)}));
    occupants.set("boss",{id:"boss",parts:bossParts});
    const radiusAtSpawn=radius(this.startMass);
    const occupied=[...occupants.values()].filter(p=>p.id!==id&&!p.dead&&!p.abandoned).flatMap(p=>this.bodies(p));
    const clearance=point=>{
      let nearest=Infinity;
      for(const cell of occupied) nearest=Math.min(nearest,dist(cell,point)-radiusAtSpawn-cell.radius);
      return nearest;
    };
    let best=this.physics.chooseSpawn(id,this.startMass),space=clearance(best);
    if(space<RULES.SPAWN_MARGIN){
      for(let y=1;y<=5;y++)for(let x=1;x<=7;x++){
        const spot={x:x*WIDTH/8,y:y*HEIGHT/6},margin=clearance(spot);
        if(margin>space){best=spot;space=margin;}
      }
    }
    occupants.delete("boss");return best;
  }
  addPlayer(person){
    const spawn=this.spawnFor(person.id);
    const player=this.physics.addPlayer(this.last,person.id);
    Object.assign(player,newActor(person,this.players.length,spawn,this.startMass),{targetX:spawn.x,targetY:spawn.y,protectedUntil:0});
    player.boosterItemReadyAt=player.itemReady;
    player.boosterUses=player.uses;
    this.players.push(player);return player;
  }
  begin(now){
    this.forming=false;this.start=now;this.fightEndsAt=now+this.fightMs;this.last=now;this.castAt=now+this.castMs;
    this.tactics=new JokerTactics(this,now);
    for(const shot of this.physics.combat.shots){
      const rule=this.weapons[shot.boosterId];
      if(rule?.channel && rule.damage>0)shot.bossNext=now+rule.period;
    }
    for(const p of this.players)p.guardUntil=now+4500;
  }
  nextSnowToken(previous) {
    const minDistanceSq=(WIDTH*WIDTH+HEIGHT*HEIGHT)*0.4**2;
    let best, bestClearance=-Infinity;
    for(const east of [false,true])for(const south of [false,true]){
      const insetX=.045+.045*this.rng(), insetY=.045+.045*this.rng();
      const x=WIDTH*(east?1-insetX:insetX), y=HEIGHT*(south?1-insetY:insetY);
      if((x-previous.x)**2+(y-previous.y)**2 < minDistanceSq)continue;
      let clearance=Infinity;
      for(const player of this.players){
        if(player.dead || player.abandoned)continue;
        for(const cell of this.bodies(player)){
          clearance=Math.min(clearance,Math.hypot(cell.x-x,cell.y-y)-radius(cell.mass));
        }
      }
      // Once clear of nearby players, vary the destination across eligible corners.
      const score=Math.min(clearance,Math.min(WIDTH,HEIGHT)*.22)+this.rng();
      if(score>bestClearance){bestClearance=score;best={x,y};}
    }
    return best;
  }
  spawnRuby(previous) {
    if(previous && this.eventKey==="winter")return this.nextSnowToken(previous);
    const coordinate=(size,last)=>{
      if(last==null)return size*(.1+.8*this.rng());
      return size*((last<size/2?.74:.08)+.18*this.rng());
    };
    return {x:coordinate(WIDTH,previous?.x),y:coordinate(HEIGHT,previous?.y)};
  }
  collectRuby(p,now) {
    const ruby=this.ruby, count=p.fieldGems||0;
    if(this.end || p.abandoned || p.bot || p.dead || count>=3 || p.effects.lock>now)return;
    if(!this.bodies(p).some(cell=>within(cell,ruby,radius(cell.mass)+13)))return;
    // Unsettled loot belongs to this visit. Leaving drops the actor and its loot.
    p.fieldGems=count+1;
    this.ruby=this.spawnRuby(ruby);
  }
  collectElixirs(p,now){
    for(let i=0;i<this.elixirs.length;i++){
      const e=this.elixirs[i];
      if(e.returnsAt && e.returnsAt<=now)this.elixirs[i]=this.pickup(i,ELIXIR.count);
      else if(!e.returnsAt && this.bodies(p).some(body=>within(body,e,radius(body.mass)+13))){
        collect(p,now); e.returnsAt=now+ELIXIR.respawn;
      }
    }
  }
  aim(p,x,y,now=this.last,keepDirection=false) {
    if(!Number.isFinite(x)||!Number.isFinite(y))return;
    this.physics.handleInput(p.id,{type:"move",x,y,keepDirection,spawnSerial:p.life},now);
    p.aimX=p.targetX;p.aimY=p.targetY;
  }
  prepareUse(p,id,now,x=p.aimX,y=p.aimY,temporary=false){
    const arena=this.physics, item=abilities.itemFor(id, arena.boosters), rule=this.weapons[id];
    if(!item||this.end||(!this.forming && now>=this.fightEndsAt)||p.abandoned||p.dead||p.respawnAt>now||p.itemReady[id]>now)
      throw new BoosterError("Сейчас этот бустер применить нельзя.",409);
    const message={boosterId:id,spawnSerial:p.spawnSerial,aimX:x,aimY:y};
    let apply;
    if(id==="pet_carrot"){
      if(arena.massCapacity(p)<=0)throw new BoosterError("Достигнут предел массы.",409);
      apply=()=>abilities.pets.gainMassEvenly(arena,p,500,now);
    }else if(item.pet){
      apply=arena.combat.prepare(p,item,message,now);
    }else{
      apply=arena.prepareBooster(p.id,message,now,{accessory:temporary, limitInventoryUses:false});
    }
    return ()=>{
      const first=arena.combat.shots.length,power=strength(p,now);
      apply();
      if(item.pet || id==="pet_carrot")p.itemReady[id]=now+item.cooldownMs;
      if(rule?.damage>0 && power>1)p.stacks=power-1;
      if(rule?.aura && rule.damage>0){p.icePower=power;p.iceContacts=new Set();}
      for(let i=first;i<arena.combat.shots.length;i++){
        const shot=arena.combat.shots[i];
        shot.damage=(rule?.damage||0)*power;
        if(rule?.channel && rule.damage>0){shot.bossNext=now+rule.period;shot.bossPower=power;}
      }
    };
  }
  shoot(p,id,now,x=p.aimX,y=p.aimY,temporary=false){
    try{this.prepareUse(p,id,now,x,y,temporary)();return true;}
    catch(error){if(error instanceof BoosterError)return false;throw error;}
  }
  cast(now) {
    this.castNumber++;this.castAt+=this.castMs;
    for(const p of this.players){
      if(p.abandoned||p.respawnAt>now||p.shield==="clan_shield"&&p.shieldUntil>now)continue;
      deal(this.physics,p,now,NEGATIVES);
    }
  }
  step(now) {
    if(this.end)return;
    if (!this.forming && now >= this.fightEndsAt) {
      this.end=this.fightEndsAt;
      this.timedOut=this.hp>0;
      return;
    }
    // Resume at the current wall clock after a long pause. Replaying an outage
    // in full blocks every other room in this process. Deadlines use absolute time.
    this.last=Math.max(this.last,now-6*RULES.TICK_MS);
    // Ordinary combat, feed and collisions advance a full physics tick per
    // call. Keep a fractional remainder until the next host turn.
    while(this.last+RULES.TICK_MS<=now && !this.end){
      const next=this.last+RULES.TICK_MS;
      this.advance(next,RULES.TICK_MS/1000);this.last=next;
    }
  }
  advance(now,dt) {
    const arena=this.physics;
    arena.tick++;arena.combatEvents=[];arena.audioEvents=[];arena.progressEvents=[];
    arena.moveFeed(now);
    if(!this.forming){
      if(now>=this.castAt)this.cast(now);
      this.tactics.step(now,dt);
    }
    for(const p of this.players){
      if(p.abandoned||p.respawnAt>now)continue;
      if(p.stacks>ELIXIR.max && p.boostUntil<=now)p.stacks=ELIXIR.max;
      if(p.turbo)abilities.turbo.update(p,now);
      abilities.pets.tick(arena,p,now);
      passives.tick(arena,p,now);
      arena.boosterEffects.tick(p,now);
    }
    arena.combat.update(now);
    for(const p of this.players){
      if(p.abandoned||p.respawnAt>now)continue;
      if(p.respawnAt){
        const safe=this.spawnFor(p.id);
        Object.assign(p,safe);p.mass=this.startMass;p.radius=radius(p.mass);p.protectedUntil=p.guardUntil=now+4500;p.dead=false;
        p.aimX=p.x;p.aimY=p.y;delete p.respawnAt;passives.start(arena,p,now);
      }
      const b=this.tactics.parts.reduce((a,t)=>dist(p,t)<dist(p,a)?t:a);
      let ax=p.aimX,ay=p.aimY;
      if(p.bot&&!this.forming){
        const angle=p.botChoice*2.4,range=massForBoss(this.hp)*b.share*1.32<p.mass?0:this.tactics.radius(b)+32;
        ax=b.x+Math.cos(angle)*range;ay=b.y+Math.sin(angle)*range;
        if(dist(p,b)-this.tactics.radius(b)<480){this.aim(p,b.x,b.y);this.shoot(p,p.botChoice%2?'rocket':'fire',now,p.aimX,p.aimY,true)}
      }
      if(p.effects.ice_shield>now)require("../../arena/event-specials").iceAura(arena,p,now);
      p.shield=Object.keys(p.effects).find(id=>p.effects[id]>now&&BOOSTERS.get(id)?.kind==="shield");
      p.shieldUntil=p.effects[p.shield]||0;
      if(p.bot&&!this.forming){p.stopped=false;p.lastMoveAt=now;}
      if(p.bot&&!this.forming){p.targetX=ax;p.targetY=ay;}
      arena.decayMass(p,now);
      arena.moveActivePlayer(p,now,dt*1000/RULES.TICK_MS);
      this.collectElixirs(p,now);
      this.collectRuby(p,now);
      this.collectFood(p,now);
      if(this.forming)continue;
      this.tickPowers(p,now);
      for(const cell of [...this.bodies(p)]){
        if(!this.hp || !eligible(p,now))break;
        const current=this.bodies(p).find(b=>parts.bodyId(p,b)===parts.bodyId(p,cell));if(!current)continue;
        for(const boss of this.tactics.parts){
          if(!(p.effects.lock>now)&&this.tactics.bite(boss,p,current))break;
          if(this.tactics.canEat(boss,current)){
            this.tactics.eat(p,now,current);break;
          }
        }
      }
    }
    if(this.hp)this.resolvePlayerBites(now);
    if(this.forming)return;
    this.burns=this.burns.filter(t=>{
      if(t.owner.abandoned)return false;
      if(now>=t.next){damage(this,t.owner,t.damage);t.next+=t.period;t.remaining--;}
      return t.remaining>0;
    });
    if(!this.hp)this.end=now;
  }
  bodies(p){return parts.bodies(p);}
  loseCell(p,cell,now){
    if(p.parts){p.parts=p.parts.filter(b=>b!==cell);parts.sync(p);return;}
    p.respawnAt=now+3500;p.guardUntil=p.respawnAt+4500;
    p.mass=2;p.dead=true;p.lifeId=randomUUID();p.damageTicks=[];p.nextCakeAt=p.nextEasterAt=Infinity;p.effects={};p.shieldUntil=0;p.life++;p.spawnSerial=p.life;
    delete p.growthAt;
    if(p.turbo)p.turbo.active=false;
  }
  resolvePlayerBites(now){
    const cells=this.players.filter(p=>eligible(p,now)).flatMap(p=>this.bodies(p).map(cell=>({
      id:p.id,p,bodyId:parts.bodyId(p,cell),x:cell.x,y:cell.y,mass:cell.mass,radius:radius(cell.mass),effects:p.effects
    }))).sort((a,b)=>b.mass-a.mass||a.id.localeCompare(b.id)||String(a.bodyId).localeCompare(String(b.bodyId)));
    if(!cells.length||cells[0].radius<=cells[cells.length-1].radius*RULES.ABSORB_SIZE_RATIO)return;
    const live=row=>this.bodies(row.p).find(c=>parts.bodyId(row.p,c)===row.bodyId);
    // Both geometry and priority belong to the initial collision snapshot.
    // queryMany returns original ordinals, including when several eaters overlap.
    const index = cells.length >= 48 ? new CircleIndex(cells, 256, true) : null;
    const candidates = [];
    const consumed=new Set();
    for(let i=0;i<cells.length;i++){
      const eater=cells[i];if(consumed.has(eater))continue;
      const victims=index?index.queryMany([eater],i+1,candidates):cells;
      for(let j=index?0:i+1;j<victims.length;j++){
        const victim=victims[j];
        if(consumed.has(victim)||!canAbsorb(eater,victim,now))continue;
        consumed.add(victim);
        this.gainMass(eater.p,absorptionGain(victim.mass,this.physics.physics),live(eater));
        this.loseCell(victim.p,live(victim),now);
      }
    }
  }
  split(p,now,sequence=p.splitSequence+1){
    if(this.end||p.abandoned||p.respawnAt>now)return false;
    p.targetX=p.aimX;p.targetY=p.aimY;
    return this.physics.splitPlayer(p,{spawnSerial:p.life,sequence},now);
  }
  feed(p,now,sequence){
    if(this.end||p.abandoned||p.respawnAt>now)return false;
    return this.physics.feedPlayer(p,{x:p.aimX,y:p.aimY,spawnSerial:p.life,sequence},now);
  }
  gainMass(p,amount,cell){return parts.gain(p,amount,MASS_CAP,cell);}
  impact(shot,b,now,p){
    const rule=this.weapons[shot.boosterId];
    if (shot.boosterId==="snowball") {
      const combat=this.physics.combat;
      combat.applyFreeze(combat.bossTarget,shot.effectBooster || this.physics.boosters.get("snowball"),now);
    }
    if (shot.boosterId==="stone" || shot.boosterId==="web") {
      const combat=this.physics.combat, effects=combat.bossTarget.effects, id=shot.boosterId;
      effects[id]=Math.max(effects[id] || 0,now+rule.durationMs);
      if (id==="web") {combat.pulls.delete(combat.bossTarget.id);combat.completedPulls.delete(combat.bossTarget.id);}
    }
    if(rule.ticks){
      this.burns.push({boosterId:shot.boosterId,owner:p,damage:shot.damage,next:now+rule.period,period:rule.period,remaining:rule.ticks});
      return;
    }
    damage(this,p,shot.damage);
    if(rule.pullOwner)this.physics.combat.pullToPoint(shot,b.x,b.y,now);
  }
  tickPowers(p,now){

    if(this.weapons.ice_shield.damage>0 && p.shield==="ice_shield" && p.shieldUntil>now){
      p.iceContacts??=new Set();
      const nearby=new Set();
      for(const part of this.tactics.parts){
        if(!this.bodies(p).some(cell=>dist(cell,part)<=radius(cell.mass)+this.tactics.radius(part)+45))continue;
        nearby.add(part.id);
        if(!p.iceContacts.has(part.id)){
          damage(this,p,this.weapons.ice_shield.damage*(p.icePower||1));
        }
      }
      p.iceContacts=nearby;
    }
  }
  advanceBossChannel(p,channel,now){
      const id=channel.boosterId,rule=this.weapons[id];
      if(this.forming || !this.hp || now<channel.bossNext)return;
      const step=rule.period;
      channel.bossNext+=step;
      const origin=this.physics.bodyById(p,channel.sourcePartId)||p;
      const dx=id==="laser"?channel.dx:p.aimX-origin.x,dy=id==="laser"?channel.dy:p.aimY-origin.y,n=Math.hypot(dx,dy)||1,bodyRadius=radius(origin.mass);
      for(const part of this.tactics.parts){
        const r=this.tactics.radius(part);
        if(id==="laser"){
          const reach=bodyRadius+this.physics.boosters.get(id).reach;
          const t=limit(((part.x-origin.x)*dx+(part.y-origin.y)*dy)/n,bodyRadius,reach);
          if(Math.hypot(origin.x+t*dx/n-part.x,origin.y+t*dy/n-part.y)>r+5)continue;
          channel.drainDistance=Math.max(channel.drainDistance||0,Math.max(1,t-bodyRadius));
        }else{
          if(dist(origin,part)>bodyRadius+r+120)continue;
        }
        damage(this,p,rule.damage*channel.bossPower);
      }
  }
  ranking(){return this.players.filter(p=>!p.bot&&!p.abandoned).sort((a,b)=>b.damage-a.damage||a.id.localeCompare(b.id));}
  looseFoodOrder() {
    // Same order as view(). Keep these identities on the server for one broadcast.
    return this.food.slice(ETHER_COUNT).concat(this.physics.ether);
  }
  view(now){
    const available=Buffer.alloc(Math.ceil(ETHER_COUNT/8));
    for(let i=0;i<ETHER_COUNT;i++)if(this.food[i].returnsAt<=now)available[i>>3]|=1<<(i%8);
    const count=this.players.reduce((total,p)=>total+Number(!p.bot&&!p.abandoned),0);
    return {id:this.id,forming:!!this.forming,deadline:this.deadline,fightEndsAt:this.forming?null:this.fightEndsAt,count,hp:this.hp,maxHp:this.maxHp,boss:{x:this.boss.x,y:this.boss.y},...this.tactics.view(now),castAt:this.castAt,castNumber:this.castNumber,end:this.end,
      ...(this.physics.physics.minSplitMass === RULES.MIN_SPLIT_MASS ? {} : {minSplitMass:this.physics.physics.minSplitMass}),
      ...(this.physics.physics.feedCooldownMs === RULES.FEED_COOLDOWN_MS ? {} : {feedCooldownMs:this.physics.physics.feedCooldownMs}),
      width:WIDTH,height:HEIGHT,players:this.players.filter(p=>!p.abandoned).map(p=>({id:p.id,name:p.name,level:p.level||1,clanPrefix:p.clanPrefix||"",title:p.title||null,skinId:p.skinId,portrait:p.portrait,account:{vip:p.vipUntil>now,premium:p.premiumUntil>now},bot:!!p.bot,x:p.x,y:p.y,
        parts:this.bodies(p).map(c=>({x:c.x,y:c.y,mass:c.mass,id:parts.bodyId(p,c),radius:radius(c.mass)})),feedSequence:p.feedSequence||0,splitSequence:p.splitSequence||0,mass:Math.round(p.mass),damage:p.damage,life:p.life,spawnSerial:p.spawnSerial,outfit:p.outfit,respawnAt:p.respawnAt||0,guardUntil:p.guardUntil||0,stacks:p.stacks,
        stackLimit:elixirLimit(p,now),shield:p.shieldUntil>now?p.shield:null,
        fieldGems:p.fieldGems||0,negativeUntil:Object.fromEntries(NEGATIVES.filter(id=>p.effects[id]>now).map(id=>[id,p.effects[id]])),
        vortex:p.effects.vortex>now,effects:[...new Set([...Object.keys(p.effects).filter(k=>p.effects[k]>now),...Object.keys(p.instantEffects||{}).filter(k=>p.instantEffects[k]>now),...(p.turbo?.active?["turbo"]:[])])]})),
      shots:this.physics.combat.snapshot().map(s=>({...s,kind:s.boosterId,icon:abilities.itemFor(s.boosterId)?.icon})),ruby:{x:this.ruby.x,y:this.ruby.y},elixirs:this.elixirs.filter(v=>!v.returnsAt),etherMask:available.toString("base64"),food:[...this.food.slice(ETHER_COUNT),...this.physics.ether.map(({x,y,radius,color,value,artValue})=>({x,y,radius,color,value,artValue}))]};
  }
}
module.exports={JokerBattle,WIDTH,HEIGHT,HP,MASS_CAP,ELIXIR,SHOTS,NEGATIVES,massForBoss,radius,collect,strength};
