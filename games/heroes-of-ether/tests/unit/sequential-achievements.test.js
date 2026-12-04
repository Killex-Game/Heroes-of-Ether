"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  { randomUUID } = require("node:crypto");
const { ProfileStore } = require("../../src/server/profiles/profile-store"),
  { temporary } = require("../temp"),
  lucky = require("../../src/server/events/lucky-week/lucky-week"),
  activity = require("../../src/server/progression/activity-achievements"),
  stages = require("../../src/server/progression/achievement-stages");
const now = Date.parse("2026-10-24T12:00:00Z");
test("старые сохранения переносят потраченный прогресс в пределах фактического результата", () => {
  const defs = [
    { id: "legacy", thresholds: [4, 12], legacyThresholds: [8, 24] },
    { id: "standard", thresholds: [5, 15] },
    { id: "fresh", thresholds: [7] },
  ];
  const state = { claimed: { legacy: 1, standard: 2 } };
  assert.deepEqual(stages.ensure(state, defs, d => d.id === "legacy" ? 6 : 100),
    { legacy: 6, standard: 15, fresh: 0 });
  const spent = state.stageSpent;
  assert.equal(stages.ensure(state, defs, () => { throw Error("already migrated"); }), spent);
  assert.equal(stages.ensure({ claimed: { legacy: 1 } }, [defs[0]], () => 99).legacy, 8);
});
test("границы счётчика ступени, сброс и неизменяемая шкала наград", () => {
  const def = { id: "a", thresholds: [5, 10, 25] };
  assert.deepEqual(stages.DEFAULT_REWARDS, [25, 50, 75, 150, 300]);
  assert.ok(Object.isFrozen(stages.DEFAULT_REWARDS));
  assert.equal(stages.current({claimed:{}}, def, 3), 3);
  assert.equal(stages.current({claimed:{a:1}}, def, 9), 4);
  assert.equal(stages.current({claimed:{a:1},stageSpent:{a:0}}, def, 9), 9);
  assert.equal(stages.current({claimed:{a:2},stageSpent:{a:12}}, def, 8), 0);
  assert.equal(stages.current({claimed:{a:3},stageSpent:{a:40}}, def, 80), 25);
  assert.equal(stages.current({claimed:{a:3},stageSpent:{a:0}}, {...def,exception:true}, 80), 80);
  const state={claimed:{a:1},stageSpent:{a:3,other:7}};
  stages.consume(state,def);
  assert.deepEqual(state.stageSpent,{a:13,other:7});
  stages.reset(state,"a");
  assert.deepEqual(state.stageSpent,{a:0,other:7});
  const legacy={claimed:{}};
  stages.reset(legacy,"a");
  assert.equal(legacy.stageSpent,undefined);
});
test("проверка сохранения принимает целые границы и отказывает при повреждённой ступени", () => {
  const defs = [{id:"a"},{id:"b"}], validate = stageSpent => stages.validate({stageSpent},defs,()=>10);
  validate(undefined);
  validate({a:0,b:10});
  for (const bad of [null, [], {a:1}, {a:-1,b:0}, {a:10.1,b:1}, {a:0,b:11}, {a:NaN,b:0}]) {
    assert.throws(()=>validate(bad), /Повреждён прогресс степеней достижений/);
  }
});
const run = {
  id: "sequential-test",
  startsAt: now - 1000,
  endsAt: now + 100000,
  manifest: lucky.manifest,
};
const manager = { data: { runs: [run] } };
test("Золотая жила: 1 + 2 + 3 + 4 + 5 VIP; степени на 1, 3, 6, 10, 15 выигрыше", () => {
  const store = new ProfileStore({ now: () => now }),
    user = store.open(),
    p = store.find(user.token);
  for (let i = 1; i <= 15; i++) {
    lucky.spin(p, manager, { category: "vip", amount: 1 }, now);
    const earned = [1, 3, 6, 10, 15].filter((n) => n <= i).length;
    const view = lucky.view(p, manager, now).find((d) => d.id === "lucky_gold_mine");
    assert.equal(view.claimed, earned, "выигрыш " + i);
    assert.equal(
      p.greatness,
      [50, 100, 150, 300, 500].slice(0, earned).reduce((a, b) => a + b, 0) + (i >= 10 ? 25 : 0),
    );
    if (i < 15) assert.equal(view.value, i - [0, 1, 3, 6, 10][earned]);
    lucky.validate(p);
  }
});
test("Все цепочки по умолчанию расходуют цель; коллекционные исключения сохраняют общий счётчик", () => {
  assert.deepEqual(
    activity.EXTRA_ACHIEVEMENTS.filter((d) => d.exception)
      .map((d) => d.id)
      .sort(),
    ["clan_quest_five", "clan_quest_help", "clan_quest_seasons", "fan", "fashionista", "pet_exclusive", "pet_master", "pet_nursery"],
  );
  const store = new ProfileStore({ now: () => now });
  for (const d of activity.EXTRA_ACHIEVEMENTS.filter((d) => !d.unavailable)) {
    const user = store.open(),
      p = structuredClone(store.find(user.token));
    let total = 0;
    for (let i = 0; i < d.thresholds.length; i++) {
      total = d.exception ? d.thresholds[i] : total + d.thresholds[i];
      p.activity.values[d.id] = total;
      activity.awardExtra(p, now);
      const result = activity.publicExtra(p).find((a) => a.id === d.id);
      assert.equal(result.claimed, i + 1, d.id);
      if (i < d.thresholds.length - 1) assert.equal(result.value, d.exception ? total : 0, d.id);
    }
  }
  const d = { id: "future", exception: true, thresholds: [1, 2] };
  const s = { claimed: { future: 1 }, stageSpent: { future: 0 } };
  assert.equal(stages.current(s, d, 2), 2);
  stages.consume(s, d);
  assert.equal(s.stageSpent.future, 0, "новая пометка Исключение поддерживается общим правилом");
});
test("Миграция сохраняет старые степени, величие и текущий остаток; запись и перезапуск не повторяют награды", (t) => {
  const filePath = path.join(temporary(t, "sequential-migration"), "profiles.json");
  let store = new ProfileStore({ filePath, now: () => now });
  const user = store.open();
  store.transact(user.token, randomUUID(), "seed", (p) => {
    p.pets.games = p.activity.values.pet_trainer = 1200;
    p.activity.claimed.pet_trainer = 2;
    p.activity.stageSpent.pet_trainer = 1000;
    p.eventAchievements = {
      [run.id]: {
        pack: "lucky-week-v1",
        values: { lucky_gold_mine: 2 },
        claimed: { lucky_gold_mine: 2 },
      },
    };
  });
  const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const old = Object.values(data.profiles)[0];
  delete old.activity.achievementStagesVersion;
  old.activity.stageSpent.pet_trainer = 0;
  const oldGreatness = old.greatness;
  fs.writeFileSync(filePath, JSON.stringify(data));
  store = new ProfileStore({ filePath, now: () => now });
  store.events = manager;
  // Public event metadata is irrelevant to this isolated migration test.
  const p = store.find(user.token);
  assert.equal(p.greatness, oldGreatness);
  assert.equal(p.activity.claimed.pet_trainer, 2);
  assert.equal(activity.publicExtra(p).find((d) => d.id === "pet_trainer").value, 200);
  assert.equal(lucky.view(p, manager, now).find((d) => d.id === "lucky_gold_mine").value, 0);
  delete store.events;
  store.refreshCompetition();
  const committed = fs.readFileSync(filePath, "utf8");
  store = new ProfileStore({ filePath, now: () => now });
  store.refreshCompetition();
  assert.equal(fs.readFileSync(filePath, "utf8"), committed);
  assert.equal(store.find(user.token).greatness, oldGreatness);
  const restored = store.find(user.token);
  lucky.spin(restored, manager, { category: "vip" }, now);
  assert.equal(restored.eventAchievements[run.id].claimed.lucky_gold_mine, 2);
  assert.equal(lucky.view(restored, manager, now).find((d) => d.id === "lucky_gold_mine").value, 1);
});
