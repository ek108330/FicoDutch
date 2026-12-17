import assert from "node:assert/strict";
import test from "node:test";
import { GAME_CONFIG } from "../src/config/gameConfig.ts";
import anonymousNames from "../../shared/anonymousNames.json" with { type: "json" };
import { anonymousThemeName, dealAnonymousProfiles } from "../src/game/anonymousProfiles.ts";
import type { CardRank } from "../src/game/cards.ts";
import { createRound } from "../src/game/createRound.ts";
import { resumeGameClock } from "../src/game/gameClock.ts";
import { finishRound, getRoundLeaders, getRoundResultView, rankPlayers } from "../src/game/hands.ts";
import { logDeal, matchEntries } from "../src/game/matchJournal.ts";
import { advanceRoundSetup, scheduleNextRound, startNextRound, toggleNextVariant, toggleVariantProposal } from "../src/game/roundCycle.ts";
import { beginPlay, playTurn } from "../src/game/turn.ts";
import { DEFAULT_VARIANTS } from "../src/game/variants.ts";

const byId = <T extends { id: string }>(players: T[]) => players.toSorted((a, b) => a.id.localeCompare(b.id));
const ids = ["alice", "bob", "charlie"];
const onlineMembers = (...playerIds: string[]) => playerIds.map((id) => ({ id, pseudo: id, connected: true }));
const members = onlineMembers(...ids);
const finishedAt = 1_000;

test("un bot de reprise part de zéro dans la même partie sans altérer l’historique", () => {
  const initial = logDeal({ ...createRound(ids.map((id) => ({ id, pseudo: id, totalScore: 0 })), DEFAULT_VARIANTS, null),
    matchId: "reprise:1" }, 0);
  const played = finishRound(beginPlay(initial, 0), finishedAt);
  const state = { ...played, players: played.players.map((player) => ({ ...player, hasLeft: player.id !== "bob" })) };
  const survivor = state.players.find(({ id }) => id === "bob")!;
  const opponent = { id: "bot", pseudo: "Bot 1", connected: true, isBot: true as const, zeroScoreRound: 2 };
  const next = startNextRound(state, 1, [...onlineMembers("bob"), opponent], finishedAt);
  assert.equal(next.roundNumber, 2);
  assert.equal(next.matchId, initial.matchId);
  const [human, bot] = byId(next.players);
  assert.deepEqual([human.id, human.totalScore, human.scoreHistory], ["bob", survivor.totalScore, survivor.scoreHistory]);
  assert.deepEqual([bot.id, bot.totalScore, bot.scoreHistory], ["bot", 0, []]);
  assert.deepEqual(Object.keys(next.departedScores!).sort(), ["alice", "charlie"]);
  assert.deepEqual(matchEntries(next.journal).slice(0, -1), matchEntries(state.journal));
});

function completedRound(totals: number[], ranks: CardRank[], threshold: number | null) {
  const players = ids.map((id, index) => ({ id, pseudo: id, totalScore: totals[index] }));
  const state = beginPlay(createRound(players, DEFAULT_VARIANTS, threshold), 0, () => 0);
  return finishRound({
    ...state,
    players: state.players.map((player, index) => ({
      ...player, cards: [{ id: player.id, rank: ranks[index], suit: "hearts" }],
    })),
  }, finishedAt);
}

test("les cumuls de score restent propres à chaque mode lorsque l’hôte alterne", () => {
  const ranked = completedRound([8, 3, 5], ["A", "A", "2"], null);
  const countdown = scheduleNextRound(ranked, 1, finishedAt, true);
  const practice = advanceRoundSetup(countdown, 1, members, countdown.phaseDeadline!);
  assert.equal(practice.isUnranked, true);
  assert.deepEqual(practice.players.map(({ totalScore }) => totalScore), [0, 0, 0]);
  const memorizing = advanceRoundSetup(practice, 2, members, practice.phaseDeadline!);
  const practiceResult = finishRound(beginPlay(memorizing, 6000, () => 0), 6000);
  const returnCountdown = scheduleNextRound(practiceResult, 2, 6000, false);
  const resumed = advanceRoundSetup(returnCountdown, 2, members, returnCountdown.phaseDeadline!);
  assert.equal(resumed.isUnranked, undefined);
  assert.deepEqual(byId(resumed.players).map(({ totalScore }) => totalScore), [9, 4, 7]);
  assert.deepEqual(byId(resumed.players).map(({ scoreHistory }) => scoreHistory), ranked.players.map(({ scoreHistory }) => scoreHistory));
});

