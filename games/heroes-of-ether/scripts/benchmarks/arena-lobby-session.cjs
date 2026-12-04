"use strict";

const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { performance } = require("node:perf_hooks");
const { setTimeout: delay } = require("node:timers/promises");
const WebSocket = require("ws");
const wire = require("../../public/shared/arena-wire");
const { sessionCookie } = require("../../public/shared/platform-contract");

// The ordinary browser leaves its socket after the result screen. A new
// reservation is necessary even if the next battle is in the same room.
function lobbySession(client, setup, onFrame, onReturn) {
  const base = new URL(setup.url);
  if (base.hostname !== "127.0.0.1" || base.protocol !== "ws:") throw Error("Expected local test arena");
  const origin = base.origin.replace("ws:", "http:");
  const headers = { Cookie: sessionCookie + "=" + setup.token, Origin: origin };
  const entryMode = process.env.LOAD_ARENA_ENTRY || "baseline";
  // The shipped picker waits once. A second wait is an explicit benchmark variant.
  const maxEntryWaits = Number(process.env.LOAD_ENTRY_WAITS ?? 1);
  if (![1, 2].includes(maxEntryWaits)) throw Error("Expected one or two entry waits");
  const requestAchievementValues = process.env.LOAD_PROFILE_ACHIEVEMENTS === "1";
  if (!["baseline","browser","browser-before-backoff"].includes(entryMode)) throw Error("Unknown arena entry mode");
  const audit = require("./load-ack-audit.cjs").createAckAudit(setup.token);
  const metrics = { reservations: 0, welcomes: 0, results: 0, returned: 0, setupRateLimits: 0,
    profileReads: 0, catalogDownloads: 0, profileBytes: 0, achievementLists: 0, compactAchievementLists: 0,
    preparedLoadouts: 0, prepareBytes: 0, prepareRateLimits: 0, setupPrepareRateLimits: 0,
    compactLoadouts: 0, combinedEntries: 0, entryPostAttempts: 0, verifiedArenaProfiles: 0,
    refusedReturns: 0, retriesAfterRefusal: 0, recoveredAfterRefusal: 0, secondWaits: 0, recoveredAfterSecondWait: 0,
    errors: 0, lastError: null, returnStage: null, failedReturn: null, maxResultToFrameMs: 0 };
  let lastLifeId, resultAt, returning = false, closingAfterResult, catalogVersion;
  let achievementTemplate, stageStarted;
  function stage(name) {
    if (!returning) return;
    metrics.returnStage = name;
    stageStarted = performance.now();
  }
  function failedReturn(error) {
    if (!returning || metrics.failedReturn) return;
    metrics.failedReturn = { stage: metrics.returnStage, elapsedMs: performance.now() - stageStarted,
      message: error.message };
  }

  async function post(path, body) {
    if (!path.endsWith("/cancel")) metrics.entryPostAttempts++;
    return fetch(origin + path, { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  }

  async function prepare(profile) {
    stage("loadout");
    const body = {skinId:profile.skinId,quickSlots:profile.quickSlots || [],requestId:randomUUID()};
    if (process.env.LOAD_ENTRY_ACK === "1") body.response = "arena-entry";
    const send = () => post("/api/profile/loadout",body);
    let response = await send().catch(send);
    for (let retry=0; response.status===429 && !metrics.welcomes && retry<3; retry++) {
      const seconds=Number(response.headers.get("Retry-After"));
      if (!(seconds>0 && seconds<=60)) break;
      metrics.setupPrepareRateLimits++;
      await response.arrayBuffer();
      await delay(seconds*1000);
      response = await send();
    }
    const text = await response.text();
    metrics.prepareBytes += Buffer.byteLength(text);
    if (response.status===429) metrics.prepareRateLimits++;
    const result=JSON.parse(text);
    if (!response.ok) throw Error("Loadout HTTP "+response.status+": "+(result.code || result.error));
    if (result.savedLoadout) {
      if (!body.response || result.profile || result.savedLoadout.profileId !== profile.id || !Number.isSafeInteger(result.savedLoadout.revision))
        throw Error("Unexpected loadout acknowledgement");
      metrics.compactLoadouts++;
    } else if (result.profile?.id!==profile.id || result.profile.skinId!==body.skinId ||
        JSON.stringify(result.profile.quickSlots)!==JSON.stringify(body.quickSlots)) throw Error("Different prepared arena loadout");
    metrics.preparedLoadouts++;
    audit(body.requestId,"arena:loadout");
    return result.savedLoadout;
  }

  async function enter() {
    const requestId = randomUUID();
    const loadAt = performance.now();
    stage("profile");
    // Both initial entry and revealLobby() load the authenticated player first.
    const profileResponse = await fetch(origin + "/api/profile", {
      headers: { ...headers, "X-Killex-Profile": setup.profileId,
        ...(requestAchievementValues ? { "X-Killex-Achievements": achievementTemplate?.version || "a1" } : {}),
        ...(catalogVersion ? { "X-Killex-Catalog": catalogVersion } : {}) },
      signal: AbortSignal.timeout(10000),
    });
    const text = await profileResponse.text();
    const snapshot = JSON.parse(text);
    if (!profileResponse.ok || snapshot.profile?.id !== setup.profileId)
      throw Error("Lobby profile HTTP " + profileResponse.status + ": " + (snapshot.code || "invalid profile"));
    if (snapshot.catalog) {
      catalogVersion = snapshot.catalogVersion;
      metrics.catalogDownloads++;
    } else if (!catalogVersion || snapshot.catalogVersion !== catalogVersion) {
      throw Error("Lobby returned an unknown catalog version");
    }
    if (requestAchievementValues) {
      if (Array.isArray(snapshot.profile.progress?.achievements)) {
        const rows = snapshot.profile.progress.achievements;
        achievementTemplate = snapshot.achievementVersion ? { version: snapshot.achievementVersion, rows } : null;
        metrics.achievementLists++;
      } else {
        const values = snapshot.achievementValues;
        if (!achievementTemplate || achievementTemplate.version !== snapshot.achievementVersion ||
            !Array.isArray(values) || values.length !== achievementTemplate.rows.length ||
            !values.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite))) {
          throw Error("Lobby returned unknown achievement definitions or invalid counters");
        }
        snapshot.profile.progress.achievements = achievementTemplate.rows.map((row, i) => ({
          ...row, value: values[i][0], claimed: values[i][1],
        }));
        metrics.compactAchievementLists++;
      }
    }
    metrics.profileReads++;
    metrics.profileBytes += Buffer.byteLength(text);
    const combined = entryMode === "browser" && process.env.LOAD_COMBINED_ENTRY === "1" && snapshot.supportsArenaEntry;
    let prepared = entryMode !== "baseline" && !combined && await prepare(snapshot.profile);
    const requestedAt = performance.now(), lobbyProfileMs = requestedAt - loadAt;
    let socket, cancelOnError = true, lostResponse = false, waits = 0;
    try {
      const body = { requestId, preferredArenaId: setup.roomId };
      if (combined) {
        body.profileId = snapshot.profile.id;
        body.loadout = {skinId:snapshot.profile.skinId,quickSlots:snapshot.profile.quickSlots || []};
      }
      const path = combined ? "/api/arena-entry" : "/api/arena-reservations";
      stage(combined ? "combined-entry" : "reservation");
      // Lost HTTP responses use the same request id as the browser retry.
      let response = await post(path, body).catch(() => {
        lostResponse = true;
        return post(path, body);
      });
      // A single loopback source can fill the admission budget while setting
      // up a large fixture. Record it; in-play re-entry keeps browser behavior.
      for (let retry = 0; response.status === 429 && !metrics.welcomes && retry < 3; retry++) {
        const seconds = Number(response.headers.get("Retry-After"));
        if (!(seconds > 0 && seconds <= 60)) break;
        metrics.setupRateLimits++;
        await response.arrayBuffer();
        await delay(seconds * 1000);
        response = await post(path, body);
      }
      if (metrics.welcomes && response.status===429) {
        metrics.refusedReturns++;
        while (entryMode === "browser" && !lostResponse && response.status === 429 && waits < maxEntryWaits) {
          const seconds = Number(response.headers.get("Retry-After"));
          if (!(seconds > 0 && seconds <= 2)) break;
          waits++;
          metrics.retriesAfterRefusal++;
          if (waits === 2) metrics.secondWaits++;
          await response.arrayBuffer();
          await delay(Math.max(seconds, waits) * 1000 + Math.random() * 500 * waits);
          response = await post(path,body).catch(() => {
            lostResponse=true;
            return post(path,body);
          });
        }
      }
      if (response.status === 429 && !lostResponse) cancelOnError = false;
      const seat = await response.json();
      if (!response.ok) throw Error("Reservation HTTP " + response.status + ": " + (seat.code || seat.error || "unknown"));
      if (!/^arena-[1-9]\d*$/.test(seat.arenaId) || seat.wsPath !== "/ws/" + seat.arenaId || !seat.ticket)
        throw Error("Invalid arena reservation");
      if (combined) {
        prepared = {profileId:snapshot.profile.id, revision:snapshot.profile.revision};
        metrics.combinedEntries++;
        metrics.preparedLoadouts++;
        audit(requestId, "arena:loadout");
      }
      const reservedAt = performance.now();
      metrics.reservations++;
      client.roomId = seat.arenaId;
      client.sortedIds = client.visibleIds = client.serial = client.x = client.y = undefined;
      client.potionPending = false;
      client.potionLife = undefined;
      stage("welcome");
      socket = new WebSocket(base.origin + seat.wsPath,
        [process.env.LOAD_PROTOCOL || wire.PROTOCOL, ...(wire.LIFE_PROFILE_PROTOCOL ? [wire.LIFE_PROFILE_PROTOCOL] : []),
          "ticket." + seat.ticket], { headers });
      client.ws = socket;
      return await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error("Arena welcome timeout")), 10000);
        const finish = () => clearTimeout(timeout);
        let welcomed = false, welcomedAt, profileVerified = false;
        socket.once("close", () => {
          finish();
          if (!welcomed) reject(Error("Socket closed before welcome"));
          else if (socket === closingAfterResult) closingAfterResult = undefined;
          else {
            metrics.errors++;
            metrics.lastError = "Unexpected arena disconnect";
            if (socket === client.ws) failedReturn(new Error(metrics.lastError));
          }
        });
        socket.once("error", err => { finish(); reject(err); });
        socket.on("message", raw => {
          if (socket !== client.ws) return;
          const frame = JSON.parse(raw);
          if (prepared && !profileVerified && frame.type === "profile" && frame.profile) {
            if (frame.profile.id !== prepared.profileId || frame.profile.revision < prepared.revision ||
                frame.profile.skinId !== snapshot.profile.skinId ||
                JSON.stringify(frame.profile.quickSlots) !== JSON.stringify(snapshot.profile.quickSlots)) {
              metrics.errors++;
              metrics.lastError = "Different first arena profile after saving a loadout";
              failedReturn(new Error(metrics.lastError));
              socket.terminate();
              return;
            }
            metrics.verifiedArenaProfiles++;
            profileVerified = true;
          }
          if (frame.type === "welcome") {
            welcomed = true;
            welcomedAt = performance.now();
            finish();
            metrics.welcomes++;
            stage("first-frame");
            resolve({ playerId: frame.id, roomId: seat.arenaId });
          }
          if (welcomed && frame.type === "state" && resultAt !== undefined) {
            const now = performance.now();
            metrics.returned++;
            if (waits) metrics.recoveredAfterRefusal++;
            if (waits === 2) metrics.recoveredAfterSecondWait++;
            metrics.maxResultToFrameMs = Math.max(metrics.maxResultToFrameMs, now - resultAt);
            onReturn({ lobbyProfile: lobbyProfileMs, reservation: reservedAt - requestedAt, welcome: welcomedAt - reservedAt,
              firstFrame: now - welcomedAt, requestToFrame: now - requestedAt, resultToFrame: now - resultAt });
            resultAt = undefined;
            returning = false;
            metrics.returnStage = null;
          }
          onFrame(raw, frame);
        });
      });
    } catch (error) {
      failedReturn(error);
      socket?.terminate();
      if (cancelOnError)
        await post("/api/arena-reservations/cancel", { requestId }).then(r => r.arrayBuffer()).catch(() => {});
      throw error;
    }
  }

  async function finishLife(frame) {
    if (returning || frame.result.id === lastLifeId) return;
    returning = true;
    metrics.failedReturn = null;
    stage("life-result");
    try {
      if (frame.profile?.id !== setup.profileId || frame.profile?.progress?.lastLife?.id !== frame.result.id)
        throw Error("Completed life and delivered profile differ");
      lastLifeId = frame.result.id;
      metrics.results++;
      const endedAt = client.lastLifeEndAt;
      const old = client.ws;
      // The browser keeps the arena socket open while the player reads the
      // result. Queued action replies can still arrive on that connection.
      await delay(1000);
      closingAfterResult = old;
      stage("close-socket");
      const closing = once(old, "close", { signal: AbortSignal.timeout(10000) });
      old.close();
      await closing;
      resultAt = endedAt;
      await enter();
    } catch (error) {
      failedReturn(error);
      metrics.errors++;
      metrics.lastError = error.message;
    }
  }
  return { enter, finishLife, metrics, transitioning: () => returning };
}

module.exports = { lobbySession };
