"use strict";
const { RULES } = require("../arena/arena-simulation");
const MAX_PARTS = 8;
const radius = mass => 10 + 1.15 * Math.sqrt(mass);
const bounded = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const bodies = p => p.parts || [p];
function sync(p) {
  if (!p.parts) return;
  const total = p.parts.reduce((n, b) => n + b.mass, 0);
  p.mass = total;
  p.x = p.parts.reduce((n, b) => n + b.x * b.mass, 0) / total;
  p.y = p.parts.reduce((n, b) => n + b.y * b.mass, 0) / total;
  if (p.parts.length === 1) {
    p.bodyId = p.parts[0].bodyId;
    delete p.parts;
  }
}
function split(p, now) {
  if (p.abandoned || p.respawnAt > now || p.effects.web > now || p.splitReady > now) return false;
  const before = bodies(p);
  if (before.length >= MAX_PARTS || !before.some(b => b.mass >= RULES.MIN_SPLIT_MASS)) return false;
  if (!p.parts) p.parts = [{ bodyId:p.bodyId || 0, x:p.x, y:p.y, mass:p.mass, vx:0, vy:0 }];
  for (const b of [...p.parts].sort((a, b) => b.mass - a.mass)) {
    if (p.parts.length >= MAX_PARTS) break;
    if (b.mass < RULES.MIN_SPLIT_MASS) continue;
    const dx = p.aimX - b.x, dy = p.aimY - b.y, angle = Math.atan2(dy, dx);
    const m = Math.floor(b.mass / 2);
    b.mass -= m;
    b.mergeAt = now + RULES.MERGE_DELAY_MS;
    const speed = RULES.SPLIT_IMPULSE * 1000 / RULES.TICK_MS;
    p.nextBodyId = (p.nextBodyId || 0) + 1;
    p.parts.push({ bodyId:p.nextBodyId, x:b.x+Math.cos(angle), y:b.y+Math.sin(angle),
      vx:Math.cos(angle)*speed, vy:Math.sin(angle)*speed, mass:m, mergeAt:b.mergeAt });
  }
  p.splitReady = now + RULES.TICK_MS;
  sync(p);
  return true;
}
function moveParts(p, x, y, speed, dt, now, world) {
  for (const b of bodies(p)) {
    const dx=x-b.x, dy=y-b.y, len=Math.hypot(dx,dy);
    const f=len ? Math.min(1, speed*dt/len) : 0;
    b.x += dx*f+(b.vx||0)*dt; b.y += dy*f+(b.vy||0)*dt;
    if (b.vx || b.vy) { const decay=Math.exp(-3.6*dt); b.vx*=decay; b.vy*=decay; }
  }
  if (p.parts) {
    for (let i=0;i<p.parts.length;i++) for (let j=i+1;j<p.parts.length;j++) {
      const a=p.parts[i],b=p.parts[j],dx=b.x-a.x,dy=b.y-a.y,dist=Math.hypot(dx,dy);
      const r=radius(a.mass)+radius(b.mass);
      if (dist>=r) continue;
      const total=a.mass+b.mass;
      if (now>=a.mergeAt && now>=b.mergeAt) {
        a.x=(a.x*a.mass+b.x*b.mass)/total; a.y=(a.y*a.mass+b.y*b.mass)/total;
        a.mass=total; p.parts.splice(j--,1); continue;
      }
      const ux=dist>0.01?dx/dist:1,uy=dist>0.01?dy/dist:0,overlap=(r-dist)*Math.min(1,dt*12);
      a.x-=ux*overlap*b.mass/total; a.y-=uy*overlap*b.mass/total;
      b.x+=ux*overlap*a.mass/total; b.y+=uy*overlap*a.mass/total;
    }
  }
  for (const b of bodies(p)) {
    const r=radius(b.mass); b.x=bounded(b.x,r,world.width-r); b.y=bounded(b.y,r,world.height-r);
  }
  sync(p);
}
function gain(p, amount, cap, part) {
  const delta=Math.max(0,Math.min(cap-p.mass,amount));
  if (p.parts) { (part || p.parts[0]).mass+=delta; sync(p); } else p.mass+=delta;
  return delta;
}
function nearest(p,x,y) {
  return bodies(p).reduce((best,b)=>Math.hypot(b.x-x,b.y-y)<Math.hypot(best.x-x,best.y-y)?b:best);
}
module.exports={bodies,sync,split,moveParts,gain,nearest,radius};
