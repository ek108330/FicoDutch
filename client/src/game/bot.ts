import hubOptions from "../../../shared/hubOptions.json" with { type: "json" };
import type { BotDifficulty } from "../../../shared/hubTypes";
import { keepsReactionReference } from "../../../shared/botDifficulty.ts";
import { chooseBotBlindSwap } from "./botBlindSwap.ts";
import { announceImmediateDutch, chooseImmediateDiscard, chooseImmediatePower, immediateTable } from "./botImmediate.ts";
import { knownFace, readHand, unknownPoints } from "./botKnowledge.ts";
import { getCardValue } from "./cards.ts";
import { assessBotRound, canAnnounceDutch, chooseCard, chooseStrategicDiscard, chooseStrategicPower, reactionPlan } from "./botStrategy.ts";
import type { StrategicLevel } from "./botTactics.ts";
import type { BotObservation, GamePlayer, GameState, Power, PowerKind } from "./gameTypes";
import { observeCard } from "./memorization.ts";
import { canTargetCard, getPowerView, isPowerTargetLocked } from "./powers.ts";
import { canReactToDiscard, isDiscardReactionSpent, matchesDiscard } from "./reactions.ts";
import { playTurn, type TurnAction } from "./turn.ts";

type BotAction = { playerId: string; action: TurnAction };
type BotStep = BotAction & { delay: number };
const powerStepDelay = 720;
const drawDelay = 650;

export function getBotReactionDelay(difficulty: BotDifficulty, random = Math.random) {
  const { minReactionDelay, maxReactionDelay } = hubOptions.botDifficulty[difficulty];
  return minReactionDelay + Math.floor(random() * (maxReactionDelay - minReactionDelay + 1));
}

function knownPoints(bot: GamePlayer, player: GamePlayer, position: number) {
  const face = knownFace(bot, player, position);
  return face && getCardValue(face);
}

function estimatedScore(bot: GamePlayer, player: GamePlayer) {
  return player.cards.reduce((score, _, position) => score + (knownPoints(bot, player, position) ?? unknownPoints), 0);
}

function worstPosition(player: GamePlayer) {
  return player.cards.reduce((worst, _, position) =>
    (knownPoints(player, player, position) ?? unknownPoints) > (knownPoints(player, player, worst) ?? unknownPoints)
      ? position : worst, 0);
}

function pickOpponentCard(bot: GamePlayer, opponents: GamePlayer[], kind: PowerKind, protectedId?: string) {
  const targets = opponents.filter((player) => canTargetCard(kind, bot.id, player.id, protectedId) &&
    (kind !== "look-and-swap" || player.id !== protectedId))
    .flatMap((player) => player.cards.map((_, position) => ({ player, position, points: knownPoints(bot, player, position) })));
  const unknown = targets.find(({ points }) => points === undefined);
  if (kind === "look-other") return unknown ?? targets[0];
  const knownGood = targets.filter(({ points }) => points !== undefined && points < unknownPoints)
    .sort((a, b) => a.points! - b.points!)[0];
  return knownGood ?? unknown ?? targets.sort((a, b) => a.points! - b.points!)[0];
}

function playPower(state: GameState, bot: GamePlayer, opponents: GamePlayer[], worst: number, power: Power): TurnAction {
  const { kind, selected } = power;
  const pass: TurnAction = { kind: "power-pass" };
  if (kind === "give-card") {
    const recipient = opponents.find(({ id }) => canTargetCard(kind, bot.id, id, state.dutch?.announcerId));
    return recipient ? { kind: "power-player", playerId: recipient.id } : pass;
  }
  if (kind === "look-own") {
    if (selected.length) return { kind: "power-hide" };
    const unknown = bot.cards.findIndex((_, position) => !knownFace(bot, bot, position));
    return bot.cards.length ? chooseCard(bot, unknown >= 0 ? unknown : worst) : pass;
  }
  if (kind === "look-other" && selected.length) return { kind: "power-hide" };
  if (kind === "look-and-swap" && selected.length === 2) {
    const view = getPowerView(state, power, true).selection;
    const [own, other] = view?.revealed ?? [];
    return view?.canSwap && own && other && getCardValue(other.face) < getCardValue(own.face)
      ? { kind: "power-swap" } : pass;
  }

  const target = pickOpponentCard(bot, opponents, kind, state.dutch?.announcerId);
  if (!target || (kind === "look-and-swap" && !bot.cards.length)) return pass;
  if (kind === "look-other") return chooseCard(target.player, target.position);
  const ownPosition = selected.length ? bot.cards.findIndex(({ id }) => id === selected[0].cardId) : worst;
  if (!bot.cards[ownPosition]) return pass;
  return selected.length ? chooseCard(target.player, target.position) : chooseCard(bot, worst);
}

