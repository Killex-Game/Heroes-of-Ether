"use strict";
// The same step is used by the local server and the isolated process benchmark.
const easterHunt = require("../events/easter-hunt/easter-hunt");
const winterWorkshop = require("../events/winter-bustle/workshop");
const winterField = require("./winter-gift-field");
const giftEffects = require("../profiles/gift-effects");
const { ArenaHazards } = require("./arena-hazards");
function stepRoom(room, at, wallAt, profiles) {
  prepareRoomStep(room, at, wallAt, profiles);
  return finishRoomStep(room, at, profiles, room.arena.step(at));
}
function prepareRoomStep(room, at, wallAt, profiles) {
  const { arena } = room;
  // Сроки аккаунтов проверяются даже без действий игрока.
  for (const p of arena.players.values())
    if (p.profileId) {
      const profile = profiles.byId(p.profileId);
      if (profile) {
        const identity = profiles.arenaAppearance(profile);
        p.giftModifiers = giftEffects.modifiers(profile, wallAt);
        p.account = identity.account;
        p.skinId = identity.skinId;
        p.appearance = identity.appearance;
      }
    }
  arena.hazards ||= new ArenaHazards(arena);
  arena.hazards.setRun(easterHunt.runAt(profiles.events, wallAt));
  arena.alchemyField.setRun(require("../events/ether-alchemy/ether-alchemy").runAt(profiles.events, wallAt), at);
  winterField.setRun(arena, winterWorkshop.runAt(profiles.events, wallAt), at);
}
const levelEvents = new Set(["massAccrual", "massBonus", "survivalMinute", "absorbed"]);
function roomSpouses(room, profiles, at) {
  let spouses, present;
  const playing = p => p && !p.isRemnant && (!p.dead || p.endedAt === at);
  function partner(id) {
    if (!id) return null;
    spouses ||= new Map();
    if (!spouses.has(id)) {
      const mate = profiles.byId(id)?.social?.marriage?.partnerId;
      if (mate && !present) {
        present = new Map();
        for (const player of room.arena.players.values())
          if (playing(player)) present.set(player.profileId, player);
      }
      spouses.set(id, mate && present.get(mate));
    }
    return spouses.get(id);
  }
  return {
    active(id) {
      const mate = partner(id);
      return mate && !mate.dead ? mate.profileId : null;
    },
    winter(event, actor) {
      if (!room.arena.winterGiftField || !levelEvents.has(event.type) || !playing(actor)) return;
      const mate = partner(actor.profileId);
      if (!mate || actor.isTestBot || mate.isTestBot) return;
      const runId = room.arena.winterGiftField.runId;
      const profile = profiles.byId(actor.profileId);
      if (profile.winterBustle?.runs?.[runId]?.stats?.spouse_levels &&
          profiles.byId(mate.profileId)?.winterBustle?.runs?.[runId]?.stats?.spouse_levels) return;
      // Socket player IDs persist through «Продолжить» and change on re-entry,
      // even when a player returns to the same named room.
      event.winterLevelVisit = { runId, roomId: room.id, marriageAt: profile.social.marriage.at,
        visitId: actor.id, partnerVisitId: mate.id };
      event.winterPartnerId = mate.profileId;
    },
  };
}
function finishRoomStep(room, at, profiles, events) {
  const { arena } = room;
  const spouses = roomSpouses(room, profiles, at);
  const inputActions = require("./quest-actions").takePending(arena);
  // Actions emitted inside this tick also occur in progressEvents. Preserve
  // their order and include between-tick inputs exactly once in the same WAL batch.
  const progress = [];
  function appendEvent(event) {
    const actor = arena.players.get(event.playerId || event.eaterId);
    const profileId = actor?.profileId;
    const victim = arena.players.get(event.victimId);
    const action = { ...event, profileId,
      victimProfileId: victim?.profileId || victim?.departedProfileId,
      spouseOnArena: spouses.active(profileId) };
    spouses.winter(action, actor);
    progress.push(action);
  }
  if (inputActions.length) {
    const current = new Set(arena.progressEvents);
    for (const event of inputActions) if (!current.has(event)) appendEvent(event);
  }
  for (const event of arena.progressEvents) appendEvent(event);
  for (const event of events) appendEvent(event);
  // Sample passive timers together, rather than rewriting the entire save
  // separately at every player's staggered one-second anniversary.
  // Pickups, combat, rewards and life endings still commit immediately.
  const progressSecond = Math.floor(at / 1000),
    samplePassiveProgress = room.progressSecond !== progressSecond;
  room.progressSecond = progressSecond;
  if (samplePassiveProgress) {
    const ranked = [...arena.players.values()].filter(p => !p.dead && !p.isRemnant)
      .sort((a, b) => b.mass - a.mass || a.id.localeCompare(b.id));
    const questRanks = new Map();
    for (let i = 0; i < ranked.length; i++) questRanks.set(ranked[i].id, i + 1);
    // Emit in room order, independent of rank. Journal ordering is observable.
    for (const p of arena.players.values()) {
      if (p.dead || !p.profileId || p.isRemnant) continue;
      p.questSampleAt = at;
      progress.push({
        type: "questSample", profileId: p.profileId, lifeId: p.lifeId,
        food: p.questFoodCount, clanFood: p.clanFoodCount, rank: questRanks.get(p.id),
      });
    }
  }
  for (const p of arena.players.values())
    if (
      (samplePassiveProgress || p.lifeTimeSample?.lifeId !== p.lifeId) &&
      !p.dead &&
      p.profileId
    ) {
      const durationSeconds = Math.max(0, Math.floor((at - p.lifeStartedAt) / 1000));
      if (p.lifeTimeSample?.lifeId === p.lifeId && p.lifeTimeSample.seconds === durationSeconds)
        continue;
      progress.push({
        type: "lifeTime",
        profileId: p.profileId,
        lifeId: p.lifeId,
        durationSeconds,
        spouseOnArena: spouses.active(p.profileId),
      });
      p.lifeTimeSample = { lifeId: p.lifeId, seconds: durationSeconds };
    }
  for (const event of events)
    if (
      ((event.type === "absorbed" && event.victimDefeated !== false) ||
        event.type === "burned") &&
      !arena.players.get(event.victimId)?.isRemnant
    )
      progress.push({
        type: "lifeEnded",
        profileId: arena.players.get(event.victimId)?.profileId,
        lifeId: event.lifeId,
        durationSeconds: event.durationSeconds,
        durationMs: Math.max(0, Math.floor(at - arena.players.get(event.victimId).lifeStartedAt)),
        food: arena.players.get(event.victimId).questFoodCount,
        clanFood: arena.players.get(event.victimId).clanFoodCount,
        reason: event.type,
        killer: event.killer,
      });
  return {
    progress,
    events: events.map((event) => ({ ...event, arenaId: room.id })),
  };
}

module.exports = { stepRoom, prepareRoomStep, finishRoomStep };
