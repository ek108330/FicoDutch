import { getCardFace, type CardFace } from "./cards.ts";
import type { BotObservation, GamePlayer, GameState } from "./gameTypes";
import { getHandLayout } from "./handLayout.ts";
import { journalCard, logMatch } from "./matchJournal.ts";

export type MemorizedCard = {
  position: number;
  face: CardFace;
};

export type MemorizeRequest = {
  type: "memorize";
  roundNumber: number;
  clockVersion: number;
  position: number;
};

export function setMemorizationReady(round: GameState, playerId: string, ready: unknown, now: number, deadline: number): GameState {
  if (round.phase !== "memorization" || now >= deadline || typeof ready !== "boolean") return round;
  const player = round.players.find(({ id, isBot, hasLeft }) => playerId === id && !isBot && !hasLeft);
  if (!player || !!player.memorizationReady === ready ||
      (ready && player.memorizedPositions?.length !== memorizationLimit(round.variants.sixCards))) return round;
  return { ...round, players: round.players.map((entry) => entry === player ? { ...player, memorizationReady: ready } : entry) };
}

export function allPlayersMemorized(round: GameState) {
  const humans = round.players.filter(({ isBot, hasLeft }) => !isBot && !hasLeft);
  return round.phase === "memorization" && humans.length > 0 && humans.every(({ memorizationReady }) => memorizationReady);
}

export function memorizationLimit(sixCards: boolean) {
  return sixCards ? 3 : 2;
}

export function observeCard(player: GamePlayer, position: number, face = getCardFace(player.cards[position])): BotObservation {
  return { playerId: player.id, slot: getHandLayout(player.cards.length, player.handLayout).slots[position],
    cardId: player.cards[position].id, face };
}

function botMemorizationPositions(player: GamePlayer, sixCards: boolean) {
  return player.cards.slice(0, memorizationLimit(sixCards)).map((_, position) => position);
}

export function memorizeBotCards(state: GameState) {
  return state.players.map((player) => !player.isBot || player.hasLeft ? player : {
    ...player, botMemory: botMemorizationPositions(player, state.variants.sixCards).map((position) => observeCard(player, position)),
  });
}

export function getOtherMemorizedPositions(round: GameState, viewerId: string): Record<string, number[]> {
  if (round.phase !== "memorization") return {};
  return Object.fromEntries(round.players.filter(({ id, hasLeft }) => id !== viewerId && !hasLeft)
    .map((player) => [player.id, player.isBot
      ? botMemorizationPositions(player, round.variants.sixCards)
      : player.memorizedPositions ?? []]));
}

export function memorizeCard(
  round: GameState,
  playerId: string,
  position: unknown,
  now: number,
  deadline: number
): GameState {
  if (round.phase !== "memorization" || now >= deadline ||
      typeof position !== "number" || !Number.isInteger(position)) return round;

  const player = round.players.find(({ id, hasLeft }) => id === playerId && !hasLeft);
  if (!player?.cards[position]) return round;
  const chosen = player.memorizedPositions ?? [];
  if (chosen.includes(position) || chosen.length >= memorizationLimit(round.variants.sixCards)) return round;

  return logMatch({
    ...round,
    players: round.players.map((entry) => entry === player
      ? { ...player, memorizedPositions: [...chosen, position] } : entry),
  }, now, { kind: "look", playerId, cards: [{ playerId, card: journalCard(player.cards[position]) }] });
}

export function getMemorizedCards(round: GameState, playerId: string): MemorizedCard[] {
  if (round.phase !== "memorization") return [];
  const player = round.players.find(({ id, hasLeft }) => id === playerId && !hasLeft);
  return player?.memorizedPositions?.map((position) => ({
    position, face: getCardFace(player.cards[position]),
  })) ?? [];
}
