"use strict";

// Final post-drain counts, not a reconstruction of past time windows. Each
// process supplies its own elapsed duration; never subtract IPC clock origins.
function castFunnel({ admitted, shards, peers, writer }) {
  const rooms = shards.flatMap(shard => shard.rooms);
  const sum = (rows, get) => rows.reduce((total, row) => total + get(row), 0);
  const attempts = sum(peers, peer => peer.inputs.offered.booster);
  const rejected = sum(peers, peer => sum(Object.values(peer.inputs.failures), count => count));
  const pending = sum(peers, peer => peer.inputs.pending);
  const confirmed = sum(peers, peer => peer.inputs.successful);
  const received = sum(rooms, room => room.inputs.booster);
  const forwarded = sum(rooms, room => room.durableCasts.submitted);
  const applied = sum(rooms, room => room.durableCasts.applied);
  const sampledFighterMinutes = sum(shards, shard =>
    sum(shard.measuredRooms, room => room.meanAlive) * shard.elapsed / 60000);
  return {
    admitted, attempts, received, forwarded, writerSubmitted: writer.submitted,
    committed: writer.completed, writerRejected: writer.rejected, writerReplayed: writer.replays,
    writerFailed: writer.failures, writerWaiting: writer.waiting, applied, confirmed, rejected, pending,
    sampledFighterMinutes,
    attemptsPerSampledFighterMinute: sampledFighterMinutes > 0 ? attempts / sampledFighterMinutes : null,
    checks: {
      roomReceivedAllAttempts: received === attempts,
      writerReceivedAllForwards: writer.submitted === forwarded,
      writerOutcomesReconcile: writer.submitted === writer.completed + writer.rejected +
        writer.replays + writer.failures + writer.waiting,
      durableMatchesAppliedAndConfirmed: writer.completed === applied && applied === confirmed,
      clientOutcomesReconcile: attempts === confirmed + rejected + pending,
    },
  };
}
module.exports = { castFunnel };
