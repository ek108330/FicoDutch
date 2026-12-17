const assert = require("node:assert/strict");
const { test } = require("node:test");
const { dealingMs, memorizationMs, roundStartMs } = require("../shared/roundTiming.json");
const {
  addHubBot, completeHostResume, createHub, disconnectPlayer, expireHostPause, finishHubGame, getAllHubs, getHub, interruptHub, joinHub,
  relayLobbyMessage, removeHubGuest, removePlayer, resolveEncryptedRelay, resolvePeerRelay, restartHubGame, resumeHub, startHubGame, updateHubSettings,
  changeManualPause, finishManualResume, openRoundResults, publishRoundVariants, readHubChat, scheduleFirstRound, toggleRoundOption,
  lockNextRound, cancelNextRound, findPlayerHub, undoJoiningSeat, promoteHost, removeSeat, relayLobbyTyping, watchLobbyTyping, listHubs, getLastRoundBots,
  canContinueAlone,
} = require("./hubManager");

test.afterEach(() => {
  for (const hub of listHubs()) {
    for (const player of [...hub.players].reverse()) removeSeat(hub, player);
  }
});

function openTable(t, hostSocket, guestSocket) {
  const { hub, session: host } = createHub(hostSocket, "Alice");
  const { session: guest } = joinHub(hub.id, guestSocket, "Bob");
  t.after(() => removePlayer(hostSocket));
  const request = {
    hubId: hub.id,
    cardCounts: { [host.playerId]: 4, [guest.playerId]: 4 },
    variants: hub.variants,
    endThreshold: hub.endThreshold,
  };
  return { hub, host, guest, request };
}

test("seul un départ libère la reprise avec un bot et le prochain lancement se verrouille une fois", (t) => {
  const { hub, guest, request } = openTable(t, "solo-host", "solo-guest");
  assert.ok(startHubGame("solo-host", request));
  const internal = getHub(hub.id);
  const attempt = { hubId: hub.id, gameNumber: 1, roundNumber: 1 };
  openRoundResults("solo-host", attempt);
  disconnectPlayer("solo-guest");
  assert.equal(canContinueAlone(internal, findPlayerHub("solo-host").player), false);
  assert.equal(lockNextRound("solo-host", attempt, true), null);
  assert.ok(resumeHub("solo-guest", { hubId: hub.id, token: guest.token }));
  removePlayer("solo-guest", true);
  assert.equal(canContinueAlone(internal, findPlayerHub("solo-host").player), true);
  assert.equal(lockNextRound("solo-host", attempt), null);
  assert.ok(lockNextRound("solo-host", attempt, true));
  assert.equal(lockNextRound("solo-host", attempt, true), null);
  assert.equal(internal.players.length, 1);
});

function signal(hubId, recipient, type, senderVersion = 1, recipientVersion = 1) {
  return {
    hubId, recipientId: recipient.playerId, senderVersion, recipientVersion,
    negotiationId: "test", description: { type, sdp: "v=0" },
  };
}

test("le bilan garde les bots de la dernière manche jouée, indépendamment des réglages suivants", () => {
  const socket = "last-round-bots";
  const { hub: lobby } = createHub(socket, "Alice");
  const hub = getHub(lobby.id);
  const first = { hubId: hub.id, gameNumber: 1, roundNumber: 1, variants: hub.variants };
  assert.equal(addHubBot(socket, hub.id), true);
  assert.equal(addHubBot(socket, hub.id), true);
  const cardCounts = Object.fromEntries(hub.players.map(({ id }) => [id, 4]));
  assert.ok(startHubGame(socket, { ...first, cardCounts, endThreshold: hub.endThreshold }).hub);
  assert.equal(getLastRoundBots(hub), undefined);
  assert.equal(openRoundResults(socket, first), true);
  assert.equal(toggleRoundOption(socket, { ...first, option: "botDifficulty" }), true);
  assert.equal(addHubBot(socket, hub.id), true);
  assert.deepEqual(getLastRoundBots(hub), [{ engine: "standard-v2", count: 2 }]);
  const second = { ...first, roundNumber: 2 };
  assert.equal(publishRoundVariants(socket, second), true);
  assert.deepEqual(getLastRoundBots(hub), [{ engine: "standard-v2", count: 2 }]);
  assert.equal(openRoundResults(socket, second), true);
  assert.equal(toggleRoundOption(socket, { ...second, option: "botDifficulty" }), true);
  assert.deepEqual(getLastRoundBots(hub), [{ engine: "standard", count: 3 }]);
});

