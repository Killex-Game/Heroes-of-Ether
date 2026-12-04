"use strict";
const { ArenaDirectory } = require("./arena-directory");
const { arenaName, groupForLevel } = require("./arena-names");
const { BoosterError } = require("../boosters/booster-catalog");
const REQUEST_HISTORY_MS = 90000;
const fail = (message, code, status = 409) =>
  Object.assign(new BoosterError(message, status), { code });
const expired = () => fail("Это подключение уже завершено. Нажми «Играть» ещё раз.", "RESERVATION_EXPIRED");

class ArenaRooms {
  constructor({ policy, now = Date.now, gameNow, connections, createRoom, holdRemnants = true, levelGroups = false, profileFor = () => null }) {
    this.now = now;
    this.gameNow = gameNow;
    this.connections = connections;
    this.createRoom = createRoom;
    this.holdRemnants = holdRemnants;
    this.profileFor = profileFor;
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
    if (this.holdRemnants) {
      for (const { id, arena } of this.rooms.values()) {
        // Older simulation checkpoints can still supply the complete player table.
        const ids = arena.departureRemnantIds ?? arena.players.keys();
        for (const modelId of ids) {
          const model = arena.players.get(modelId);
          if (model?.isRemnant && !model.dead && model.removeAt > this.gameNow())
            this.directory.remnants.set(modelId, id);
        }
      }
    }
    for (const [player, id] of this.directory.playing) {
      if (this.connections.has(id)) continue;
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
  validateReservation(input) {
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
    return this.directory.confirm(id, ticket, room?.workerLease, this.group(id)).ok;
  }
  release(id) {
    this.directory.leaveArena(id);
  }
}
module.exports = { ArenaRooms };
