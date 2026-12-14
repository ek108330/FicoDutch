import assert from "node:assert/strict";
import test from "node:test";
import { createRound } from "../src/game/createRound.ts";
import { finishRound, getRoundResultView } from "../src/game/hands.ts";
import { completedRoundsAfter, journalCard, logDeal, logMatch, matchEntries, type MatchEvent } from "../src/game/matchJournal.ts";
import { matchStatistics } from "../src/game/matchStatistics.ts";
import { startNextRound } from "../src/game/roundCycle.ts";
import { beginPlay, getTurnView, playTurn } from "../src/game/turn.ts";
import { DEFAULT_VARIANTS } from "../src/game/variants.ts";

const players = ["alice", "bob", "chloe"].map((id) => ({ id, pseudo: id, accountId: id + "-account", totalScore: 0 }));
const card = (id: string, points: number, blackKing = false) => ({ id, points, blackKing });
const black = card("clubs-K", 0, true);
const red = card("hearts-K", 13);
const fit = card("spades-5", 5);
const hand = (playerId: string, selected: typeof black) => ({ playerId, card: selected });

test("le bilan garde les totaux du jeu, le score du bot sorti et l’égalité finale", () => {
  const bot = { id: "botanic", pseudo: "Botanic", isBot: true as const, totalScore: 0 };
  const newcomer = { id: "dana", pseudo: "Dana", connected: true };
  const roster = [players[0], players[1], bot];
  const initial = logDeal(createRound(roster, DEFAULT_VARIANTS, 20), 0);
  const first = finishRound({ ...initial, phase: "playing", players: initial.players.map((player) => ({
    ...player, hasLeft: player.id === bot.id,
    cards: player.id === bot.id ? [{ id: "hearts-K", rank: "K", suit: "hearts" }] : [{ id: "spades-5", rank: "5", suit: "spades" }],
  })) }, 100);
  const second = startNextRound(first, 1, [{ ...players[0], connected: true }, { ...players[1], connected: true }, newcomer], 200);
  const final = finishRound({ ...second, phase: "playing", players: second.players.map((player) => ({
    ...player, cards: player.id === newcomer.id ? [{ id: "clubs-8", rank: "8", suit: "clubs" }] : [{ id: "clubs-10", rank: "10", suit: "clubs" }],
  })) }, 300);
  const result = getRoundResultView(final)!;
  assert.deepEqual(result.players.map(({ id, totalScore }) => [id, totalScore]).sort(), [["alice", 15], ["bob", 15], ["dana", 21]]);
  assert.deepEqual(result.departed.map(({ id, totalScore }) => [id, totalScore]), [[bot.id, 13]]);
  const finished = matchStatistics(final.journal, "finished");
  assert.deepEqual(finished.players.map(({ id, rounds, scoreSum, total, rank }) => [id, rounds, scoreSum, total, rank]), [
    ["alice", 2, 15, 15, 1], ["bob", 2, 15, 15, 1], [bot.id, 1, 13, 13, undefined], ["dana", 1, 8, 21, 3],
  ]);
  const stopped = matchStatistics(final.journal, "interrupted");
  assert.deepEqual(stopped.players.map(({ id, total }) => [id, total]), [["alice", 15], ["bob", 15], [bot.id, 13], ["dana", 21]]);
});

test("les bilans mixtes excluent entièrement les actions et résultats non classés", () => {
  let state = createRound(players, DEFAULT_VARIANTS, null);
  for (const number of [1, 2, 3]) {
    state = logDeal({ ...state, roundNumber: number, isUnranked: number === 2 ? undefined : true }, 0);
    state = logMatch(state, 300, { kind: "reaction", playerId: "alice", card: fit, reference: 1, openedAt: 0 });
    if (number < 3) state = logMatch(state, 500, {
      kind: "round-result", announcer: null, dutchPenalty: false, winners: ["alice"],
      scores: [{ id: "alice", score: 0, base: 0, total: 0, left: false }, { id: "bob", score: 6, base: 6, total: 6, left: false }],
    });
  }
  const report = matchStatistics(state.journal, "interrupted");
  assert.equal(report.includesUnranked, true);
  assert.equal(report.rounds, 1);
  assert.equal(report.unfinished, undefined);
  assert.equal(report.players.find(({ id }) => id === "alice")?.reactions, 1);
  assert.deepEqual(completedRoundsAfter(state.journal, 0).map(({ number }) => number), [2]);
});

