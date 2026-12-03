"use strict";
const {Arena, radiusForMass:radius} = require("../../arena/arena-simulation");

const MASS_CAP=10000;

// The ordinary arena owns part identity, launch, movement, merge and W pellets.
class JokerPhysics extends Arena {
  constructor(world,random,physics){
    super({world,random,physics,etherCount:0,spatialIndex:false});
    this.maxParts=8;
  }
  massCapacity(p){
    if (p === this.combat.bossTarget) return this.combat.battle.maxHp - this.combat.battle.hp;
    return Math.max(0,MASS_CAP-p.mass);
  }
  gainMass(player,amount,part,now){
    if (player !== this.combat.bossTarget) return super.gainMass(player,amount,part,now);
    const gained=Math.min(amount,this.massCapacity(player));
    this.combat.battle.hp+=gained;
    return gained;
  }
  mergedMass(_player,a,b){return a.mass+b.mass;}
}
function bodies(p){return p.parts||[p];}
function bodyId(p,cell){return cell===p?p.mainPartId:cell.id;}
function sync(p){
  for(const cell of bodies(p))cell.radius=radius(cell.mass);
  Arena.prototype.syncParts.call(Arena.prototype,p);
}
function gain(p,amount,cap,part){
  const delta=Math.max(0,Math.min(cap-p.mass,amount));
  (part || Arena.prototype.mainBody(p)).mass+=delta;
  sync(p);return delta;
}
function nearest(p,x,y){
  return bodies(p).reduce((best,b)=>Math.hypot(b.x-x,b.y-y)<Math.hypot(best.x-x,best.y-y)?b:best);
}
module.exports={MASS_CAP,JokerPhysics,bodies,bodyId,sync,gain,nearest,radius};