test("le Hub garde le mode anonyme et les vrais pseudos lors des lancements et reconnexions", (t) => {
  const host = "anonymous-host";
  const guest = "anonymous-guest";
  const { hub, session } = createHub(host, "NomHote", "compte-hote", true, 3, 50);
  t.after(() => removePlayer(host));
  const joined = joinHub(hub.id, guest, "NomInvite", "compte-invite", 7, 60);
  const settings = { variants: hub.variants, endThreshold: hub.endThreshold };
  updateHubSettings(host, { ...settings, isAnonymous: true, isFriendsOnly: true });
  const listing = getAllHubs().find(({ id }) => id === hub.id);
  assert.equal(listing.name, "Hub de NomHote");
  assert.equal(listing.isFriendsOnly, true);
  assert.equal(listing.tracked, true);
  assert.equal(listing.isAnonymous, true);
  assert.deepEqual(listing.players, joined.hub.players);
  assert.equal(relayLobbyMessage(guest, { hubId: hub.id, kind: "text", text: "Salut" }).message.pseudo, "NomInvite");

  const request = { ...settings, hubId: hub.id, cardCounts: Object.fromEntries(listing.players.map(({ id }) => [id, 4])) };
  assert.ok(startHubGame(host, request).error);
  const started = startHubGame(host, { ...request, isAnonymous: true }).hub;
  assert.equal(started.isAnonymous, true);
  assert.equal(started.name, hub.name);
  assert.deepEqual(started.players, listing.players);
  disconnectPlayer(guest);
  assert.equal(resumeHub("anonymous-resumed", joined.session, Date.now(), "compte-hote"), null);
  const resumed = resumeHub("anonymous-resumed", joined.session, Date.now(), "compte-invite");
  assert.equal(resumed.hub.isAnonymous, true);
  assert.equal(resumed.hub.players.find(({ id }) => id === joined.session.playerId).pseudo, "NomInvite");
  const late = joinHub(hub.id, "anonymous-late", "NouvelInvite", "compte-late", undefined, undefined,
    false, undefined, session.playerId);
  assert.equal(late.hub.players.find(({ id }) => id === late.session.playerId).pseudo, "NouvelInvite");

  assert.ok(finishHubGame(host, 1));
  assert.ok(restartHubGame(host, { hubId: hub.id, gameNumber: 1, variants: hub.variants }));
  const restarted = getAllHubs().find(({ id }) => id === hub.id);
  assert.equal(restarted.isAnonymous, true);
  assert.equal(restarted.gameNumber, 2);
});

test("le Hub privé rend sa place au joueur qui est parti et publie les variantes actives", (t) => {
  const host = "return-host";
  const { hub, session } = createHub(host, "Alice");
  t.after(() => removePlayer(host));
  const { session: guest } = joinHub(hub.id, "return-guest", "Bob");
  updateHubSettings(host, { variants: hub.variants, endThreshold: 100, isPrivate: true });
  assert.ok(startHubGame(host, { hubId: hub.id, endThreshold: 100, variants: hub.variants,
    cardCounts: { [session.playerId]: 4, [guest.playerId]: 4 } }).hub);
  assert.ok(removePlayer("return-guest", true));
  assert.equal(joinHub(hub.id, "return-wrong", "Bob"), null);
  const returned = joinHub(hub.id, "return-guest", "Bob", undefined, undefined, undefined, false, guest.token);
  assert.deepEqual(returned.session, guest);
  assert.equal(returned.hub.players.find(({ id }) => id === guest.playerId).connectionVersion, 2);
  const request = { hubId: hub.id, gameNumber: 1, roundNumber: 2, variants: { ...hub.variants, sixCards: true } };
  assert.equal(publishRoundVariants("return-guest", request), false);
  assert.equal(publishRoundVariants(host, request), true);
  assert.equal(publishRoundVariants(host, { ...request, variants: hub.variants }), false);
  assert.equal(removeHubGuest(host, hub.id, guest.playerId).socketId, "return-guest");
  assert.equal(joinHub(hub.id, "return-guest", "Bob", undefined, undefined, undefined, false, guest.token), null);
});

test("seul l’hôte déclenche la pause et la reprise après trois secondes", (t) => {
  const hostSocket = "manual-host";
  const guestSocket = "manual-guest";
  const { hub, request } = openTable(t, hostSocket, guestSocket);
  const pause = { hubId: hub.id, gameNumber: hub.gameNumber, action: "pause" };
  const resume = { ...pause, action: "resume" };
  assert.equal(changeManualPause(hostSocket, pause, 1_000), null);
  assert.ok(startHubGame(hostSocket, request).hub);
  assert.equal(changeManualPause(guestSocket, pause, 1_000), null);
  const table = changeManualPause(hostSocket, pause, 1_000);
  assert.deepEqual(table.manualPause, { startedAt: 1_000 });
  assert.equal(changeManualPause(guestSocket, resume, 3_000), null);
  assert.equal(changeManualPause(hostSocket, resume, 3_000).manualPause.resumeAt, 6_000);
  assert.equal(changeManualPause(hostSocket, resume, 4_000), null);
  assert.equal(finishManualResume(table, 6_000, 5_999), false);
  assert.equal(finishManualResume(table, 6_000, 6_000), true);
  assert.equal(table.manualPause, undefined);
  assert.equal(table.clockVersion, 1);

  changeManualPause(hostSocket, pause, 7_000);
  changeManualPause(hostSocket, resume, 8_000);
  disconnectPlayer(hostSocket, 9_000);
  assert.equal(finishManualResume(table, 11_000, 11_000), false);
  assert.deepEqual(table.manualPause, { startedAt: 7_000 });
  assert.equal(table.hostPause.startedAt, 9_000);
  t.after(() => expireHostPause(hub.id, table.hostPause.until, table.hostPause.until));
});

