import { getCardValue, type CardFace, type CardRank } from "./cards.ts";
import { linkedCards, readHand, unknownPoints, type KnownHand } from "./botKnowledge.ts";
import { createDeck } from "./deck.ts";
import type { GamePlayer, GameState } from "./gameTypes";
import { canTargetCard } from "./powers.ts";
import { matchesDiscard } from "./reactions.ts";
import { DEFAULT_VARIANTS } from "./variants.ts";

export type StrategicLevel = "standard" | "expert";
type Hand = { player: GamePlayer; cards: KnownHand; score: number; unknown: number };
export type TacticSlot = { hand: Hand; position: number; face: CardFace | undefined };

const deck = createDeck({ ...DEFAULT_VARIANTS, jokerPlus: true }, () => 0.999);
const average = (sum: number, count: number, fallback: number) => count ? sum / count : fallback;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const faceKey = ({ rank, suit }: CardFace) => `${rank}:${suit ?? ""}`;

function unseenCards(state: GameState, hands: KnownHand[]) {
  const seen = new Map<string, number>();
  for (const face of [...state.discardPile, ...hands.flat(), state.turn?.drawnCard]) {
    if (!face) continue;
    const key = faceKey(face);
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return deck.filter((face) => {
    if (face.rank === "JOKER" && !state.variants.jokerPlus) return false;
    const key = faceKey(face);
    const count = seen.get(key) ?? 0;
    if (count > 0) seen.set(key, count - 1);
    return count === 0;
  });
}

function roundPressure(state: GameState, own: Hand, rivals: Hand[], expert: boolean) {
  if (state.dutch) return 1;
  const seats = rivals.length + 1;
  const cycles = Math.max(0, (state.turn?.number ?? 1) - 1) / seats;
  const initialSize = state.variants.sixCards ? 6 : 4;
  const contenders = [own, ...rivals];
  const shortest = Math.min(...contenders.map(({ cards }) => cards.length));
  const closest = Math.min(...contenders.map(({ score, unknown }) => score + unknown * 1.1));
  const progress = 0.48 * clamp(1 - shortest / initialSize) + 0.30 * clamp(1 - closest / 18) + Math.min(0.20, cycles * 0.052);
  if (!expert) return clamp(progress);

  // Only public movements contribute to speed. The journal also contains private faces.
  let recentRounds = 0;
  let recentPoses = 0;
  for (let node = state.journal, events = 0; node && events < seats * 10; node = node.previous, events++) {
    if (node.entry.round !== state.roundNumber) break;
    if (node.entry.kind === "reaction") recentPoses++;
    if (node.entry.kind === "gift" || node.entry.kind === "penalty") recentPoses--;
    if (node.entry.kind === "turn-start" && ++recentRounds >= seats) break;
  }
  const pace = Math.min(0.14, Math.max(-0.06, recentPoses / seats * (state.variants.infinitePose ? 0.11 : 0.08)));
  const certainty = closest <= 12 && rivals.some(({ unknown, score }) => unknown === 0 && score <= 10) ? 0.08 : 0;
  return clamp(progress + pace + certainty);
}

export function assessBotRound(state: GameState, bot: GamePlayer, level: StrategicLevel) {
  const expert = level === "expert";
  const hands = state.players.filter((player) => !player.hasLeft || player === bot)
    .map((player) => ({ player, cards: readHand(bot, player, expert) }));
  const unseen = expert ? unseenCards(state, hands.map(({ cards }) => cards)) : [];
  const unknown = average(unseen.reduce((sum, card) => sum + getCardValue(card), 0), unseen.length, unknownPoints);
  const points = (face: CardFace | undefined) => face ? getCardValue(face) : unknown;
  const score = (cards: KnownHand) => cards.reduce((sum, face) => sum + points(face), 0);
  const describe = (player: GamePlayer, cards: KnownHand): Hand =>
    ({ player, cards, score: score(cards), unknown: cards.filter((face) => !face).length });
  const own = describe(bot, hands.find(({ player }) => player.id === bot.id)!.cards);
  const rivals = hands.filter(({ player }) => player.id !== bot.id && player.cards.length)
    .map(({ player, cards }) => describe(player, cards))
    .sort((a, b) => a.score - b.score || a.cards.length - b.cards.length);
  const pressure = roundPressure(state, own, rivals, expert);
  const future = (1 - pressure) ** (expert ? 1.45 : 1);
  const threat = rivals.find(({ player }) => player.id === state.dutch?.announcerId) ?? rivals[0];
  const opportunity = state.variants.infinitePose ? (state.variants.plusMinusOne ? 1.55 : 1.35) : (state.variants.plusMinusOne ? 0.55 : 0);
  const links = (cards: KnownHand) => linkedCards(cards, state.variants);
  const chances = new Map<CardRank, number>();
  const chanceToReact = (rank: CardRank) => {
    const found = chances.get(rank);
    if (found !== undefined) return found;
    const frequency = state.variants.plusMinusOne ? (rank === "JOKER" ? 0 : 2 / 13) : (rank === "JOKER" ? 2 / 54 : 1 / 13);
    const chance = average(unseen.filter((card) => matchesDiscard(card.rank, rank, state.variants.plusMinusOne)).length,
      unseen.length, frequency);
    chances.set(rank, chance);
    return chance;
  };
  return { state, bot, expert, own, rivals, threat, unknown, points, score, describe, pressure, future, opportunity, links, chanceToReact };
}

export type BotRound = ReturnType<typeof assessBotRound>;

export function informationValue(round: BotRound, slot: TacticSlot, reference?: CardRank) {
  if (slot.face) return 0;
  const { bot, expert, future, opportunity, pressure, state, threat } = round;
  const { hand } = slot;
  if (hand.player.id === bot.id) {
    const reaction = reference ? round.chanceToReact(reference) * (round.unknown + opportunity) : 0;
    const verification = !state.dutch && hand.score <= 12 ? 0.9 + pressure * 0.7 : 0;
    return (3.4 + (expert ? opportunity * 0.55 : 0)) * future + Math.min(1.7, reaction) + verification;
  }
  const canExchange = canTargetCard("blind-swap", bot.id, hand.player.id, state.dutch?.announcerId);
  const urgency = hand === threat || hand.cards.length <= 2 ? 0.8 : 0;
  const exchangePreparation = canExchange && round.own.cards.some((face) => face && getCardValue(face) >= 9) ? 0.6 : 0;
  const dutchCheck = !state.dutch && round.own.score <= 9 && hand.score <= round.own.score + 13 ? 1.05 : 0;
  return (1.45 + urgency + exchangePreparation + (expert ? opportunity * 0.2 : 0)) * future + dutchCheck;
}

export function handSlots(hand: Hand): TacticSlot[] {
  return hand.cards.map((face, position) => ({ hand, position, face }));
}

export function mostUsefulLook(round: BotRound, hands: Hand[], reference?: CardRank) {
  let best: { slot: TacticSlot; gain: number } | undefined;
  for (const hand of hands) {
    const position = hand.cards.findIndex((face) => !face);
    if (position < 0) continue;
    const slot = { hand, position, face: undefined };
    const gain = informationValue(round, slot, reference);
    if (gain > 0.4 && (!best || gain > best.gain)) best = { slot, gain };
  }
  return best;
}

export function jackSwapGain(round: BotRound, first: TacticSlot, second: TacticSlot) {
  const { bot, expert, future, threat, state, opportunity, points, links } = round;
  if (first.hand === second.hand || [first, second].some(({ hand }) =>
    hand.player.id === state.dutch?.announcerId)) return 0;
  const weight = expert ? opportunity * future : opportunity * future * 0.55;
  const linkGain = (slot: TacticSlot, face: CardFace | undefined) => weight ? weight *
    (links(slot.hand.cards.map((card, index) => index === slot.position ? face : card)) - links(slot.hand.cards)) : 0;
  const pointDelta = points(first.face) - points(second.face);
  const firstGain = pointDelta + linkGain(first, second.face);
  const secondGain = -pointDelta + linkGain(second, first.face);
  const personal = first.hand.player.id === bot.id ? firstGain : second.hand.player.id === bot.id ? secondGain : undefined;
  if (personal !== undefined) {
    const other = first.hand.player.id === bot.id ? second.hand : first.hand;
    const rivalGain = first.hand.player.id === bot.id ? secondGain : firstGain;
    // Reward getting below the protected announcer in the final lap, including exact ties when possible.
    const acrossDutch = state.dutch && threat && first.face && second.face && personal > 0 &&
      round.own.score > threat.score && round.own.score - personal <= threat.score ? 1.5 : 0;
    return personal + (expert && other === threat ? Math.max(0, -rivalGain) * 0.15 : 0) + acrossDutch;
  }
  const challenger = threat?.player.id === state.dutch?.announcerId
    ? round.rivals.find(({ player }) => player.id !== state.dutch?.announcerId) : threat;
  const threatGain = first.hand === challenger ? firstGain : second.hand === challenger ? secondGain : 0;
  const donor = first.hand === challenger ? second.hand : first.hand;
  const donorGain = first.hand === challenger ? secondGain : firstGain;
  if (!challenger || threatGain >= 0 || donor.score - donorGain <= challenger.score) return 0;
  return -threatGain * (expert ? 0.72 : 0.47);
}

export function jackTargets(round: BotRound, fixed?: TacticSlot, reference?: CardRank) {
  const candidates = [round.own, ...round.rivals].flatMap((hand) => {
    const slots = handSlots(hand);
    const known = slots.filter(({ face }) => face).sort((a, b) => round.points(a.face) - round.points(b.face));
    const unknown = slots.filter(({ face }) => !face).slice(0, hand === round.own || round.expert ? 2 : 1);
    // Unknown positions in a hand are equivalent. Keep both extremes to consider transfers either way.
    return [...new Set([...unknown, ...known.slice(0, 1), ...known.slice(-1)])];
  });
  const information = new Map(candidates.map((slot) => [slot, informationValue(round, slot, reference)]));
  let best: { first: TacticSlot; second: TacticSlot; gain: number } | undefined;
  for (const [index, first] of (fixed ? [fixed] : candidates).entries()) {
    const others = fixed ? candidates : candidates.slice(index + 1);
    for (const second of others) {
      if (first.hand === second.hand && first.position === second.position) continue;
      const observedGain = jackSwapGain(round, first, second);
      const eligible = first.hand !== second.hand && [first, second].every(({ hand }) => hand.player.id !== round.state.dutch?.announcerId);
      const exchangesOwn = first.hand === round.own || second.hand === round.own;
      // Unknown faces can be compared after consulting them. Value the option to accept only a favourable swap.
      const uncertain = eligible && exchangesOwn && (!first.face || !second.face);
      const option = uncertain ? Math.max(0, observedGain) * 0.74 + (round.expert && (first.face || second.face) ? 1.2 : 0.65)
        : Math.max(0, observedGain);
      const firstInfo = fixed ? informationValue(round, first, reference) : information.get(first)!;
      const gain = firstInfo + information.get(second)! + option;
      if (gain > 0.5 && (!best || gain > best.gain)) best = { first, second, gain };
    }
  }
  return best;
}

export function jokerTarget(round: BotRound) {
  const { bot, state, rivals, expert, pressure } = round;
  const targets = rivals.filter(({ player }) => canTargetCard("give-card", bot.id, player.id, state.dutch?.announcerId));
  let best: { hand: Hand; gain: number } | undefined;
  for (const hand of targets) {
    const atRisk = hand.cards.length === 1 ? 3.5 : hand.cards.length === 2 ? 1.3 : 0;
    const closeness = Math.max(0, 4 - (hand.score - targets[0].score) * (expert ? 0.30 : 0.24));
    const gain = atRisk + closeness * (0.8 + pressure * 0.45) + (expert ? round.links(hand.cards) * 0.15 : 0);
    if (!best || gain > best.gain) best = { hand, gain };
  }
  return best;
}
