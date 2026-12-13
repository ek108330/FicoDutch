import type { BotDifficulty } from "../../../shared/hubTypes";
import { getCardValue, type CardFace } from "./cards.ts";
import { linkedCards, unknownPoints, type KnownHand } from "./botKnowledge.ts";
import type { GamePlayer, GameState, SelectedCard } from "./gameTypes";
import { getHandLayout } from "./handLayout.ts";
import { canTargetCard } from "./powers.ts";
import type { TurnAction } from "./turn.ts";

type Slot = { player: GamePlayer; position: number; id: string; face: CardFace | undefined };
type Hand = { player: GamePlayer; slots: Slot[]; faces: KnownHand; score: number };
type Exchange = { first: Slot; second: Slot; gain: number; priority: number };
const observationLimit: Record<BotDifficulty, number> = { beginner: 1, easy: 3, "standard-v2": 3, standard: Infinity, expert: Infinity };

function compareThreat(first: Hand, second: Hand) {
  return Number(first.player.hasLeft) - Number(second.player.hasLeft) || first.score - second.score ||
    first.slots.length - second.slots.length;
}

function assessTable(state: GameState, bot: GamePlayer, level: BotDifficulty, projectedOwn?: KnownHand) {
  const memories = (bot.botMemory ?? []).filter(({ followedPublicSwap }) => level === "expert" || !followedPublicSwap);
  const observations = new Map(memories.map((observation) =>
    [`${observation.playerId}:${observation.slot}:${observation.cardId}`, observation.face]));
  const hands = state.players.map((player) => {
    const layout = getHandLayout(player.cards.length, player.handLayout);
    const slots = player.cards.map(({ id }, position): Slot => {
      return { player, id, position, face: observations.get(`${player.id}:${layout.slots[position]}:${id}`) };
    });
    if (player.id !== bot.id && Number.isFinite(observationLimit[level])) {
      const validIds = new Set(slots.filter(({ face }) => face).map(({ id }) => id));
      const remembered = new Set(memories.filter(({ playerId, cardId }) => playerId === player.id && validIds.has(cardId))
        .slice(-observationLimit[level]).map(({ cardId }) => cardId));
      for (const slot of slots) if (!remembered.has(slot.id)) slot.face = undefined;
    }
    return { player, slots, faces: slots.map(({ face }) => face) };
  });
  let unknown = unknownPoints;
  if (level === "expert") {
    // The current discard pile is public. Recycled cards return to the unknown pool.
    const visible = [...state.discardPile, ...hands.flatMap(({ slots }) => slots.flatMap(({ face }) => face ? [face] : []))];
    if (projectedOwn && state.turn?.drawnCard) visible.push(state.turn.drawnCard);
    const remaining = (state.variants.jokerPlus ? 54 : 52) - visible.length;
    if (remaining > 0) {
      const points = (state.variants.jokerPlus ? 366 : 338) - visible.reduce((sum, face) => sum + getCardValue(face), 0);
      unknown = Math.max(0, Math.min(14, points / remaining));
    }
  }
  const pointsOf = (face: CardFace | undefined) => face ? getCardValue(face) : unknown;
  const scored = hands.map(({ player, slots, faces }): Hand => {
    const hand = player.id === bot.id && projectedOwn ? projectedOwn : faces;
    return { player, slots: slots.map((slot, position) => ({ ...slot, face: hand[position] })), faces: hand,
      score: hand.reduce((sum, face) => sum + pointsOf(face), 0) };
  });
  const own = scored.find(({ player }) => player.id === bot.id)!;
  const rivals = scored.filter(({ player, slots }) => player.id !== bot.id && slots.length &&
    canTargetCard("blind-swap", bot.id, player.id, state.dutch?.announcerId)).sort(compareThreat);
  const weight = level === "expert" ? (state.variants.infinitePose ? 1.5 : 0.5) : 0;
  const links = weight ? new Map(scored.map((hand) => [hand, linkedCards(hand.faces, state.variants)])) : undefined;
  const linkChange = (hand: Hand, slot: Slot, face: CardFace | undefined) => links
    ? linkedCards(hand.faces.map((card, position) => position === slot.position ? face : card), state.variants) - links.get(hand)!
    : 0;
  return { own, rivals, pointsOf, weight, linkChange };
}

