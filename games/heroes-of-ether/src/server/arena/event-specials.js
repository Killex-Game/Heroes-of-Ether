"use strict";
const { BOOSTERS } = require("../boosters/booster-catalog");
const { createNatural } = require("./food-snapshot");
const { RULES, radiusForMass } = require("./arena-simulation");
const passives = require("./accessory-passives");
const alchemy = require("./alchemy-effects");
const gifts = require("../profiles/gift-effects");

function laserAim(owner, aimX, aimY, fallbackX, fallbackY) {
  const vx = aimX - owner.x, vy = aimY - owner.y, length = Math.hypot(vx, vy);
  const axisX = length > .001 ? vx / length : fallbackX;
  const axisY = length > .001 ? vy / length : fallbackY;
  let body = owner;
  if (owner.parts?.length) {
    body = owner.parts.reduce((front, next) =>
      (next.x-front.x)*axisX + (next.y-front.y)*axisY + next.radius-front.radius > 0 ? next : front);
  }
  const x = aimX - body.x, y = aimY - body.y;
  if (x*axisX + y*axisY <= 0) return { body, dx:axisX, dy:axisY };
  const distance = Math.hypot(x, y);
  return { body, dx:x/distance, dy:y/distance };
}
function turnAim(x,y,quarters) {
  if (quarters===1) return {x:-y,y:x};
  if (quarters===2) return {x:-x,y:-y};
  return {x:y,y:-x};
}
function slowByLaser(combat, player, speed) {
  player.laserSpeedMultiplier = combat.laserSlowed.has(player) ? Math.min(player.laserSpeedMultiplier ?? 1, speed) : speed;
  combat.laserSlowed.add(player);
}
function laser(combat, shot, now) {
  const arena = combat.arena, owner = combat.alive(shot.ownerId, shot.ownerLife);
  if (!owner || owner.isRemnant) return false;
  const source = arena.bodyById(owner, shot.sourcePartId);
  if (!source) return false;
  if (!owner.stopped && owner.lastMoveAt >= shot.launchedAt) {
    const vx = owner.moveDirection?.x ?? owner.targetX - source.x;
    const vy = owner.moveDirection?.y ?? owner.targetY - source.y;
    const length = Math.hypot(vx, vy);
    if (length > .001) {
      const aim=shot.stoneTurn && owner.effects.stone>now ? turnAim(vx,vy,shot.stoneTurn) : {x:vx,y:vy};
      shot.dx = aim.x / length;
      shot.dy = aim.y / length;
    }
  }
  const rule = shot.effectBooster || arena.boosters.get("laser");
  const active = now < shot.landsAt;
  if (active) slowByLaser(combat, owner, rule.speedMultiplier);
  const x = shot.x = Math.max(0, Math.min(arena.world.width, source.x + source.radius * shot.dx));
  const y = shot.y = Math.max(0, Math.min(arena.world.height, source.y + source.radius * shot.dy));
  const { reach, tickMs, minDrain, maxDrain } = rule;
  const contacts = [];
  combat.hit(shot, x, y, x + shot.dx * reach, y + shot.dy * reach, now, contacts);
  contacts.sort((a, b) => a.t - b.t || a.key.localeCompare(b.key));
  shot.beamLength = reach;
  shot.drainDistance = 0;
  const until = Math.min(now, shot.landsAt), dt = Math.max(0, until - shot.lastAt);
  shot.lastAt = until;
  const previous = shot.laserContacts;
  shot.laserContacts = new Map();
  let capacity = arena.massCapacity(owner, source);
  let gained = 0;
  const changed = new Set();
  for (const { player, part, key } of contacts) {
    if (player.isRemnant || player.protectedUntil > now || player.effects.ice_shield > now) continue;
    if (active) slowByLaser(combat, player, rule.speedMultiplier);
    const clock = previous?.get(key) || { elapsed: 0, remainder: 0 };
    shot.laserContacts.set(key, clock);
    clock.elapsed += dt;
    if (dt > 0 && capacity > 0 && part.mass > RULES.MIN_PART_MASS) {
      const distance = (part.x - x) * shot.dx + (part.y - y) * shot.dy;
      shot.drainDistance = Math.max(shot.drainDistance, Math.min(reach, Math.max(1, distance)));
    }
    while (clock.elapsed >= tickMs) {
      clock.elapsed -= tickMs;
      const rate = Math.max(minDrain, Math.min(maxDrain, Math.ceil(Math.sqrt(part.mass) / 4)));
      const amount = Math.min(rate, part.mass - RULES.MIN_PART_MASS, capacity);
      if (amount <= 0) continue;
      part.mass -= amount;
      part.radius = radiusForMass(part.mass);
      capacity -= amount;
      gained += amount;
      changed.add(player);
    }
  }
  for (const player of changed) {
    arena.syncParts(player);
    combat.hitBounds?.delete(player);
  }
  if (gained) {
    arena.gainMass(owner, gained, source, now);
    combat.hitBounds?.delete(owner);
  }
  return active;
}

