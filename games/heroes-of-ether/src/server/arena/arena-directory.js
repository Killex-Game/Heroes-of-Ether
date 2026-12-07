/* Распределение мест между изолированными игровыми комнатами.
 * Один экземпляр принадлежит одному координатору. Межпроцессных блокировок здесь нет.
 * Комнаты starting необходимо создать в worker и подтвердить через markReady().
 * Модуль не запускает серверы, не арендует машины и не читает рабочие профили.
 */
"use strict";
const { randomUUID, randomBytes } = require("node:crypto");
const defaults = require("../../../config/arena-rooms.json");
const { arenaName, groups, names } = require("./arena-names");
const FULL_MESSAGE = "Сейчас все арены заняты, попробуйте позже";

function desiredArenaCount(occupied, policy = defaults) {
  if (!Number.isInteger(occupied) || occupied < 0) throw new RangeError("Invalid occupancy");
  let count = policy.minimumArenas;
  while (
    count < policy.maximumArenas &&
    occupied >= count * policy.arenaCapacity - policy.spareSeatsBeforeExpansion
  ) {
    count = Math.min(policy.maximumArenas, count + policy.expansionBatch);
  }
  return count;
}

class ArenaDirectory {
  constructor({ policy = defaults, now = Date.now, levelGroups = false } = {}) {
    this.levelGroups = levelGroups;
    this.policy = Object.freeze({ ...defaults, ...policy });
    for (const [key, value] of Object.entries(this.policy)) {
      if (
        key !== "enabled" &&
        (!Number.isSafeInteger(value) || value < (["spareSeatsBeforeExpansion", "maximumArenaPlayers"].includes(key) ? 0 : 1))
      )
        throw new RangeError(`Invalid policy: ${key}`);
    }
    const p = this.policy;
    if (
      p.minimumArenas > p.maximumArenas ||
      p.spareSeatsBeforeExpansion >= p.minimumArenas * p.arenaCapacity ||
      p.maximumArenaPlayers > p.maximumArenas * p.arenaCapacity ||
      typeof now !== "function"
    )
      throw new RangeError("Inconsistent arena policy");
    this.now = now;
    this.rooms = new Map();
    this.players = new Map();
    this.roomMembers = new Map();
    this.playing = new Map(); // Player record -> profile ID, for disconnected-session reconciliation.
    this.nextPlayerExpiry = Infinity;
    this.remnants = new Map(); // ID оставшейся модели -> комната, отдельно от профиля.
    this.expand();
  }

  get arenaSeatBudget() {
    const { maximumArenaPlayers, maximumArenas, arenaCapacity } = this.policy;
    return maximumArenaPlayers || maximumArenas * arenaCapacity;
  }

  occupancy() {
    let total = this.remnants.size;
    for (const counts of this.roomMembers.values()) total += counts.members;
    return total;
  }

  census() {
    const rooms = new Map();
    let occupied = this.remnants.size;
    const row = id => {
      let value = rooms.get(id);
      if (!value) rooms.set(id, value = { members: 0, active: 0, lingering: 0 });
      return value;
    };
    let lobbyCount = this.players.size;
    for (const [id, counts] of this.roomMembers) {
      const value = row(id);
      value.members = counts.members;
      value.active = counts.active;
      occupied += counts.members;
      lobbyCount -= counts.members;
    }
    if (lobbyCount) row(null).members = lobbyCount;
    for (const id of this.remnants.values()) row(id).lingering++;
    return { rooms, occupied };
  }

  capacity(group) {
    return group === "sandbox" ? Math.min(15, this.policy.arenaCapacity) : this.policy.arenaCapacity;
  }

  expand() {
    // Rooms stay resident. At the global limit no population change can add one.
    if (this.rooms.size >= this.policy.maximumArenas) return;
    if (this.levelGroups) {
      // Include the current remnant population when choosing new rooms.
      const counts = this.census().rooms;
      // One permanent home per level band; additional rooms follow actual demand.
      // A single global room/player budget applies across all three bands.
      for (const group of groups) {
        const members = [...this.rooms.values()].filter(r => r.group === group.id);
        const occupied = members.reduce((n, r) => {
          const value = counts.get(r.id);
          return n + (value ? value.members + value.lingering : 0);
        }, 0);
        const capacity = this.capacity(group.id);
        const wanted = desiredArenaCount(occupied, {
          ...this.policy, minimumArenas: 1, arenaCapacity: capacity,
          spareSeatsBeforeExpansion: Math.max(0, this.policy.spareSeatsBeforeExpansion - (this.policy.arenaCapacity - capacity)),
        });
        while (members.length < wanted && this.rooms.size < this.policy.maximumArenas) {
          const id = "arena-" + (this.rooms.size + 1);
          const room = { id, group: group.id, name: names[members.length], status: "starting", workerLease: null, heartbeatAt: null };
          this.rooms.set(id, room);
          members.push(room);
        }
      }
      return;
    }
    const wanted = desiredArenaCount(this.occupancy(), this.policy);
    // Пока не уменьшаем число комнат: исключаем скачки списка и выселение игроков.
    while (this.rooms.size < wanted) {
      const id = `arena-${this.rooms.size + 1}`;
      this.rooms.set(id, { id, status: "starting", workerLease: null, heartbeatAt: null });
    }
  }

