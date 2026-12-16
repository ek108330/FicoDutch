import assert from "node:assert/strict";
import test from "node:test";
import { BOT_DIFFICULTIES, DEFAULT_BOT_DIFFICULTY, botDifficultyLabel } from "../../shared/botDifficulty.ts";
import { getBotReactionCard, getBotReactionDelay, getBotTurnStep, playBotStep } from "../src/game/bot.ts";
import { assessBotRound } from "../src/game/botTactics.ts";
import { createBotScheduler } from "../src/game/botScheduler.ts";
import type { Card, CardRank } from "../src/game/cards.ts";
import { createRound } from "../src/game/createRound.ts";
import { resumeGameClock } from "../src/game/gameClock.ts";
import type { GameState, PowerKind } from "../src/game/gameTypes.ts";
import { presentDiscard } from "../src/game/reactions.ts";
import { startNextRound } from "../src/game/roundCycle.ts";
import { finishRound } from "../src/game/hands.ts";
import { observeCard } from "../src/game/memorization.ts";
import { resolveBlindSwap } from "../src/game/powers.ts";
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

test("les cinq libellés, profils horaires et noms historiques sont distincts", () => {
  assert.equal(DEFAULT_BOT_DIFFICULTY, "standard-v2");
  assert.deepEqual(BOT_DIFFICULTIES.map((id) => botDifficultyLabel(id)),
    ["Bot débutant", "Bot facile", "Bot standard", "Bot expert", "Bot stratégiste"]);
  assert.equal(botDifficultyLabel("standard", true), "Bot standard");
  assert.equal(botDifficultyLabel("expert", true), "Bot expert");
  assert.equal(getBotReactionDelay("standard-v2", () => 0), 1_000);
  assert.equal(getBotReactionDelay("standard-v2", () => 1 - Number.EPSILON), 2_500);
  assert.equal(nextBot(table(["6", "4", "Q"], "3"), "standard-v2")?.delay, 1_320);
});

test("le nouveau Standard refuse un 10 offensif mais utilise un échange personnel avantageux", () => {
  const noGain = table(["K", "A"], undefined, "blind-swap");
  assert.equal(nextBot(noGain, "standard-v2")?.action.kind, "power-pass");
  for (const id of ["beginner", "easy", "standard", "expert"] as const) {
    assert.equal(nextBot(noGain, id)?.action.kind, "power-card");
  }
  const gain = withObservedRivals(table(["Q", "A"], undefined, "blind-swap"), ["2", "8"], ["4", "7"]);
  const first = playBotStep(gain, nextBot(gain, "standard-v2")!, 720);
  const second = playBotStep(first, nextBot(first, "standard-v2")!, 1_440);
  const exchanged = expireTurn(second, 1, 1_940);
  assert.deepEqual(exchanged.players[0].cards.map(({ rank }) => rank), ["2", "A"]);
});

test("le Valet du nouveau Standard cherche un échange puis mémorise uniquement les faces révélées", () => {
  const board = withObservedRivals(table(["Q", "3", "6", "7"], undefined, "look-and-swap"), ["A", "9"], ["3", "6", "8"]);
  const [bot, ...rivals] = board.players;
  const game = { ...board, variants: { ...DEFAULT_VARIANTS, infinitePose: true, plusMinusOne: true },
    players: [{ ...bot, botMemory: bot.botMemory?.filter(({ cardId }) => cardId === "bot-0" || cardId === "bot-1") }, ...rivals] };
  const first = playBotStep(game, nextBot(game, "standard-v2")!, 720);
  const second = playBotStep(first, nextBot(first, "standard-v2")!, 1_440);
  assert.deepEqual(second.turn?.power?.selected.map(({ playerId }) => playerId), ["bot", "alice"]);
  assert.deepEqual(second.players[0].botMemory?.map(({ cardId }) => cardId).sort(), ["alice-0", "bot-0", "bot-1"]);
  assert.equal(nextBot(second, "standard-v2")?.action.kind, "power-swap");
  const protectedGame = { ...game, dutch: { announcerId: "alice", announcedAt: 0, remainingPlayerIds: ["bot"] } };
  const protectedFirst = playBotStep(protectedGame, nextBot(protectedGame, "standard-v2")!, 3_000);
  const target = nextBot(protectedFirst, "standard-v2")?.action;
  assert.equal(target?.kind === "power-card" && target.target.playerId, "bob");
});

