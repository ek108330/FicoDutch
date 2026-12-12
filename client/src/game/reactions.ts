import { getCardFace, type Card, type CardRank } from "./cards.ts";
import { takeFromPile } from "./deck.ts";
import type { GameState, ReactionNotice } from "./gameTypes";
import { appendCard, finishRound, recordCardMove, removeCard } from "./hands.ts";
import { getHandLayout } from "./handLayout.ts";
import { isPowerTargetLocked, updatePowerAfterReaction } from "./powers.ts";
import { journalCard, logMatch } from "./matchJournal.ts";

export type ReactionAction = {
  kind: "reaction";
  reference: number;
  position: number;
  handVersion: number;
};

const circularRanks: CardRank[] = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
export const BOT_REACTION_GRACE_MS = 250;

export function matchesDiscard(card: CardRank, reference: CardRank, plusMinusOne: boolean) {
  if (!plusMinusOne) return card === reference;
  if (card === "JOKER" || reference === "JOKER") return false;
  const distance = Math.abs(circularRanks.indexOf(card) - circularRanks.indexOf(reference));
  return distance === 1 || distance === circularRanks.length - 1;
}

export function presentDiscard(
  state: GameState,
  discardPile: Card[],
  now: number,
  notice: ReactionNotice | null = null
): GameState {
  const { reference, recentChanges = [] } = state.reaction;
  const changes = state.discardPile.length && state.players.some(({ isBot, hasLeft }) => isBot && !hasLeft)
    ? [...recentChanges.filter(({ at }) => now - at <= BOT_REACTION_GRACE_MS), { reference, at: now }] : [];
  return {
    ...state,
    discardPile,
    reaction: {
      reference: reference + 1,
      presentedAt: now,
      played: notice?.outcome === "played",
      notice,
      ...(changes.length > 0 && { recentChanges: changes }),
    },
  };
}

function wasPlacedByReaction({ played, notice }: GameState["reaction"]) {
  return played ?? (notice?.outcome === "played");
}

export function isDiscardReactionSpent(state: GameState) {
  return !state.variants.infinitePose && wasPlacedByReaction(state.reaction);
}

export function canReactToDiscard(state: GameState, playerId: string) {
  return state.phase === "playing" && state.discardPile.length > 0 &&
    state.players.some(({ id, hasLeft, cards }) => id === playerId && !hasLeft && cards.length > 0);
}

export function reactToDiscard(
  state: GameState,
  playerId: string,
  reference: unknown,
  position: unknown,
  handVersion: unknown,
  now: number
): GameState {
  if ((state.turn?.finalReaction && now >= state.turn.deadline) ||
      reference !== state.reaction.reference || !canReactToDiscard(state, playerId) ||
      typeof position !== "number" || !Number.isInteger(position) || position < 0) return state;

  const player = state.players.find(({ id }) => id === playerId);
  const card = player?.cards[position];
  const top = state.discardPile.at(-1);
  if (!player || !card || !top || player.handVersion !== handVersion ||
      isPowerTargetLocked(state.turn?.power ?? null, card.id, state.dutch?.announcerId)) return state;

  if (!matchesDiscard(card.rank, top.rank, state.variants.plusMinusOne)) {
    const drawn = takeFromPile(state.drawPile, state.discardPile);
    const notice: ReactionNotice = { playerId, outcome: drawn ? "penalty" : "empty-pile" };
    const reaction = { ...state.reaction, played: wasPlacedByReaction(state.reaction), notice };
    const attempted = logMatch({ ...state, reaction }, now, {
      kind: "incorrect", playerId, card: journalCard(card), reference: state.reaction.reference,
    });
    if (!drawn) return attempted;

    const { card: penalty, ...piles } = drawn;
    return logMatch({
      ...attempted, ...piles,
      cardMotion: recordCardMove(state, { kind: "penalty", target: { playerId, position: player.cards.length } }, now),
      players: state.players.map((entry) => entry === player ? appendCard(entry, penalty) : entry),
    }, now, { kind: "penalty", playerId, card: journalCard(penalty) });
  }

  if (isDiscardReactionSpent(state)) return state;

  const slot = getHandLayout(player.cards.length, player.handLayout).slots[position];
  const remaining = removeCard(player, position);
  const next = logMatch(presentDiscard({
    ...state,
    cardMotion: recordCardMove(state, { kind: "reaction", playerId, slot, face: getCardFace(card) }, now),
    players: state.players.map((entry) => entry === player ? remaining : entry),
    turn: state.turn ? { ...state.turn, power: updatePowerAfterReaction(state.turn.power, card.id) } : null,
  }, [...state.discardPile, card], now, { playerId, outcome: "played" }), now, {
    kind: "reaction", playerId, card: journalCard(card),
    reference: state.reaction.reference, openedAt: state.reaction.presentedAt,
  });

  return remaining.cards.length ? next : finishRound(next, now, playerId);
}
