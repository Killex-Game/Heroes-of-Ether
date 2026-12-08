"use strict";
const {randomBytes} = require("node:crypto");
const { ArenaDirectory } = require("./arena-directory");
const { arenaName, groupForLevel } = require("./arena-names");
const { BoosterError } = require("../boosters/booster-catalog");
const REQUEST_HISTORY_MS = 90000;
const fail = (message, code, status = 409) =>
  Object.assign(new BoosterError(message, status), { code });
const expired = () => fail("Это подключение уже завершено. Нажми «Играть» ещё раз.", "RESERVATION_EXPIRED");

class ArenaRooms {
  constructor({ policy, now = Date.now, gameNow, connections, createRoom, holdRemnants = true, levelGroups = false, profileFor = () => null, recoveryRecordFor = () => null }) {
    this.now = now;
    this.gameNow = gameNow;
    this.connections = connections;
    this.returns = new Map();
    this.delegatedSessions = new Map();
    this.delegatedRooms = new Map();
    this.ownerTransports = new Map();
    this.createRoom = createRoom;
    this.holdRemnants = holdRemnants;
    this.profileFor = profileFor;
    this.recoveryRecordFor = recoveryRecordFor;
    this.directory = new ArenaDirectory({ policy, now, levelGroups });
    this.rooms = new Map();
    this.requests = new Map();
    this.preparing = new Map();
    this.lastRequestAt = -Infinity;
    this.unorderedThrough = -Infinity;
    this.ensureRooms();
  }
  ensureRooms() {
    for (const entry of this.directory.rooms.values()) {
      if (this.rooms.has(entry.id) || this.delegatedRooms.has(entry.id) || entry.status === "offline") continue;
      this.rooms.set(entry.id, this.createRoom(entry.id, entry.group));
      this.directory.markReady(entry.id);
    }
  }
  refresh() {
    const at = this.now();
    // Local rooms live with this process. Only a real owner heartbeat may
    // extend a delegated room's lease.
    for (const entry of this.directory.rooms.values()) {
      if (entry.status === "ready" && !this.delegatedRooms.has(entry.id)) entry.heartbeatAt = at;
      if (entry.status === "offline" && this.delegatedRooms.has(entry.id)) {
        this.closeTransport(entry.id);
        this.clearRecoveredOwner(entry.id, this.delegatedRooms.get(entry.id));
      }
    }
    this.directory.remnants.clear();
    if (this.holdRemnants) {
      // Admission and profile polls only need lingering bodies, not every
      // active player in every arena. Keep the existing expiry/death check.
      const gameAt = this.gameNow();
      for (const room of this.rooms.values())
        for (const id of room.arena.remnantIds) {
          const p = room.arena.players.get(id);
          if (p?.isRemnant && !p.dead && p.removeAt > gameAt + (room.clockOffset || 0))
            this.directory.remnants.set(id, room.id);
        }
    }
    for (const [player, id] of this.directory.playing) {
      if (this.connections.has(id) || this.returns.has(id) || this.delegatedSessions.has(id)) continue;
      this.directory.toLobby(player);
    }
    this.directory.sweep();
    this.directory.expand();
    this.ensureRooms();
    const cutoff = at - REQUEST_HISTORY_MS;
    for (const [key, record] of this.requests) {
      if (record.createdAt < cutoff) this.requests.delete(key);
      // Requests are appended in time order except when the wall clock goes
      // back. Once that entire period expires, the remaining prefix is ordered.
      else if (cutoff > this.unorderedThrough) break;
    }
  }
  enterLobby(id) {
    this.refresh();
    const result = this.directory.enterLobby(id);
    if (!result.ok) throw fail(result.message, result.code, 503);
  }
  group(id) { return groupForLevel(this.profileFor(id)?.level).id; }
  connectedProfileIds() {
    if (!this.delegatedSessions.size) return this.connections;
    const ids = new Set(this.connections.keys());
    for (const [id, session] of this.delegatedSessions) {
      const room = this.directory.rooms.get(session.arenaId);
      if (room?.workerLease === session.lease && room.status === "ready") ids.add(id);
    }
    return ids;
  }
  list(id) {
    this.refresh();
    return this.directory.list(id && this.directory.levelGroups ? this.group(id) : null);
  }
  memberArena(viewerId, memberId) {
    if (viewerId === memberId) return null;
    const viewer = this.profileFor(viewerId), member = this.profileFor(memberId);
    if (!viewer?.clanId || viewer.clanId !== member?.clanId || this.group(viewerId) !== this.group(memberId)) return null;
    const delegated = this.delegatedSessions.get(memberId);
    if (delegated && this.directory.rooms.get(delegated.arenaId)?.workerLease === delegated.lease)
      return delegated.arenaId;
    for (const [id, room] of this.rooms) {
      const entry = this.directory.rooms.get(id);
      if (entry?.status !== "ready" || (this.directory.levelGroups && entry.group !== this.group(viewerId))) continue;
      for (const player of room.arena.players.values())
        if (player.profileId === memberId && !player.dead && !player.isRemnant) return id;
    }
    return null;
  }
  validateReservation(input) {
    if (
      !input ||
      (input.clanMemberId != null && (typeof input.clanMemberId !== "string" || input.clanMemberId.length > 64 || !input.clanMemberId)) ||
      typeof input.requestId !== "string" ||
      !/^[a-f0-9-]{36}$/i.test(input.requestId || "") ||
      (input.preferredArenaId != null &&
        (typeof input.preferredArenaId !== "string" ||
          !/^arena-[1-9][0-9]*$/.test(input.preferredArenaId) ||
          !Number.isSafeInteger(Number(input.preferredArenaId.slice(6)))))
    )
      throw fail("Некорректный выбор арены.", "INVALID_ARENA", 400);
  }
  async reserveAfterLoadout(id, input, saveLoadout, checkAdmission) {
    this.validateReservation(input);
    const key = `${id}:${input.requestId}`;
    const recorded = this.requests.get(key);
    if (recorded?.cancelled && recorded.createdAt >= this.now() - REQUEST_HISTORY_MS) throw expired();
    const prior = this.preparing.get(key);
    if (prior) {
      if (prior.cancelled) throw expired();
      const before = prior.input;
      if ((before.preferredArenaId ?? null) !== (input.preferredArenaId ?? null) ||
          (before.clanMemberId ?? null) !== (input.clanMemberId ?? null) ||
          before.loadout.skinId !== input.loadout.skinId ||
          JSON.stringify(before.loadout.quickSlots) !== JSON.stringify(input.loadout.quickSlots))
        throw fail("Номер подключения уже использован.", "REQUEST_CONFLICT");
      return prior.promise;
    }
    const pending = {input, cancelled:false};
    this.preparing.set(key, pending);
    pending.promise = (async () => {
      try {
        await saveLoadout();
        if (pending.cancelled) throw expired();
        checkAdmission();
      } finally {
        this.preparing.delete(key);
      }
      return this.reserve(id, input);
    })();
    return pending.promise;
  }
  reserve(id, input) {
    this.validateReservation(input);
    this.enterLobby(id);
    const key = `${id}:${input.requestId}`;
    const previous = this.requests.get(key);
    if (previous?.cancelled) throw expired();
    if (this.preparing.has(key)) throw fail("Подключение уже выполняется.", "ARENA_ACTIVE");
    const player = this.directory.players.get(id);
    if (this.directory.levelGroups && player.state === "reserved" &&
        this.directory.rooms.get(player.arenaId)?.group !== this.group(id)) {
      this.directory.toLobby(player);
      throw fail("Уровень изменился. Выбери комнату снова.", "ARENA_LEVEL");
    }
    if (previous) {
      if (previous.preferredArenaId !== (input.preferredArenaId || null) || previous.clanMemberId !== (input.clanMemberId || null))
        throw fail("Номер подключения уже использован.", "REQUEST_CONFLICT");
      if (player.state === "reserved" && player.ticket === previous.result.ticket)
        return previous.result;
      throw expired();
    }
    if (this.connections.has(id) || this.delegatedSessions.has(id) || player.state === "playing")
      throw fail("Ты уже играешь в другой вкладке. Сначала выйди в лобби.", "ARENA_ACTIVE");
    if (player.state === "reserved")
      throw fail("Подключение уже выполняется в другой вкладке.", "ARENA_ACTIVE");
    const memberArena = input.clanMemberId ? this.memberArena(id, input.clanMemberId) : null;
    if (input.clanMemberId && !memberArena)
      throw fail("Соклановец уже вышел с арены или находится в другой зоне по уровню.", "CLAN_ARENA_UNAVAILABLE");
    const reservation = this.directory.reserve(id, memberArena || input.preferredArenaId, this.group(id), !!input.clanMemberId);
    if (!reservation.ok)
      throw fail(reservation.message || "Не удалось выбрать арену.", reservation.code, reservation.code === "ARENA_LEVEL" ? 409 : 503);
    this.ensureRooms();
    player.requestId = input.requestId;
    player.clanMemberId = input.clanMemberId || null;
    const result = {
      arenaId: reservation.arenaId,
      name: this.directory.rooms.get(reservation.arenaId)?.name || arenaName(reservation.arenaId),
      ticket: reservation.ticket,
      expiresAt: reservation.expiresAt,
      wsPath: `/ws/${reservation.arenaId}`,
      redirected: reservation.redirected,
    };
    this.rememberRequest(key, {
      preferredArenaId: input.preferredArenaId || null,
      clanMemberId: input.clanMemberId || null,
      result,
    });
    return result;
  }
  rememberRequest(key, record) {
    const createdAt = this.now();
    if (createdAt < this.lastRequestAt)
      this.unorderedThrough = Math.max(this.unorderedThrough, this.lastRequestAt);
    this.lastRequestAt = createdAt;
    record.createdAt = createdAt;
    this.requests.set(key, record);
  }
  cancel(id, requestId) {
    this.refresh();
    if (typeof requestId !== "string" || requestId.length !== 36) return { ok: true };
    const key = `${id}:${requestId}`;
    const held = this.returns.get(id);
    if (held?.requestId === requestId) held.ticket = null;
    const pending = this.preparing.get(key);
    if (pending) {
      pending.cancelled = true;
      if (!this.requests.has(key)) this.rememberRequest(key, {cancelled:true});
    }
    const player = this.directory.players.get(id);
    if (player?.state === "reserved" && player.requestId === requestId)
      this.directory.toLobby(player);
    return { ok: true };
  }
  attachOwner(arenaId) {
    const room = this.directory.rooms.get(arenaId);
    if (!room || this.delegatedRooms.has(arenaId) || this.directory.roomMembers.has(arenaId) ||
        this.rooms.get(arenaId)?.arena.players.size ||
        [...this.directory.remnants.values()].includes(arenaId)) throw Error("Arena is not available for delegation");
    if (room.status === "ready") this.directory.markOffline(arenaId, room.workerLease);
    const lease = this.directory.markReady(arenaId);
    this.rooms.delete(arenaId);
    this.delegatedRooms.set(arenaId, lease);
    return lease;
  }
  adoptRoom(arenaId, lease, room) {
    const entry = this.directory.rooms.get(arenaId);
    if (this.delegatedRooms.get(arenaId) !== lease || entry?.status !== "offline" ||
        this.ownerTransports.has(arenaId) || this.rooms.has(arenaId) || room.id !== arenaId)
      throw Error("Only a fenced room can be adopted");
    const members = new Map();
    for (const p of room.arena.players.values()) {
      if (p.isRemnant) continue;
      const seat = this.delegatedSessions.get(p.profileId);
      const profile = this.profileFor(p.profileId);
      const life = p.dead ? profile?.progress.lastLife : profile?.progress.session;
      if (!seat || seat.arenaId !== arenaId || seat.lease !== lease || members.has(p.profileId) ||
          life?.id !== p.lifeId || this.connections.has(p.profileId))
        throw Error("Recovered player does not match the recorded seat and life");
      members.set(p.profileId, p);
    }
    for (const [id, seat] of this.delegatedSessions) {
      if (seat.arenaId === arenaId && seat.lease === lease && !members.has(id))
        throw Error("Incomplete recovered roster");
    }
    this.directory.markReady(arenaId);
    this.delegatedRooms.delete(arenaId);
    this.rooms.set(arenaId, room);
    const deadline = this.now() + 60000;
    for (const [id, p] of members) {
      this.delegatedSessions.delete(id);
      this.directory.enterLobby(id);
      const player = this.directory.players.get(id);
      Object.assign(player, {state: "playing", arenaId, ticket: null, expiresAt: null});
      this.directory.playing.set(player, id);
      this.returns.set(id, {room, player: p, deadline, requestId: null, ticket: null});
    }
    if (members.size) this.directory.roomMembers.set(arenaId, {members: members.size, active: members.size});
  }
  returnSeat(id, input) {
    this.validateReservation(input);
    const slot = this.returns.get(id);
    if (!slot || this.now() >= slot.deadline) throw expired();
    if (slot.requestId !== input.requestId || !slot.ticket) {
      slot.ticket = randomBytes(32).toString("base64url");
      slot.requestId = input.requestId;
    }
    const arenaId = slot.room.id;
    return {arenaId, wsPath: "/ws/" + arenaId, name: this.directory.rooms.get(arenaId).name,
      ticket: slot.ticket, expiresAt: slot.deadline, resumed: true, redirected: false};
  }
  returningPlayer(id, arenaId, ticket) {
    const slot = this.returns.get(id);
    if (!slot || this.now() >= slot.deadline || slot.room.id !== arenaId || !ticket ||
        slot.ticket !== ticket || this.connections.has(id)) return null;
    return slot.player;
  }
  registerTransport(arenaId, lease, port) {
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !lease ||
        this.delegatedRooms.get(arenaId) !== lease || this.ownerTransports.has(arenaId))
      throw Error("The room transport needs its current owner");
    this.ownerTransports.set(arenaId, {lease, port, sockets:new Set()});
  }
  disconnectTransports() {
    for (const route of this.ownerTransports.values()) {
      for (const socket of route.sockets) socket.destroy();
    }
  }
  closeTransport(arenaId) {
    const route = this.ownerTransports.get(arenaId);
    this.ownerTransports.delete(arenaId);
    if (route) for (const socket of route.sockets) socket.destroy();
  }
  transportFor(arenaId, id, ticket) {
    this.refresh();
    const route = this.ownerTransports.get(arenaId), seat = this.directory.players.get(id);
    if (!route || this.directory.rooms.get(arenaId)?.workerLease !== route.lease ||
        !ticket || seat?.state !== "reserved" || seat.arenaId !== arenaId || seat.ticket !== ticket) return null;
    return route;
  }
  fenceOwner(arenaId, lease) {
    if (!lease || this.delegatedRooms.get(arenaId) !== lease) return false;
    this.closeTransport(arenaId);
    this.directory.markOffline(arenaId, lease);
    if (this.recoveryRecordFor(arenaId)?.epoch === lease) {
      this.clearRecoveredOwner(arenaId, lease);
      return true;
    }
    // Unsettled sessions stay pinned until their progress writer has drained.
    for (const session of this.delegatedSessions.values()) if (session.lease === lease) return true;
    this.delegatedRooms.delete(arenaId);
    return true;
  }
  clearRecoveredOwner(arenaId, lease) {
    // The coordinator's profile journal closes an epoch after settling its final
    // frame, outstanding casts and lives. A worker message alone cannot release it.
    const record = this.recoveryRecordFor(arenaId);
    if (record?.status !== "CLOSED" || record.epoch !== lease || record.roomId !== arenaId ||
        this.delegatedRooms.get(arenaId) !== lease || this.directory.rooms.get(arenaId)?.status !== "offline") return;
    const owned = new Set(record.profiles);
    const pinned = [];
    for (const [id, session] of this.delegatedSessions) {
      if (session.arenaId !== arenaId || session.lease !== lease) continue;
      if (!owned.has(id)) return;
      pinned.push(id);
    }
    for (const id of pinned) this.delegatedSessions.delete(id);
    this.delegatedRooms.delete(arenaId);
  }
  claim(id, arenaId, ticket, ownerLease = undefined) {
    this.refresh();
    if (this.delegatedRooms.get(arenaId) !== ownerLease || this.delegatedSessions.has(id)) return false;
    const player = this.directory.players.get(id);
    if (!player || player.state !== "reserved" || player.arenaId !== arenaId ||
        typeof ticket !== "string" || player.ticket !== ticket) return false;
    const room = this.directory.rooms.get(arenaId);
    if (player.clanMemberId && this.memberArena(id, player.clanMemberId) !== arenaId) {
      this.directory.toLobby(player);
      return false;
    }
    if (this.directory.levelGroups && room?.group !== this.group(id)) {
      this.directory.toLobby(player);
      return false;
    }
    return this.directory.confirm(id, ticket, ownerLease === undefined ? room?.workerLease : ownerLease, this.group(id)).ok;
  }
  // Called by the coordinator after identifying the owner over its private channel.
  // The handle identifies this connection, including across late close callbacks.
  claimDelegated(id, arenaId, ticket, ownerLease, handle) {
    if (!ownerLease || !handle || !this.claim(id, arenaId, ticket, ownerLease)) return false;
    this.delegatedSessions.set(id, {handle, lease:ownerLease, arenaId});
    return true;
  }
  releaseDelegated(id, handle) {
    const session = this.delegatedSessions.get(id);
    if (!handle || session?.handle !== handle) return false;
    if (this.directory.rooms.get(session.arenaId)?.status === "offline" &&
        this.recoveryRecordFor(session.arenaId)?.epoch === session.lease) {
      this.clearRecoveredOwner(session.arenaId, session.lease);
      return !this.delegatedSessions.has(id);
    }
    this.delegatedSessions.delete(id);
    this.directory.leaveArena(id);
    if (this.directory.rooms.get(session.arenaId)?.status === "offline") this.fenceOwner(session.arenaId, session.lease);
    return true;
  }
  release(id) {
    if (!this.delegatedSessions.has(id)) this.directory.leaveArena(id);
  }
}
module.exports = { ArenaRooms };