test("le Standard réagit comme l’ancien Standard et n’utilise pas le suivi mémoriel du Stratégiste", () => {
  const game = table(["8", "7", "9"]);
  const variants = { ...DEFAULT_VARIANTS, infinitePose: true, plusMinusOne: true };
  const state = presentDiscard({ ...game, variants, currentPlayerId: "alice" }, [card("8", "shown-eight")], 0);
  assert.equal(getBotReactionCard(state, state.players[0], "standard-v2")?.id, getBotReactionCard(state, state.players[0], "standard")?.id);
  const [bot, ...rivals] = state.players;
  const observedSwap = { ...bot, botMemory: bot.botMemory?.map((card) => ({ ...card, followedPublicSwap: true as const })) };
  const changed = { ...state, players: [observedSwap, ...rivals] };
  assert.equal(getBotReactionCard(changed, observedSwap, "standard-v2"), undefined);
  assert.equal(getBotReactionCard(changed, observedSwap, "easy"), undefined);
  assert.ok(getBotReactionCard(changed, observedSwap, "expert"));
});

test("le nouveau Standard utilise un seuil Dutch personnel et renonce aux consultations différées", () => {
  const low = withObservedRivals(table(["K", "3"], "Q"), ["9", "9"], ["8", "Q"]);
  assert.deepEqual(nextBot(low, "standard-v2")?.action, { kind: "dutch-intent", enabled: true });
  const high = withObservedRivals(table(["7", "6"], "Q"), ["9", "9"], ["8", "Q"]);
  assert.equal(nextBot(high, "standard-v2")?.action.kind, "discard");
  const view = table(["5", "6", "Q"], undefined, "look-other");
  assert.equal(nextBot(view, "standard-v2")?.action.kind, "power-pass");
  const final = { ...high, dutch: { announcerId: "alice", announcedAt: 0, remainingPlayerIds: ["bot"] },
    turn: { ...high.turn!, drawnCard: card("A") } };
  assert.equal(nextBot(final, "standard-v2")?.action.kind, "replace");
});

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
  const duel = table(["Q", "K"], "10");
  const pair = { ...duel, players: duel.players.slice(0, 2), variants: { ...DEFAULT_VARIANTS, plusMinusOne: true } };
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

const levels = ["beginner", "easy", "standard", "expert"] as const;

function chooseSwap(state: GameState, level: typeof levels[number], random = () => 0, now = 0) {
  const first = nextBot(state, level, random)!;
  assert.equal(first.action.kind, "power-card");
  const started = playBotStep(state, first, now + 720);
  const second = nextBot(started, level, random)!;
  assert.equal(second.action.kind, "power-card");
  const pending = playBotStep(started, second, now + 1_440);
  assert.equal(pending.turn?.power?.pendingSwap, true);
  return { first: first.action, second: second.action, exchanged: expireTurn(pending, 1, pending.turn!.deadline) };
}

test("le 10 privilégie un échange personnel à tous les niveaux et choisit selon la difficulté", () => {
  const state = withObservedRivals(table(["4", "Q"], undefined, "blind-swap"), ["2", "3"], ["A", "9"]);
  for (const level of levels) {
    const { first, second } = chooseSwap(state, level);
    assert.deepEqual(first.target, { playerId: "bot", position: level === "beginner" ? 0 : 1 });
    assert.deepEqual(second.target, level === "beginner" ? { playerId: "alice", position: 1 } : { playerId: "bob", position: 0 });
  }
});

test("avec le 10, tous les niveaux pénalisent d’abord le rival au meilleur score estimé de manche", () => {
  const board = withObservedRivals(table(["K", "A"], undefined, "blind-swap"), ["A", "2"], ["9", "9"]);
  const state = { ...board, players: board.players.map((player) => ({ ...player, totalScore: player.id === "alice" ? 90 : 0 })) };
  for (const level of levels) {
    const { first, second, exchanged } = chooseSwap(state, level);
    assert.deepEqual(first.target, { playerId: "alice", position: 0 });
    assert.equal(second.target.playerId, "bob");
    assert.deepEqual(exchanged.players.slice(0, 2).map(({ cards }) => cards.map(({ rank }) => rank)), [["K", "A"], ["9", "2"]]);
    assert.equal(exchanged.players[2].cards[second.target.position].rank, "A");
    const protectedTable = { ...state, dutch: { announcerId: "alice", announcedAt: 0, remainingPlayerIds: ["bot"] } };
    assert.equal(nextBot(protectedTable, level)?.action.kind, "power-pass");
  }
});

