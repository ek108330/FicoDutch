import options from "../../../shared/hubOptions.json" with { type: "json" };
import { blindSwapValue } from "./botBlindSwap.ts";
import { estimatedPoints, handPoints, readHand, unknownPoints, type KnownHand } from "./botKnowledge.ts";
import { chooseCard, reactionPlan } from "./botStrategy.ts";
import { getCardValue, type CardFace } from "./cards.ts";
import type { GamePlayer, GameState, Power } from "./gameTypes";
import { canTargetCard, getPowerView, startPower } from "./powers.ts";
import { isDiscardReactionSpent } from "./reactions.ts";
import type { TurnAction } from "./turn.ts";

const config = options.botDifficulty["standard-v2"];

export function immediateTable(state: GameState, bot: GamePlayer) {
  return { state, bot, own: readHand(bot), rivals: state.players.filter((player) => player !== bot && !player.hasLeft)
    .map((player) => ({ player, hand: readHand(bot, player) })) };
}

type Table = ReturnType<typeof immediateTable>;

export function announceImmediateDutch({ state, rivals }: Table, hand: KnownHand) {
  if (state.dutch || !rivals.length) return false;
  const score = handPoints(hand);
  const limit = hand.length <= 2 ? config.shortHandDutchThreshold : config.dutchThreshold;
  return score <= limit && rivals.every((rival) => handPoints(rival.hand) >= score + config.dutchLead);
}

function jackOpportunity({ state, bot, rivals }: Table, own: KnownHand) {
  const best = Math.max(0, ...own.map(estimatedPoints));
  const candidates = rivals.filter(({ player }) => player.id !== state.dutch?.announcerId && player.id !== bot.id);
  const lowest = Math.min(...candidates.flatMap(({ hand }) => hand.map(estimatedPoints)));
  return Math.max(0, best - lowest);
}

export function chooseImmediatePower(table: Table, power: Power, random: () => number): TurnAction {
  const { state, bot, own, rivals } = table;
  const pass: TurnAction = { kind: "power-pass" };
  const close = (action: TurnAction, hand = own): TurnAction => {
    if (state.dutch) return action;
    const wantsDutch = announceImmediateDutch(table, hand);
    return !!state.turn?.dutchArmed === wantsDutch ? action : { kind: "dutch-intent", enabled: wantsDutch };
  };
  switch (power.kind) {
    case "look-own": {
      if (power.selected.length) return close({ kind: "power-hide" });
      const position = own.findIndex((face) => !face);
      const top = state.discardPile.at(-1);
      const canLearnReaction = top && !isDiscardReactionSpent(state) &&
        (state.variants.infinitePose || reactionPlan(own, top.rank, state.variants, "standard").count === 0);
      const canVerifyDutch = !state.dutch && handPoints(own) <= config.shortHandDutchThreshold + unknownPoints;
      return position >= 0 && (canLearnReaction || canVerifyDutch) ? chooseCard(bot, position) : close(pass);
    }
    case "look-other": {
      if (power.selected.length) return close({ kind: "power-hide" });
      const score = handPoints(own);
      const target = !state.dutch && score <= (own.length <= 2 ? config.shortHandDutchThreshold : config.dutchThreshold) &&
        rivals.find(({ hand }) => hand.some((face) => !face) && Math.abs(handPoints(hand) - score - config.dutchLead) <= unknownPoints);
      return target ? chooseCard(target.player, target.hand.findIndex((face) => !face)) : close(pass);
    }
    case "look-and-swap": {
      const [first] = power.selected;
      if (power.selected.length === 2) {
        const view = getPowerView(state, power, true).selection;
        const outgoing = view?.revealed.find(({ target }) => target.playerId === bot.id);
        const incoming = view?.revealed.find(({ target }) => target.playerId !== bot.id);
        if (!view?.canSwap || !incoming || !outgoing || getCardValue(incoming.face) >= getCardValue(outgoing.face)) return close(pass);
        return close({ kind: "power-swap" }, own.map((card, index) => index === outgoing.target.position ? incoming.face : card));
      }
      const position = first ? bot.cards.findIndex(({ id }) => id === first.cardId) :
        own.reduce((worst, face, index) => estimatedPoints(face) > estimatedPoints(own[worst]) ? index : worst, 0);
      if (!bot.cards[position]) return close(pass);
      let candidate: { player: GamePlayer; position: number; gain: number } | undefined;
      for (const { player, hand } of rivals) {
        if (player.id === state.dutch?.announcerId) continue;
        for (const [index, face] of hand.entries()) {
          const gain = estimatedPoints(own[position]) - estimatedPoints(face);
          const option = (!face || !own[position]) && !state.dutch ? 0.6 : 0;
          if (gain + option > (candidate?.gain ?? 0)) candidate = { player, position: index, gain: gain + option };
        }
      }
      if (!candidate) return close(pass);
      return first ? chooseCard(candidate.player, candidate.position) : chooseCard(bot, position);
    }
    case "give-card": {
      const eligible = rivals.filter(({ player }) => canTargetCard("give-card", bot.id, player.id, state.dutch?.announcerId));
      const target = eligible[Math.floor(random() * eligible.length)];
      return target ? { kind: "power-player", playerId: target.player.id } : close(pass);
    }
    default: return pass;
  }
}

export function chooseImmediateDiscard(table: Table, drawn: CardFace) {
  const { state, bot, own, rivals } = table;
  const late = !!state.dutch || own.length <= 2 || rivals.some(({ hand }) => hand.length <= 2);
  const knowsOwn = own.some(Boolean);
  function value(hand: KnownHand, face: CardFace | undefined, gain: number) {
    if (!face) return gain;
    const chain = late ? reactionPlan(hand, face.rank, state.variants, "standard") : undefined;
    if (chain && chain.count > 0 && chain.count === hand.length) return gain + 12;
    const reaction = (chain?.points ?? 0) * 0.25;
    if (face.rank !== "8" && face.rank !== "9" && face.rank !== "10" && face.rank !== "J" && face.rank !== "JOKER") return gain + reaction;
    const preview = { ...face, id: "bot-discard-preview" };
    const power = startPower({ ...state, discardPile: [...state.discardPile, preview] }, bot.id, preview)?.kind;
    switch (power) {
      case "blind-swap": return gain + reaction + blindSwapValue(state, bot, hand, true) * 0.55;
      case "look-and-swap": return gain + reaction + jackOpportunity(table, hand) * 0.6;
      case "look-own": return gain + reaction + Number(!late && hand.some((card) => !card)) * 0.45;
      case "give-card": return gain + reaction + Number(rivals.some(({ player }) => player.id !== state.dutch?.announcerId)) * 0.75;
      default: return gain + reaction;
    }
  }
  let choice: { position: number | null; hand: KnownHand; face: CardFace | undefined } = { position: null, hand: own, face: drawn };
  let best = value(own, drawn, 0);
  for (const [position, face] of own.entries()) {
    const gain = estimatedPoints(face) - getCardValue(drawn);
    // Keep an unknown slot when a measured improvement is available elsewhere before the final lap.
    if (!face && (knowsOwn && !state.dutch || gain < (late ? 0 : 1))) continue;
    const hand = own.map((card, index) => index === position ? drawn : card);
    const score = value(hand, face, gain);
    if (score > best) {
      choice = { position, hand, face };
      best = score;
    }
  }
  return choice;
}
