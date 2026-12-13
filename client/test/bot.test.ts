import assert from "node:assert/strict";
import test from "node:test";
import { getBotReactionCard, getBotReactionDelay, getBotTurnStep, playBotStep } from "../src/game/bot.ts";
import { createBotScheduler } from "../src/game/botScheduler.ts";
import type { Card, CardRank } from "../src/game/cards.ts";
import { createRound } from "../src/game/createRound.ts";
import { resumeGameClock } from "../src/game/gameClock.ts";
import type { GameState, PowerKind } from "../src/game/gameTypes.ts";
import { presentDiscard } from "../src/game/reactions.ts";
import { startNextRound } from "../src/game/roundCycle.ts";
import { finishRound } from "../src/game/hands.ts";
import { observeCard } from "../src/game/memorization.ts";
import { applyDepartures, beginPlay, expireTurn, getTurnView, playTurn, SWAP_SETTLE_MS } from "../src/game/turn.ts";
import { DEFAULT_VARIANTS } from "../src/game/variants.ts";

const members = [
  { id: "bot", pseudo: "Bot 1", totalScore: 0, isBot: true as const, connected: true },
  { id: "alice", pseudo: "Alice", totalScore: 0, connected: true },
  { id: "bob", pseudo: "Bob", totalScore: 0, connected: true },
];
const card = (rank: CardRank, id: string = rank): Card => ({ id, rank, suit: "spades" });
const rememberHand = (player: GameState["players"][number]) =>
  ({ ...player, botMemory: player.cards.map((_, position) => observeCard(player, position)) });

function table(hand: CardRank[], drawn?: CardRank, power?: PowerKind): GameState {
  const state = beginPlay(createRound(members, DEFAULT_VARIANTS, 100), 0, () => 0);
  const hands: CardRank[][] = [hand, ["2", "9"], ["4", "5", "6"]];
  return {
    ...state,
    players: state.players.map((player, index) => {
      const dealt = { ...player, cards: hands[index].map((rank, pos) => card(rank, `${player.id}-${pos}`)) };
      return dealt.isBot ? rememberHand(dealt) : dealt;
    }),
    turn: { ...state.turn!, drawnCard: drawn ? card(drawn) : null, power: power ? { kind: power, selected: [] } : null },
  };
}

function withObservedRivals(state: GameState, ...hands: CardRank[][]): GameState {
  const [bot, ...rivals] = state.players;
  const players = rivals.map((player, index) => ({
    ...player, cards: hands[index].map((rank, position) => card(rank, `${player.id}-${position}`)),
  }));
  const observed = players.flatMap((player) => player.cards.map((_, position) => observeCard(player, position)));
  return { ...state, players: [{ ...bot, botMemory: [...(bot.botMemory ?? []), ...observed] }, ...players] };
}

const nextBot = getBotTurnStep;

function step(state: GameState, now = 1_000) {
  return playBotStep(state, nextBot(state)!, now);
}

function wake(clock: ReturnType<typeof createBotScheduler>, state: GameState, now: number, at: number) {
  const event = clock.plan(state, now);
  assert.equal(event?.at, at);
  const apply = event!.take();
  return apply?.(state, at) ?? state;
}

test("la difficulté règle le délai de réaction et respecte la fin de manche", () => {
  const reaction = presentDiscard({ ...table(["6", "4", "Q"]), currentPlayerId: "alice" }, [card("6", "discard")], 0);
  for (const [level, minimum, maximum] of [
    ["easy", 1_500, 3_000], ["standard", 1_000, 2_500], ["expert", 500, 2_000], ["beginner", 2_000, 4_000],
  ] as const) {
    assert.equal(getBotReactionDelay(level, () => 0), minimum);
    assert.equal(getBotReactionDelay(level, () => 0.5), (minimum + maximum) / 2);
    const clock = createBotScheduler((_, difficulty) => getBotReactionDelay(difficulty, () => 1 - Number.EPSILON));
    assert.equal(clock.plan(reaction, 0, level)?.at, maximum);
  }
  const defaultClock = createBotScheduler((_, level) => getBotReactionDelay(level, () => 1 - Number.EPSILON));
  assert.equal(defaultClock.plan(reaction, 0)?.at, 3_000);
  const final = { ...reaction, turn: { ...reaction.turn!, finalReaction: true as const, deadline: 3_000 } };
  assert.equal(createBotScheduler(() => 2_999).plan(final, 0)?.at, 2_999);
  assert.equal(createBotScheduler(() => 3_000).plan(final, 0), undefined);
  const slowBeginner = createBotScheduler((_, level) => getBotReactionDelay(level, () => 1 - Number.EPSILON));
  assert.equal(slowBeginner.plan(final, 0, "beginner"), undefined);
});

