"use strict";
class JokerMotion {
  constructor(){this.entities=new Map();this.room=null;this.now=0;}
  reset(){this.entities.clear();this.room=null;this.camera=null;}
  accept(battle,now,t){
    if(battle.id!==this.room || now-this.now>600 || now<this.now)this.reset();
    this.sample(t);
    const old=this.entities;
    this.entities=new Map();
    this.duration=Math.max(40,Math.min(175,now-this.now));this.now=now;this.time=t;this.room=battle.id;
    const track=(key,body)=>{
      const prev=old.get(key)?.body;
      const continuous=prev && Math.hypot(prev.x-body.x,prev.y-body.y)<550;
      const x=continuous?prev.x:body.x,y=continuous?prev.y:body.y;
      this.entities.set(key,{body,x,y,tx:body.x,ty:body.y});
    };
    for(const p of battle.players){
      const prefix="p:"+p.id+":"+p.life+":";
      for(const cell of p.parts)track(prefix+cell.id,cell);
    }
    for(const [name,rows] of [["boss",battle.bossParts]])
      for(const body of rows)if(body.id!=null)track(name+body.id,body);
    this.sample(t);
  }
  sample(t){
    const k=Math.max(0,Math.min(1,(t-this.time)/this.duration));
    for(const {body,x,y,tx,ty} of this.entities.values()){body.x=x+(tx-x)*k;body.y=y+(ty-y)*k;}
  }
  view(me,width,height,world,dt){
    const math=KillexArenaView,group=math.groupFrame(me);
    const target=math.desiredScale(me,width,height,world,group);
    if(!this.camera || this.life!==me.life){
      this.camera={x:group.x,y:group.y,scale:target};this.life=me.life;
    }
    const cam=this.camera;
    math.updateZoom(cam,target,dt,math.minimumScale(width,height,world),group,width,height,72);
    math.followCenter(cam,group,dt,false,me.parts,height,72);
    return cam;
  }
}

// The closest visible edge, rather than the centre, determines which half to track.
JokerMotion.bossDirection = function(parts,transform,w,h,insets) {
  let target=null,nearest=Infinity;
  for (const part of parts) {
    const x=transform.x+part.x*transform.scale, y=transform.y+part.y*transform.scale;
    const r=part.r*transform.scale;
    if (Math.hypot(x-Math.max(0,Math.min(w,x)),y-Math.max(0,Math.min(h,y)))<=r) return null;
    const dx=x-w/2, dy=y-h/2, distance=Math.hypot(dx,dy)-r;
    if(distance<nearest){nearest=distance;target={dx,dy};}
  }
  if(!target)return null;
  const {dx,dy}=target;
  const t=Math.min((w/2-insets.side)/Math.max(1,Math.abs(dx)),
    (h/2-(dy<0?insets.top:insets.bottom))/Math.max(1,Math.abs(dy)));
  return {x:w/2+dx*Math.max(0,t),y:h/2+dy*Math.max(0,t),angle:Math.atan2(dy,dx)};
};