test("le 10 utilise les observations partielles puis échange à l’aveugle quand les mains sont inconnues", () => {
  const board = withObservedRivals(table(["K", "A"], undefined, "blind-swap"), ["A", "2"], ["9", "9"]);
  const [bot, alice, bob] = board.players;
  const onlyOwn = bot.botMemory?.filter(({ playerId }) => playerId === bot.id);
  const missing = { ...board, players: [{ ...bot, botMemory: onlyOwn }, alice, bob] };
  const partial = { ...board, players: [{ ...bot, botMemory: [...onlyOwn!, observeCard(alice, 1)] }, alice, bob] };
  const differentFaces = { ...missing, players: missing.players.map((player) => player.id === bot.id ? player
    : { ...player, cards: player.cards.map((entry) => ({ ...entry, rank: "Q" as const })) }) };
  for (const level of levels) {
    const known = chooseSwap(partial, level);
    assert.deepEqual(known.first.target, { playerId: "alice", position: 1 });
    const lowRandom = chooseSwap(missing, level);
    const highRandom = chooseSwap(missing, level, () => 0.99);
    assert.deepEqual(lowRandom.first.target, { playerId: "alice", position: 0 });
    assert.deepEqual(highRandom.first.target, { playerId: "bob", position: 1 });
    assert.notEqual(lowRandom.first.target.playerId, lowRandom.second.target.playerId);
    assert.notEqual(highRandom.first.target.playerId, highRandom.second.target.playerId);
    assert.deepEqual(nextBot(differentFaces, level, () => 0.99), nextBot(missing, level, () => 0.99));
  }
});

test("le 10 peut toujours échanger entre adversaires à égalité et passe si aucun échange demandé n’est légal", () => {
  const board = withObservedRivals(table(["K", "A"], undefined, "blind-swap"), ["4", "4"], ["4", "4"]);
  for (const level of levels) {
    assert.equal(chooseSwap(board, level).exchanged.cardMotion?.move.kind, "swap");
    assert.equal(nextBot({ ...board, players: board.players.slice(0, 2) }, level)?.action.kind, "power-pass");
    const empty = { ...board, players: board.players.map((player) => player.isBot ? player : { ...player, cards: [] }) };
    assert.equal(nextBot(empty, level)?.action.kind, "power-pass");
    const departed = { ...board, players: board.players.map((player) => player.id === "bob" ? { ...player, hasLeft: true } : player) };
    const { first, second } = chooseSwap(departed, level);
    assert.equal(first.target.playerId, "alice");
    assert.equal(second.target.playerId, "bob");
  }
});

test("Expert peut casser une suite adverse avec le 10 même si la nouvelle carte vaut moins de points", () => {
  const board = withObservedRivals(table(["K", "A", "2"], undefined, "blind-swap"),
    ["8", "9", "10"], ["8", "8", "8", "7", "7", "7"]);
  assert.deepEqual(nextBot(board, "expert", () => 0)?.action,
    { kind: "power-card", target: { playerId: "alice", position: 0 }, handVersion: 0 });
  const withChain = { ...board, variants: { ...DEFAULT_VARIANTS, infinitePose: true, plusMinusOne: true } };
  assert.deepEqual(nextBot(withChain, "expert", () => 0)?.action,
    { kind: "power-card", target: { playerId: "alice", position: 1 }, handVersion: 0 });
});

