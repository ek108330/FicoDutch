import { blindSwapValue } from "./botBlindSwap.ts";
import type { KnownHand } from "./botKnowledge.ts";
import { assessBotRound, jackSwapGain, jackTargets, jokerTarget, mostUsefulLook,
  type BotRound, type StrategicLevel, type TacticSlot } from "./botTactics.ts";
import { getCardValue, type CardFace, type CardRank } from "./cards.ts";
import type { GamePlayer, Power } from "./gameTypes";
import { canTargetCard, getPowerView, startPower } from "./powers.ts";
import type { TurnAction } from "./turn.ts";
import { isDiscardReactionSpent, matchesDiscard } from "./reactions.ts";
import type { GameVariants } from "./variants";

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

export function chooseStrategicPower(round: BotRound, power: Power): TurnAction {
  const { state, own, rivals } = round;
  const pass: TurnAction = { kind: "power-pass" };
  const reference = isDiscardReactionSpent(state) ? undefined : state.discardPile.at(-1)?.rank;
  const beforeClosing = (action: TurnAction, hand = own.cards) => {
    if (state.dutch) return action;
    const announce = canAnnounceDutch(round, { hand, face: state.discardPile.at(-1) });
    return !!state.turn?.dutchArmed === announce ? action : { kind: "dutch-intent", enabled: announce } as const;
  };
  if (power.kind === "look-own" || power.kind === "look-other") {
    if (power.selected.length) return beforeClosing({ kind: "power-hide" });
    const target = mostUsefulLook(round, power.kind === "look-own" ? [own] : rivals, reference)?.slot;
    return target ? chooseCard(target.hand.player, target.position) : beforeClosing(pass);
  }
  if (power.kind === "look-and-swap") {
    if (power.selected.length === 2) {
      const view = getPowerView(state, power, true).selection;
      if (!view?.canSwap || view.revealed.length !== 2) return beforeClosing(pass);
      const slots = view.revealed.flatMap(({ target, face }) => {
        const hand = [own, ...rivals].find(({ player }) => player.id === target.playerId);
        return hand ? [{ hand, position: target.position, face }] : [];
      });
      const [first, second] = slots;
      if (!first || !second || jackSwapGain(round, first, second) <= (state.dutch ? 0 : 0.15)) return beforeClosing(pass);
      const kept = first.hand === own ? first : second.hand === own ? second : undefined;
      const obtained = kept === first ? second : first;
      const hand = kept ? own.cards.map((face, index) => index === kept.position ? obtained.face : face) : own.cards;
      return beforeClosing({ kind: "power-swap" }, hand);
    }
    const first = power.selected[0];
    let fixed: TacticSlot | undefined;
    if (first) {
      const hand = [own, ...rivals].find(({ player }) => player.id === first.playerId);
      if (!hand) return beforeClosing(pass);
      const position = hand.player.cards.findIndex(({ id }) => id === first.cardId);
      if (position < 0) return beforeClosing(pass);
      fixed = { hand, position, face: hand.cards[position] };
    }
    const pair = jackTargets(round, fixed, reference);
    const target = pair && (fixed ? pair.second : pair.first);
    return target ? chooseCard(target.hand.player, target.position) : beforeClosing(pass);
  }
  if (power.kind === "give-card") {
    const target = jokerTarget(round);
    return target ? { kind: "power-player", playerId: target.hand.player.id } : beforeClosing(pass);
  }
  return pass;
}

type DiscardChoice = { position: number | null; hand: KnownHand; face: CardFace | undefined };

function immediatePower(round: BotRound, hand: KnownHand, face: CardFace) {
  const { state, bot, expert, rivals, own } = round;
  if (face.rank !== "J" && face.rank !== "8" && face.rank !== "9" && face.rank !== "10" && face.rank !== "JOKER") return 0;
  const previewCard = { ...face, id: "bot-discard-preview" };
  if (face.rank === "JOKER" && !state.drawPile.length && !state.discardPile.length) return 0;
  const power = startPower({ ...state, discardPile: [...state.discardPile, previewCard] }, bot.id, previewCard)?.kind;
  const board = { ...round, own: hand === own.cards ? own : round.describe(bot, hand) };
  switch (power) {
    case "look-own": return (mostUsefulLook(board, [board.own], face.rank)?.gain ?? 0) * (expert ? 0.9 : 0.52);
    case "look-other": return (mostUsefulLook(board, rivals)?.gain ?? 0) * (expert ? 0.8 : 0.45);
    case "blind-swap": return expert ? blindSwapValue(state, bot, hand) * 0.6 : 0;
    case "look-and-swap": return (jackTargets(board, undefined, face.rank)?.gain ?? 0) * (expert ? 0.72 : 0.5);
    case "give-card": return (jokerTarget(board)?.gain ?? 0) * (expert ? 0.85 : 0.55);
    default: return 0;
  }
}

