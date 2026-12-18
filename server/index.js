const express = require("express");
const http = require("http");
const cors = require("cors");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Server } = require("socket.io");
const { openDatabase } = require("./database");
const { createMetrics } = require("./metrics");
const { createReadCache } = require("./readCache");
const { createHubSync } = require("./hubSync");
const { createHostBackups } = require("./hostBackups");
const { createHubGameplay, firstServerRound } = require("./hubGameplay");
const { readHubBoundary, handoffRounds } = require("./hubBoundary");
const { completedRoundsAfter } = require("../client/src/game/matchJournal.ts");
const { matchStatistics } = require("../client/src/game/matchStatistics.ts");
const { mountAccounts, uuidPattern } = require("./accounts");
const { mountFriends, acceptedFriends, profileRoom } = require("./friends");
const { createMatchStore, mountMatchRoutes, matchId } = require("./matchStore");
const { backfillRewards, createRewardStore, mountRewardRoutes } = require("./rewards");
const { roundStartMs } = require("../shared/roundTiming.json");
const endThresholds = require("../shared/endThresholds.json");
const { ratingProtectionMs } = require("../shared/accountTiming.json");
const { createGuestSessions } = require("./guestSessions");
const { validTheme, resolveBotNames } = require("./botNames");
const { DEFAULT_BOT_DIFFICULTY } = require("../shared/botDifficulty.ts");
const {
  getAllHubs, createHub, joinHub, updateHubSettings, startHubGame, scheduleFirstRound, resolvePeerRelay, removePlayer,
  disconnectPlayer, resumeHub, completeHostResume, expireHostPause, finishHubGame, canRestartHubGame, restartHubGame,
  changeManualPause, finishManualResume,
  addHubBot, createHubBot, seatHubBot, removeHubGuest, interruptHub, relayLobbyMessage, resolveEncryptedRelay, findPlayerHub, getHub, getActiveMatchIds,
  undoJoiningSeat, hasRoomForFriend, removeSeat, watchLobbyTyping,
  guestNameInUse, expiredGuests, withPlayerName, applyRoundRating, nextHumanHost, promoteHost, privateHubMembers, returningPlayer, publishRoundVariants,
  findAccountHub, getPlayingAccounts, openRoundResults, readHubChat, relayLobbyTyping, toggleRoundOption, lockNextRound, cancelNextRound,
  canContinueAlone,
  listHubs, announceHubEvent, announceHubInvitation, drainHubEvents, getPublicHub, getBotDifficultyHistory, getLastRoundBots,
} = require("./hubManager");

const app = express();
const ratingRoundStarts = new WeakMap();
const ratingRoundNames = new WeakMap();
const unrankedRounds = new WeakMap();
let guestSessions;
const httpServer = http.createServer(app);
const buildRevision = process.env.RENDER_GIT_COMMIT || process.env.FICODUTCH_BUILD_REVISION;
const metrics = createMetrics({ revision: buildRevision });
const allowedOrigins = new Set((process.env.CLIENT_ORIGINS || process.env.RENDER_EXTERNAL_URL ||
  "http://localhost:5173,http://127.0.0.1:5173")
  .split(",").map((origin) => origin.trim()).filter(Boolean));
const acceptsOrigin = (origin) => !origin || allowedOrigins.has(origin);
const originPolicy = (origin, callback) => callback(null, acceptsOrigin(origin));
if (process.env.RENDER_EXTERNAL_URL) app.set("trust proxy", 1);
app.use(cors({ origin: originPolicy, credentials: true }));
app.use(express.json());

const io = new Server(httpServer, {
  cors: { origin: originPolicy, methods: ["GET", "POST"], credentials: true },
  allowRequest: (request, callback) => callback(null, acceptsOrigin(request.headers.origin)),
});
metrics?.attach(httpServer, io);
const hubSync = process.env.FICODUTCH_HUB_SYNC === "legacy" ? null : createHubSync(io);

app.get("/healthz", (_request, response) => response.json({ status: "online" }));
let matchStore;
let tournamentService;
const homeRoundTotals = createReadCache({ maxEntries: 1, ttlMs: 30_000 });
const tracksMatches = (hub) => !!matchStore && !!hub?.tracked;
let accountDatabase;
const closing = new Set();
const finishing = new WeakMap();
const recentCheckpoints = new WeakMap();
const hostBackups = createHostBackups();
const gameRosters = new WeakMap();
const hybridGameplay = process.env.FICODUTCH_SERVER_HUB_GAMEPLAY !== "0";
const hubGameplay = createHubGameplay({
  send: (socketId, hubId, packet) => io.to(socketId).emit("hub:engine-view", { hubId, packet }),
  exists: (hub) => getHub(hub.id) === hub,
  changed: onEngineChanged,
  failure: (_hub, error) => console.error("Moteur du Hub :", error.code ?? error.name),
});
// Requests are tied to the connected socket and never included in the public directory.
const privateRequests = new Map();
let admissionOrder = 0;
const processingAdmissions = new WeakSet();
const seatingFriends = new Set();
const seatOperations = new Map();
const friendInvitations = new Map();
const acceptingInvitations = new Set();
const refusedInvitations = new WeakMap();
const friendInvitationMs = 120_000;
const refusalMs = 30_000;
let playingAccounts = new Set();
let publishFriendPresence = () => {};
let invalidateRankings = () => {};
let invalidateFriendProfiles = () => {};

