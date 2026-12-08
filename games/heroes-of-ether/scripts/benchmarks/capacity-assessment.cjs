"use strict";
// Diagnostic targets, not a certification of browser FPS or long-run stability.
const PHASES = ["move", "split", "feed", "boosters", "combined"];
const LOBBY_ACTIONS = ["profile", "rankings", "social-view", "loadout", "purchase"];
const TARGETS = Object.freeze({ updatesHz: 19, tickP95Ms: 100, stateGapP99Ms: 150, lobbyP95Ms: 1000, actionP95Ms: 500 });

function requiredRoomBoosters() {
  return [...require("../../src/server/boosters/booster-catalog").BOOSTERS.values()]
    .filter(booster => booster.ready && booster.tier !== "potion")
    .map(booster => booster.id);
}

function assessCapacity(rows, summary) {
  const problems = [];
  const boosterIds = requiredRoomBoosters();
  if (summary.code !== 0 || summary.failure) problems.push("run-not-completed");
  if (summary.mode === "database" && summary.databaseVerification?.matched !== true)
    problems.push("database-consistency-unverified");
  // A soak run consists of consecutive mixed minutes, not the five diagnostic
  // phases. Judge EVERY requested window without averaging away a slow minute.
  const mixed = summary.mixedMinutes !== undefined && summary.mixedMinutes !== 0;
  const validMixed = Number.isInteger(summary.mixedMinutes) && summary.mixedMinutes > 0 &&
    summary.mixedMinutes <= 120 && summary.phaseSeconds === 60;
  if (mixed && !validMixed) problems.push("mixed-window-configuration");
  if (mixed && validMixed && rows.length !== summary.mixedMinutes) problems.push("mixed-window-count");
  if(summary.realistic) {
    const actions={};for(const row of rows)for(const [key,count] of Object.entries(row.lobby?.actions||{}))actions[key]=(actions[key]||0)+count;
    for(const name of require('./realistic-lobby-plan.cjs').required(summary.alchemy))if(!(actions[name]>0))problems.push('missing-realistic-action:'+name);
  }
  if(summary.alchemy)for(const potion of require('../../public/shared/alchemy-rules').potions)
    if(!rows.some(row=>row.usedByType?.[potion.boosterId]>0))problems.push('missing-potion:'+potion.id);
  if(summary.requiresActiveClanQuests && !rows.some(row=>row.clanQuests?.contributions>0))
    problems.push('clan-quest-contribution-unverified');
  const requested = mixed && validMixed
    ? Array.from({ length: summary.mixedMinutes }, (_, index) => ({ name: "combined", index }))
    : PHASES.map(name => ({ name }));
  const phases = requested.map(({ name, index }) => {
    const window = index !== undefined;
    const matches = window ? (rows[index]?.phase === name ? [rows[index]] : []) : rows.filter(row => row.phase === name);
    const issues = [], row = matches[0];
    if (matches.length !== 1) issues.push("phase-missing-or-duplicated");
    const max = (value, limit, label) => {
      if (!Number.isFinite(value) || value > limit) issues.push(label);
    };
    if (row) {
      if(summary.requiresActiveClanQuests && !(row.clanQuests?.active>0 && row.clanQuests?.eligible>0))
        issues.push('clan-quests-not-active');
      if(summary.realistic && name==='combined' && (!(row.inputs?.accepted?.split>0)||!(row.inputs?.accepted?.feed>0)))
        issues.push('split-feed-not-executed');
      if (window && (!Number.isFinite(row.elapsed) || row.elapsed < 60000)) issues.push("mixed-window-duration");
      // Fast snapshots of a paused simulation are not successful gameplay.
      if (!row.persistence || row.persistence.pausedSamples !== 0 || row.persistence.end?.paused !== false)
        issues.push("progress-paused-or-unverified");
      if (["boosters", "combined"].includes(name)) {
        const missingBoosters = boosterIds.filter(id => !(Number.isFinite(row.usedByType?.[id]) && row.usedByType[id] > 0));
        if (missingBoosters.length) {
          issues.push("booster-coverage", ...missingBoosters.map(id => "missing-booster:" + id));
        }
        if (!(row.actionRequests > 0) || !Number.isFinite(row.actionPending))
          issues.push("action-latency-unverified");
        max(row.actionLatencyP95Max ?? row.actionLatencyMs?.p95, TARGETS.actionP95Ms, "action-delay");
        max(row.successfulActionLatencyP95Max ?? row.successfulActionLatencyMs?.p95, TARGETS.actionP95Ms, "successful-action-delay");
        max(row.oldestPendingActionMs, 1000, "pending-action-delay");
      }
      if (summary.profileWorker && (!row.profileWorker?.jobs || row.profileWorker.failures !== 0))
        issues.push("profile-worker-not-active");
      if (summary.eventArena) {
        const event = row.eventArena;
        if (event?.kind !== summary.eventArena.kind || event.connected !== summary.eventArena.clients ||
            event.frameRecipients !== summary.eventArena.clients || !(event.frames > 0) ||
            !Number.isFinite(event.frameGapP99Ms) || event.decodeErrors !== 0)
          issues.push("event-arena-transport");
        else if (!(event.accepted?.split > 0) || !(event.accepted?.feed > 0) ||
            !(event.casts > 0) || !(event.chat > 0) || !(event.emotes > 0))
          issues.push("event-arena-action-coverage");
      }
      if (summary.ordinarySocial && (!row.rooms?.length || row.rooms.some(room =>
          !(room.social?.chatAccepted > 0) || !(room.social?.chatDelivered > 0) ||
          !(room.social?.emoteDelivered > 0))))
        issues.push("ordinary-arena-social-coverage");
      if (row.connections !== summary.players) issues.push("connections");
      if (!Number.isFinite(row.updatesPerClient) || row.updatesPerClient < TARGETS.updatesHz)
        issues.push("state-frequency");
      if (window) {
        if (!Array.isArray(row.rooms) || !row.rooms.length ||
            row.rooms.some(room => !Number.isFinite(room?.minimumHz) || room.minimumHz < TARGETS.updatesHz))
          issues.push("slowest-ordinary-client");
        if (summary.eventArena) {
          const eventHz = row.eventArena?.minimumHz;
          if (!Number.isFinite(eventHz) || eventHz < TARGETS.updatesHz) issues.push("slowest-event-client");
          max(row.eventArena?.frameGapP99Ms, TARGETS.stateGapP99Ms, "event-state-delay");
          if (row.eventArena?.rejoinErrors > 0) issues.push("event-reentry");
        }
      }
      if (Number.isInteger(summary.rooms) && summary.rooms > 1) {
        const rooms = row.rooms;
        if (!Array.isArray(rooms) || rooms.length !== summary.rooms ||
            new Set(rooms.map(room => room?.roomId)).size !== summary.rooms ||
            rooms.some(room => typeof room?.roomId !== "string" || room.connections !==
              (room.roomId === "arena-" + summary.rooms ? summary.lastRoomPlayers ?? summary.perRoom : summary.perRoom)))
          issues.push("per-room-occupancy-unverified");
        else if (rooms.some(room => !Number.isFinite(room.updatesPerClient) || room.updatesPerClient < TARGETS.updatesHz))
          issues.push("per-room-state-frequency");
      }
      max(row.tickGaps?.p95, TARGETS.tickP95Ms, "tick-delay");
      max(row.clientGapP99Max ?? row.clientGaps?.p99, TARGETS.stateGapP99Ms, "state-delay");
      if (summary.lobby > 0) {
        if(summary.lastRoomPlayers && row.lobby?.activeClients !== summary.lobby) issues.push("lobby-cohort-incomplete");
        if (row.lobby?.clients !== summary.lobby || !(row.lobby?.success > 0)) issues.push("lobby-unverified");
        max(row.lobby?.latencyMs?.p95, TARGETS.lobbyP95Ms, "lobby-delay");
        if (!row.lobby?.errors || Object.values(row.lobby.errors).some(count => count !== 0)) issues.push("lobby-errors");
        if (summary.mixedSocial && (!(row.lobby?.actions?.gift > 0) || !(row.lobby?.actions?.["gift-read"] > 0)))
          issues.push("social-write-coverage");
        // Reads can remain quick while all modifying requests are stuck.
        // After all six account bonuses, the driver uses daily-reward in that slot.
        const actions = row.lobby?.actions;
        if (LOBBY_ACTIONS.some(action => !(actions?.[action] > 0)) ||
            !((actions?.["account-bonus"] || 0) + (actions?.["daily-reward"] || 0) > 0))
          issues.push("lobby-action-coverage");
      }
    }
    return { phase: name, ...(window ? { window: index + 1 } : {}), meetsTargets: issues.length === 0, issues };
  });
  return { targets: TARGETS, shortRunMeetsTargets: problems.length === 0 && phases.every(p => p.meetsTargets),
    problems, phases, scope: "Server and WebSocket clients only; no browser rendering or long-duration guarantee." };
}
module.exports = { assessCapacity, TARGETS, requiredRoomBoosters };
