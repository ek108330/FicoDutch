const { randomBytes, randomInt, randomUUID } = require("crypto");
const { emojis, maxMessageLength } = require("../shared/hubSocial.json");
const anonymousNames = require("../shared/anonymousNames.json");
const endThresholds = require("../shared/endThresholds.json");

const hubs = new Map();
const departedPlayers = new WeakMap();
const publishedVariantRounds = new WeakMap();

function publishRoundVariants(socketId, request) {
  const current = findPlayerHub(socketId);
  const hub = current?.hub;
  if (!current?.player.isHost || hub.id !== request?.hubId || !hub.gameStarted || hub.gameFinished ||
      request.gameNumber !== hub.gameNumber || !Number.isSafeInteger(request.roundNumber) ||
      request.roundNumber <= (publishedVariantRounds.get(hub) ?? 1)) return false;
  const keys = Object.keys(hub.variants);
  if (!keys.every((key) => typeof request.variants?.[key] === "boolean")) return false;
  publishedVariantRounds.set(hub, request.roundNumber);
  if (keys.every((key) => hub.variants[key] === request.variants[key])) return false;
  hub.variants = Object.fromEntries(keys.map((key) => [key, request.variants[key]]));
  return true;
}

function reserveReturn(hub, player) {
  let reservations = departedPlayers.get(hub);
  if (!reservations) departedPlayers.set(hub, reservations = new Map());
  reservations.set(player.token, player);
}

function returningPlayer(hub, { id, pseudo }, token) {
  const reservations = departedPlayers.get(hub);
  if (!reservations) return undefined;
  if (id) return [...reservations.values()].find(({ accountId }) => accountId === id);
  const player = reservations.get(token);
  return player && !player.accountId && player.pseudo.toLowerCase() === pseudo.toLowerCase() ? player : undefined;
}
function applyRoundRating(hub, number, changes) {
  hub.roundRating = { number, deltas: Object.fromEntries(changes.map(({ id, before, after }) => [id, after - before])) };
  const ratings = new Map(changes.map(({ accountId, after }) => [accountId, after]));
  for (const current of hubs.values()) {
    for (const player of current.players) {
      if (ratings.has(player.accountId)) player.rating = ratings.get(player.accountId);
    }
  }
}
const nameOperations = new Map();
const guestNameInUse = (name) => [...hubs.values()].some(({ players }) =>
  players.some(({ pseudo, accountId, isBot }) => !accountId && !isBot && pseudo.toLowerCase() === name.toLowerCase()));

async function withPlayerName(name, action) {
  const key = name.toLowerCase();
  const previous = nameOperations.get(key);
  let release;
  const next = new Promise((resolve) => { release = resolve; });
  nameOperations.set(key, next);
  try {
    await previous;
    return await action();
  } finally {
    release();
    if (nameOperations.get(key) === next) nameOperations.delete(key);
  }
}
const { dealingMs, memorizationMs, pauseResumeMs } = require("../shared/roundTiming.json");
const HOST_GRACE_MS = 120_000;
const CHAT_INTERVAL_MS = 3_000;

function findPlayerHub(socketId) {
  for (const hub of hubs.values()) {
    const player = hub.players.find((entry) => entry.socketId === socketId);
    if (player) return { hub, player };
  }
  return null;
}

function newPlayer(socketId, pseudo, isHost = false, accountId, avatarStyle, avatarPhotoId) {
  return {
    id: randomUUID(), pseudo, isHost, connected: true, connectionVersion: 1,
    socketId, token: randomBytes(32).toString("base64url"), accountId, avatarStyle, avatarPhotoId,
  };
}

function getHubStatus(hub) {
  if (hub.gameFinished) return "finished";
  if (hub.players.length >= hub.maxPlayers) return "full";
  return hub.gameStarted ? "in-progress" : "waiting";
}

function chooseGameAlias(aliases) {
  const used = new Set(Object.values(aliases));
  const available = anonymousNames.filter((name) => !used.has(name));
  if (available.length) return available[randomInt(available.length)];
  const name = anonymousNames[randomInt(anonymousNames.length)];
  let suffix = 2;
  while (used.has(`${name} ${suffix}`)) suffix++;
  return `${name} ${suffix}`;
}

function startGameAliases(hub) {
  if (!hub.isAnonymous) return;
  const aliases = {};
  for (const { id } of hub.players) aliases[id] = chooseGameAlias(aliases);
  hub.gameAliases = aliases;
}

