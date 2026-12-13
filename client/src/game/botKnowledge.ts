import { getCardValue, type CardFace } from "./cards.ts";
import type { GamePlayer } from "./gameTypes";
import { getHandLayout } from "./handLayout.ts";
import { matchesDiscard } from "./reactions.ts";
import type { GameVariants } from "./variants";

export type KnownHand = readonly (CardFace | undefined)[];
export const unknownPoints = 7;

export function knownFace(bot: GamePlayer, player: GamePlayer, position: number) {
  const slot = getHandLayout(player.cards.length, player.handLayout).slots[position];
  return bot.botMemory?.find((card) => !card.followedPublicSwap && card.playerId === player.id &&
    card.slot === slot && card.cardId === player.cards[position].id)?.face;
}

export function readHand(bot: GamePlayer, player = bot): KnownHand {
  return player.cards.map((_, position) => knownFace(bot, player, position));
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