test("seul l’hôte peut ajouter des bots dans les places libres de son Hub", (t) => {
  const { hub } = openTable(t, "bot-host", "bot-guest");
  assert.equal(addHubBot("bot-guest", hub.id), false);
  assert.equal(addHubBot("bot-host", "autre-hub"), false);
  for (let i = 0; i < 4; i++) assert.equal(addHubBot("bot-host", hub.id), true);
  assert.equal(addHubBot("bot-host", hub.id), false);
  assert.equal(joinHub(hub.id, "bot-overflow", "Chloe"), null);
  const full = getAllHubs().find(({ id }) => id === hub.id);
  const bots = full.players.filter(({ isBot }) => isBot);
  assert.deepEqual(bots.map(({ pseudo }) => pseudo), ["Bot 1", "Bot 2", "Bot 3", "Bot 4"]);
  assert.equal(new Set(bots.map(({ id }) => id)).size, 4);
  assert.equal(bots.some((bot) => "token" in bot || "socketId" in bot), false);
  assert.equal(resolvePeerRelay("bot-host", signal(hub.id, { playerId: bots[0].id }, "answer", 1, 0)), null);
  assert.ok(removeHubGuest("bot-host", hub.id, bots[0].id));
  const participants = full.players.filter(({ id }) => id !== bots[0].id);
  const cardCounts = Object.fromEntries(participants.map(({ id }) => [id, 4]));
  assert.ok(startHubGame("bot-host", { hubId: hub.id, cardCounts, variants: hub.variants, endThreshold: hub.endThreshold }).hub);
  assert.equal(addHubBot("bot-host", hub.id), true);
  assert.equal(addHubBot("bot-host", hub.id), false);
  assert.equal(getHub(hub.id).players.at(-1).isBot, true);
  assert.equal(cardCounts[getHub(hub.id).players.at(-1).id], undefined);
});

test("un bot nommé reste au Hub entre deux parties et ne porte aucun compte ni RN", () => {
  const socket = "bot-temp-host";
  const { hub } = createHub(socket, "Alice");
  assert.ok(addHubBot(socket, hub.id, true));
  const bot = getHub(hub.id).players.find(({ isBot }) => isBot);
  assert.ok(bot.botIndex >= 15);
  assert.ok(bot.canonicalName);
  assert.equal(bot.accountId, undefined);
  assert.equal(bot.rating, undefined);
  const cardCounts = Object.fromEntries(getHub(hub.id).players.map(({ id }) => [id, 4]));
  const config = { hubId: hub.id, gameNumber: 1, variants: hub.variants, endThreshold: hub.endThreshold };
  assert.ok(startHubGame(socket, { ...config, cardCounts }).hub);
  assert.ok(finishHubGame(socket, 1));
  assert.ok(restartHubGame(socket, config));
  assert.equal(getHub(hub.id).players.find(({ isBot }) => isBot), bot);
  assert.deepEqual(interruptHub(socket, hub.id), [socket]);
  assert.equal(getHub(hub.id), undefined);
});

test("un ami vérifié prend la place d’un bot uniquement à la fin de la manche", (t) => {
  const { hub, session } = createHub("friend-seat-host", "Alice", "owner");
  t.after(() => removePlayer("friend-seat-host"));
  for (let index = 0; index < 5; index++) assert.equal(addHubBot("friend-seat-host", hub.id), true);
  const live = getHub(hub.id);
  const [originalBot] = live.players.filter(({ isBot }) => isBot);
  const cardCounts = Object.fromEntries(live.players.map(({ id }) => [id, 4]));
  assert.ok(startHubGame("friend-seat-host", { hubId: hub.id, cardCounts, variants: hub.variants, endThreshold: hub.endThreshold }).hub);
  const join = (hostId, approved = false) => joinHub(hub.id, "friend-seat-guest", "Benoit", "friend", undefined,
    undefined, approved, undefined, hostId, true);
  const pending = join(session.playerId);
  assert.equal(pending.replacedBot, undefined);
  assert.ok(pending.hub.players.find(({ id }) => id === pending.session.playerId).waitingForBot);
  assert.ok(live.players.includes(originalBot));
  assert.equal(pending.hub.initialCardCounts[pending.session.playerId], undefined);
  removePlayer("friend-seat-guest");
  assert.equal(openRoundResults("friend-seat-host", { hubId: hub.id, gameNumber: 1, roundNumber: 1 }), true);
  assert.equal(join("another-hub"), null);
  live.isPrivate = true;
  assert.equal(join(session.playerId), null);
  const replacement = join(session.playerId, true);
  assert.equal(replacement.replacedBot.id, originalBot.id);
  assert.equal(replacement.hub.players.length, hub.maxPlayers);
  assert.equal(replacement.hub.players.filter(({ isBot }) => isBot).length, 4);
  assert.equal(replacement.hub.initialCardCounts[originalBot.id], 4);
  assert.equal(replacement.hub.initialCardCounts[replacement.session.playerId], undefined);
});