function getPublicHub(hub) {
  return {
    ...hub,
    players: hub.players.map(({ id, pseudo, accountId, avatarStyle, avatarPhotoId, rating, isHost, isBot, connected, connectionVersion }) => ({
      id, pseudo, isHost, connected, connectionVersion, ...(isBot && { isBot }), ...(accountId && { accountId, avatarStyle, avatarPhotoId, rating }),
    })),
    status: getHubStatus(hub),
  };
}

function membership(hub, player) {
  return {
    hub: getPublicHub(hub),
    session: { hubId: hub.id, playerId: player.id, token: player.token, isHost: player.isHost },
  };
}

function getAllHubs() {
  return Array.from(hubs.values(), (hub) => hub.isPrivate ? {
    id: hub.id, name: hub.name, creatorAvatar: hub.creatorAvatar, isPrivate: true, isFriendsOnly: hub.isFriendsOnly,
    gameStarted: hub.gameStarted, gameFinished: hub.gameFinished,
    players: [], status: getHubStatus(hub),
  } : getPublicHub(hub));
}

function privateHubMembers() {
  return [...hubs.values()].filter(({ isPrivate }) => isPrivate).map((hub) => ({
    view: getPublicHub(hub),
    connections: hub.players.filter(({ socketId }) => socketId).map(({ socketId, isHost }) => ({ socketId, isHost })),
  }));
}

function relayLobbyMessage(socketId, request, now = Date.now()) {
  const current = findPlayerHub(socketId);
  if (!current || current.hub.id !== request?.hubId || current.hub.gameStarted) return { status: "unavailable" };
  const { hub, player } = current;
  let content;
  if (request.kind === "text" && typeof request.text === "string" &&
      request.text.length <= maxMessageLength && !/\p{Cc}/u.test(request.text) && request.text.trim()) {
    content = { kind: "text", text: request.text.trim() };
  } else if (request.kind === "emoji" && typeof request.emoji === "string" && Object.hasOwn(emojis, request.emoji)) {
    content = { kind: "emoji", emoji: request.emoji };
  } else {
    return { status: "invalid" };
  }

  if (player.lastLobbyMessageAt !== undefined && now - player.lastLobbyMessageAt < CHAT_INTERVAL_MS) {
    return { status: "slow" };
  }
  player.lastLobbyMessageAt = now;
  return {
    status: "ok",
    socketIds: hub.players.map(({ socketId }) => socketId).filter(Boolean),
    message: { ...content, id: randomUUID(), hubId: hub.id, playerId: player.id, pseudo: player.pseudo },
  };
}

function createHub(socketId, pseudo, accountId, tracked = false, avatarStyle, avatarPhotoId, rating) {
  if (findPlayerHub(socketId)) return null;
  const host = newPlayer(socketId, pseudo, true, accountId, avatarStyle, avatarPhotoId);
  host.rating = rating;
  const hub = {
    id: randomUUID(),
    ...(tracked && { tracked: true }),
    name: `Hub de ${pseudo}`,
    ...(accountId && { creatorAvatar: { id: accountId, style: avatarStyle, photoId: avatarPhotoId } }),
    hostId: host.id,
    hostPseudo: pseudo,
    players: [host],
    maxPlayers: 6,
    gameStarted: false,
    gameFinished: false,
    gameNumber: 1,
    createdAt: Date.now(),
    hostPause: null,
    clockVersion: 0,
    variants: { sixCards: false, infinitePose: false, plusMinusOne: false, jokerPlus: false },
    endThreshold: 100,
  };
  hubs.set(hub.id, hub);
  return membership(hub, host);
}

function joinHub(hubId, socketId, pseudo, accountId, avatarStyle, avatarPhotoId, rating, approved = false, token, friendHostId) {
  const existing = findPlayerHub(socketId);
  if (existing) return existing.hub.id === hubId ? membership(existing.hub, existing.player) : null;

  const hub = hubs.get(hubId);
  const returning = hub && returningPlayer(hub, { id: accountId, pseudo }, token);
  if (!hub || hub.gameFinished || hub.players.length >= hub.maxPlayers ||
      (hub.isPrivate && !returning && (!approved || hub.gameStarted)) ||
      (hub.isFriendsOnly && !returning && (!accountId || friendHostId !== hub.hostId)) ||
      (accountId && hub.players.some((player) => player.accountId === accountId))) return null;
  const player = returning
    ? { ...returning, socketId, pseudo, connected: true, isHost: false,
      connectionVersion: returning.connectionVersion + 1, avatarStyle, avatarPhotoId }
    : newPlayer(socketId, pseudo, false, accountId, avatarStyle, avatarPhotoId);
  player.rating = rating;
  hub.players.push(player);
  if (hub.gameAliases && !Object.hasOwn(hub.gameAliases, player.id)) {
    hub.gameAliases = { ...hub.gameAliases, [player.id]: chooseGameAlias(hub.gameAliases) };
  }
  if (returning) departedPlayers.get(hub).delete(returning.token);
  return membership(hub, player);
}