test("la difficulté ajoute un délai au remplacement et à la défausse du tour", () => {
  const hand: CardRank[] = ["6", "4", "Q"];
  const draw = table(hand);
  const power = table(hand, undefined, "look-own");
  const replace = table(hand, "3");
  const discard = table(hand, "Q");
  for (const [level, delay] of [["beginner", 2_820], ["easy", 1_820], ["standard", 1_320], ["expert", 1_070]] as const) {
    assert.equal(getBotTurnStep(draw, level)?.delay, 650);
    assert.equal(getBotTurnStep(power, level)?.delay, 720);
    assert.equal(getBotTurnStep(replace, level)?.action.kind, "replace");
    assert.equal(getBotTurnStep(discard, level)?.action.kind, "discard");
    assert.equal(createBotScheduler().plan(replace, 0, level)?.at, delay);
    assert.equal(createBotScheduler().plan(discard, 0, level)?.at, delay);
  }
});

test("Standard améliore sa pire carte connue et protège les suites ou doublons qui coûtent peu", () => {
  const better = table(["2", "4", "10"], "5");
  assert.equal(nextBot(better, "easy")?.action.kind, "discard");
  assert.deepEqual(nextBot(better, "standard")?.action, { kind: "replace", position: 2, handVersion: 0 });
  const pair = { ...table(["Q", "K"], "J"), variants: { ...DEFAULT_VARIANTS, plusMinusOne: true } };
  assert.equal(nextBot(pair, "standard")?.action.kind, "discard");
  assert.equal(nextBot({ ...pair, variants: DEFAULT_VARIANTS }, "standard")?.action.kind, "replace");
  const duplicate = { ...table(["6", "6"], "5"), variants: { ...DEFAULT_VARIANTS, infinitePose: true } };
  assert.equal(nextBot(duplicate, "standard")?.action.kind, "discard");
});

test("Expert tient compte du pouvoir et peut lancer une chaîne avec sa défausse", () => {
  const chain = { ...table(["6", "6", "6", "Q"], "6"), variants: { ...DEFAULT_VARIANTS, infinitePose: true } };
  assert.equal(nextBot(chain, "standard")?.action.kind, "replace");
  assert.equal(nextBot(chain, "expert")?.action.kind, "discard");
  const power = withObservedRivals(table(["2", "10", "Q"], "5"), ["A", "2"], ["9", "9", "9"]);
  assert.deepEqual(nextBot(power, "standard")?.action, { kind: "replace", position: 2, handVersion: 0 });
  assert.deepEqual(nextBot(power, "expert")?.action, { kind: "replace", position: 1, handVersion: 0 });
});

test("avec le 10, Expert améliore son avance par un échange adverse et respecte la protection Dutch", () => {
  const state = withObservedRivals(table(["2", "3"], undefined, "blind-swap"), ["A", "2"], ["9", "9"]);
  assert.deepEqual(nextBot(state, "standard")?.action,
    { kind: "power-card", target: { playerId: "bot", position: 1 }, handVersion: 0 });
  const first = nextBot(state, "expert")!;
  assert.deepEqual(first.action, { kind: "power-card", target: { playerId: "alice", position: 0 }, handVersion: 0 });
  const started = playBotStep(state, first, 720);
  const second = nextBot(started, "expert")!;
  assert.deepEqual(second.action, { kind: "power-card", target: { playerId: "bob", position: 0 }, handVersion: 0 });
  const exchanged = expireTurn(playBotStep(started, second, 1_440), 1, 1_940);
  assert.deepEqual(exchanged.players.map(({ cards }) => cards.map(({ rank }) => rank)), [["2", "3"], ["9", "2"], ["A", "9"]]);
  const protectedTable = { ...state, dutch: { announcerId: "alice", announcedAt: 0, remainingPlayerIds: ["bot"] } };
  assert.equal(nextBot(protectedTable, "expert")?.action.kind, "power-pass");
});

