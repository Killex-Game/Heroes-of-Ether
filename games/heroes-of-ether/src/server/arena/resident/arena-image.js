"use strict";

// Internal checkpoint, NOT a client snapshot. Preserve Maps/Sets and shared
// references (notably unsplit player bodies captured by Vortex).
const { Arena } = require("../arena-simulation");
const { Combat } = require("../projectile-combat");
const { BoosterEffects } = require("../../boosters/booster-effects");
const { ArenaHazards } = require("../arena-hazards");
const { AlchemyField } = require("../alchemy-field");
const arenaExcluded = new Set(["random", "backgroundRandom", "players", "combat", "boosterEffects", "hazards", "alchemyField"]);
const data = (object, excluded) => Object.fromEntries(Object.entries(object)
  .filter(([key, value]) => !excluded.has(key) && typeof value !== "function"));
const contextExcluded = new Set(["arena", "hitBounds", "shots"]);

function capture(arena) {
  const bodies = [...arena.players.values()].flatMap(p => arena.bodies(p));
  const shots = arena.combat.shots.map(shot => {
    const { vortexCaptures, ...row } = shot;
    if (vortexCaptures) row.captureRows = bodies.filter(b => vortexCaptures.has(b))
      .map(b => [b, vortexCaptures.get(b)]);
    return row;
  });
  return {
    arena: data(arena, arenaExcluded), players: arena.players,
    combat: { ...data(arena.combat, contextExcluded), shots },
    hazards: arena.hazards ? data(arena.hazards, new Set(["arena"])) : null,
    alchemy: data(arena.alchemyField, new Set(["arena", "index", "candidates"])),
  };
}

function install(arena, state) {
  // WebSocket handlers and pending booster validations retain player objects.
  // Keep their identity; a reply must never resurrect/replace their old life.
  const rebound = new Map();
  for (const [id, incoming] of state.players) {
    const current = arena.players.get(id);
    if (!current) continue;
    rebound.set(incoming, current);
    for (const key of Object.keys(current)) if (!(key in incoming)) delete current[key];
    Object.assign(current, incoming);
    state.players.set(id, current);
  }
  Object.assign(arena, state.arena);
  arena.players.clear();
  for (const [id, p] of state.players) arena.players.set(id, p);
  Object.assign(arena.combat, state.combat);
  arena.combat.hitBounds = null;
  for (const shot of arena.combat.shots) {
    if (!shot.captureRows) continue;
    shot.vortexCaptures = new WeakMap(shot.captureRows.map(([body, value]) => [
      rebound.get(body) || body,
      { ...value, source: rebound.get(value.source) || value.source,
        target: rebound.get(value.target) || value.target },
    ]));
    delete shot.captureRows;
  }
  if (state.hazards) {
    arena.hazards ||= new ArenaHazards(arena);
    Object.assign(arena.hazards, state.hazards);
  } else delete arena.hazards;
  arena.alchemyField ||= new AlchemyField(arena);
  Object.assign(arena.alchemyField, state.alchemy, { index: null, candidates: [] });
  return arena;
}

function restore(state, random, backgroundRandom = () => { throw Error("Background selection outside step boundary"); }) {
  // Skip constructor spawning/refilling: the checkpoint is the complete world.
  const arena = Object.create(Arena.prototype);
  arena.random = random;
  arena.backgroundRandom = backgroundRandom;
  arena.players = new Map();
  arena.combat = new Combat(arena);
  arena.boosterEffects = new BoosterEffects(arena);
  return install(arena, state);
}

module.exports = { capture, install, restore };
