"use strict";
const {radiusForMass,canAbsorbSize,absorptionDistance}=require("../../arena/arena-simulation");
const {RADIAL_LASER_COUNT}=require("./joker-combat");
function envelops(a,b){return canAbsorbSize(a,b)&&distance(a,b)<absorptionDistance(a,b);}
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const closest=(items,obj)=>items.reduce((best,it)=>!best||distance(it,obj)<distance(best,obj)?it:best,null);
const direction=(a,b)=>Math.atan2(b.y-a.y,b.x-a.x);
const eligible=(p,now)=>!p.abandoned && !(p.respawnAt>now) && !(p.guardUntil>now);
class JokerTactics {
  constructor(battle,start){
    this.game=battle;this.parts=[Object.assign(battle.boss,{id:0,share:1})];this.splitCount=0;
    this.lasers=null;this.escapeRope=null;this.escapes=0;this.escapeReady=0;this.panic=false;
    this.attackAt=start+4500;this.decisionAt=start+1500;this.chaseUntil=0;this.target=null;
    this.followup=null;
    this.nextShieldAt=start+30000;this.lastShield=null;
    this.nextSplit=start+20000;this.healed=0;
  }
  shield(now) {
    const effects=this.game.physics.combat.bossTarget.effects;
    return ["clan_shield","golden_shield"].find(id=>effects[id]>now);
  }
  equipShield(now) {
    const effects=this.game.physics.combat.bossTarget.effects;
    const id=this.lastShield ? (this.lastShield==="clan_shield"?"golden_shield":"clan_shield")
      : (this.game.rng()<.5?"clan_shield":"golden_shield");
    this.lastShield=id;
    delete effects.clan_shield; delete effects.golden_shield;
    effects[id]=now+this.game.physics.boosters.get(id).durationMs;
    this.nextShieldAt=now+30000;
  }
  radius(part){return radiusForMass(Math.min(20000,this.game.hp/3)*part.share);}
  canEat(part,cell){
    return envelops({...part,radius:this.radius(part)},{...cell,radius:radiusForMass(cell.mass)});
  }
  move(p,x,y,speed,dt){
    const r=this.radius(p),d=Math.hypot(x-p.x,y-p.y),f=d?Math.min(1,speed*dt/d):0;
    p.x=clamp(p.x+(x-p.x)*f,r,this.game.width-r);p.y=clamp(p.y+(y-p.y)*f,r,this.game.height-r);
  }
  split(now,target){
    if(this.splitCount>=3 || this.parts.length!==1)return;
    const p=this.parts.reduce((a,b)=>a.share>=b.share?a:b);
    const angle=target?direction(p,target):this.game.rng()*2*Math.PI;
    p.share/=2;this.splitCount++;
    const child={id:this.splitCount,share:p.share,x:p.x,y:p.y,launch:angle,launchUntil:now+650};
    p.launch=angle+Math.PI;p.launchUntil=now+350;
    this.parts.push(child);this.mergeAt=now+10000;this.nextSplit=now+22000;
  }
  eat(p,now,cell=p){
    if(p.dead || !eligible(p,now))return;
    const before=this.game.hp;
    this.game.hp=Math.min(this.game.maxHp,before+Math.max(1,Math.floor(cell.mass)));
    this.healed+=this.game.hp-before;
    this.game.loseCell(p,cell,now);
    if(p.dead && p.stacks>0)p.stacks--;
  }
  bite(part,p,cell=p){
    const g=this.game;
    if(g.hp>60000 || p.effects.lock>g.last || !envelops({...cell,radius:radiusForMass(cell.mass)},{...part,radius:this.radius(part)}))return false;
    if(this.parts.length===1){p.damage+=g.hp;g.hp=0;return true;}
    const taken=Math.min(g.hp,Math.ceil(g.hp*part.share));
    p.damage+=taken;g.hp-=taken;
    this.parts=this.parts.filter(x=>x!==part);
    for(const other of this.parts)other.share/=1-part.share;
    g.boss=this.parts[0];return true;
  }
  escape(now,target){
    const p=this.parts[0],a=target?direction(target,p):this.game.rng()*2*Math.PI;
    // Select the farthest safe landing, also when a pursuer pins the boss at a wall.
    const r=this.radius(p);
    const candidates=[a,a+.8,a-.8,a+1.6,a-1.6, a+Math.PI].map(angle=>({
      x:clamp(p.x+Math.cos(angle)*430,r,this.game.width-r),y:clamp(p.y+Math.sin(angle)*430,r,this.game.height-r)}));
    const dest=candidates.reduce((best,v)=>(target?distance(v,target):distance(v,p))>(target?distance(best,target):distance(best,p))?v:best);
    this.escapeGoal=dest;this.escapeUntil=now+750;this.escapes++;this.escapeReady=now+2000;
    this.escapeRope={part:p,x:p.x,y:p.y};
  }
  volley(p,target,type,count,spread,now){
    const center=direction(p,target);
    for(let i=0;i<count;i++){
      const a=center+(count>1?i/(count-1)-.5:0)*spread;
      this.game.physics.combat.bossVolley(p,a,type,now);
    }
    this.attackAt=now+4100+this.game.rng()*2600;
  }
  fire(now,targets){
    const p=this.parts[Math.floor(this.game.rng()*this.parts.length)],target=closest(targets,p);
    if(!target)return;
    const d=distance(target,p);
    if(d<this.radius(p)+200 && this.game.rng()<.32){
      this.lasers={part:p,angle:this.game.rng()*Math.PI,fire:now+700,until:now+4700,fired:false};
      this.attackAt=now+6400;return;
    }
    const roll=this.game.rng();
    if(roll>=.8)this.volley(p,target,"fire",8,2*Math.PI*7/8,now);
    else if(roll<.36)this.volley(p,target,"rocket",11,1.55,now);
    else if(roll<.51 && target.offline==null && !target.dead){
      this.volley(p,closest(this.game.bodies(target),p),"awl",1,0,now);
      this.followup={at:now+650,source:p,target,life:target.life};
    }
    else if(roll<.61)this.volley(p,target,"hook",1,0,now);
    else this.volley(p,target,"hook",5,1.18,now);
  }
  projectiles(now){
    const followup=this.followup;
    if(followup && now>=followup.at){
      this.followup=null;
      const {source,target,life}=followup;
      if(this.parts.includes(source) && target.life===life && !target.dead && target.offline==null && eligible(target,now)){
        const cell=closest(this.game.bodies(target),source);
        if(cell)this.game.physics.combat.bossVolley(source,direction(source,cell),"hook",now);
      }
    }
    const volley=this.lasers;
    if(volley && (now>=volley.until || !this.parts.includes(volley.part)))this.lasers=null;
    else if(volley && !volley.fired && now>=volley.fire){
      this.game.physics.combat.radialLasers(volley.part,volley.angle,now,volley.until);
      volley.fired=true;
    }
    if(now>=this.escapeUntil)this.escapeRope=null;
  }
  step(now,dt){
    if (this.parts.length === 2 && now >= this.mergeAt) {
      const [main, child] = this.parts;
      const r = radiusForMass(Math.min(20000,this.game.hp/3));
      main.x = clamp(main.x*main.share + child.x*child.share,r,this.game.width-r);
      main.y = clamp(main.y*main.share + child.y*child.share,r,this.game.height-r);
      main.share = 1;
      this.parts = [main];
      this.game.boss = main;
    }
    const g=this.game,main=this.parts[0],targets=g.players.filter(p=>eligible(p,now)),near=closest(targets,main);
    const combat=g.physics.combat, actor=combat.bossTarget, effects=actor.effects;
    if (now>=this.nextShieldAt) this.equipShield(now);
    let pulled=false;
    if (combat.pulls.has(actor.id)) {
      combat.alive(actor.id,actor.lifeId);
      pulled=combat.movePull(actor,now);
    }
    const rooted=effects.web>now;
    if(g.hp<=20000)this.panic=true;
    if(!rooted && !pulled && this.panic && this.escapes<2 && now>=this.escapeReady)this.escape(now,near);
    if(now>=this.decisionAt){this.target=near;this.chaseUntil=near&&this.game.rng()<.58?now+3200:0;this.decisionAt=now+6800;}
    if(!rooted && !pulled && now>=this.nextSplit && this.splitCount<3){if(near && distance(main,near)<this.radius(main)+480 && g.rng()<.5)this.split(now,near);else this.nextSplit=now+5000;}
    const phase=(now-g.start)/1000;
    for(const p of this.parts){
      if (rooted || pulled) continue;
      const stoneFactor=effects.stone>now?require("./joker-weapons").stone.speedFactor:1;
      const shieldFactor=effects.golden_shield>now?1+this.game.physics.boosters.get("golden_shield").speedBonus:1;
      const freezeFactor=effects.freeze>now?combat.bossTarget.effectStrengths.freeze:1;
      const moveTime=dt*stoneFactor*shieldFactor*freezeFactor*(combat.laserSlowed.has(combat.bossTarget)?(combat.bossTarget.laserSpeedMultiplier ?? this.game.physics.boosters.get("laser").speedMultiplier):1);
      if(this.escapeGoal&&now<this.escapeUntil){this.move(p,this.escapeGoal.x+(p.id%2)*70,this.escapeGoal.y+(p.id%3)*50,610,moveTime);}
      else if(now<p.launchUntil){this.move(p,p.x+Math.cos(p.launch)*120,p.y+Math.sin(p.launch)*120,380,moveTime);}
      else if(this.target&&eligible(this.target,now)&&this.chaseUntil>now){
        this.move(p,this.target.x,this.target.y,160,moveTime);
      }else this.move(p,g.width*(.5+.27*Math.sin(phase*.083+p.id*1.3)),g.height*(.5+.25*Math.sin(phase*.119+p.id*1.4)),88,moveTime);
    }
    if (this.parts.length === 2 && this.mergeAt - now < 1800 && this.mergeAt > now) {
      // Bring the two centres together before the authoritative merge.
      const [a,b] = this.parts;
      const blend = Math.min(.5, dt * 500 / Math.max(dt * 1000, this.mergeAt - now));
      const dx = (b.x-a.x)*blend, dy = (b.y-a.y)*blend;
      a.x += dx; a.y += dy; b.x -= dx; b.y -= dy;
    }
    if(now>=this.attackAt && targets.length)this.fire(now,targets);
    this.projectiles(now);
  }
  view(now){
    const combat=this.game.physics.combat, target=combat.bossTarget;
    const active=Object.keys(target.effects).filter(id=>target.effects[id]>now);
    for (const tick of this.game.burns) {
      if (!tick.owner.abandoned && tick.remaining>0 && !active.includes(tick.boosterId)) active.push(tick.boosterId);
    }
    const pull=combat.pulls.get(target.id);
    if(pull?.kind==="hook" && pull.startedAt+pull.duration>now) active.push("hook");
    if(combat.laserSlowed.has(target)) active.push("laser");
    const l=this.lasers,rope=this.escapeRope;
    const ropes=rope && now<this.escapeUntil && this.parts.includes(rope.part) &&
      (rope.part.x!==rope.x || rope.part.y!==rope.y)
      ? [{x:rope.x,y:rope.y,tx:rope.part.x,ty:rope.part.y,until:this.escapeUntil}] : [];
    return {bossShield:this.shield(now)||null,bossControls:active.sort(),bossParts:this.parts.map(p=>({id:p.id,x:p.x,y:p.y,r:this.radius(p),mass:Math.min(20000,Math.max(0,this.game.hp)/3)*p.share})),
      rays:l?{x:l.part.x,y:l.part.y,r:this.radius(l.part),angle:l.angle,count:RADIAL_LASER_COUNT,armed:now>=l.fire,reach:this.game.physics.boosters.get("laser").reach}:null,ropes,
      splits:this.splitCount,escapes:this.escapes};
  }
}
module.exports={JokerTactics,eligible};
