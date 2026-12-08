"use strict";
const {decodeRoom} = require("../../../src/server/arena/resident/room-checkpoint");

// The coordinator owns admissions, the sole profile writer and all cast receipts.
// A simulation only supplies the model paired with its sequenced progress frame.
class RoomFailover {
  constructor(admission, sink, casts) {
    this.admission = admission;
    admission.recoverInterrupted = true;
    this.sink = sink;
    this.casts = casts;
    if (casts) casts.checkpoints = true;
    this.images = new Map();
    this.pending = new Map();
    this.outcomes = new Map();
    this.fenced = new WeakMap();
  }
  commit(child, batch) {
    const {checkpoint, ...progress} = batch;
    return this.sink.commitFrom(child, progress).then(ack => {
      const owner = this.sink.owners.get(batch.roomId);
      const previous = this.images.get(batch.roomId);
      if (owner?.channel === child && (!previous || ack.sequence > previous.sequence))
        this.images.set(batch.roomId, {sequence: ack.sequence, checkpoint, child});
      return ack;
    });
  }
  disconnected(child) {
    if (this.pending.has(child)) return this.pending.get(child);
    if (child.connected) throw Error("Cannot recover a connected owner");
    let owners = this.fenced.get(child);
    if (!owners) {
      owners = new Map([...this.admission.owners].filter(([, owner]) => owner.child === child));
      for (const id of owners.keys()) this.sink.owners.get(id).fenced = true;
      this.fenced.set(child, owners);
      this.admission.disconnect(child);
    }
    const work = this.finish(child, owners);
    this.pending.set(child, work);
    work.finally(() => this.pending.delete(child)).catch(() => {});
    return work;
  }
  async finish(child, owners) {
    await this.sink.barrier();
    if (this.casts?.queue.running) await this.casts.queue.running;
    const {app} = this.admission, {store} = this.sink;
    for (const [id, owner] of owners) {
      const image = this.images.get(id), cursor = store.data.roomProgress[id];
      const applied = this.casts?.owners.get(id)?.appliedCount || 0;
      let outcome = "resumed";
      try {
        if (!image || image.child !== child) throw Error("No committed room image");
        let saved;
        try { saved = decodeRoom(image.checkpoint, cursor, applied, id); }
        catch (error) {
          const next = this.casts?.owners.get(id)?.castImage;
          if (!next) throw error;
          saved = decodeRoom(next, cursor, applied, id);
        }
        const {at, room} = saved;
        app.adoptFencedRoom(id, owner.lease, room, at);
      } catch (error) {
        // A debit or life change beyond the saved model is an unsafe rollback.
        // Close only the confirmed lives of this lease, using the regular reward path.
        const pinned = [...app.arenaRooms.delegatedSessions].filter(([, seat]) =>
          seat.lease === owner.lease && seat.arenaId === id);
        const endings = pinned.flatMap(([profileId]) => {
          const life = store.byId(profileId)?.progress.session;
          return life ? [{type: "lifeEnded", profileId, lifeId: life.id,
            durationSeconds: life.activitySeconds || 0, reason: "recovered"}] : [];
        });
        if (endings.length) await store.applyArenaProgress("lost-room:" + id + ":" + cursor.epoch, endings, store.now());
        for (const [profileId, seat] of pinned) app.arenaRooms.releaseDelegated(profileId, seat.handle);
        outcome = "settled";
        this.outcomes.set(id, {outcome, reason: error.message, ended: endings.length});
      }
      if (outcome === "resumed") this.outcomes.set(id, {outcome, sequence: cursor.sequence});
      this.images.delete(id);
      this.casts?.releaseFenced(id, child);
      this.sink.release(id, cursor.epoch);
      owners.delete(id);
    }
  }
}
module.exports = {RoomFailover};