function sample(events: { at: number; event: MatchEvent }[], twoRounds = false) {
  const initial = createRound(players, DEFAULT_VARIANTS, 50);
  let state = logMatch({ ...initial, matchId: "a-match" }, 0, {
    kind: "deal", players: [{ id: "alice", name: "Alice", cards: [black] },
      { id: "bob", name: "Bob", cards: [red] }, { id: "chloe", name: "Chloe", cards: [fit] }],
  });
  for (const { at, event } of events) state = logMatch(state, at, event);
  if (twoRounds) state = logMatch({ ...state, roundNumber: 2 }, 2_000, {
    kind: "deal", players: [{ id: "alice", name: "Alice", cards: [black] },
      { id: "bob", name: "Bob", cards: [] }, { id: "chloe", name: "Chloe", cards: [] }],
  });
  return state;
}

test("les actions validées établissent les statistiques et les égalités", () => {
  const completed = sample([
    { at: 100, event: { kind: "discard", playerId: "alice", card: fit, reference: 1 } },
    { at: 420, event: { kind: "reaction", playerId: "bob", card: fit, reference: 1, openedAt: 100 } },
    { at: 810, event: { kind: "reaction", playerId: "chloe", card: fit, reference: 2, openedAt: 420 } },
    { at: 900, event: { kind: "incorrect", playerId: "chloe", card: fit, reference: 3 } },
    { at: 900, event: { kind: "penalty", playerId: "chloe", card: red } },
    { at: 950, event: { kind: "swap", playerId: "chloe", cards: [hand("alice", black), hand("bob", red)] } },
    { at: 960, event: { kind: "swap", playerId: "bob", cards: [hand("alice", red), hand("bob", black)] } },
    { at: 970, event: { kind: "gift", playerId: "bob", recipient: "alice", card: red } },
    { at: 975, event: { kind: "dutch", playerId: "alice" } },
    { at: 999, event: {
      kind: "round-result", announcer: "alice", dutchPenalty: true, winners: ["bob"],
      scores: [
        { id: "alice", base: 40, score: 50, total: 50, left: false },
        { id: "bob", base: 3, score: 3, total: 3, left: false },
        { id: "chloe", base: 40, score: 40, total: 40, left: false },
      ],
    } },
  ], true);
  const report = matchStatistics(completed.journal, "finished");
  const { awards } = report;
  assert.equal(Object.keys(awards).length, 12);
  assert.deepEqual(awards.shuriken, [{ players: ["bob"], value: 1, extra: 5 }, { players: ["chloe"], value: 1, extra: 5 }]);
  assert.deepEqual(awards.luckyLuke, [{ players: ["bob"], value: 320 }]);
  assert.equal(report.players.find(({ id }) => id === "bob")?.reactionTimings?.[0].durationMs, 320);
  assert.ok(report.players.find(({ id }) => id === "chloe")?.reactionTimings?.[0].date);
  assert.deepEqual(awards.boulet, [{ players: ["chloe"], value: 1, extra: 13 }]);
  assert.deepEqual(awards.cible, [{ players: ["alice"], value: 3, extra: 2 }]);
  assert.deepEqual(awards.pyromane, [{ players: ["alice"], value: 2 }]);
  assert.equal(awards.roisNoirs?.find(({ players }) => players[0] === "alice")?.value, 1);
  assert.deepEqual(awards.distributeur, [{ players: ["bob"], value: 1, extra: 13 }]);
  assert.equal(awards.victime?.length, 3);
  assert.deepEqual(awards.rivalite, [{ players: ["alice", "bob"], value: 2 }]);
  assert.equal(awards.meilleur?.[0].value, 13);
  assert.deepEqual(awards.pire?.[0], { players: ["alice"], value: 13,
    exchange: { opponentId: "bob", given: "clubs-K", received: "hearts-K" } });
  assert.equal(awards.bourreau?.length, 2);
  assert.equal(report.players.find(({ id }) => id === "bob")?.rank, 1);
});

