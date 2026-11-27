"use strict";
const { BOOSTERS } = require("../boosters/booster-catalog");
const { createNatural } = require("./food-snapshot");
const { RULES, radiusForMass } = require("./arena-simulation");
const { massLimitForLevel } = require("./player-limits");
const passives = require("./accessory-passives");
const alchemy = require("./alchemy-effects");
const gifts = require("../profiles/gift-effects");

function laser(combat, shot, now) {
  const arena = combat.arena, owner = combat.alive(shot.ownerId, shot.ownerLife);
  if (!owner || owner.isRemnant) return false;
  const source = arena.bodies(owner).find(b => arena.bodyId(owner, b) === shot.sourcePartId) || arena.mainBody(owner);
  if (!owner.stopped && owner.lastMoveAt >= shot.launchedAt) {
    const dx = owner.moveDirection?.x ?? owner.targetX - source.x;
    const dy = owner.moveDirection?.y ?? owner.targetY - source.y;
    const length = Math.hypot(dx, dy);
    if (length > 0.001) { shot.dx = dx / length; shot.dy = dy / length; }
  }
  const x = shot.x = Math.max(0, Math.min(arena.world.width, source.x + source.radius * shot.dx));
  const y = shot.y = Math.max(0, Math.min(arena.world.height, source.y + source.radius * shot.dy));
  const reach = Math.min(BOOSTERS.get("laser").reach,
    shot.dx > 0 ? (arena.world.width - x) / shot.dx : shot.dx < 0 ? -x / shot.dx : Infinity,
    shot.dy > 0 ? (arena.world.height - y) / shot.dy : shot.dy < 0 ? -y / shot.dy : Infinity);
  const contact = combat.hit(shot, x, y, x + shot.dx * reach, y + shot.dy * reach, now);
  shot.beamLength = reach * (contact?.t ?? 1);
  const until = Math.min(now, shot.landsAt), dt = Math.max(0, until - shot.lastAt);
  shot.lastAt = until;
  if (!contact || contact.player.isRemnant || contact.player.protectedUntil > now ||
      arena.hasEffect(contact.player, "shield", now)) {
    shot.lockKey = null;
  } else {
    const { player, part } = contact, key = player.lifeId + ":" + arena.bodyId(player, part);
    if (key !== shot.lockKey) {
      shot.lockKey = key;
      shot.lockMass = part.mass;
      shot.remainder = 0;
    }
    const units = shot.remainder + dt * shot.lockMass;
    const wanted = Math.floor(units / 600000);
    shot.remainder = units % 600000;
    const transfer = Math.min(wanted, Math.max(0, part.mass - RULES.MIN_PART_MASS),
      Math.max(0, massLimitForLevel(owner.level) - source.mass));
    if (transfer > 0) {
      part.mass -= transfer;
      part.radius = radiusForMass(part.mass);
      arena.syncParts(player);
      arena.gainMass(owner, transfer, source, now);
      combat.hitBounds?.delete(player);
      combat.hitBounds?.delete(owner);
    }
  }
  return now < shot.landsAt;
}

function scatterNut(arena, shot, now) {
  // If the field consists entirely of newly launched, protected player food,
  // retain this single burst until space becomes available.
  const slots = arena.reserveFeedSpace(10, now, true);
  if (!slots) return false;
  const phase = arena.random() * 2 * Math.PI;
  for (let i = 0; i < slots; i++) {
    const angle = phase + i * Math.PI * 2 / slots, distance = 18 + arena.random() * 30;
    arena.ether.push(createNatural({
      id: "e" + (++arena.etherSequence).toString(36),
      x: Math.max(6, Math.min(arena.world.width - 6, shot.x + Math.cos(angle) * distance)),
      y: Math.max(6, Math.min(arena.world.height - 6, shot.y + Math.sin(angle) * distance)),
      value: Math.floor(250 / slots) + Number(i < 250 % slots), radius: 6, color: "#ffbd38",
    }));
  }
  return true;
}

function rose(p, now) {
  if (!(p.effects.rose >= now)) p.roseStartedAt = now;
  p.effects.rose = now + 40000;
  p.roseEndsAt = p.effects.rose;
}

const hands = ["poison", "mega_poison", "cake", "easter_egg", "speed", "freeze", "lock", "stone", "web", "rose", "shield"];
const shields = ["colorful_shield", "golden_shield", "sphere", "clan_shield", "ice_shield"];
function deal(arena, target, now) {
  const deck = hands.slice();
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
    const b = BOOSTERS.get(id);
    if (b.kind === "rose") { rose(target, now); continue; }
    if (["cake", "lock", "poison"].includes(b.kind)) { arena.boosterEffects.apply(target, b, now, true); continue; }
    if (b.kind === "easter_growth") {
      arena.boosterEffects.tick(target, now);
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
    const b = passives.incoming(target, alchemy.incoming(target, gifts.adjust(BOOSTERS.get("freeze"), gifts.arena(target, "incoming"))));
    const reduction = require("../../../public/shared/accessory-catalog").bonus(target.outfit, "freezeReduction");
    target.effects.freeze = Math.max(target.effects.freeze || 0, now + Math.floor(b.durationMs * (1 - reduction / 100)));
    require("./quest-actions").record(arena, owner, "freezeHits", target);
    (target.effectStrengths ||= {}).freeze = b.multiplier;
  }
  owner.iceNearby = near;
}
module.exports = { laser, scatterNut, rose, deal, iceAura };

