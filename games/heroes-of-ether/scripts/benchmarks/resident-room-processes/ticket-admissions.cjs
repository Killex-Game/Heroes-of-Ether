"use strict";
const {randomUUID} = require("node:crypto");

// The coordinator alone holds session cookies, assigns a room and redeems its
// ticket. A worker's identity is its authenticated channel, never a URL value.
class TicketAdmissions {
  constructor(app) {
    this.app = app;
    this.pending = new Map();
    this.owners = new Map();
    this.admitted = 0;
    this.denied = 0;
  }

  bind(child, roomId, roster = []) {
    if (this.owners.has(roomId)) throw Error("Room already assigned");
    const lease = this.app.arenaRooms.attachOwner(roomId);
    this.owners.set(roomId, {child, lease, roster: roster.map(p => p.id), handles: new Map(), checking: new Set(), detached: new Map()});
  }

  async book(roomId, profileId, index, cookie, automatic = false) {
    const base = "http://127.0.0.1:" + this.app.httpServer.address().port;
    const profile = this.app.profiles.find(cookie);
    if (profile?.id !== profileId) throw Error("Fixture profile and session disagree");
    const request = await fetch(base + "/api/arena-entry", {
      method: "POST", headers: {"Content-Type": "application/json", Cookie: "sferorumiya_session=" + cookie},
      body: JSON.stringify({requestId: randomUUID(), preferredArenaId: automatic ? undefined : roomId, profileId,
        loadout:{skinId:profile.skinId, quickSlots:profile.quickSlots}})
    });
    if (!request.ok) {
      const result = await request.json();
      throw Error("Reservation HTTP " + request.status + " " + (result.code || result.error));
    }
    const seat = await request.json();
    if (seat.arenaId !== roomId || seat.wsPath !== "/ws/" + roomId) throw Error("Unexpected room assignment");
    this.pending.set(seat.ticket, {profileId, roomId, index});
    return {path: seat.wsPath, ticket: seat.ticket};
  }

  async receive(child, message) {
    const owner = this.owners.get(message.roomId);
    const rooms = this.app.arenaRooms;
    if (message.type === "roomHeartbeat") {
      if (owner?.child === child && rooms.directory.heartbeat(message.roomId, owner.lease)) {
        // A lost player socket and a lost control channel can arrive in either order.
        // Expire interrupted seats only while the owner continues to attest it is alive.
        const now = rooms.now();
        for (const [key, deadline] of owner.detached) {
          if (now < deadline) continue;
          const handle = owner.handles.get(key);
          if (handle) rooms.releaseDelegated(handle.profileId, handle);
          owner.handles.delete(key);
          owner.detached.delete(key);
        }
      }
      return;
    }
    if (message.type === "leaveRoom") {
      if (owner?.child === child) owner.checking.delete(message.handle);
      const handle = owner?.child === child && owner.handles.get(message.handle);
      if (handle && message.interrupted && this.recoverInterrupted) {
        if (!owner.detached.has(message.handle)) owner.detached.set(message.handle, rooms.now() + 60000);
        return;
      }
      if (handle) {
        owner.detached.delete(message.handle);
        rooms.releaseDelegated(handle.profileId, handle);
        owner.handles.delete(message.handle);
      }
      return;
    }
    let seat = this.pending.get(message.ticket);
    if (!seat && owner?.child === child && typeof message.ticket === "string") {
      const index = owner.roster.findIndex(id => {
        const reservation = rooms.directory.players.get(id);
        return reservation?.state === "reserved" && reservation.arenaId === message.roomId && reservation.ticket === message.ticket;
      });
      if (index >= 0) seat = {profileId: owner.roster[index], roomId: message.roomId, index};
    }
    let index = null;
    if (owner?.child === child && seat?.roomId === message.roomId &&
        !owner.handles.has(message.handle) && !owner.checking.has(message.handle)) {
      owner.checking.add(message.handle);
      try {
        const connected = () => child.connected && this.owners.get(message.roomId) === owner && owner.checking.has(message.handle);
        if (await this.app.claimDelegatedSeat(seat.profileId, seat.roomId, message.ticket, owner.lease, seat, connected)) {
          owner.handles.set(message.handle, seat);
          this.pending.delete(message.ticket);
          this.admitted++;
          index = seat.index;
        }
      } catch {
        // A failed coordinator write denies the upgrade; the driver records the refusal.
      } finally {
        owner.checking.delete(message.handle);
      }
    }
    if (index === null) this.denied++;
    if (child.connected) child.send({type:"roomAdmission", handle:message.handle, index});
  }

  disconnect(child) {
    for (const [id, owner] of this.owners) {
      if (owner.child !== child) continue;
      this.app.arenaRooms.fenceOwner(id, owner.lease);
      this.owners.delete(id);
      for (const [ticket, seat] of this.pending) if (seat.roomId === id) this.pending.delete(ticket);
    }
  }
}

module.exports = {TicketAdmissions};