export function getBotReactionCard(state: GameState, bot: GamePlayer, difficulty: BotDifficulty = "easy") {
  const discard = state.discardPile.at(-1);
  if (!discard || isDiscardReactionSpent(state) || !canReactToDiscard(state, bot.id)) return undefined;
  if (keepsReactionReference(difficulty)) {
    const hand = readHand(bot, bot, difficulty === "expert").map((face, position) =>
      isPowerTargetLocked(state.turn?.power ?? null, bot.cards[position].id, state.dutch?.announcerId) ? undefined : face);
    const { position } = reactionPlan(hand, discard.rank, state.variants, difficulty === "expert" ? "expert" : "standard");
    return position === undefined ? undefined : bot.cards[position];
  }
  return bot.cards.find((card, index) => {
    const face = knownFace(bot, bot, index);
    return face && matchesDiscard(face.rank, discard.rank, state.variants.plusMinusOne) &&
      !isPowerTargetLocked(state.turn?.power ?? null, card.id, state.dutch?.announcerId);
  });
}

function activeBot(state: GameState) {
  const { turn } = state;
  if (state.phase !== "playing" || !turn || turn.finalReaction || turn.completed || turn.power?.pendingSwap) return;
  return state.players.find(({ id, isBot, hasLeft }) => id === state.currentPlayerId && isBot && !hasLeft);
}

export function getBotTurnDelay(state: GameState, difficulty: BotDifficulty) {
  if (!activeBot(state)) return;
  if (state.turn?.power) return powerStepDelay;
  if (!state.turn?.drawnCard) return drawDelay;
  return getBotTurnStep(state, difficulty)?.delay;
}

const drawnSteps = new WeakMap<GameState, Partial<Record<StrategicLevel | "standard-v2", BotStep>>>();