test("le 10 révise une sélection encore valide si une réaction fait disparaître le seul échange personnel", () => {
  const board = withObservedRivals(table(["Q"], undefined, "blind-swap"), ["9", "Q"], ["Q", "Q"]);
  const state = presentDiscard({ ...board, variants: { ...DEFAULT_VARIANTS, plusMinusOne: true } }, [card("10")], 0);
  const clock = createBotScheduler(() => 4_000, () => 0);
  const select = clock.plan(state, 0, "expert")!;
  const first = select.take()!(state, select.at);
  assert.equal(first.turn?.power?.selected[0]?.playerId, "bot");
  const reacted = playTurn(first, "alice", 1, { kind: "reaction", position: 0, reference: 1, handVersion: 0 }, 850);
  assert.equal(reacted.discardPile.at(-1)?.rank, "9");
  assert.equal(nextBot(reacted, "expert", () => 0)?.action.kind, "power-clear-selection");
  const finish = clock.plan(reacted, 850, "expert")!;
  const reset = finish.take()!(reacted, finish.at);
  assert.deepEqual(reset.turn?.power?.selected, []);
  const { first: newFirst, second: newSecond } = chooseSwap(reset, "expert", () => 0, finish.at);
  assert.equal(newFirst.target.playerId, "alice");
  assert.equal(newSecond.target.playerId, "bob");
  const stale = playTurn(reacted, "bot", 1,
    { kind: "power-card", target: { playerId: "alice", position: 0 }, handVersion: 0 }, finish.at);
  assert.equal(stale, reacted);
});