if (process.env.SERVE_CLIENT === "1") {
  const clientFiles = path.resolve(__dirname, "../client/dist");
  const assetDirectory = path.join(clientFiles, "assets");
  const audioDirectory = path.join(clientFiles, "audio");
  app.use(express.static(clientFiles, {
    setHeaders(response, file) {
      const directory = path.dirname(file);
      if (path.extname(file) === ".html") {
        response.setHeader("Cache-Control", "no-store");
      } else if (directory === assetDirectory && /-[\w-]{8}\.[a-z0-9]+$/i.test(path.basename(file))) {
        response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else if (directory === audioDirectory && path.extname(file) === ".mp3") {
        response.setHeader("Cache-Control", "public, max-age=3600");
      }
    },
  }));
  app.get(["/parties/:id", "/bilans/:id", "/joueurs/:id", "/joueurs", "/mes-parties", "/mes-stats", "/recompenses", "/compte", "/compte/inscription", "/didacticiel", "/didacticiel/:section"], (_request, response) =>
    response.set("Cache-Control", "no-store").sendFile(path.join(clientFiles, "index.html")));
}

app.get("/", (req, res) => {
  res.json({
    name: "NokNokDutch Server",
    status: "online",
    message: "Le serveur central fonctionne.",
  });
});

function broadcastHubEvents(hub) {
  const messages = drainHubEvents(hub);
  if (!messages.length) return;
  const sockets = hub.players.map(({ socketId }) => socketId).filter(Boolean);
  if (sockets.length) for (const message of messages) io.to(sockets).emit("hub:lobby-chat", message);
}

function broadcastHubs() {
  const previouslyPlaying = playingAccounts;
  playingAccounts = getPlayingAccounts();
  for (const id of previouslyPlaying) if (!playingAccounts.has(id)) void publishFriendPresence(id);
  for (const id of playingAccounts) if (!previouslyPlaying.has(id)) void publishFriendPresence(id);
  for (const [id, invite] of friendInvitations) {
    const hub = availableInvitationHub(invite);
    if (!hub || playingAccounts.has(invite.recipientId) ||
        hub.players.some(({ accountId }) => accountId === invite.recipientId)) closeInvitation(id);
  }
  for (const hub of listHubs()) {
    if (hub.gameStarted) rememberGameRoster(hub);
    if (hub.authoritative) hubGameplay.refresh(hub);
    broadcastHubEvents(hub);
  }
  const queues = new Map();
  for (const [socketId, entry] of privateRequests) {
    const hub = getHub(entry.hubId);
    if (hub && !hub.isPrivate) {
      entry.automatic = true;
      if (canProcessAdmission(hub, entry)) scheduleAutomaticAdmissions(hub);
      continue;
    }
    if (canRequestAdmission(hub)) {
      if (entry.waitingForSeat !== undefined) {
        delete entry.waitingForSeat;
        io.to(socketId).emit("hub:admission", { hubId: hub.id, status: "waiting" });
      }
      const queue = queues.get(hub.id) ?? [];
      queue.push(entry);
      queues.set(hub.id, queue);
    } else if (!hub || !entry.automatic) {
      privateRequests.delete(socketId);
      io.to(socketId).emit("hub:admission", { hubId: entry.hubId, status: "closed" });
    }
  }
  for (const [hubId, queue] of queues) queues.set(hubId, queue.sort((a, b) => b.order - a.order)
    .map(({ id, identity: { id: accountId, pseudo, initials, avatarStyle } }) => ({ id, accountId, pseudo, initials, avatarStyle })));
  if (hubSync) {
    hubSync.publish(queues);
    return;
  }
  const listings = getAllHubs();
  const now = Date.now();
  const recipients = [];
  for (const { view, connections } of privateHubMembers()) {
    const members = connections.map(({ socketId }) => socketId);
    if (!members.length) continue;
    const list = listings.map((item) => item.id === view.id ? { ...view, joinRequests: queues.get(view.id) } : item);
    recipients.push(...members);
    io.to(members).emit("hubs:update", list, now);
  }
  io.except(recipients).emit("hubs:update", listings, now);
}

function canRequestAdmission(hub) {
  return hub?.isPrivate && !hub.gameStarted && hasRoomForFriend(hub);
}

function announceAdmission(hub, { id, identity }, action) {
  announceHubEvent(hub, { id, pseudo: identity.pseudo }, action);
}

async function friendHostFor(hub, accountId) {
  const host = hub.players.find(({ isHost }) => isHost);
  if (!host || !accountId) return;
  const friends = await acceptedFriends(accountDatabase, host.accountId, [accountId]);
  if (friends.has(accountId)) return host.id;
}

async function filterPrivateRequests(hub, host) {
  const requests = [...privateRequests].filter(([, entry]) => entry.hubId === hub.id && !entry.automatic);
  if (!requests.length) return;
  const candidates = requests.map(([, entry]) => entry.identity.id).filter(Boolean);
  const friends = await acceptedFriends(accountDatabase, host.accountId, candidates);
  if (getHub(hub.id) !== hub || !hub.isPrivate || !hub.isFriendsOnly || host.id !== hub.hostId) return;
  for (const [socketId, entry] of requests) {
    const accountId = entry.identity.id;
    if (privateRequests.get(socketId) !== entry || friends.has(accountId) ||
        await canUseAdmissionInvite(pendingHubInvitation(hub, accountId), accountId)) continue;
    if (getHub(hub.id) !== hub || !hub.isPrivate || !hub.isFriendsOnly || host.id !== hub.hostId) return;
    if (privateRequests.get(socketId) !== entry) continue;
    privateRequests.delete(socketId);
    announceAdmission(hub, entry, "admission-cancelled");
    io.to(socketId).emit("hub:admission", { hubId: hub.id, status: "invalidated" });
  }
}

function sendPromotion(hub, socketId, snapshot, departedAt) {
  if (snapshot?.gameNumber === hub.gameNumber) {
    const stoppedAt = Math.min(departedAt, hub.manualPause?.startedAt ?? departedAt);
    io.to(socketId).emit("hub:promotion", { hubId: hub.id, gameNumber: hub.gameNumber,
      age: Math.max(0, stoppedAt - snapshot.at), keyId: snapshot.keyId, bytes: snapshot.bytes });
  }
}

async function departHost(socket, current, request, explicit) {
  const { hub, player } = current;
  const id = matchId(hub);
  if (hub.authoritative) {
    const successor = explicit && nextHumanHost(hub);
    if (successor) {
      if (!promoteHost(current, successor)) return false;
      completeHostResume(successor.socketId);
      if (tracksMatches(hub)) await matchStore.recordDeparture(id, player.id, "left").catch((error) => socketError(socket, error));
      socket.emit("hub:left");
      broadcastHubs();
      return true;
    }
    if (!explicit) {
      const { pauseUntil } = disconnectPlayer(socket.id);
      if (pauseUntil !== undefined) scheduleHostExpiry(hub.id, pauseUntil);
      broadcastHubs();
      return true;
    }
    const state = hubGameplay.get(hub)?.state;
    if (tracksMatches(hub) && state) {
      return !!await persistEnd(socket, { hubId: hub.id, gameNumber: hub.gameNumber,
        rounds: completedRoundsAfter(state.journal, hub.roundRating?.number ?? 0),
        report: matchStatistics(state.journal, "interrupted") }, "interrupted", undefined, true);
    } else {
      const sockets = interruptHub(socket.id, hub.id);
      if (!sockets) return false;
      io.to(sockets).emit("hub:ended", { hubId: hub.id, reason: "interrupted" });
      broadcastHubs();
    }
    hubGameplay.drop(hub);
    return true;
  }
  if (explicit) hostBackups.save(current, request?.backup);
  const snapshot = hostBackups.snapshot(hub);
  const eligible = (candidate) => hostBackups.canRecover(hub, candidate, snapshot);
  const successor = nextHumanHost(hub, eligible);
  if (successor) {
    const departedAt = hub.hostPause?.startedAt ?? Date.now();
    if (!promoteHost(current, successor, Date.now(), eligible)) return false;
    const pauseUntil = hub.hostPause.until;
    hostBackups.forget(hub, player.id);
    if (tracksMatches(hub)) await matchStore.recordDeparture(id, player.id, "left").catch((error) => socketError(socket, error));
    broadcastHubs();
    if (hub.hostId === successor.id && successor.socketId) {
      sendPromotion(hub, successor.socketId, snapshot, departedAt);
    }
    scheduleHostExpiry(hub.id, pauseUntil);
    return true;
  }
  if (nextHumanHost(hub)) {
    if (explicit) return false;
    const { pauseUntil } = disconnectPlayer(socket.id);
    broadcastHubs();
    if (pauseUntil !== undefined) scheduleHostExpiry(hub.id, pauseUntil);
    return true;
  }
  if (closing.has(hub.id)) return false;
  closing.add(hub.id);
  try {
    if (tracksMatches(hub)) {
      if (explicit && request?.rounds?.length) await persistRatings(hub, request.rounds);
      const report = explicit && request?.report && rankedReport(hub, request.report);
      const lastRoundBots = getLastRoundBots(hub, hub.roundRating?.number);
      const saved = report && await matchStore.finish(id, "interrupted", report, Date.now(), request.table, getBotDifficultyHistory(hub), lastRoundBots);
      if (!saved) await matchStore.finish(id, "interrupted", undefined, Date.now(), undefined, getBotDifficultyHistory(hub), lastRoundBots);
    }
    const sockets = interruptHub(socket.id, hub.id);
    if (!sockets) return false;
    io.to(sockets).emit("hub:ended", { hubId: hub.id, reason: "interrupted",
      ...(tracksMatches(hub) && { matchId: id, tableSummary: true }) });
    broadcastHubs();
    return true;
  } finally {
    closing.delete(hub.id);
  }
}

function scheduleHostExpiry(hubId, pauseUntil) {
  setTimeout(() => {
    const hub = getHub(hubId);
    if (!hub || hub.hostPause?.until !== pauseUntil) return;
    if (!tracksMatches(hub)) {
      if (expireHostPause(hubId, pauseUntil)) broadcastHubs();
      return;
    }
    const close = async () => {
      if (getHub(hubId) !== hub || hub.hostPause?.until !== pauseUntil) return;
      await matchStore.finish(matchId(hub), "interrupted", undefined, Date.now(), undefined,
        getBotDifficultyHistory(hub), getLastRoundBots(hub, hub.roundRating?.number));
      const sockets = hub.players.map(({ socketId }) => socketId).filter(Boolean);
      if (expireHostPause(hubId, pauseUntil)) {
        io.to(sockets).emit("hub:ended", { hubId, reason: "interrupted", matchId: matchId(hub), tableSummary: true });
        broadcastHubs();
      }
    };
    const retry = () => close().catch((error) => {
      console.error("Bilan d’interruption en attente :", error.code);
      setTimeout(retry, 5_000).unref();
    });
    void retry();
  }, Math.max(0, pauseUntil - Date.now()) + 1).unref();
}

function checkClientBuild(socket, notify = true) {
  if (!buildRevision || socket.handshake.auth?.buildRevision === buildRevision) return true;
  if (notify) socket.emit("hub:error", `Une version plus récente de NokNokDutch est en ligne (${buildRevision.slice(0, 7)}). Recharge la page sur les deux appareils.`);
  return false;
}

function accountIdentity(socket) {
  const session = socket.data.session;
  return session && session.expiresAt > Date.now()
    ? { id: session.account.id, pseudo: session.account.name, avatarStyle: session.account.avatarStyle,
      ratingAt: session.account.registeredAt == null
        ? undefined : session.account.registeredAt + ratingProtectionMs } : null;
}

function presenceSockets(id) {
  return [...io.sockets.adapter.rooms.get(profileRoom(id)) ?? []].filter((socketId) => {
    const peer = io.sockets.sockets.get(socketId);
    return peer?.data.presencePublished && accountIdentity(peer)?.id === id;
  });
}

function countOnlinePlayers() {
  const now = Date.now();
  const players = new Set();
  for (const { data: { session, guest, presencePublished } } of io.sockets.sockets.values()) {
    if (!presencePublished) continue;
    if (session?.expiresAt > now) players.add(session.account.id);
    else if (guest?.expiresAt > now) players.add(guest.id);
  }
  return players.size;
}

function startRatingRound(hub, number) {
  const starts = ratingRoundStarts.get(hub);
  if (!starts || starts.has(number)) return;
  starts.set(number, Date.now());
  if (hub.isUnranked) unrankedRounds.get(hub)?.add(number);
}

function startRatingGame(hub) {
  ratingRoundStarts.set(hub, new Map());
  ratingRoundNames.set(hub, new Map());
  unrankedRounds.set(hub, new Set());
  startRatingRound(hub, 1);
  gameRosters.set(hub, new Map());
  rememberGameRoster(hub, true);
}

function rememberGameRoster(hub, starting = false) {
  const seats = gameRosters.get(hub);
  if (!seats) return;
  for (const { id, pseudo, accountId, isBot, waitingForBot, zeroScoreRound } of hub.players) {
    if (waitingForBot) continue;
    const previous = seats.get(id);
    seats.set(id, { id, pseudo, accountId, isBot, zeroScoreRound: zeroScoreRound ?? previous?.zeroScoreRound,
      starting: previous?.starting ?? starting });
  }
}

function wantsServerEngine(hub) {
  return hybridGameplay && hub.players.filter(({ isBot, waitingForBot }) => !isBot && !waitingForBot).length >= 2;
}

async function startSoloRound(socket, { hub, player }, request) {
  if (!canContinueAlone(hub, player) || closing.has(hub.id) || !lockNextRound(socket.id, request, true)) return null;
  closing.add(hub.id);
  try {
    const bot = createHubBot(hub, !!accountDatabase);
    bot.zeroScoreRound = hub.startingRound;
    resolveBotNames({ ...hub, players: [player, bot] });
    if (tracksMatches(hub)) await matchStore.addSeat(matchId(hub), bot);
    if (getHub(hub.id) !== hub) return null;
    seatHubBot(hub, bot);
    // Keep the current score track when continuing alone.
    hub.nextOptions = { ...hub.nextOptions, isUnranked: !!hub.isUnranked, botDifficulty: DEFAULT_BOT_DIFFICULTY };
    if (hub.authoritative) hubGameplay.startNext(hub, request.roundNumber);
    return { isUnranked: !!hub.isUnranked };
  } catch (error) {
    delete hub.startingRound;
    throw error;
  } finally {
    closing.delete(hub.id);
    broadcastHubs();
  }
}

function announceRoundResult(hub, hostSocketId, roundNumber) {
  if (!openRoundResults(hostSocketId, { hubId: hub.id, gameNumber: hub.gameNumber, roundNumber })) return;
  ratingRoundNames.get(hub)?.set(roundNumber, Object.fromEntries(hub.players.map(({ id, pseudo }) => [id, pseudo])));
  if (hub.players.some(({ waitingForBot }) => waitingForBot)) {
    void withHubSeats(hub, () => replaceWaitingBots(hub)).catch((error) =>
      console.error("Placement de joueur :", error.code ?? error.name));
  } else broadcastHubs();
}

function onEngineChanged(hub, previous, state) {
  const hostSocketId = hub.players.find(({ isHost }) => isHost)?.socketId;
  if (state.roundNumber !== previous.roundNumber) {
    if (publishRoundVariants(hostSocketId, { hubId: hub.id, gameNumber: hub.gameNumber,
      roundNumber: state.roundNumber, variants: state.variants })) startRatingRound(hub, state.roundNumber);
    broadcastHubs();
  } else if (previous.startingNextRound && !state.startingNextRound && cancelNextRound(hostSocketId, {
    hubId: hub.id, gameNumber: hub.gameNumber, roundNumber: state.roundNumber,
  })) {
    broadcastHubs();
  }
  if (state.phase !== "results" || previous.phase === "results") return;
  announceRoundResult(hub, hostSocketId, state.roundNumber);
  const finished = state.result.gameWinnerIds.length > 0;
  const saved = (async () => {
    const rounds = completedRoundsAfter(state.journal, hub.roundRating?.number ?? 0);
    if (tracksMatches(hub)) {
      if (finished) {
        await persistEnd(io.sockets.sockets.get(hostSocketId), { hubId: hub.id, gameNumber: hub.gameNumber, rounds,
          report: matchStatistics(state.journal, "finished") }, "finished", undefined, true);
      } else if (rounds.length) {
        await persistRatings(hub, rounds);
      }
    } else if (finished) finishHubGame(hostSocketId, hub.gameNumber);
    if (finished) broadcastHubs();
  })().catch((error) => console.error("Résultat du moteur du Hub :", error.code ?? error.name));
  if (finished) rememberFinishing(hub, saved);
}

function rememberFinishing(hub, saved) {
  if (!hub || finishing.has(hub)) return;
  finishing.set(hub, saved);
  void saved.then(() => finishing.delete(hub));
}

function rankedReport(hub, report, through = ratingRoundStarts.get(hub)?.size ?? 0) {
  const excluded = unrankedRounds.get(hub);
  const ranked = through - [...(excluded ?? [])].filter((number) => number <= through).length;
  if (!excluded?.size) return report.rounds <= ranked ? report : null;
  const currentRound = ratingRoundStarts.get(hub).size;
  if (currentRound === excluded.size) return { rounds: 0, players: [], awards: {}, includesUnranked: true };
  const unfinished = report.unfinished?.gameRound ?? report.unfinished?.round;
  if (!(report.rounds <= ranked) || (unfinished !== undefined && (unfinished !== currentRound || excluded.has(unfinished)))) return null;
  return { ...report, includesUnranked: true };
}

const reportConnections = new Set(["host", "direct", "relay", "unavailable"]);
const reportPowers = new Set([null, "look-own", "look-other", "blind-swap", "look-and-swap", "give-card"]);

function readCardBlockReport(hub, request) {
  const { round, turn, clockVersion, activePlayerId, hasDrawn, power, remainingMs, discardReference,
    handVersion, canPlay, canReact, reactionSpent, blockedCards, connection } = request ?? {};
  const active = hub.players.find(({ id }) => id === activePlayerId);
  if (!active || ![round, turn].every((value) => Number.isSafeInteger(value) && value > 0) ||
      ![clockVersion, remainingMs, discardReference, handVersion, blockedCards].every((value) =>
        Number.isSafeInteger(value) && value >= 0) || remainingMs > 60_000 || blockedCards > 54 ||
      ![hasDrawn, canPlay, canReact].every((value) => typeof value === "boolean") ||
      !reportConnections.has(connection) || !reportPowers.has(power)) return null;
  return { round, turn, clockVersion, activePlayerId: active.id, activePlayerIsBot: !!active.isBot, hasDrawn,
    power, remainingMs, discardReference, handVersion, canPlay, canReact,
    ...(typeof reactionSpent === "boolean" && { reactionSpent }), blockedCards, connection };
}

function invitationSockets(id) {
  const member = findAccountHub(id)?.player;
  const connections = presenceSockets(id);
  if (member?.connected && connections.includes(member.socketId)) return [member.socketId];
  return connections;
}

function notifyRewards(id, update) {
  for (const socketId of io.sockets.adapter.rooms.get(profileRoom(id)) ?? []) {
    const peer = io.sockets.sockets.get(socketId);
    if (peer && accountIdentity(peer)?.id === id) peer.emit("rewards:updated", update);
  }
}

function notifyRewardBatch({ updated, unlocked }) {
  for (const id of updated) {
    const badges = unlocked.flatMap(({ accountId, ...badge }) => accountId === id ? [badge] : []);
    notifyRewards(id, { unlocked: badges });
  }
}

function availableInvitationHub(invite) {
  const hub = getHub(invite.hubId);
  return hub && hasRoomForFriend(hub) ? hub : null;
}

function withHubSeats(hub, work) {
  const previous = seatOperations.get(hub.id) ?? Promise.resolve();
  const task = previous.catch(() => {}).then(async () => {
    if (getHub(hub.id) !== hub || closing.has(hub.id)) return;
    seatingFriends.add(hub.id);
    hub.seatingFriends = true;
    try {
      return await work();
    } finally {
      seatingFriends.delete(hub.id);
      delete hub.seatingFriends;
      broadcastHubs();
    }
  });
  seatOperations.set(hub.id, task);
  return task.finally(() => {
    if (seatOperations.get(hub.id) === task) seatOperations.delete(hub.id);
  });
}

function admissionAccess(hub) {
  return hub.isFriendsOnly ? hub.hostId : "";
}

function canProcessAdmission(hub, entry) {
  return !hub.isPrivate && !hub.restartAt && !closing.has(hub.id) &&
    (entry.waitingForSeat !== admissionAccess(hub) || hasRoomForFriend(hub));
}

function scheduleAutomaticAdmissions(hub) {
  if (processingAdmissions.has(hub)) return;
  processingAdmissions.add(hub);
  void withHubSeats(hub, () => processAutomaticAdmissions(hub)).then(() => {
    processingAdmissions.delete(hub);
    if (getHub(hub.id) === hub && [...privateRequests.values()].some((entry) =>
      entry.hubId === hub.id && canProcessAdmission(hub, entry))) scheduleAutomaticAdmissions(hub);
  }, (error) => {
    processingAdmissions.delete(hub);
    console.error("Admission automatique différée :", error.code ?? error.name);
  });
}

function readAdmissionApplicant(applicant, entry) {
  if (!applicant?.connected || applicant.data.offlineMode || findPlayerHub(applicant.id)) return;
  const { identity } = entry;
  const account = accountIdentity(applicant);
  if (identity.id) return account?.id === identity.id && !findAccountHub(identity.id) ? account : undefined;
  const guest = applicant.data.guest;
  if (!account && guest?.id === identity.guestId && guest?.expiresAt > Date.now() && !guestNameInUse(identity.pseudo)) return identity;
}

function pendingHubInvitation(hub, accountId) {
  return accountId && [...friendInvitations].find(([, invite]) =>
    invite.hubId === hub.id && invite.recipientId === accountId && invite.endsAt > Date.now());
}

async function canUseAdmissionInvite(invitation, accountId) {
  if (!invitation) return false;
  const [id, invite] = invitation;
  const friends = await acceptedFriends(accountDatabase, invite.senderAccountId, [accountId]);
  return friends.has(accountId) && friendInvitations.get(id) === invite && invite.endsAt > Date.now();
}

async function processAutomaticAdmissions(hub) {
  if (hub.isPrivate || hub.restartAt) return;
  const access = admissionAccess(hub);
  const requests = [...privateRequests].filter(([, entry]) => entry.hubId === hub.id).sort(([, a], [, b]) => a.order - b.order);
  const host = hub.players.find(({ isHost }) => isHost);
  const friends = access && await acceptedFriends(accountDatabase, host?.accountId,
    requests.map(([, entry]) => entry.identity.id).filter(Boolean));
  const canContinue = () => getHub(hub.id) === hub && !closing.has(hub.id) && !hub.isPrivate && !hub.restartAt && admissionAccess(hub) === access;
  let blockedByCapacity = false;
  for (const [socketId, entry] of requests) {
    if (!canContinue()) return;
    if (privateRequests.get(socketId) !== entry) continue;
    const applicant = io.sockets.sockets.get(socketId);
    const accountId = entry.identity.id;
    const invitation = pendingHubInvitation(hub, accountId);
    const hostFriend = !access || friends.has(accountId);
    const match = tracksMatches(hub) && hub.gameStarted && !hub.gameFinished ? matchId(hub) : undefined;
    const unavailable = !readAdmissionApplicant(applicant, entry) ||
      (accountId ? match && await matchStore.hasSeat(match, accountId) : await matchStore?.nameReserved(entry.identity.pseudo));
    const invited = !hostFriend && !unavailable && await canUseAdmissionInvite(invitation, accountId);
    if (!canContinue()) return;
    if (privateRequests.get(socketId) !== entry) continue;
    const identity = readAdmissionApplicant(applicant, entry);
    if (unavailable || !identity || (!hostFriend && !invited)) {
      privateRequests.delete(socketId);
      applicant?.emit("hub:admission", { hubId: hub.id, status: "invalidated" });
      continue;
    }
    if (blockedByCapacity || !hasRoomForFriend(hub)) {
      blockedByCapacity = true;
      if (entry.waitingForSeat === undefined) applicant.emit("hub:admission", { hubId: hub.id, status: "capacity" });
      entry.waitingForSeat = access;
      continue;
    }
    if (await seatFriend(applicant, hub, identity, entry.rating, access || undefined, true)) {
      if (invitation) closeAcceptedInvitations(accountId, hub.id);
    } else if (privateRequests.get(socketId) === entry) {
      privateRequests.delete(socketId);
      applicant.emit("hub:admission", { hubId: hub.id, status: "invalidated" });
    }
  }
}

async function seatFriend(socket, hub, identity, rating, friendHostId, approved = false) {
  if (socket.data.offlineMode) return false;
  const result = joinHub(hub.id, socket.id, identity.pseudo, identity.id, identity.avatarStyle,
    rating, approved, undefined, friendHostId, true, identity);
  if (!result) return false;
  const { replacedBot, botIndex, session } = result;
  const player = findPlayerHub(socket.id).player;
  try {
    if (tracksMatches(hub) && hub.gameStarted && !hub.gameFinished) {
      if (replacedBot) await matchStore.replaceBotSeat(matchId(hub), player, replacedBot.id);
      else await matchStore.addSeat(matchId(hub), player);
    }
  } catch (error) {
    undoJoiningSeat(hub, player.id, replacedBot, botIndex);
    throw error;
  }
  privateRequests.delete(socket.id);
  if (getHub(hub.id) !== hub || !hub.players.includes(player)) return false;
  announceHubEvent(hub, player, "joined");
  socket.emit("hub:joined", { hub: getPublicHub(hub), session }, Date.now());
  return true;
}

async function replaceWaitingBots(hub) {
  if ((!hub.gameFinished && hub.resultsRound === undefined) || hub.startingRound !== undefined) return;
  for (const player of hub.players.filter(({ waitingForBot }) => waitingForBot)) {
    if (!hub.players.includes(player)) continue;
    const bot = hub.players.length > hub.maxPlayers ? hub.players.find(({ isBot }) => isBot) : undefined;
    if (bot && tracksMatches(hub) && !hub.gameFinished) await matchStore.replaceBotSeat(matchId(hub), player, bot.id);
    if (getHub(hub.id) !== hub) return;
    if (bot) {
      const index = hub.players.indexOf(bot);
      if (index >= 0) hub.players.splice(index, 1);
    }
    delete player.waitingForBot;
  }
}

function publishInvitationState(invite, state, until) {
  const members = getHub(invite.hubId)?.players ?? [];
  const accounts = new Set([invite.senderAccountId, ...members.map(({ accountId }) => accountId)].filter(Boolean));
  io.to([...accounts].map(profileRoom)).emit("hub:outgoing-invitation", {
    hubId: invite.hubId, friendId: invite.recipientId, state, ...(until && { until }),
  });
}

function closeInvitation(id, outcome = "cancelled") {
  const invite = friendInvitations.get(id);
  if (!invite) return;
  friendInvitations.delete(id);
  clearTimeout(invite.expiry);
  io.to(profileRoom(invite.recipientId)).emit("hub:friend-invitation-closed", id);
  const hub = getHub(invite.hubId);
  if (outcome === "refused" && hub) {
    let cooldowns = refusedInvitations.get(hub);
    if (!cooldowns) refusedInvitations.set(hub, cooldowns = new Map());
    const now = Date.now();
    const until = now + refusalMs;
    for (const [recipient, refusal] of cooldowns) if (refusal.until <= now) cooldowns.delete(recipient);
    cooldowns.set(invite.recipientId, { until });
    publishInvitationState(invite, "refused", until);
  } else publishInvitationState(invite, "available");
  if (hub && outcome !== "accepted") {
    announceHubInvitation(hub, invite, outcome);
    broadcastHubEvents(hub);
    if (!hub.isPrivate && hub.isFriendsOnly) {
      const request = [...privateRequests.values()].find((entry) => entry.hubId === hub.id && entry.identity.id === invite.recipientId);
      if (request) {
        delete request.waitingForSeat;
        if (canProcessAdmission(hub, request)) scheduleAutomaticAdmissions(hub);
      }
    }
  }
}

function closeAcceptedInvitations(accountId, hubId) {
  for (const [id, invite] of friendInvitations) if (invite.recipientId === accountId) {
    closeInvitation(id, invite.hubId === hubId ? "accepted" : "cancelled");
  }
}

function readOutgoingInvitations(hub) {
  const sent = [...friendInvitations.values()].filter((invite) => invite.hubId === hub.id);
  const refused = [...(refusedInvitations.get(hub) ?? [])].filter(([, refusal]) => refusal.until > Date.now());
  return [...sent.map(({ recipientId: friendId }) => ({ friendId, state: "sent" })),
    ...refused.map(([friendId, { until }]) => ({ friendId, state: "refused", until }))];
}

async function inviteFriends(socket, { ids, hubId } = {}) {
  const sender = accountIdentity(socket);
  if (!sender) return { error: "Connecte-toi pour inviter tes amis." };
  if (typeof hubId !== "string" || !hubId) return { error: "Crée un Hub avant d’inviter tes amis." };
  if (!Array.isArray(ids) || !ids.length ||
      ids.some((id) => typeof id !== "string" || !uuidPattern.test(id) || id === sender.id) ||
      new Set(ids).size !== ids.length) return { error: "Sélectionne les amis à inviter." };
  const current = findPlayerHub(socket.id);
  const hub = current?.hub;
  const unavailable = { error: "Les invitations sont indisponibles pour ce Hub." };
  if (socket.data.offlineMode || !current || current.player.isBot || (!current.player.isHost && !hub.gameStarted) || hub.id !== hubId || current.player.accountId !== sender.id ||
      closing.has(hubId) || !hasRoomForFriend(hub)) {
    return unavailable;
  }

  const friends = await acceptedFriends(accountDatabase, sender.id, ids);
  if (!socket.connected || (!current.player.isHost && !hub.gameStarted) || accountIdentity(socket)?.id !== sender.id || findPlayerHub(socket.id) !== current ||
      closing.has(hub.id) || !hasRoomForFriend(hub)) return unavailable;
  const playing = getPlayingAccounts();
  const alreadyInvited = new Set([...friendInvitations.values()].filter((invite) => invite.hubId === hub.id).map(({ recipientId }) => recipientId));
  const recipients = [...friends].flatMap((recipientId) => {
    if (playing.has(recipientId) || alreadyInvited.has(recipientId) ||
        (refusedInvitations.get(hub)?.get(recipientId)?.until ?? 0) > Date.now() ||
        hub.players.some(({ accountId }) => accountId === recipientId)) return [];
    const sockets = invitationSockets(recipientId);
    return sockets.length ? [{ recipientId, sockets }] : [];
  });
  if (!recipients.length) return { error: "Aucun de tes amis sélectionnés n’est disponible." };
  const senderName = hub.gameStarted && hub.isAnonymous ? "Un ami" : sender.pseudo;
  for (const { recipientId, sockets } of recipients) {
    const id = randomUUID();
    const endsAt = Date.now() + friendInvitationMs;
    const expiry = setTimeout(() => closeInvitation(id), friendInvitationMs).unref();
    const recipientName = io.sockets.sockets.get(sockets[0])?.data.session?.account.name ?? "un ami";
    const invite = { hubId: hub.id, senderAccountId: sender.id, senderPlayerId: current.player.id, senderName, recipientId, recipientName, endsAt, expiry };
    friendInvitations.set(id, invite);
    io.to(sockets).emit("hub:friend-invitation", { id, hostName: senderName });
    publishInvitationState(invite, "sent");
    announceHubInvitation(hub, invite, "sent");
  }
  broadcastHubs();
  return {};
}

async function decideFriendInvitation(socket, request) {
  const identity = accountIdentity(socket);
  const id = request?.id;
  const invite = friendInvitations.get(id);
  const unavailable = { error: "Cette invitation n’est plus disponible.", invalidated: true };
  if (!socket.data.presencePublished || !identity || !invite || invite.recipientId !== identity.id || typeof request.accept !== "boolean") return unavailable;
  if (request.accept && tournamentService?.isAllowed(identity) && await tournamentService.store.hasActive(identity.id)) {
    return { error: "Termine ta manche de tournoi avant de rejoindre le Hub." };
  }
  const hub = availableInvitationHub(invite);
  if (!hub || getPlayingAccounts().has(identity.id)) {
    closeInvitation(id);
    return unavailable;
  }
  if (!request.accept) {
    closeInvitation(id, "refused");
    return {};
  }
  const checkedMatch = tracksMatches(hub) && hub.gameStarted && !hub.gameFinished ? matchId(hub) : null;
  const [friends, rating, alreadyPlayed] = await Promise.all([
    acceptedFriends(accountDatabase, invite.senderAccountId, [identity.id]), matchStore?.getRating(identity.id),
    checkedMatch ? matchStore.hasSeat(checkedMatch, identity.id) : false,
  ]);
  const result = await withHubSeats(hub, async () => {
    if (!socket.connected || accountIdentity(socket)?.id !== identity.id || friendInvitations.get(id) !== invite ||
        !availableInvitationHub(invite) || acceptingInvitations.has(identity.id)) return unavailable;
    const activeMatch = tracksMatches(hub) && hub.gameStarted && !hub.gameFinished ? matchId(hub) : null;
    const foundSeat = activeMatch === checkedMatch ? alreadyPlayed : activeMatch && await matchStore.hasSeat(activeMatch, identity.id);
    if (!socket.connected || !socket.data.presencePublished || friendInvitations.get(id) !== invite || !availableInvitationHub(invite)) return unavailable;
    const existing = findAccountHub(identity.id);
    if (foundSeat || !friends.has(identity.id) || (existing?.hub.gameStarted && !existing.hub.gameFinished) ||
        (existing?.player.connected && existing.player.socketId !== socket.id) ||
        hub.players.some(({ accountId }) => accountId === identity.id)) {
      closeInvitation(id);
      return unavailable;
    }
    const current = findPlayerHub(socket.id);
    if ((current?.hub.gameStarted && !current.hub.gameFinished) || acceptingInvitations.has(identity.id)) return unavailable;
    acceptingInvitations.add(identity.id);
    try {
      if (current) removePlayer(socket.id);
      if (!await seatFriend(socket, hub, identity, rating, hub.hostId, true)) {
        closeInvitation(id);
        return unavailable;
      }
      closeAcceptedInvitations(identity.id, hub.id);
      return {};
    } finally {
      acceptingInvitations.delete(identity.id);
    }
  });
  return result ?? unavailable;
}

async function admit(socket, data, action) {
  const identity = accountIdentity(socket);
  if (identity) return action(identity);
  const returning = typeof data?.hubId === "string" && typeof data.returnToken === "string"
    ? returningPlayer(getHub(data.hubId), {}, data.returnToken) : null;
  const guest = await guestSessions.lookup(data?.guestToken);
  if (!guest && !returning) return socket.emit("hub:error", "Ta session invité a expiré. Réessaie pour recevoir une nouvelle identité.");
  if (guest) socket.data.guest = guest;
  const pseudo = returning?.pseudo ?? guest.name;
  await withPlayerName(pseudo, () => {
    if (socket.connected) return action({ pseudo, initials: returning?.initials ?? guest?.initials,
      guestId: guest?.id, guestExpiresAt: returning?.guestExpiresAt ?? guest?.expiresAt });
  });
}

function socketError(socket, error, acknowledge) {
  console.error("Opération FicoDutch non terminée :", error.code ?? error.name);
  if (typeof acknowledge === "function") acknowledge(false);
  socket.emit("hub:error", "Le serveur n’a pas pu enregistrer cette action. Réessaie dans un instant.");
}

async function persistEnd(socket, request, status, acknowledge, generatedByServer = false) {
  if (!socket) return;
  const found = findPlayerHub(socket.id);
  const hub = found?.hub;
  if (!found?.player.isHost || !hub.gameStarted || hub.id !== request?.hubId ||
      hub.gameNumber !== request.gameNumber || !request.report || closing.has(hub.id) ||
      !!hub.authoritative !== generatedByServer) {
    if (typeof acknowledge === "function") acknowledge(false);
    return;
  }
  closing.add(hub.id);
  try {
    const id = matchId(hub);
    const through = request.rounds?.length ? await persistRatings(hub, request.rounds, generatedByServer ? "server" : hybridGameplay ? "local" : undefined)
      : hub.roundRating?.number ?? 0;
    const report = through === null ? null : rankedReport(hub, request.report, through);
    if (!report) {
      if (typeof acknowledge === "function") acknowledge(false);
      return;
    }
    const archiveStatus = hub.isUnranked ? "interrupted" : status;
    if (!await matchStore.finish(id, archiveStatus, report, Date.now(), request.table,
      getBotDifficultyHistory(hub), getLastRoundBots(hub, through))) {
      if (typeof acknowledge === "function") acknowledge(false);
      return;
    }
    if (status === "finished") {
      hub.gameFinished = true;
    } else {
      const sockets = interruptHub(socket.id, hub.id);
      if (generatedByServer) hubGameplay.drop(hub);
      if (sockets) io.to(sockets).emit("hub:ended", { hubId: hub.id, reason: "interrupted", matchId: id, tableSummary: true });
    }
    if (typeof acknowledge === "function") acknowledge(true);
    broadcastHubs();
    return true;
  } finally {
    closing.delete(hub.id);
    if (status === "finished" && getHub(hub.id) === hub && hub.players.some(({ waitingForBot }) => waitingForBot)) {
      void withHubSeats(hub, () => replaceWaitingBots(hub)).catch((error) => socketError(socket, error));
    }
  }
}

async function persistRatings(hub, rounds, source = hub.authoritative ? "server" : undefined) {
  const gameNumber = hub.gameNumber;
  const saved = await matchStore.recordRounds(matchId(hub), rounds, Date.now(), ratingRoundStarts.get(hub),
    ratingRoundNames.get(hub), unrankedRounds.get(hub), source);
  if (!saved) return null;
  notifyRewardBatch(saved.rewards);
  if (saved.results.length) invalidateRankings();
  if (hub.gameNumber === gameNumber && saved.results.length &&
      saved.through > (hub.roundRating?.number ?? 0)) {
    for (const { number, changes } of saved.results) {
      applyRoundRating(hub, number, changes);
    }
    broadcastHubs();
  }
  return saved.through;
}

io.on("connection", (socket) => {
  const onEvent = metrics ? metrics.on(socket) : socket.on.bind(socket);
  socket.data.guest = guestSessions.read(socket.handshake.auth?.guestToken);
  console.log("Connexion établie :", socket.id);
  if (!hubSync) socket.emit("hubs:update", getAllHubs(), Date.now());

  onEvent("hubs:watch", (enabled) => hubSync?.watch(socket, enabled));
  onEvent("hub:preview-watch", (id) => hubSync?.watchPreview(socket, id));
  onEvent("home:activity", (guestToken, acknowledge) => {
    if (typeof acknowledge !== "function") return;
    if (guestToken) socket.data.guest = guestSessions.read(guestToken);
    const totals = homeRoundTotals.get("home", () => matchStore?.getRoundTotals() ?? { rounds24h: 0, roundsTotal: 0 });
    const extra = tournamentService?.isAllowed(accountIdentity(socket)) ? tournamentService.totals() : undefined;
    void Promise.all([totals, extra]).then(([rounds, tournament]) => acknowledge({ onlinePlayers: countOnlinePlayers(),
      rounds24h: rounds.rounds24h + (tournament?.rounds24h ?? 0), roundsTotal: rounds.roundsTotal + (tournament?.roundsTotal ?? 0) }), (error) => {
      console.error("Statistiques de l’accueil indisponibles :", error.code ?? error.name);
      acknowledge(null);
    });
  });

  const friendId = accountIdentity(socket)?.id;
  function publishOnline() {
    if (!socket.connected || socket.data.offlineMode || socket.data.presencePublished) return;
    const wasOnline = friendId && presenceSockets(friendId).length > 0;
    socket.data.presencePublished = true;
    if (!friendId) return;
    if (!wasOnline) void publishFriendPresence(friendId, true);
    if (!getPlayingAccounts().has(friendId) && invitationSockets(friendId).includes(socket.id)) {
      for (const [id, invite] of friendInvitations) {
        if (invite.recipientId === friendId && availableInvitationHub(invite)) {
          socket.emit("hub:friend-invitation", { id, hostName: invite.senderName });
        }
      }
    }
  }

  const presenceTimer = setTimeout(publishOnline, 3_000).unref();
  onEvent("presence:set-offline", (enabled, acknowledge) => {
    if (typeof acknowledge !== "function") return;
    if (typeof enabled !== "boolean" || findPlayerHub(socket.id)) return acknowledge(false);
    if (enabled === !!socket.data.offlineMode) return acknowledge(true);
    clearTimeout(presenceTimer);
    socket.data.offlineMode = enabled;
    if (enabled) {
      const wasPublished = socket.data.presencePublished;
      socket.data.presencePublished = false;
      const hadRequest = privateRequests.delete(socket.id);
      if (friendId && !presenceSockets(friendId).length) {
        if (wasPublished) void publishFriendPresence(friendId);
        for (const [id, invite] of friendInvitations) {
          if (invite.recipientId === friendId) closeInvitation(id);
        }
      }
      if (hadRequest) broadcastHubs();
    } else publishOnline();
    acknowledge(true);
  });

  onEvent("hub:invite-friends", (request, acknowledge) => {
    if (typeof acknowledge !== "function") return;
    if (!checkClientBuild(socket, false)) return acknowledge({ error: "Recharge la page avant d’inviter tes amis." });
    void inviteFriends(socket, request ?? {}).then(acknowledge, (error) => {
      console.error("Invitation au Hub indisponible :", error.code ?? error.name);
      acknowledge({ error: "Impossible d’envoyer les invitations." });
    });
  });

  onEvent("hub:friend-invitation-decision", (request, acknowledge) => {
    if (typeof acknowledge !== "function") return;
    if (!checkClientBuild(socket)) return acknowledge({ error: "Recharge la page pour rejoindre le Hub." });
    void decideFriendInvitation(socket, request).then(acknowledge, (error) => {
      socketError(socket, error);
      acknowledge({ error: "Impossible de rejoindre le Hub." });
    });
  });

  onEvent("hub:outgoing-invitations", (hubId, acknowledge) => {
    const member = findPlayerHub(socket.id);
    if (typeof acknowledge === "function") acknowledge(member && !member.player.isBot && (member.player.isHost || member.hub.gameStarted) && member.hub.id === hubId &&
      member.player.accountId && accountIdentity(socket)?.id === member.player.accountId
      ? readOutgoingInvitations(member.hub) : []);
  });

  onEvent("hub:peer-signal", (request) => {
    const relay = resolvePeerRelay(socket.id, request);
    if (relay) io.to(relay.socketId).emit("hub:peer-signal", relay.signal);
  });

  onEvent("hub:peer-relay", (request) => {
    const relay = resolveEncryptedRelay(socket.id, request);
    if (relay) io.to(relay.socketId).emit("hub:peer-relay", relay.signal);
  });

  onEvent("hub:lobby-chat", (request, acknowledge) => {
    const result = relayLobbyMessage(socket.id, request);
    if (result.status === "ok") io.to(result.socketIds).emit("hub:lobby-chat", result.message);
    if (typeof acknowledge === "function") acknowledge(result.status);
  });

  onEvent("hub:chat-history", (request, acknowledge) => {
    if (typeof acknowledge === "function") acknowledge(readHubChat(socket.id, request));
  });

  onEvent("hub:chat-watch", (request) => watchLobbyTyping(socket.id, request));

  onEvent("hub:chat-typing", (request) => {
    const result = relayLobbyTyping(socket.id, request);
    if (result?.socketIds.length) io.to(result.socketIds).emit("hub:chat-typing", result.signal);
  });

  onEvent("network:latency", (acknowledge) => {
    if (typeof acknowledge === "function") acknowledge();
  });

  const { manualDiagnosticsAccountId } = require("../shared/manualDiagnostics.ts");
  let latestCardBlockReport = -Infinity;
  onEvent("hub:card-blocked", (request, acknowledge) => {
    if (typeof acknowledge !== "function") return;
    const now = Date.now();
    const current = findPlayerHub(socket.id);
    if (!current || current.hub.id !== request?.hubId || !current.hub.gameStarted || current.hub.gameFinished ||
        now - latestCardBlockReport < 3_000) return acknowledge(false);
    const { hub, player } = current;
    if (accountIdentity(socket)?.id !== manualDiagnosticsAccountId || player.accountId !== manualDiagnosticsAccountId) return acknowledge(false);
    const observed = readCardBlockReport(hub, request);
    if (!observed) return acknowledge(false);

    latestCardBlockReport = now;
    console.info("[game:card-blocked]", JSON.stringify({
      at: new Date(now).toISOString(), revision: buildRevision, hubId: hub.id, gameNumber: hub.gameNumber,
      playerId: player.id, hostClockVersion: hub.clockVersion, observed,
    }));
    acknowledge(true);
  });

  onEvent("hub:create", (data) => {
    if (socket.data.offlineMode || !checkClientBuild(socket)) return;
    void admit(socket, data, async (identity) => {
      if (tournamentService?.isAllowed(identity) && await tournamentService.store.hasActive(identity.id)) {
        return socket.emit("hub:error", "Termine ta manche de tournoi avant de créer un Hub.");
      }
      const rating = identity.id ? await matchStore?.getRating(identity.id) : undefined;
      if (!socket.connected || socket.data.offlineMode) return;
      const membership = createHub(socket.id, identity.pseudo, identity.id, !!matchStore, identity.avatarStyle,
        rating, { ...identity, theme: data?.theme });
      if (!membership) return socket.emit("hub:error", "Tu appartiens déjà à un Hub.");
      privateRequests.delete(socket.id);
      socket.emit("hub:created", membership, Date.now());
      broadcastHubs();
      console.log("Hub créé :", membership.hub.name);
    }).catch((error) => socketError(socket, error));
  });

  onEvent("hub:publish-local", (data, acknowledge) => {
    if (typeof acknowledge !== "function" || data?.version !== 1) return;
    if (socket.data.offlineMode) return acknowledge(null, Date.now());
    const already = findPlayerHub(socket.id);
    if (already) {
      return acknowledge(already.hub.id === data.id && already.player.isHost
        ? { hub: getPublicHub(already.hub), session: { hubId: already.hub.id, playerId: already.player.id,
          isHost: true, token: already.player.token } } : null, Date.now());
    }
    const { id, hostId, gameNumber, createdAt, round, bots, excluded } = data;
    const keys = ["sixCards", "infinitePose", "plusMinusOne", "jokerPlus"];
    if (!uuidPattern.test(id ?? "") || !uuidPattern.test(hostId ?? "") || getHub(id) ||
        !Number.isSafeInteger(gameNumber) || gameNumber < 1 || gameNumber > 1_000_000 ||
        !Number.isSafeInteger(createdAt) || createdAt <= 0 || createdAt > Date.now() ||
        !endThresholds.includes(data.endThreshold) ||
        !keys.every((key) => typeof data.variants?.[key] === "boolean") ||
        !Array.isArray(bots) || bots.length > 5 || bots.some((bot) => !uuidPattern.test(bot?.id ?? "")) ||
        new Set([hostId, ...bots.map((bot) => bot.id)]).size !== bots.length + 1 ||
        round !== undefined && (!Number.isSafeInteger(round) || round < 1 || round > 1000 || !bots.length) ||
        !Array.isArray(excluded) || excluded.some((number) => !Number.isSafeInteger(number) || number < 1 || number > round)) {
      return acknowledge(null, Date.now());
    }
    void admit(socket, data, async (identity) => {
      if (!socket.connected || findPlayerHub(socket.id) || identity.id && findAccountHub(identity.id) ||
          (data.ownerId && data.ownerId !== identity.id) ||
          tournamentService?.isAllowed(identity) && await tournamentService.store.hasActive(identity.id)) {
        return acknowledge(null, Date.now());
      }
      const rating = identity.id ? await matchStore?.getRating(identity.id) : undefined;
      if (!socket.connected || socket.data.offlineMode) return;
      const membership = createHub(socket.id, identity.pseudo, identity.id, !!matchStore, identity.avatarStyle,
        rating, { ...identity, theme: data.theme, localHub: {
          id, hostId, gameNumber, createdAt, round, bots, results: data.results === true,
          gameUiVersion: data.gameUiVersion, roundBotDifficulty: data.roundBotDifficulty, playedBotDifficulty: data.playedBotDifficulty,
          variants: Object.fromEntries(keys.map((key) => [key, data.variants[key]])),
          endThreshold: data.endThreshold, botDifficulty: data.botDifficulty, isPrivate: data.isPrivate === true,
          isFriendsOnly: !!identity.id && data.isFriendsOnly === true, isAnonymous: data.isAnonymous === true,
          isUnranked: data.isUnranked === true,
        } });
      if (!membership) return acknowledge(null, Date.now());
      const hub = getHub(id);
      closing.add(id);
      try {
        if (round) {
          if (tracksMatches(hub) && !await matchStore.register(hub, createdAt, getBotDifficultyHistory(hub), true)) {
            removePlayer(socket.id);
            return acknowledge(null, Date.now());
          }
          startRatingGame(hub);
          const starts = ratingRoundStarts.get(hub);
          const unranked = unrankedRounds.get(hub);
          unranked.clear();
          for (let number = 1; number <= round; number++) starts.set(number, createdAt);
          for (const number of excluded) unranked.add(number);
        }
        acknowledge({ ...membership, hub: getPublicHub(hub) }, Date.now());
      } catch (error) {
        removePlayer(socket.id);
        console.error("Publication du Hub :", error.code ?? error.name);
        acknowledge(null, Date.now());
      } finally {
        closing.delete(id);
        broadcastHubs();
      }
    }).catch((error) => {
      console.error("Publication du Hub :", error.code ?? error.name);
      acknowledge(null, Date.now());
    });
  });

  onEvent("hub:join", async (data) => {
    if (socket.data.offlineMode || !checkClientBuild(socket)) return;
    const hubId = data?.hubId;
    if (typeof hubId !== "string" || !hubId) {
      socket.emit("hub:error", "Informations invalides.");
      return;
    }
    const order = ++admissionOrder;
    try { await admit(socket, data, async (identity) => {
      if (tournamentService?.isAllowed(identity) && await tournamentService.store.hasActive(identity.id)) {
        return socket.emit("hub:error", "Termine ta manche de tournoi avant de rejoindre un Hub.");
      }
      const rating = identity.id ? await matchStore?.getRating(identity.id) : undefined;
      const hub = getHub(hubId);
      const id = tracksMatches(hub) && hub.gameStarted ? matchId(hub) : null;
      const returnToken = typeof data.returnToken === "string" && data.returnToken.length === 43 ? data.returnToken : undefined;
      const returning = hub && returningPlayer(hub, identity, returnToken);
      if (hub && !hub.isPrivate && !returning && privateRequests.get(socket.id)?.hubId === hubId) {
        broadcastHubs();
        return;
      }
      if (closing.has(hubId) || (id && identity.id && !returning && await matchStore.hasSeat(id, identity.id))) {
        socket.emit("hub:error", "Ce compte a déjà une place dans cette partie, ou la table est en cours de fermeture.");
        return;
      }
      const fullWithBot = hub && hub.players.length >= hub.maxPlayers && hasRoomForFriend(hub);
      const friendHostId = !returning && hub && (hub.isFriendsOnly || (fullWithBot && !hub.isPrivate))
        ? await friendHostFor(hub, identity.id) : undefined;
      if (!socket.connected || socket.data.offlineMode || closing.has(hubId)) return;
      if (hub?.isFriendsOnly && !returning && friendHostId !== hub.hostId) {
        return socket.emit("hub:error", "Ce Hub est réservé aux amis de l’hôte.");
      }
      if (fullWithBot && !hub.isPrivate && friendHostId === hub.hostId &&
          !findPlayerHub(socket.id) && !findAccountHub(identity.id)) {
        const joined = await withHubSeats(hub, () => socket.connected && !findPlayerHub(socket.id) && !findAccountHub(identity.id) &&
          seatFriend(socket, hub, identity, rating, friendHostId));
        if (joined) return;
      }
      if (socket.data.offlineMode) return;
      if (hub?.isPrivate && !returning) {
        if (!canRequestAdmission(hub) || findPlayerHub(socket.id) ||
            (identity.id && hub.players.some(({ accountId }) => accountId === identity.id)) ||
            [...privateRequests].some(([otherSocketId, entry]) => otherSocketId !== socket.id && entry.hubId === hubId &&
              (identity.id ? entry.identity.id === identity.id : entry.identity.pseudo.toLowerCase() === identity.pseudo.toLowerCase()))) {
          return socket.emit("hub:error", "Ce Hub privé est indisponible ou une demande existe déjà pour ce pseudo.");
        }
        const pending = privateRequests.get(socket.id);
        if (pending?.hubId !== hubId) {
          const entry = { id: randomUUID(), hubId, identity, rating, order };
          privateRequests.set(socket.id, entry);
          announceAdmission(hub, entry, "admission-requested");
        }
        socket.emit("hub:admission", { hubId, status: "waiting" });
        broadcastHubs();
        return;
      }
      const current = findPlayerHub(socket.id);
      const membership = joinHub(hubId, socket.id, identity.pseudo, identity.id, identity.avatarStyle,
        rating, false, returnToken, friendHostId, false, identity);
      if (!membership) {
        socket.emit("hub:error", "Impossible de rejoindre ce Hub. Vérifie qu’il est disponible et que ce compte n’y occupe pas déjà une place.");
        return;
      }
      if (tracksMatches(membership.hub) && membership.hub.gameStarted) {
        try {
          await matchStore.addSeat(matchId(membership.hub), findPlayerHub(socket.id).player);
        } catch (error) {
          removePlayer(socket.id, !!returning);
          broadcastHubs();
          throw error;
        }
      }
      privateRequests.delete(socket.id);
      if (!current) {
        const member = findPlayerHub(socket.id);
        if (member) announceHubEvent(member.hub, member.player, returning ? "reconnected" : "joined");
      }
      socket.emit("hub:joined", membership, Date.now());
      broadcastHubs();
    });
    } catch (error) {
      socketError(socket, error);
    }
  });

  onEvent("hub:round-variants", (request) => {
    const hub = getHub(request?.hubId);
    if (closing.has(request?.hubId)) return;
    if (!hub?.authoritative && hub?.startingRound !== undefined && hub.startingRound === request.roundNumber && publishRoundVariants(socket.id, request)) {
      startRatingRound(hub, request.roundNumber);
      broadcastHubs();
    }
  });

  onEvent("hub:round-results", (request) => {
    const hub = getHub(request?.hubId);
    if (hub && !hub.authoritative) announceRoundResult(hub, socket.id, request.roundNumber);
  });

  onEvent("hub:round-option", (request) => {
    if (toggleRoundOption(socket.id, request)) broadcastHubs();
  });

  onEvent("hub:round-start", async (request, acknowledge) => {
    if (typeof acknowledge !== "function" || closing.has(request?.hubId)) return;
    const current = findPlayerHub(socket.id);
    if (current?.player.isHost && current.hub.id === request?.hubId && current.hub.players.some(({ waitingForBot }) => waitingForBot)) {
      try { await withHubSeats(current.hub, () => replaceWaitingBots(current.hub)); }
      catch (error) { return socketError(socket, error, acknowledge); }
    }
    const hub = current?.hub;
    if (hub?.authoritative) return acknowledge({ authoritative: true });
    if (!current?.player.isHost || hub.id !== request?.hubId || hub.gameNumber !== request.gameNumber ||
        hub.resultsRound !== request.roundNumber || hub.startingRound !== undefined) return acknowledge(null);
    if (canContinueAlone(hub, current.player)) {
      try { return acknowledge(await startSoloRound(socket, current, request)); }
      catch (error) { return socketError(socket, error, acknowledge); }
    }
    if (!wantsServerEngine(hub)) {
      const settings = lockNextRound(socket.id, request);
      acknowledge(settings);
      if (settings) broadcastHubs();
      return;
    }

    if (closing.has(hub.id)) return acknowledge(null);
    closing.add(hub.id);
    try {
      const previous = readHubBoundary(hub, request.boundary, [...(gameRosters.get(hub)?.values() ?? [])],
        ratingRoundStarts.get(hub), unrankedRounds.get(hub));
      if (!previous) return acknowledge(null);
      if (tracksMatches(hub)) {
        const rounds = handoffRounds(previous).filter(({ number }) => number > (hub.roundRating?.number ?? 0));
        if (rounds.length && await persistRatings(hub, rounds, "local") === null) return acknowledge(null);
      }
      if (getHub(hub.id) !== hub || !socket.connected || !wantsServerEngine(hub)) return acknowledge(null);
      const settings = lockNextRound(socket.id, request);
      if (!settings) return acknowledge(null);
      if (tracksMatches(hub) && !await matchStore.takeOver(matchId(hub), request.roundNumber + 1)) {
        cancelNextRound(socket.id, request);
        return acknowledge(null);
      }
      hubGameplay.activate(hub, previous);
      hubGameplay.startNext(hub, request.roundNumber);
      broadcastHubs();
      acknowledge({ authoritative: true });
    } catch (error) {
      if (!hub.authoritative) cancelNextRound(socket.id, request);
      socketError(socket, error, acknowledge);
    } finally { closing.delete(hub.id); }
  });

  onEvent("hub:engine-sync", (request) => {
    const current = findPlayerHub(socket.id);
    if (current?.hub.authoritative && current.hub.id === request?.hubId && current.hub.gameNumber === request.game) {
      hubGameplay.view(current.hub, current.player, true);
    }
  });

  onEvent("hub:engine-command", async (request) => {
    const current = findPlayerHub(socket.id);
    const { message } = request ?? {};
    if (!current?.hub.authoritative || current.hub.id !== request?.hubId || current.hub.gameNumber !== request.game ||
        !message || typeof message !== "object") return;
    const { hub, player } = current;
    if (message.type === "round-sync") return hubGameplay.view(hub, player, true);
    if (message.type === "table-emoji-request" || message.type === "table-emoji") {
      const host = hub.players.find(({ isHost }) => isHost);
      const recipient = message.type === "table-emoji-request" ? host
        : player.isHost ? hub.players.find(({ id }) => id === request.recipientId) : undefined;
      if (recipient?.socketId && recipient.connected && recipient.id !== player.id) {
        io.to(recipient.socketId).emit("hub:engine-social", { hubId: hub.id, game: hub.gameNumber, senderId: player.id, message });
      }
      return;
    }
    if (closing.has(hub.id)) return;
    if (message.type === "start-next-round") {
      const engine = hubGameplay.get(hub);
      const host = hub.players.find(({ isHost }) => isHost);
      if (!engine || engine.state.phase !== "results" || engine.state.roundNumber !== message.roundNumber ||
          engine.state.startingNextRound || !host?.socketId || message.clockVersion !== hub.clockVersion || player.waitingForBot ||
          !engine.state.players.some(({ id, hasLeft }) => id === player.id && !hasLeft) ||
          engine.state.result?.gameWinnerIds.length || hub.startingRound !== undefined) return;
      const next = { hubId: hub.id, gameNumber: hub.gameNumber, roundNumber: message.roundNumber };
      if (canContinueAlone(hub, player)) {
        try { await startSoloRound(socket, current, next); }
        catch (error) { socketError(socket, error); }
        return;
      }
      if (lockNextRound(host.socketId, next)) {
        if (!hubGameplay.startNext(hub, message.roundNumber)) cancelNextRound(host.socketId, next);
        broadcastHubs();
      }
      return;
    }
    hubGameplay.command(hub, player, message);
  });

  onEvent("hub:cancel-round-start", (request) => {
    if (!getHub(request?.hubId)?.authoritative && cancelNextRound(socket.id, request)) {
      const hub = getHub(request.hubId);
      void withHubSeats(hub, () => replaceWaitingBots(hub)).catch((error) => socketError(socket, error));
    }
  });

  onEvent("hub:cancel-admission", (request) => {
    const hubId = request?.hubId;
    const entry = privateRequests.get(socket.id);
    if (!entry || entry.hubId !== hubId) return;
    privateRequests.delete(socket.id);
    const hub = getHub(hubId);
    if (hub?.isPrivate) announceAdmission(hub, entry, "admission-cancelled");
    socket.emit("hub:admission", { hubId, status: "cancelled" });
    broadcastHubs();
  });

  onEvent("hub:admission-decision", (request, acknowledge) => {
    const reply = typeof acknowledge === "function" ? acknowledge : () => {};
    const current = findPlayerHub(socket.id);
    if (!current?.player.isHost || current.hub.id !== request?.hubId ||
        !canRequestAdmission(current.hub) || typeof request.accept !== "boolean") return reply();
    const match = [...privateRequests].find(([, entry]) => entry.hubId === current.hub.id && entry.id === request.requestId);
    if (!match) return reply();
    const [socketId, entry] = match;
    const applicant = io.sockets.sockets.get(socketId);
    if (!applicant || entry.deciding) return reply();
    entry.deciding = true;
    const { id, pseudo } = entry.identity;
    function stillPending() {
      const authority = findPlayerHub(socket.id);
      return privateRequests.get(socketId) === entry && applicant.connected && authority?.player.isHost &&
        authority.hub.id === entry.hubId && canRequestAdmission(authority.hub);
    }

    async function decide() {
      if (!stillPending()) return;
      const { hub } = current;
      const allowed = request.accept && readAdmissionApplicant(applicant, entry) && (id || !await matchStore?.nameReserved(pseudo));
      const access = hub.isFriendsOnly && hub.hostId;
      const friendHostId = allowed && access ? await friendHostFor(hub, id) : undefined;
      const invitation = allowed && access && !friendHostId ? pendingHubInvitation(hub, id) : undefined;
      const invited = invitation && await canUseAdmissionInvite(invitation, id);
      if (!stillPending()) return;
      const identity = allowed && readAdmissionApplicant(applicant, entry);
      if (identity && await seatFriend(applicant, hub, identity, entry.rating, invited ? access : friendHostId, true)) {
        announceAdmission(hub, entry, "admission-accepted");
        if (invited) closeAcceptedInvitations(id, hub.id);
      } else {
        privateRequests.delete(socketId);
        announceAdmission(hub, entry, request.accept ? "admission-cancelled" : "admission-refused");
        applicant.emit("hub:admission", { hubId: entry.hubId, status: request.accept ? "closed" : "refused" });
      }
      broadcastHubs();
    }
    void (id ? decide() : withPlayerName(pseudo, decide)).catch((error) => socketError(socket, error)).finally(() => {
      delete entry.deciding;
      reply();
    });
  });

  onEvent("hub:resume", (request, acknowledge) => {
    if (typeof acknowledge !== "function") return;
    if (socket.data.offlineMode) return acknowledge(null, Date.now());
    const resumed = resumeHub(socket.id, request, Date.now(), accountIdentity(socket)?.id);
    if (!resumed) {
      acknowledge(null, Date.now());
      return;
    }
    const { previousSocketId, ...membership } = resumed;
    privateRequests.delete(socket.id);
    if (previousSocketId) io.sockets.sockets.get(previousSocketId)?.disconnect(true);
    if (previousSocketId && membership.session.isHost && membership.hub.hostPause) {
      scheduleHostExpiry(membership.hub.id, membership.hub.hostPause.until);
    }
    if (membership.hub.authoritative && membership.session.isHost) {
      completeHostResume(socket.id);
      membership.hub = getPublicHub(getHub(membership.hub.id));
    }
    acknowledge(membership, Date.now());
    broadcastHubs();
    if (membership.session.isHost && membership.hub.hostPause?.transfer) {
      const hub = getHub(membership.hub.id);
      if (hub) sendPromotion(hub, socket.id, hostBackups.snapshot(hub), hub.hostPause.startedAt);
    }
  });

  onEvent("hub:host-ready", () => {
    if (!findPlayerHub(socket.id)?.hub.authoritative && completeHostResume(socket.id)) broadcastHubs();
  });

  onEvent("hub:pause", (request) => {
    if (closing.has(request?.hubId)) return;
    const hub = changeManualPause(socket.id, request);
    if (!hub) return;
    broadcastHubs();
    const resumeAt = hub.manualPause?.resumeAt;
    if (resumeAt === undefined) return;
    function resume() {
      const now = Date.now();
      if (hub.manualPause?.resumeAt !== resumeAt || getHub(hub.id) !== hub) return;
      if (now < resumeAt) setTimeout(resume, resumeAt - now);
      else if (finishManualResume(hub, resumeAt, now)) broadcastHubs();
    }
    setTimeout(resume, Math.max(0, resumeAt - Date.now()));
  });

  onEvent("hub:backup-ready", (request) => {
    const current = findPlayerHub(socket.id);
    const confirmation = current && !current.hub.authoritative && hostBackups.confirm(current, request);
    if (confirmation) io.to(confirmation.socketId).emit("hub:backup-confirmed", confirmation.receipt);
  });

  onEvent("hub:backup-round", (request, acknowledge) => {
    const current = findPlayerHub(socket.id);
    const saved = current && !current.hub.authoritative && !current.hub.hostPause && hostBackups.save(current, request);
    if (typeof acknowledge === "function") acknowledge(!!saved);
  });

  onEvent("hub:checkpoint", (request, acknowledge) => {
    const current = findPlayerHub(socket.id);
    const hub = current?.hub;
    if (!tracksMatches(hub) || !current?.player.isHost || hub.authoritative || !hub.gameStarted || hub.gameFinished || closing.has(hub.id) ||
        hub.id !== request?.hubId || hub.gameNumber !== request.gameNumber || !request.report) return;
    const report = rankedReport(hub, request.report);
    if (!report) return;
    const now = Date.now();
    if (now - (recentCheckpoints.get(hub) ?? 0) < 12_000) return;
    recentCheckpoints.set(hub, now);
    void matchStore.checkpoint(matchId(hub), request.sequence, report, request.table, getBotDifficultyHistory(hub),
      getLastRoundBots(hub, hub.roundRating?.number)).then((accepted) => {
      if (typeof acknowledge === "function") acknowledge(accepted);
    }).catch((error) => console.error("Point de reprise non enregistré :", error.code ?? error.name));
  });

  onEvent("hub:finish", (request, acknowledge) => {
    const hub = findPlayerHub(socket.id)?.hub;
    if (hub?.gameUiVersion === 2 && (hub.authoritative || !hub.resultsRound || hub.manualPause)) {
      if (typeof acknowledge === "function") acknowledge(false);
      return;
    }
    if (!tracksMatches(hub)) {
      if (finishHubGame(socket.id, request)) broadcastHubs();
      return;
    }
    const saved = persistEnd(socket, request, "finished", acknowledge).catch((error) => socketError(socket, error, acknowledge));
    rememberFinishing(hub, saved);
  });

  onEvent("hub:rate-rounds", (request, acknowledge) => {
    const current = findPlayerHub(socket.id);
    const hub = current?.hub;
    if (typeof acknowledge !== "function") return;
    if (!tracksMatches(hub) || !current?.player.isHost || hub.authoritative || !hub.gameStarted || hub.hostPause || hub.manualPause || closing.has(hub.id) ||
        hub.id !== request?.hubId || hub.gameNumber !== request.gameNumber) return acknowledge(null);
    void persistRatings(hub, request.rounds, hybridGameplay ? "local" : undefined).then(acknowledge).catch((error) => {
      console.error("Indice RN non enregistré :", error.code ?? error.name);
      acknowledge(null);
    });
  });

  onEvent("hub:restart", async (request, acknowledge) => {
    const hub = findPlayerHub(socket.id)?.hub;
    const serverState = hubGameplay.get(hub)?.state;
    if (serverState?.result) request = { ...request, variants: serverState.result.nextVariants };
    if (hub?.restartAt) {
      if (typeof acknowledge === "function") acknowledge(false);
      return;
    }
    if (hub && hub.gameFinished && findPlayerHub(socket.id)?.player.isHost && hub.players.some(({ waitingForBot }) => waitingForBot)) {
      try { await withHubSeats(hub, () => replaceWaitingBots(hub)); }
      catch (error) { return socketError(socket, error, acknowledge); }
    }
    if (!hub || closing.has(hub.id) || seatingFriends.has(hub.id) || !canRestartHubGame(socket.id, request)) {
      socket.emit("hub:error", "Impossible de relancer la partie. Il faut au moins deux joueurs disponibles.");
      if (typeof acknowledge === "function") acknowledge(false);
      return;
    }
    const variantKeys = Object.keys(hub.variants);
    if (variantKeys.some((key) => hub.variants[key] !== request.variants[key])) {
      hub.restartVariants = Object.fromEntries(variantKeys.map((key) => [key, request.variants[key]]));
    }
    hub.restartAt = Date.now() + roundStartMs;
    broadcastHubs();
    await new Promise((resolve) => setTimeout(resolve, roundStartMs));
    if (getHub(hub.id) !== hub) return;
    delete hub.restartAt;
    delete hub.restartVariants;
    const previous = { ...hub };
    if (closing.has(hub.id) || !restartHubGame(socket.id, request)) {
      broadcastHubs();
      if (typeof acknowledge === "function") acknowledge(false);
      return;
    }
    closing.add(hub.id);
    try {
      if (tracksMatches(hub) && !await matchStore.register(hub, Date.now(), getBotDifficultyHistory(hub), true)) {
        throw new Error("Cette partie est déjà enregistrée.");
      }
      startRatingGame(hub);
      if (hub.authoritative || wantsServerEngine(hub)) {
        hubGameplay.activate(hub, firstServerRound(hub, Date.now(), 0));
      }
      if (typeof acknowledge === "function") acknowledge(true);
    } catch (error) {
      for (const key of Object.keys(hub)) if (!Object.hasOwn(previous, key)) delete hub[key];
      Object.assign(hub, previous);
      socketError(socket, error, acknowledge);
    } finally {
      closing.delete(hub.id);
      broadcastHubs();
    }
  });

  onEvent("hub:add-bot", async (request) => {
    const hub = getHub(request?.hubId);
    if (!hub || closing.has(hub.id) || seatingFriends.has(hub.id) || !addHubBot(socket.id, hub.id, !!accountDatabase)) {
      socket.emit("hub:error", "L’ajout d’un bot nécessite une place libre dans ton Hub.");
      return;
    }
    const bot = hub.players.at(-1);
    try {
      if (tracksMatches(hub) && hub.gameStarted) await matchStore.addSeat(matchId(hub), bot);
    } catch (error) {
      undoJoiningSeat(hub, bot.id);
      socketError(socket, error);
    }
    broadcastHubs();
  });

  onEvent("hub:theme", (theme) => {
    const current = findPlayerHub(socket.id);
    if (!current?.player.isHost || !validTheme(theme) || theme === current.hub.theme) return;
    current.hub.theme = theme;
    resolveBotNames(current.hub);
    broadcastHubs();
  });

  onEvent("hub:remove-guest", async (request) => {
    const { hubId, playerId } = request ?? {};
    if (seatingFriends.has(hubId)) return;
    const result = removeHubGuest(socket.id, hubId, playerId);
    if (!result) {
      socket.emit("hub:error", "Ce joueur ne peut pas être retiré de la table.");
      return;
    }
    const hub = getHub(hubId);
    if (hub) hostBackups.forget(hub, playerId);
    if (tracksMatches(hub) && hub.gameStarted) {
      await matchStore.recordDeparture(matchId(hub), playerId, "removed").catch((error) => socketError(socket, error));
    }
    if (result.socketId) io.to(result.socketId).emit("hub:ended", { hubId, reason: "removed" });
    broadcastHubs();
  });

  onEvent("hub:interrupt", (request, acknowledge) => {
    const { hubId } = request ?? {};
    const current = findPlayerHub(socket.id);
    if (current?.hub.gameUiVersion === 2) {
      if (typeof acknowledge === "function") acknowledge(false);
      return;
    }
    if (current?.hub.authoritative) {
      const { hub } = current;
      const state = hubGameplay.get(hub)?.state;
      if (!current.player.isHost || hub.id !== hubId || !state) {
        if (typeof acknowledge === "function") acknowledge(false);
        return;
      }
      if (tracksMatches(hub)) {
        void persistEnd(socket, { hubId, gameNumber: hub.gameNumber, rounds: completedRoundsAfter(state.journal, hub.roundRating?.number ?? 0),
          report: matchStatistics(state.journal, "interrupted") }, "interrupted", acknowledge, true).catch((error) =>
          socketError(socket, error, acknowledge));
      } else {
        const sockets = interruptHub(socket.id, hubId);
        if (sockets) io.to(sockets).emit("hub:ended", { hubId, reason: "interrupted" });
        hubGameplay.drop(hub);
        if (typeof acknowledge === "function") acknowledge(!!sockets);
        broadcastHubs();
      }
      return;
    }
    if (tracksMatches(findPlayerHub(socket.id)?.hub)) {
      void persistEnd(socket, request, "interrupted", acknowledge).catch((error) => socketError(socket, error, acknowledge));
      return;
    }
    const socketIds = interruptHub(socket.id, hubId);
    if (!socketIds) {
      socket.emit("hub:error", "Cette partie ne peut plus être interrompue.");
      return;
    }
    io.to(socketIds).emit("hub:ended", { hubId, reason: "interrupted" });
    broadcastHubs();
  });

  onEvent("hub:update-settings", async (settings) => {
    const current = findPlayerHub(socket.id);
    const wasFriendsOnly = current?.hub.isFriendsOnly;
    if (!updateHubSettings(socket.id, settings)) {
      socket.emit("hub:error", "Seul le créateur peut modifier les paramètres du Hub.");
      return;
    }
    const { hub } = current;
    if (hub.isPrivate && hub.isFriendsOnly && !wasFriendsOnly) {
      await filterPrivateRequests(hub, current.player).catch((error) => socketError(socket, error));
    }
    broadcastHubs();
    console.log("Paramètres du Hub modifiés :", hub.name);
  });

  onEvent("hub:start", async (request, acknowledge) => {
    const result = startHubGame(socket.id, request);
    if (result.error) {
      if (typeof acknowledge === "function") acknowledge(false);
      socket.emit("hub:error", result.error);
      return;
    }
    const hub = getHub(result.hub.id);
    hostBackups.save(findPlayerHub(socket.id), request?.backup);
    closing.add(hub.id);
    try {
      if (tracksMatches(hub) && !await matchStore.register(hub, Date.now(), getBotDifficultyHistory(hub), true)) {
        throw new Error("Cette partie est déjà enregistrée.");
      }
      scheduleFirstRound(hub);
      startRatingGame(hub);
      if (wantsServerEngine(hub)) hubGameplay.activate(hub);
      broadcastHubs();
      if (typeof acknowledge === "function") acknowledge(true);
    } catch (error) {
      hub.gameStarted = false;
      delete hub.initialCardCounts;
      delete hub.memorizationEndsAt;
      socketError(socket, error, acknowledge);
    } finally {
      closing.delete(hub.id);
    }
  });

  onEvent("hub:leave", async (request, acknowledge) => {
    let current = findPlayerHub(socket.id);
    if (current?.player.isHost) {
      const saved = finishing.get(current.hub);
      if (saved) {
        await saved;
        current = findPlayerHub(socket.id);
      }
    }
    if (!current || (request?.hubId !== undefined && (current.hub.id !== request.hubId || current.hub.gameNumber !== request.gameNumber)) ||
        (current.player.isHost && closing.has(current.hub.id))) {
      if (typeof acknowledge === "function") acknowledge(false);
      return;
    }
    if (current?.player.isHost && current.hub.gameStarted && !current.hub.gameFinished) {
      try {
        const accepted = await departHost(socket, current, request, true);
        if (typeof acknowledge === "function") acknowledge(accepted);
      } catch (error) {
        socketError(socket, error, acknowledge);
      }
      return;
    }
    const result = removePlayer(socket.id, true);
    if (result) {
      if (current) hostBackups.forget(current.hub, current.player.id);
      if (tracksMatches(current?.hub) && current.hub.gameStarted && !current.player.isHost) {
        await matchStore.recordDeparture(matchId(current.hub), current.player.id, "left").catch((error) => socketError(socket, error));
      }
      socket.emit("hub:left");
      broadcastHubs();
      console.log("Joueur sorti de son Hub :", socket.id);
    }
    if (typeof acknowledge === "function") acknowledge(!!result);
  });

  onEvent("disconnect", () => {
    clearTimeout(presenceTimer);
    if (friendId && socket.data.presencePublished && !presenceSockets(friendId).length) void publishFriendPresence(friendId);
    console.log("Déconnexion :", socket.id);
    const current = findPlayerHub(socket.id);
    const hadRequest = privateRequests.delete(socket.id);
    if (current?.player.isHost && current.hub.gameStarted && !current.hub.gameFinished) {
      if (closing.has(current.hub.id) && current.hub.startingRound !== undefined && !current.hub.authoritative) {
        const { pauseUntil } = disconnectPlayer(socket.id);
        if (pauseUntil !== undefined) scheduleHostExpiry(current.hub.id, pauseUntil);
        broadcastHubs();
        return;
      }
      void departHost(socket, current, null, false).catch((error) => {
        console.error("Départ de l’hôte non enregistré :", error.code ?? error.name);
        const fallback = disconnectPlayer(socket.id);
        if (fallback?.pauseUntil !== undefined) scheduleHostExpiry(fallback.hubId, fallback.pauseUntil);
        broadcastHubs();
      });
      return;
    }
    if (current) hostBackups.forget(current.hub, current.player.id);
    const result = disconnectPlayer(socket.id);
    if (!result && !hadRequest) return;
    broadcastHubs();

    if (!result) return;
    const { hubId, pauseUntil } = result;
    if (pauseUntil !== undefined) scheduleHostExpiry(hubId, pauseUntil);
  });
});

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || "0.0.0.0";
async function start() {
  const tournaments = process.env.FICODUTCH_PRIVATE_TOURNAMENTS === "1" || process.env.TOURNAMENT_PUBLIC_FROM ||
    (process.env.TOURNAMENT_PREVIEW_HANDLES ?? process.env.TOURNAMENT_PREVIEW_HANDLE)
    ? require("./tournaments") : null;
  const tournamentOptions = tournaments?.tournamentOptions();
  const db = await openDatabase({ ...tournamentOptions?.database, metrics });
  guestSessions = await createGuestSessions(db);
  setInterval(() => {
    let updated = false;
    for (const { hub, player } of expiredGuests()) {
      if (getHub(hub.id) !== hub) continue;
      removeSeat(hub, player);
      updated = true;
    }
    if (updated) broadcastHubs();
  }, 30_000).unref();
  app.post("/api/guest", async (request, response) => {
    if (!request.headers.origin || !acceptsOrigin(request.headers.origin)) {
      return response.status(403).json({ error: "Origine non autorisée." });
    }
    const identity = await guestSessions.open(request.body?.token);
    if (!identity) return response.status(400).json({ error: "Session invité invalide." });
    response.set("Cache-Control", "no-store").json(identity);
  });
  if (db) {
    accountDatabase = db;
    if (tournamentOptions?.handles.length) {
      const { ids, handles } = tournamentOptions;
      for (const id of await tournaments.findTournamentPreviewAccounts(db, handles)) ids.add(id);
      console.info(`Aperçu privé du tournoi · ${ids.size}/${handles.length} comptes autorisés trouvés.`);
    }
    let pilot = {};
    if (tournamentOptions?.linkKey) {
      const { pilotHandles, isPilotAccount, issuePilotGrant, readPilotGrant, provisionPilotAccount } = require("./tournamentPilotAccess");
      const { ids, linkKey, offlineEdition } = tournamentOptions;
      const ownOrigin = process.env.RENDER_EXTERNAL_URL || process.env.TOURNAMENT_PILOT_ORIGIN;
      if (offlineEdition) {
        if (!ownOrigin || !tournamentOptions.offlineKey) throw new Error("Configuration de l’essai Android incomplète.");
        for (const id of await tournaments.findTournamentPreviewAccounts(db, [...pilotHandles])) ids.add(id);
        pilot = { redeem: async (code) => {
          const grant = readPilotGrant(code, linkKey, ownOrigin);
          if (!grant) return null;
          const row = await provisionPilotAccount(db, grant);
          if (row) ids.add(row.id);
          return row;
        } };
      } else if (process.env.TOURNAMENT_PILOT_ORIGIN && !tournamentOptions.database) {
        const origin = new URL(process.env.TOURNAMENT_PILOT_ORIGIN).origin;
        const eligible = new Set(await tournaments.findTournamentPreviewAccounts(db, [...pilotHandles]));
        pilot = { origin, mayIssue: (account) => eligible.has(account.id) && isPilotAccount(account),
          issue: (account) => issuePilotGrant(account, linkKey, origin) };
      }
    }
    const rewardsStore = createRewardStore(db);
    matchStore = createMatchStore(db, notifyRewardBatch, () => invalidateRankings());
    const readAccount = mountAccounts(app, io, db, acceptsOrigin, guestSessions.reserved, () => {
      invalidateRankings();
      invalidateFriendProfiles();
    }, (id) => tournaments?.canPlayTournament(tournamentOptions, id), tournamentOptions?.publicFrom, pilot);
    await backfillRewards(db);
    // The previous server can still write old-format rounds while Render switches traffic.
    setTimeout(() => void backfillRewards(db).then((ids) => {
      for (const id of ids) notifyRewards(id, {});
    }).catch((error) => console.error("Rattrapage des médailles impossible :", error.message)), 90_000).unref();
    mountRewardRoutes(app, rewardsStore, readAccount, acceptsOrigin,
      (id, viewed) => notifyRewards(id, { viewed }));
    const friends = mountFriends(app, io, db, readAccount, acceptsOrigin, (id) => playingAccounts.has(id), (id) => presenceSockets(id).length > 0);
    publishFriendPresence = friends.publishPresence;
    invalidateFriendProfiles = friends.invalidateProfiles;
    if (tournamentOptions && (tournamentOptions.ids.size || tournamentOptions.publicFrom !== undefined || tournamentOptions.offlineEdition)) tournamentService = await tournaments.mountTournaments(app, io, db, tournamentOptions, {
      readAccount, acceptsOrigin, inClassic: (id) => !!findAccountHub(id), onRewards: notifyRewardBatch,
      onRatings: () => { invalidateRankings(); invalidateFriendProfiles(); },
    });
    const { retireBotAccounts } = require("./retireBotAccounts");
    async function cleanLegacyBots() {
      const result = await retireBotAccounts(db);
      if (result) console.info("Migration des anciens bots terminée", result);
    }
    // Let the outgoing Render instance finish its requests before detaching its former accounts.
    if (process.env.RENDER_EXTERNAL_URL) setTimeout(() => void cleanLegacyBots()
      .catch((error) => console.error("Migration des anciens bots bloquée :", error.code ?? error.name, error.constraint ?? "")), 90_000).unref();
    else await cleanLegacyBots();
    invalidateRankings = mountMatchRoutes(app, matchStore, readAccount, acceptsOrigin, tournamentService?.profileStats);
    app.get("/api/account/summary", async (request, response) => {
      response.set("Cache-Control", "no-store");
      const session = await readAccount(request.headers);
      if (!session) return response.status(401).json({ error: "Connecte-toi pour retrouver ton compte." });
      const accountId = session.account.id;
      const [directory, rewards] = await Promise.all([friends.get(accountId), rewardsStore.get(accountId, true)]);
      response.json({ accountId, friends: directory, rewards });
    });
    setInterval(async () => {
      try {
        for (const id of await matchStore.staleMatches(Date.now() - 120_000, getActiveMatchIds())) {
          if (!getHub(id.split(":")[0])) await matchStore.finish(id, "interrupted");
        }
      } catch (error) {
        console.error("Reprise des bilans en attente :", error.code ?? error.name);
      }
    }, 60_000).unref();
  } else {
    app.get("/api/session", (_request, response) => response.json({ enabled: false, account: null }));
  }
  app.use("/api", (_request, response) => response.status(404).json({ error: "Cette page est indisponible." }));
  app.use((error, _request, response, _next) => {
    console.error("Requête API non terminée :", error.code ?? error.name);
    response.status(error.status === 413 ? 413 : 503).json({ error: "Le service est momentanément indisponible." });
  });
  httpServer.listen(PORT, HOST, () => console.log(`FicoDutch Server démarré sur le port ${PORT}`));
}

start().catch((error) => {
  console.error("Démarrage de FicoDutch impossible :", error.code ?? error.name);
  process.exit(1);
});