function reserveValue(round: BotRound, face: CardFace, hand: KnownHand) {
  const { rivals, future, expert, state, bot, threat } = round;
  if (future < 0.28 || !rivals.length) return 0;
  const unknown = hand.filter((card) => !card).length;
  let opportunity: number;
  switch (face.rank) {
    case "8": opportunity = unknown ? 2.2 : 0; break;
    case "9": opportunity = rivals.some((rival) => rival.unknown) ? 1.6 : 0; break;
    case "10": opportunity = rivals.filter(({ player }) =>
      canTargetCard("blind-swap", bot.id, player.id, state.dutch?.announcerId)).length > 1 ? 2.3 : 0; break;
    case "J": opportunity = unknown >= 2 ? 3.1 : unknown || rivals.some((rival) => rival.unknown) ? 2.0 : 0; break;
    case "JOKER": opportunity = jokerTarget(round) ? 2.1 : 0; break;
    default: return 0;
  }
  const cost = Math.max(0, getCardValue(face) - round.unknown) * 0.16;
  const exchangeRisk = expert && hand.length <= 2 && (threat?.cards.length ?? 4) <= 2 ? 0.65 : 1;
  // A held power requires another draw and a replacement on a later turn.
  return Math.max(0, opportunity - cost) * future * (expert ? 0.85 : 0.60) * exchangeRisk;
}

export function chooseStrategicDiscard(round: BotRound, drawn: CardFace) {
  const { state, expert, own: { cards }, rivals, pressure, future, threat, points, score, links } = round;
  const known = cards.some(Boolean);
  const ownLinks = links(cards);
  const opponentRisk = new Map<CardRank, number>();
  function value({ position, hand, face }: DiscardChoice) {
    const difference = position === null ? 0 : points(cards[position]) - getCardValue(drawn);
    const power = face ? immediatePower(round, hand, face) : 0;
    const held = position !== null ? reserveValue(round, drawn, hand) - (face ? reserveValue(round, face, cards) : 0) : 0;
    const linkChange = links(hand) - ownLinks;
    if (!expert) {
      const brokenLink = !state.dutch && pressure < 0.65 && linkChange < 0 && difference <= 2 ? 2.1 : 0;
      return difference + power + held - brokenLink;
    }
    const reference = face?.rank;
    const ownReaction = reference && reactionPlan(hand, reference, state.variants, "expert");
    const immediate = ownReaction ? ownReaction.points * 0.64 + ownReaction.count * 1.45 +
      (ownReaction.count === hand.length && hand.length ? 18 : 0) : 0;
    let rivalRisk = reference ? opponentRisk.get(reference) : 0;
    if (reference && rivalRisk === undefined) {
      rivalRisk = Math.max(0, ...rivals.map((rival) => {
        const reaction = reactionPlan(rival.cards, reference, state.variants, "expert");
        const hiddenRisk = Math.min(1, rival.unknown * round.chanceToReact(reference));
        const threatWeight = rival === threat ? 1 + pressure * 0.28 : 0.81;
        return (reaction.points * 0.40 + reaction.count + (reaction.count === rival.cards.length ? 14 : 0) +
          hiddenRisk * (rival.cards.length === 1 ? 5 : 0.8)) * threatWeight;
      }));
      opponentRisk.set(reference, rivalRisk);
    }
    const finalScore = score(hand) - (ownReaction ? ownReaction.points * 0.6 : 0);
    const pressureGain = state.dutch && threat ? Math.max(-2, Math.min(2, (threat.score - finalScore) / 3)) : 0;
    const speculative = position !== null && !face ? 0.75 * pressure + 0.2 : 0;
    return difference + power + held + linkChange * round.opportunity * future + immediate
      - (rivalRisk ?? 0) + pressureGain - speculative;
  }
  let choice: DiscardChoice = { position: null, hand: cards, face: drawn };
  let best = value(choice);
  for (const [position, face] of cards.entries()) {
    if (!expert && !face && known && !state.dutch) continue;
    const candidate = { position, hand: cards.map((card, index) => position === index ? drawn : card), face };
    const candidateValue = value(candidate);
    if (candidateValue > best) {
      best = candidateValue;
      choice = candidate;
    }
  }
  return choice;
}

export function canAnnounceDutch(round: BotRound, choice: Pick<DiscardChoice, "hand" | "face">) {
  const { state, rivals, expert, points } = round;
  if (state.dutch || !rivals.length) return false;
  const score = round.score(choice.hand) + (expert ? 1.1 * choice.hand.filter((face) => !face).length : 0);
  if (score > (choice.hand.length <= 2 ? 10 : expert ? 8 : 6)) return false;
  if (!expert) return rivals.every((rival) => rival.score >= score + 5);
  return rivals.every(({ cards, score: estimate, unknown }) => {
    const reaction = choice.face && reactionPlan(cards, choice.face.rank, state.variants, "expert");
    const replacement = Math.max(0, Math.max(...cards.map(points)) - 2);
    const likelyGain = Math.max(reaction ? reaction.points : 0, replacement);
    return (!reaction || reaction.count < cards.length) && estimate - likelyGain - Math.min(2.2, unknown * 0.65) > score + 1;
  });
}

export { assessBotRound };