test("les propositions s’ajoutent aux résultats et le lancement anticipé accorde trois secondes", () => {
  const results = completedRound([0, 0, 0], ["A", "A", "2"], null);
  const proposed = toggleVariantProposal(results, 1, "bob", "sixCards", true);
  assert.deepEqual(toggleVariantProposal(proposed, 1, "bob", "sixCards", true).result?.variantProposals, []);
  const twoProposals = toggleVariantProposal(proposed, 1, "charlie", "infinitePose", true);
  assert.deepEqual(getRoundResultView(twoProposals)?.variantProposals, [
    { playerId: "bob", variant: "sixCards", enabled: true },
    { playerId: "charlie", variant: "infinitePose", enabled: true },
  ]);
  assert.equal(twoProposals.result?.nextVariants.sixCards, false);
  const edited = toggleNextVariant(twoProposals, 1, "sixCards");
  assert.deepEqual(edited.result?.variantProposals, [{ playerId: "charlie", variant: "infinitePose", enabled: true }]);
  assert.equal(toggleVariantProposal(edited, 1, "bob", "sixCards", true), edited);
  const countdown = scheduleNextRound(twoProposals, 1, 2_000);
  assert.equal(countdown.phaseDeadline, 5_000);
  assert.equal(scheduleNextRound(countdown, 1, 3_000), countdown);
  assert.equal(advanceRoundSetup(countdown, 1, members, 4_999), countdown);
  assert.equal(advanceRoundSetup(countdown, 1, members, 5_000).phase, "dealing");
});

test("au seuil exact, le plus petit total remporte la partie et les égalités sont conservées", () => {
  const result = completedRound([22, 49, 21], ["A", "A", "2"], 50);
  assert.deepEqual(result.result?.gameWinnerIds, ["alice", "charlie"]);
  assert.equal(result.phaseDeadline, null);
  assert.deepEqual(getRoundResultView(result)?.players.map(({ totalScore }) => totalScore), [23, 50, 23]);
  const observerView = getRoundResultView(result, false);
  assert.deepEqual(observerView?.players.map(({ roundScore, totalScore, cards }) => ({ roundScore, totalScore, cards })), [
    { roundScore: 1, totalScore: 23, cards: [] },
    { roundScore: 1, totalScore: 50, cards: [] },
    { roundScore: 2, totalScore: 23, cards: [] },
  ]);
  assert.deepEqual(rankPlayers(result.players).map(({ player, rank }) => [player.id, rank]),
    [["alice", 1], ["charlie", 1], ["bob", 3]]);
  assert.equal(startNextRound(result, 1, members, 1_100), result);
  const nextVariants = toggleNextVariant(result, 1, "sixCards");
  assert.equal(nextVariants.result?.nextVariants.sixCards, true);
  assert.equal(nextVariants.variants.sixCards, false);
  assert.deepEqual(nextVariants.result?.gameWinnerIds, result.result?.gameWinnerIds);
  assert.equal(finishRound(result, 1_100), result);
});

test("les couronnes distinguent tous les joueurs à égalité en tête à partir de la deuxième manche", () => {
  const result = completedRound([22, 29, 21], ["A", "A", "2"], 100);
  assert.deepEqual(getRoundLeaders(result), []);
  const next = startNextRound(result, 1, members, 1_100);
  assert.deepEqual(getRoundLeaders(next).sort(), ["alice", "charlie"]);
  const withDeparture = { ...next, players: byId(next.players).map((player) =>
    player.id === "alice" ? { ...player, hasLeft: true } : player) };
  assert.deepEqual(getRoundLeaders(withDeparture), ["charlie"]);
});

test("chaque nouvelle manche anonyme renouvelle les trois éléments du profil de chaque joueur", () => {
  const result = completedRound([5, 5, 0], ["2", "2", "6"], 100);
  const previousProfiles = dealAnonymousProfiles(result.players);
  const next = startNextRound({ ...result, anonymousProfiles: previousProfiles }, 1, onlineMembers(...ids, "dave"), 1_100);
  const profiles = next.anonymousProfiles;

  assert.ok(profiles);
  assert.deepEqual(Object.keys(profiles).sort(), [...ids, "dave"].sort());
  assert.equal(new Set(Object.values(profiles).map(({ pseudo }) => pseudo)).size, 4);
  assert.equal(new Set(Object.values(profiles).map(({ avatarStyle }) => avatarStyle)).size, 4);
  assert.ok(Object.values(profiles).every(({ rating }) => Number.isInteger(rating) && rating >= 40 && rating <= 60));
  for (const id of ids) {
    assert.notEqual(profiles[id].pseudo, previousProfiles[id].pseudo);
    assert.notEqual(profiles[id].avatarStyle, previousProfiles[id].avatarStyle);
    assert.notEqual(profiles[id].rating, previousProfiles[id].rating);
  }
  assert.ok(next.players.every(({ id, pseudo }) => pseudo === id));
});