function updateHubSettings(socketId, settings) {
  const current = findPlayerHub(socketId);
  if (!current?.player.isHost || current.hub.gameStarted) return null;
  const { hub } = current;
  const threshold = settings?.endThreshold;
  if (!endThresholds.includes(threshold)) return null;

  hub.variants = {
    sixCards: Boolean(settings.variants?.sixCards),
    infinitePose: Boolean(settings.variants?.infinitePose),
    plusMinusOne: Boolean(settings.variants?.plusMinusOne),
    jokerPlus: Boolean(settings.variants?.jokerPlus),
  };
  hub.endThreshold = threshold;
  if (settings.isPrivate === true) hub.isPrivate = true;
  if (settings.isPrivate === false) delete hub.isPrivate;
  if (settings.isAnonymous === true) hub.isAnonymous = true;
  if (settings.isAnonymous === false) delete hub.isAnonymous;
  if (settings.isFriendsOnly === true && current.player.accountId) hub.isFriendsOnly = true;
  if (settings.isFriendsOnly === false) delete hub.isFriendsOnly;
  if (settings.extraBotDiscardDelay === true) hub.extraBotDiscardDelay = true;
  if (settings.extraBotDiscardDelay === false) delete hub.extraBotDiscardDelay;
  return getPublicHub(hub);
}

function addHubBot(socketId, hubId, profiles = []) {
  const current = findPlayerHub(socketId);
  if (!current?.player.isHost || current.hub.id !== hubId || current.hub.gameStarted) return false;
  const { hub } = current;
  if (hub.players.length >= hub.maxPlayers) return false;
  let number = 1;
  while (hub.players.some(({ pseudo }) => pseudo === `Bot ${number}`)) number++;
  const candidates = profiles.filter(({ id }) => !hub.players.some(({ accountId }) => accountId === id));
  const profile = candidates[Math.floor(Math.random() * candidates.length)];
  hub.players.push({
    id: randomUUID(), pseudo: profile?.name ?? `Bot ${number}`,
    ...(profile && { accountId: profile.id, rating: profile.rating, avatarStyle: profile.avatarStyle }),
    isHost: false, isBot: true, connected: true, connectionVersion: 0,
  });
  return true;
}

function removePlayer(socketId, allowReturn = false) {
  const current = findPlayerHub(socketId);
  if (!current) return null;
  const { hub, player } = current;
  if (player.isHost) {
    hubs.delete(hub.id);
    return { hubId: hub.id, deleted: true };
  }
  if (allowReturn && hub.gameStarted && !hub.gameFinished) reserveReturn(hub, player);
  hub.players.splice(hub.players.indexOf(player), 1);
  return { hubId: hub.id, deleted: false };
}

function removeHubGuest(socketId, hubId, playerId) {
  const current = findPlayerHub(socketId);
  if (!current?.player.isHost || current.hub.id !== hubId || current.hub.gameFinished) return null;
  const { hub } = current;
  const index = hub.players.findIndex(({ id, isHost }) => id === playerId && !isHost);
  if (index === -1) return null;
  const [guest] = hub.players.splice(index, 1);
  return { socketId: guest.socketId };
}

function interruptHub(socketId, hubId) {
  const current = findPlayerHub(socketId);
  if (!current?.player.isHost || current.hub.id !== hubId || !current.hub.gameStarted) {
    return null;
  }
  const socketIds = current.hub.players.map((player) => player.socketId).filter(Boolean);
  hubs.delete(hubId);
  return socketIds;
}

function nextHumanHost(hub) {
  return hub.players.find(({ isHost, isBot, connected, socketId }) => !isHost && !isBot && connected && socketId);
}

function promoteHost(current, successor, now = Date.now()) {
  const { hub, player } = current;
  if (!player.isHost || successor !== nextHumanHost(hub) || !successor) return false;
  hub.players.splice(hub.players.indexOf(player), 1);
  successor.isHost = true;
  reserveReturn(hub, player);
  hub.hostId = successor.id;
  hub.hostPseudo = successor.pseudo;
  hub.clockVersion++;
  hub.hostPause = { startedAt: now, until: now + HOST_GRACE_MS, transfer: true };
  if (hub.manualPause) delete hub.manualPause.resumeAt;
  return true;
}

