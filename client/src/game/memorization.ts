import { getCardFace, type CardFace } from "./cards.ts";
import type { BotObservation, GamePlayer, GameState } from "./gameTypes";
import { getHandLayout } from "./handLayout.ts";
import { journalCard, logMatch } from "./matchJournal.ts";

export type MemorizedCard = {
  position: number;
  face: CardFace;
  revealed?: true;
};

export type MemorizeRequest = {
  type: "memorize";
  roundNumber: number;
  clockVersion: number;
  position: number;
  revealed: boolean;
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

export function forgetMovedCards(before: GameState, after: GameState) {
  if (before.players === after.players || after.phase !== "playing" ||
      !after.players.some(({ botMemory }) => botMemory?.length)) return after;
  const updated = new Map(after.players.filter((player, index) => player.handVersion !== before.players[index]?.handVersion ||
    player.id !== before.players[index]?.id).map((player) => {
    const { slots } = getHandLayout(player.cards.length, player.handLayout);
    return [player.id, new Map(player.cards.map(({ id }, index) => [slots[index], id]))];
  }));
  if (!updated.size) return after;
  return { ...after, players: after.players.map((player) => {
    const memory = player.botMemory;
    if (!memory?.length) return player;
    const valid = memory.filter(({ playerId, slot, cardId }) => !updated.has(playerId) || updated.get(playerId)!.get(slot) === cardId);
    return valid.length === memory.length ? player : { ...player, botMemory: valid };
  }) };
}

export function getOtherMemorizedPositions(round: GameState, viewerId: string): Record<string, number[]> {
  if (round.phase !== "memorization") return {};
  return Object.fromEntries(round.players.filter(({ id, hasLeft }) => id !== viewerId && !hasLeft)
    .map((player) => [player.id, player.revealedMemorizationPositions ?? []]));
}

export function memorizeCard(
  round: GameState,
  playerId: string,
  position: unknown,
  now: number,
  deadline: number,
  revealed: unknown = true,
): GameState {
  if (round.phase !== "memorization" || now >= deadline ||
      typeof position !== "number" || !Number.isInteger(position) || typeof revealed !== "boolean") return round;

  const player = round.players.find(({ id, hasLeft }) => id === playerId && !hasLeft);
  if (!player?.cards[position]) return round;
  const chosen = player.memorizedPositions ?? [];
  const visible = player.revealedMemorizationPositions ?? [];
  const known = chosen.includes(position);
  if (visible.includes(position) === revealed ||
      (!known && chosen.length >= memorizationLimit(round.variants.sixCards))) return round;

  const next = {
    ...round,
    players: round.players.map((entry) => entry === player
      ? { ...player, memorizedPositions: known ? chosen : [...chosen, position],
        revealedMemorizationPositions: revealed ? [...visible, position] : visible.filter((index) => index !== position),
        memorizationReady: revealed ? false : player.memorizationReady } : entry),
  };
  return known ? next : logMatch(next, now, { kind: "look", playerId, cards: [{ playerId, card: journalCard(player.cards[position]) }] });
}

export function getMemorizedCards(round: GameState, playerId: string): MemorizedCard[] {
  if (round.phase !== "memorization") return [];
  const player = round.players.find(({ id, hasLeft }) => id === playerId && !hasLeft);
  return player?.memorizedPositions?.map((position) => ({
    position, face: getCardFace(player.cards[position]),
    ...(player.revealedMemorizationPositions?.includes(position) && { revealed: true as const }),
  })) ?? [];
}
