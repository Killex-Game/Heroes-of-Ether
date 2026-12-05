"use strict";
const {Combat,intersection}=require("../../arena/projectile-combat");
const {BOOSTERS,BOOSTER_RULES}=require("../../boosters/booster-catalog");

// Players, shields, flight, rebounds and traps use ordinary Combat. The boss
// participates in the same nearest-contact decision but has its own HP table.
const RADIAL_LASER_COUNT = 12;
class JokerCombat extends Combat {
  constructor(battle){
    super(battle.physics);
    this.battle=battle;
    this.bossTarget={id:"joker-boss",lifeId:"joker-boss",effects:{}};
  }
  shieldSound(shot,target,part){
    super.shieldSound(shot,target,part);
    if(target===this.bossTarget || target.bot)return;
    this.battle.shieldHits.set(target.id,target.life);
  }
  updateProjectiles(now){
    const previous=this.shots;
    super.updateProjectiles(now);
    for(const shot of previous){
      if(!shot.bossNext)continue;
      const owner=this.alive(shot.ownerId,shot.ownerLife);
      if(!owner || (shot.boosterId==="laser"&&!this.arena.bodyById(owner,shot.sourcePartId)))continue;
      const until=shot.boosterId==="vortex"?shot.landsAt+shot.effectBooster.durationMs:shot.landsAt;
      this.battle.advanceBossChannel(owner,shot,Math.min(now,until));
    }
  }
  alive(id,life){
    if(id!==this.bossTarget.id)return super.alive(id,life);
    if(life!==this.bossTarget.lifeId||this.battle.forming||!this.battle.hp)return null;
    const parts=this.battle.tactics.parts;
    for(const part of parts){
      part.radius=this.battle.tactics.radius(part);
      part.mass=Math.min(20000,this.battle.hp/3)*part.share;
    }
    return Object.assign(this.bossTarget,{parts,x:parts[0].x,y:parts[0].y,stopped:true});
  }
  bossCast(part,angle,id,now){
    const source={id:this.bossTarget.id,lifeId:this.bossTarget.lifeId,mainPartId:part.id,
      x:part.x,y:part.y,radius:this.battle.tactics.radius(part),effects:{}};
    const aim={aimX:part.x+Math.cos(angle)*2,aimY:part.y+Math.sin(angle)*2};
    return this.prepare(source,this.arena.boosters.get(id),aim,now);
  }
  bossVolley(part,angle,id,now){
    this.bossCast(part,angle,id,now)();
    // A reflected boss projectile can hit the boss on behalf of the defender.
    this.shots.at(-1).damage=this.battle.weapons[id].damage;
  }
  radialLasers(part,angle,now,until){
    // Prepare the whole volley before the first active beam starts the cooldown.
    const spacing=2*Math.PI/RADIAL_LASER_COUNT;
    const casts=Array.from({length:RADIAL_LASER_COUNT},(_,i)=>this.bossCast(part,angle+i*spacing,"laser",now));
    for(const cast of casts){
      cast();
      this.shots.at(-1).landsAt=until;
    }
  }
  hit(shot,ax,ay,bx,by,now,contacts){
    let hit=super.hit(shot,ax,ay,bx,by,now,contacts);
    if(contacts || shot.ownerId===this.bossTarget.id || this.battle.forming || !this.battle.hp || !this.battle.weapons[shot.boosterId])return hit;
    const padding=shot.landed?BOOSTER_RULES.TRAP_RADIUS:BOOSTER_RULES.PROJECTILE_RADIUS;
    for(const part of this.battle.tactics.parts){
      if(shot.hitParts?.has(this.bossTarget.lifeId+":"+part.id))continue;
      const t=intersection(ax,ay,bx,by,part.x,part.y,this.battle.tactics.radius(part)+padding);
      if(t!==null && (!hit || t<hit.t))hit={t,player:this.bossTarget,part};
    }
    return hit;
  }
  impact(shot,target,now,part,...other){
    if(target!==this.bossTarget)return super.impact(shot,target,now,part,...other);
    const owner=this.arena.players.get(shot.ownerId);
    if (!owner || owner.abandoned) return;
    this.alive(target.id,target.lifeId);
    const booster=shot.effectBooster || shot.petBooster || BOOSTERS.get(shot.boosterId);
    const shield=this.battle.tactics.shield(now);
    if (shield && (booster.kind==="awl" || (booster.id==="pet_glove" && shield==="golden_shield"))) {
      this.shieldSound(shot,target,part);
      this.removeShields(target,now,owner.id);
    } else if (shield && booster.kind!=="fire" && booster.kind!=="cake" &&
               (shield==="clan_shield" || !["sword","card"].includes(booster.kind))) {
      return super.impact(shot,target,now,part,...other);
    }
    if (shot.boosterId==="hook") return super.impact(shot,target,now,part,...other);
    this.battle.impact(shot,part,now,owner);
  }
  recordContact(shot,target){
    super.recordContact(shot,target===this.bossTarget?null:target);
  }
}
module.exports={JokerCombat,RADIAL_LASER_COUNT};