test("Expert peut casser une suite adverse avec le 10 même si la nouvelle carte vaut moins de points", () => {
  const tableWithSwap = withObservedRivals(table(["K", "A", "2"], undefined, "blind-swap"), ["8", "9", "10"], ["8", "J", "Q", "K"]);
  const [bot, alice, bob] = tableWithSwap.players;
  const partiallyObserved = { ...tableWithSwap, players: [{ ...bot, botMemory: bot.botMemory?.filter(
    ({ playerId, cardId }) => playerId !== bob.id || cardId === bob.cards[0].id) }, alice, bob] };
  assert.equal(nextBot(partiallyObserved, "expert")?.action.kind, "power-pass");
  const withChain = { ...partiallyObserved, variants: { ...DEFAULT_VARIANTS, infinitePose: true, plusMinusOne: true } };
  assert.deepEqual(nextBot(withChain, "expert")?.action,
    { kind: "power-card", target: { playerId: "alice", position: 1 }, handVersion: 0 });
});

test("Standard voit deux poses et Expert choisit la chaîne complète puis recalcule sur la nouvelle défausse", () => {
  const base = { ...table(["5", "6", "7", "9", "10"]), currentPlayerId: "alice",
    variants: { ...DEFAULT_VARIANTS, infinitePose: true, plusMinusOne: true } };
  const state = presentDiscard(base, [card("8", "top")], 0);
  assert.equal(getBotReactionCard(state, state.players[0], "standard")?.rank, "9");
  assert.equal(getBotReactionCard(state, state.players[0], "expert")?.rank, "7");
  const clock = createBotScheduler(() => 800);
  assert.equal(clock.plan(state, 0, "expert")?.at, 800);
  const changed = presentDiscard(state, [...state.discardPile, card("4", "new")], 600);
  const next = clock.plan(changed, 600, "expert")!;
  assert.equal(next.at, 1_400);
  const played = next.take()!(changed, next.at);
  assert.equal(played.discardPile.at(-1)?.rank, "5");
});

test("Expert choisit le rival au score, protège son Dutch et ne devine pas les cartes cachées", () => {
  const joker = withObservedRivals(table(["Q", "6", "4"], undefined, "give-card"), ["Q", "Q"], ["A", "2", "3"]);
  assert.deepEqual(nextBot(joker, "standard")?.action, { kind: "power-player", playerId: "alice" });
  assert.deepEqual(nextBot(joker, "expert")?.action, { kind: "power-player", playerId: "bob" });
  const candidate = table(["K", "2"], "Q");
  const close = { ...candidate, players: candidate.players.map((player) => player.id === "alice" ?
    { ...player, cards: [card("Q", "unknown")] } : player) };
  const hiddenChanged = { ...close, players: close.players.map((player) => player.id === "alice" ?
    { ...player, cards: [card("A", "unknown")] } : player) };
  assert.equal(nextBot(close, "standard")?.action.kind, "dutch-intent");
  assert.equal(nextBot(close, "expert")?.action.kind, "discard");
  assert.deepEqual(nextBot(close, "expert"), nextBot(hiddenChanged, "expert"));
  const far = withObservedRivals(candidate, ["9", "9"], ["8", "Q"]);
  assert.equal(nextBot(far, "expert")?.action.kind, "dutch-intent");
});

test("les bots avancés consultent des cartes inconnues et Expert prépare une cible d’échange", () => {
  const look = table(["Q", "K", "5", "6", "7", "8"], undefined, "look-own");
  const [bot, alice, bob] = look.players;
  const hidden = { ...look, variants: { ...DEFAULT_VARIANTS, sixCards: true },
    players: [{ ...bot, botMemory: bot.botMemory?.slice(0, 3) }, alice, bob] };
  assert.deepEqual(nextBot(hidden, "expert")?.action,
    { kind: "power-card", target: { playerId: "bot", position: 3 }, handVersion: 0 });
  const opponents = { ...look, turn: { ...look.turn!, power: { kind: "look-other" as const, selected: [] } },
    dutch: { announcerId: "alice", announcedAt: 0, remainingPlayerIds: ["bot"] } };
  assert.deepEqual(nextBot(opponents, "standard")?.action,
    { kind: "power-card", target: { playerId: "alice", position: 0 }, handVersion: 0 });
  assert.deepEqual(nextBot(opponents, "expert")?.action,
    { kind: "power-card", target: { playerId: "bob", position: 0 }, handVersion: 0 });
});

