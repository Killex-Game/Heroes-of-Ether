"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const WebSocket = require("ws");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const policy = { ...require("../../config/arena-rooms.json"), levelGroups: false };

async function setup(t, filePath = null) {
  let at = 5000;
  const start = Date.now();
  const profiles = new ProfileStore({ filePath, now: () => start + at });
  const app = createGameServer({
    profiles,
    arenaPolicy: policy,
    autoTick: false,
    now: () => at,
    httpLimits: Object.fromEntries(
      Object.keys(require("../../src/server/http/request-rate-limits").HTTP_LIMITS).map((key) => [
        key,
        { capacity: 1000, perSecond: 1000 },
      ]),
    ),
    wallNow: () => start + at,
    testBots: { enabled: false },
  });
  const sockets = [];
  app.httpServer.listen(0, "127.0.0.1");
  await once(app.httpServer, "listening");
  const url = `http://127.0.0.1:${app.httpServer.address().port}`;
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    await app.close();
  });
  const player = () => {
    const auth = profiles.open();
    return { ...auth, cookie: `sferorumiya_session=${auth.token}` };
  };
  const api = async (auth, path, input) => {
    const response = await fetch(url + path, {
      method: input ? "POST" : "GET",
      headers: {
        Cookie: auth?.cookie || "",
        ...(input ? { "Content-Type": "application/json" } : {}),
      },
      body: input ? JSON.stringify(input) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  const reserve = (auth, preferredArenaId = null, requestId = randomUUID()) =>
    api(auth, "/api/arena-reservations", { preferredArenaId, requestId });
  const connect = (auth, reservation, overridePath) =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(
        url.replace("http:", "ws:") + (overridePath || reservation.wsPath),
        [`ticket.${reservation.ticket}`],
        { headers: { Cookie: auth.cookie } },
      );
      sockets.push(ws);
      const messages = [];
      ws.on("error", reject);
      ws.on("message", (raw) => {
        const value = JSON.parse(raw.toString());
        messages.push(value);
        if (value.type === "welcome") resolve({ ws, messages, welcome: value });
      });
      ws.on("close", (code) => {
        if (!messages.some((m) => m.type === "welcome")) reject(Error(`Closed ${code}`));
      });
    });
  const join = async (auth, room) => {
    const response = await reserve(auth, room);
    assert.equal(response.status, 200);
    return connect(auth, response.body);
  };
  return {
    app,
    profiles,
    api,
    player,
    reserve,
    connect,
    join,
    advance: (ms) => {
      at += ms;
    },
  };
}
async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error("Expected server message was not received");
}

test("Делегированная комната принимает свой билет один раз и не разделяет профиль между VPS", async t => {
  const env = await setup(t);
  const rooms = env.app.arenaRooms, roomId = "arena-2";
  const auth = env.player(), id = env.profiles.find(auth.token).id;
  const lease = rooms.attachOwner(roomId);
  assert.equal(env.app.rooms.has(roomId), false);
  const first = (await env.reserve(auth, roomId)).body;
  assert.equal(first.arenaId, roomId);
  const old = {}, current = {};
  assert.equal(rooms.claim(id, roomId, first.ticket), false);
  assert.equal(rooms.claimDelegated(id, roomId, first.ticket, randomUUID(), old), false);
  const profile = env.profiles.byId(id);
  const priorModeration = profile.moderation;
  profile.moderation = {ban:{until:null}};
  assert.equal(await env.app.claimDelegatedSeat(id, roomId, first.ticket, lease, old, ()=>true), false);
  profile.moderation = priorModeration;
  assert.equal(await env.app.claimDelegatedSeat(id, roomId, first.ticket, lease, old, ()=>false), false);
  assert.equal(await env.app.claimDelegatedSeat(id, roomId, first.ticket, lease, old, ()=>true), true);
  assert.equal(rooms.claimDelegated(id, roomId, first.ticket, lease, current), false);
  assert.equal((await env.api(auth, "/api/profile")).body.inArena, true);
  assert.equal(env.app.performanceStatus().online.arena, 1);
  assert.equal((await env.reserve(auth, "arena-1")).status, 409);
  assert.equal((await env.api(auth, "/api/joker/lobby", {action:"enter",view:"test"})).status, 409);
  assert.equal(rooms.releaseDelegated(id, old), true);
  const second = (await env.reserve(auth, roomId)).body;
  assert.equal(rooms.claimDelegated(id, roomId, second.ticket, lease, current), true);
  assert.equal(rooms.releaseDelegated(id, old), false);
  rooms.release(id);
  assert.equal(rooms.directory.players.get(id).state, "playing");
  env.advance(policy.workerHeartbeatTtlMs + 1);
  rooms.refresh();
  assert.equal(rooms.directory.rooms.get(roomId).status, "offline");
  assert.equal(env.app.performanceStatus().online.arena, 0);
  assert.equal(rooms.directory.heartbeat(roomId, lease), false);
  assert.equal((await env.reserve(auth, "arena-1")).status, 409);
  assert.equal(rooms.fenceOwner(roomId, lease), true);
  assert.throws(()=>rooms.attachOwner(roomId));
  assert.equal(rooms.releaseDelegated(id, current), true);
  const next = rooms.attachOwner(roomId);
  assert.notEqual(next, lease);
  assert.equal(rooms.fenceOwner(roomId, lease), false);
  assert.equal((await env.reserve(auth, "arena-1")).status, 200);
});