export function getBotTurnStep(state: GameState, difficulty: BotDifficulty = "easy", random = Math.random): BotStep | null {
  const { turn } = state;
  const bot = activeBot(state);
  if (!bot || !turn) return null;
  const playerId = bot.id;
  if (turn.power?.kind === "blind-swap") {
    return { playerId, delay: powerStepDelay, action: chooseBotBlindSwap(state, bot, difficulty, turn.power.selected[0], random) };
  }
  if (!turn.power && !turn.drawnCard) return {
    playerId, delay: drawDelay,
    action: state.drawPile.length || state.discardPile.length >= 2 ? { kind: "draw", source: "deck" } : { kind: "skip-empty" },
  };

  const delay = 820 + hubOptions.botDifficulty[difficulty].extraTurnPlayDelay;
  if (difficulty === "standard-v2") {
    if (turn.power) return { playerId, delay: powerStepDelay, action: chooseImmediatePower(immediateTable(state, bot), turn.power, random) };
    const cached = drawnSteps.get(state) ?? {};
    if (cached[difficulty]) return cached[difficulty];
    const table = immediateTable(state, bot);
    const choice = chooseImmediateDiscard(table, turn.drawnCard!);
    const mayConsult = choice.face?.rank === "8" || choice.face?.rank === "9" || choice.face?.rank === "J";
    const announce = !turn.dutchArmed && !mayConsult && announceImmediateDutch(table, choice.hand);
    const action: TurnAction = announce ? { kind: "dutch-intent", enabled: true } : choice.position === null
      ? { kind: "discard" } : { kind: "replace", position: choice.position, handVersion: bot.handVersion };
    const step = { playerId, delay: announce ? 630 : delay, action };
    drawnSteps.set(state, { ...cached, [difficulty]: step });
    return step;
  }
  if (difficulty === "standard" || difficulty === "expert") {
    if (turn.power) return { playerId, delay: powerStepDelay,
      action: chooseStrategicPower(assessBotRound(state, bot, difficulty), turn.power) };
    const cached = drawnSteps.get(state) ?? {};
    if (cached[difficulty]) return cached[difficulty];
    const round = assessBotRound(state, bot, difficulty);
    const choice = chooseStrategicDiscard(round, turn.drawnCard!);
    const mayConsult = choice.face?.rank === "8" || choice.face?.rank === "9" || choice.face?.rank === "J";
    const announce = !turn.dutchArmed && !mayConsult && canAnnounceDutch(round, choice);
    const action: TurnAction = announce ? { kind: "dutch-intent", enabled: true } : choice.position === null
      ? { kind: "discard" } : { kind: "replace", position: choice.position, handVersion: bot.handVersion };
    const step = { playerId, delay: announce ? 630 : delay, action };
    drawnSteps.set(state, { ...cached, [difficulty]: step });
    return step;
  }

  const opponents = state.players.filter(({ id, hasLeft }) => id !== playerId && !hasLeft)
    .sort((a, b) => a.cards.length - b.cards.length || estimatedScore(bot, a) - estimatedScore(bot, b) || a.totalScore - b.totalScore);
  const worst = worstPosition(bot);
  if (turn.power) return { playerId, delay: powerStepDelay, action: playPower(state, bot, opponents, worst, turn.power) };
  const drawnPoints = getCardValue(turn.drawnCard!);
  const take = bot.cards.length > 0 && bot.cards.every((_, position) => drawnPoints < (knownPoints(bot, bot, position) ?? unknownPoints));
  const handPoints = estimatedScore(bot, bot);
  const expectedScore = take ? handPoints - (knownPoints(bot, bot, worst) ?? unknownPoints) + drawnPoints : handPoints;
  if (!state.dutch && !turn.dutchArmed && opponents.length && expectedScore <= (bot.cards.length <= 2 ? 10 : 6) &&
      opponents.every((opponent) => estimatedScore(bot, opponent) >= expectedScore + 5)) {
    return { playerId, action: { kind: "dutch-intent", enabled: true }, delay: 630 };
  }

  return {
    playerId, delay,
    action: take ? { kind: "replace", position: worst, handVersion: bot.handVersion } : { kind: "discard" },
  };
}

export function playBotStep(state: GameState, step: BotAction, now: number) {
  const next = playTurn(state, step.playerId, state.turn?.number, step.action, now);
  if (next === state) return next;
  const observed: BotObservation[] = [];
  if (step.action.kind === "power-card" && next.turn?.power) {
    for (const { target, face } of getPowerView(next, next.turn.power, true).selection?.revealed ?? []) {
      const player = next.players.find(({ id }) => id === target.playerId);
      if (player?.cards[target.position]) observed.push(observeCard(player, target.position, face));
    }
  }
  if (step.action.kind === "replace" && state.turn?.drawnCard) {
    const player = next.players.find(({ id }) => id === step.playerId);
    const position = player?.cards.findIndex(({ id }) => id === state.turn?.drawnCard?.id) ?? -1;
    if (player && position >= 0) observed.push(observeCard(player, position));
  }
  if (!observed.length) return next;
  return {
    ...next,
    players: next.players.map((player) => player.id === step.playerId ? {
      ...player,
      botMemory: [...(player.botMemory ?? []).filter((card) =>
        !observed.some((other) => other.playerId === card.playerId && other.slot === card.slot)), ...observed],
    } : player),
  };
}