test("les thèmes anonymes associent un alias distinct à chaque personnalité", () => {
  for (const theme of ["pokemon", "one-piece", "noel", "ghibli"] as const) {
    const aliases = anonymousNames.map((pseudo) => anonymousThemeName(theme, pseudo));
    assert.equal(new Set(aliases).size, anonymousNames.length);
    assert.ok(aliases.every((alias) => !anonymousNames.includes(alias)));
  }
  assert.deepEqual(anonymousNames.map((pseudo) => anonymousThemeName("standard", pseudo)), anonymousNames);
});

test("l’option anonyme s’active ou se désactive à la distribution de la manche suivante", () => {
  const result = scheduleNextRound(completedRound([5, 5, 0], ["2", "2", "6"], 100), 1, finishedAt);
  const deadline = result.phaseDeadline!;
  assert.equal(advanceRoundSetup(result, 1, members, deadline - 1, true), result);
  const anonymous = advanceRoundSetup(result, 1, members, deadline, true);
  assert.deepEqual(Object.keys(anonymous.anonymousProfiles ?? {}), ids);
  const named = advanceRoundSetup({ ...result, anonymousProfiles: anonymous.anonymousProfiles }, 1, members, deadline, false);
  assert.equal(named.anonymousProfiles, undefined);
  assert.deepEqual(byId(named.players).map(({ pseudo }) => pseudo), ids);
});

test("à l’expiration les résultats restent visibles et les variantes prennent effet après le lancement de trois secondes", () => {
  const result = completedRound([110, 120, 130], ["2", "2", "5"], null);
  const deadline = finishedAt + GAME_CONFIG.round.resultsMs;
  assert.ok(!result.result?.gameWinnerIds.length);
  assert.equal(result.phaseDeadline, deadline);
  assert.equal(toggleNextVariant(result, 2, "sixCards"), result);
  const sixCards = toggleNextVariant(result, 1, "sixCards");
  const jokers = toggleNextVariant(sixCards, 1, "jokerPlus");
  assert.equal(jokers.variants.sixCards, false);
  assert.equal(jokers.result?.nextVariants.sixCards, true);
  assert.equal(advanceRoundSetup(jokers, 1, members, deadline - 1), jokers);
  assert.equal(advanceRoundSetup(jokers, 1, members, deadline), jokers);
  const countdown = scheduleNextRound(jokers, 1, deadline);
  const start = deadline + 3_000;
  assert.equal(countdown.phaseDeadline, start);
  assert.equal(scheduleNextRound(countdown, 1, deadline + 500), countdown);
  assert.equal(advanceRoundSetup(countdown, 1, members, start - 1), countdown);
  const cancelled = advanceRoundSetup(countdown, 1, onlineMembers("alice"), start);
  assert.equal(cancelled.phase, "results");
  assert.equal(cancelled.phaseDeadline, null);
  assert.equal(cancelled.startingNextRound, undefined);
  const next = advanceRoundSetup(countdown, 1, members, start);
  assert.equal(next.roundNumber, 2);
  assert.equal(next.phase, "dealing");
  assert.equal(next.phaseDeadline, start + GAME_CONFIG.round.dealingMs);
  assert.equal(next.openingPlayerId, "bob");
  assert.equal(next.endThreshold, null);
  assert.deepEqual(byId(next.players).map(({ cards, roundScore, totalScore, scoreHistory }) =>
    [cards.length, roundScore, totalScore, scoreHistory]), [
    [6, 0, 112, [112]], [6, 0, 122, [122]], [6, 0, 135, [135]],
  ]);
  const cards = [...next.drawPile, ...next.players.flatMap((player) => player.cards)];
  assert.equal(cards.filter(({ rank }) => rank === "JOKER").length, 2);
  assert.equal(new Set(cards.map(({ id }) => id)).size, 54);
});

