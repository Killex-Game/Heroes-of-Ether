"use strict";
class JokerMotion {
  constructor(){
    this.timeline=new KillexArenaMotion.Motion({tickMs:1});
    this.reset();
  }
  reset(){
    this.timeline.clear();
    this.frames=[];this.presentation=null;this.room=null;this.camera=null;
    this.now=0;this.time=0;this.lastSample=null;
  }
  accept(battle,now,t){
    if(!Number.isFinite(now)||!Number.isFinite(t))return;
    if(battle.id!==this.room || now<this.now)this.reset();
    const tick=Math.round(now);
    if(this.timeline.latest!==null && t-this.time>500)this.frames=[];
    this.room=battle.id;this.time=t;this.now=now;
    const records=[],bodies=[];
    const track=(key,owner,body)=>{
      const part={...body};
      records.push({key,player:owner,part});
      bodies.push({key,part,targetRadius:body.radius});
      return part;
    };
    const players=battle.players.map(p=>{
      const owner={id:p.id,spawnSerial:p.life};
      const parts=p.parts.map(c=>track("p:"+p.id+":"+p.life+":"+c.id,owner,c));
      return {...p,parts};
    });
    const boss={id:"boss",spawnSerial:0};
    const bossParts=battle.bossParts.map(p=>track("boss:"+p.id,boss,p));
    this.timeline.sync(records,tick,t);
    const frame={tick,bodies,players,bossParts,forming:battle.forming,end:battle.end};
    if(this.frames.at(-1)?.tick===tick)this.frames.pop();
    this.frames.push(frame);
    if(this.frames.length>32)this.frames.shift();
    this.sample(t);
  }
  sample(t){
    const dt=this.lastSample===null ? 0 : Math.min(.05,Math.max(0,(t-this.lastSample)/1000));
    this.lastSample=t;
    this.timeline.advance(t);
    while(this.frames.length>1 && this.frames[1].tick<=this.timeline.cursor)this.frames.shift();
    this.presentation=this.frames[0];
    if(!this.presentation)return;
    for(const {key,part,targetRadius} of this.presentation.bodies){
      const track=this.timeline.tracks.get(key);
      const point=this.timeline.sampleTrack(track);
      if(point){part.x=point.x;part.y=point.y;}
      if(track && targetRadius>0){
        const displayed=track.displayedSize ||= {radius:targetRadius};
        KillexArenaView.animateRadius(displayed,targetRadius,dt);
        part.radius=displayed.radius;
      }
    }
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
