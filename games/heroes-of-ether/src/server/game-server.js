/* HTTP API, WebSocket, игровой цикл и корректное завершение сервера. */
"use strict";
const http = require("node:http");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { isDeepStrictEqual } = require("node:util");
const { createHash, randomUUID } = require("node:crypto");
const WebSocket = require("ws");
const { Arena, RULES, cleanName } = require("./arena/arena-simulation");
const mechanicsRules = require("./runtime/game-mechanics");
const { catalogFor, catalogUpdate } = require("./boosters/arena-booster-rules");
const { ArenaStateWorkers } = require("./arena/state-workers");
const easterHunt = require("./events/easter-hunt/easter-hunt");
const arenaVisibility = require("./arena/visibility");
const { ProfileStore } = require("./profiles/profile-store");
const { ArenaBoosterQueue } = require("./profiles/arena-booster-queue");
const petService = require("./pets/pet-service");
const rouletteService = require("./roulette/roulette-service");
const arenaPets = require("./pets/arena-pets");
const accessoryAbilities = require("./arena/accessory-abilities");
const { BOOSTERS, BoosterError, publicCatalog } = require("./boosters/booster-catalog");
const studioItems = require("./shop/studio-items");
const { ClanService } = require("./clans/clan-service");
const { RequestLimits, HTTP_LIMITS } = require("./http/request-rate-limits");
const { PLAYER_REF_PROTOCOL, EFFECT_TIMER_PROTOCOL, GROUPED_MOTION_PROTOCOL, ENTITY_ORDER_PROTOCOL, PROJECTILE_AREA_PROTOCOL, SPARSE_FRAME_PROTOCOL, ROOM_HEADER_PROTOCOL } = require("../../public/shared/arena-wire");
const { ArenaInputBudget } = require("./arena/input-budget");
const { serveStatic } = require("./http/static-file-server");
const { clientAddress, secureRequest } = require("./http/trusted-proxy");
const { ChatService } = require("./chat/chat-service");
const { OwnerAccess } = require("./admin/owner-access");
const { OwnerService } = require("./admin/owner-service");
const { Maintenance } = require("./runtime/maintenance");
const { ArenaTestingGate } = require("./runtime/arena-testing-gate");
const { EventManager } = require("./events/event-manager");
const { activeBan, requirePlayable, publicBan } = require("./admin/moderation");
const loadout = require("../../public/shared/quick-slot-rules"),
  accounts = require("./accounts/account-benefits");

const { sessionCookie } = require("../../public/shared/platform-contract");
function cookieToken(req) {
  return (req.headers.cookie || "")
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(sessionCookie + "="))
    ?.slice(sessionCookie.length + 1);
}
function sameOrigin(req, trustLoopbackProxy = false) {
  const {origin, host} = req.headers;
  if (origin === undefined) return req.headers["sec-fetch-site"] !== "cross-site";
  if (!host) return false;
  try {
    const scheme = secureRequest(req, trustLoopbackProxy) ? "https:" : "http:";
    return origin === new URL(scheme + "//" + host).origin;
  } catch {
    return false;
  }
}
async function jsonBody(req, limit = 4096) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new BoosterError("Слишком большой запрос.", 413);
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw Error();
    return data;
  } catch (_) {
    throw new BoosterError("Некорректный запрос.");
  }
}