test("les actions au milieu d’une manche restent distinctes du résultat et des données de secours", () => {
  const state = sample([
    { at: 121, event: { kind: "dutch", playerId: "alice" } },
    { at: 211, event: { kind: "power", playerId: "alice", power: "blind-swap", stage: "start" } },
    { at: 230, event: { kind: "incorrect", playerId: "bob", card: fit, reference: 1 } },
    { at: 230, event: { kind: "penalty", playerId: "bob", card: red } },
    { at: 240, event: { kind: "gift", playerId: "alice", recipient: "bob", card: red } },
  ]);
  const report = matchStatistics(state.journal, "interrupted");
  assert.equal(report.rounds, 0);
  assert.deepEqual(completedRoundsAfter(state.journal, 0), []);
  assert.ok(report.players.every(({ rank, dutchWon, wins }) => rank === undefined && dutchWon === 0 && wins === 0));
  assert.equal(report.players.find(({ id }) => id === "alice")?.dutch, 1);
  assert.deepEqual(report.unfinished, { round: 1, reactions: 0, penalties: 1, exchanges: 0, gifts: 1 });
  assert.equal(report.awards.meilleur, undefined);
  assert.equal(report.awards.bourreau, undefined);
  assert.equal(report.awards.boulet?.[0].extra, 13);
  const partial = matchStatistics(state.journal, "interrupted", true);
  assert.equal(partial.partial, true);
  assert.equal(partial.awards.roisNoirs, undefined);
  assert.equal(partial.awards.distributeur?.[0].extra, undefined);
  assert.equal(partial.awards.distributeur?.[0].value, 1);
  assert.deepEqual(matchStatistics(undefined, "interrupted").awards, {});
});

test("les médailles utilisent les tours personnels, les vraies défausses et les destinataires des échanges", () => {
  const finish: MatchEvent = { kind: "round-result", announcer: "bob", dutchPenalty: false, winners: ["bob"],
    scores: [{ id: "alice", base: 13, score: 13, total: 13, left: false }, { id: "bob", base: 0, score: 0, total: 0, left: false }] };
  const actions: MatchEvent[] = [
    { kind: "turn-start", playerId: "alice" },
    { kind: "discard", playerId: "alice", card: fit, reference: 1 },
    { kind: "turn-start", playerId: "bob" },
    { kind: "reaction", playerId: "bob", card: fit, reference: 1, openedAt: 10 },
    { kind: "penalty", playerId: "alice", card: red },
    { kind: "swap", playerId: "chloe", cards: [hand("alice", black), hand("bob", red)] },
    { kind: "dutch", playerId: "bob" }, finish,
  ];
  const journal = (events: MatchEvent[]) => sample(events.map((event, at) => ({ at, event })), true).journal;
  const [round] = completedRoundsAfter(journal(actions), 0);
  assert.equal(round.activity.firstDutch, true);
  assert.deepEqual({ ...round.activity.cards }, {
    alice: { discards: 1, exchanges: 1, blackKings: 0, duoSeries: 0, magnet: 1 },
    bob: { discards: 1, exchanges: 1, blackKings: 1, duoSeries: 0, magnet: 0 },
  });
  assert.deepEqual(completedRoundsAfter(journal(actions), 1), []);
  const [second] = completedRoundsAfter(journal([actions[2], ...actions]), 0);
  assert.equal(second.activity.firstDutch, false);
});

test("Duo compte une seule réussite par série de poses du même joueur, en manche jouée ou interrompue", () => {
  const actions: MatchEvent[] = [
    { kind: "discard", playerId: "alice", card: fit, reference: 1 },
    { kind: "reaction", playerId: "alice", card: fit, reference: 1, openedAt: 0 },
    { kind: "reaction", playerId: "alice", card: fit, reference: 2, openedAt: 1 },
    { kind: "reaction", playerId: "alice", card: fit, reference: 3, openedAt: 2 },
    { kind: "reaction", playerId: "bob", card: fit, reference: 4, openedAt: 3 },
    { kind: "reaction", playerId: "alice", card: fit, reference: 5, openedAt: 4 },
    { kind: "incorrect", playerId: "bob", card: red, reference: 6 },
    { kind: "reaction", playerId: "alice", card: fit, reference: 6, openedAt: 5 },
  ];
  const state = sample(actions.map((event, at) => ({ at, event })));
  const unfinished = matchStatistics(state.journal, "interrupted").unfinished;
  assert.deepEqual({ ...unfinished?.discardsByPlayer }, {
    alice: { discards: 6, duoSeries: 2 },
    bob: { discards: 1, duoSeries: 0 },
  });
  const finished = logMatch(state, 20, {
    kind: "round-result", announcer: null, dutchPenalty: false, winners: ["alice"], scores: [],
  });
  const [round] = completedRoundsAfter(finished.journal, 0);
  assert.equal(round.activity.cards.alice.duoSeries, 2);
  assert.equal(round.activity.cards.alice.discards, 6);
  assert.equal(round.activity.cards.bob.duoSeries, 0);
  const newRound = logDeal({ ...finished, roundNumber: 2 }, 30);
  const newDiscard = logMatch(newRound, 40, actions[0]);
  assert.equal(matchStatistics(newDiscard.journal, "interrupted").unfinished?.discardsByPlayer?.alice.duoSeries, 0);
});

