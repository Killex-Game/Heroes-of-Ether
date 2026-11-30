"use strict";
const {Arena, radiusForMass:radius} = require("../arena/arena-simulation");

// The ordinary arena owns part identity, launch, movement, merge and W pellets.
class JokerPhysics extends Arena {
  constructor(world,random){
    super({world,random,etherCount:0,spatialIndex:false});
    this.maxParts=8;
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
module.exports={JokerPhysics,bodies,bodyId,sync,gain,nearest,radius};