type AssessedTable = ReturnType<typeof assessTable>;

function bestPersonal(table: AssessedTable, level: BotDifficulty, fixed?: Slot) {
  const { own, rivals, pointsOf, weight, linkChange } = table;
  let best: Exchange | undefined;
  for (const rival of rivals) for (const first of own.slots) for (const second of rival.slots) {
    if (fixed && fixed !== first && fixed !== second) continue;
    const gain = pointsOf(first.face) - pointsOf(second.face);
    if (gain <= 0) continue;
    const priority = gain + weight * linkChange(own, first, second.face);
    if (level === "beginner") return { first, second, gain, priority };
    if (!best || priority > best.priority || (priority === best.priority && gain > best.gain)) {
      best = { first, second, gain, priority };
    }
  }
  return best;
}

function bestDisruption(table: AssessedTable, level: BotDifficulty, fixed?: Slot) {
  const { rivals, pointsOf, weight, linkChange } = table;
  for (const threat of rivals) {
    let best: Exchange | undefined;
    for (const donor of rivals) {
      if (donor === threat) continue;
      for (const first of threat.slots) for (const second of donor.slots) {
        if (fixed && fixed !== first && fixed !== second) continue;
        const gain = pointsOf(second.face) - pointsOf(first.face);
        const disruption = gain - weight * linkChange(threat, first, second.face);
        if (disruption <= 0) continue;
        const donorImprovement = gain + weight * linkChange(donor, second, first.face);
        if ((level === "standard" || level === "expert") && !donor.player.hasLeft &&
            donorImprovement > 0 && donor.score - donorImprovement < threat.score) continue;
        const priority = disruption - (level === "expert" && !donor.player.hasLeft ? Math.max(0, donorImprovement) * 0.15 : 0);
        if (level === "beginner") return { first, second, gain: disruption, priority };
        if (!best || priority > best.priority) best = { first, second, gain: disruption, priority };
      }
    }
    if (best) return best;
  }
}

export function blindSwapValue(state: GameState, bot: GamePlayer, projectedOwn: KnownHand, immediate = false) {
  if (immediate) {
    const table = assessTable(state, bot, "standard-v2", projectedOwn);
    return bestPersonal(table, "standard-v2")?.gain ?? 0;
  }
  const table = assessTable(state, bot, "expert", projectedOwn);
  return (bestPersonal(table, "expert") ?? bestDisruption(table, "expert"))?.gain ?? 0;
}

export function chooseBotBlindSwap(
  state: GameState, bot: GamePlayer, level: BotDifficulty, selected: SelectedCard | undefined, random: () => number,
): TurnAction {
  const table = assessTable(state, bot, level);
  const { own, rivals } = table;
  const fixed = selected && [own, ...rivals].find(({ player }) => player.id === selected.playerId)
    ?.slots.find(({ id }) => id === selected.cardId);
  const clear: TurnAction = { kind: "power-clear-selection" };
  const pass: TurnAction = { kind: "power-pass" };
  const choose = ({ player, position }: Slot): TurnAction =>
    ({ kind: "power-card", target: { playerId: player.id, position }, handVersion: player.handVersion });
  const next = ({ first, second }: Exchange) => choose(fixed === first ? second : first);

  const personal = bestPersonal(table, level, fixed);
  if (personal) return selected && !fixed ? clear : next(personal);
  if (fixed && bestPersonal(table, level)) return clear;
  if (level === "standard-v2") return pass;
  if (rivals.length < 2) return pass;
  if (selected && (!fixed || fixed.player.id === bot.id)) return clear;

  const hostile = bestDisruption(table, level, fixed);
  if (hostile) return next(hostile);
  const available = rivals.filter(({ player }) => player.id !== fixed?.player.id);
  const best = rivals[0];
  // Use either seat of the pair when the leading rival was already selected.
  const targets = fixed?.player.id === best.player.id ? available
    : available.filter((rival) => compareThreat(rival, available[0]) === 0);
  const slots = targets.flatMap(({ slots }) => slots);
  return choose(slots[Math.floor(random() * slots.length)]);
}
