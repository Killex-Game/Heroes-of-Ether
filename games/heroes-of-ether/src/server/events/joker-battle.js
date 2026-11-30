"use strict";
const { randomUUID } = require("node:crypto");
const { JokerTactics,eligible }=require("./joker-tactics");

const sandbox = require("../arena/arena-names").groups.find(group=>group.id==="sandbox").world;
const WIDTH = Math.round(sandbox.width*33/34), HEIGHT = Math.round(sandbox.height*33/34), HP = 384000, MASS_CAP = 10000;
const ELIXIR = Object.freeze({ count: 8, max: 5, respawn: 8000 });
const { ETHER_TYPES, ETHER_COLORS, canAbsorb, absorptionGain, RULES } = require("../arena/arena-simulation");
const ETHER_COLS = 24, ETHER_ROWS = 20, ETHER_COUNT = ETHER_COLS * ETHER_ROWS;
const { BOOSTERS, BoosterError } = require("../boosters/booster-catalog");
const SHOTS = require("./joker-weapons");
const abilities = require("./joker-abilities");
const NEGATIVES = Object.freeze({ freeze: 10000, poison: 10000, stone: 5000, web: 3500, lock: 7000 });
const limit = (x,min,max) => Math.min(max,Math.max(min,x));
const dist = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
const massForBoss = health => Math.min(20000,Math.max(0,health)/3);
const parts = require("./joker-player-parts");
const {radius} = parts;
const {launchDirection,launchOffset}=require("../arena/projectile-combat");
const strength = p => Math.max(1,p.stacks);
function collect(p) {
  if(p.stacks>=ELIXIR.max)return false;
  p.stacks++;
  return true;
}
function damage(battle,p,amount) {
  const taken = Math.min(battle.hp,Math.max(0,Math.round(amount)));
  battle.hp -= taken;
  p.damage += taken;
}
function newActor(person,index,{x,y}) {
  return {...person,x,y,aimX:x,aimY:y,mass:1400,damage:0,stacks:0,ready:0,
    radius:radius(1400),mainPartId:person.id+"-main",mergeAt:0,mergeVersion:0,splitSequence:0,feedSequence:0,feedReadyAt:0,
    effects:{},itemReady:{},uses:{},nextContact:0,botChoice:index,abandoned:false,life:1,spawnSerial:1};
}
class JokerBattle {
  constructor(people,start,rng=Math.random) {
    this.id=randomUUID(); this.rng=rng; this.start=start; this.last=start;
    this.width=WIDTH;this.height=HEIGHT;
    this.physics=new parts.JokerPhysics({width:WIDTH,height:HEIGHT},rng);
    this.hp=HP; this.boss={x:WIDTH/2,y:HEIGHT/2}; this.castAt=start+30000;this.castNumber=0;
    this.players=[];
    this.shots=[];this.burns=[];this.end=0;this.sequence=0;
    this.tactics=new JokerTactics(this,start);
    for(const person of people)this.addPlayer(person);
    this.elixirs=Array.from({length:ELIXIR.count},(_,i)=>this.pickup(i,ELIXIR.count));
    this.food=Array.from({length:ETHER_COUNT},(_,i)=>this.naturalPickup(i));
    this.etherMap=JSON.stringify({etherMap:this.food.map(({x,y,radius,value,color})=>({x,y,radius,value,color}))});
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
  collectFood(p,now){
    if(p.effects.lock>now)return;
    const cells=this.bodies(p),picked=new Map();
    let natural=0;
    for(const cell of cells){
      const r=radius(cell.mass),reach=r+9;
      const xmin=Math.max(0,Math.floor((cell.x-reach)*ETHER_COLS/WIDTH)),xmax=Math.min(ETHER_COLS-1,Math.floor((cell.x+reach)*ETHER_COLS/WIDTH));
      const ymin=Math.max(0,Math.floor((cell.y-reach)*ETHER_ROWS/HEIGHT)),ymax=Math.min(ETHER_ROWS-1,Math.floor((cell.y+reach)*ETHER_ROWS/HEIGHT));
      for(let y=ymin;y<=ymax;y++)for(let x=xmin;x<=xmax;x++){
        const f=this.food[y*ETHER_COLS+x];
        if(!f || f.returnsAt>now || picked.has(f) || dist(cell,f)>=r+f.radius)continue;
        picked.set(f,cell);natural+=f.value;
      }
      for(let i=ETHER_COUNT;i<this.food.length;i++){
        const f=this.food[i];if(!picked.has(f)&&dist(cell,f)<r+7)picked.set(f,cell);
      }
    }
    for(let i=this.physics.ether.length-1;i>=0;i--){
      const orb=this.physics.ether[i];
      if(orb.sourceId===p.id&&now<orb.sourcePickupAt)continue;
      const cell=cells.find(c=>dist(c,orb)<radius(c.mass)+orb.radius);
      if(cell){this.gainMass(p,orb.value,cell);this.physics.ether.splice(i,1);}
    }
    if(natural && !p.bot && this.creditNatural && !this.creditNatural(p,natural))return;
    for(const [f,cell] of picked){
      this.gainMass(p,f.amount||f.value,cell);
      if(f.amount){this.food.splice(this.food.indexOf(f),1);}else f.returnsAt=now+(this.forming?3000:6000);
    }
  }
  spawnFor(id){
    const occupants=this.physics.players;
    occupants.clear();
    for(const player of this.players)if(player.id!==id&&!player.abandoned&&!player.respawnAt)occupants.set(player.id,player);
    const bossParts=this.tactics.parts.map(part=>({x:part.x,y:part.y,radius:this.tactics.radius(part)}));
    occupants.set("boss",{id:"boss",parts:bossParts});
    const radiusAtSpawn=radius(1400);
    const clearance=point=>Math.min(...[...occupants.values()].flatMap(p=>this.bodies(p).map(c=>dist(c,point)-radiusAtSpawn-c.radius)));
    let best=this.physics.chooseSpawn(id,1400),space=clearance(best);
    if(space<RULES.SPAWN_MARGIN){
      for(let y=1;y<=5;y++)for(let x=1;x<=7;x++){
        const spot={x:x*WIDTH/8,y:y*HEIGHT/6},margin=clearance(spot);
        if(margin>space){best=spot;space=margin;}
      }
    }
    occupants.clear();return best;
  }
  addPlayer(person){
    const player=newActor(person,this.players.length,this.spawnFor(person.id));
    this.players.push(player);return player;
  }
  begin(now){
    this.forming=false;this.start=now;this.last=now;this.castAt=now+30000;
    this.tactics=new JokerTactics(this,now);
    for(const p of this.players)p.guardUntil=now+4500;
  }
  collectElixirs(p,now){
    for(let i=0;i<this.elixirs.length;i++){
      const e=this.elixirs[i];
      if(e.returnsAt && e.returnsAt<=now)this.elixirs[i]=this.pickup(i,ELIXIR.count);
      else if(!e.returnsAt && this.bodies(p).some(body=>dist(body,e)<radius(body.mass)+13)){
        collect(p); e.returnsAt=now+ELIXIR.respawn;
      }
    }
  }
  aim(p,x,y) {
    if(Number.isFinite(x)&&Number.isFinite(y)){p.aimX=limit(x,0,WIDTH);p.aimY=limit(y,0,HEIGHT);}
  }
  canUse(p,id,now,x=p.aimX,y=p.aimY) {
    const item=abilities.itemFor(id), shot=SHOTS[id];
    if(!item || this.forming || this.end || p.abandoned || p.respawnAt>now || p.itemReady[id]>now || (p.bot && p.ready>now))return false;
    if(item.kind==="mass")return p.mass<MASS_CAP;
    if(id==="sponge")return !!p.parts;
    if(item.kind==="shield")return !(p.shieldUntil>now);
    if(item.kind==="speed")return !(p.effects.speed>now);
    if(id==="easter_egg")return !(p.effects.easter_egg>now);
    if(!shot && !["nut","cake","rose"].includes(id))return false;
    if(id==="vortex")return true;
    try{launchDirection(p,item,x,y,this.bodies(p));return true;}catch(e){if(e instanceof BoosterError)return false;throw e;}
  }
  shoot(p,id,now,x=p.aimX,y=p.aimY,temporary=false) {
    if(!this.canUse(p,id,now,x,y))return false;
    const item=abilities.itemFor(id),s=SHOTS[id],multiplier=strength(p);
    p.itemReady[id]=now+(s?.cooldown??item.cooldownMs);
    if(p.bot)p.ready=p.itemReady[id];
    if(!temporary)p.uses[id]=(p.uses[id]||0)+1;
    if(s?.damage>0 && multiplier>1)p.stacks--;
    if(item.kind==="mass"){this.gainMass(p,item.amount);return true;}
    if(id==="sponge"){delete p.parts;return true;}

    if(item.kind==="speed"){p.effects.speed=now+item.durationMs;return true;}
    if(id==="easter_egg"){p.effects[id]=now+item.durationMs;p.growthAt=now+item.tickMs;return true;}
    if(item.kind==="shield"){
      p.shield=id;p.shieldUntil=now+item.durationMs;p.effects[id]=p.shieldUntil;p.icePower=multiplier;p.iceContacts=new Set();return true;
    }
    const direction=id==="vortex"?{body:p,dx:0,dy:0}:launchDirection(p,item,x,y,this.bodies(p)),origin=direction.body;
    const angle=Math.atan2(direction.dy,direction.dx);
    const emit=(heading,params)=>{
      const dx=Math.cos(heading),dy=Math.sin(heading),offset=launchOffset(origin,dx,dy,this);
      this.shots.push({id:++this.sequence,kind:id,owner:p,x:origin.x+dx*offset,y:origin.y+dy*offset,dx,dy,...params});
    };
    if(["nut","cake","rose"].includes(id)){
      emit(angle,{left:item.maxDistance,speed:item.flightSpeed});return true;
    }
    if(s.channel){
      p.channels||={};p.channels[id]={until:now+item.durationMs,next:now+s.period,power:multiplier,originId:parts.bodyId(p,origin)};
      return true;
    }
    const count=s.fan||1;
    for(let i=0;i<count;i++){
      const heading=angle+(count>1?(i/(count-1)-.5)*s.spread:0);
      emit(heading,{left:s.reach??item.maxDistance??470,speed:s.speed??item.flightSpeed??400,damage:s.damage*multiplier,until:now+18000});
    }
    return true;
  }
  cast(now) {
    this.castNumber++;this.castAt+=30000;
    for(const p of this.players){
      if(p.abandoned||p.respawnAt>now||p.shield==="clan_shield"&&p.shieldUntil>now)continue;
      const options=Object.keys(NEGATIVES);
      for(let i=0;i<3;i++){
        const [effect]=options.splice(Math.floor(this.rng()*options.length),1);
        p.effects[effect]=now+NEGATIVES[effect];
      }
    }
  }
  step(now) {
    if(this.end)return;
    // Substeps preserve contact and projectile flight on a late server tick.
    while(this.last<now && !this.end){
      const next=Math.min(this.last+RULES.TICK_MS,now);
      this.advance(next,(next-this.last)/1000);this.last=next;
    }
  }
  advance(now,dt) {
    const move=(o,x,y,speed)=>{const dx=x-o.x,dy=y-o.y,n=Math.hypot(dx,dy);if(n>1){
      const shift=Math.min(speed*dt,n)/n;o.x=limit(o.x+dx*shift,12,WIDTH-12);o.y=limit(o.y+dy*shift,12,HEIGHT-12);}};
    this.physics.tick++;this.physics.moveFeed(now);
    if(this.forming){
      for(const p of this.players)if(!p.abandoned){this.movePlayer(p,p.aimX,p.aimY,1,dt,now);this.collectElixirs(p,now);this.collectFood(p,now);}
      return;
    }
    if(now>=this.castAt)this.cast(now);
    this.tactics.step(now,dt);
    for(const p of this.players){
      if(p.abandoned||p.respawnAt>now)continue;
      if(p.respawnAt){
        const safe=this.spawnFor(p.id);
        Object.assign(p,safe);p.mass=1400;p.radius=radius(p.mass);p.guardUntil=now+4500;
        p.aimX=p.x;p.aimY=p.y;delete p.respawnAt;delete p.pull;
      }
      const b=this.tactics.parts.reduce((a,t)=>dist(p,t)<dist(p,a)?t:a);
      let ax=p.aimX,ay=p.aimY;
      if(p.bot){
        const angle=p.botChoice*2.4,range=massForBoss(this.hp)*b.share*1.32<p.mass?0:this.tactics.radius(b)+32;
        ax=b.x+Math.cos(angle)*range;ay=b.y+Math.sin(angle)*range;
        if(dist(p,b)-this.tactics.radius(b)<480){this.aim(p,b.x,b.y);this.shoot(p,p.botChoice%2?'rocket':'fire',now)}
      }
      if(p.turbo)abilities.turbo.update(p,now);
      if(p.pet){
        abilities.pets.tick(this,p,now);
        if(!(p.shieldUntil>now)){
          const granted=p.pet.stats.shieldId;
          if(p.effects[granted]>now){p.shield=granted;p.shieldUntil=p.effects[granted];}
        }
      }
      const speed=(p.effects.freeze>now?BOOSTERS.get("freeze").multiplier:1)*(p.effects.speed>now?BOOSTERS.get("speed").multiplier:1)*(1+(p.turbo?.active?0.3:0)+abilities.pets.speed(p))*
        (p.shield==="golden_shield"&&p.shieldUntil>now?1+BOOSTERS.get("golden_shield").speedBonus:1)*
        (p.channels?.laser?.until>now?BOOSTERS.get("laser").speedMultiplier:1);
      this.movePlayer(p,ax,ay,speed,dt,now);
      if(p.pull?.until>now){for(const body of this.bodies(p))move(body,body.x+p.pull.dx*100,body.y+p.pull.dy*100,470);parts.sync(p);}
      if(p.effects.poison>now){const cells=this.bodies(p);for(const b of cells)b.mass=Math.max(2,b.mass-12*dt/cells.length);parts.sync(p);}
      if(p.growthAt<=now && (p.effects.easter_egg>=now||p.effects.cake>=now)){
        const egg=p.effects.easter_egg>=now;
        this.gainMass(p,egg?50:Math.max(1,Math.floor(p.mass*.01)));
        p.growthAt+=egg?2000:1000;
      }
      this.collectElixirs(p,now);
      this.collectFood(p,now);
      this.tickPowers(p,now);
      for(const cell of [...this.bodies(p)]){
        if(!this.hp || !eligible(p,now))break;
        const current=this.bodies(p).find(b=>parts.bodyId(p,b)===parts.bodyId(p,cell));if(!current)continue;
        for(const boss of this.tactics.parts){
          if(!(p.effects.lock>now)&&this.tactics.bite(boss,p,current))break;
          if(!(boss.lockUntil>now)&&this.tactics.canEat(boss,current)){
            this.tactics.eat(p,now,current);break;
          }
        }
      }
    }
    if(this.hp)this.resolvePlayerBites(now);
    this.shots=this.shots.filter(s=>this.advanceShot(s,dt,now));
    this.burns=this.burns.filter(t=>{
      if(t.owner.abandoned)return false;
      if(now>=t.next){damage(this,t.owner,t.damage);t.next+=t.period;t.remaining--;}
      return t.remaining>0;
    });
    if(!this.hp)this.end=now;
  }
  advanceShot(s,dt,now){
    if(!this.hp || s.owner.abandoned)return false;
    let remaining=Math.min(dt*s.speed,s.left);
    // Check each side of a wall rebound independently for contacts.
    do{
      const wallX=s.dx>0?(WIDTH-s.x)/s.dx:s.dx<0?-s.x/s.dx:Infinity;
      const wallY=s.dy>0?(HEIGHT-s.y)/s.dy:s.dy<0?-s.y/s.dy:Infinity;
      const len=Math.max(0,Math.min(remaining,wallX,wallY));
      if(["nut","rose","cake"].includes(s.kind)){
        s.x+=len*s.dx;s.y+=len*s.dy;s.left-=len;
        const target=this.players.find(p=>p!==s.owner && !p.abandoned && !(p.respawnAt>now) && this.bodies(p).some(cell=>dist(cell,s)<radius(cell.mass)+8));
        if(s.kind!=="nut"&&target){
          if(s.kind==="rose"){delete target.effects.easter_egg;delete target.effects.cake;}
          else{delete target.effects.rose;target.growthAt=now+1000;}
          target.effects[s.kind]=now+BOOSTERS.get(s.kind).durationMs;return false;
        }
        if(s.kind==="nut"&&s.left<=0)for(let i=0;i<10;i++){
          const a=i*2*Math.PI/10;
          this.food.push({x:limit(s.x+36*Math.cos(a),12,WIDTH-12),y:limit(s.y+36*Math.sin(a),12,HEIGHT-12),amount:25});
        }
      }else{
      const hit=this.tactics.parts.find(b=>{
        const projection=limit((b.x-s.x)*s.dx+(b.y-s.y)*s.dy,0,len);
        return Math.hypot(b.x-s.x-s.dx*projection,b.y-s.y-s.dy*projection)<=this.tactics.radius(b)+8;
      });
      if(hit){
        this.impact(s,hit,now);return false;
      }
      s.left-=len;s.x+=len*s.dx;s.y+=len*s.dy;
      }
      s.x=limit(s.x,0,WIDTH);s.y=limit(s.y,0,HEIGHT);
      if(wallX<=len+1e-8)s.dx*=-1;
      if(wallY<=len+1e-8)s.dy*=-1;
      remaining-=len;
    }while(remaining>1e-7);
    return s.left>1e-7 || (!!SHOTS[s.kind]?.trap && now<s.until);
  }
  bodies(p){return parts.bodies(p);}
  loseCell(p,cell,now){
    if(p.parts){p.parts=p.parts.filter(b=>b!==cell);parts.sync(p);return;}
    p.respawnAt=now+3500;p.guardUntil=p.respawnAt+4500;
    p.mass=2;p.effects={};p.shieldUntil=0;p.channels={};p.life++;p.spawnSerial=p.life;p.pull=null;
    delete p.growthAt;
    if(p.turbo)p.turbo.active=false;
  }
  resolvePlayerBites(now){
    const cells=this.players.filter(p=>eligible(p,now)).flatMap(p=>this.bodies(p).map(cell=>({
      id:p.id,p,bodyId:parts.bodyId(p,cell),x:cell.x,y:cell.y,mass:cell.mass,radius:radius(cell.mass),effects:p.effects
    }))).sort((a,b)=>b.mass-a.mass||a.id.localeCompare(b.id)||String(a.bodyId).localeCompare(String(b.bodyId)));
    if(!cells.length||cells[0].radius<=cells[cells.length-1].radius*RULES.ABSORB_SIZE_RATIO)return;
    const live=row=>this.bodies(row.p).find(c=>parts.bodyId(row.p,c)===row.bodyId);
    const consumed=new Set();
    for(let i=0;i<cells.length;i++){
      const eater=cells[i];if(consumed.has(eater))continue;
      for(let j=i+1;j<cells.length;j++){
        const victim=cells[j];
        if(consumed.has(victim)||!canAbsorb(eater,victim,now))continue;
        consumed.add(victim);
        this.gainMass(eater.p,absorptionGain(victim.mass),live(eater));
        this.loseCell(victim.p,live(victim),now);
      }
    }
  }
  movePlayer(p,x,y,multiplier,dt,now){
    p.targetX=x;p.targetY=y;
    this.physics.moveParts(p,now,multiplier*dt*1000/RULES.TICK_MS);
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
  hasEffect(p,kind,now){return kind==="shield" && p.shieldUntil>now;}
  impact(shot,b,now){
    const rule=SHOTS[shot.kind], p=shot.owner;
    if(rule.ticks){
      this.burns.push({owner:p,damage:shot.damage,next:now+rule.period,period:rule.period,remaining:rule.ticks});
      return;
    }
    damage(this,p,shot.damage);
    if(rule.slow || rule.trick)b.slowUntil=now+(rule.slow||2000);
    if(rule.root || rule.trick)b.rootUntil=now+(rule.root||600);
    if(rule.lock || rule.trick)b.lockUntil=now+(rule.lock||2400);
    if(rule.pull || rule.push){
      const direction=rule.push||-rule.pull, r=this.tactics.radius(b);
      b.x=limit(b.x+shot.dx*direction,r,WIDTH-r);b.y=limit(b.y+shot.dy*direction,r,HEIGHT-r);
    }
    if(rule.pullOwner)p.pull={dx:shot.dx,dy:shot.dy,until:now+600};
  }
  tickPowers(p,now){

    if(p.shield==="ice_shield" && p.shieldUntil>now){
      const nearby=new Set();
      for(const part of this.tactics.parts){
        if(!this.bodies(p).some(cell=>dist(cell,part)<=radius(cell.mass)+this.tactics.radius(part)+45))continue;
        nearby.add(part.id);
        if(!p.iceContacts.has(part.id)){
          part.slowUntil=now+BOOSTERS.get("freeze").durationMs;
          damage(this,p,SHOTS.ice_shield.damage*p.icePower);
        }
      }
      p.iceContacts=nearby;
    }
    for(const [id,channel] of Object.entries(p.channels||{})){
      if(now<channel.next)continue;
      const rule=SHOTS[id],step=rule.period;
      if(channel.next>channel.until){delete p.channels[id];continue;}
      channel.next+=step;
      const origin=this.bodies(p).find(b=>parts.bodyId(p,b)===channel.originId);
      if(!origin){delete p.channels[id];continue;}
      const dx=p.aimX-origin.x,dy=p.aimY-origin.y,n=Math.hypot(dx,dy)||1,bodyRadius=radius(origin.mass);
      channel.drainDistance=0;
      for(const part of this.tactics.parts){
        const r=this.tactics.radius(part);
        if(id==="laser"){
          const reach=bodyRadius+BOOSTERS.get(id).reach;
          const t=limit(((part.x-origin.x)*dx+(part.y-origin.y)*dy)/n,bodyRadius,reach);
          if(Math.hypot(origin.x+t*dx/n-part.x,origin.y+t*dy/n-part.y)>r+5)continue;
          part.slowUntil=Math.max(part.slowUntil||0,now+step);
          this.gainMass(p,Math.min(this.hp,rule.damage*channel.power),origin);
          channel.drainDistance=Math.max(channel.drainDistance,Math.max(1,t-bodyRadius));
        }else{
          if(dist(origin,part)>bodyRadius+r+120)continue;
          this.tactics.move(part,p.x,p.y,100,step/1000);
        }
        damage(this,p,rule.damage*channel.power);
      }
    }
  }
  laserView(p,now){
    const beam=p.channels?.laser;if(!beam||beam.until<=now)return null;
    const body=this.bodies(p).find(b=>parts.bodyId(p,b)===beam.originId);if(!body)return null;
    const a=Math.atan2(p.aimY-body.y,p.aimX-body.x),dx=Math.cos(a),dy=Math.sin(a),r=radius(body.mass);
    return {boosterId:"laser",x:body.x+r*dx,y:body.y+r*dy,dx,dy,beamLength:BOOSTERS.get("laser").reach,drainDistance:beam.drainDistance||0};
  }
  ranking(){return this.players.filter(p=>!p.bot&&!p.abandoned).sort((a,b)=>b.damage-a.damage||a.id.localeCompare(b.id));}
  view(now){
    const available=Buffer.alloc(Math.ceil(ETHER_COUNT/8));
    for(let i=0;i<ETHER_COUNT;i++)if(this.food[i].returnsAt<=now)available[i>>3]|=1<<(i%8);
    return {id:this.id,forming:!!this.forming,deadline:this.deadline,count:this.ranking().length,hp:this.hp,boss:{x:this.boss.x,y:this.boss.y},...this.tactics.view(now),castAt:this.castAt,castNumber:this.castNumber,end:this.end,
      width:WIDTH,height:HEIGHT,players:this.players.filter(p=>!p.abandoned).map(p=>({id:p.id,name:p.name,level:p.level||1,clanPrefix:p.clanPrefix||"",title:p.title||null,skinId:p.skinId,portrait:p.portrait,account:{vip:p.vipUntil>now,premium:p.premiumUntil>now},bot:!!p.bot,x:p.x,y:p.y,
        parts:this.bodies(p).map(c=>({x:c.x,y:c.y,mass:c.mass,id:parts.bodyId(p,c),radius:radius(c.mass)})),feedSequence:p.feedSequence||0,splitSequence:p.splitSequence||0,mass:Math.round(p.mass),damage:p.damage,life:p.life,respawnAt:p.respawnAt||0,guardUntil:p.guardUntil||0,stacks:p.stacks,
        shield:p.shieldUntil>now?p.shield:null,beam:this.laserView(p,now),
        vortex:p.channels?.vortex?.until>now,effects:Object.keys(p.effects).filter(k=>p.effects[k]>now)})),
      shots:this.shots.map(({id,kind,x,y,dx,dy,left})=>({id,kind,x,y,dx,dy,landed:left<=1e-7&&!!SHOTS[kind]?.trap,icon:abilities.itemFor(kind)?.icon})),elixirs:this.elixirs.filter(v=>!v.returnsAt),etherMask:available.toString("base64"),food:[...this.food.slice(ETHER_COUNT),...this.physics.ether.map(({x,y,radius,color,value})=>({x,y,radius,color,value}))]};
  }
}
module.exports={JokerBattle,WIDTH,HEIGHT,HP,MASS_CAP,ELIXIR,SHOTS,NEGATIVES,massForBoss,radius,collect,strength};