test("seul l’hôte peut publier la distribution pour les joueurs et paramètres courants", (t) => {
  const { host, guest, request } = openTable(t, "host", "guest");

  assert.ok(startHubGame("guest", request).error);
  assert.ok(startHubGame("host", { ...request, cardCounts: { [host.playerId]: 4, formerGuest: 4 } }).error);
  assert.ok(startHubGame("host", { ...request, cardCounts: { ...request.cardCounts, [guest.playerId]: 6 } }).error);

  const updated = updateHubSettings("host", {
    ...request,
    variants: { ...request.variants, jokerPlus: true },
  });
  assert.equal(updated.gameStarted, false);
  assert.ok(startHubGame("host", request).error);

  const result = startHubGame("host", { ...request, variants: updated.variants });
  assert.deepEqual(result.hub, {
    ...updated,
    status: "in-progress",
    gameStarted: true,
    gameUiVersion: 2,
    initialCardCounts: request.cardCounts,
  });
  scheduleFirstRound(getHub(result.hub.id), 1_000);
  assert.equal(getHub(result.hub.id).memorizationEndsAt, 1_000 + roundStartMs + dealingMs + memorizationMs);
  assert.ok(startHubGame("host", request).error);
});

test("les choix d’options de l’hôte s’appliquent à la manche suivante et à la relance", (t) => {
  const { hub, request } = openTable(t, "options-host", "options-guest");
  const live = getHub(hub.id);
  const results = { hubId: hub.id, gameNumber: 1, roundNumber: 1 };
  const privateOption = { ...results, option: "isPrivate" };
  const lobbyDifficulty = { hubId: hub.id, gameNumber: 1, option: "botDifficulty" };
  assert.equal(toggleRoundOption("options-guest", lobbyDifficulty), false);
  assert.equal(live.botDifficulty, "standard-v2");
  for (const level of ["standard", "expert", "beginner", "easy", "standard-v2"]) {
    assert.equal(toggleRoundOption("options-host", lobbyDifficulty), true);
    assert.equal(live.botDifficulty, level);
  }
  assert.ok(startHubGame("options-host", request).hub);
  assert.equal(toggleRoundOption("options-host", privateOption), false);
  assert.equal(toggleRoundOption("options-host", lobbyDifficulty), false);
  assert.equal(openRoundResults("options-host", results), true);
  assert.equal(toggleRoundOption("options-guest", privateOption), false);
  assert.equal(toggleRoundOption("options-host", { ...privateOption, roundNumber: 2 }), false);
  assert.equal(toggleRoundOption("options-host", { ...privateOption, option: "isFriendsOnly" }), false);
  assert.equal(toggleRoundOption("options-host", { ...privateOption, option: "__proto__" }), false);
  assert.equal(toggleRoundOption("options-host", privateOption), true);
  assert.equal(live.nextOptions.isPrivate, true);
  assert.equal(toggleRoundOption("options-host", privateOption), true);
  assert.equal(live.nextOptions.isPrivate, false);
  const difficulty = { ...results, option: "botDifficulty" };
  for (const level of ["standard", "expert", "beginner"]) {
    assert.equal(toggleRoundOption("options-host", difficulty), true);
    assert.equal(live.nextOptions.botDifficulty, level);
  }
  const ranking = { ...results, option: "isUnranked" };
  assert.equal(toggleRoundOption("options-host", ranking), true);
  assert.equal(live.isUnranked, undefined);
  assert.equal(lockNextRound("options-guest", results), null);
  assert.deepEqual(lockNextRound("options-host", results), { isUnranked: true });
  assert.equal(toggleRoundOption("options-host", ranking), false);
  assert.equal(cancelNextRound("options-guest", results), false);
  assert.equal(cancelNextRound("options-host", results), true);
  assert.deepEqual(lockNextRound("options-host", results), { isUnranked: true });
  assert.equal(live.botDifficulty, "standard-v2");
  assert.equal(publishRoundVariants("options-host", { ...results, roundNumber: 2, variants: hub.variants }), true);
  assert.equal(live.botDifficulty, "beginner");
  assert.equal(live.isUnranked, true);
  assert.equal(live.startingRound, undefined);
  assert.equal(live.isPrivate, undefined);
  assert.equal(live.nextOptions, undefined);

  assert.equal(openRoundResults("options-host", { ...results, roundNumber: 2 }), true);
  assert.equal(finishHubGame("options-host", 1), true);
  assert.equal(toggleRoundOption("options-host", { ...privateOption, roundNumber: 2 }), true);
  assert.equal(restartHubGame("options-host", { ...results, variants: hub.variants }), true);
  assert.equal(live.isPrivate, true);
  assert.equal(live.botDifficulty, "beginner");
  assert.equal(live.nextOptions, undefined);
});

