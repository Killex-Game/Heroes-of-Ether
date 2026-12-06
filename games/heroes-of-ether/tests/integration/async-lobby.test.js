"use strict";
const legacyPurchase = require("../helpers/legacy-purchase");

const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { once } = require("node:events"), { randomUUID } = require("node:crypto");
const WebSocket = require("ws");
const { createGameServer } = require("../../src/server/game-server");
const { Arena } = require("../../src/server/arena/arena-simulation");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { recover } = require("../../src/server/profiles/profile-journal");
async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heroes-lobby-writes-"));
  const filePath = path.join(dir, "profiles.json"), store = new ProfileStore({ filePath, journal: true });
  const app = createGameServer({ profiles: store, arena: new Arena({ etherCount: 0 }), autoTick: false });
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  app.httpServer.listen(0, "127.0.0.1");
  await once(app.httpServer, "listening");
  const user = store.open(), base = `http://127.0.0.1:${app.httpServer.address().port}`;
  const current = () => store.find(user.token);
  const saved = () => Object.values(recover(filePath).data.profiles).find(p => p.id === user.profile.id);
  const post = async (route, body) => {
    const response = await fetch(base + route, { method: "POST", headers: {
      Cookie: `sferorumiya_session=${user.token}`, Origin: base, "Content-Type": "application/json",
    }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
    return { status: response.status, body: await response.json() };
  };
  return { app, store, user, base, current, saved, post };
}
function hold(t, store) {
  let ready, release;
  const entered = new Promise(resolve => { ready = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const original = store.journal.stage.bind(store.journal);
  const mock = t.mock.method(store.journal, "stage", async next => {
    const staged = await original(next); ready(); await gate; return staged;
  });
  return { entered, release, restore: () => mock.mock.restore() };
}
test("HTTP purchase waits for durable staging, rebases and replays without a second debit", async t => {
  const f = await fixture(t), initial = structuredClone(f.current()), gate = hold(t, f.store);
  const body = { boosterId: "candy", requestId: randomUUID() };
  try {
    let responded = false;
    const request = f.post("/api/shop/buy", body).then(r => { responded = true; return r; });
    await gate.entered;
    assert.equal(responded, false);
    assert.deepEqual(f.current().wallet, initial.wallet);
    assert.deepEqual(f.current().inventory, initial.inventory);
    f.store.transact(f.user.token, randomUUID(), "competing-save", p => { p.wallet.coins += 17; });
    const write = f.store.writeSnapshot.bind(f.store);
    const mock = t.mock.method(f.store, "writeSnapshot", (next, staged) => {
      assert.ok(staged, "the HTTP purchase must not use synchronous WAL fallback");
      return write(next, staged);
    });
    gate.release();
    const result = await request;
    mock.mock.restore();
    assert.equal(result.status, 200);
    assert.equal(f.current().inventory.candy, (initial.inventory.candy || 0) + 10);
    assert.equal(f.current().wallet.coins, initial.wallet.coins + 17 - 10);
    assert.deepEqual(f.saved().wallet, f.current().wallet);
    const after = structuredClone(f.current().wallet);
    const replay = await f.post("/api/shop/buy", body);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.replay, true);
    assert.deepEqual(f.current().wallet, after);
  } finally { gate.release(); gate.restore(); }
});
test("arena entry acknowledges the saved kit after the journal write; old clients can replay it for the full profile", async t => {
  const f = await fixture(t);
  const fields = {requestId: randomUUID(), skinId:"forest-spirit", quickSlots:[]};
  const gate = hold(t, f.store);
  try {
    const pending = f.post("/api/profile/loadout", {...fields, response:"arena-entry"});
    await gate.entered;
    assert.notEqual(f.saved().skinId, fields.skinId);
    gate.release();
    const result = await pending;
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, {replay:false, savedLoadout:{profileId:f.user.profile.id, revision:f.current().revision}});
    assert.equal(f.saved().skinId, fields.skinId);
    const replay = await f.post("/api/profile/loadout", fields);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.replay, true);
    assert.equal(replay.body.profile.skinId, fields.skinId);
    assert.equal(replay.body.profile.revision, result.body.savedLoadout.revision);
    assert.deepEqual(replay.body.profile.quickSlots, fields.quickSlots);
    assert(Buffer.byteLength(JSON.stringify(result.body)) < Buffer.byteLength(JSON.stringify(replay.body)) / 8);
    const conflict = await f.post("/api/profile/loadout", {...fields, skinId:"moon-dragon", response:"arena-entry"});
    assert.equal(conflict.status, 409);
    assert.equal(f.saved().skinId, fields.skinId);
  } finally { gate.release(); gate.restore(); }
});
test("arena entry commits equipment before granting a seat and reuses the ticket after a lost reply", async t => {
  const f = await fixture(t), gate = hold(t, f.store);
  const request = { profileId: f.current().id, requestId: randomUUID(), loadout: { skinId: "forest-spirit", quickSlots: [] } };
  try {
    const pending = f.post("/api/arena-entry", request);
    await gate.entered;
    assert.notEqual(f.saved().skinId, request.loadout.skinId);
    assert.notEqual(f.app.arenaRooms.directory.players.get(request.profileId)?.state, "reserved");
    gate.release();
    const result = await pending;
    assert.equal(result.status, 200);
    assert(result.body.ticket);
    assert.equal(f.saved().skinId, request.loadout.skinId);
    const revision = f.current().revision;
    const replay = await f.post("/api/arena-entry", request);
    assert.deepEqual(replay, result);
    assert.equal(f.current().revision, revision);
    const conflict = await f.post("/api/arena-entry", {...request, loadout:{...request.loadout, skinId:"moon-dragon"}});
    assert.equal(conflict.status, 409);
    assert.equal(f.saved().skinId, request.loadout.skinId);
    await f.post("/api/arena-reservations/cancel", {requestId:request.requestId});
    assert.equal((await f.post("/api/arena-entry", request)).body.code, "RESERVATION_EXPIRED");
  } finally { gate.release(); gate.restore(); }
});
test("one admission keeps one saved loadout across every three-step retry, cancel and lobby-read sequence", async t => {
  const steps = ["retry", "cancel", "read"];
  for (const first of steps) for (const second of steps) for (const third of steps) {
    const sequence = [first, second, third];
    await t.test(sequence.join(" / "), async sub => {
      const f = await fixture(sub);
      const request = {profileId:f.current().id, requestId:randomUUID(), loadout:{skinId:"forest-spirit",quickSlots:[]}};
      const accepted = await f.post("/api/arena-entry", request);
      assert.equal(accepted.status, 200);
      const expected = { revision:f.current().revision, wallet:{...f.current().wallet}, receipt:structuredClone(f.current().receipts[request.requestId]) };
      assert(expected.receipt);
      let cancelled = false;
      for (const step of sequence) {
        if (step === "retry") {
          const replay = await f.post("/api/arena-entry", request);
          if (cancelled) assert.equal(replay.body.code, "RESERVATION_EXPIRED");
          else assert.deepEqual(replay, accepted);
        } else if (step === "cancel") {
          assert.equal((await f.post("/api/arena-reservations/cancel", {requestId:request.requestId})).status, 200);
          cancelled = true;
        } else {
          const response = await fetch(f.base + "/api/profile", {headers:{Cookie:"sferorumiya_session=" + f.user.token}});
          assert.equal(response.status, 200);
          assert.equal((await response.json()).profile.id, request.profileId);
        }
      }
      const recovered = f.saved();
      assert.equal(recovered.skinId, request.loadout.skinId);
      assert.deepEqual(recovered.quickSlots, request.loadout.quickSlots);
      assert.deepEqual(recovered.wallet, expected.wallet);
      assert.deepEqual(recovered.receipts[request.requestId], expected.receipt);
      assert.equal(recovered.revision, expected.revision);
      assert.equal(f.app.arenaRooms.directory.players.get(request.profileId)?.state === "reserved", !cancelled);
    });
  }
});
for (const cancel of [false, true]) {
  test(`overlapping arena entry shares equipment preparation and honors cancellation: ${cancel}`, {timeout: 10000}, async t => {
    const f = await fixture(t), gate = hold(t, f.store);
    const request = {profileId:f.current().id, requestId:randomUUID(), loadout:{skinId:"forest-spirit",quickSlots:[]}};
    const seen = Promise.withResolvers();
    let attempts = 0;
    const reserve = f.app.arenaRooms.reserveAfterLoadout.bind(f.app.arenaRooms);
    t.mock.method(f.app.arenaRooms, "reserveAfterLoadout", (...args) => {
      if (++attempts === 2) seen.resolve();
      return reserve(...args);
    });
    const saved = t.mock.method(f.store, "setLoadout");
    try {
      const first = f.post("/api/arena-entry", request);
      await gate.entered;
      const duplicate = f.post("/api/arena-entry", request);
      await seen.promise;
      const conflict = await f.post("/api/arena-entry", {...request,preferredArenaId:"arena-1"});
      assert.equal(conflict.body.code, "REQUEST_CONFLICT");
      const wrongKit = await f.post("/api/arena-entry", {...request,loadout:{...request.loadout,quickSlots:["rocket"]}});
      assert.equal(wrongKit.body.code, "REQUEST_CONFLICT");
      const legacy = await f.post("/api/arena-reservations", {requestId:request.requestId});
      assert.equal(legacy.body.code, "ARENA_ACTIVE");
      if (cancel) assert.equal((await f.post("/api/arena-reservations/cancel", {requestId:request.requestId})).status, 200);
      gate.release();
      const [a,b] = await Promise.all([first,duplicate]);
      assert.deepEqual(a,b);
      assert.equal(saved.mock.callCount(), 1);
      assert.equal(f.saved().skinId, request.loadout.skinId);
      assert.equal(f.app.arenaRooms.preparing.size, 0);
      if (cancel) {
        assert.equal(a.body.code, "RESERVATION_EXPIRED");
        assert.notEqual(f.app.arenaRooms.directory.players.get(request.profileId)?.state, "reserved");
        assert.equal((await f.post("/api/arena-entry",request)).body.code,"RESERVATION_EXPIRED");
        assert.equal((await f.post("/api/arena-entry",{...request,requestId:randomUUID()})).status,200);
      } else {
        assert.equal(a.status,200);
        assert(a.body.ticket);
        assert.equal(f.app.arenaRooms.directory.players.get(request.profileId).ticket, a.body.ticket);
      }
    } finally { gate.release(); gate.restore(); }
  });
}
test("arena entry rejects a changed account, invalid destination or invalid kit before issuing a ticket", async t => {
  const f = await fixture(t), revision = f.current().revision;
  const request = {profileId:f.current().id, requestId:randomUUID(), loadout:{skinId:"forest-spirit", quickSlots:[]}};
  for (const input of [{...request, profileId:"someone-else"}, {...request, preferredArenaId:"wrong"},
    {...request, loadout:{...request.loadout,quickSlots:["missing"]}}]) {
    const result = await f.post("/api/arena-entry", input);
    assert(result.status >= 400 && result.status < 500);
    assert.equal(f.current().revision, revision);
    assert.notEqual(f.app.arenaRooms.directory.players.get(request.profileId)?.state, "reserved");
  }
});
test("a failed equipment write releases the pending entry and the same request can succeed later", async t => {
  const f = await fixture(t);
  const request = {profileId:f.current().id,requestId:randomUUID(),loadout:{skinId:"forest-spirit",quickSlots:[]}};
  const before = f.current().skinId;
  const failure = t.mock.method(f.store.journal, "stage", async () => { throw Error("test disk failure"); });
  assert.equal((await f.post("/api/arena-entry",request)).status,500);
  assert.equal(f.app.arenaRooms.preparing.size,0);
  assert.equal(f.saved().skinId,before);
  assert.equal(f.current().receipts[request.requestId],undefined);
  failure.mock.restore();
  assert.equal((await f.post("/api/arena-entry",request)).status,200);
  assert.equal(f.saved().skinId,request.loadout.skinId);
});
for (const [route, fields] of [
  ["/api/shop/buy", { boosterId: "candy" }],
  ["/api/profile/loadout", { skinId: "forest-spirit", quickSlots: [] }],
  ["/api/profile/loadout", { skinId: "forest-spirit", quickSlots: [], response:"arena-entry" }],
  ["/api/arena-entry", { loadout: { skinId: "forest-spirit", quickSlots: [] } }],
]) test(`${route} cannot publish if the player joins the arena during the disk write`, async t => {
  const f = await fixture(t), before = structuredClone(f.current()), gate = hold(t, f.store);
  const requestId = randomUUID();
  try {
    const request = f.post(route, { ...fields, requestId, ...(route === "/api/arena-entry" && { profileId: before.id }) });
    await gate.entered;
    const ws = new WebSocket(f.base.replace("http:", "ws:"), {
      headers: { Cookie: `sferorumiya_session=${f.user.token}` },
    });
    t.after(() => ws.terminate());
    const welcome = await new Promise((resolve, reject) => {
      ws.on("message", raw => { const m = JSON.parse(raw); if (m.type === "welcome") resolve(m); });
      ws.on("error", reject);
    });
    assert.ok(welcome.id);
    gate.release();
    const response = await request;
    assert.equal(response.status, 409);
    assert.equal(response.body.code, "ARENA_ACTIVE");
    assert.equal(f.current().receipts[requestId], undefined);
    assert.deepEqual(f.current().wallet, before.wallet);
    assert.deepEqual(f.current().inventory, before.inventory);
    assert.equal(f.current().skinId, before.skinId);
    assert.equal(f.saved().receipts[requestId], undefined);
  } finally { gate.release(); gate.restore(); }
});
test("account daily bonus is durable and cannot be collected twice by queued requests", async t => {
  const f = await fixture(t);
  legacyPurchase.activate(f.store, f.user.token, { kind: "vip", requestId: randomUUID() });
  const coins = f.current().wallet.coins, gate = hold(t, f.store);
  const body = { kind: "vip", currency: "coins", requestId: randomUUID() };
  try {
    const first = f.post("/api/profile/account-bonus", body);
    await gate.entered;
    const second = f.post("/api/profile/account-bonus", { ...body, requestId: randomUUID() });
    assert.equal(f.current().wallet.coins, coins);
    gate.release();
    assert.equal((await first).status, 200);
    assert.equal((await second).status, 409);
    assert.equal(f.current().wallet.coins, coins + 50);
    assert.equal(f.saved().wallet.coins, coins + 50);
    assert.equal((await f.post("/api/profile/account-bonus", body)).body.replay, true);
  } finally { gate.release(); gate.restore(); }
});
test("a failed lobby write leaves wallet, inventory and receipt untouched and allows retry", async t => {
  const f = await fixture(t), before = structuredClone(f.current());
  const body = { boosterId: "candy", requestId: randomUUID() };
  const mock = t.mock.method(f.store.journal, "stage", async () => { throw Error("test disk failure"); });
  assert.equal((await f.post("/api/shop/buy", body)).status, 500);
  assert.deepEqual(f.current().wallet, before.wallet);
  assert.deepEqual(f.current().inventory, before.inventory);
  assert.equal(f.current().receipts[body.requestId], undefined);
  mock.mock.restore();
  assert.equal((await f.post("/api/shop/buy", body)).status, 200);
  assert.equal(f.current().inventory.candy, (before.inventory.candy || 0) + 10);
});

