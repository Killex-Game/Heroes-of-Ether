"use strict";
const { randomUUID } = require("node:crypto");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { ClanService } = require("../../src/server/clans/clan-service");
const { xpForLevel } = require("../../src/server/progression/experience-progression");
const rules = require("../../public/shared/clan-competition-rules");
function setup(count = 16, filePath = null, initialTime = Date.parse("2026-10-19T04:59:00Z")) {
  let at = initialTime;
  const store = new ProfileStore({ filePath, now: () => at }),
    clans = new ClanService(store);
  const user = () => {
    const u = store.open(),
      p = store.find(u.token);
    p.level = 12;
    p.progress.xp = xpForLevel(12);
    p.wallet.coins = 10000;
    return u;
  };
  const act = (u, action, extra = {}) =>
    clans.mutate(u.token, { action, requestId: randomUUID(), ...extra });
  const heads = [];
  for (let i = 0; i < count; i++) {
    const u = user();
    act(u, "create", { name: "Клан " + i, prefix: "C" + i, emblem: "astral", privacy: "open" });
    heads.push(u);
  }
  let filled = false;
  const set = (time) => {
    if (!filled) {
      filled = true;
      for (const c of Object.values(store.data.clans)) {
        while (store.data.clans[c.id].members.length < rules.BATTLE_MIN_MEMBERS)
          act(user(), "apply", { clanId: c.id });
      }
    }
    at = typeof time === "string" ? Date.parse(time) : time;
    store.refreshCompetition(at);
  };
  const kill = (u) => {
    const p = store.find(u.token);
    if (!p.progress.session) store.startLife(p.id, randomUUID());
    store.applyArenaProgress(
      randomUUID(),
      [{ type: "absorbed", profileId: p.id, victimProfileId: randomUUID(), gain: 1 }],
      at,
    );
  };
  return {
    store,
    clans,
    heads,
    user,
    act,
    set,
    kill,
    now: () => at,
    p: (u) => store.find(u.token),
    c: (u) => store.data.clans[store.find(u.token).clanId],
  };
}

module.exports = { setup };