  roomOccupancy(id) {
    let total = this.roomMembers.get(id)?.members || 0;
    if (id === null) total = this.players.size - (this.occupancy() - this.remnants.size);
    for (const roomId of this.remnants.values()) if (roomId === id) total++;
    return total;
  }

  markReady(id) {
    // Вызывать только после успешного создания симуляции, из доверенного worker RPC.
    const room = this.rooms.get(id);
    if (!room || room.status === "ready") throw new Error("Room not awaiting a worker");
    const workerLease = randomUUID();
    Object.assign(room, { status: "ready", workerLease, heartbeatAt: this.now() });
    return workerLease;
  }

  heartbeat(id, workerLease) {
    this.sweep();
    const room = this.rooms.get(id);
    if (!room || room.status !== "ready" || room.workerLease !== workerLease) return false;
    room.heartbeatAt = this.now();
    return true;
  }

  markOffline(id, workerLease) {
    const room = this.rooms.get(id);
    if (!room || !workerLease || room.workerLease !== workerLease) return false;
    Object.assign(room, { status: "offline", workerLease: null, heartbeatAt: null });
    for (const [modelId, roomId] of this.remnants) if (roomId === id) this.remnants.delete(modelId);
    for (const player of this.players.values()) {
      if (player.arenaId === id) this.toLobby(player);
    }
    return true;
  }

  toLobby(player) {
    this.releaseMembership(player);
    Object.assign(player, {
      state: "lobby",
      clanMemberId: null,
      arenaId: null,
      ticket: null,
      expiresAt: null,
      seenAt: this.now(),
    });
    this.nextPlayerExpiry = Math.min(this.nextPlayerExpiry, player.seenAt + this.policy.lobbyPresenceTtlMs);
  }

  releaseMembership(player) {
    if (!player.arenaId) return;
    const counts = this.roomMembers.get(player.arenaId);
    if (this.playing.delete(player)) counts.active--;
    if (--counts.members === 0) this.roomMembers.delete(player.arenaId);
  }

  clearPlayers() {
    this.players.clear();
    this.playing.clear();
    this.roomMembers.clear();
    this.nextPlayerExpiry = Infinity;
  }

  sweep() {
    const now = this.now();
    for (const room of this.rooms.values()) {
      if (room.status === "ready" && now - room.heartbeatAt >= this.policy.workerHeartbeatTtlMs)
        this.markOffline(room.id, room.workerLease);
    }
    // Lobby heartbeats and reservations share this lower bound. Cancellations
    // can make it early, but no player can expire before it.
    if (now < this.nextPlayerExpiry) return;
    this.nextPlayerExpiry = Infinity;
    for (const [id, player] of this.players) {
      if (player.state === "reserved" && now >= player.expiresAt) this.toLobby(player);
      if (player.state === "reserved") this.nextPlayerExpiry = Math.min(this.nextPlayerExpiry, player.expiresAt);
      if (player.state === "lobby") {
        const expiresAt = player.seenAt + this.policy.lobbyPresenceTtlMs;
        if (now >= expiresAt) this.players.delete(id);
        else this.nextPlayerExpiry = Math.min(this.nextPlayerExpiry, expiresAt);
      }
    }
  }

  enterLobby(playerId) {
    this.sweep();
    if (typeof playerId !== "string" || !playerId || playerId.length > 128)
      throw new TypeError("Authenticated internal player ID required");
    const existing = this.players.get(playerId);
    if (existing) {
      existing.seenAt = this.now();
      if (existing.state === "lobby")
        this.nextPlayerExpiry = Math.min(this.nextPlayerExpiry, existing.seenAt + this.policy.lobbyPresenceTtlMs);
      return { ok: true, state: existing.state };
    }
    // The lobby reserve is additional to the configured room seat budget.
    if (this.players.size >= this.arenaSeatBudget + this.policy.lobbyReserve)
      return { ok: false, code: "ONLINE_LIMIT", message: "Сервер заполнен, попробуйте позже" };
    const player = {};
    this.toLobby(player);
    this.players.set(playerId, player);
    return { ok: true, state: "lobby" };
  }