test("Срок истории брони сохраняет точную границу и учитывает перевод часов назад", async (t) => {
  const env = await setup(t);
  const first = env.player(), second = env.player(), third = env.player();
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  assert.equal((await env.reserve(first, "arena-1", ids[0])).status, 200);
  env.advance(-1000);
  const original = await env.reserve(second, "arena-1", ids[1]);
  assert.equal(original.status, 200);
  env.advance(500);
  assert.equal((await env.reserve(third, "arena-1", ids[2])).status, 200);
  env.advance(89500);
  assert.equal((await env.reserve(second, "arena-1", ids[1])).body.code, "RESERVATION_EXPIRED");
  env.advance(1);
  const again = await env.reserve(second, "arena-1", ids[1]);
  assert.equal(again.status, 200);
  assert.notEqual(again.body.ticket, original.body.ticket);
  assert.deepEqual(await env.reserve(second, "arena-1", ids[1]), again);
  assert.equal((await env.reserve(third, "arena-1", ids[2])).body.code, "RESERVATION_EXPIRED");
  assert.equal((await env.reserve(first, "arena-1", ids[0])).body.code, "RESERVATION_EXPIRED");
  env.advance(1000);
  assert.equal((await env.reserve(first, "arena-1", ids[0])).status, 200);
});

test("Продолжение жизни не строит внеочередной снимок соседней комнаты", async (t) => {
  const env = await setup(t);
  const actor = await env.join(env.player(), "arena-1");
  const observer = await env.join(env.player(), "arena-1");
  await env.join(env.player(), "arena-2");
  const player = env.app.rooms.get("arena-1").arena.players.get(actor.welcome.id);
  actor.ws.send(JSON.stringify({ type: "leaveLife", spawnSerial: player.spawnSerial }));
  await until(() => actor.messages.some((m) => m.type === "lifeEnded"));
  const other = env.app.rooms.get("arena-2").arena;
  const snapshot = t.mock.method(other, "snapshot");
  const peer = [...env.app.wss.clients].find(ws => ws.playerId === observer.welcome.id);
  const publish = t.mock.method(peer.stateStream, "publish");
  actor.messages.length = 0;
  actor.ws.send(JSON.stringify({ type: "continueLife", lifeId: player.lifeId }));
  await until(() => actor.messages.some((m) => m.type === "continueResult" && m.ok) &&
    actor.messages.some((m) => m.type === "state" && m.players?.some((p) => p.id === player.id)));
  assert.equal(snapshot.mock.callCount(), 0);
  assert.equal(publish.mock.callCount(), 0);
  env.app.tick();
  assert.equal(snapshot.mock.callCount(), 1);
  assert.equal(publish.mock.callCount(), 1);
});