test("Expert suit les cartes déjà connues à travers un échange public sans découvrir les autres", () => {
  const board = table(["9", "Q"], undefined, "blind-swap");
  const [bot, alice, bob] = board.players;
  const [from] = alice.cards;
  const to = bob.cards[1];
  const power = { kind: "blind-swap" as const, pendingSwap: true as const,
    selected: [{ playerId: alice.id, cardId: from.id }, { playerId: bob.id, cardId: to.id }] };
  const observed = { ...board, players: [{ ...bot, botMemory: [...bot.botMemory!, observeCard(alice, 0)] }, alice, bob] };
  const moved = resolveBlindSwap({ ...observed, currentPlayerId: alice.id }, power, 500)!;
  const memory = moved.players[0].botMemory!;
  assert.deepEqual(memory.find(({ cardId }) => cardId === from.id),
    { ...observeCard(moved.players[2], 1), followedPublicSwap: true });
  assert.equal(memory.find(({ cardId }) => cardId === to.id), undefined);
  const { second } = chooseSwap({ ...moved, currentPlayerId: bot.id }, "expert", () => 0, 500);
  assert.deepEqual(second.target, { playerId: "bob", position: 1 });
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

test("les bots avancés visent le rival au score avec le Joker+, et Expert protège son Dutch", () => {
  const joker = withObservedRivals(table(["Q", "6", "4"], undefined, "give-card"), ["Q", "Q"], ["A", "2", "3"]);
  assert.deepEqual(nextBot(joker, "standard")?.action, { kind: "power-player", playerId: "bob" });
  assert.deepEqual(nextBot(joker, "expert")?.action, { kind: "power-player", playerId: "bob" });
  const dutch = { ...joker, dutch: { announcerId: "bob", announcedAt: 0, remainingPlayerIds: ["bot", "alice"] } };
  for (const level of ["standard", "expert"] as const) {
    assert.deepEqual(nextBot(dutch, level)?.action, { kind: "power-player", playerId: "alice" });
  }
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

test("les bots chercheraient une carte adverse inconnue avant le Dutch et donnent la priorité aux effets immédiats après", () => {
  const look = table(["Q", "K", "5", "6", "7", "8"], undefined, "look-own");
  const [bot, alice, bob] = look.players;
  const hidden = { ...look, variants: { ...DEFAULT_VARIANTS, sixCards: true },
    players: [{ ...bot, botMemory: bot.botMemory?.slice(0, 3) }, alice, bob] };
  assert.deepEqual(nextBot(hidden, "expert")?.action,
    { kind: "power-card", target: { playerId: "bot", position: 3 }, handVersion: 0 });
  const opponents = { ...look, turn: { ...look.turn!, power: { kind: "look-other" as const, selected: [] } } };
  const final = { ...opponents, dutch: { announcerId: "alice", announcedAt: 0, remainingPlayerIds: ["bot"] } };
  for (const level of ["standard", "expert"] as const) {
    assert.deepEqual(nextBot(opponents, level)?.action,
      { kind: "power-card", target: { playerId: "alice", position: 0 }, handVersion: 0 });
    assert.equal(nextBot(final, level)?.action.kind, "power-pass");
  }
});

const advancedLevels = ["standard", "expert"] as const;
const variantKeys = Object.keys(DEFAULT_VARIANTS) as (keyof typeof DEFAULT_VARIANTS)[];
const allVariants = Object.fromEntries(variantKeys.map((key) => [key, true])) as typeof DEFAULT_VARIANTS;

function playNext(state: GameState, level: typeof advancedLevels[number], now: number) {
  return playBotStep(state, nextBot(state, level)!, now);
}

test("le Valet peut consulter deux cartes personnelles inconnues sans les échanger dans les 16 configurations", () => {
  for (const level of advancedLevels) for (let mask = 0; mask < 16; mask++) {
    const variants = Object.fromEntries(variantKeys.map((key, index) => [key, Boolean(mask & (1 << index))])) as typeof DEFAULT_VARIANTS;
    const board = variants.sixCards ? table(["2", "3", "4", "5", "6", "7"], undefined, "look-and-swap")
      : table(["2", "3", "5", "6"], undefined, "look-and-swap");
    const [bot, ...rivals] = board.players;
    const initiallyKnown = variants.sixCards ? 3 : 2;
    const game = { ...board, variants, players: [{ ...bot, botMemory: bot.botMemory?.slice(0, initiallyKnown) },
      ...rivals.map((player) => ({ ...player, cards: bot.cards.map((face, index) => card(face.rank, `${player.id}-${index}`)) }))] };
    const first = playNext(game, level, 720);
    assert.equal(first.turn?.power?.selected[0]?.playerId, "bot", `${level}, variantes ${mask}`);
    assert.equal(first.players[0].botMemory?.length, initiallyKnown);
    const looked = playNext(first, level, 1_440);
    assert.deepEqual(looked.turn?.power?.selected.map(({ playerId }) => playerId), ["bot", "bot"], `${level}, variantes ${mask}`);
    assert.equal(looked.players[0].botMemory?.length, initiallyKnown + 2);
    assert.equal(nextBot(looked, level)?.action.kind, "power-pass");
    const done = playNext(looked, level, 2_160);
    assert.deepEqual(done.players[0].cards, bot.cards);
    assert.equal(done.currentPlayerId, "alice");
  }
});

test("le Valet compare mémoire, amélioration personnelle et affaiblissement d’un adversaire", () => {
  for (const level of advancedLevels) {
    const guaranteed = withObservedRivals(table(["Q", "3", "6", "7"], undefined, "look-and-swap"),
      ["A", "7", "9"], ["3", "6", "7", "8"]);
    const [bot, ...rivals] = guaranteed.players;
    const game = { ...guaranteed, players: [{ ...bot, botMemory: bot.botMemory?.filter((card) =>
      card.playerId !== "bot" || card.slot < 2) }, ...rivals] };
    const looked = playNext(playNext(game, level, 720), level, 1_440);
    assert.deepEqual(looked.turn?.power?.selected, [{ playerId: "bot", cardId: "bot-0" }, { playerId: "alice", cardId: "alice-0" }]);
    assert.equal(nextBot(looked, level)?.action.kind, "power-swap");
    assert.equal(playNext(looked, level, 2_160).players[0].cards[0].rank, "A");

    const full = table(["K", "A", "2"], undefined, "look-and-swap");
    const revealed = playNext(playNext(full, level, 720), level, 1_440);
    assert.equal(revealed.turn?.power?.selected.filter(({ playerId }) => playerId !== "bot").length, 2);
    assert.equal(revealed.players[0].botMemory?.length, 5);
    const ready = nextBot(revealed, level)?.action.kind === "dutch-intent" ? playNext(revealed, level, 2_160) : revealed;
    const choice = nextBot(ready, level)?.action.kind;
    assert.ok(choice === "power-swap" || choice === "power-pass");
    const resolved = playNext(ready, level, 2_880);
    assert.deepEqual(resolved.players[0].cards, full.players[0].cards);
  }
});

test("le Dutch oriente immédiatement le Valet vers un gain net et protège l’annonceur", () => {
  for (const level of advancedLevels) {
    const game = withObservedRivals(table(["Q", "3", "6", "7"], undefined, "look-and-swap"), ["K", "A"], ["4", "9"]);
    const final = { ...game, variants: allVariants, dutch: { announcerId: "alice", announcedAt: 0, remainingPlayerIds: ["bot"] } };
    assert.equal(assessBotRound(final, final.players[0], level).future, 0);
    const looked = playNext(playNext(final, level, 3_000), level, 3_720);
    assert.deepEqual(looked.turn?.power?.selected.map(({ playerId }) => playerId), ["bot", "bob"]);
    assert.equal(nextBot(looked, level)?.action.kind, "power-swap");
  }
});

test("une consultation peut armer un Dutch après vérification sur un pouvoir de vision", () => {
  for (const level of advancedLevels) {
    const game = withObservedRivals(table(["K", "2"], undefined, "look-own"), ["Q", "Q"], ["9", "9"]);
    const [bot, ...rivals] = game.players;
    const before = { ...game, players: [{ ...bot, botMemory: bot.botMemory?.filter(({ playerId, slot }) => playerId !== "bot" || slot !== 0) }, ...rivals] };
    const viewed = playNext(before, level, 720);
    assert.deepEqual(nextBot(viewed, level)?.action, { kind: "dutch-intent", enabled: true });
    const armed = playNext(viewed, level, 1_440);
    assert.equal(nextBot(armed, level)?.action.kind, "power-hide");
    assert.equal(playNext(armed, level, 2_160).dutch?.announcerId, "bot");
  }
});

test("l’état des mains influe sur l’horizon même au même tour, et un pouvoir coûteux reste risqué au Dutch", () => {
  const early = table(["6", "7", "Q", "Q", "K", "3"], "8");
  const [bot, ...rivals] = early.players;
  const game = { ...early, variants: { ...DEFAULT_VARIANTS, sixCards: true }, players: [
    { ...bot, botMemory: bot.botMemory?.slice(0, 3) }, ...rivals.map((player) => ({ ...player, cards: bot.cards })),
  ] };
  const scarce = { ...game, players: game.players.map((player) => player.id === "alice" ? { ...player, cards: player.cards.slice(0, 1) } : player) };
  const low = table(["5", "6", "7"], "J");
  const final = { ...low, dutch: { announcerId: "alice", announcedAt: 0, remainingPlayerIds: ["bot"] } };
  for (const level of advancedLevels) {
    const horizon = assessBotRound(game, game.players[0], level).future;
    assert.ok(horizon > assessBotRound(scarce, scarce.players[0], level).future);
    assert.equal(nextBot(game, level)?.action.kind, "replace");
    assert.equal(nextBot(final, level)?.action.kind, "discard");
  }
});

test("Standard reprogramme une réaction légale sur la nouvelle défausse sans raccourcir son délai", () => {
  const tableWithReaction = { ...table(["5", "6", "7"]), currentPlayerId: "alice" };
  const original = presentDiscard(tableWithReaction, [card("5", "original")], 0);
  const clock = createBotScheduler(() => 1_000);
  const queued = clock.plan(original, 0, "standard");
  assert.equal(queued?.at, 1_000);
  const next = presentDiscard(original, [...original.discardPile, card("7", "nouvelle")], 900);
  const pending = clock.plan(next, 900, "standard");
  assert.equal(queued!.take(), undefined);
  assert.equal(pending?.at, 1_900);
  const reacted = pending!.take()!(next, pending!.at);
  assert.equal(reacted.discardPile.at(-1)?.rank, "7");
  assert.equal(reacted.players[0].cards.length, 2);
});

test("le remplacement caché fait oublier la carte déplacée et un recyclage ne rétablit pas une ancienne observation", () => {
  const game = withObservedRivals(table(["5", "8", "Q"]), ["2", "9"], ["5", "7"]);
  const [bot, alice] = game.players;
  const active = { ...game, currentPlayerId: alice.id, turn: { ...game.turn!, drawnCard: card("A", "replacement") } };
  const changed = playTurn(active, alice.id, active.turn.number, { kind: "replace", position: 0, handVersion: 0 }, 1_000);
  assert.equal(changed.players[0].botMemory?.some(({ cardId }) => cardId === "alice-0"), false);
  const reappeared = { ...changed, players: changed.players.map((player) => player.id === alice.id ?
    { ...player, cards: alice.cards } : player) };
  for (const level of advancedLevels) {
    const rival = assessBotRound(reappeared, reappeared.players[0], level).rivals.find(({ player }) => player.id === "alice");
    assert.equal(rival?.cards[0], undefined);
    assert.equal(rival?.cards[1]?.rank, "9");
  }
  assert.equal(bot.botMemory?.some(({ cardId }) => cardId === "alice-0"), true);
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
  const bot = next.players.find(({ id }) => id === "bot");
  assert.equal(bot?.isBot, true);
  assert.equal(bot.cards.length, 4);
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