  reserve(playerId, preferredArenaId = null, group = null, exact = false) {
    this.sweep();
    const player = this.players.get(playerId);
    if (!player) return { ok: false, code: "SESSION_REQUIRED" };
    player.seenAt = this.now();
    if (player.state !== "lobby") return { ok: false, code: "ALREADY_JOINING_OR_PLAYING" };
    this.nextPlayerExpiry = Math.min(this.nextPlayerExpiry, player.seenAt + this.policy.lobbyPresenceTtlMs);
    if (this.levelGroups && (!groups.some(g => g.id === group) ||
        (preferredArenaId && this.rooms.get(preferredArenaId)?.group !== group)))
      return { ok: false, code: "ARENA_LEVEL", message: "Выбери комнату своего уровня." };
    const counts = this.census();
    const roomCount = id => {
      const value = counts.rooms.get(id);
      return value ? value.members + value.lingering : 0;
    };
    if (counts.occupied >= this.arenaSeatBudget) return this.full();
    const accepts = (room) => room?.status === "ready" &&
      (!this.levelGroups || room.group === group) && roomCount(room.id) < this.capacity(room.group);
    const preferred = this.rooms.get(preferredArenaId);
    let room = accepts(preferred) ? preferred : undefined;
    if (!room && !exact) {
      // Only the best available room is used. Keep the same occupancy and
      // numeric ID tie-break, without allocating or sorting all candidates.
      let bestCount = -1;
      for (const candidate of this.rooms.values()) {
        if (candidate.status !== "ready" || (this.levelGroups && candidate.group !== group)) continue;
        const count = roomCount(candidate.id);
        if (count >= this.capacity(candidate.group)) continue;
        if (count > bestCount || (count === bestCount &&
            Number(candidate.id.slice(6)) < Number(room.id.slice(6)))) {
          room = candidate;
          bestCount = count;
        }
      }
    }
    if (!room) return exact ? { ok: false, code: "CLAN_ARENA_FULL", message: "На арене соклановца сейчас нет свободных мест. Попробуй позже." } : this.full();
    Object.assign(player, {
      state: "reserved",
      arenaId: room.id,
      ticket: randomBytes(32).toString("base64url"),
      expiresAt: this.now() + this.policy.reservationTtlMs,
    });
    const members = this.roomMembers.get(room.id);
    if (members) members.members++;
    else this.roomMembers.set(room.id, { members: 1, active: 0 });
    // Учитываем и короткие брони: одновременные входы не переполняют комнату.
    this.nextPlayerExpiry = Math.min(this.nextPlayerExpiry, player.expiresAt);
    this.expand();
    return {
      ok: true,
      arenaId: room.id,
      ticket: player.ticket,
      expiresAt: player.expiresAt,
      workerLease: room.workerLease,
      redirected: !!preferredArenaId && preferredArenaId !== room.id,
    };
  }

  confirm(playerId, ticket, workerLease, group = null) {
    this.sweep();
    const player = this.players.get(playerId);
    const room = this.rooms.get(player?.arenaId);
    if (
      !player ||
      player.state !== "reserved" ||
      player.ticket !== ticket ||
      room?.status !== "ready" ||
      room.workerLease !== workerLease ||
      (this.levelGroups && room.group !== group)
    )
      return { ok: false, code: "INVALID_RESERVATION" };
    player.state = "playing";
    this.roomMembers.get(room.id).active++;
    this.playing.set(player, playerId);
    player.ticket = null; // Однократное использование, в том числе при повторном запросе.
    player.expiresAt = null;
    return { ok: true, arenaId: player.arenaId };
  }

  leaveArena(playerId) {
    const player = this.players.get(playerId);
    if (!player) return false;
    // В production сначала остановить старую игровую сессию в worker.
    this.toLobby(player);
    return true;
  }

  disconnect(playerId) {
    // Вызывается координатором после завершения сессии, не из неподтверждённого HTTP.
    const player = this.players.get(playerId);
    if (!player) return false;
    this.releaseMembership(player);
    return this.players.delete(playerId);
  }

  full() {
    return { ok: false, code: "ARENAS_FULL", message: FULL_MESSAGE };
  }

  list(group = null) {
    this.sweep();
    const counts = this.census();
    return [...this.rooms.values()].filter(r => !group || r.group === group).map((room) => {
      const { members = 0, active = 0, lingering = 0 } = counts.rooms.get(room.id) || {};
      return {
        id: room.id,
        name: room.name || arenaName(room.id),
        ...(this.levelGroups ? { group: room.group } : {}),
        status: room.status,
        playing: active + lingering,
        reserved: members - active,
        capacity: this.capacity(room.group),
        joinable:
          room.status === "ready" &&
          members + lingering < this.capacity(room.group) &&
          counts.occupied < this.arenaSeatBudget,
      };
    });
  }
}
module.exports = { ArenaDirectory, desiredArenaCount, FULL_MESSAGE };