test("Комнаты изолируют снимки, поглощение и чат, сохраняя единый профиль", async (t) => {
  const env = await setup(t),
    a = env.player(),
    b = env.player(),
    c = env.player();
  const ca = await env.join(a, "arena-1"),
    cb = await env.join(b, "arena-2"),
    cc = await env.join(c, "arena-1");
  assert.equal(cb.welcome.arenaId, "arena-2");
  const pa = env.app.rooms.get("arena-1").arena.players.get(ca.welcome.id);
  const pb = env.app.rooms.get("arena-2").arena.players.get(cb.welcome.id);
  Object.assign(pa, { x: 500, y: 500, mass: 1000, targetX: 500, targetY: 500 });
  Object.assign(pb, { x: 500, y: 500, mass: 20, targetX: 500, targetY: 500 });
  env.advance(100);
  env.app.tick();
  await until(() =>
    ca.messages.some((m) => m.type === "state" && m.players?.some((p) => p.id === cc.welcome.id)),
  );
  for (const m of ca.messages.filter((m) => m.type === "state"))
    assert.equal(
      m.players.some((p) => p.id === cb.welcome.id),
      false,
    );
  assert.equal(pb.dead, false);
  ca.ws.send(
    JSON.stringify({ type: "chatSend", text: "Сообщение первой арены", requestId: randomUUID() }),
  );
  await until(() => cc.messages.some((m) => m.type === "chatMessage"));
  assert.equal(
    cb.messages.some((m) => m.type === "chatMessage"),
    false,
  );
  assert.equal(cb.messages.find((m) => m.type === "chatHistory").messages.length, 0);
  const profile = await env.api(a, "/api/profile");
  assert.equal(profile.body.profile.id, a.profile.id);
});

test("Чат и результаты жизней адресуются комнате без обхода всех подключений", async (t) => {
  const env = await setup(t);
  const a = await env.join(env.player(), "arena-1");
  const b = await env.join(env.player(), "arena-2");
  const c = await env.join(env.player(), "arena-1");
  const allPeers = t.mock.method(env.app.wss.clients, Symbol.iterator);
  a.ws.send(JSON.stringify({ type: "chatSend", text: "Сообщение команды", requestId: randomUUID() }));
  await until(() => c.messages.some((m) => m.type === "chatMessage"));
  assert.equal(allPeers.mock.callCount(), 0, "room chat must not scan global peers");
  assert.ok(!b.messages.some((m) => m.type === "chatMessage"));

  const firstRoom = env.app.rooms.get("arena-1").arena;
  const secondRoom = env.app.rooms.get("arena-2").arena;
  const firstLife = firstRoom.players.get(a.welcome.id);
  const secondLife = secondRoom.players.get(b.welcome.id);
  a.ws.send(JSON.stringify({ type: "leaveLife", spawnSerial: firstLife.spawnSerial }));
  await until(() => a.messages.some((m) => m.type === "lifeEnded"));
  assert.ok(!b.messages.some((m) => m.type === "lifeEnded"));
  assert.ok(!c.messages.some((m) => m.type === "lifeEnded"));

  b.ws.send(JSON.stringify({ type: "leaveLife", spawnSerial: secondLife.spawnSerial }));
  await until(() => b.messages.some((m) => m.type === "lifeEnded"));
  assert.equal(a.messages.find((m) => m.type === "lifeEnded").result.id, firstLife.lifeId);
  assert.equal(b.messages.find((m) => m.type === "lifeEnded").result.id, secondLife.lifeId);
  assert.equal(a.messages.filter((m) => m.type === "lifeEnded").length, 1);
  assert.ok(!c.messages.some((m) => m.type === "lifeEnded"));
  assert.equal(allPeers.mock.callCount(), 2, "one global snapshot pass per departure, not another for its receipt");
  await until(() => c.messages.some((m) => m.type === "state" &&
    m.events?.some((event) => event.type === "left" && event.playerId === a.welcome.id)));
  assert.ok(!c.messages.some((m) => m.type === "state" &&
    m.events?.some((event) => event.type === "left" && event.playerId === b.welcome.id)));
  assert.ok(!b.messages.some((m) => m.type === "state" &&
    m.events?.some((event) => event.type === "left" && event.playerId === a.welcome.id)));

  const closed = once(c.ws, "close");
  c.ws.close();
  await closed;
  await until(() => env.app.wss.clients.size === 2);
  const replacement = await env.join(env.player(), "arena-1");
  allPeers.mock.resetCalls();
  replacement.ws.send(JSON.stringify({ type: "chatSend", text: "Снова на арене", requestId: randomUUID() }));
  await until(() => a.messages.some((m) => m.type === "chatMessage" && m.message.text === "Снова на арене"));
  assert.equal(allPeers.mock.callCount(), 0);
  assert.ok(!b.messages.some((m) => m.type === "chatMessage"));
});

