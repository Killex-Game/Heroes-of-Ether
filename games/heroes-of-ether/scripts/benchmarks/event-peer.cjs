"use strict";
const { connectParty } = require("./mixed-joker-clients.cjs");

let party;
process.on("message", async ({ id, type, base, members }) => {
  try {
    let result;
    if (type === "join") {
      party = await connectParty(base, members);
    } else if (type === "start") {
      party.reset();
    } else if (type === "sample") {
      result = party.sample();
    } else if (type === "drain") {
      result = await party.drain();
    } else {
      throw Error("Unknown boss load command");
    }
    process.send({ id, result });
  } catch (error) {
    process.send({ id, error: error.message });
  }
});
process.on("disconnect", () => { party?.close(); process.exit(); });