function createGameServer({
  arena = null,
  arenaPolicy = null,
  publicDir = path.join(__dirname, "../../public"),
  now = () => performance.now(),
  wallNow = () => Date.now(),
  rateNow = now,
  autoTick = true,
  testRegistrationCleanup = false,
  maxPlayers = 32,
  profiles = new ProfileStore(),
  httpLimits = HTTP_LIMITS,
  trustLoopbackProxy = false,
  shutdownGraceMs = 2000,
  stateWorkerCount = 0,
  stateWorkerRoomLimit = 3,
  stateWorkerPackedFood = false,
  stateWorkerPackedParts = true,
  arenaProgressGroupSize = 4,
  experimentalStepPool = null,
  arenaBoosterFairRetries = false,
  arenaBoosterBatchSize = 32,
  externalBoosterQueue = null,
  chat = new ChatService({ now: wallNow }),
  ownerAccess = new OwnerAccess(),
  events = new EventManager({ now: wallNow }),
  maintenance = new Maintenance(),
  arenaTesting = new ArenaTestingGate(),
  monitorDirectory = null,
  socialConfig = null,
  databaseMonitor = () => null,
  databaseMetrics = () => {},
} = {}) {
  const social = new (require("./platform/sessions").PlatformSessions)(socialConfig, { now: wallNow });
  const sessionToken = req => ownerEntry.requestTokens.get(req) || social.token(req, cookieToken);
  // Construct the first grouped room at its actual size before food is spawned.
  // Explicit Arena instances remain a fixture/embedding override.
  arena ||= new Arena({ world: arenaPolicy && arenaPolicy.levelGroups !== false
    ? require("./arena/arena-names").groups[0].world : undefined });
  function configureArena(simulation) {
    const settings = mechanicsRules.values(profiles.data);
    simulation.setPhysics(settings);
    simulation.boosters = catalogFor(settings);
  }
  configureArena(arena);
  let shopSnapshot;
  function profileCatalog(knownVersion) {
    const world = profiles.data;
    const shop = studioItems.state(world);
    const boosters = catalogFor(mechanicsRules.values(world));
    const mechanics = world.administration?.studioMechanics?.revision ?? 0;
    if (!shopSnapshot || shopSnapshot.shop !== shop || shopSnapshot.boosters !== boosters ||
        shopSnapshot.revision !== shop.revision || shopSnapshot.mechanics !== mechanics) {
      const catalog = studioItems.boostersForShop(world, publicCatalog(boosters));
      const version = createHash("sha256").update(JSON.stringify(catalog)).digest("base64url");
      shopSnapshot = { shop, boosters, revision: shop.revision, mechanics, catalog, version };
    }
    return { catalogVersion: shopSnapshot.version,
      catalog: knownVersion === shopSnapshot.version ? undefined : shopSnapshot.catalog };
  }
  if (!Number.isFinite(shutdownGraceMs) || shutdownGraceMs < 0)
    throw new RangeError("Invalid shutdown grace period");
  if (!Number.isInteger(arenaProgressGroupSize) || arenaProgressGroupSize < 1 || arenaProgressGroupSize > 16)
    throw new RangeError("Invalid progress group size");
  const { ArenaEmotes, supportsEmoteBatch } = require("./arena/emotes");
  const emotes = new ArenaEmotes();
  const root = path.resolve(publicDir);
  const newsMedia = new (require('./admin/news-media').NewsMedia)(profiles.filePath ? path.join(path.dirname(profiles.filePath),'news-media') : null);
  const feedback = ownerAccess.sendFeedback ? null : new (require('./admin/feedback-store').FeedbackStore)({
    file:profiles.filePath?path.join(path.dirname(profiles.filePath),'standalone-feedback','feedback.wal'):null,now:wallNow});
  profiles.ownerId = ownerAccess.ownerId;
  profiles.events = events;
  const requestLimits = new RequestLimits({ now: rateNow, limits: httpLimits });
  const profileConnections = new Map();
  const onOrdinaryArena = id => profileConnections.has(id) || arenaRooms.delegatedSessions.has(id) || arenaRooms.returns.has(id);
  // Ordinary arena peers are owned by their room, independently of profile
  // connections (which only track authenticated players).
  const arenaPeers = new WeakMap();
  const ordinaryCloseReasons = Object.create(null), countedOrdinaryClose = new WeakSet();
  const ordinaryInputLimitTypes = Object.create(null), ordinaryInputDiscards = { move: 0, viewport: 0 };
  const { BossEvent } = require("./events/joker-and-magician/joker-event");
  const winterRules = require("./events/winter-bustle/winter-bustle");
  const joker = new BossEvent(profiles, events, wallNow);
  const winter = new BossEvent(profiles, events, wallNow, {...winterRules,key:"winter"});
  const bossEvents = [joker,winter];
  const occupiedBoss = id => joker.occupied(id) ? joker : winter.occupied(id) ? winter : null;
  const stateWorkers = new ArenaStateWorkers({
    maxWorkers: stateWorkerCount,
    maxRooms: stateWorkerRoomLimit,
    packedFood: stateWorkerPackedFood,
    packedParts: stateWorkerPackedParts,
    now: rateNow,
  });
  if (externalBoosterQueue && externalBoosterQueue.profiles !== profiles)
    throw new Error("External action queue belongs to another profile store");
  const boosterQueue = externalBoosterQueue || new ArenaBoosterQueue(profiles, { fairRetries: arenaBoosterFairRetries, maxBatchSize: arenaBoosterBatchSize, lobbyReserve: 64 });
  for (const event of bossEvents) {
    event.blocked = id => !!activeBan(profiles.byId(id), wallNow()) || onOrdinaryArena(id);
    event.actions = boosterQueue;
    event.chatHistory = sendChatHistory;
    event.sendChat = sendArenaChat;
    event.disabled = id => closing || arenaTesting.active || (maintenance.active && (id !== ownerAccess.ownerId || !ownerEntry.valid()));
    event.privateRoomOwner = () => maintenance.active ? ownerAccess.ownerId : undefined;
  }
  const eventViews = new (require("./runtime/event-lobby-views").EventLobbyViews)(wallNow);
  const presence = new (require("./runtime/player-presence").PlayerPresence)({
    now: wallNow,
  });
  const inPlayerArena = id => onOrdinaryArena(id) || !!occupiedBoss(id);
  const onlineCounts = () => presence.counts(
    arenaRooms.connectedProfileIds(),
    id => { const player = profiles.byId(id); return !!player && !player.testBot; },
    joker.positions,winter.positions,
  );
  profiles.onlineLocation = id => joker.positions.has(id) ? "Арена Джокера" : winter.positions.has(id) ? "Арена Злой белки" :
    onOrdinaryArena(id) ? "На арене" : presence.location(id)==="joker-lobby" ? "Лобби Джокера и Фокусника" :
      presence.location(id)==="winter-lobby" ? "Новогодняя суета" : null;
  profiles.isOnline = id => inPlayerArena(id) || presence.isOnline(id);
  profiles.clanArenaFor = (viewer, member) => !inPlayerArena(viewer) && arenaRooms.memberArena(viewer, member);
  // Reads and unrelated lobby changes must not settle the day ahead of queued
  // arena progress. The ordinary flush/timer retries after durable publication.
  const clanQuestBoundary = require("./arena/clan-quest-boundary");
  profiles.clanQuestSettlementReady = at => !arenaBatches.some(b=>b.at<=at) &&
    !(pendingProgress && pendingProgress.at<=at) &&
    !clanQuestBoundary.pending(profiles, rooms, lastArenaProgressAt, at);
  chat.profileFor = (id) => profiles.byId(id);
  chat.clanFor = (profile) => profiles.data.clans[profile.clanId] || null;
  chat.canCredit = id => !profiles.journal || boosterQueue.hasCapacity(id);
  chat.onAccepted = (id, count) => {
    const profile = profiles.byId(id);
    if (!profile || count <= (profile.activity.chatAccepted || 0)) return;
    if (!profiles.journal) return profiles.chatAccepted(id, count);
    // The chat WAL already owns this absolute count. Apply its achievement in
    // the normal asynchronous profile queue; retry/restart cannot double it.
    return new Promise((resolve, reject) => boosterQueue.use({
      owner: id,
      prepare(batch) { profiles.chatAccepted(id, count, batch); return { finish: resolve }; },
      fail: reject,
    }));
  };
  chat.moderation = new (require("./chat/chat-moderation").ChatModeration)({
    profiles, now: wallNow, onBan: disconnectBanned, actionQueue: boosterQueue,
  });
  const { inspect: inspectArenaInput } = require("./arena/input-integrity");
  const killSettings = require("./admin/kill-settings");
  let kill, lobbyKill, killSessions;
  function syncKill() {
    const enabled = killSettings.read(profiles).enabled;
    if (enabled === !!kill) return;
    if (enabled) {
      const detector = new (require("./arena/kill-detector").KillDetector)({ profiles, actionQueue: boosterQueue, now: wallNow,
        onError: error => console.error("Не удалось сохранить подозрение Kill:", error.message) });
      lobbyKill = new (require("./arena/kill-lobby-detector").KillLobbyDetector)({ profiles,
        report: (id, evidence) => detector.report(id, evidence), onError: detector.onError });
      killSessions = new WeakMap();
      kill = detector;
    } else {
      kill.stopped = true;
      kill = lobbyKill = killSessions = null;
    }
  }
  syncKill();
  function observeLobbyAction(observer, token, path, body, result, at, req) {
    if (!observer || observer !== lobbyKill) return;
    try { observer.accept(profiles.find(token), path, body, result, at,
      { stalled: wallNow() - at > 1000 || rateNow() - stalledAt < 2000,
        address:req && clientAddress(req, trustLoopbackProxy), agent:req?.headers["user-agent"] }); }
    catch (error) { console.error('Не удалось обработать наблюдение Kill в лобби:', error.message); }
  }
  chat.syncProgress();
  const clans = new ClanService(profiles);
  const { ArenaRooms } = require("./arena/arena-rooms");
  const roomSettings = new (require("./admin/studio-rooms").StudioRooms)(profiles, arenaPolicy
    ? Object.fromEntries(Object.entries(arenaPolicy).filter(([key]) => key !== "levelGroups"))
    : { arenaCapacity: maxPlayers, minimumArenas: 1, spareSeatsBeforeExpansion: 0 });
  const arenaRooms = new ArenaRooms({
    levelGroups: !!arenaPolicy && arenaPolicy.levelGroups !== false,
    profileFor: (id) => profiles.byId(id),
    recoveryRecordFor: (id) => profiles.data.residentRooms?.[id],
    policy: roomSettings.active,
    now: wallNow,
    gameNow: now,
    connections: profileConnections,
    holdRemnants: !!arenaPolicy,
    createRoom: (id, group) => {
      const band = require("./arena/arena-names").groups.find(g => g.id === group);
      const simulation = id === "arena-1" ? arena : new Arena({ world: band?.world });
      if (simulation !== arena) configureArena(simulation);
      simulation.maxParts = band?.maxParts ?? 16;
      return { id, arena: simulation };
    },
  });
  const rooms = arenaRooms.rooms;
  let tickSequence = 0;
  const scenarios = new (require("./runtime/scenario-metrics").ScenarioMetrics)();
  for (const event of bossEvents) event.metrics = scenarios;
  const performanceMonitor = new (require("./runtime/performance-monitor").PerformanceMonitor)({ observeLoop: autoTick });
  function performanceStatus(collector = false) {
    let activePlayers = 0, parts = 0;
    const scenarioSnapshot = collector ? scenarios.snapshot(rooms.values(), joker.rooms, winter.rooms) : null;
    if (scenarioSnapshot) {
      activePlayers = scenarioSnapshot.ordinary.players + scenarioSnapshot.joker.players + scenarioSnapshot.winter.players;
      parts = scenarioSnapshot.ordinary.parts + scenarioSnapshot.joker.parts + scenarioSnapshot.winter.parts;
    }
    else for (const room of rooms.values()) for (const p of room.arena.players.values())
      if (!p.dead && !p.isRemnant) { activePlayers++; parts += p.parts?.length || 1; }
    if (!scenarioSnapshot) for (const event of bossEvents) for (const room of event.rooms) for (const player of room.physics.players.values()) {
      if (!player.dead && !player.abandoned) { activePlayers++; parts += player.parts?.length || 1; }
    }
    const memory = process.memoryUsage();
    const constrained = process.constrainedMemory?.() || 0;
    const memoryLimit = constrained > 0 ? Math.min(constrained, require("node:os").totalmem()) : null;
    return { ...performanceMonitor.snapshot(), capturedAt: wallNow(), uptimeSeconds: Math.floor(process.uptime()), targetTickMs: RULES.TICK_MS,
      arena: { rooms: rooms.size + joker.rooms.size + winter.rooms.size, activePlayers, parts,
        connections: wss.clients.size + joker.peers.size + winter.peers.size },
      online: onlineCounts(),
      memoryMiB: { resident: Math.round(memory.rss / 1048576), heapUsed: Math.round(memory.heapUsed / 1048576), limit: memoryLimit ? Math.floor(memoryLimit / 1048576) : null },
      persistence: { arenaBatches: arenaBatches.length, queuedActions: boosterQueue.waiting.length,
        paused: arenaProgressPaused(), staging: !!boosterQueue.staging,
        walRevision: profiles.journal?.revision ?? null, pendingWalBytes: profiles.journal?.pendingBytes ?? 0, maxWalBytes: profiles.journal?.maxPendingBytes ?? null },
      ...(collector ? { scenarios: scenarioSnapshot, database: databaseMonitor() } : {}),
      stateWorkers: { ...stateWorkers.stats }, ordinaryCloseReasons: { ...ordinaryCloseReasons },
      ordinaryInputLimitTypes: { ...ordinaryInputLimitTypes }, ordinaryInputDiscards: { ...ordinaryInputDiscards },
      emoteDelivery: { ordinary: { ...emotes.stats }, joker: { ...joker.emotes.stats }, winter: { ...winter.emotes.stats } } };
  }
  // A blocked server turn can deliver several seconds of legitimate input in
  // one read. Only arena controls may spend this bounded catch-up allowance.
  let lastArenaTurn = rateNow(),
    stalledAt = -Infinity,
    stalledControls = 0,
    lastArenaTickAt = lastArenaTurn,
    lastDelayedTickAt = -Infinity;
  function observeArenaTurn(at) {
    const gap = at - lastArenaTurn;
    if (gap > 250) {
      stalledAt = at;
      stalledControls = Math.min(320, Math.ceil(gap * 0.04));
    }
    lastArenaTurn = at;
  }
  function refreshInputBudget(budget) {
    const receivedAt = rateNow();
    observeArenaTurn(receivedAt);
    budget.refresh(receivedAt, stalledAt, stalledControls);
    return receivedAt;
  }
  for (const event of bossEvents) event.refreshInputBudget = refreshInputBudget;
  const owner = new OwnerService({
    profiles,
    access: ownerAccess,
    now: wallNow,
    inArena: inPlayerArena,
  });
  const runId = randomUUID();
  const gameGrants = new (require('./admin/game-grants').GameGrants)({ profiles, access: ownerAccess,
    inArena: id => inPlayerArena(id) || !!profiles.byId(id)?.progress?.session, now: wallNow });
  let pendingProgress = null,
    progressErrorReported = false;
  const arenaBatches = [];
  const arenaBatchProfiles = new WeakMap();
  let lastArenaProgressAt = wallNow();
  let arenaWrite = null;
  let arenaProgressThrough = null;
  // Staging excludes new progress jobs, but an already running calculation
  // still owns its upcoming WAL commit. Wait for that job before staging casts.
  if (!externalBoosterQueue) boosterQueue.onProgressIdle = () => arenaWrite;
  if (!externalBoosterQueue) boosterQueue.onProgressTurn = async () => {
    // Let progress already waiting at this boundary catch up before another
    // cast locks staging. Future ticks must not postpone casts indefinitely.
    const through = arenaBatches.at(-1);
    arenaProgressThrough = through;
    try {
      while (through && !closing && !progressErrorReported && arenaBatches.includes(through)) {
        writeArenaBatches();
        if (arenaWrite) await arenaWrite;
      }
    } finally {
      arenaProgressThrough = null;
      // Give the waiting cast its staging turn before continuing newer ticks.
      // If no cast remains, this also resumes the normal background writer.
      if (!closing && !progressErrorReported) setImmediate(writeArenaBatches);
    }
  };
  // A failed arena write must be retried before freezing event standings.
  profiles.eventRankingReady = () => !pendingProgress && !arenaBatches.length;
  let closing = false,
    closePromise;
  let maintenanceFreezeAt=null,maintenanceDrain=null,maintenanceRetry=null,maintenanceClosure=false;
  let arenaTestingFreezeAt=null,arenaTestingFreezeWallAt=null,arenaTestingDrain=null,arenaTestingRetry=null,arenaTestingClosure=false;
  const arenaClosedError=()=>Object.assign(new BoosterError(arenaTesting.status().message,503),{code:'ARENA_TEMPORARILY_CLOSED'});
  let serviceObserver=null, databaseExportTimer=null, adminObservesDatabase=false;
  function observeDatabaseForExport(){
    if (!databaseExportTimer) databaseMetrics(true);
    if (databaseExportTimer) databaseExportTimer.refresh();
    else { databaseExportTimer=setTimeout(()=>{databaseExportTimer=null;databaseMetrics(adminObservesDatabase);},30000); databaseExportTimer.unref(); }
  }
  function observeDatabaseForAdmin(value){adminObservesDatabase=value;return databaseMetrics(value||!!databaseExportTimer);}
  function observation(){
    const database=databaseMonitor(),faults=[];
    if(profiles.journal?.fault)faults.push('LOCAL_JOURNAL_FAILED');
    if(profiles.journal?.lastError)faults.push('CHECKPOINT_FAILED');
    if(progressErrorReported)faults.push('ARENA_SAVE_FAILED');
    if(database?.enabled&&!['ok','starting'].includes(database.health?.state))faults.push('DATABASE_'+(database.health?.state==='stale'?'STALE':'FAILED'));
    return {database,faults,windows:profiles.data.serviceAvailability?.windows||[],deployment:maintenance.manual};
  }
  const ownerEntry = new (require("./runtime/scheduled-owner-entry").ScheduledOwnerEntry)(maintenance, ownerAccess, profiles, wallNow);
  const blockedFor = req => maintenance.active && !ownerEntry.permits(req);
  const ownerEntryTimer = setInterval(async () => {
    if (!ownerEntry.grant) return;
    await ownerEntry.refresh();
    if (!maintenance.active || ownerEntry.valid()) return;
    const peer = profileConnections.get(ownerAccess.ownerId);
    peer?.close(1012, "Maintenance");
    for (const event of bossEvents) if (event.occupied(ownerAccess.ownerId)) event.leave(ownerAccess.ownerId);
  }, 1500);
  ownerEntryTimer.unref();
  function requireRunning() {
    if (closing) throw new BoosterError("Сервер перезапускается. Попробуй чуть позже.", 503);
  }
  function arenaBackground(simulation) {
    const at = wallNow();
    if (winterRules.runAt(profiles.events, at)) return "winter-meadow";
    return easterHunt.runAt(profiles.events, at) ? "easter-meadow" : simulation.backgroundId;
  }
  function arenaSnapshot(simulation, ...args) {
    const snapshot = simulation.snapshot(...args);
    snapshot.backgroundId = arenaBackground(simulation) || snapshot.backgroundId;
    return snapshot;
  }
  function limitRequest(req, name) {
    const result = requestLimits.take(clientAddress(req, trustLoopbackProxy), name);
    if (!result.allowed)
      throw Object.assign(new BoosterError("Слишком много запросов. Подожди немного.", 429), {
        retryAfter: result.retryAfter,
      });
  }
  function requireLobby(token, { allowEndedRead = false, allowArena = false, allowBoss = null } = {}) {
    requireRunning();
    const profile = profiles.find(token);
    if (!profile) throw new BoosterError("Сначала открой лобби.", 401);
    requirePlayable(profile, wallNow());
    const connection = profileConnections.get(profile.id), player = connection?.arena.players.get(connection.playerId);
    const endedRead = allowEndedRead && connection?.lastLifeResult &&
      (!player || ((player.dead || player.isRemnant) && connection.lastLifeResult.id === player.lifeId));
    const boss=occupiedBoss(profile.id);
    if (!allowArena && ((connection && !endedRead) || arenaRooms.delegatedSessions.has(profile.id) || arenaRooms.returns.has(profile.id) || (boss && boss!==allowBoss)))
      throw Object.assign(
        new BoosterError("Это действие доступно только в лобби. Профиль уже на арене.", 409),
        { code: "ARENA_ACTIVE" },
      );
    return profile;
  }
  function durableLobbyAction(token, action, { allowArena = false, target, gift = false, check: extraCheck, loadoutReceipt = false } = {}) {
    const profile = requireLobby(token, { allowArena });
    const check = () => {
      if (maintenance.active && !ownerEntry.permitsToken(token))
        throw Object.assign(new BoosterError("Идёт обновление игры. Попробуй позже.", 503), {
          code: "MAINTENANCE",
        });
      const current = requireLobby(token, { allowArena });
      extraCheck?.(current);
      if (current.id !== profile.id)
        throw new BoosterError("Сессия изменилась. Открой лобби снова.", 409);
    };
    return new Promise((resolve, reject) =>
      boosterQueue.use({
        owner: profile.id, lobby: !inPlayerArena(profile.id),
        target, gift,
        prepare(batch) {
          check();
          const result = action(batch);
          return {
            // An arena join, ban or shutdown during fsync invalidates this draft.
            // The queue rebuilds it and returns the original permission error.
            valid() {
              try {
                check();
                return true;
              } catch (_) {
                return false;
              }
            },
            finish() {
              const saved = profiles.find(token);
              if (loadoutReceipt) {
                resolve({ replay: result.replay, savedLoadout: { profileId: saved.id, revision: saved.revision } });
              } else {
                resolve({ ...result, profile: profiles.view(saved) });
              }
            },
          };
        },
        fail: reject,
      }),
    );
  }
  async function playableBody(req, limit) {
    const body = await jsonBody(req, limit);
    if (arenaBatches.length && !(await waitForArenaWrites()))
      throw new BoosterError("Не удалось сохранить прогресс арены. Повтори позже.", 503);
    requireRunning();
    if(blockedFor(req)&&!new URL(req.url,'http://localhost').pathname.startsWith('/api/admin/'))
      throw Object.assign(new BoosterError(maintenance.status().message,503),{code:'MAINTENANCE'});
    requirePlayable(profiles.find(sessionToken(req)), wallNow());
    return body;
  }
  function disconnectBanned(id) {
    const ws = profileConnections.get(id),
      ban = activeBan(profiles.byId(id), wallNow());
    if (ws && ban) {
      safeSend(
        ws,
        JSON.stringify({
          type: "accountBanned",
          reason: ban.reason,
          until: ban.until,
        }),
      );
      ws.removeFromArena?.();
      ws.close(4003, "Account blocked");
    }
  }
  function syncIdentities(previousWorld = null, clanCreated = false) {
    // Creating a clan can copy every clan while preparing competition rewards.
    // Compare each copied clan once. Keep broad refreshes across calendar changes.
    const sameClans = clanCreated && previousWorld &&
      isDeepStrictEqual(previousWorld.competition, profiles.data.competition) &&
      isDeepStrictEqual(previousWorld.clanQuests?.calendarSchedule, profiles.data.clanQuests?.calendarSchedule)
      ? new Map() : null;
    let changed = false;
    for (const [id, ws] of profileConnections) {
      const profile = profiles.byId(id),
        player = ws.arena.players.get(ws.playerId);
      if (profile && player) {
        // Clan transactions publish immutable profile/clan replacements. A
        // treasury action in another clan cannot change this player's view.
        // Global competition refreshes still use the unconditional path.
        if (previousWorld) {
          const previous = profiles.byId(id, previousWorld);
          if (previous === profile) {
            const clanId = profile.clanId;
            const before = previousWorld.clans[clanId], current = profiles.data.clans[clanId];
            if (before === current) continue;
            // Social notices and partners can contain the identities of other players.
            if (sameClans && !profile.social) {
              if (!sameClans.has(clanId)) sameClans.set(clanId, isDeepStrictEqual(before, current));
              if (sameClans.get(clanId)) continue;
            }
          }
        }
        Object.assign(player, profiles.identity(profile, true));
        safeSend(ws, JSON.stringify({ type: "profile", profile: profiles.view(profile) }));
        changed = true;
      }
    }
    if (changed || !previousWorld) broadcast();
  }
  const httpServer = http.createServer(async (req, res) => {
    res.once("finish", () => {
      if (closing) httpServer.closeIdleConnections();
    });
    if (ownerAccess.relay && (req.url.startsWith('/api/admin/') || req.url === '/admin.html' || req.url === '/admin.htm') && !req.headers['x-killex-control'])
      return ownerAccess.relay(req, res);
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store"); // обновления прототипа не застревают в кэше
    let pathname;
    try {
      pathname = new URL(req.url, "http://localhost").pathname;
      // Static serving decodes and normalizes paths. Apply the same protection
      // to encoded aliases, e.g. /%61dmin.html, as to the canonical admin URL.
      const securityPath = path.posix.normalize(decodeURIComponent(pathname));
      if (/^\/(admin\.html|blocked\.html|api\/admin(?:\/|$))/.test(securityPath)) {
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        );
      }
    } catch (_) {
      res.writeHead(400);
      return res.end("Bad request");
    }
    if (!closing && maintenance.active && (pathname === "/" || pathname === "/index.html" ||
        (pathname.startsWith("/api/") && !pathname.startsWith("/api/admin/")))) await ownerEntry.admit(req);
    if (pathname === "/api/service-status" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      if (!closing && maintenance.active && ownerEntry.permits(req)) {
        return res.end(JSON.stringify({maintenance:false,mode:null,draining:false,automatic:false,serverNow:wallNow()}));
      }
      return res.end(JSON.stringify(maintenance.status(closing)));
    }
    if(pathname.startsWith('/news-media/'))return newsMedia.serve(req,res,pathname);
    if (
      (blockedFor(req) || closing) &&
      pathname.startsWith("/api/") &&
      !pathname.startsWith("/api/admin/")
    ) {
      res.writeHead(503, { "Content-Type": "application/json; charset=utf-8", "Retry-After": "3" });
      return res.end(JSON.stringify({ code: "MAINTENANCE", ...maintenance.status(closing) }));
    }
    if ((blockedFor(req) || closing) && ["/", "/index.html"].includes(pathname)) {
      // An embedded game shell must load successfully for the host to dismiss its preview.
      // Game API and WebSocket access are still gated independently.
      const launch = new URL(req.url, "http://localhost").searchParams;
      const platformLaunch = launch.has("vk_app_id") || launch.get("vk_client") === "ok" || launch.has("social_launch");
      req.url = "/maintenance.html";
      res.statusCode = platformLaunch ? 200 : 503;
      if (!platformLaunch) res.setHeader("Retry-After", "3");
      return serveStatic(req, res, root);
    }
    if (closing) {
      res.writeHead(503, { Connection: "close" });
      return res.end("Server restarting");
    }
    if ((req.url || "").startsWith("/api/")) {
      const reply = (status, value) => {
        res.writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
        });
        res.end(JSON.stringify(value));
      };
      try {
        if (!sameOrigin(req, trustLoopbackProxy || (pathname.startsWith("/api/admin/") && !!ownerAccess.publicOrigin)))
          throw new BoosterError("Запрос разрешён только со страницы игры.", 403);
        limitRequest(req, "api");
        if (req.method === "POST") limitRequest(req, "mutation");
        if (pathname === "/api/platform/session" && req.method === "POST") {
          limitRequest(req, "registration");
          if (!social.config) throw new BoosterError("Вход через площадку пока недоступен", 503);
          if ((req.headers["content-type"] || "").split(";")[0].trim() !== "application/json")
            throw new BoosterError("Нужен JSON-запрос", 415);
          const body = await playableBody(req, 12288);
          const identity = social.authenticate(body?.launch);
          const opened = social.issue(identity, profiles, profile => requirePlayable(profile, wallNow()));
          return reply(200, { ticket: opened.ticket, expiresAt: opened.expiresAt, network: opened.network });
        }
        const visitor = profiles.find(sessionToken(req));
        if (pathname === "/api/profile/account" || pathname.startsWith("/api/mock-payments/"))
          return reply(410, { error: "Покупки временно недоступны" });
        const adminUrl = new URL(req.url, "http://localhost");
        if (adminUrl.pathname.startsWith("/api/admin/")) {
          if (adminUrl.pathname === "/api/admin/recover-profile") {
            ownerAccess.guardRecovery(req);
            if (req.method === "GET") return reply(200, { available: true });
            if (req.method !== "POST") return reply(405, { error: "Метод недоступен." });
            const body = await jsonBody(req);
            ownerAccess.verifyBody?.(req, body);
            await ownerAccess.verifyRecoveryPassword(body.password, req, body.code);
            if (arenaBatches.length && !(await waitForArenaWrites()))
              throw new BoosterError("Сохраняем прогресс. Попробуй чуть позже.", 503);
            requireRunning();
            if (
              inPlayerArena(ownerAccess.ownerId) ||
              (visitor && inPlayerArena(visitor.id))
            )
              throw new BoosterError("Сначала выйди из арены в лобби.", 409);
            if (!commitProgress())
              throw new BoosterError("Сохраняем прогресс. Попробуй чуть позже.", 503);
            const token = profiles.rotateOwnerSession();
            // Only the game session is restored. Admin still requires its own login.
            ownerAccess.session = null;
            res.setHeader(
              "Set-Cookie",
              `${sessionCookie}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secureRequest(req, trustLoopbackProxy) ? "; Secure" : ""}`,
            );
            return reply(200, { ok: true, name: profiles.byId(ownerAccess.ownerId).name });
          }
          const security = ownerAccess.security;
          if (adminUrl.pathname.startsWith('/api/admin/auth/')) {
            ownerAccess.guardTransport(req);
            if (req.method === 'GET' && adminUrl.pathname === '/api/admin/auth/status')
              return reply(200, { ...ownerAccess.status(req), ownerName: profiles.byId(ownerAccess.ownerId)?.name || 'Владелец' });
            if (req.method !== 'POST') return reply(405, { error: 'Метод недоступен.' });
            const body = await jsonBody(req); requireRunning();
            if (adminUrl.pathname === '/api/admin/auth/login') return reply(200, await security.login(body, req, res));
            if (adminUrl.pathname === '/api/admin/auth/verify') return reply(200, await security.verify(body, req, res));
            return reply(404, { error: 'Неизвестная операция входа.' });
          }
          if (!ownerAccess.principal(req)) ownerAccess.guard(req, visitor);
          const secure = ownerAccess.guardTransport(req);
          if (adminUrl.pathname === "/api/admin/status" && req.method === "GET")
            return reply(200, {
              ...ownerAccess.status(req),
              ownerName: profiles.byId(ownerAccess.ownerId)?.name || "Владелец",
            });
          if (
            ["/api/admin/login", "/api/admin/setup"].includes(adminUrl.pathname) &&
            req.method === "POST"
          ) {
            // Owner authentication must remain usable while a failed game WAL
            // is waiting for recovery. This operation does not mutate a profile.
            const body = await jsonBody(req);
            requireRunning();
            ownerAccess.guard(req,profiles.find(sessionToken(req)));
            requirePlayable(profiles.find(sessionToken(req)),wallNow());
            return reply(
              200,
              await ownerAccess.login(
                body,
                req,
                res,
                profiles.find(sessionToken(req)),
                adminUrl.pathname.endsWith("setup"),
              ),
            );
          }
          ownerAccess.authorize(req);
          ownerAccess.allowRoute(req, adminUrl.pathname);
          const actorProfile = () => { ownerAccess.authorize(req); const actor = ownerAccess.allowRoute(req, adminUrl.pathname); return actor.role === 'owner' ? profiles.byId(ownerAccess.ownerId) : actor; };
          const adminBody = async (request, limit) => {
            const body = await jsonBody(request, limit);
            ownerAccess.verifyBody?.(request, body);
            if (arenaBatches.length && !(await waitForArenaWrites())) throw new BoosterError('Прогресс ещё сохраняется.', 503);
            await ownerAccess.refresh?.(request);
            requireRunning(); actorProfile(); return body;
          };
          if (adminUrl.pathname === "/api/admin/game-entry" && req.method === "POST") {
            if (!require("./admin/owner-game-pass").issue(ownerAccess, req, res))
              throw new BoosterError("Требуется сеанс владельца", 403);
            return reply(200, {ok:true});
          }
          if (adminUrl.pathname.startsWith('/api/admin/control/')) {
            if (!ownerAccess.proof?.(req)?.editor || !ownerAccess.isOwner(actorProfile())) throw new BoosterError('Закрытый канал редакции.',403);
            const content = require('./admin/control-content'), sources = require('./admin/news-sources').sources(events,wallNow());
            if (adminUrl.pathname === '/api/admin/control/snapshot' && req.method === 'GET') return reply(200,content.snapshot(profiles,sources));
            if (adminUrl.pathname === '/api/admin/control/apply' && req.method === 'POST') {
              const body = await jsonBody(req,4*1024*1024); ownerAccess.verifyBody(req,body);
              requireRunning();
              if (!commitProgress()) throw new BoosterError('Прогресс ещё сохраняется.',503);
              return reply(200,content.applyBundle(profiles,ownerAccess,actorProfile(),body,sources));
            }
            return reply(404,{error:'Нет такого канала редакции.'});
          }
          if (adminUrl.pathname === '/api/admin/security' && req.method === 'GET') return reply(200, security.view(req));
          if (adminUrl.pathname.startsWith('/api/admin/security/') && req.method === 'POST') {
            const body = await jsonBody(req); requireRunning(); actorProfile();
            if (adminUrl.pathname === '/api/admin/security/profile') return reply(200, await security.editSelf(body, req, res));
            return reply(200, await security.ownerOperation(adminUrl.pathname.slice('/api/admin/security/'.length), body, req, res));
          }
          if (adminUrl.pathname === '/api/admin/moderators') {
            if (req.method === 'GET') return reply(200, { moderators: security.list() });
            if (req.method === 'POST') { const body = await jsonBody(req); requireRunning(); actorProfile(); return reply(200, await security.manage(body, req)); }
            return reply(405, { error: 'Метод недоступен.' });
          }
          if (adminUrl.pathname === "/api/admin/studio-player") {
            if (req.method !== "GET") return reply(405, { error: "Метод недоступен." });
            return reply(200, owner.studioPlayer(actorProfile(), adminUrl.searchParams.get("id")));
          }
          if (["/api/admin/studio-catalog", "/api/admin/studio-accessories", "/api/admin/studio-mechanics", "/api/admin/studio-recipes", "/api/admin/studio-rooms"].includes(adminUrl.pathname)) {
            if (!ownerAccess.isOwner(actorProfile())) throw new BoosterError("Конструктор доступен только владельцу.", 403);
            const editRooms = adminUrl.pathname.endsWith("/studio-rooms");
            const service = editRooms ? roomSettings
              : adminUrl.pathname.endsWith("/studio-accessories") ? require("./admin/studio-accessories")
              : adminUrl.pathname.endsWith("/studio-catalog") ? require("./admin/studio-catalog")
              : adminUrl.pathname.endsWith("/studio-recipes") ? require("./admin/studio-recipes") : require("./admin/studio-mechanics");
            if (req.method === "GET") return reply(200, service.view(profiles));
            if (req.method !== "POST") return reply(405, { error: "Метод недоступен." });
            const body = await adminBody(req, 16000);
            if (!commitProgress()) throw new BoosterError("Прогресс арены сохраняется. Повтори позже.", 503);
            const actor = actorProfile();
            const editMechanics = adminUrl.pathname === "/api/admin/studio-mechanics";
            const previousBoosters = editMechanics && catalogFor(mechanicsRules.values(profiles.data));
            const result = editRooms ? roomSettings.apply(ownerAccess, actor, body) : await service.apply(profiles, ownerAccess, actor, body);
            if (!result.replay && editMechanics) {
              for (const room of rooms.values()) configureArena(room.arena);
              const currentBoosters = catalogFor(mechanicsRules.values(profiles.data));
              if (previousBoosters !== currentBoosters) {
                const update = catalogUpdate(previousBoosters, currentBoosters, result.revision);
                if (update) {
                  const packet = JSON.stringify(update);
                  for (const ws of profileConnections.values()) safeSend(ws, packet);
                }
              }
            }
            return reply(200, result);
          }
          if (adminUrl.pathname === "/api/admin/avatar-packs") {
            const packs = require("./shop/event-avatar-packs");
            if (!ownerAccess.isOwner(actorProfile())) throw new BoosterError("Доступно владельцу.",403);
            if (req.method === "GET") return reply(200,packs.adminView(profiles.data));
            if (req.method === "POST") {
              const body = await adminBody(req,16000);
              if (!commitProgress()) throw new BoosterError("Прогресс ещё сохраняется.",503);
              return reply(200,await packs.apply(profiles,ownerAccess,actorProfile(),body,newsMedia));
            }
            return reply(405,{error:"Метод недоступен."});
          }
          if(adminUrl.pathname==='/api/admin/weekend-promotions'){
            const service=require('./shop/weekend-editor');
            if(req.method==='GET')return reply(200,service.view(profiles));
            if(req.method==='POST'){
              const body=await adminBody(req,16000);
              if(!commitProgress())throw new BoosterError('Прогресс ещё сохраняется.',503);
              return reply(200,service.apply(profiles,ownerAccess,actorProfile(),body));
            }
            return reply(405,{error:'Метод недоступен.'});
          }
          if(adminUrl.pathname==='/api/admin/clan-seasons'){
            const service=require('./clans/daily-quests/admin');
            if(req.method==='GET')return reply(200,service.view(profiles));
            if(req.method==='POST'){
              const body=await adminBody(req);
              if(!commitProgress())throw new BoosterError('Прогресс ещё сохраняется.',503);
              return reply(200,service.apply(profiles,ownerAccess,actorProfile(),body));
            }
            return reply(405,{error:'Метод недоступен.'});
          }
          if(adminUrl.pathname==='/api/admin/maintenance'){
            const service=require('./admin/service-availability');
            if(req.method==='GET')return reply(200,service.view(profiles,maintenance));
            if(req.method==='POST'){
              const body=await adminBody(req);
              ownerAccess.authorize(req);
              if(!commitProgress())throw new BoosterError('Прогресс ещё сохраняется. Повтори позже.',503);
              const result=service.apply(profiles,ownerAccess,actorProfile(),body);
              maintenance.refreshState();
              serviceObserver?.observe();
              return reply(200,{...result,...service.view(profiles,maintenance)});
            }
            return reply(405,{error:'Метод недоступен.'});
          }
          if(adminUrl.pathname==='/api/admin/news/banner'&&req.method==='POST'){
            const body=await adminBody(req,1450000);
            ownerAccess.authorize(req);
            return reply(200,await newsMedia.upload(body.image));
          }
          if (adminUrl.pathname === "/api/admin/trash") {
            const trash = require("./admin/content-trash");
            if (req.method === "GET") return reply(200,trash.view(profiles,Object.fromEntries(adminUrl.searchParams)));
            if (req.method === "POST") {
              const body = await adminBody(req);
              ownerAccess.authorize(req);
              if (!commitProgress()) throw new BoosterError("Прогресс арены ещё сохраняется. Повтори позже.",503);
              const result = trash.restore(profiles,ownerAccess,actorProfile(),body);
              return reply(200,{...result,...trash.view(profiles)});
            }
          }
          const contentDomain = { "/api/admin/promo-codes": "promoCodes", "/api/admin/news": "gameNews" }[adminUrl.pathname];
          if (contentDomain) {
            const service = require(contentDomain === "promoCodes" ? "./profiles/promo-codes" : "./profiles/game-news");
            const contentView=()=>({...service.view(profiles,true),...(contentDomain==='gameNews'?{sources:require('./admin/news-sources').sources(events,wallNow())}:{})});
            if (req.method === "GET") return reply(200, contentView());
            if (req.method === "POST") {
              const body = await adminBody(req, contentDomain==='gameNews'?40000:4096);
              ownerAccess.authorize(req);
              if(contentDomain==='gameNews'&&body.image?.startsWith('/news-media/')&&!(await newsMedia.exists(body.image)))throw new BoosterError('Сначала загрузи баннер.',400);
              ownerAccess.authorize(req);
              if (!commitProgress()) throw new BoosterError("Прогресс арены ещё сохраняется. Повтори позже.", 503);
              if (contentDomain === 'gameNews' && body.action === 'delete-many') {
                const result = require('./admin/news-bulk-delete').remove(profiles, ownerAccess, actorProfile(), body,
                  require('./admin/news-sources').sources(events, wallNow()));
                return reply(200, { ...result, ...contentView() });
              }
              const source = contentDomain === 'gameNews' && body.action === 'delete'
                ? require('./admin/news-sources').sources(events,wallNow()).find(n=>n.id===body.id) : null;
              const result = require("./admin/content-actions").apply(profiles, ownerAccess,
                actorProfile(), contentDomain, body, service.normalize, null, source);
              return reply(200, { ...result, ...contentView() });
            }
          }
          if (adminUrl.pathname === "/api/admin/performance" && req.method === "GET")
            { const collector=adminUrl.searchParams.get("collector")==="1";
              if(collector)observeDatabaseForExport();
              return reply(200, performanceStatus(collector)); }
          if (adminUrl.pathname === '/api/admin/overview-calendar' && req.method === 'GET') {
            const state=events.view(), entry=run=>run?{startsAt:run.startsAt,endsAt:run.endsAt,manifest:{title:run.manifest.title,description:run.manifest.description}}:null;
            return reply(200,{serverNow:state.serverNow,active:entry(state.active),scheduled:entry(state.scheduled)});
          }
          if(adminUrl.pathname==='/api/admin/monitoring'&&req.method==='GET'){
            if(adminUrl.searchParams.get('graphs')==='1')serviceObserver?.requestMetrics();
            return reply(200,{...(serviceObserver?.snapshot()||{at:null,series:[],active:{},stale:true,logError:'MONITOR_NOT_CONFIGURED'}),availability:require('./admin/service-availability').view(profiles,maintenance)});
          }
          if(adminUrl.pathname==='/api/admin/service-journal'&&req.method==='GET'){
            const cursor=adminUrl.searchParams.get('cursor');
            return reply(200,serviceObserver?await serviceObserver.journal(adminUrl.searchParams.get('source'),cursor===null?null:Number(cursor)):{entries:[],cursor:null});
          }
          if (adminUrl.pathname === "/api/admin/events" && req.method === "GET")
            return reply(200, events.view());
          if (
            [
              "/api/admin/events/upload",
              "/api/admin/events/start",
              "/api/admin/events/stop",
              "/api/admin/events/duration",
              "/api/admin/events/reschedule",
            ].includes(adminUrl.pathname) &&
            req.method === "POST"
          ) {
            const body = await adminBody(req),
              action = adminUrl.pathname.split("/").at(-1);
            ownerAccess.authorize(req);
            if (!["upload", "duration"].includes(action)) {
              await ownerAccess.confirmPassword(
                body.password,
                req,
                actorProfile(),
              );
              delete body.password;
              requireRunning();
              ownerAccess.authorize(req);
            }
            return reply(200, events.apply(actorProfile().id, action, body));
          }
          if (adminUrl.pathname === '/api/admin/game-grants' && req.method === 'GET')
            return reply(200, gameGrants.view(actorProfile(), adminUrl.searchParams.get('page')));
          if (['/api/admin/game-grants/preview', '/api/admin/game-grants/send', '/api/admin/game-grants/retry'].includes(adminUrl.pathname) && req.method === 'POST') {
            const body = await adminBody(req, 16000);
            ownerAccess.authorize(req);
            if (!commitProgress()) throw new BoosterError('Прогресс арены ещё сохраняется. Повтори позже.', 503);
            return reply(200, adminUrl.pathname.endsWith('/preview') ? gameGrants.preview(actorProfile(), body) : adminUrl.pathname.endsWith('/retry') ? gameGrants.retry(actorProfile(), body) : gameGrants.create(actorProfile(), body));
          }
          if (req.method === "GET") {
            if (adminUrl.pathname === "/api/admin/payments") {
              const result = await owner.paymentReports.read(Object.fromEntries(adminUrl.searchParams));
              ownerAccess.authorize(req);
              return reply(200, result);
            }
            if (adminUrl.pathname === "/api/admin/players")
              return reply(
                200,
                owner.players(
                  adminUrl.searchParams.get("q") || "",
                  adminUrl.searchParams.get("page"),
                  Object.fromEntries(adminUrl.searchParams),
                ),
              );
            if (adminUrl.pathname === "/api/admin/player")
              return reply(200, owner.player(adminUrl.searchParams.get("id")));
            if (adminUrl.pathname === "/api/admin/transactions") {
              const result = await owner.transactions(
                  adminUrl.searchParams.get("targetId"),
                  adminUrl.searchParams.get("page"),
                  adminUrl.searchParams.get("filter") || "all",
                );
              ownerAccess.authorize(req);
              return reply(200, result);
            }
            if (adminUrl.pathname === "/api/admin/audit")
              return reply(
                200,
                owner.audit(
                  adminUrl.searchParams.get("targetId") || "",
                  adminUrl.searchParams.get("page"),
                  adminUrl.searchParams.get("source") || "all",
                ),
              );
          }
          if (adminUrl.pathname === "/api/admin/logout" && req.method === "POST") {
            ownerAccess.logout(res, secure, req);
            return reply(200, { ok: true });
          }
          if (adminUrl.pathname === '/api/admin/feedback' && feedback) {
            if(req.method==='GET')return reply(200,adminUrl.searchParams.has('number')?feedback.detail(adminUrl.searchParams.get('number')):feedback.list(Object.fromEntries(adminUrl.searchParams)));
            if(req.method==='POST'){const body=await adminBody(req);return reply(200,await feedback.update(ownerAccess.principal(req),body,()=>ownerAccess.authorize(req)));}
          }
          if (adminUrl.pathname === "/api/admin/kill-settings") {
            if (req.method === "GET") return reply(200, killSettings.read(profiles));
            if (req.method === "POST") {
              const body = await adminBody(req);
              if (!commitProgress()) throw new BoosterError("Прогресс арены сохраняется. Повтори позже.", 503);
              const state = killSettings.apply(profiles, ownerAccess, actorProfile(), body);
              syncKill();
              return reply(200, state);
            }
          }
          if (adminUrl.pathname === "/api/admin/action" && req.method === "POST") {
            const body = await adminBody(req);
            ownerAccess.authorize(req); // Сессия могла истечь, пока поступало тело запроса.
            if (!commitProgress())
              throw new BoosterError(
                "Сначала необходимо сохранить прогресс арены. Повтори позже.",
                503,
              );
            const result = owner.apply(actorProfile(), body);
            if (kill && body.action === 'killReview' && !result.duplicate) { kill.retrain(); lobbyKill.retrain(); }
            disconnectBanned(result.player.id);
            return reply(200, result);
          }
          return reply(404, { error: "Такой операции владельца нет." });
        }
        if (req.url === "/api/access" && req.method === "GET") {
          const ban = publicBan(visitor, profiles.data, ownerAccess.ownerId, wallNow());
          return reply(200, {
            blocked: !!ban,
            ...ban,
            serverNow: wallNow(),
          });
        }
        if (pathname === '/api/feedback' && req.method === 'POST') {
          const input = await jsonBody(req,6000);
          const body = require('./admin/feedback-store').normalize(input);
          requireRunning();const current=profiles.find(sessionToken(req));
          if(!current)throw new BoosterError('Войди в игру, чтобы отправить отзыв.',401);
          if (Object.hasOwn(input, "gift")) {
            body.gift = require("./profiles/gift-history").complaintEvidence(profiles,current,input.gift);
          }
          return reply(200,ownerAccess.sendFeedback?await ownerAccess.sendFeedback(current,body):await feedback.submit(current,body));
        }
        requirePlayable(visitor, wallNow());
        const eventView = req.headers["x-killex-event-view"];
        if (pathname === "/api/joker/lobby" || pathname === "/api/winter-bustle/lobby") {
          const event=pathname==="/api/joker/lobby"?joker:winter;
          const profile = requireLobby(sessionToken(req), { allowArena:true });
          if (req.method === "GET") return reply(200,{busy:!!eventViews.current(profile.id)});
          if (req.method !== "POST") return reply(405,{error:"Нужен POST-запрос."});
          const input = await playableBody(req);
          if (input.action === "leave") {
            eventViews.leave(profile.id,input.view,event.rules.key);
            if (!eventViews.current(profile.id) && !inPlayerArena(profile.id)) presence.touch(profile.id);
          } else if (input.action === "enter") {
            if (onOrdinaryArena(profile.id)) throw new BoosterError("Сначала выйди из обычной арены.",409);
            const current=occupiedBoss(profile.id);
            if (current && current!==event) throw new BoosterError("Сначала выйди из другой арены.",409);
            eventViews.enter(profile.id,input.view,event.rules.key);
            presence.touch(profile.id,event.rules.key+"-lobby");
          } else throw new BoosterError("Неизвестное действие.",400);
          return reply(200,{ok:true});
        }
        if (visitor && req.method === "POST") eventViews.check(visitor.id,eventView);
        if ((pathname === "/api/joker" || pathname === "/api/winter-bustle") && (req.method === "GET" || req.method === "POST")) {
          const event=pathname==="/api/joker"?joker:winter;
          const token = sessionToken(req), profile = requireLobby(token, { allowBoss:event });
          eventViews.check(profile.id,eventView);
          if (eventView && !eventViews.current(profile.id)) throw Object.assign(new BoosterError("Открой событие снова.",409),{code:"EVENT_VIEW_EXPIRED"});
          let chestReceipt, presentPrize, presentPrizes;
          if (req.method === "POST") {
            const input = await playableBody(req);
            eventViews.check(profile.id,eventView);
            if (input.action === "join") {
              if (arenaTesting.active) throw arenaClosedError();
              const current=requireLobby(token,{allowBoss:event});
              if (input.runId && input.runId!==event.run()?.id) throw new BoosterError("Обнови окно события.",409);
              event.join(current,token);
            }
            else if (input.action === "leave") event.leave(profile.id);
            else if (input.action === "equip") {
              await durableLobbyAction(token, batch => event.equip(token, input, batch), { check: () => event.canEquip(profile.id) });
            }
            else if (event===winter) {
              const result = await durableLobbyAction(token, batch => winterRules.mutate(profiles,token,input,event.run(),wallNow(),batch),
                {check:()=>eventViews.check(profile.id,eventView)});
              presentPrize = result.presentPrize;
              presentPrizes = result.presentPrizes;
            }
            else {
              if (joker.positions.has(profile.id)) throw new BoosterError("Действие доступно после боя.",409);
              const runId=joker.run()?.id;
              if (["boost","buyChest","scratch","choose","dismiss"].includes(input.action) && runId!==input.runId)
                throw new BoosterError("Обнови окно события.",409);
              const result=await durableLobbyAction(token, batch => require("./events/joker-and-magician/joker-rewards").mutate(
                profiles,token,input,joker.run()?.id,wallNow(),batch));
              chestReceipt=result?.lastChest;
            }
          }
          const current=profiles.find(token);
          if (!event.occupied(current.id)) {
            presence.touch(current.id,event.rules.key+"-lobby");
            registrationCleanup.touch(current.id);
          }
          const view = event.state(current);
          if (presentPrize) view.presentPrize = presentPrize;
          if (presentPrizes) view.presentPrizes = presentPrizes;
          if (event === joker) view.lastChest = chestReceipt || current.joker?.lastChest || null;
          const knownState = req.headers["x-killex-event-state"];
          if (req.method === "GET" && knownState) {
            const { now, ...snapshot } = view;
            const tag = "v1-" + createHash("sha256").update(JSON.stringify(snapshot)).digest("base64url");
            res.setHeader("X-Killex-Event-State", tag);
            if (knownState === tag) return reply(200, { unchanged: true, now });
          }
          return reply(200, view);
        }
        // Лёгкая проверка восстановления: без создания жизни, записи профиля
        // и повторной обработки ожидающего сохранения по запросу клиента.
        if (req.url === "/api/accessories/catalog" && req.method === "GET")
          return reply(200, require("./admin/studio-accessories").publicView(profiles.data));
        if (req.url === "/api/alchemy/recipes" && req.method === "GET")
          return reply(200, require("./events/ether-alchemy/alchemy-recipes").view(profiles.data));
        if (req.url === "/api/arena/availability" && req.method === "GET") {
          const ready = !arenaTesting.active && !pendingProgress && !progressErrorReported && arenaBatches.length < 64;
          if (!ready) res.setHeader("Retry-After", "3");
          return reply(ready ? 200 : 503, arenaTesting.active ? { ready, ...arenaTesting.status() } : { ready });
        }
        if (visitor) {
          arenaRooms.enterLobby(visitor.id);
          if (!eventViews.current(visitor.id)) presence.touch(visitor.id);
          registrationCleanup.touch(visitor.id);
        }
        if (req.url === "/api/arenas" && req.method === "GET") {
          if (!visitor) throw new BoosterError("Сначала открой лобби.", 401);
          if (arenaTesting.active) throw arenaClosedError();
          return reply(200, {
            group: require("./arena/arena-names").groupForLevel(visitor.level),
            arenas: arenaRooms.list(visitor.id).map((room) => ({
              ...room,
              joinable:
                room.joinable &&
                !pendingProgress &&
                !progressErrorReported &&
                arenaBatches.length < 64,
            })),
          });
        }
        if (
          ["/api/arena-entry", "/api/arena-reservations", "/api/arena-reservations/cancel"].includes(req.url) &&
          req.method === "POST"
        ) {
          if (!(req.headers["content-type"] || "").startsWith("application/json"))
            throw new BoosterError("Нужен JSON-запрос.", 415);
          const body = await playableBody(req);
          const token = sessionToken(req), profile = profiles.find(token);
          if (!profile) throw new BoosterError("Сначала открой лобби.", 401);
          if (req.url.endsWith("/cancel"))
            return reply(200, arenaRooms.cancel(profile.id, body.requestId));
          if (occupiedBoss(profile.id)) throw new BoosterError("Сначала выйди из событийной арены.",409);
          if (arenaTesting.active) throw arenaClosedError();
          if (!commitProgress())
            throw new BoosterError("Сохраняем прогресс. Попробуй чуть позже.", 503);
          if (req.url === "/api/arena-entry") {
            if (body.profileId !== profile.id)
              throw new BoosterError("Профиль изменился. Войди на арену ещё раз.", 409);
            const held = arenaRooms.returns.get(profile.id);
            if (body.resumeOnly) {
              const target = body.resumeOnly;
              if (!held && arenaRooms.delegatedSessions.get(profile.id)?.arenaId === target.arenaId)
                throw Object.assign(new BoosterError("Восстанавливаем арену", 409), {code: "ROOM_RECOVERING"});
              if (!held || target.arenaId !== held.room.id || target.playerId !== held.player.id ||
                  target.lifeId !== held.player.lifeId)
                throw Object.assign(new BoosterError("Этот бой завершён", 409), {code: "LIFE_ENDED"});
            }
            if (!body.resumeOnly && (!body.loadout || typeof body.loadout !== "object" || Array.isArray(body.loadout)))
              throw new BoosterError("Выбери экипировку для входа на арену.", 400);
            if (arenaRooms.returns.has(profile.id)) {
              requireLobby(token, {allowArena: true});
              if (eventViews.current(profile.id) || profileConnections.has(profile.id))
                throw new BoosterError("Сеанс арены уже активен", 409);
              return reply(200, arenaRooms.returnSeat(profile.id, body));
            }
            const fields = { skinId: body.loadout.skinId, quickSlots: body.loadout.quickSlots, requestId: body.requestId };
            const seat = await arenaRooms.reserveAfterLoadout(profile.id, body,
              () => durableLobbyAction(token, batch => profiles.setLoadout(token, fields, batch), { loadoutReceipt: true }),
              () => {
                requireLobby(token);
                if (arenaTesting.active) throw arenaClosedError();
                if (!commitProgress())
                  throw new BoosterError("Сохраняем прогресс. Попробуй чуть позже.", 503);
              });
            return reply(200, seat);
          }
          return reply(200, arenaRooms.reserve(profile.id, body));
        }
        if (req.url === "/api/presence" && req.method === "GET") {
          if (!visitor) throw new BoosterError("Сначала войди в игру.", 401);
          return reply(200, {
            online: true,
            eventLobbyBusy: !!eventViews.current(visitor.id),
            eventVersion: events.stamp(),
            newsRevision: profiles.data.gameNews?.revision || 0,
            promotionVersion: require("./shop/weekend-promotions").version(profiles.promotionSettings().weekend, profiles.now()),
            profileRevision: visitor.revision,
            profileId: visitor.id,
            menuNotifications: profiles.menuNotifications(visitor),
          });
        }
        if (req.url === "/api/test-mode" && req.method === "GET")
          return reply(200, {
            humanPlayers: [...rooms.values()].reduce((n, room) =>
              n + room.arena.activeHumanCount(), 0),
            arenas: arenaRooms.list(),
          });
        if (req.url === "/api/profile" && req.method === "GET") {
          if (!visitor && (social.config?.requirePlatform || social.requested(req)))
            throw new BoosterError("Открой игру заново из VK или Одноклассников", 401);
          if (!visitor && req.headers["x-killex-profile"])
            throw new BoosterError("Не удалось восстановить сеанс. Разреши cookie для игры и обнови страницу.", 401);
          if (!profiles.find(sessionToken(req))) limitRequest(req, "registration");
          const opened = profiles.open(sessionToken(req));
          arenaRooms.enterLobby(opened.profile.id);
          if (!eventViews.current(opened.profile.id)) presence.touch(opened.profile.id);
          registrationCleanup.touch(opened.profile.id);
          opened.profile.online = true;
          if (opened.created)
            res.setHeader(
              "Set-Cookie",
              `${sessionCookie}=${opened.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secureRequest(req, trustLoopbackProxy) ? "; Secure" : ""}`,
            );
          return reply(200, {
            profile: opened.profile,
            supportsArenaEntry: true,
            mechanicsRevision: profiles.data.administration?.studioMechanics?.revision ?? 0,
            serverNow: wallNow(),
            ...profileCatalog(req.headers["x-killex-catalog"]),
            inArena: inPlayerArena(opened.profile.id),
          });
        }
        const apiUrl = new URL(req.url, "http://localhost");
        if (apiUrl.pathname === "/api/avatar-packs" && req.method === "GET") {
          return reply(200,require("./shop/event-avatar-packs").storefront(profiles.data));
        }
        if (apiUrl.pathname === "/api/hall-of-fame" && req.method === "GET") {
          requireLobby(sessionToken(req));
          return reply(
            200,
            require("./rankings/hall-of-fame").view(profiles, apiUrl.searchParams.get("page") || 1),
          );
        }
        if (apiUrl.pathname === "/api/clans/chat" && ["GET", "POST"].includes(req.method)) {
          const chatStarted = performance.now();
          const input = req.method === "POST" ? await playableBody(req) : null;
          requireRunning();
          // Проверяем членство после чтения тела, чтобы выход/исключение из клана
          // во время запроса не позволяли отправить сообщение в прежний чат.
          const profile = profiles.find(sessionToken(req));
          const clan = chat.member(
            profiles,
            profile,
            input?.clanId || apiUrl.searchParams.get("clanId"),
          );
          if (req.method === "POST") {
            const result = await chat.send(profile, clan, clan.id, input, "arena-1", () => {
              requireRunning();
              const current = profiles.find(sessionToken(req));
              return { profile: current, clan: chat.member(profiles, current, clan.id) };
            });
            if (!result.duplicate) {
              scenarios.action("lobby", "chat");
              scenarios.elapsed("lobby", "chat", performance.now() - chatStarted);
            }
            return reply(200, {clanId: clan.id, ...result});
          }
          return reply(
            200,
                {
                  clanId: clan.id,
                  chatModeration: chat.moderation.status(profile),
                  ...chat.history(clan.id, apiUrl.searchParams.get("after") || "", "arena-1",
                    require("./clans/battle-history").messages(clan, profiles.data.competition?.lastBattle?.[clan.id], profiles.now())),
                  memberHistory: require("./clans/member-history").page(clan, {
                    after: apiUrl.searchParams.get("historyAfter") || "",
                    before: apiUrl.searchParams.get("historyBefore") || "",
                    genderOf: (id) => profiles.byId(id)?.personal?.gender,
                  }),
                },
          );
        }
        if (apiUrl.pathname === "/api/exchange" && req.method === "GET") {
          const player = requireLobby(sessionToken(req));
          return reply(200, require("./shop/booster-exchange").view(player, profiles.now(), profiles.data));
        }
        if (apiUrl.pathname === "/api/social" && req.method === "GET") {
          const token = sessionToken(req);
          requireLobby(token, { allowArena: true });
          res.setHeader("Cache-Control", "private, no-store");
          return reply(200, profiles.socialState(token, req.headers["x-killex-gift-catalog"]));
        }
        if (apiUrl.pathname === "/api/social/gift-senders" && req.method === "GET") {
          const recipient = requireLobby(sessionToken(req), { allowArena: true });
          const q = apiUrl.searchParams;
          return reply(200, require("./profiles/gift-history").senderPage(recipient,
            q.get("giftId"), Number(q.get("through")), Number(q.get("offset")), profiles.now(), profiles.data));
        }
        if (apiUrl.pathname === "/api/social/gifts" && req.method === "GET") {
          const viewer = sessionToken(req);
          requireLobby(viewer, { allowArena: true });
          const player = profiles.byId(apiUrl.searchParams.get("playerId"));
          if (!player) throw new BoosterError("Игрок не найден.", 404);
          return reply(200, require("./profiles/gift-history").page(player,
            apiUrl.searchParams.get("giftId"), apiUrl.searchParams.get("before"), profiles.now(), profiles.find(viewer)?.id === player.id,
            Number(apiUrl.searchParams.get("offset")), apiUrl.searchParams.get("unread")==="1", profiles.data));
        }
        if (apiUrl.pathname === "/api/news" && req.method === "GET") {
          requireLobby(sessionToken(req));
          return reply(200, require("./profiles/game-news").view(profiles));
        }
        if (apiUrl.pathname.startsWith("/api/players/") && req.method === "GET") {
          const viewer = requireLobby(sessionToken(req), { allowArena: true });
          return reply(200, {
            player: profiles.publicPlayer(apiUrl.pathname.slice("/api/players/".length),viewer.id),
          });
        }
        if (apiUrl.pathname === "/api/clans/view" && req.method === "GET") {
          const token = sessionToken(req);
          requireLobby(token);
          return reply(200, clans.preview(token, apiUrl.searchParams.get("clanId")));
        }
        if (apiUrl.pathname === "/api/clans" && req.method === "GET") {
          const token = sessionToken(req);
          const q = apiUrl.searchParams;
          if (q.get("scope") === "winterTops") {
            const profile = requireLobby(token, { allowBoss: winter.waiting.has(visitor?.id) ? winter : null });
            eventViews.check(profile.id, eventView);
            if (!eventView || eventView !== eventViews.current(profile.id, winter.rules.key))
              throw new BoosterError("Открой зимнее лобби снова.", 409);
            profiles.refreshCompetition();
            const board = require("./rankings/event-leaderboards").view(profiles, profile,
              q.get("playerPage") || 1, q.get("eventBoard") === "arena" ? "arena" : "craft");
            return reply(200, { profile: { id: profile.id },
              eventRanking: ["arena", "craft"].includes(board?.boardId) ? board : null });
          }
          requireLobby(token);
          return reply(
            200,
            clans.state(
              token,
              q.get("search") || "",
              q.get("page") || 1,
              q.get("selected") || "",
              q.get("players") || "greatness",
              q.get("playerPage") || 1,
              q.get("clans") || "greatness",
              ["clan", "rankings"].includes(q.get("scope")) ? q.get("scope") : "all",
              q.get("playerSearch") || "",
              q.get("eventBoard") || "",
            ),
          );
        }
        if (apiUrl.pathname === "/api/clans/updates" && req.method === "GET") {
          const token = sessionToken(req);
          requireLobby(token);
          const q = apiUrl.searchParams;
          let known = {};
          try {
            known = JSON.parse(q.get("known") || "{}");
          } catch (_) {
            throw new BoosterError("Некорректная версия данных клана.");
          }
          return reply(200, clans.updates(token, (q.get("parts") || "").split(","), known));
        }
        if (
          [
            "/api/exchange",
            "/api/quests/action",
            "/api/easter/action",
            "/api/alchemy/action",
            "/api/events/album/claim",
            "/api/black-friday/action",
            "/api/pets/action",
            "/api/roulette/action",
            "/api/social/action",
            "/api/promo-code/redeem",
            "/api/profile/loadout",
            "/api/profile/personal",
            "/api/profile/lobby-guide/finish",
            "/api/profile/accessory",
            "/api/profile/skin-collection",
            "/api/profile/appearance",
            "/api/profile/account-bonus",
            "/api/profile/first-status",
            "/api/profile/login-reward",
            "/api/profile/daily-ranking-rewards/dismiss",
            "/api/profile/promotions/seen",
            "/api/profile/title-notice",
            "/api/profile/admin-notices/read",
            "/api/profile/game-gifts/read",
            "/api/profile/winter-settlement/read",
            "/api/clans/action",
            "/api/chests/open",
            "/api/chests/prepare",
            "/api/clan-chests/action",
          ].includes(req.url) &&
          req.method === "POST"
        ) {
          if (!(req.headers["content-type"] || "").startsWith("application/json"))
            throw new BoosterError("Нужен JSON-запрос.", 415);
          const body = await playableBody(req),
            token = sessionToken(req);
          const arenaGift = req.url === "/api/social/action" &&
            ["gift", "gift-anonymous"].includes(body.action);
          const actor = requireLobby(token, { allowArena: arenaGift });
          if (req.url === "/api/profile/lobby-guide/finish")
            return reply(200, profiles.finishLobbyGuide(token, body.requestId));
          if (req.url === "/api/profile/winter-settlement/read") {
            const notices = require("./events/winter-bustle/settlement-notices");
            return reply(200, await durableLobbyAction(token,batch => notices.acknowledge(profiles,token,body,batch)));
          }
          if (req.url === '/api/profile/game-gifts/read') return reply(200, require('./admin/game-grants').acknowledge(profiles,token,body));
          if (req.url === '/api/profile/admin-notices/read') return reply(200, require('./admin/adjustment-notices').acknowledge(profiles,token,body));
          if (req.url === "/api/promo-code/redeem") {
            if (!commitProgress()) throw new BoosterError("Прогресс арены ещё сохраняется. Повтори позже.", 503);
            return reply(200, require("./profiles/promo-codes").redeem(profiles, token, body));
          }
          // Опыт, заработанный до смены членства, должен сохраниться в прежний клан.
          if (req.url === "/api/clans/action" && !commitProgress())
            throw new BoosterError(
              "Не удалось сохранить опыт арены. Повтори действие клана чуть позже.",
              503,
            );
          if (req.url === "/api/profile/accessory" && !commitProgress())
            throw new BoosterError(
              "Не удалось сохранить опыт арены. Повтори смену аксессуара чуть позже.",
              503,
            );
          if (
            req.url === "/api/profile/first-status" &&
            !commitProgress()
          )
            throw new BoosterError(
              "Не удалось сохранить опыт арены. Повтори активацию чуть позже.",
              503,
            );
          if (req.url === "/api/profile/first-status")
            return reply(200, await durableLobbyAction(token, batch =>
              require("./accounts/first-status-offer").claim(profiles, token, body, batch)));
          if (req.url === "/api/profile/login-reward")
            return reply(200, profiles.claimLoginReward(token, body));
          if (req.url === "/api/profile/daily-ranking-rewards/dismiss")
            return reply(200, profiles.dismissDailyRankingRewards(token, body));
          if (req.url === "/api/profile/promotions/seen")
            return reply(200, profiles.acknowledgePromotions(token, body));
          if (req.url === "/api/profile/title-notice")
            return reply(200, profiles.acknowledgeTitle(token, body));
          if (req.url === "/api/quests/action")
            return reply(200, profiles.questAction(token, body));
          if (req.url === "/api/easter/action") {
            if (!commitProgress())
              throw new BoosterError("Не удалось сохранить сбор яиц. Повтори действие позже.", 503);
            return reply(200, require("./events/easter-hunt/easter-hunt").mutate(profiles, token, body));
          }
          if (req.url === "/api/exchange" || req.url === "/api/alchemy/action") {
            const observer = lobbyKill, observedAt = observer && wallNow();
            const mutate = req.url === "/api/exchange" ? require("./shop/booster-exchange").exchange : require("./events/ether-alchemy/ether-alchemy").mutate;
            const result = await durableLobbyAction(token, batch => mutate(profiles, token, body, batch));
            observeLobbyAction(observer, token, req.url, body, result, observedAt);
            return reply(200, result);
          }
          if (req.url === "/api/events/album/claim")
            return reply(200, require("./events/event-album").claim(profiles, token, body));
          if (req.url === "/api/black-friday/action") {
            if (!commitProgress())
              throw new BoosterError("Не удалось сохранить заказы. Повтори действие позже.", 503);
            return reply(200, require("./events/black-friday/black-friday").mutate(profiles, token, body));
          }
          if (req.url === "/api/profile/skin-collection")
            return reply(
              200,
              await durableLobbyAction(token, (batch) =>
                profiles.buySkinCollection(token, body, batch),
              ),
            );
          const observer = lobbyKill, lobbyObservedAt = observer && wallNow();
          if (arenaGift) {
            const source = occupiedBoss(actor.id)?.rules.key || (onOrdinaryArena(actor.id) ? "ordinary" : "lobby");
            const started = performance.now();
            const result = await durableLobbyAction(token, batch => profiles.socialAction(token, body, batch),
              { allowArena: true, target: body.targetId, gift: true });
            if (!result.replay) {
              scenarios.action(source, "gift");
              scenarios.elapsed(source, "gift", performance.now() - started);
            }
            observeLobbyAction(observer, token, req.url, body, result, lobbyObservedAt, req);
            return reply(200, result);
          }
          const measuredAction = req.url === "/api/clans/action" && body.action === "deposit" ? "treasury" : null;
          const measuredAt = measuredAction ? performance.now() : 0;
          const clanWorldBefore = req.url === "/api/clans/action" ? profiles.data : null;
          const result =
            req.url === "/api/roulette/action"
              ? rouletteService.mutate(profiles, token, body)
              : req.url === "/api/pets/action"
                ? petService.mutate(profiles, token, body)
                : req.url === "/api/social/action"
                  ? profiles.socialAction(token, body)
                  : req.url === "/api/profile/appearance"
                    ? profiles.setAppearance(token, body)
                    : req.url === "/api/profile/account-bonus"
                      ? await durableLobbyAction(token, (batch) =>
                          profiles.claimAccountCurrencyBonus(token, body, batch),
                        )
                        : req.url === "/api/clan-chests/action"
                          ? profiles.clanChestAction(token, body)
                          : req.url === "/api/profile/loadout"
                            ? await durableLobbyAction(token, (batch) => profiles.setLoadout(token, body, batch), {
                                loadoutReceipt: body.response === "arena-entry",
                              })
                            : req.url === "/api/profile/personal"
                              ? profiles.setPersonal(token, body)
                                : req.url === "/api/profile/accessory"
                                  ? profiles.setAccessory(token, body)
                                  : req.url === "/api/chests/prepare"
                                    ? profiles.prepareChest(token, body.chestId, body.requestId)
                                    : req.url === "/api/chests/open"
                                      ? profiles.openChest(token, body.chestId, body.requestId)
                                      : clans.mutate(token, body);
          observeLobbyAction(observer, token, req.url, body, result, lobbyObservedAt);
          if (req.url === "/api/clans/action") syncIdentities(clanWorldBefore, body.action === "create");
          if (measuredAction && !result.replay) { scenarios.action("lobby", measuredAction); scenarios.elapsed("lobby", measuredAction, performance.now()-measuredAt); }
          return reply(200, result);
        }
        if (req.url === "/api/shop/buy" && req.method === "POST") {
          if (!(req.headers["content-type"] || "").startsWith("application/json"))
            throw new BoosterError("Нужен JSON-запрос.", 415);
          const body = await jsonBody(req), token = sessionToken(req);
          // A shop purchase only touches the buyer. Wait for their own arena
          // result, not for the latest tick from several unrelated rooms.
          const buyer = requireLobby(token);
          if (blockedFor(req))
            throw Object.assign(new BoosterError(maintenance.status().message,503), {code:"MAINTENANCE"});
          const ownBatch = latestArenaBatchFor(buyer.id);
          if (ownBatch && !(await waitForArenaWrites(ownBatch)))
            throw new BoosterError("Не удалось сохранить прогресс арены. Повтори позже.", 503);
          // Recheck the buyer and their current life at prepare and publish.
          const observer = lobbyKill, lobbyObservedAt = observer && wallNow();
          const result = await durableLobbyAction(token, (batch) =>
            profiles.buy(token, body.boosterId, body.requestId, batch, body.quantity, body.offerRevision),
            { check(current) {
              if (latestArenaBatchFor(current.id) ||
                  pendingProgress?.progress.some(e => e.profileId === current.id || e.victimProfileId === current.id))
                throw new BoosterError("Твой результат арены ещё сохраняется. Повтори позже.", 503);
            } },
          );
          observeLobbyAction(observer, token, req.url, body, result, lobbyObservedAt);
          return reply(200, result);
        }
        return reply(404, { error: "Такой операции нет." });
      } catch (error) {
        if (res.destroyed) return;
        if (error.retryAfter) res.setHeader("Retry-After", error.retryAfter);
        if (!(error instanceof BoosterError))
          console.error("Ошибка сохранения профиля:", error.message);
        return reply(error.status || 500, {
          error:
            error instanceof BoosterError
              ? error.message
              : "Не удалось сохранить профиль. Операция не выполнена.",
          code: [
            "ARENA_ACTIVE",
            "EVENT_LOBBY_BUSY",
            "EVENT_VIEW_EXPIRED",
            "ARENA_TEMPORARILY_CLOSED",
            "ACCOUNT_BANNED",
            "CHAT_MUTED",
            "CHAT_REJECTED",
            "ARENAS_FULL",
            "INVALID_ARENA",
            "RESERVATION_EXPIRED",
            "REQUEST_CONFLICT",
            "CLAN_ARENA_UNAVAILABLE",
            "CLAN_ARENA_FULL",
            "MOCK_DAILY_LIMIT",
          ].includes(error.code)
            ? error.code
            : undefined,
          chatModeration: error.chatModeration,
          ...(error.code === "MOCK_DAILY_LIMIT" ? { nextPurchaseAt: error.nextPurchaseAt } : {}),
        });
      }
    }
    return serveStatic(req, res, root);
  });
  const wss = new WebSocket.Server({
    noServer: true,
    handleProtocols(protocols) {
      if (protocols.has(ROOM_HEADER_PROTOCOL)) return ROOM_HEADER_PROTOCOL;
      if (protocols.has(SPARSE_FRAME_PROTOCOL)) return SPARSE_FRAME_PROTOCOL;
      if (protocols.has(PROJECTILE_AREA_PROTOCOL)) return PROJECTILE_AREA_PROTOCOL;
      if (protocols.has(ENTITY_ORDER_PROTOCOL)) return ENTITY_ORDER_PROTOCOL;
      if (protocols.has(GROUPED_MOTION_PROTOCOL)) return GROUPED_MOTION_PROTOCOL;
      if (protocols.has(EFFECT_TIMER_PROTOCOL)) return EFFECT_TIMER_PROTOCOL;
      return protocols.has(PLAYER_REF_PROTOCOL) ? PLAYER_REF_PROTOCOL : protocols.values().next().value;
    },
    maxPayload: 2048,
    perMessageDeflate: false,
  });
  function ordinaryAdmissionError(profile, returning = false) {
    if (activeBan(profile, wallNow())) return "403 Forbidden";
    if (profile && ((onOrdinaryArena(profile.id) && !returning) || occupiedBoss(profile.id) || eventViews.current(profile.id)))
      return "409 Conflict";
    return null;
  }
  async function claimDelegatedSeat(id, roomId, ticket, lease, handle, stillConnected) {
    if (closing || maintenance.active || arenaTesting.active) return false;
    if (arenaBatches.length && !(await waitForArenaWrites())) return false;
    if (pendingProgress && !commitProgress()) return false;
    const profile = profiles.byId(id);
    return !!profile && !closing && !maintenance.active && !arenaTesting.active &&
      !ordinaryAdmissionError(profile) && stillConnected() && arenaRooms.claimDelegated(id, roomId, ticket, lease, handle);
  }
  httpServer.on("upgrade", async (req, socket, head) => {
    if (!closing && maintenance.active) await ownerEntry.admit(req);
    if (closing || blockedFor(req) || arenaTesting.active) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      return;
    }
    if (!sameOrigin(req, trustLoopbackProxy)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const budget = requestLimits.take(clientAddress(req, trustLoopbackProxy), "upgrade");
    if (!budget.allowed) {
      socket.end(
        `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${budget.retryAfter}\r\nConnection: close\r\n\r\n`,
      );
      return;
    }
    if (
      (arenaBatches.length && !(await waitForArenaWrites())) ||
      (pendingProgress && !commitProgress()) ||
      closing ||
      blockedFor(req) || arenaTesting.active
    ) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      return;
    }
    if (socket.destroyed) return;
    // Authenticate and strip the credential before ws negotiates its public protocol.
    if (social.requested(req) || social.config?.requirePlatform) {
      if (!social.acceptUpgrade(req, cookieToken)) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
      }
    }
    if (req.url === "/ws/joker" || req.url === "/ws/winter-bustle") {
      const profile=profiles.find(sessionToken(req));
      const view=(req.headers["sec-websocket-protocol"] || "").split(",").map(s=>s.trim()).find(s=>s.startsWith("view."))?.slice(5);
      if (profile && (eventViews.current(profile.id) || view) && eventViews.current(profile.id)!==view) {
        socket.end("HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n");return;
      }
      (req.url==="/ws/joker"?joker:winter).attach(req,socket,head,profile);return;
    }
    const match = /^\/ws\/(arena-[1-9][0-9]*)$/.exec(req.url || "");
    const roomId = match?.[1] || (req.url === "/" && !arenaPolicy ? "arena-1" : null);
    if (match && arenaRooms.delegatedRooms.has(roomId)) {
      const profile = profiles.find(sessionToken(req));
      const denied = ordinaryAdmissionError(profile);
      const ticket = (req.headers["sec-websocket-protocol"] || "").split(",")
        .map(value => value.trim()).find(value => value.startsWith("ticket."))?.slice(7);
      const route = profile && !denied && arenaRooms.transportFor(roomId, profile.id, ticket);
      if (!route || maintenance.active) {
        socket.end("HTTP/1.1 " + (denied || "409 Conflict") + "\r\nConnection: close\r\n\r\n");
        return;
      }
      return require("./arena/room-relay").relayRoom({
        port:route.port, path:match[0], ticket, request:req, socket, head, track:route.sockets,
        isCurrent:()=> !closing && !maintenance.active && !arenaTesting.active &&
          arenaRooms.directory.rooms.get(roomId)?.workerLease === route.lease
      });
    }
    const room = rooms.get(roomId);
    // The local legacy endpoint also accepts connections without reserved seats.
    if (!room || (!arenaPolicy && (arenaPeers.get(room)?.size || 0) >= arenaRooms.directory.capacity(room.group))) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      return;
    }
    const profile = profiles.find(sessionToken(req));
    const ticket = (req.headers["sec-websocket-protocol"] || "").split(",")
      .map(value => value.trim()).find(value => value.startsWith("ticket."))?.slice(7);
    const returning = match && profile && arenaRooms.returningPlayer(profile.id, roomId, ticket);
    const admissionError = ordinaryAdmissionError(profile, !!returning);
    if (admissionError) {
      socket.end("HTTP/1.1 " + admissionError + "\r\nConnection: close\r\n\r\n");
      return;
    }
    if (match && !returning && (!profile || !arenaRooms.claim(profile.id, roomId, ticket))) {
      socket.end("HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n");
      return;
    }
    req.returningPlayer = returning;
    req.arenaRoomId = roomId;
    try {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    } catch (error) {
      if (match && profile && !returning) arenaRooms.release(profile.id);
      socket.destroy();
    }
  });
  function sendChatHistory(ws, profile, roomId) {
    safeSend(ws, JSON.stringify({type:"chatHistory", chatModeration:chat.moderation.status(profile),
      ...chat.history(null, "", roomId)}));
  }
  async function sendArenaChat(ws, profileId, roomId, message, valid, broadcast) {
    const start = performance.now();
    try {
      if ((arenaBatches.length && !(await waitForArenaWrites())) || (pendingProgress && !commitProgress()))
        throw new BoosterError("Не удалось сохранить прогресс. Повтори отправку позже.", 503);
      if (!valid()) throw new BoosterError("Сеанс арены завершён. Сообщение не отправлено.", 409);
      const author = profiles.byId(profileId);
      const clan = author && profiles.data.clans[author.clanId];
      const result = await chat.send(author, clan, null, message, roomId, () => {
        if (!valid())
          throw new BoosterError("Сеанс арены завершён. Сообщение не отправлено.", 409);
        const current = profiles.byId(profileId);
        if (!current) throw new BoosterError("Сначала войди в игру.", 401);
        return { profile: current, clan: profiles.data.clans[current.clanId] || null };
      });
      if (!result.duplicate) {
        const mode = ws.bossMode || "ordinary";
        const packet = JSON.stringify({
          type: "chatMessage",
          message: result.message,
        });
        const recipients = broadcast(packet);
        scenarios.chat(mode, recipients, performance.now() - start);
      }
      safeSend(
        ws,
        JSON.stringify({
          type: "chatResult",
          requestId: message.requestId,
          ok: true,
          message: result.message,
        }),
      );
    } catch (error) {
      safeSend(
        ws,
        JSON.stringify({
          type: "chatResult",
          requestId: message.requestId,
          ok: false,
          code: error.code,
          chatModeration: error.chatModeration,
          error:
            error instanceof BoosterError ? error.message : "Не удалось отправить сообщение.",
        }),
      );
    }
  }
  function countOrdinaryClose(ws, reason) {
    if (!ws.arena || countedOrdinaryClose.has(ws)) return;
    countedOrdinaryClose.add(ws);
    ordinaryCloseReasons[reason] = (ordinaryCloseReasons[reason] || 0) + 1;
  }
  function terminateOrdinary(ws, reason) {
    countOrdinaryClose(ws, reason);
    ws.terminate();
  }
  function safeSend(ws, data) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 1024 * 1024) {
      terminateOrdinary(ws, "send-backlog");
      return;
    }
    ws.send(data, { binary: false }, (error) => {
      if (error) terminateOrdinary(ws, "send-error");
    });
    return true;
  }
  function answerEndedCasts(ws, lifeId, profile) {
    if (!profile || !ws.pendingCasts?.size) return;
    const receipts = require("./profiles/operation-receipts");
    for (const cast of ws.pendingCasts) {
      if (cast.lifeId !== lifeId || typeof cast.requestId !== "string") continue;
      if (receipts.read(profile, cast.requestId) === receipts.MISSING) {
        cast.fail(new BoosterError("Этот заход на арену завершён. Бустер сохранён.", 409));
      } else {
        // The normal receipt path checks the signature and never reapplies a paid cast.
        try { cast.prepare().finish(); } catch (error) { cast.fail(error); }
      }
    }
  }
  wss.on("connection", (ws, req) => {
    if (closing || blockedFor(req) || arenaTesting.active) {
      const profile=profiles.find(sessionToken(req));
      if(profile)arenaRooms.release(profile.id);
      if (maintenance.active) safeSend(ws,JSON.stringify({type:'maintenance',...maintenance.status()}));
      else if (arenaTesting.active) safeSend(ws,JSON.stringify({type:'arenaClosed',...arenaTesting.status()}));
      ws.close(arenaTesting.active ? 1013 : 1012,'Arena temporarily closed');return;
    }
    scenarios.socket("ordinary", ws, req.socket);
    require("./arena/socket-frames").coalesceServerFrames(ws);
    const room = rooms.get(req.arenaRoomId);
    const { arena } = room;
    const gameNow = () => now() + (room.clockOffset || 0);
    ws.arena = arena;
    ws.arenaId = room.id;
    const token = sessionToken(req);
    const profile = profiles.find(token);
    const p = req.returningPlayer || arena.addPlayer(
      gameNow(),
      undefined,
      profile ? accounts.publicAccount(profile, profiles.now()) : undefined,
    );
    if (profile && !req.returningPlayer) {
      try {
        profiles.startLife(profile.id, p.lifeId);
      } catch (error) {
        console.error("Не удалось войти на арену:", error.message);
        arena.removePlayer(p.id);
        arenaRooms.release(profile.id);
        ws.close(1011, "Cannot save life");
        return;
      }
      p.giftModifiers = require("./profiles/gift-effects").modifiers(
        profiles.byId(profile.id),
        profiles.now(),
      );
      if (p.massAccrual) p.massAccrual.giftXp = p.giftModifiers.xp;
      arenaPets.start(p, profiles.byId(profile.id), gameNow(), profiles.now());
      p.profileId = profile.id;
      Object.assign(p, profiles.identity(profile, true));
      accessoryAbilities.start(p, profiles.byId(profile.id), profiles.accessoryCatalog());
      require("./arena/accessory-passives").start(arena, p, gameNow());
      p.quickSlots = [...(profile.quickSlots || [])];
    }
    if (profile) {
      arenaRooms.returns.delete(profile.id);
      profileConnections.set(profile.id, ws);
      if (req.returningPlayer?.dead) ws.lastLifeResult = profile.progress.lastLife;
    }
    ws.playerId = p.id;
    emotes.join(room, ws, supportsEmoteBatch(req));
    ws.alive = true;
    ws.stateStream = stateWorkers.createStream(room.id, ws, safeSend);
    let roomPeers = arenaPeers.get(room);
    if (!roomPeers) arenaPeers.set(room, (roomPeers = new Map()));
    roomPeers.set(p.id, ws);
    const inputBudget = new ArenaInputBudget();
    inputBudget.refresh(rateNow(), stalledAt);
    safeSend(
      ws,
      JSON.stringify({
        type: "welcome",
        mechanicsRevision: profiles.data.administration?.studioMechanics?.revision ?? 0,
        id: p.id,
        arenaId: room.id,
        arenaName:
          arenaRooms.directory.rooms.get(room.id)?.name ||
          require("./arena/arena-names").arenaName(room.id),
        world: arena.world,
        ...(req.returningPlayer && {resumed: true, splitSequence: p.splitSequence, feedSequence: p.feedSequence}),
        backgroundId: arenaBackground(arena),
        serverVersion: "0.6.0",
      }),
    );
    ws.stateStream.publish(arenaSnapshot(arena, gameNow()));
    if (req.returningPlayer?.dead && ws.lastLifeResult)
      safeSend(ws, JSON.stringify({type: "lifeEnded", result: ws.lastLifeResult}));
    if (profile) sendChatHistory(ws,profile,room.id);
    if (profile)
      safeSend(
        ws,
        JSON.stringify({
          type: "profile",
          profile: profiles.view(profiles.find(token)),
        }),
      );
    ws.on("pong", () => {
      ws.alive = true;
    });
    let continuingLife = null;
    ws.on("message", async (raw, isBinary) => {
      if (ws.readyState !== WebSocket.OPEN || closing || blockedFor(req) || arenaTesting.active) return;
      if (profile && activeBan(profiles.profileRecord(profile.id), wallNow())) {
        disconnectBanned(profile.id);
        return;
      }
      let t = gameNow();
      const receivedAt = refreshInputBudget(inputBudget);
      if (isBinary) {
        terminateOrdinary(ws, "binary-input");
        return;
      }
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch (_) {
        if (!inputBudget.take()) terminateOrdinary(ws, "invalid-input-budget");
        return;
      }
      // A valid acknowledgement is server-paced. It must not consume the
      // movement/booster budget; forged or repeated acknowledgements still do.
      if (message?.type === "stateAck" && ws.stateStream.acknowledge(message.sequence)) return;
      const control = message?.type;
      const movement = control === "move" || control === "stop" || control === "viewport" ||
        control === "split" || control === "feed";
      const replaceable = (control === "move" || control === "viewport") &&
        Number.isFinite(message.x) && Number.isFinite(message.y);
      // Frequent callbacks can keep the input-stall clock moving even when
      // the simulation and its progress queue are not keeping up.
      if (replaceable && inputBudget.discardReplaceable(
        receivedAt - lastArenaTickAt > 250 || receivedAt - lastDelayedTickAt < 1000 || arenaProgressPaused(),
      )) {
        ordinaryInputDiscards[control]++;
        return;
      }
      if (!inputBudget.take(movement)) {
        const bucket = movement || control === "stateAck" || control === "clientTiming" ? control : "other";
        ordinaryInputLimitTypes[bucket] = (ordinaryInputLimitTypes[bucket] || 0) + 1;
        terminateOrdinary(ws, "input-budget");
        return;
      }
      if (message?.type === "stateAck") return;
      if (message?.type === "clientTiming") { if (raw.length <= 900) scenarios.client("ordinary", ws, message, rateNow()); return; }
      if (profile) {
        const evidence = inspectArenaInput(message);
        if (evidence) {
          if (kill && !kill.pending.has(profile.id) && profiles.byId(profile.id)?.kill?.status !== "new") {
            kill.report(profile.id, { reason:"server-state-in-command", integrityEvidence:evidence, features:null,
              windows:[], modelReady:false, modelScore:null }).catch(kill.onError);
          }
          return;
        }
      }
      if (kill && profile && !p.dead) {
        let session = killSessions.get(ws);
        if (!session) { session = kill.session(); killSessions.set(ws, session); }
        kill.observe(session, profile.id, message, receivedAt, {
          stalled: receivedAt - stalledAt < 2000, spawn: p.spawnSerial, width: arena.world.width, height: arena.world.height });
      }
      if (message?.type === "emote") {
        emotes.send(room, p, message, receivedAt, safeSend,
          (profiles.byId(p.profileId)?.account?.premiumUntil || 0) > wallNow());
        return;
      }
      if (message?.type === "viewport") {
        const view = arenaVisibility.viewport(message, arena.world);
        if (view) ws.stateStream.viewport = view;
        return;
      }
      if (message?.type === "chatSend") {
        await sendArenaChat(ws, profile?.id, room.id, message,
          () => !closing && !removed && !blockedFor(req) && !arenaTesting.active,
          packet => {
            let recipients = 0;
            for (const peer of roomPeers.values())
              if (arena.players.get(peer.playerId)?.profileId && safeSend(peer, packet)) recipients++;
            return recipients;
          });
        return;
      }
      if (message?.type === "leaveLife") {
        try {
          if (arenaBatches.length && !(await waitForArenaWrites()))
            throw new BoosterError("Не удалось сохранить результат. Повтори позже.", 503);
          if (closing || removed) return;
          t = gameNow();
          if (!Number.isInteger(message.spawnSerial) || message.spawnSerial !== p.spawnSerial)
            throw new BoosterError("Этот вход на арену уже завершён или продолжен.", 409);
          if (pendingProgress && !commitProgress())
            throw new BoosterError(
              "Не удалось сохранить прогресс. Повтори подтверждение выхода.",
              503,
            );
          if (p.dead) {
            // Поглощение могло произойти раньше подтверждения. Возвращаем настоящий итог.
            const fresh = profiles.find(token),
              result = fresh?.progress.lastLife || ws.lastLifeResult;
            if (!result || result.id !== p.lifeId)
              throw new BoosterError("Итог ещё сохраняется. Повтори запрос.", 503);
            safeSend(
              ws,
              JSON.stringify({
                type: "lifeEnded",
                result,
                profile: fresh ? profiles.view(fresh) : undefined,
              }),
            );
          } else {
            const progress = departureProgress(arena, p, profile, t);
            arena.leaveRemnant(p, t);
            p.dead = true;
            p.endedAt = t;

            const departure = {
              id: `${runId}:leaveLife:${p.lifeId}`,
              manualLeave: true,
              at: wallNow(),
              progress,
              events: [
                {
                  type: "left",
                  arenaId: room.id,
                  playerId: p.id,
                  lifeId: p.lifeId,
                  durationSeconds: Math.max(0, Math.floor((t - p.lifeStartedAt) / 1000)),
                },
              ],
            };
            if (profiles.journal) arenaBatches.push(departure);
            else pendingProgress = departure;
            if (profiles.journal ? !(await waitForArenaWrites()) : !commitProgress())
              throw new BoosterError("Результат сохраняется. Повтори подтверждение выхода.", 503);
          }
        } catch (error) {
          safeSend(
            ws,
            JSON.stringify({
              type: "leaveResult",
              ok: false,
              spawnSerial: message.spawnSerial,
              message:
                error instanceof BoosterError
                  ? error.message
                  : "Не удалось завершить вход на арену. Повтори подтверждение выхода.",
            }),
          );
        }
        return;
      }
      if (message?.type === "continueLife") {
        // Retransmission while fsync is pending shares the original response.
        // A second life must never be queued for the same dead spawn.
        if (continuingLife) return;
        continuingLife = message.lifeId || true;
        try {
          if (
            ws.lastLifeResult?.id !== message.lifeId &&
            arenaBatches.length &&
            !(await waitForArenaWrites())
          )
            throw new BoosterError("Не удалось сохранить результат. Повтори позже.", 503);
          if (closing || removed) return;
          t = gameNow();
          if (!p.dead && ws.lastContinuedLifeId === message.lifeId) {
            safeSend(
              ws,
              JSON.stringify({
                type: "continueResult",
                ok: true,
                lifeId: message.lifeId,
              }),
            );
            ws.stateStream.publish(arenaSnapshot(arena, t));
            return;
          }
          if (!p.dead || p.lifeId !== message.lifeId)
            throw new BoosterError("Этот вход на арену уже завершён или продолжен.", 409);
          if (
            (pendingProgress && !commitProgress()) ||
            (profile &&
              profiles.journal &&
              profiles.byId(profile.id)?.progress.lastLife?.id !== message.lifeId)
          )
            throw new BoosterError(
              "Не удалось сохранить результат. Попробуй продолжить позже.",
              503,
            );
          if (
            arenaRooms.directory.levelGroups &&
            profile &&
            arenaRooms.directory.rooms.get(ws.arenaId)?.group !== arenaRooms.group(profile.id)
          )
            throw new BoosterError(
              "Ты перешёл в новую группу. Выйди в лобби и выбери комнату своего уровня.",
              409,
            );
          const lifeId = randomUUID();
          await new Promise((resolve, reject) =>
            boosterQueue.use({
              owner: p.id,
              prepare(batch) {
                const valid = () =>
                  !closing &&
                  !blockedFor(req) &&
                  !arenaTesting.active &&
                  !removed &&
                  ws.readyState === WebSocket.OPEN &&
                  arena.players.get(p.id) === p &&
                  p.dead &&
                  p.lifeId === message.lifeId &&
                  (!arenaRooms.directory.levelGroups ||
                    !profile ||
                    arenaRooms.directory.rooms.get(ws.arenaId)?.group ===
                      arenaRooms.group(profile.id)) &&
                  (!profile || !activeBan(profiles.byId(profile.id), wallNow()));
                if (!valid())
                  throw new BoosterError("Этот вход на арену уже завершён или недоступен.", 409);
                if (profile) profiles.startLife(profile.id, lifeId, false, batch);
                return {
                  valid,
                  finish() {
                    // Publishing the durable session and resetting the arena
                    // player are synchronous: disconnect cannot split the pair.
                    const fresh = profiles.find(token),
                      startedAt = gameNow();
                    if (fresh) Object.assign(p, profiles.identity(fresh, true));
                    arena.resetPlayer(p, startedAt, lifeId);
                    if (fresh) {
                      arenaPets.start(p, fresh, startedAt, profiles.now());
                      accessoryAbilities.start(p, fresh, profiles.accessoryCatalog());
                      require("./arena/accessory-passives").start(arena, p, startedAt);
                    }
                    ws.lastContinuedLifeId = message.lifeId;
                    safeSend(
                      ws,
                      JSON.stringify({
                        type: "continueResult",
                        ok: true,
                        lifeId: message.lifeId,
                        profile: fresh ? profiles.view(fresh) : undefined,
                      }),
                    );
                    ws.stateStream.publish(arenaSnapshot(arena, startedAt));
                    resolve();
                  },
                };
              },
              fail: reject,
            }),
          );
        } catch (error) {
          safeSend(
            ws,
            JSON.stringify({
              type: "continueResult",
              ok: false,
              lifeId: message.lifeId,
              message:
                error instanceof BoosterError
                  ? error.message
                  : "Не удалось снова войти на арену. Попробуй позже.",
            }),
          );
        } finally {
          continuingLife = null;
        }
        return;
      }
      if (message?.type === "useAccessoryBooster") {
        try {
          if (!profile) throw new BoosterError("Нужен профиль.", 401);
          if (arenaProgressPaused() || (pendingProgress && !commitProgress()))
            throw new BoosterError("Сервер сохраняет прогресс. Повтори позже.", 503);
          const { event, ...result } = accessoryAbilities.use(arena, p, message, t);
          if (!result.replay) scenarios.action("ordinary", "booster");
          safeSend(
            ws,
            JSON.stringify({
              type: "accessoryBoosterResult",
              requestId: message.requestId,
              ok: true,
              ...result,
            }),
          );
          if (event) pendingInputEvents.push({ ...event, arenaId: ws.arenaId });
        } catch (error) {
          safeSend(
            ws,
            JSON.stringify({
              type: "accessoryBoosterResult",
              requestId: message.requestId,
              ok: false,
              message:
                error instanceof BoosterError
                  ? error.message
                  : "Не удалось применить бустер аксессуара.",
            }),
          );
        }
        return;
      }
      if (message?.type === "usePetBooster") {
        try {
          if (arenaProgressPaused() || (pendingProgress && !commitProgress()))
            throw new BoosterError("Сервер сохраняет прогресс. Повтори позже.", 503);
          if (!profile) throw new BoosterError("Нужен профиль.", 401);
          const result = arenaPets.use(arena, p, message, t);
          if (!result.replay) scenarios.action("ordinary", "booster");
          safeSend(
            ws,
            JSON.stringify({
              type: "petBoosterResult",
              requestId: message.requestId,
              ok: true,
              ...result,
            }),
          );
        } catch (error) {
          safeSend(
            ws,
            JSON.stringify({
              type: "petBoosterResult",
              requestId: message.requestId,
              ok: false,
              message:
                error instanceof BoosterError
                  ? error.message
                  : "Не удалось применить бустер питомца.",
            }),
          );
        }
        return;
      }
      if (message?.type === "useBooster") {
        const signature = JSON.stringify([
          "use",
          p.id,
          message.spawnSerial,
          message.boosterId,
          message.targetId,
          message.targetSpawnSerial,
          message.aimX,
          message.aimY,
        ]);
        const pendingCasts = ws.pendingCasts ??= new Set();
        const cast = {
          owner: p.id,
          lifeId: p.lifeId,
          requestId: message.requestId,
          target: BOOSTERS.get(message.boosterId)?.target === "opponent" ? message.targetId : null,
          prepare(batch) {
            if (!pendingCasts.has(cast)) return { finish() {} };
            let apply, recordedPeak;
            const validate = () => {
              if (
                closing ||
                blockedFor(req) ||
                arenaTesting.active ||
                pendingProgress ||
                arenaProgressPaused() ||
                ws.readyState !== WebSocket.OPEN ||
                arena.players.get(p.id) !== p
              )
                throw new BoosterError("Арена сейчас недоступна. Предмет сохранён.", 409);
              const profile = profiles.find(token);
              requirePlayable(profile, wallNow());
              const benefits = accounts.benefits(profile, profiles.now());
              if (
                !(BOOSTERS.get(message.boosterId)?.kind === "potion" &&
                  (p.potionQueue || [p.potionEquipped]).includes(require("./events/ether-alchemy/ether-alchemy").rules.get(message.boosterId)?.id)) &&
                !p.quickSlots?.some(
                  (id, index) =>
                    id === message.boosterId && loadout.unlocked(index, benefits, profile.level),
                )
              )
                throw new BoosterError(
                  "Этот бустер не выбран в доступных слотах перед входом на арену.",
                );
              apply = arena.prepareBooster(p.id, message, gameNow());
              const booster = BOOSTERS.get(message.boosterId);
              const gain =
                booster.kind === "mass"
                  ? Math.max(
                      0,
                      Math.min(
                        Math.floor(
                          require("./arena/alchemy-effects").prepare(p, booster, gameNow()).booster.amount *
                            arenaPets.positiveFactor(p) *
                            require("./profiles/gift-effects").arena(p, "outgoing"),
                        ),
                        arena.massCapacity(p, arena.mainBody(p)),
                      ),
                    )
                  : 0;
              return { mass: p.mass + gain, lifeId: p.lifeId };
            };
            const result = profiles.consume(
              token,
              message.boosterId,
              message.requestId,
              signature,
              () => {
                const predicted = validate();
                recordedPeak = Math.max(profiles.find(token).progress.maxMass, predicted.mass);
                return predicted;
              },
              ws.stateStream.entityDeltas,
              batch,
            );
            return {
              valid:
                !result.replay &&
                (() => {
                  if (!pendingCasts.has(cast)) return false;
                  try {
                    const predicted = validate();
                    // For a projectile/effect the staged peak is an already
                    // observed mass, not a prediction. Feeding, natural loss or
                    // absorption during fsync cannot invalidate that history.
                    // Instant food still has to match its future post-cast peak.
                    return (
                      BOOSTERS.get(message.boosterId)?.kind !== "mass" ||
                      Math.max(profiles.find(token).progress.maxMass, predicted.mass) ===
                        recordedPeak
                    );
                  } catch {
                    return false;
                  }
                }),
              finish() {
                if (!pendingCasts.has(cast)) return;
                const current = profiles.find(token);
                result.profile ??= ws.stateStream.entityDeltas
                  ? profiles.arenaView(current)
                  : profiles.view(current);
                Object.assign(p, profiles.identity(current, true));
                p.quickSlots = [...(result.profile.quickSlots || [])];
                if (!result.replay) {
                  const event = apply();
                  scenarios.action("ordinary", "booster");
                  if (event) pendingInputEvents.push({ ...event, arenaId: ws.arenaId });
                }
                pendingCasts.delete(cast);
                safeSend(
                  ws,
                  JSON.stringify({
                    type: "boosterResult",
                    requestId: message.requestId,
                    ok: true,
                    repeatAfterMs: Math.max(
                      0,
                      Math.ceil((p.boosterItemReadyAt[message.boosterId] || 0) - gameNow()),
                    ),
                    ...(ws.stateStream.entityDeltas
                      ? { profilePatch: result.profile, replay: result.replay }
                      : result),
                  }),
                );
              },
            };
          },
          fail(error) {
            if (!pendingCasts.delete(cast)) return;
            if (!(error instanceof BoosterError))
              console.error("Ошибка применения бустера:", error.message);
            safeSend(
              ws,
              JSON.stringify({
                type: "boosterResult",
                requestId: message.requestId,
                ok: false,
                message:
                  error instanceof BoosterError
                    ? error.message
                    : "Не удалось сохранить расход предмета. Попробуй позже.",
              }),
            );
          },
        };
        pendingCasts.add(cast);
        if (ws.lastLifeResult?.id === cast.lifeId && p.dead)
          answerEndedCasts(ws, cast.lifeId, profiles.find(token));
        if (pendingCasts.has(cast)) boosterQueue.use(cast);
        return;
      }
      if (message?.type === "setTurbo") {
        const result = require("./arena/turbo-ability").set(p, message, t);
        if (result) {
          safeSend(
            ws,
            JSON.stringify({
              type: "turboResult",
              spawnSerial: p.spawnSerial,
              ...result,
            }),
          );
        }
        return;
      }
      if (message?.type === "split" || message?.type === "feed") {
        if (arenaProgressPaused() || (pendingProgress && !commitProgress())) return;
        // Inputs mutate the authoritative arena immediately. Publish their
        // result on the next 50 ms simulation tick, not once per key press to
        // every player. Even unsuccessful Space presses used to flood states.
        if (arena.handleInput(p.id, message, t)) scenarios.action("ordinary", message.type);
        return;
      }
      if (message?.type === "rename") {
        if (typeof message.name !== "string") return;
        try {
          require("./admin/reserved-name").requireAllowedName(
            profile?.id,
            message.name,
            ownerAccess.ownerId,
          );
          require("./profiles/nickname-rules").requireAvailable(
            Object.values(profiles.data.profiles),
            cleanName(message.name),
            profile?.id,
          );
        } catch (_) {
          return;
        }
      }
      if (!profile || message?.type === "move" || message?.type === "stop")
        arena.handleInput(p.id, message, t);
    });
    let removed = false;
    const remove = () => {
      if (removed) return;
      removed = true;
      if (roomPeers.get(p.id) === ws) roomPeers.delete(p.id);
      emotes.leave(room, ws);
      ws.stateStream.dispose?.();
      // Закрытие между тиками сохраняет накопление за последний активный интервал.
      const departedAt=Math.min(maintenanceFreezeAt??Infinity,arenaTestingFreezeAt??Infinity,now()) + (room.clockOffset || 0);
      const departureWallAt=arenaTestingFreezeWallAt??wallNow();
      const progress = departureProgress(arena, p, profile, departedAt);
      if (!closing && !maintenance.active && !arenaTesting.active && !activeBan(profile && profiles.byId(profile.id), wallNow()))
        arena.leaveRemnant(p, gameNow());
      arena.removePlayer(p.id);

      if (profileConnections.get(profile?.id) === ws) profileConnections.delete(profile.id);
      if (progress.length) {
        if (profiles.journal && !closing && !pendingProgress) {
          arenaBatches.push({ id: `${runId}:leave:${p.id}`, at: departureWallAt, progress, events: [] });
          writeArenaBatches();
          return;
        }
        if (pendingProgress) pendingProgress.progress.push(...progress);
        else
          pendingProgress = {
            id: `${runId}:leave:${p.id}`,
            at: departureWallAt,
            progress,
            events: [],
          };
        commitProgress();
      }
    };
    ws.removeFromArena = remove;
    ws.on("close", code => {
      countOrdinaryClose(ws, code === 1000 || code === 1001 ? "normal-close" : "other-close");
      remove();
    });
    ws.on("error", () => {
      countOrdinaryClose(ws, "socket-error");
      remove();
      ws.terminate();
    });
  });
  let lastRankingsAt = -Infinity;
  const pendingInputEvents = [];
  function broadcast(events = []) {
    if (pendingInputEvents.length) events = pendingInputEvents.splice(0).concat(events);
    const at = now(),
      includeRankings = at - lastRankingsAt >= 1000;
    if (includeRankings) lastRankingsAt = at;
    const audiences = new Map();
    for (const ws of wss.clients) {
      if (!ws.arena || !ws.stateStream) continue;
      let audience = audiences.get(ws.arenaId);
      if (!audience) {
        audience = { arena: ws.arena, peers: [], hudOwners: new Set() };
        audiences.set(ws.arenaId, audience);
      }
      audience.peers.push(ws);
      // Older protocols receive the full player row for everyone in this room.
      if (ws.playerId) audience.hudOwners.add(ws.playerId);
    }
    // Route the events once, rather than filtering the entire tick's events
    // again for each occupied room. Preserve order within each room.
    const roomEvents = audiences.size > 1 && events.length ? new Map() : null;
    if (roomEvents) for (const event of events) {
      const id = event.arenaId || "arena-1";
      if (!audiences.has(id)) continue;
      let rows = roomEvents.get(id);
      if (!rows) roomEvents.set(id, (rows = []));
      rows.push(event);
    }
    for (const [arenaId, audience] of audiences) {
      const currentEvents = roomEvents ? (roomEvents.get(arenaId) || [])
        : events.filter(event => (event.arenaId || "arena-1") === arenaId);
      const snapshot = arenaSnapshot(audience.arena, at + (rooms.get(arenaId)?.clockOffset || 0), currentEvents,
        includeRankings, audience.hudOwners);
      for (const ws of audience.peers) ws.stateStream.publish(snapshot);
    }
    stateWorkers.flush();
  }
  const dirtyArenaProfiles = new Set();
  let lastArenaProfilePublishAt = -Infinity;
  function publishArenaProfiles() {
    const at = now();
    if (at - lastArenaProfilePublishAt < 1000) return;
    lastArenaProfilePublishAt = at;
    for (const id of dirtyArenaProfiles) {
      const ws = profileConnections.get(id),
        profile = profiles.byId(id);
      if (ws && profile) {
        const active = ws.arena?.players.get(ws.playerId);
        const patch = ws.stateStream.entityDeltas && active && !active.dead;
        safeSend(
          ws,
          JSON.stringify({
            type: "profile",
            ...(patch
              ? { profilePatch: profiles.arenaView(profile) }
              : { profile: profiles.view(profile) }),
          }),
        );
      }
    }
    dirtyArenaProfiles.clear();
  }
  function notifyProgress(batch, changed) {
    for (const id of changed) {
      const ws = profileConnections.get(id),
        p = profiles.byId(id),
        player = ws?.arena.players.get(ws.playerId);
      if (player) Object.assign(player, profiles.identity(p, true));
      // Persist first; coalesce only the heavy UI projection. Purchases,
      // booster receipts and lifeEnded retain their immediate reliable replies.
      if (ws) dirtyArenaProfiles.add(id);
    }
    const events = batch.events;
    for (const event of events)
      if (
        (event.type === "absorbed" && event.victimDefeated !== false) ||
        event.type === "left" ||
        event.type === "burned"
      ) {
        const playerId = event.type === "left" ? event.playerId : event.victimId;
        const room = rooms.get(event.arenaId || "arena-1");
        const ws = room && arenaPeers.get(room)?.get(playerId);
        if (!ws) continue;
        const victim = room.arena.players.get(playerId);
        const profile = victim?.profileId ? profiles.byId(victim.profileId) : null;
        const result = profile?.progress.lastLife || {
          id: event.lifeId,
          earnedXp: 0,
          durationSeconds: event.durationSeconds,
          killer: event.killer || null,
          reason: event.type,
        };
        ws.lastLifeResult = result;
        answerEndedCasts(ws, result.id, profile);
        safeSend(
          ws,
          JSON.stringify({
            type: "lifeEnded",
            result,
            profile: profile ? profiles.view(profile) : undefined,
          }),
        );
      }
    publishArenaProfiles();
  }
  function progressFailed(error) {
    if (!progressErrorReported)
      console.error("Не удалось сохранить прогресс; повторим запись:", error.message);
    progressErrorReported = true;
    for (const batch of arenaBatches) {
      for (const done of batch.waiters || []) done(false);
      delete batch.waiters;
    }
  }
  function arenaProgressPaused() {
    return arenaBatches.length >= 64 || (progressErrorReported && arenaBatches.length > 0);
  }
  function finishArenaBatch(batch, changed) {
    arenaBatches.shift();
    progressErrorReported = false;
    try {
      notifyProgress(batch, changed);
      // Manual departures happen between ticks. Replace any stale buffered state.
      if (batch.manualLeave) broadcast(batch.events);
    } catch (error) {
      // A closed socket must never cause a committed group to be applied again.
      console.error("Не удалось передать сохранённый результат арены:", error.message);
    }
    for (const done of batch.waiters || []) done(true);
  }
  function latestArenaBatchFor(profileId) {
    for (let i = arenaBatches.length - 1; i >= 0; i--) {
      const batch = arenaBatches[i];
      let ids = arenaBatchProfiles.get(batch);
      if (!ids) {
        ids = new Set();
        for (const e of batch.progress) {
          if (e.profileId) ids.add(e.profileId);
          if (e.victimProfileId) ids.add(e.victimProfileId);
        }
        arenaBatchProfiles.set(batch, ids);
      }
      if (ids.has(profileId)) return batch;
    }
    return null;
  }
  function waitForArenaWrites(last = arenaBatches.at(-1)) {
    // Wait through the selected existing tick, never through newer arrivals.
    if (!last) return true;
    return new Promise((done) => {
      (last.waiters ||= []).push(done);
      writeArenaBatches();
    });
  }
  // Strict FIFO preserves the original event times, life IDs and receipts.
  // A competing wallet transaction invalidates only an unpublished draft.
  function writeArenaBatches() {
    while (!arenaWrite && !boosterQueue.staging && arenaBatches.length) {
      const available = arenaProgressThrough
        ? arenaBatches.indexOf(arenaProgressThrough) + 1
        : arenaBatches.length;
      if (!available) return;
      const batch = arenaBatches[0];
      const group = available > 1 ? arenaBatches.slice(0, Math.min(arenaProgressGroupSize, available)) : null;
      const finish = (changed) => {
        if (!changed || arenaBatches[0] !== batch) return;
        if (group) changed.forEach((ids, index) => finishArenaBatch(group[index], ids));
        else finishArenaBatch(batch, changed);
      };
      try {
        const result = group
          ? profiles.applyArenaGroup(group)
          : profiles.applyArenaProgress(batch.id, batch.progress, batch.at, true);
        if (Array.isArray(result)) {
          finish(result);
          continue;
        }
        arenaWrite = result
          .then(finish)
          .catch(progressFailed)
          .finally(() => {
            arenaWrite = null;
            if (!progressErrorReported && !closing) writeArenaBatches();
          });
      } catch (error) {
        progressFailed(error);
        return;
      }
    }
  }
  function commitProgress() {
    try {
      // Ordered barrier for explicit life transitions and lobby transactions.
      while (arenaBatches.length) {
        const batch = arenaBatches[0];
        finishArenaBatch(batch, profiles.applyArenaProgress(batch.id, batch.progress, batch.at));
      }
      if (pendingProgress) {
        const batch = pendingProgress;
        const changed = profiles.applyArenaProgress(batch.id, batch.progress, batch.at);
        notifyProgress(batch, changed);
        pendingProgress = null;
        progressErrorReported = false;
        broadcast(batch.events);
      }
      return true;
    } catch (error) {
      progressFailed(error);
      return false;
    }
  }
  function departureProgress(arena, p, profile, at) {
    if (!profile) return [];
    const progress = require("./arena/quest-actions").takePending(arena, p.id)
      .map(event => ({ ...event, profileId: profile.id }));
    if (p.dead) return progress;
    arena.decayMass(p, at);
    progress.push({ type: "massPeak", profileId: profile.id, mass: p.mass });
    const bonus = require("./arena/mass-accrual").sample(p, at, true);
    if (bonus) progress.push({ ...bonus, profileId: profile.id });
    progress.push({
      type: "lifeEnded",
      profileId: profile.id,
      lifeId: p.lifeId,
      durationSeconds: Math.max(0, Math.floor((at - p.lifeStartedAt) / 1000)),
      durationMs: Math.max(0, Math.floor(at - p.lifeStartedAt)),
      food: p.questFoodCount,
      clanFood: p.clanFoodCount,
      reason: "left",
    });
    return progress;
  }
  function expireRoomReturns(at, progress, all = false) {
    for (const [id, slot] of arenaRooms.returns) {
      if (!all && wallNow() < slot.deadline) continue;
      const {arena, clockOffset = 0} = slot.room;
      progress.push(...departureProgress(arena, slot.player, profiles.byId(id), at + clockOffset));
      arena.removePlayer(slot.player.id);
      arenaRooms.returns.delete(id);
      arenaRooms.release(id);
    }
  }
  function closeRoomReturns() {
    const progress = [];
    expireRoomReturns(now(), progress, true);
    if (progress.length) arenaBatches.push({id: runId + ":close-returns:" + (++tickSequence), at: wallNow(), progress, events: []});
  }
  function stepRoom(room, at, wallAt) {
    return require("./arena/room-step").stepRoom(
      room,
      at,
      wallAt,
      profiles,
    );
  }
  function tick() {
    const at = rateNow();
    if (at - lastArenaTickAt > 250) lastDelayedTickAt = at;
    lastArenaTickAt = at;
    const startedAt = performance.now(), before = tickSequence;
    try { return tickOnce(); }
    finally { performanceMonitor.record(startedAt, performance.now() - startedAt, tickSequence !== before); }
  }
  function tickOnce() {
    if (closing) return [];
    maintenance.refreshState();
    arenaTesting.refreshState();
    if((maintenance.active && !ownerEntry.valid()) || arenaTesting.active){
      if(pendingProgress)commitProgress();
      else writeArenaBatches();
      return [];
    }
    observeArenaTurn(rateNow());
    for (const event of bossEvents) if (event.rooms.size) event.tick(maintenance.active ? ownerAccess.ownerId : undefined);
    stateWorkers.drainMixed();
    // Единая очередь сохранения: отказ записи останавливает шаги всех комнат,
    // следующий тик повторяет тот же пакет без повторной выдачи наград.
    if (pendingProgress) {
      commitProgress();
      return [];
    }
    // Continue motion while the disk is merely slow. On a real write error,
    // or after 64 unconfirmed ticks, stop advancing until the FIFO drains.
    if (arenaProgressPaused()) {
      writeArenaBatches();
      return [];
    }
    arenaRooms.refresh();
    const at = now(),
      wallAt = wallNow(),
      progress = [],
      events = [];
    const closingSamples = clanQuestBoundary.samples(profiles, rooms, lastArenaProgressAt, wallAt);
    if (closingSamples.length) {
      // UTC's 20:00 boundary need not align with the monotonic one-second
      // sample clock. Flush the clipped passive interval in this same tick.
      for (const room of rooms.values()) room.progressSecond = undefined;
      const closingBatch = { id: `${runId}:clan-boundary:${lastArenaProgressAt}`,
        at: lastArenaProgressAt, progress: closingSamples, events: [] };
      if (profiles.journal) arenaBatches.push(closingBatch);
      else {
        pendingProgress = closingBatch;
        if (!commitProgress()) return [];
      }
    }
    expireRoomReturns(at, progress);
    const activeRooms = [...rooms.values()];
    const stepPool = experimentalStepPool && activeRooms.every(room => !room.clockOffset) ? experimentalStepPool : null;
    if (stepPool) for (const room of activeRooms)
      require("./arena/room-step").prepareRoomStep(room, at, wallAt, profiles);
    const stepped = stepPool?.step(activeRooms.map(room => room.arena), at);
    for (const [i, room] of activeRooms.entries()) {
      const result = stepped
        ? require("./arena/room-step").finishRoomStep(room, at, profiles, stepped[i])
        : stepRoom(room, at + (room.clockOffset || 0), wallAt);
      progress.push(...result.progress);
      events.push(...result.events);
    }
    const batch = {
      id: `${runId}:tick:${++tickSequence}`,
      at: wallAt,
      progress,
      events,
    };
    lastArenaProgressAt = wallAt;
    if (profiles.journal) {
      arenaBatches.push(batch);
      // Motion and contacts belong to this simulation tick. Only reliable
      // rewards, profile updates and life summaries wait for durable storage.
      broadcast(events);
      writeArenaBatches();
    } else {
      pendingProgress = batch;
      commitProgress();
    }
    return events;
  }
  const stopTicks = autoTick
    ? require("./arena/tick-clock").startTickClock(tick, RULES.TICK_MS)
    : null;
  const registrationCleanup = new (require("./runtime/registration-cleanup").RegistrationCleanup)({
    profiles, now: wallNow,
    protectedPlayer: id => id === ownerAccess.ownerId || inPlayerArena(id) ||
      profiles.residentRecoveryProfiles?.has(id) || !!ownerAccess.security?.account?.(id) ||
      [...gameGrants.previews.values()].some(p => p.expiresAt > wallNow() && p.targets.includes(id)),
    paused: () => !testRegistrationCleanup || closing || maintenance.active,
    busy: () => !!pendingProgress || !!arenaBatches.length ||
      !!arenaWrite || !!boosterQueue.pending || !!profiles.journal?.arenaFlush,
  });
  const registrationTimer = setInterval(() => {
    try { registrationCleanup.run(); }
    catch (error) { console.error("Очистка пустых регистраций: " + error.message); }
  }, 5000);
  registrationTimer.unref();
  const competitionTimer = setInterval(() => {
    if (closing) return;
    const occupiedChatRooms = new Set();
    for (const ws of wss.clients)
      if (ws.readyState === WebSocket.OPEN && ws.arenaId) occupiedChatRooms.add(ws.arenaId);
    for (const event of bossEvents) for (const room of event.rooms) if (room.tokens.size) occupiedChatRooms.add(room.id);
    chat.pruneEmptyArenas(occupiedChatRooms, wallNow());
    try {
      chat.syncProgress();
    } catch (error) {
      console.error("Не удалось сохранить достижения чата:", error.code || error.message);
    }
    try {
      if (!arenaBatches.length && commitProgress()) {
        if (profiles.refreshCompetition()) syncIdentities();
        if (!maintenance.active && !closing) gameGrants.deliver();
      }
    } catch (error) {
      console.error("Клановые соревнования: " + error.message);
    }
  }, 5000);
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive && rateNow() - ws.pingSentAt >= 20000) {
        terminateOrdinary(ws, "heartbeat");
        continue;
      }
      if (ws.alive) ws.pingSentAt = rateNow();
      ws.alive = false;
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }
  }, 10000);
  maintenance.onChange = (status) => {
    const hadOwner = !!ownerEntry.grant;
    ownerEntry.reset();
    if (hadOwner && status.maintenance && !closing) maintenanceClosure = false;
    serviceObserver?.observe();
    if (!status.maintenance) {maintenanceClosure=false;maintenanceFreezeAt=null;return;}
    for (const ws of wss.clients) safeSend(ws, JSON.stringify({ type: "maintenance", ...status }));
    if(!closing&&!maintenanceClosure){
      arenaRooms.disconnectTransports();
      maintenanceClosure=true;maintenanceFreezeAt=now();maintenance.hold();drainMaintenance();
    }
  };
  function drainMaintenance(){
    if(maintenanceDrain||closing)return maintenanceDrain;
    clearTimeout(maintenanceRetry);
    maintenanceDrain=(async()=>{
      await boosterQueue.running;
      await arenaWrite;
      if(!commitProgress())throw Error('Progress pending');
      closeRoomReturns();
      for(const ws of wss.clients)ws.removeFromArena?.();
      await arenaWrite;
      if(!commitProgress())throw Error('Life results pending');
      // All accepted actions and final life results are durable before disconnect.
      for(const ws of wss.clients){
        safeSend(ws,JSON.stringify({type:'maintenance',...maintenance.status(),draining:false}));
        ws.close(1012,'Game temporarily closed');
      }
      for(const room of rooms.values())for(const p of room.arena.players.values())if(p.isRemnant)room.arena.removePlayer(p.id);
      arenaRooms.directory.clearPlayers();arenaRooms.directory.remnants.clear();arenaRooms.requests.clear();presence.seen.clear();eventViews.views.clear();
      maintenance.release();
      maintenanceFreezeAt=null;
    })().catch(error=>{
      console.error('Завершение сеансов отложено до сохранения прогресса:',error.message);
      if(!closing){maintenanceRetry=setTimeout(drainMaintenance,2000);maintenanceRetry.unref();}
    }).finally(()=>{maintenanceDrain=null;});
    return maintenanceDrain;
  }
  maintenance.bind(()=>profiles.data.serviceAvailability);
  arenaTesting.onChange=status=>{
    if(!status.closed){arenaTestingClosure=false;arenaTestingFreezeAt=null;arenaTestingFreezeWallAt=null;return;}
    if(!closing && !arenaTestingClosure){
      arenaRooms.disconnectTransports();
      arenaTestingClosure=true;arenaTestingFreezeAt=now();arenaTestingFreezeWallAt=wallNow();arenaTesting.hold();drainArenaTesting();
    }
  };
  function drainArenaTesting(){
    if(arenaTestingDrain || closing)return arenaTestingDrain;
    clearTimeout(arenaTestingRetry);
    arenaTestingDrain=(async()=>{
      await boosterQueue.running;
      await arenaWrite;
      if(!commitProgress())throw Error('Progress pending');
      closeRoomReturns();
      for(const ws of wss.clients)ws.removeFromArena?.();
      await arenaWrite;
      if(!commitProgress())throw Error('Life results pending');
      // The notice and disconnect follow the durable departure, never precede it.
      for(const ws of wss.clients){
        safeSend(ws,JSON.stringify({type:'arenaClosed',closed:true,draining:false,message:arenaTesting.status().message}));
        ws.close(1013,'Arena temporarily closed');
      }
      for(const room of rooms.values())for(const p of room.arena.players.values())if(p.isRemnant)room.arena.removePlayer(p.id);
      for(const player of arenaRooms.directory.players.values())if(player.state!=='lobby')arenaRooms.directory.toLobby(player);
      arenaRooms.directory.remnants.clear();arenaRooms.requests.clear();
      arenaTesting.release();
    })().catch(error=>{
      console.error('Завершение арены перед замером отложено до сохранения:',error.message);
      if(!closing){arenaTestingRetry=setTimeout(drainArenaTesting,2000);arenaTestingRetry.unref();}
    }).finally(()=>{arenaTestingDrain=null;});
    return arenaTestingDrain;
  }
  arenaTesting.refreshState();
  if(monitorDirectory)serviceObserver=new (require('./runtime/service-observer').ServiceObserver)({directory:monitorDirectory,source:observation,onFailure:faults=>maintenance.setFailure(faults),onMetrics:observeDatabaseForAdmin,now:wallNow});
  function close() {
    if (closePromise) return closePromise;
    closing = true;
    clearTimeout(databaseExportTimer);
    maintenance.onChange?.(maintenance.status(true));
    maintenance.close();
    arenaTesting.close();
    clearTimeout(arenaTestingRetry);
    clearTimeout(maintenanceRetry);
    stopTicks?.();
    for (const event of bossEvents) event.close();
    performanceMonitor.close();
    clearInterval(heartbeat);
    clearInterval(ownerEntryTimer);
    for (const id of arenaRooms.ownerTransports.keys()) arenaRooms.closeTransport(id);
    clearInterval(competitionTimer);
    clearInterval(registrationTimer);
    closePromise = (async () => {
      await feedback?.close();
      // Rendering is finished; stop workers/watchdogs before draining durable
      // operations, which may legitimately take longer than a state deadline.
      const stateWorkersStopped = stateWorkers.close();
      // Сразу прекращаем приём HTTP, включая незавершённые тела запросов.
      // Оставляем небольшой срок на выдачу уже начатых ответов.
      const drained = new Promise((resolve) => httpServer.close(resolve));
      const deadline = setTimeout(() => httpServer.closeAllConnections(), shutdownGraceMs);
      deadline.unref();
      try {
        await maintenanceDrain;
        await arenaTestingDrain;
        await boosterQueue.running;
        await arenaWrite;
        commitProgress();
        for (const ws of wss.clients) ws.terminate();
        await new Promise((resolve) => wss.close(resolve));
        for (const room of rooms.values())
          for (const player of room.arena.players.values())
            if (player.isRemnant) room.arena.removePlayer(player.id);
        closeRoomReturns();
        await drained;
        // Обработчики close добавляют итоги жизней; сохраняем и их.
        if (!commitProgress())
          throw new Error(
            "Сервер остановлен, но последний прогресс не удалось сохранить. Проверь доступность хранилища.",
          );
        await chat.close();
        await profiles.close();
      } finally {
        clearTimeout(deadline);
        await stateWorkersStopped;
        await serviceObserver?.close();
      }
    })();
    return closePromise;
  }
  return {
    httpServer,
    wss,
    arena,
    rooms,
    arenaRooms,
    claimDelegatedSeat,
    adoptFencedRoom(id, lease, room, capturedAt) {
      room.clockOffset = capturedAt - now();
      arenaRooms.adoptRoom(id, lease, room);
    },
    stateWorkers,
    profiles,
    clans,
    chat,
    owner,
    events,
    maintenance,
    arenaTesting,
    serviceObserver,
    performanceStatus,
    persistenceStatus: () => ({
      arenaBatches: arenaBatches.length,
      queuedActions: boosterQueue.waiting.length,
      lobbyActionBatches: boosterQueue.lobbyBatches,
      paused: arenaProgressPaused(),
      staging: !!boosterQueue.staging,
      restages: { ...boosterQueue.restages },
    }),
    tick,
    broadcast,
    close,
  };
}
async function startServer() {
  const root = path.join(__dirname, "../..");
  const settings = require("./runtime/server-settings").loadServerSettings(root);
  const { port, host, dataDir } = settings;
  const control = require('./admin/control-config').read(dataDir);
  const release = require("./runtime/process-lock").acquireServerLock(path.join(dataDir, "server.lock"));
  process.on("exit", release);
  // PostgreSQL preflight occurs before opening the server. Credentials are confined
  // to a worker; simulation/HTTP handlers retain their durable local journal.
  const database = await require("./persistence/database-sync").DatabaseSync.open(root);
  let app;
  try {
    app = createGameServer({
      socialConfig: require("./platform/config").read(dataDir),
      testRegistrationCleanup: process.env.HEROETHER_TEST_REGISTRATION_CLEANUP === "1",
      monitorDirectory:path.join(dataDir,'monitoring'),
      databaseMonitor:()=>database?.monitoring()||null,
      databaseMetrics:enabled=>database?.setMetrics(enabled),
      stateWorkerRoomLimit: settings.stateWorkers.maxRooms,
      stateWorkerCount: settings.stateWorkerCount,
      trustLoopbackProxy: settings.trustLoopbackProxy,
      maintenance: new Maintenance({
        filePath: path.join(dataDir, "maintenance.enabled"),
      }),
      arenaTesting: new ArenaTestingGate({filePath:path.join(dataDir,"arena-testing.json")}),
      arenaPolicy: settings.arena,
      events: new EventManager({
        filePath: path.join(dataDir, "game-events.json"),
      }),
      ownerAccess: control ? new (require("./admin/control-access").ControlAccess)({...settings.owner,...control}) : new OwnerAccess({
        ...settings.owner,
        filePath: path.join(dataDir, "owner-access.json"),
        bootstrapPath: path.join(dataDir, "owner-first-login.json"),
      }),
      chat: new ChatService({
        filePath: path.join(dataDir, "clan-chat.json"),
        journal: true,
      }),
      profiles: new ProfileStore({
        filePath: path.join(dataDir, "profiles.json"),
        journal: true,
        // Recheck changed profiles and exact reward deadlines, retaining the
        // full settlement fallback for unknown snapshots and clock boundaries.
        incrementalSettlement: true,
        arenaProgressShards: settings.progressWorkerCount,
        clanDailyQuests: true,
        petEvents: settings.petEvents,
        rouletteConfig: settings.roulette,
        promotionConfig: settings.promotions,
        // Вернуть false в этом локальном конфиге для обычного доступа по лигам.
        unlockLeagueBackgrounds:
          settings.appearance.unlockLeagueBackgrounds === true,
        unlockLeagueFrames:
          settings.appearance.unlockLeagueFrames === true,
        unlockClanCrests: settings.appearance.unlockClanCrests === true,
      }),
    });
  } catch (error) {
    await database?.close(false);
    throw error;
  }
  if (database) {
    const closeLocal = app.close;
    let closing;
    app.close = () => {
      if (closing) return closing;
      database.pause();
      closing = (async () => {
        let saved = false;
        try {
          await closeLocal();
          saved = true;
        } finally {
          await database.close(saved);
        }
      })();
      return closing;
    };
    database.attach(app.profiles, app.chat);
  }
  try {
    const retired = require("./profiles/retire-test-population").retireTestPopulation(app.profiles);
    if (retired.removedPlayers) console.info("Legacy population retired", JSON.stringify(retired));
    const corrected = require("./clans/medal-cup-correction-20261208").apply(app.profiles);
    if (corrected.clans || corrected.players) console.info("Season cup correction", JSON.stringify(corrected));
  } catch (error) {
    await app.close();
    throw error;
  }
  // A release-local opt-in is set only for the owner-approved test grant.
  // The receipt and all inventory deltas commit together before accepting players.
  if (require("node:fs").existsSync(path.join(root, ".grant-arena-specials-20261128"))) {
    require("./events/arena-specials-grant").issue(app.profiles);
  }
  // First arena actions must not wait for cold calculator module loading.
  // A failed optional lane retains the existing authoritative calculation path.
  await app.profiles.arenaPreparer?.warm?.();
  app.httpServer.on("error", (error) => {
    console.error(
      error.code === "EADDRINUSE"
        ? `Порт ${port} занят. Останови старый сервер через Ctrl+C.`
        : error.message,
    );
    app
      .close()
      .catch((error) => console.error(error.message))
      .finally(() => {
        process.exitCode = 1;
      });
  });
  app.httpServer.listen(port, host, () => {
    const networkUrls = require("./runtime/local-network-addresses").localNetworkUrls(port);
    console.log(
      "Для компьютеров в той же сети:\n" +
        networkUrls.join("\n") +
        (database
          ? `\nХранилище: PostgreSQL с локальным журналом. Статус: data/postgresql-status.json.`
          : "\nВсе профили и прогресс сохраняются на этом компьютере в data/profiles.json."),
    );
    console.log(
      `Герои Эфира 0.6: http://localhost:${port}\nМагазин и инвентарь: 22 личных и 7 клановых бустеров, ${[...BOOSTERS.values()].filter((item) => item.ready).length} готовы. Профили: data/profiles.json.\nПоглощение: преимущество радиуса >15%, центр внутри R−r/3. Старт: 20, минимум: 2, деление: от 4, кормление: W по 5 массы. Остановить: Ctrl+C`,
    );
  });
  let stopping = false;
  for (const sig of ["SIGINT", "SIGTERM"])
    process.on(sig, () => {
      if (stopping) return;
      stopping = true;
      app.close().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
      });
    });
}
module.exports = { createGameServer, startServer };