test("Бронь повторяется без второго места, чужой билет и другая комната отклоняются", async (t) => {
  const env = await setup(t),
    a = env.player(),
    b = env.player(),
    id = randomUUID();
  const [one, two] = await Promise.all([
    env.reserve(a, "arena-2", id),
    env.reserve(a, "arena-2", id),
  ]);
  assert.deepEqual(one, two);
  assert.equal(env.app.arenaRooms.directory.roomOccupancy("arena-2"), 1);
  await assert.rejects(env.connect(b, one.body), /409/);
  await assert.rejects(env.connect(a, one.body, "/ws/arena-3"), /409/);
  const joined = await env.connect(a, one.body);
  assert.equal((await env.reserve(a, "arena-3")).status, 409);
  await assert.rejects(env.connect(a, one.body), /409/);
  joined.ws.close();
  await once(joined.ws, "close");
  await until(() => env.app.wss.clients.size === 0);
  const again = await env.reserve(a, "arena-3");
  assert.equal(again.status, 200);
  assert.equal((await env.connect(a, again.body)).welcome.arenaId, "arena-3");
  const rooms = (await env.api(a, "/api/arenas")).body.arenas;
  assert.equal(rooms.find((r) => r.id === "arena-2").playing, 1);
  assert.equal(rooms.find((r) => r.id === "arena-3").playing, 1);
});

test("Повторный вход в ту же комнату создаёт отдельные жизни, модели уходят каждая в свой срок", async (t) => {
  const env = await setup(t),
    a = env.player();
  const room = env.app.rooms.get("arena-1").arena;
  let lastResult;
  for (let i = 0; i < 2; i++) {
    const joined = await env.join(a, "arena-1");
    const original = room.players.get(joined.welcome.id);
    const firstResult = env.profiles.find(a.token).progress.lastLife;
    if (i) assert.deepEqual(firstResult, lastResult);
    joined.ws.send(JSON.stringify({ type: "leaveLife", spawnSerial: original.spawnSerial }));
    await until(() => joined.messages.some((m) => m.type === "lifeEnded"));
    lastResult = structuredClone(env.profiles.find(a.token).progress.lastLife);
    joined.ws.close();
    await once(joined.ws, "close");
    await until(() => env.app.wss.clients.size === 0);
    env.advance(1000);
    env.app.tick();
  }
  const current = await env.join(a, "arena-1");
  const active = room.players.get(current.welcome.id);
  const remnants = [...room.players.values()].filter((p) => p.isRemnant);
  assert.equal(remnants.length, 2);
  const listed = (await env.api(a, "/api/arenas")).body.arenas[0];
  assert.equal(listed.name, "Альфа");
  assert.equal(listed.playing, 3);
  assert.equal(new Set([active.id, ...remnants.map((p) => p.id)]).size, 3);
  assert.ok(remnants.every((p) => !p.profileId && p.departedProfileId === a.profile.id));
  env.advance(13001);
  env.app.tick();
  assert.equal((await env.api(a, "/api/arenas")).body.arenas[0].playing, 2);
  assert.equal(active.dead, false);
  assert.deepEqual(env.profiles.find(a.token).progress.lastLife, lastResult);
  env.advance(1000);
  env.app.tick();
  assert.equal((await env.api(a, "/api/arenas")).body.arenas[0].playing, 1);
  assert.equal(env.profiles.find(a.token).progress.session.id, active.lifeId);
});

