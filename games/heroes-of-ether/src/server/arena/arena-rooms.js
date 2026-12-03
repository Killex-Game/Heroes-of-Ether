"use strict";
const { ArenaDirectory } = require("./arena-directory");
const { arenaName, groupForLevel } = require("./arena-names");
const { BoosterError } = require("../boosters/booster-catalog");
const REQUEST_HISTORY_MS = 90000;
const fail = (message, code, status = 409) =>
  Object.assign(new BoosterError(message, status), { code });

class ArenaRooms {
  constructor({ policy, now = Date.now, gameNow, connections, createRoom, holdRemnants = true, levelGroups = false, profileFor = () => null }) {
    this.now = now;
    this.gameNow = gameNow;
    this.connections = connections;
    this.awaitingSocket = new Set();
    this.createRoom = createRoom;
    this.holdRemnants = holdRemnants;
    this.profileFor = profileFor;
    this.directory = new ArenaDirectory({ policy, now, levelGroups });
    this.rooms = new Map();
    this.requests = new Map();
    this.lastRequestAt = -Infinity;
    this.unorderedThrough = -Infinity;
    this.ensureRooms();
  }
  ensureRooms() {
    for (const entry of this.directory.rooms.values()) {
      if (this.rooms.has(entry.id)) continue;
      this.rooms.set(entry.id, this.createRoom(entry.id, entry.group));
      this.directory.markReady(entry.id);
    }
  }
  refresh() {
    const at = this.now();
    // Все симуляции принадлежат этому процессу. Их готовность подтверждается
    // после создания; отсутствие сетевого worker здесь не имитируется таймером.
    for (const entry of this.directory.rooms.values())
      if (entry.status === "ready") entry.heartbeatAt = at;
    this.directory.remnants.clear();
    if (this.holdRemnants)
      for (const room of this.rooms.values())
        for (const p of (room.arena.departureModels ?? room.arena.players).values())
          if (p.isRemnant && !p.dead && p.removeAt > this.gameNow())
            this.directory.remnants.set(p.id, room.id);
    // A claimed ticket can lose its socket before the connection callback.
    // Registered sockets release their seat from their own close handler.
    for (const id of this.awaitingSocket) {
      if (!this.connections.has(id) && this.directory.players.get(id)?.state === "playing")
        this.directory.leaveArena(id);
      this.awaitingSocket.delete(id);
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
  hasLobbySpace(id) {
    this.refresh();
    return (
      this.directory.players.has(id) ||
      this.directory.players.size <
        this.directory.policy.maximumArenaPlayers + this.directory.policy.lobbyReserve
    );
  }
  enterLobby(id) {
    this.refresh();
    const result = this.directory.enterLobby(id);
    if (!result.ok) throw fail(result.message, result.code, 503);
  }
  group(id) { return groupForLevel(this.profileFor(id)?.level).id; }
  list(id) {
    this.refresh();
    return this.directory.list(id && this.directory.levelGroups ? this.group(id) : null);
  }
  memberArena(viewerId, memberId) {
    if (viewerId === memberId) return null;
    const viewer = this.profileFor(viewerId), member = this.profileFor(memberId);
    if (!viewer?.clanId || viewer.clanId !== member?.clanId || this.group(viewerId) !== this.group(memberId)) return null;
    for (const [id, room] of this.rooms) {
      const entry = this.directory.rooms.get(id);
      if (entry?.status !== "ready" || (this.directory.levelGroups && entry.group !== this.group(viewerId))) continue;
      for (const player of room.arena.players.values())
        if (player.profileId === memberId && !player.dead && !player.isRemnant) return id;
    }
    return null;
  }
  reserve(id, input) {
    if (
      !input ||
      (input.clanMemberId != null && (typeof input.clanMemberId !== "string" || input.clanMemberId.length > 64 || !input.clanMemberId)) ||
      typeof input.requestId !== "string" ||
      !/^[a-f0-9-]{36}$/i.test(input.requestId || "") ||
      (input.preferredArenaId != null &&
        (typeof input.preferredArenaId !== "string" ||
          !/^arena-[1-9][0-9]*$/.test(input.preferredArenaId) ||
          Number(input.preferredArenaId.slice(6)) > this.directory.policy.maximumArenas))
    )
      throw fail("Некорректный выбор арены.", "INVALID_ARENA", 400);
    this.enterLobby(id);
    const key = `${id}:${input.requestId}`;
    const previous = this.requests.get(key);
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
      throw fail("Это подключение уже завершено. Нажми «Играть» ещё раз.", "RESERVATION_EXPIRED");
    }
    if (this.connections.has(id) || player.state === "playing")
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
    const createdAt = this.now();
    if (createdAt < this.lastRequestAt)
      this.unorderedThrough = Math.max(this.unorderedThrough, this.lastRequestAt);
    this.lastRequestAt = createdAt;
    this.requests.set(key, {
      preferredArenaId: input.preferredArenaId || null,
      clanMemberId: input.clanMemberId || null,
      createdAt,
      result,
    });
    return result;
  }
  cancel(id, requestId) {
    this.refresh();
    const player = this.directory.players.get(id);
    if (player?.state === "reserved" && player.requestId === requestId)
      this.directory.toLobby(player);
    return { ok: true };
  }
  claim(id, arenaId, ticket) {
    this.refresh();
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
    const confirmed = this.directory.confirm(id, ticket, room?.workerLease, this.group(id)).ok;
    if (confirmed) this.awaitingSocket.add(id);
    return confirmed;
  }
  attachSocket(id, ws) {
    this.connections.set(id, ws);
    this.awaitingSocket.delete(id);
  }
  detachSocket(id, ws) {
    if (this.connections.get(id) !== ws) return;
    this.connections.delete(id);
    if (this.directory.players.get(id)?.state === "playing") this.release(id);
  }
  clearSessions() {
    this.awaitingSocket.clear();
    this.directory.clearPlayers();
    this.directory.remnants.clear();
    this.requests.clear();
    this.lastRequestAt = this.unorderedThrough = -Infinity;
  }
  release(id) {
    this.awaitingSocket.delete(id);
    this.directory.leaveArena(id);
  }
}
module.exports = { ArenaRooms };