test("un bot ne mémorise que les cartes autorisées et ignore les valeurs cachées", () => {
  for (const sixCards of [false, true]) {
    const round = createRound(members, { ...DEFAULT_VARIANTS, sixCards }, 100);
    assert.equal(beginPlay(round, 0).players[0].botMemory?.length, sixCards ? 3 : 2);
  }
  const round = createRound(members, DEFAULT_VARIANTS, 100);
  round.players[0].cards = [card("5"), card("6"), card("K"), card("Q")];
  const started = beginPlay(round, 0, () => 0);
  const state = { ...started, turn: { ...started.turn!, drawnCard: card("3") } };
  const hiddenChanged = { ...state, players: state.players.map((player) => player.id !== "bot" ? player :
    { ...player, cards: [card("5"), card("6"), card("2"), card("A")] }) };
  assert.deepEqual(nextBot(state), nextBot(hiddenChanged));
  const reaction = presentDiscard({ ...state, currentPlayerId: "bob" }, [card("Q", "visible")], 0);
  assert.equal(createBotScheduler().plan(reaction, 0), undefined);
  const played = step(state);
  assert.ok(played.players[0].botMemory?.some(({ face }) => face.rank === "3"));
});

test("le bot remplace sa pire carte uniquement si la carte tirée est meilleure que toute la main", () => {
  const take = table(["6", "4", "Q"], "3");
  const better = nextBot(take)!;
  assert.deepEqual(better.action, { kind: "replace", position: 2, handVersion: 0 });
  const played = step(take);
  assert.deepEqual(played.players[0].cards.map(({ rank }) => rank), ["6", "4", "3"]);
  assert.equal(played.discardPile.at(-1)?.rank, "Q");
  assert.deepEqual(getTurnView(played, "bob", 1_001)?.cardMotion?.move,
    { kind: "bot-discard", playerId: "bot", slot: 1, face: { rank: "Q", suit: "spades" } });
  for (const drawn of ["4", "5"] as const) {
    assert.equal(nextBot(table(["6", "4", "Q"], drawn))?.action.kind, "discard");
  }
});

test("un bot cible le joueur le plus proche de la victoire et apprend seulement les cartes révélées", () => {
  const look = table(["K", "6", "Q"], undefined, "look-other");
  assert.deepEqual(nextBot(look)?.action, { kind: "power-card", target: { playerId: "alice", position: 0 }, handVersion: 0 });
  const known = step(look);
  assert.deepEqual(known.players[0].botMemory?.filter(({ playerId }) => playerId === "alice"),
    [{ playerId: "alice", slot: 0, cardId: "alice-0", face: { rank: "2", suit: "spades" } }]);
  assert.equal(known.players[1].botMemory, undefined);
  assert.doesNotMatch(JSON.stringify(getTurnView(known, "bob", 1_001)), /botMemory|alice-0|"rank":"2"/);
  const swing = { ...known, turn: { ...known.turn!, power: { kind: "blind-swap" as const, selected: [] } } };
  const selecting = step(swing, 2_000);
  assert.deepEqual(nextBot(selecting)?.action,
    { kind: "power-card", target: { playerId: "alice", position: 0 }, handVersion: 0 });
  const pending = step(selecting, 3_000);
  assert.equal(nextBot(pending), null);
  const swapped = expireTurn(pending, 1, 3_500);
  assert.equal(swapped.players[0].cards[2].rank, "2");
  assert.equal(swapped.players[1].cards[0].rank, "Q");
});

test("le Valet évite un échange défavorable et le Joker vise la main la plus courte", () => {
  const valet = table(["K", "A"], undefined, "look-and-swap");
  const second = step(step(valet));
  assert.equal(nextBot(second)?.action.kind, "power-pass");
  const joker = table(["Q", "6", "4"], undefined, "give-card");
  assert.deepEqual(nextBot(joker)?.action, { kind: "power-player", playerId: "alice" });
  assert.equal(step(joker).players[1].cards.length, 3);
  const protectedTable = { ...joker, dutch: { announcerId: "alice", remainingPlayerIds: ["bot", "bob"], announcedAt: 0 } };
  assert.deepEqual(nextBot(protectedTable)?.action, { kind: "power-player", playerId: "bob" });
});