test("la signalisation WebRTC se limite à l’hôte et à chaque invité de son Hub", (t) => {
  const { hub, host, guest } = openTable(t, "signal-host", "signal-guest");
  const { session: other } = createHub("other-host", "Chloe");
  t.after(() => removePlayer("other-host"));
  const { session: next } = joinHub(hub.id, "next-guest", "Dan");
  const offer = resolvePeerRelay("signal-guest", signal(hub.id, host, "offer"));
  assert.equal(offer.socketId, "signal-host");
  assert.equal(offer.signal.senderId, guest.playerId);
  assert.equal(resolvePeerRelay("signal-host", signal(hub.id, guest, "answer")).socketId, "signal-guest");
  assert.equal(resolvePeerRelay("signal-host", signal(hub.id, guest, "offer")), null);
  assert.equal(resolvePeerRelay("signal-host", signal(hub.id, guest, "cards")), null);
  assert.equal(resolvePeerRelay("signal-guest", signal(hub.id, next, "offer")), null);
  assert.equal(resolvePeerRelay("signal-host", signal(hub.id, other, "answer")), null);
  removePlayer("signal-guest");
  assert.equal(resolvePeerRelay("signal-host", signal(hub.id, guest, "answer")), null);
});

test("un invité retrouve sa place avec son jeton privé et une nouvelle version de connexion", (t) => {
  const { hub, host, guest, request } = openTable(t, "resume-host", "resume-guest");
  startHubGame("resume-host", request);
  disconnectPlayer("resume-guest");
  const publicHub = () => getAllHubs().find(({ id }) => id === hub.id);
  const disconnected = publicHub().players.find(({ id }) => id === guest.playerId);
  assert.equal(disconnected.connected, false);
  assert.equal(publicHub().hostPause, null);
  assert.equal(JSON.stringify(publicHub()).includes(guest.token), false);
  assert.equal(JSON.stringify(publicHub()).includes("resume-guest"), false);
  assert.equal(resumeHub("guest-retry", { ...guest, token: "x".repeat(43) }), null);

  const resumed = resumeHub("guest-retry", guest);
  assert.equal(resumed.session.playerId, guest.playerId);
  assert.equal(resumed.hub.players.find(({ id }) => id === guest.playerId).connectionVersion, 2);
  assert.equal(resumed.hub.players.find(({ id }) => id === guest.playerId).connected, true);
  assert.equal(resolvePeerRelay("resume-guest", signal(hub.id, host, "offer", 2)), null);
  assert.equal(resolvePeerRelay("guest-retry", signal(hub.id, host, "offer")), null);
  assert.equal(resolvePeerRelay("guest-retry", signal(hub.id, host, "offer", 2)).socketId, "resume-host");
  assert.equal(resolvePeerRelay("resume-host", signal(hub.id, guest, "answer")), null);
  removePlayer("guest-retry");
  assert.equal(resumeHub("guest-retry", guest), null);
});

test("le retour de l’hôte valide une nouvelle horloge et une pause expirée ferme la table", (t) => {
  const { hub, host, guest, request } = openTable(t, "pause-host", "pause-guest");
  t.after(() => removePlayer("returned-host"));
  startHubGame("pause-host", request);
  assert.equal(disconnectPlayer("pause-host", 1_000).pauseUntil, 121_000);
  assert.equal(expireHostPause(hub.id, 121_000, 120_999), false);
  assert.equal(resumeHub("returned-host", host, 2_000), null);
  assert.equal(completeHostResume("pause-guest", 2_000), false);

  const resumed = resumeHub("returned-host", { ...host, hasHostState: true }, 3_000);
  assert.deepEqual(resumed.hub.hostPause, { startedAt: 1_000, until: 121_000 });
  assert.equal(resumed.hub.clockVersion, 0);
  assert.equal(completeHostResume("returned-host", 4_000), true);
  const current = getAllHubs().find(({ id }) => id === hub.id);
  assert.equal(current.hostPause, null);
  assert.equal(current.clockVersion, 1);

  assert.equal(disconnectPlayer("returned-host", 5_000).pauseUntil, 125_000);
  assert.equal(expireHostPause(hub.id, 121_000, 125_000), false);
  assert.equal(resumeHub("late-host", { ...host, hasHostState: true }, 125_000), null);
  assert.equal(expireHostPause(hub.id, 125_000, 125_000), true);
  assert.equal(resumeHub("late-guest", guest, 125_000), null);
  assert.equal(getAllHubs().some(({ id }) => id === hub.id), false);
});