function disconnectPlayer(socketId, now = Date.now()) {
  const current = findPlayerHub(socketId);
  if (!current || !current.hub.gameStarted) return removePlayer(socketId);
  const { hub, player } = current;
  player.socketId = null;
  player.connected = false;
  if (player.isHost) {
    hub.hostPause ??= { startedAt: now, until: now + HOST_GRACE_MS };
    if (hub.manualPause) delete hub.manualPause.resumeAt;
    return { hubId: hub.id, pauseUntil: hub.hostPause.until };
  }
  return { hubId: hub.id };
}

function expireHostPause(hubId, pauseUntil, now = Date.now()) {
  const hub = hubs.get(hubId);
  if (!hub?.hostPause || hub.hostPause.until !== pauseUntil || now < pauseUntil) return false;
  hubs.delete(hubId);
  return true;
}

function resumeHub(socketId, request, now = Date.now(), accountId) {
  const { hubId, token, hasHostState } = request ?? {};
  if (typeof hubId !== "string" || typeof token !== "string" || token.length !== 43) return null;
  const hub = hubs.get(hubId);
  const player = hub?.players.find((entry) => entry.token === token);
  if (!player || player.accountId !== accountId || (hub.hostPause && now >= hub.hostPause.until) ||
      (player.isHost && hub.gameStarted && hasHostState !== true && !hub.hostPause?.transfer)) return null;

  const current = findPlayerHub(socketId);
  if (current && current.player !== player) return null;
  const previousSocketId = player.socketId === socketId ? null : player.socketId;
  if (player.socketId !== socketId) {
    if (previousSocketId && player.isHost && hub.gameStarted) {
      hub.hostPause ??= { startedAt: now, until: now + HOST_GRACE_MS };
      if (hub.manualPause) delete hub.manualPause.resumeAt;
    }
    player.socketId = socketId;
    player.connected = true;
    player.connectionVersion++;
  }
  return { ...membership(hub, player), previousSocketId };
}

function completeHostResume(socketId, now = Date.now()) {
  const current = findPlayerHub(socketId);
  if (!current?.player.isHost || !current.hub.hostPause || now >= current.hub.hostPause.until) return false;
  current.hub.hostPause = null;
  current.hub.clockVersion++;
  return true;
}

function changeManualPause(socketId, request, now = Date.now()) {
  const current = findPlayerHub(socketId);
  const hub = current?.hub;
  if (!current?.player.isHost || hub.id !== request?.hubId || hub.gameNumber !== request.gameNumber ||
      !hub.gameStarted || hub.gameFinished || hub.hostPause) return null;
  if (request.action === "pause" && !hub.manualPause) {
    hub.manualPause = { startedAt: now };
  } else if (request.action === "resume" && hub.manualPause && hub.manualPause.resumeAt === undefined) {
    hub.manualPause.resumeAt = now + pauseResumeMs;
  } else return null;
  return hub;
}

function finishManualResume(hub, resumeAt, now = Date.now()) {
  if (hubs.get(hub.id) !== hub || hub.manualPause?.resumeAt !== resumeAt || now < resumeAt) return false;
  delete hub.manualPause;
  hub.clockVersion++;
  return true;
}

function startHubGame(socketId, request) {
  const current = findPlayerHub(socketId);
  if (!current?.player.isHost) return { error: "Seul le créateur peut lancer la partie." };
  const { hub } = current;
  if (hub.gameStarted) return { error: "La partie est déjà lancée." };
  if (hub.players.length < 2) return { error: "Il faut au moins 2 joueurs pour commencer." };

  const { cardCounts, variants, endThreshold } = request ?? {};
  const cardsPerPlayer = hub.variants.sixCards ? 6 : 4;
  const settingsMatch = request?.hubId === hub.id && endThreshold === hub.endThreshold &&
    request.isAnonymous === hub.isAnonymous &&
    Object.keys(hub.variants).every((key) => variants?.[key] === hub.variants[key]);
  const countsMatch = cardCounts && typeof cardCounts === "object" && !Array.isArray(cardCounts) &&
    Object.keys(cardCounts).length === hub.players.length &&
    hub.players.every(({ id }) => Object.hasOwn(cardCounts, id) && cardCounts[id] === cardsPerPlayer);
  if (!settingsMatch || !countsMatch) {
    return { error: "La distribution ne correspond plus au Hub. Réessaie de lancer la partie." };
  }

  hub.initialCardCounts = Object.fromEntries(hub.players.map(({ id }) => [id, cardCounts[id]]));
  hub.memorizationEndsAt = Date.now() + dealingMs + memorizationMs;
  hub.gameStarted = true;
  startGameAliases(hub);
  return { hub: getPublicHub(hub) };
}