test("le bot annonce Dutch avec une main faible et une marge sur chaque adversaire", () => {
  const scored = table(["K", "2"], "9");
  assert.deepEqual(nextBot(scored)?.action, { kind: "dutch-intent", enabled: true });
  const armed = step(scored);
  assert.ok(armed.turn?.dutchArmed);
  assert.equal(nextBot(armed)?.action.kind, "discard");
  assert.equal(nextBot(table(["5", "6", "Q"], "4"))?.action.kind, "replace");
  const close = { ...scored, players: scored.players.map((player) =>
    player.id === "alice" ? { ...player, cards: player.cards.slice(0, 1) } : player) };
  const lessRisky = { ...close, turn: { ...close.turn!, drawnCard: card("Q") } };
  assert.deepEqual(nextBot(lessRisky)?.action, { kind: "dutch-intent", enabled: true });
  const poorLead = { ...lessRisky, players: lessRisky.players.map((player) =>
    player.id === "bot" ? rememberHand({ ...player, cards: [card("4"), card("A")] }) : player) };
  assert.equal(nextBot(poorLead)?.action.kind, "discard");
});

test("les bots réagissent selon la variante puis restent présents à la manche suivante", () => {
  const base = presentDiscard({ ...table(["6", "Q", "K"]), currentPlayerId: "bob" }, [card("6", "top")], 0);
  const adjacent = { ...base, variants: { ...base.variants, plusMinusOne: true } };
  const clock = createBotScheduler(() => 900);
  assert.equal(clock.plan(adjacent, 0), undefined);
  const reacted = wake(clock, base, 0, 900);
  assert.equal(reacted.players[0].cards.length, 2);
  assert.equal(reacted.cardMotion?.move.kind, "reaction");
  const result = finishRound(reacted, 1_200);
  const next = startNextRound(result, 1, members, 1_300, () => 0);
  assert.equal(next.players[0].isBot, true);
  assert.equal(next.players[0].cards.length, 4);
});

function competingBots(infinitePose = false) {
  const base = table(["6", "K"]);
  return presentDiscard({
    ...base,
    currentPlayerId: "bob",
    variants: { ...base.variants, infinitePose },
    players: base.players.map((player) => player.id === "alice"
      ? rememberHand({ ...player, isBot: true, cards: [card("6", "second"), ...player.cards] }) : player),
  }, [card("6", "top")], 0);
}

test("les bots réagissent dans l’ordre de leur propre délai, avec ou sans Pose infinie", () => {
  for (const infinite of [false, true]) {
    const state = competingBots(infinite);
    const samples: string[] = [];
    const clock = createBotScheduler((id) => {
      samples.push(id);
      return id === "alice" ? 800 : 1_000;
    });
    const first = wake(clock, state, 0, 800);
    assert.deepEqual(samples, ["bot", "alice"]);
    assert.equal(first.reaction.notice?.playerId, "alice");
    const second = wake(clock, first, 800, 1_000);
    assert.equal(second === first, !infinite);
    assert.equal(second.reaction.notice?.playerId, infinite ? "bot" : "alice");
  }
});

test("les bots conservent le délai de réaction déjà tiré pendant une pause", () => {
  const state = competingBots();
  const clock = createBotScheduler((id) => id === "alice" ? 800 : 2_000);
  assert.equal(clock.plan(state, 0)?.at, 800);
  assert.equal(clock.plan(resumeGameClock(state, 5_000), 5_500)?.at, 5_800);
});

test("une réaction en préparation et la réflexion du bot actif avancent en parallèle", () => {
  const base = competingBots();
  const state = { ...base, currentPlayerId: "alice", drawPile: [card("Q", "drawn")],
    players: base.players.map((player) => player.id === "alice" ? { ...player, botMemory: [] } : player) };
  const clock = createBotScheduler((id) => id === "bot" ? 1_200 : 1_850);
  const drawn = wake(clock, state, 0, 650);
  assert.equal(drawn.turn?.drawnCard?.id, "drawn");
  const reacted = wake(clock, drawn, 650, 1_200);
  assert.equal(reacted.reaction.notice?.playerId, "bot");
  const discarded = wake(clock, reacted, 1_200, 2_470);
  assert.equal(discarded.discardPile.at(-1)?.id, "drawn");
});

