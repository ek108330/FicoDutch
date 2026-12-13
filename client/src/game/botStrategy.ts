import { getCardValue, type CardFace, type CardRank } from "./cards.ts";
import type { GamePlayer, GameState, Power } from "./gameTypes";
import { canTargetCard, startPower } from "./powers.ts";
import type { TurnAction } from "./turn.ts";
import { matchesDiscard } from "./reactions.ts";
import type { GameVariants } from "./variants";

export type KnownHand = readonly (CardFace | undefined)[];
export type StrategicLevel = "standard" | "expert";

export const unknownPoints = 7;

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

type Chain = { count: number; points: number };
const emptyChain: Chain = { count: 0, points: 0 };
// A large penalty hand can have many equivalent paths. Bound work per decision.
const maxChainStates = 1_024;

export function reactionPlan(hand: KnownHand, discard: CardRank, variants: GameVariants, level: StrategicLevel) {
  const maxPoses = !variants.infinitePose ? 1 : level === "standard" ? 2 : hand.length;
  const faces = hand.flatMap((face, position) => face ? [{ face, position, points: getCardValue(face) }] : []);
  const memo = new Map<string, Chain>();
  const better = (candidate: Chain, best: Chain) => candidate.count > best.count ||
    (candidate.count === best.count && candidate.points > best.points);

  function choose(cards: typeof faces, rank: CardRank, remaining: number): Chain & { position?: number } {
    let best: Chain & { position?: number } = emptyChain;
    const considered = new Set<string>();
    for (const [index, { face, position, points }] of cards.entries()) {
      if (!matchesDiscard(face.rank, rank, variants.plusMinusOne)) continue;
      const key = `${face.rank}:${points}`;
      if (considered.has(key)) continue;
      considered.add(key);
      const rest = cards.filter((_, otherIndex) => otherIndex !== index);
      const after = remaining > 1 ? search(rest, face.rank, remaining - 1) : emptyChain;
      const chain = { position, count: after.count + 1, points: after.points + points };
      if (better(chain, best)) best = chain;
    }
    return best;
  }

  function search(cards: typeof faces, rank: CardRank, remaining: number): Chain {
    const key = `${rank}|${cards.map(({ face, points }) => `${face.rank}:${points}`).sort().join(",")}`;
    const previous = memo.get(key);
    if (previous) return previous;
    if (memo.size >= maxChainStates) return emptyChain;
    const plan = choose(cards, rank, remaining);
    memo.set(key, plan);
    return plan;
  }

  return choose(faces, discard, maxPoses);
}

export function chooseCard(player: GamePlayer, position: number): TurnAction {
  return { kind: "power-card", target: { playerId: player.id, position }, handVersion: player.handVersion };
}

type Opponent = { player: GamePlayer; hand: KnownHand };

function handStrength(state: GameState, hand: KnownHand) {
  return handPoints(hand) - linkedCards(hand, state.variants) * (state.variants.infinitePose ? 1.5 : 0.5);
}

type SwapTarget = { player: GamePlayer; hand: KnownHand; position: number; face: CardFace | undefined };

function chooseBlindSwap(
  state: GameState, bot: GamePlayer, own: KnownHand, opponents: Opponent[], level: StrategicLevel,
  selected?: Power["selected"][number],
) {
  const eligible = opponents.filter(({ player }) => canTargetCard("blind-swap", bot.id, player.id, state.dutch?.announcerId));
  const targets = [{ player: bot, hand: own }, ...eligible].flatMap(({ player, hand }) =>
    hand.flatMap((face, position): SwapTarget[] => face || (player === bot && level === "expert")
      ? [{ player, hand, position, face }] : []));
  const scores = new Map(opponents.map(({ player, hand }) => [player.id, handStrength(state, hand)]));
  const ownStrength = handStrength(state, own);
  const lead = Math.min(...scores.values()) - ownStrength;
  const ownPoints = handPoints(own);
  let best: { target: SwapTarget; gain: number } | undefined;

  for (const [index, first] of targets.entries()) {
    for (const second of targets.slice(index + 1)) {
      if (first.player === second.player) continue;
      const exchangeOwn = first.player === bot;
      if (!exchangeOwn && level === "standard") continue;
      const firstSelected = first.player.id === selected?.playerId && first.player.cards[first.position].id === selected?.cardId;
      const secondSelected = second.player.id === selected?.playerId && second.player.cards[second.position].id === selected?.cardId;
      if (selected && !firstSelected && !secondSelected) continue;

      const pointGain = estimatedPoints(first.face) - estimatedPoints(second.face);
      let gain = pointGain;
      if (level === "expert") {
        const firstHand = first.hand.map((face, position) => position === first.position ? second.face : face);
        const secondHand = second.hand.map((face, position) => position === second.position ? first.face : face);
        const firstStrength = handStrength(state, firstHand);
        const secondStrength = handStrength(state, secondHand);
        if (!exchangeOwn && ((firstStrength < scores.get(first.player.id)! && handPoints(firstHand) <= ownPoints) ||
            (secondStrength < scores.get(second.player.id)! && handPoints(secondHand) <= ownPoints))) continue;
        const strongest = Math.min(...opponents.map(({ player }) => player === first.player ? firstStrength
          : player === second.player ? secondStrength : scores.get(player.id)!));
        gain = strongest - (exchangeOwn ? firstStrength : ownStrength) - lead;
      }
      if (gain > (best?.gain ?? 0)) best = { target: firstSelected ? second : first, gain };
    }
  }
  return best;
}