test("les prix du Hub cumulent les échanges, réactions et erreurs de plusieurs parties", () => {
  const swap: MatchEvent = { kind: "swap", playerId: "bob", cards: [hand("alice", black), hand("bob", red)] };
  const reaction: MatchEvent = { kind: "reaction", playerId: "alice", card: fit, reference: 1, openedAt: 100 };
  const error: MatchEvent = { kind: "incorrect", playerId: "bob", card: fit, reference: 1 };
  const first = sample([
    { at: 200, event: swap }, { at: 210, event: reaction },
    { at: 230, event: error }, { at: 230, event: { kind: "penalty", playerId: "bob", card: red } },
  ]);
  const second = sample([
    { at: 400, event: swap }, { at: 430, event: reaction },
    { at: 450, event: error }, { at: 450, event: { kind: "penalty", playerId: "bob", card: fit } },
    { at: 460, event: error },
    { at: 470, event: { kind: "gift", playerId: "alice", recipient: "bob", card: red } },
  ]);
  const summary = matchStatistics(second.journal, "interrupted", false, [first.journal!]);
  assert.deepEqual(summary.awards.victime, [{ players: ["bob", "alice"], value: 2 }]);
  assert.deepEqual(summary.awards.rivalite, [{ players: ["alice", "bob"], value: 2 }]);
  assert.deepEqual(summary.awards.shuriken, [{ players: ["alice"], value: 2, extra: 10 }]);
  assert.deepEqual(summary.awards.luckyLuke, [{ players: ["alice"], value: 110 }]);
  assert.deepEqual(summary.awards.boulet, [{ players: ["bob"], value: 3, extra: 18 }]);
  assert.equal(summary.players.find(({ id }) => id === "bob")?.penalties, 2);
});

test("le moteur journalise une réaction acceptée, refuse une version périmée et ne projette jamais le journal", () => {
  const round = createRound(players, DEFAULT_VARIANTS, 50);
  const [first, second] = round.players;
  first.cards = [{ id: "clubs-5", rank: "5", suit: "clubs" }, ...first.cards.slice(1)];
  second.cards = [{ id: "hearts-5", rank: "5", suit: "hearts" }, ...second.cards.slice(1)];
  const state = beginPlay(logDeal({ ...round, matchId: "game1" }, 0), 10, () => 0);
  const drawn = playTurn(state, "alice", 1, { kind: "draw", source: "deck" }, 50);
  const discard = playTurn(drawn, "alice", 1, { kind: "replace", position: 0, handVersion: 0 }, 100);
  const rejected = playTurn(discard, "bob", 2, { kind: "reaction", reference: 1, position: 0, handVersion: 1 }, 200);
  assert.equal(rejected, discard);
  const reacted = playTurn(discard, "bob", 2, { kind: "reaction", reference: 1, position: 0, handVersion: 0 }, 420);
  const last = matchEntries(reacted.journal).at(-1);
  assert.equal(last?.kind, "reaction");
  assert.equal(last?.accountId, "bob-account");
  assert.equal(last?.matchId, "game1");
  assert.deepEqual(matchStatistics(reacted.journal, "interrupted").awards.luckyLuke, [{ players: ["bob"], value: 320 }]);
  assert.ok(!("journal" in getTurnView(reacted, "chloe", 421)!));
  assert.deepEqual(journalCard({ id: "spades-K", rank: "K", suit: "spades" }), card("spades-K", 0, true));
});