test("Оставшаяся модель учитывается в 30 местах, но не занимает дополнительное место профиля в лобби", async (t) => {
  const env = await setup(t),
    a = env.player();
  const joined = await env.join(a, "arena-1");
  joined.ws.terminate();
  await once(joined.ws, "close");
  await until(() => env.app.wss.clients.size === 0);
  for (let i = 0; i < 29; i++)
    assert.equal((await env.reserve(env.player(), "arena-1")).body.arenaId, "arena-1");
  const next = await env.reserve(a, "arena-1");
  assert.equal(next.status, 200);
  assert.equal(next.body.arenaId, "arena-2");
  assert.equal(next.body.name, "Бета");
  assert.equal(next.body.redirected, true);
  assert.equal(env.app.arenaRooms.directory.players.size, 30);
  assert.equal(env.app.arenaRooms.directory.occupancy(), 31);
});

test("Заявки обновляются через присутствие без открытия клана, только для разрешённых ролей", async (t) => {
  const env = await setup(t),
    head = env.player(),
    applicant = env.player();
  const { ClanService } = require("../../src/server/clans/clan-service");
  const clans = new ClanService(env.profiles);
  for (const who of [head, applicant]) {
    const profile = env.profiles.find(who.token);
    profile.level = 12;
    profile.progress.xp = require("../../src/server/progression/experience-progression").xpForLevel(
      12,
    );
    profile.wallet.coins = 2000;
  }
  clans.mutate(head.token, {
    action: "create",
    requestId: randomUUID(),
    name: "Проверка",
    prefix: "ТЕСТ",
    description: "",
    emblem: "grove",
    privacy: "closed",
  });
  const clanId = env.profiles.find(head.token).clanId;
  assert.equal((await env.api(head, "/api/presence")).body.menuNotifications.clanApplications, 0);
  clans.mutate(applicant.token, { action: "apply", clanId, requestId: randomUUID() });
  assert.equal((await env.api(head, "/api/presence")).body.menuNotifications.clanApplications, 1);
  assert.equal(
    (await env.api(applicant, "/api/presence")).body.menuNotifications.clanApplications,
    0,
  );
  const member = env.player(),
    profile = env.profiles.find(member.token);
  const clan = env.profiles.data.clans[clanId];
  profile.clanId = clanId;
  clan.members.push(profile.id);
  for (const [role, count] of [
    ["member", 0],
    ["officer", 1],
    ["manager", 1],
  ]) {
    clan.roles[profile.id] = role;
    assert.equal(
      (await env.api(member, "/api/presence")).body.menuNotifications.clanApplications,
      count,
    );
    assert.equal(env.profiles.view(profile).menuNotifications.clanApplications, count);
  }
  clan.competition.recruits[profile.id] = env.profiles.now() + 100000;
  assert.equal((await env.api(member, "/api/presence")).body.menuNotifications.clanApplications, 0);
  clans.mutate(head.token, {
    action: "accept",
    clanId,
    memberId: applicant.profile.id,
    requestId: randomUUID(),
  });
  assert.equal((await env.api(head, "/api/presence")).body.menuNotifications.clanApplications, 0);
});

test("30 мест, перенаправление, расширение до пяти арен и истечение брони", async (t) => {
  const env = await setup(t),
    players = Array.from({ length: 80 }, () => env.player());
  for (const p of players.slice(0, 30))
    assert.equal((await env.reserve(p, "arena-1")).body.arenaId, "arena-1");
  const next = await env.reserve(players[30], "arena-1");
  assert.equal(next.body.arenaId, "arena-2");
  assert.equal(next.body.redirected, true);
  for (const p of players.slice(31)) assert.equal((await env.reserve(p)).status, 200);
  assert.equal(env.app.rooms.size, 5);
  const list = await env.api(players[0], "/api/arenas");
  assert.equal(list.body.arenas.length, 5);
  assert.ok(list.body.arenas.every((room) => room.capacity === 30 && room.playing + room.reserved <= 30));
  env.advance(15001);
  const expired = await env.api(players[0], "/api/arenas");
  assert.equal(
    expired.body.arenas.reduce((n, room) => n + room.reserved, 0),
    0,
  );
  assert.equal(env.app.rooms.size, 5);
});

