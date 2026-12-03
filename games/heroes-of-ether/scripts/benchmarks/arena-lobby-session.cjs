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
function lobbySession(client, setup, onFrame) {
  const base = new URL(setup.url);
  if (base.hostname !== "127.0.0.1" || base.protocol !== "ws:") throw Error("Expected local test arena");
  const origin = base.origin.replace("ws:", "http:");
  const headers = { Cookie: sessionCookie + "=" + setup.token, Origin: origin };
  const metrics = { reservations: 0, welcomes: 0, results: 0, returned: 0,
    errors: 0, lastError: null, maxResultToFrameMs: 0 };
  let lastLifeId, resultAt, returning = false, closingAfterResult;

  async function post(path, body) {
    return fetch(origin + path, { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  }

  async function enter() {
    const requestId = randomUUID();
    let socket;
    try {
      const body = { requestId, preferredArenaId: setup.roomId };
      const path = "/api/arena-reservations";
      // Lost HTTP responses use the same request id as the browser retry.
      const response = await post(path, body).catch(() => post(path, body));
      const seat = await response.json();
      if (!response.ok) throw Error("Reservation HTTP " + response.status + ": " + (seat.code || seat.error || "unknown"));
      if (!/^arena-[1-9]\d*$/.test(seat.arenaId) || seat.wsPath !== "/ws/" + seat.arenaId || !seat.ticket)
        throw Error("Invalid arena reservation");
      metrics.reservations++;
      client.roomId = seat.arenaId;
      client.sortedIds = client.visibleIds = client.serial = client.x = client.y = undefined;
      client.potionPending = false;
      client.potionLife = undefined;
      socket = new WebSocket(base.origin + seat.wsPath,
        [process.env.LOAD_PROTOCOL || wire.PROTOCOL, wire.LIFE_PROFILE_PROTOCOL, "ticket." + seat.ticket], { headers });
      client.ws = socket;
      return await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error("Arena welcome timeout")), 10000);
        const finish = () => clearTimeout(timeout);
        let welcomed = false;
        socket.once("close", () => {
          finish();
          if (!welcomed) reject(Error("Socket closed before welcome"));
          else if (socket === closingAfterResult) closingAfterResult = undefined;
          else {
            metrics.errors++;
            metrics.lastError = "Unexpected arena disconnect";
          }
        });
        socket.once("error", err => { finish(); reject(err); });
        socket.on("message", raw => {
          if (socket !== client.ws) return;
          const frame = JSON.parse(raw);
          if (frame.type === "welcome") {
            welcomed = true;
            finish();
            metrics.welcomes++;
            resolve({ playerId: frame.id, roomId: seat.arenaId });
          }
          if (frame.type === "state" && resultAt !== undefined) {
            metrics.returned++;
            metrics.maxResultToFrameMs = Math.max(metrics.maxResultToFrameMs, performance.now() - resultAt);
            resultAt = undefined;
            returning = false;
          }
          onFrame(raw, frame);
        });
      });
    } catch (error) {
      socket?.terminate();
      await post("/api/arena-reservations/cancel", { requestId }).then(r => r.arrayBuffer()).catch(() => {});
      throw error;
    }
  }

  async function finishLife(frame) {
    if (returning || frame.result.id === lastLifeId) return;
    returning = true;
    try {
      if (frame.profile?.id !== setup.profileId || frame.profile?.progress?.lastLife?.id !== frame.result.id)
        throw Error("Completed life and delivered profile differ");
      lastLifeId = frame.result.id;
      metrics.results++;
      const old = client.ws;
      closingAfterResult = old;
      const closing = once(old, "close", { signal: AbortSignal.timeout(10000) });
      old.close();
      await closing;
      // Allow one second to read the result and choose the next arena.
      await delay(1000);
      resultAt = client.lastLifeEndAt;
      await enter();
    } catch (error) {
      metrics.errors++;
      metrics.lastError = error.message;
    }
  }
  return { enter, finishLife, metrics, transitioning: () => returning };
}

module.exports = { lobbySession };