function restartHubGame(socketId, request) {
  const current = findPlayerHub(socketId);
  if (!current?.player.isHost || current.hub.id !== request?.hubId) return false;
  const { hub } = current;
  if (!hub.gameFinished || hub.hostPause || hub.gameNumber !== request.gameNumber ||
      hub.players.filter(({ connected }) => connected).length < 2) return false;

  const keys = Object.keys(hub.variants);
  const endThreshold = request.endThreshold === undefined ? hub.endThreshold : request.endThreshold;
  if (!endThresholds.includes(endThreshold) || !keys.every((key) => typeof request.variants?.[key] === "boolean")) return false;
  hub.variants = Object.fromEntries(keys.map((key) => [key, request.variants[key]]));
  hub.endThreshold = endThreshold;
  const cardsPerPlayer = hub.variants.sixCards ? 6 : 4;
  hub.initialCardCounts = Object.fromEntries(hub.players.map(({ id }) => [id, cardsPerPlayer]));
  hub.memorizationEndsAt = Date.now() + dealingMs + memorizationMs;
  hub.gameFinished = false;
  delete hub.manualPause;
  delete hub.roundRating;
  publishedVariantRounds.delete(hub);
  hub.gameNumber++;
  hub.clockVersion++;
  startGameAliases(hub);
  return true;
}

function finishHubGame(socketId, gameNumber) {
  const current = findPlayerHub(socketId);
  if (!current?.player.isHost || !current.hub.gameStarted || current.hub.gameFinished ||
      current.hub.gameNumber !== gameNumber) return false;
  current.hub.gameFinished = true;
  delete current.hub.manualPause;
  return true;
}

function findPeerRoute(socketId, request) {
  const { hubId, recipientId, senderVersion, recipientVersion, negotiationId } = request ?? {};
  if (typeof negotiationId !== "string" || !negotiationId.length || negotiationId.length > 64) return null;
  const current = findPlayerHub(socketId);
  if (!current || current.hub.id !== hubId || current.player.connectionVersion !== senderVersion) return null;
  const sender = current.player;
  const recipient = current.hub.players.find(({ id }) => id === recipientId);
  if (!recipient?.socketId || sender.isHost === recipient.isHost || recipient.connectionVersion !== recipientVersion) return null;
  return {
    socketId: recipient.socketId,
    isHost: sender.isHost,
    signal: { hubId, senderId: sender.id, senderVersion, recipientVersion, negotiationId },
  };
}

function resolvePeerRelay(socketId, request) {
  const { type, sdp } = request?.description ?? {};
  if (typeof sdp !== "string" || sdp.length === 0 || sdp.length > 65_536) return null;
  const route = findPeerRoute(socketId, request);
  if (!route || type !== (route.isHost ? "answer" : "offer")) return null;
  return { socketId: route.socketId, signal: { ...route.signal, description: { type, sdp } } };
}

function resolveEncryptedRelay(socketId, request) {
  const route = findPeerRoute(socketId, request);
  if (!route) return null;
  const { type, publicKey, sequence, ciphertext } = request?.body ?? {};
  let body;
  if (type === (route.isHost ? "answer" : "offer") && typeof publicKey === "string" &&
      /^[A-Za-z0-9+/]{87}=$/.test(publicKey)) {
    body = { type, publicKey };
  } else if (type === "data" && Number.isSafeInteger(sequence) && sequence >= 0 &&
      typeof ciphertext === "string" && ciphertext.length >= 24 && ciphertext.length <= 12_000 &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(ciphertext)) {
    body = { type, sequence, ciphertext };
  } else return null;
  return { socketId: route.socketId, signal: { ...route.signal, body } };
}

module.exports = {
  guestNameInUse, withPlayerName, returningPlayer, publishRoundVariants,
  findPlayerHub, getHub: (id) => hubs.get(id),
  getActiveMatchIds: () => [...hubs.values()].filter((hub) => hub.gameStarted).map((hub) => `${hub.id}:${hub.gameNumber}`),
  getAllHubs, privateHubMembers, createHub, joinHub, updateHubSettings, startHubGame, removePlayer,
  disconnectPlayer, resumeHub, completeHostResume, expireHostPause, resolvePeerRelay, changeManualPause, finishManualResume,
  finishHubGame, restartHubGame, resolveEncryptedRelay,
  addHubBot, removeHubGuest, interruptHub, relayLobbyMessage, applyRoundRating, nextHumanHost, promoteHost,
};