export function chooseStrategicPower(
  state: GameState, bot: GamePlayer, own: KnownHand, opponents: Opponent[], power: Power, level: StrategicLevel,
): TurnAction | undefined {
  const pass: TurnAction = { kind: "power-pass" };
  if (power.kind === "blind-swap") {
    const swap = chooseBlindSwap(state, bot, own, opponents, level, power.selected[0]);
    return swap ? chooseCard(swap.target.player, swap.target.position) : pass;
  }
  if (power.kind === "look-own" && !power.selected.length) {
    const position = own.findIndex((face) => !face);
    return position >= 0 ? chooseCard(bot, position) : pass;
  }
  if (power.kind === "look-other" && !power.selected.length) {
    const candidates = opponents.filter(({ hand }) => hand.some((face) => !face));
    if (level === "expert") {
      // When looking for an exchange target, prioritize an opponent who can be swapped with.
      const seekingExchange = Math.max(...own.map(estimatedPoints)) > 7;
      candidates.sort((a, b) => Number(seekingExchange && !canTargetCard("blind-swap", bot.id, a.player.id, state.dutch?.announcerId)) -
        Number(seekingExchange && !canTargetCard("blind-swap", bot.id, b.player.id, state.dutch?.announcerId)) ||
        handStrength(state, a.hand) - handStrength(state, b.hand));
    }
    const target = candidates[0];
    return target ? chooseCard(target.player, target.hand.findIndex((face) => !face)) : pass;
  }
  if (power.kind === "give-card" && level === "expert") {
    const candidates = opponents.filter(({ player }) => canTargetCard("give-card", bot.id, player.id, state.dutch?.announcerId));
    candidates.sort((a, b) => Number(b.hand.length === 1) - Number(a.hand.length === 1) ||
      handStrength(state, a.hand) - handStrength(state, b.hand));
    return candidates[0] ? { kind: "power-player", playerId: candidates[0].player.id } : pass;
  }
}

type DiscardChoice = { position: number | null; hand: KnownHand; face: CardFace | undefined };

function expertDiscardValue(state: GameState, bot: GamePlayer, choice: DiscardChoice, opponents: Opponent[]) {
  const { hand, face } = choice;
  const handValue = -handStrength(state, hand);
  if (!face) return handValue;
  const own = reactionPlan(hand, face.rank, state.variants, "expert");
  const rivalRisk = Math.max(0, ...opponents.map(({ hand: rival }) => {
    const chain = reactionPlan(rival, face.rank, state.variants, "expert");
    return chain.points * 0.4 + chain.count + (chain.count === rival.length ? 12 : 0);
  }));
  const previewCard = { ...face, id: "bot-discard-preview" };
  const power = startPower({ ...state, discardPile: [...state.discardPile, previewCard] }, bot.id, previewCard)?.kind;
  let powerValue = 0;
  switch (power) {
    case "look-own": powerValue = hand.some((card) => !card) ? 2 : 0; break;
    case "look-other": powerValue = opponents.some(({ hand }) => hand.some((card) => !card)) ? 1.5 : 0; break;
    case "blind-swap": powerValue = (chooseBlindSwap(state, bot, hand, opponents, "expert")?.gain ?? 0) * 0.6; break;
    case "look-and-swap": powerValue = Math.max(0, Math.max(...hand.map(estimatedPoints)) - 5) * 0.5; break;
    case "give-card": powerValue = opponents.some(({ hand }) => hand.length <= 1) ? 5 : 3; break;
  }
  return handValue + own.points * 0.6 + own.count * 1.5 + (own.count === hand.length ? 18 : 0) + powerValue - rivalRisk;
}

export function chooseStrategicDiscard(
  state: GameState, bot: GamePlayer, own: KnownHand, drawn: CardFace, opponents: Opponent[], level: StrategicLevel,
) {
  let choice: DiscardChoice = { position: null, hand: own, face: drawn };
  let best = level === "expert" ? expertDiscardValue(state, bot, choice, opponents) : 0;
  const hasKnownCard = own.some(Boolean);
  for (const [position, face] of own.entries()) {
    if (level === "standard" && !face && hasKnownCard) continue;
    const hand = own.map((card, index) => position === index ? drawn : card);
    const candidate = { position, hand, face };
    let value: number;
    if (level === "expert") {
      value = expertDiscardValue(state, bot, candidate, opponents);
    } else {
      value = estimatedPoints(face) - getCardValue(drawn);
      if (value <= 2 && linkedCards(hand, state.variants) < linkedCards(own, state.variants)) continue;
    }
    if (value > best) {
      best = value;
      choice = candidate;
    }
  }
  return choice;
}

export function canAnnounceDutch(state: GameState, choice: DiscardChoice, opponents: Opponent[], expert: boolean) {
  if (state.dutch || state.turn?.dutchArmed || !opponents.length) return false;
  const score = handPoints(choice.hand);
  if (score > (choice.hand.length <= 2 ? 10 : expert ? 8 : 6)) return false;
  if (!expert) return opponents.every(({ hand }) => handPoints(hand) >= score + 5);
  return opponents.every(({ hand }) => {
    const reaction = choice.face && reactionPlan(hand, choice.face.rank, state.variants, "expert");
    const replacement = Math.max(0, Math.max(...hand.map(estimatedPoints)) - 2);
    const likelyGain = Math.max(reaction ? reaction.points : 0, replacement);
    return (!reaction || reaction.count < hand.length) && handPoints(hand) - likelyGain > score + 1;
  });
}
