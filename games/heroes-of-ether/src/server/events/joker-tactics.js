"use strict";
const {radiusForMass,canAbsorbSize,absorptionDistance}=require("../arena/arena-simulation");
function envelops(a,b){return canAbsorbSize(a,b)&&distance(a,b)<absorptionDistance(a,b);}
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const closest=(items,obj)=>items.reduce((best,it)=>!best||distance(it,obj)<distance(best,obj)?it:best,null);
const direction=(a,b)=>Math.atan2(b.y-a.y,b.x-a.x);
const eligible=(p,now)=>!p.abandoned && !(p.respawnAt>now) && !(p.guardUntil>now);
class JokerTactics {
  constructor(battle,start){
    this.game=battle;this.parts=[Object.assign(battle.boss,{id:0,share:1})];this.splitCount=0;
    this.shots=[];this.lasers=null;this.ropes=[];this.escapes=0;this.escapeReady=0;this.panic=false;
    this.attackAt=start+4500;this.decisionAt=start+1500;this.chaseUntil=0;this.target=null;
    this.nextSplit=start+20000;this.healed=0;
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
    if(this.splitCount>=3)return;
    const p=this.parts.reduce((a,b)=>a.share>=b.share?a:b);
    const angle=target?direction(p,target):this.game.rng()*2*Math.PI;
    p.share/=2;this.splitCount++;
    const child={id:this.splitCount,share:p.share,x:p.x,y:p.y,launch:angle,launchUntil:now+650};
    p.launch=angle+Math.PI;p.launchUntil=now+350;
    this.parts.push(child);this.nextSplit=now+22000;
  }
  eat(p,now,cell=p){
    if(!eligible(p,now))return;
    const before=this.game.hp;
    this.game.hp=Math.min(384000,before+Math.max(1,Math.floor(cell.mass)));
    this.healed+=this.game.hp-before;
    this.game.loseCell(p,cell,now);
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
    this.ropes.push({x:p.x,y:p.y,tx:dest.x,ty:dest.y,until:now+750});
  }
  volley(p,target,type,count,spread,now){
    const center=direction(p,target),r=this.radius(p);
    for(let i=0;i<count;i++){
      const a=center+(count>1?i/(count-1)-.5:0)*spread;
      this.shots.push({id:++this.game.sequence,type,x:p.x+Math.cos(a)*r,y:p.y+Math.sin(a)*r,
        dx:Math.cos(a),dy:Math.sin(a),source:p.id,left:type==="rocket"?680:570});
    }
    this.attackAt=now+4100+this.game.rng()*2600;
  }
  fire(now,targets){
    const p=this.parts[Math.floor(this.game.rng()*this.parts.length)],target=closest(targets,p);
    if(!target)return;
    const d=distance(target,p);
    if(d<this.radius(p)+200 && this.game.rng()<.32){
      this.lasers={part:p,angle:this.game.rng()*Math.PI,fire:now+700,until:now+1550,hit:new Set()};
      this.attackAt=now+6400;return;
    }
    const roll=this.game.rng();
    if(roll<.45)this.volley(p,target,"rocket",11,1.55,now);
    else if(roll<.76)this.volley(p,target,"hook",1,0,now);
    else this.volley(p,target,"hook",5,1.18,now);
  }
  projectiles(now,dt,targets){
    this.shots=this.shots.filter(s=>{
      const step=Math.min(s.left,(s.type==="rocket"?420:450)*dt),r=11;
      let first=null,impact=null,best=Infinity;
      for(const owner of targets)for(const player of this.game.bodies(owner)){
        const t=clamp((player.x-s.x)*s.dx+(player.y-s.y)*s.dy,0,step);
        if(t<best && Math.hypot(s.x+t*s.dx-player.x,s.y+t*s.dy-player.y)<r+radiusForMass(player.mass)){best=t;first=owner;impact=player;}
      }
      if(first){
        if(first.shieldUntil>now){
          if(first.shield==="clan_shield"){
            const source=this.parts.find(b=>b.id===s.source)||this.parts[0],a=direction(first,source);
            this.game.shots.push({id:++this.game.sequence,kind:s.type,owner:first,x:first.x,y:first.y,
              dx:Math.cos(a),dy:Math.sin(a),left:680,speed:450,damage:require("./joker-weapons")[s.type].damage});
          }
          return false;
        }
        if(s.type==="rocket"){impact.mass=Math.max(2,impact.mass*.88);require("./joker-player-parts").sync(first);}
        else {const src=this.parts.find(b=>b.id===s.source)||this.parts[0],a=direction(first,src);
          first.pull={dx:Math.cos(a),dy:Math.sin(a),until:now+400};this.ropes.push({x:src.x,y:src.y,tx:first.x,ty:first.y,until:now+400});}
        return false;
      }
      s.x+=s.dx*step;s.y+=s.dy*step;s.left-=step;
      return s.left>0 && s.x>0 && s.x<this.game.width && s.y>0 && s.y<this.game.height;
    });
    const l=this.lasers;
    if(l)l.contacts=Array(8).fill(0);
    if(l && (now>=l.until || !this.parts.includes(l.part)))this.lasers=null;
    else if(l && now>=l.fire){
      const r=this.radius(l.part);
      for(const p of targets){
        if(p.shield==="ice_shield"&&p.shieldUntil>now)continue;
        for(const cell of this.game.bodies(p)){
        const d=distance(l.part,cell),angle=direction(l.part,cell)-l.angle,delta=angle-Math.round(angle/(Math.PI/4))*(Math.PI/4);
        if(d<r+260 && Math.abs(Math.sin(delta))*d<3+radiusForMass(cell.mass)){
          const ray=(Math.round(angle/(Math.PI/4))+8)%8;
          l.contacts[ray]=Math.max(l.contacts[ray],clamp(d-r,1,260));
          if(!l.hit.has(p.id)){l.hit.add(p.id);cell.mass=Math.max(2,cell.mass*.77);require("./joker-player-parts").sync(p);}
          break;
        }
        }
      }
    }
    this.ropes=this.ropes.filter(r=>now<r.until);
  }
  step(now,dt){
    const g=this.game,main=this.parts[0],targets=g.players.filter(p=>eligible(p,now)),near=closest(targets,main);
    if(g.hp<=20000)this.panic=true;
    if(this.panic && this.escapes<2 && now>=this.escapeReady)this.escape(now,near);
    if(now>=this.decisionAt){this.target=near;this.chaseUntil=near&&this.game.rng()<.58?now+3200:0;this.decisionAt=now+6800;}
    if(now>=this.nextSplit && this.splitCount<3){if(near && distance(main,near)<this.radius(main)+480 && g.rng()<.5)this.split(now,near);else this.nextSplit=now+5000;}
    const phase=(now-g.start)/1000;
    for(const p of this.parts){
      if(p.rootUntil>now)continue;
      const moveTime=p.slowUntil>now?dt*.7:dt;
      if(this.escapeGoal&&now<this.escapeUntil){this.move(p,this.escapeGoal.x+(p.id%2)*70,this.escapeGoal.y+(p.id%3)*50,610,moveTime);}
      else if(now<p.launchUntil){this.move(p,p.x+Math.cos(p.launch)*120,p.y+Math.sin(p.launch)*120,380,moveTime);}
      else if(this.target&&eligible(this.target,now)&&this.chaseUntil>now){
        this.move(p,this.target.x,this.target.y,160,moveTime);
      }else this.move(p,g.width*(.5+.27*Math.sin(phase*.083+p.id*1.3)),g.height*(.5+.25*Math.sin(phase*.119+p.id*1.4)),88,moveTime);
    }
    if(now>=this.attackAt && targets.length)this.fire(now,targets);
    this.projectiles(now,dt,targets);
  }
  view(now){
    const l=this.lasers;
    return {bossParts:this.parts.map(p=>({id:p.id,x:p.x,y:p.y,r:this.radius(p),mass:Math.min(20000,Math.max(0,this.game.hp)/3)*p.share})),hostile:this.shots.map(({id,x,y,type,dx,dy})=>({id,x,y,type,dx,dy})),
      rays:l?{x:l.part.x,y:l.part.y,r:this.radius(l.part),angle:l.angle,armed:now>=l.fire,reach:260,contacts:l.contacts}:null,ropes:this.ropes,
      splits:this.splitCount,escapes:this.escapes};
  }
}
module.exports={JokerTactics,eligible};