test("first VIP/Premium activations have independent, durable three-day allowances", async t => {
  const f = await fixture(t), day = 86400000;
  const route = "/api/profile/first-status";
  const gifted = Date.now() + 7 * day;
  f.store.transact(f.user.token, randomUUID(), "earned-vip", p => { p.account = {...require("../../src/server/accounts/account-benefits").fresh(), vipUntil:gifted}; });
  const wallet = structuredClone(f.current().wallet);
  const order = {kind:"vip", requestId:randomUUID(), days:99};
  const gate = hold(t, f.store);
  try {
    const first = f.post(route, order);
    await gate.entered;
    const second = f.post(route, {...order, requestId:randomUUID()});
    assert.equal(f.current().account.vipUntil, gifted);
    gate.release();
    const result = await first;
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.profile.firstStatusDays, {vip:0, premium:3});
    assert.equal((await second).status, 409);
    assert.equal((await f.post(route, order)).body.replay, true);
  } finally { gate.release(); gate.restore(); }
  assert.equal(f.saved().account.vipUntil, gifted + 3 * day);
  const prior = Date.now();
  const premium = await f.post(route, {kind:"premium", requestId:randomUUID()});
  assert.equal(premium.status, 200);
  assert.deepEqual(premium.body.profile.firstStatusDays, {vip:0,premium:0});
  assert.ok(f.saved().account.premiumUntil >= prior + 3 * day);
  assert.ok(f.saved().account.premiumUntil <= Date.now() + 3 * day);
  assert.deepEqual(f.saved().wallet, wallet);
  assert.ok(f.saved().transactions.entries.every(e => !e.payment));
  assert.equal(f.saved().activity.values.vip, 0);
  assert.equal((await f.post(route, {kind:"lite", requestId:randomUUID()})).status, 400);
});

test("a failed write keeps the free activation available and a historical direct purchase consumes only its own offer", async t => {
  const f = await fixture(t), route = "/api/profile/first-status";
  legacyPurchase.purchase(f.store, f.user.token, {productId:"account:vip", confirmed:true, requestId:randomUUID()});
  assert.equal((await f.post(route, {kind:"vip",requestId:randomUUID()})).status, 409);
  const before = structuredClone(f.current()), order = {kind:"premium",requestId:randomUUID()};
  const fault = t.mock.method(f.store.journal,"stage",async () => { throw Error("isolated write failure"); });
  assert.equal((await f.post(route,order)).status, 500);
  fault.mock.restore();
  assert.deepEqual(f.current(), before);
  assert.deepEqual((await f.post(route,order)).body.profile.firstStatusDays, {vip:0,premium:0});
  assert.equal(f.saved().receipts[order.requestId], JSON.stringify(["first-status","premium"]));
});