function scatterNut(arena, shot, now) {
  // If the field consists entirely of newly launched, protected player food,
  // retain this single burst until space becomes available.
  const slots = arena.reserveFeedSpace(10, now, true);
  if (!slots) return false;
  const mass = shot.effectBooster?.scatterMass ?? BOOSTERS.get("nut").scatterMass;
  const phase = arena.random() * 2 * Math.PI;
  for (let i = 0; i < slots; i++) {
    const angle = phase + i * Math.PI * 2 / slots, distance = 18 + arena.random() * 30;
    arena.ether.push(createNatural({
      id: "e" + (++arena.etherSequence).toString(36),
      x: Math.max(6, Math.min(arena.world.width - 6, shot.x + Math.cos(angle) * distance)),
      y: Math.max(6, Math.min(arena.world.height - 6, shot.y + Math.sin(angle) * distance)),
      value: Math.floor(mass / slots) + Number(i < mass % slots), radius: 6, color: "#ffbd38", artValue: "nut-cluster",
    }));
  }
  return true;
}

function rose(arena, p, now, duration = arena.boosters.get("rose").durationMs) {
  if (p.effects.cake || p.effects.easter_egg) {
    arena.boosterEffects.tick(p, now);
    delete p.effects.cake;
    delete p.effects.easter_egg;
    p.nextCakeAt = Infinity;
    p.nextEasterAt = Infinity;
    p.cakeRemainder = 0;
  }
  if (!(p.effects.rose >= now)) p.roseStartedAt = now;
  p.effects.rose = now + duration;
  p.roseEndsAt = p.effects.rose;
}

const hands = ["poison", "mega_poison", "cake", "easter_egg", "speed", "freeze", "lock", "stone", "web", "rose", "shield"];
const shields = ["colorful_shield", "golden_shield", "sphere", "clan_shield", "ice_shield"];
function deal(arena, target, now, pool = hands) {
  const deck = pool.slice();
  for (let i = 0; i < 3; i++) {
    const draw = i + Math.floor(arena.random() * (deck.length - i));
    [deck[i], deck[draw]] = [deck[draw], deck[i]];
  }
  const ids = deck.slice(0, 3).map(id => id === "shield" ? shields[Math.floor(arena.random() * shields.length)] : id);
  if (ids.includes("poison") || ids.includes("mega_poison")) {
    delete target.effects.poison; delete target.effects.mega_poison;
    target.damageTicks = (target.damageTicks || []).filter(e => e.kind !== "poison");
  }
  for (const id of ids) {
    const b = arena.boosters.get(id);
    if (b.kind === "rose") { rose(arena, target, now); continue; }
    if (["cake", "lock", "poison"].includes(b.kind)) { arena.boosterEffects.apply(target, b, now, true); continue; }
    if (b.kind === "easter_growth") {
      arena.boosterEffects.tick(target, now);
      target.easterTickMs = b.tickMs;
      target.nextEasterAt = now + b.tickMs;
      target.easterGiftFactor = 1; target.easterAlchemyAmount = b.amount;
    } else if (b.kind === "shield") {
      for (const previous of Object.keys(target.effects)) if (BOOSTERS.get(previous)?.kind === "shield") delete target.effects[previous];
    } else if (b.kind === "root") {
      target.stopped = true;
      target.targetX = target.x; target.targetY = target.y;
      for (const part of arena.bodies(target)) if (target.parts) part.vx = part.vy = 0;
    }
    target.effects[id] = now + b.durationMs;
    (target.effectStrengths ||= {})[id] = b.multiplier ?? b.speedBonus;
  }
  return ids;
}

function iceAura(arena, owner, now) {
  if (owner.iceScanAt > now) return;
  owner.iceScanAt = now + 200;
  const near = new Set(), source = arena.bodies(owner);
  for (const target of arena.players.values()) {
    if (target === owner || target.dead || target.isRemnant || target.protectedUntil > now || arena.hasEffect(target, "shield", now)) continue;
    const touching = arena.bodies(target).some(b => source.some(a => {
      const dx = b.x - a.x, dy = b.y - a.y, r = a.radius + b.radius + 45;
      return dx * dx + dy * dy <= r * r;
    }));
    if (!touching) continue;
    near.add(target.lifeId);
    if (owner.iceNearby?.has(target.lifeId)) continue;
    const b = passives.incoming(target, alchemy.incoming(target, gifts.adjust(arena.boosters.get("freeze"), gifts.arena(target, "incoming"))));
    const reduction = require("../../../public/shared/accessory-catalog").bonus(target.outfit, "freezeReduction");
    target.effects.freeze = Math.max(target.effects.freeze || 0, now + Math.floor(b.durationMs * (1 - reduction / 100)));
    require("./quest-actions").record(arena, owner, "freezeHits", target);
    (target.effectStrengths ||= {}).freeze = b.multiplier;
  }
  owner.iceNearby = near;
}
module.exports = { turnAim, laserAim, laser, scatterNut, rose, deal, iceAura };