test("un Hub en cours réserve des places aux arrivants jusqu’à la limite de six joueurs", (t) => {
  const { hub, request } = openTable(t, "entry-host", "entry-guest");
  assert.equal(finishHubGame("entry-host", hub.gameNumber), false);
  startHubGame("entry-host", request);
  for (const name of ["Chloe", "Dana", "Eli", "Fiona"]) {
    const joined = joinHub(hub.id, name, name);
    assert.equal(joined.hub.gameStarted, true);
    assert.equal(joined.hub.initialCardCounts[joined.session.playerId], undefined);
  }
  assert.equal(joinHub(hub.id, "Gina", "Gina"), null);
  assert.equal(getAllHubs().find(({ id }) => id === hub.id).status, "full");
  assert.equal(removePlayer("Fiona").deleted, false);
  assert.equal(finishHubGame("entry-guest", hub.gameNumber), false);
  assert.equal(finishHubGame("entry-host", hub.gameNumber), true);
  assert.equal(finishHubGame("entry-host", hub.gameNumber), false);
  assert.equal(joinHub(hub.id, "Gina", "Gina"), null);
  assert.equal(getAllHubs().find(({ id }) => id === hub.id).status, "finished");
});

test("seul l’hôte peut relancer une partie terminée, avec les mêmes places et une nouvelle horloge", (t) => {
  const { hub, guest, request } = openTable(t, "restart-host", "restart-guest");
  const replay = { hubId: hub.id, gameNumber: hub.gameNumber, endThreshold: 200, variants: { ...hub.variants, sixCards: true } };
  assert.equal(restartHubGame("restart-host", replay), false);
  assert.ok(startHubGame("restart-host", request).hub);
  assert.equal(restartHubGame("restart-host", replay), false);
  const { session: late } = joinHub(hub.id, "restart-late", "Chloe");
  assert.equal(finishHubGame("restart-host", hub.gameNumber), true);
  assert.equal(restartHubGame("restart-guest", replay), false);
  assert.equal(restartHubGame("restart-host", { ...replay, variants: {} }), false);
  assert.equal(restartHubGame("restart-host", { ...replay, endThreshold: -1 }), false);
  disconnectPlayer("restart-guest");
  disconnectPlayer("restart-late");
  assert.equal(restartHubGame("restart-host", replay), false);
  assert.ok(resumeHub("restart-guest", guest));
  assert.equal(restartHubGame("restart-host", replay), true);
  assert.equal(restartHubGame("restart-host", replay), false);
  assert.equal(finishHubGame("restart-host", hub.gameNumber), false);
  const reopened = getAllHubs().find(({ id }) => id === hub.id);
  assert.equal(reopened.gameNumber, hub.gameNumber + 1);
  assert.equal(reopened.clockVersion, hub.clockVersion + 1);
  assert.equal(reopened.endThreshold, replay.endThreshold);
  assert.equal(reopened.gameFinished, false);
  assert.deepEqual(reopened.variants, replay.variants);
  assert.deepEqual(reopened.initialCardCounts, { [hub.hostId]: 6, [guest.playerId]: 6, [late.playerId]: 6 });
  assert.equal(finishHubGame("restart-host", reopened.gameNumber), true);
  assert.equal(restartHubGame("restart-host", replay), false);
  assert.ok(restartHubGame("restart-host", { hubId: hub.id, gameNumber: reopened.gameNumber, variants: replay.variants }));
  assert.equal(getAllHubs().find(({ id }) => id === hub.id).endThreshold, replay.endThreshold);
  assert.equal(interruptHub("restart-guest", hub.id), null);
  assert.deepEqual(interruptHub("restart-host", hub.id), ["restart-host", "restart-guest"]);
  assert.equal(getAllHubs().some(({ id }) => id === hub.id), false);
});

test("seul l’hôte peut retirer un invité de son Hub et sa session est révoquée", (t) => {
  const { hub, host, guest, request } = openTable(t, "manage-host", "manage-guest");
  const { session: outsider } = createHub("other-table-host", "Chloe");
  t.after(() => removePlayer("other-table-host"));
  assert.equal(removeHubGuest("manage-guest", hub.id, host.playerId), null);
  assert.equal(removeHubGuest("manage-host", hub.id, host.playerId), null);
  assert.equal(removeHubGuest("manage-host", outsider.hubId, outsider.playerId), null);
  assert.equal(removeHubGuest("other-table-host", hub.id, guest.playerId), null);
  assert.deepEqual(removeHubGuest("manage-host", hub.id, guest.playerId), { socketId: "manage-guest" });
  assert.equal(resumeHub("manage-guest", guest), null);

  const { session: replacement } = joinHub(hub.id, "returning-guest", "Bob");
  startHubGame("manage-host", { ...request, cardCounts: { [host.playerId]: 4, [replacement.playerId]: 4 } });
  disconnectPlayer("returning-guest");
  assert.deepEqual(removeHubGuest("manage-host", hub.id, replacement.playerId), { socketId: null });
  assert.equal(resumeHub("returning-guest", replacement), null);
});