test("l'hôte peut démarrer la distribution et la mémorisation commence à son terme", () => {
  const result = completedRound([5, 5, 0], ["2", "2", "6"], 100);
  const next = startNextRound(result, 1, members, 1_200, () => 0.999);
  assert.equal(next.openingPlayerId, "bob");
  const dealingDeadline = 1_200 + GAME_CONFIG.round.dealingMs;
  assert.equal(advanceRoundSetup(next, 2, members, dealingDeadline - 1), next);
  assert.equal(advanceRoundSetup(next, 1, members, dealingDeadline), next);
  const memorization = advanceRoundSetup(next, 2, members, dealingDeadline);
  assert.equal(memorization.phase, "memorization");
  assert.equal(memorization.phaseDeadline, dealingDeadline + GAME_CONFIG.round.memorizationMs);
  const playing = beginPlay(memorization, memorization.phaseDeadline!, () => 0);
  assert.equal(playing.currentPlayerId, "bob");
  const secondResult = finishRound(playing, 40_000);
  const bob = secondResult.players.find(({ id }) => id === "bob")!;
  assert.deepEqual(bob.scoreHistory, [7, bob.totalScore]);
});

test("la manche suivante conserve la place d’un joueur déconnecté et retire celui qui a quitté", () => {
  const result = completedRound([5, 5, 0], ["2", "2", "6"], 100);
  const next = startNextRound(result, 1, onlineMembers("alice", "bob"), 1_200);
  assert.deepEqual(byId(next.players).map(({ id }) => id), ids);
  assert.equal(next.players.find(({ id }) => id === "charlie")!.cards.length, 4);
  assert.equal(next.players.find(({ id }) => id === "charlie")!.totalScore, result.players[2].totalScore);

  const afterLeave = {
    ...result,
    players: result.players.map((player) => player.id === "charlie" ? { ...player, hasLeft: true } : player),
  };
  const afterDeparture = startNextRound(afterLeave, 1, onlineMembers("alice", "bob"), 1_200);
  assert.deepEqual(byId(afterDeparture.players).map(({ id }) => id), ["alice", "bob"]);
  const finishedSecond = finishRound({ ...afterDeparture, phase: "playing" }, 10_000);
  const rejoined = startNextRound(finishedSecond, 2, members, 10_100);
  const charlie = rejoined.players.find(({ id }) => id === "charlie")!;
  assert.equal(charlie.totalScore, result.players[2].totalScore);
  assert.deepEqual(charlie.scoreHistory, result.players[2].scoreHistory);
});

test("la manche suivante admet les nouveaux joueurs en ligne au plus haut total de la manche écoulée", () => {
  const result = completedRound([5, 25, 0], ["2", "5", "6"], 100);
  const roster = [
    ...onlineMembers("alice", "dana", "eli"),
    { id: "bob", pseudo: "bob", connected: false },
    { id: "fiona", pseudo: "fiona", connected: false },
  ];
  const state = {
    ...result,
    players: result.players.map((player) => player.id === "charlie" ? { ...player, hasLeft: true } : player),
  };
  const countdown = scheduleNextRound(state, 1, finishedAt);
  const next = advanceRoundSetup(countdown, 1, roster, countdown.phaseDeadline!);
  assert.equal(next.openingPlayerId, "alice");
  assert.deepEqual(byId(next.players).map(({ previousRank }) => previousRank), [2, 3, undefined, undefined]);
  assert.deepEqual(byId(next.players).map(({ id, totalScore, scoreHistory, cards }) => ({
    id, totalScore, scoreHistory, count: cards.length,
  })), [
    { id: "alice", totalScore: 7, scoreHistory: [7], count: 4 },
    { id: "bob", totalScore: 30, scoreHistory: [30], count: 4 },
    { id: "dana", totalScore: 30, scoreHistory: [30], count: 4 },
    { id: "eli", totalScore: 30, scoreHistory: [30], count: 4 },
  ]);
});

test("la reprise décale les échéances et conserve la carte déjà piochée", () => {
  const results = completedRound([5, 5, 0], ["2", "2", "6"], 100);
  assert.equal(resumeGameClock(results, 5_000).phaseDeadline, results.phaseDeadline! + 5_000);
  const final = completedRound([49, 5, 0], ["A", "2", "6"], 50);
  assert.equal(resumeGameClock(final, 5_000).phaseDeadline, null);

  const players = ids.map((id) => ({ id, pseudo: id, totalScore: 0 }));
  const playing = beginPlay(createRound(players, DEFAULT_VARIANTS, 100), 1_000, () => 0);
  const drawn = playTurn(playing, "alice", playing.turn!.number, { kind: "draw", source: "deck" }, 2_000);
  assert.ok(drawn.turn?.drawnCard);
  const resumed = resumeGameClock(drawn, 5_000);
  assert.equal(resumed.turn?.deadline, drawn.turn.deadline + 5_000);
  assert.equal(resumed.turn?.drawnCard, drawn.turn.drawnCard);
  assert.equal(resumed.currentPlayerId, drawn.currentPlayerId);
});