test("Отмена брони не отменяет новую попытку, повтор использованного запроса не создаёт место", async (t) => {
  const env = await setup(t),
    a = env.player(),
    id = randomUUID();
  await env.reserve(a, "arena-1", id);
  await env.api(a, "/api/arena-reservations/cancel", { requestId: id });
  assert.equal((await env.reserve(a, "arena-1", id)).body.code, "RESERVATION_EXPIRED");
  const next = await env.reserve(a, "arena-3");
  await env.api(a, "/api/arena-reservations/cancel", { requestId: id });
  assert.equal((await env.connect(a, next.body)).welcome.arenaId, "arena-3");
});

test("Сохранённый выбор ещё не открытой арены переводит игрока в доступную комнату", async (t) => {
  const env = await setup(t),
    a = env.player();
  const result = await env.reserve(a, "arena-13");
  assert.equal(result.status, 200);
  assert.equal(result.body.redirected, true);
  assert.equal(result.body.arenaId, "arena-1");
});

test("Прогресс двух комнат сохраняется при остановке и восстанавливается из файла", async (t) => {
  const fs = require("node:fs"),
    path = require("node:path"),
    os = require("node:os");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "sferorumiya-rooms-test-"));
  const filePath = path.join(folder, "profiles.json");
  const env = await setup(t, filePath);
  t.after(async () => {
    await env.app.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const a = env.player(),
    b = env.player();
  await env.join(a, "arena-1");
  await env.join(b, "arena-2");
  env.advance(61000);
  env.app.tick();
  await env.app.close();
  const before = structuredClone(env.profiles.data.profiles);
  const restored = new ProfileStore({ filePath, now: env.profiles.now });
  assert.deepEqual(restored.data.profiles, before);
  for (const auth of [a, b])
    assert.ok(restored.find(auth.token).progress.lastLife.durationSeconds >= 61);
});

test("Отказ записи старта освобождает бронь и не создаёт игровую жизнь", async (t) => {
  const env = await setup(t),
    a = env.player();
  const booking = await env.reserve(a, "arena-2");
  const save = env.profiles.save;
  env.profiles.save = () => {
    throw Error("simulated write failure");
  };
  await assert.rejects(env.connect(a, booking.body), /1011/);
  env.profiles.save = save;
  assert.equal(env.app.rooms.get("arena-2").arena.players.size, 0);
  assert.equal(env.app.arenaRooms.directory.roomOccupancy("arena-2"), 0);
  assert.equal((await env.join(a, "arena-2")).welcome.arenaId, "arena-2");
});

test("Отказ сохранения замораживает обе арены, повтор пакета начисляет прогресс один раз", async (t) => {
  const env = await setup(t),
    a = env.player(),
    b = env.player();
  await env.join(a, "arena-1");
  await env.join(b, "arena-2");
  const before = structuredClone(env.profiles.data);
  const save = env.profiles.save;
  env.profiles.save = () => {
    throw Error("simulated write failure");
  };
  env.advance(61000);
  env.app.tick();
  assert.deepEqual(env.profiles.data, before);
  const ticks = [...env.app.rooms.values()].map((room) => room.arena.tick);
  env.app.tick();
  assert.deepEqual(
    [...env.app.rooms.values()].map((room) => room.arena.tick),
    ticks,
  );
  env.profiles.save = save;
  env.app.tick();
  const progress = [a, b].map((auth) => structuredClone(env.profiles.find(auth.token).progress));
  env.app.tick();
  for (const [i, auth] of [a, b].entries())
    assert.deepEqual(env.profiles.find(auth.token).progress, progress[i]);
});