test("seul l’hôte peut interrompre sa partie et fermer le Hub pour tous ses membres", (t) => {
  const { hub, host, guest, request } = openTable(t, "interrupt-host", "interrupt-guest");
  assert.equal(interruptHub("interrupt-host", hub.id), null);
  startHubGame("interrupt-host", request);
  const { session: waiting } = joinHub(hub.id, "interrupt-waiting", "Chloe");
  assert.equal(interruptHub("interrupt-guest", hub.id), null);
  assert.equal(interruptHub("interrupt-host", "autre-hub"), null);
  assert.deepEqual(interruptHub("interrupt-host", hub.id), ["interrupt-host", "interrupt-guest", "interrupt-waiting"]);
  assert.equal(getAllHubs().some(({ id }) => id === hub.id), false);
  for (const session of [host, guest, waiting]) assert.equal(resumeHub("interrupted", session), null);
  assert.equal(interruptHub("interrupt-host", hub.id), null);
});

test("le chat conserve son historique pendant le Hub et limite son accès aux membres et aux phases autorisées", (t) => {
  const { hub, guest, request } = openTable(t, "chat-host", "chat-guest");
  const { hub: otherHub } = createHub("chat-other", "Camille");
  t.after(() => removePlayer("chat-other"));
  const text = { hubId: hub.id, kind: "text", text: "  Salut tout le monde !  ", pseudo: "Alice" };
  const history = (socketId) => readHubChat(socketId, { hubId: hub.id })?.messages ?? null;
  assert.equal(relayLobbyMessage("chat-other", text, 1_000).status, "unavailable");
  assert.equal(relayLobbyMessage("chat-guest", { ...text, hubId: otherHub.id }, 1_000).status, "unavailable");
  assert.equal(relayLobbyMessage("chat-guest", { ...text, text: "   " }, 1_000).status, "invalid");
  assert.equal(relayLobbyMessage("chat-guest", { ...text, text: "x".repeat(201) }, 1_000).status, "invalid");

  const message = relayLobbyMessage("chat-guest", text, 1_000);
  assert.equal(message.status, "ok");
  assert.deepEqual(message.socketIds, ["chat-host", "chat-guest"]);
  assert.equal(message.message.playerId, guest.playerId);
  assert.equal(message.message.pseudo, "Bob");
  assert.equal(message.message.text, "Salut tout le monde !");
  assert.equal(JSON.stringify(getAllHubs()).includes("Salut tout le monde !"), false);

  const emoji = { hubId: hub.id, kind: "emoji", emoji: "clap" };
  assert.equal(relayLobbyMessage("chat-guest", emoji, 1_300).status, "slow");
  assert.equal(relayLobbyMessage("chat-guest", { ...emoji, emoji: "toString" }, 2_000).status, "invalid");
  assert.equal(relayLobbyMessage("chat-guest", text, 3_999).status, "slow");
  assert.equal(relayLobbyMessage("chat-guest", emoji, 4_000).message.emoji, "clap");
  startHubGame("chat-host", request);
  assert.equal(relayLobbyMessage("chat-guest", text, 7_000).status, "unavailable");
  assert.equal(relayLobbyMessage("chat-guest", emoji, 7_000).status, "unavailable");
  assert.equal(history("chat-guest"), null);

  const round = { hubId: hub.id, gameNumber: 1, roundNumber: 1 };
  const paused = changeManualPause("chat-host", { ...round, action: "pause" }, 7_000);
  assert.equal(history("chat-guest").length, 2);
  assert.equal(relayLobbyMessage("chat-guest", { ...text, text: "En pause" }, 7_000).status, "ok");
  changeManualPause("chat-host", { ...round, action: "resume" }, 8_000);
  finishManualResume(paused, 11_000, 11_000);
  assert.equal(history("chat-guest"), null);

  assert.equal(openRoundResults("chat-guest", round), false);
  assert.equal(openRoundResults("chat-host", { ...round, roundNumber: 2 }), false);
  assert.equal(openRoundResults("chat-host", round), true);
  assert.deepEqual(history("chat-guest").map(({ text, emoji }) => text ?? emoji),
    ["Salut tout le monde !", "clap", "En pause"]);
  assert.equal(history("chat-other"), null);
  assert.equal(publishRoundVariants("chat-host", { ...round, roundNumber: 2, variants: hub.variants }), true);
  assert.equal(history("chat-guest"), null);
  assert.equal(openRoundResults("chat-host", { ...round, roundNumber: 2 }), true);
  assert.equal(finishHubGame("chat-host", 1), true);
  assert.equal(restartHubGame("chat-host", { ...round, variants: hub.variants }), true);
  assert.equal(history("chat-guest"), null);
  assert.equal(openRoundResults("chat-host", { ...round, gameNumber: 2 }), true);
  assert.equal(history("chat-guest").length, 3);
  assert.ok(interruptHub("chat-host", hub.id));
  assert.equal(history("chat-guest"), null);
});

