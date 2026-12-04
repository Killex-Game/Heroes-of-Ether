"use strict";
const fs = require("node:fs");
const { mergeCounts } = require("./merge-action-counts.cjs");
const { TARGETS, validOrdinaryCadence } = require("./capacity-assessment.cjs");

// room-input-load resets client counters at every phase. One row is one
// interval; replay receipts and session-return totals are audited separately.
function summarizeArenaIntervals(rows) {
  if (!Array.isArray(rows) || !rows.length) throw Error("Missing measured arena intervals");
  const lobbies = [];
  const targetHz = TARGETS.updatesHz;
  let milliseconds = 0, ordinaryBoosters = 0, healthyCadenceIntervals = 0, measuredClientIntervals = 0;
  for (const row of rows) {
    if (!Number.isFinite(row.elapsed) || row.elapsed <= 0 ||
        !Number.isFinite(row.updatesPerClient) || !Number.isSafeInteger(row.boosters) || row.boosters < 0 ||
        !row.joker?.stateByClient?.length || !row.joker.stateByClient.every(player => Number.isFinite(player.hz)) ||
        !row.lobby?.clanPoll || !Number.isSafeInteger(row.lobby.clanPoll.requests)) {
      throw Error("Incomplete ordinary arena, boss or clan-poll interval");
    }
    lobbies.push(row.lobby);
    milliseconds += row.elapsed;
    ordinaryBoosters += row.boosters;
    const ordinary = row.ordinaryCadence;
    if (ordinary !== undefined) {
      if (!validOrdinaryCadence(ordinary))
        throw Error("Incomplete ordinary client cadence");
      measuredClientIntervals++;
    }
    if ((ordinary?.minimumHz ?? row.updatesPerClient) >= targetHz && row.joker.stateByClient.every(player => player.hz >= targetHz))
      healthyCadenceIntervals++;
  }
  return {
    intervals: rows.length,
    seconds: milliseconds / 1000,
    ordinaryBoosters,
    healthyCadenceIntervals,
    ...(measuredClientIntervals && { ordinaryIntervalsWithClientMeasurements: measuredClientIntervals }),
    clanPoll: mergeCounts(lobbies, "clanPoll"),
    lobbyErrors: mergeCounts(lobbies, "errors"),
    lobbyHttpFailuresByAction: mergeCounts(lobbies, "httpFailuresByAction"),
  };
}

if (require.main === module) {
  if (!process.argv[2]) throw Error("Pass the path of the benchmark results.json");
  console.log(JSON.stringify(summarizeArenaIntervals(JSON.parse(fs.readFileSync(process.argv[2], "utf8")))));
}
module.exports = { summarizeArenaIntervals };
