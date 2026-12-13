import { getCardValue, type CardFace } from "./cards.ts";
import type { GamePlayer } from "./gameTypes";
import { getHandLayout } from "./handLayout.ts";
import { matchesDiscard } from "./reactions.ts";
import type { GameVariants } from "./variants";

export type KnownHand = readonly (CardFace | undefined)[];
export const unknownPoints = 7;

export function knownFace(bot: GamePlayer, player: GamePlayer, position: number, followSwaps = false) {
  const slot = getHandLayout(player.cards.length, player.handLayout).slots[position];
  return bot.botMemory?.find((card) => (followSwaps || !card.followedPublicSwap) && card.playerId === player.id &&
    card.slot === slot && card.cardId === player.cards[position].id)?.face;
}

export function readHand(bot: GamePlayer, player = bot, followSwaps = false): KnownHand {
  const { slots } = getHandLayout(player.cards.length, player.handLayout);
  const observations = new Map((bot.botMemory ?? []).filter((observation) =>
    observation.playerId === player.id && (followSwaps || !observation.followedPublicSwap))
    .map(({ slot, cardId, face }) => [slot, { cardId, face }]));
  return player.cards.map(({ id }, position) => {
    const observation = observations.get(slots[position]);
    return observation?.cardId === id ? observation.face : undefined;
  });
}

export function estimatedPoints(face: CardFace | undefined) {
  return face ? getCardValue(face) : unknownPoints;
}

export function handPoints(hand: KnownHand) {
  return hand.reduce((sum, face) => sum + estimatedPoints(face), 0);
}

export function linkedCards(hand: KnownHand, { plusMinusOne, infinitePose }: GameVariants) {
  if (!plusMinusOne && !infinitePose) return 0;
  return hand.filter((face, position) => face && hand.some((other, index) =>
    index !== position && other && matchesDiscard(face.rank, other.rank, plusMinusOne))).length;
}