test("un bot peut encore recevoir une pénalité exactement 200 ms après la défausse humaine", () => {
  const base = competingBots();
  const state = { ...base, turn: { ...base.turn!, drawnCard: card("2", "human-draw") } };
  const clock = createBotScheduler((id) => id === "bot" ? 1_000 : 1_500);
  assert.equal(clock.plan(state, 0)?.at, 1_000);
  const human = playTurn(state, "bob", state.turn!.number, { kind: "discard" }, 800);
  assert.equal(human.discardPile.at(-1)?.id, "human-draw");
  const newer = presentDiscard(human, [...human.discardPile, card("8", "newer")], 850);
  const bot = newer.players[0];
  const event = clock.plan(newer, 850)!;
  assert.equal(event.at, 1_000);
  const apply = event.take()!;
  const penalized = apply(newer, 1_000);
  assert.equal(apply(newer, 1_001), newer);
  assert.equal(event.take(), undefined);
  assert.deepEqual(penalized.reaction.notice, { playerId: "bot", outcome: "penalty" });
  assert.equal(penalized.players[0].cards.length, bot.cards.length + 1);
  assert.equal(penalized.discardPile.at(-1)?.id, "newer");
  assert.equal(playTurn(newer, "bob", 1, { kind: "reaction", reference: 1, position: 0, handVersion: 0 }, 1_000), newer);
});

test("une tentative prévue après 201 ms est annulée, même après une deuxième défausse", () => {
  const state = competingBots(true);
  const clock = createBotScheduler((id) => id === "bot" ? 851 : 1_600);
  clock.plan(state, 0);
  const changed = presentDiscard(state, [...state.discardPile, card("9", "first-change")], 650);
  const newer = presentDiscard(changed, [...changed.discardPile, card("K", "second-change")], 800);
  assert.equal(wake(clock, newer, 800, 850), newer);
  const reacted = wake(clock, newer, 850, 1_701);
  assert.equal(reacted.reaction.notice?.outcome, "played");
  assert.equal(reacted.discardPile.at(-1)?.rank, "K");
});

test("la fin de manche et le départ d’un bot invalident leurs réactions en attente", () => {
  const state = competingBots();
  const clock = createBotScheduler((id) => id === "alice" ? 800 : 1_000);
  const event = clock.plan(state, 0)!;
  const left = applyDepartures(state, new Set(["bot", "bob"]), 350);
  assert.equal(event.take()!(left, 800), left);
  const last = clock.plan(left, 800)!;
  const result = finishRound(left, 950);
  assert.equal(last.take()!(result, 1_000), result);
  assert.equal(clock.plan(result, 1_000), undefined);

  const ending = { ...state, players: state.players.map((player) => player.id === "alice"
    ? { ...player, cards: player.cards.slice(0, 1) } : player) };
  const won = wake(clock, ending, 0, 800);
  assert.equal(won.phase, "results");
  assert.equal(clock.plan(won, 800), undefined);
});

test("une table de bots avance en gardant la temporisation de l’échange", () => {
  const base = competingBots();
  const players = base.players.map((player) => player.id === "bot"
    ? rememberHand({ ...player, cards: [player.cards[0], card("Q", "held")] })
    : { ...player, isBot: true as const });
  let state: GameState = { ...base, players,
    drawPile: ["draw-three", "draw-two", "draw-one"].map((id) => ({ id, rank: "K", suit: "hearts" })),
    cardMotion: { id: 1, at: 0, move: { kind: "swap", targets: [{ playerId: "bot", position: 0 }, { playerId: "bob", position: 0 }] } } };
  const clock = createBotScheduler(() => 500, () => 0);
  let time = 0;
  for (let i = 0; i < 10 && state.turn!.number < 4; i++) {
    const event = clock.plan(state, time)!;
    if (i === 0) assert.equal(event.at, 500);
    if (i === 2) assert.equal(event.at, SWAP_SETTLE_MS);
    assert.ok(event.at - time < 2_000);
    time = event.at;
    state = event.take()?.(state, time) ?? state;
  }
  assert.equal(state.turn!.number, 4);
});