test("les pages du chat gardent leur borne quand un nouveau message arrive", (t) => {
  const { hub } = openTable(t, "history-host", "history-guest");
  const request = { hubId: hub.id };
  function send(index) {
    const text = String(index);
    return relayLobbyMessage("history-host", { ...request, kind: "text", text }, index * 3000).message;
  }
  const messages = Array.from({ length: 45 }, (_, index) => send(index));
  const recent = readHubChat("history-guest", request);
  assert.equal(recent.nextBefore, 25);
  assert.deepEqual(recent.messages, messages.slice(25));
  send(45);
  const previous = readHubChat("history-guest", { ...request, before: recent.nextBefore });
  assert.deepEqual(previous, { messages: messages.slice(5, 25), nextBefore: 5 });
  assert.deepEqual(readHubChat("history-guest", { ...request, before: previous.nextBefore }),
    { messages: messages.slice(0, 5), nextBefore: null });
  assert.equal(readHubChat("history-guest", { ...request, before: 50 }), null);
  assert.equal(readHubChat("history-guest", { ...request, before: "5" }), null);
  assert.equal(readHubChat("absent", { ...request, before: 5 }), null);
});

test("la saisie cible le chat visible, ignore les répétitions rapprochées et suit la nouvelle connexion", (t) => {
  const { hub, guest } = openTable(t, "typing-host", "typing-guest");
  const request = { hubId: hub.id };
  watchLobbyTyping("typing-host", { ...request, enabled: true });
  const active = { ...request, typing: true };
  assert.deepEqual(relayLobbyTyping("typing-host", active, 1000).socketIds, []);
  watchLobbyTyping("typing-guest", { ...request, enabled: true });
  assert.equal(relayLobbyTyping("typing-host", active, 2000), null);
  assert.deepEqual(relayLobbyTyping("typing-host", active, 3000).socketIds, ["typing-guest"]);
  assert.ok(resumeHub("typing-replacement", guest, 3500));
  assert.deepEqual(relayLobbyTyping("typing-host", active, 5000).socketIds, []);
  watchLobbyTyping("typing-replacement", { ...request, enabled: true });
  assert.deepEqual(relayLobbyTyping("typing-host", active, 7000).socketIds, ["typing-replacement"]);
  watchLobbyTyping("typing-replacement", { ...request, enabled: false });
  assert.deepEqual(relayLobbyTyping("typing-host", { ...request, typing: false }, 7001).socketIds, []);
  assert.equal(relayLobbyTyping("typing-host", { ...request, typing: false }, 7002), null);
});

test("l’index des connexions suit les annulations d’admission, les départs et la promotion", (t) => {
  const { hub, request } = openTable(t, "index-host", "index-guest");
  t.after(() => removePlayer("index-guest"));
  const table = getHub(hub.id);
  const { session } = joinHub(hub.id, "index-third", "Camille");
  assert.equal(findPlayerHub("index-third").hub, table);
  undoJoiningSeat(table, session.playerId);
  assert.equal(findPlayerHub("index-third"), null);
  assert.ok(startHubGame("index-host", request).hub);
  const current = findPlayerHub("index-host");
  assert.ok(promoteHost(current, findPlayerHub("index-guest").player, 1000));
  assert.equal(findPlayerHub("index-host"), null);
  assert.equal(findPlayerHub("index-guest").player.isHost, true);
  const { player } = findPlayerHub("index-guest");
  disconnectPlayer("index-guest", 2000);
  assert.equal(findPlayerHub("index-guest"), null);
  assert.equal(findPlayerHub(null), null);
  removeSeat(table, player);
  assert.equal(getHub(hub.id), undefined);
});

test("le relais chiffré vérifie les identités et ne transmet que l’enveloppe autorisée", (t) => {
  const { hub, host, guest } = openTable(t, "encrypted-host", "encrypted-guest");
  const offer = { ...signal(hub.id, host, "offer"), body: { type: "offer", publicKey: "A".repeat(87) + "=" } };
  const exchange = resolveEncryptedRelay("encrypted-guest", offer);
  assert.equal(exchange.socketId, "encrypted-host");
  assert.equal(exchange.signal.senderId, guest.playerId);
  assert.equal(resolveEncryptedRelay("encrypted-host", { ...offer, recipientId: guest.playerId }), null);

  const ciphertext = "A".repeat(32);
  const data = { ...offer, body: { type: "data", sequence: 0, ciphertext, gameState: "cartes privées" } };
  const relay = resolveEncryptedRelay("encrypted-guest", data);
  assert.deepEqual(relay.signal.body, { type: "data", sequence: 0, ciphertext });
  assert.equal(resolveEncryptedRelay("encrypted-guest", { ...data, senderVersion: 2 }), null);
  assert.equal(resolveEncryptedRelay("encrypted-guest", { ...data, recipientVersion: 2 }), null);
  assert.equal(resolveEncryptedRelay("encrypted-guest", { ...data, hubId: "autre-hub" }), null);
  assert.equal(resolveEncryptedRelay("encrypted-guest", { ...data, body: { ...data.body, ciphertext: "du texte" } }), null);
  removePlayer("encrypted-guest");
  assert.equal(resolveEncryptedRelay("encrypted-guest", data), null);
});