test("Причина закрытия обычного сокета учитывается один раз", async t => {
  const env = await setup(t);
  const a = await env.join(env.player(), "arena-1");
  const closed = once(a.ws, "close");
  a.ws.send(Buffer.from([0]));
  await closed;
  await until(() => env.app.wss.clients.size === 0);
  assert.deepEqual(env.app.performanceStatus().ordinaryCloseReasons, { "binary-input": 1 });
});

test("После паузы сервера устаревающие движения не отбирают последние токены у остановки", async t => {
  const env = await setup(t);
  const a = await env.join(env.player(), "arena-1");
  const actor = env.app.rooms.get("arena-1").arena.players.get(a.welcome.id);
  env.advance(1000); env.app.tick();
  const send = (type, fields = {}) => a.ws.send(JSON.stringify({ type, spawnSerial: actor.spawnSerial, ...fields }));
  for (let i = 0; i < 72; i++) send("clientTiming");
  for (let i = 0; i < 41; i++) send("move", { x: 900, y: 900 });
  send("stop");
  await until(() => actor.stopped && env.app.performanceStatus().ordinaryInputDiscards.move === 1);
  assert.equal(a.ws.readyState, WebSocket.OPEN);
  const closed = once(a.ws, "close");
  for (let i = 0; i < 40; i++) send("move", { x: 900, y: 900 });
  await closed;
  assert.deepEqual(env.app.performanceStatus().ordinaryInputLimitTypes, { move: 1 });
});

test("Публичная бронь направляет игрока в свою комнату и закрывается при смене её владельца", async t => {
  const env = await setup(t);
  const rooms = env.app.arenaRooms;
  const player = env.player();
  const profileId = env.profiles.find(player.token).id;
  const roomId = "arena-2";
  const lease = rooms.attachOwner(roomId);
  const protocol = require("../../public/shared/arena-wire").PROTOCOL;
  const session = {};
  let forwarded;
  const worker = new WebSocket.WebSocketServer({
    host: "127.0.0.1", port: 0, perMessageDeflate: false,
    verifyClient({req}, done) {
      forwarded = req.headers;
      const offers = forwarded["sec-websocket-protocol"].split(",").map(s => s.trim());
      const ticket = offers.find(x => x.startsWith("ticket."))?.slice(7);
      env.app.claimDelegatedSeat(profileId, roomId, ticket, lease, session, () => !req.socket.destroyed)
        .then(accepted => done(accepted, 403), () => done(false, 503));
    },
  });
  await once(worker, "listening");
  worker.on("connection", socket => {
    socket.on("message", data => socket.send(data));
    socket.once("close", () => rooms.releaseDelegated(profileId, session));
  });
  t.after(async () => {
    for (const socket of worker.clients) socket.terminate();
    await new Promise(resolve => worker.close(resolve));
  });
  rooms.registerTransport(roomId, lease, worker.address().port);
  const seat = (await env.reserve(player, roomId)).body;
  const url = "ws://127.0.0.1:" + env.app.httpServer.address().port + seat.wsPath;
  const connect = auth => new WebSocket(url, [protocol, "ticket." + seat.ticket], {
    headers: {Cookie: auth.cookie},
  });
  const stranger = connect(env.player());
  assert.match((await once(stranger, "error"))[0].message, /409/);
  assert.equal(forwarded, undefined);
  const client = connect(player);
  t.after(() => client.terminate());
  await once(client, "open");
  assert.equal(forwarded.cookie, undefined);
  assert.equal(forwarded.authorization, undefined);
  assert.equal(client.protocol, protocol);
  const answer = once(client, "message");
  client.send("room-ready");
  assert.equal((await answer)[0].toString(), "room-ready");
  const repeat = connect(player);
  assert.match((await once(repeat, "error"))[0].message, /409/);
  const closed = once(client, "close");
  assert.equal(rooms.fenceOwner(roomId, lease), true);
  await closed;
});
