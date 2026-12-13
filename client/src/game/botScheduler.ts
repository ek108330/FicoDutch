import type { BotDifficulty } from "../../../shared/hubTypes";
import { keepsReactionReference } from "../../../shared/botDifficulty.ts";
import { getBotReactionCard, getBotReactionDelay, getBotTurnDelay, getBotTurnStep, playBotStep } from "./bot.ts";
import type { GameState } from "./gameTypes";
import { BOT_REACTION_GRACE_MS } from "./reactions.ts";
import { dutchAnnouncementRemaining, SWAP_SETTLE_MS } from "./turn.ts";

type PendingReaction = { cardId: string; reference: number; at: number };
type PendingTurn = { state: GameState; at: number; played: boolean };
type BotTimers = {
  reactions: [string, PendingReaction][];
  attempted: [string, number][];
  turn?: Omit<PendingTurn, "state">;
  swapSettlesAt: number;
};
type ScheduledBotAction = {
  at: number;
  take: () => ((state: GameState, now: number) => GameState) | undefined;
};

function sameTurnStage(before: GameState, after: GameState) {
  const a = before.turn;
  const b = after.turn;
  return after.phase === "playing" && before.roundNumber === after.roundNumber &&
    before.currentPlayerId === after.currentPlayerId && a && b &&
    a.number === b.number && a.drawnCard?.id === b.drawnCard?.id && a.dutchArmed === b.dutchArmed &&
    a.completed === b.completed && a.finalReaction === b.finalReaction &&
    a.power?.kind === b.power?.kind && a.power?.pendingSwap === b.power?.pendingSwap &&
    a.power?.selected.length === b.power?.selected.length &&
    (!a.power || a.power.selected.every((card, index) => {
      const current = b.power?.selected[index];
      return current?.cardId === card.cardId && current.playerId === card.playerId;
    }));
}

function reactionExpiry(state: GameState, reference: number) {
  if (state.reaction.reference === reference) return Infinity;
  const change = state.reaction.recentChanges?.find((entry) => entry.reference === reference);
  return change ? change.at + BOT_REACTION_GRACE_MS : -Infinity;
}

export function createBotScheduler(
  reactionDelay: (id: string, difficulty: BotDifficulty) => number = (_, difficulty) => getBotReactionDelay(difficulty),
  random = Math.random,
  saved?: { state: GameState; timers: BotTimers },
) {
  const reactions = new Map<string, PendingReaction>(saved?.timers.reactions);
  const attempted = new Map<string, number>(saved?.timers.attempted);
  let turn: PendingTurn | undefined = saved?.timers.turn && { ...saved.timers.turn, state: saved.state };
  let round = saved?.state.roundNumber;
  let discard = saved?.state.reaction;
  let swapSettlesAt = saved?.timers.swapSettlesAt ?? 0;

  function reset() {
    reactions.clear();
    attempted.clear();
    turn = undefined;
    discard = undefined;
    swapSettlesAt = 0;
    round = undefined;
  }

  function plan(state: GameState, now: number, difficulty: BotDifficulty | ((id: string) => BotDifficulty) = "easy"): ScheduledBotAction | undefined {
    if (state.phase !== "playing" || !state.turn || round !== state.roundNumber) {
      reset();
      round = state.roundNumber;
    }
    if (state.phase !== "playing" || !state.turn) return;

    const announcement = dutchAnnouncementRemaining(state, now);
    const readyAt = announcement ? now + announcement : 0;
    if (state.cardMotion?.move.kind === "swap") swapSettlesAt = state.cardMotion.at + SWAP_SETTLE_MS;
    const levelFor = typeof difficulty === "function" ? difficulty : () => difficulty;
    const turnLevel = levelFor(state.currentPlayerId ?? "");
    const delay = getBotTurnDelay(state, turnLevel);
    if (delay === undefined) turn = undefined;
    else if (!turn || !sameTurnStage(turn.state, state)) {
      turn = { state, at: Math.max(now, readyAt) + delay, played: false };
    } else {
      const previousDeadline = turn.state.turn!.deadline;
      if (state.turn.deadline !== previousDeadline) turn.at += state.turn.deadline - previousDeadline;
      turn.state = state;
    }

    const { reference, presentedAt } = state.reaction;
    if (discard?.reference === reference && discard.presentedAt !== null && presentedAt !== null) {
      const shift = presentedAt - discard.presentedAt;
      if (shift) for (const reaction of reactions.values()) reaction.at += shift;
    }
    discard = state.reaction;

    const bots = state.players.filter(({ isBot, hasLeft }) => isBot && !hasLeft);
    for (const [id, reaction] of reactions) {
      const expiry = reactionExpiry(state, reaction.reference);
      if ((keepsReactionReference(levelFor(id)) && reaction.reference !== reference) ||
          now > expiry || (now === expiry && Math.max(reaction.at, readyAt) > expiry) ||
          !bots.some((bot) => bot.id === id && bot.cards.some(({ id: cardId }) => cardId === reaction.cardId))) {
        reactions.delete(id);
      }
    }
    if (presentedAt !== null) {
      for (const bot of bots) {
        if (reactions.has(bot.id) || attempted.get(bot.id) === reference) continue;
        const level = levelFor(bot.id);
        const card = getBotReactionCard(state, bot, level);
        if (card) reactions.set(bot.id, { cardId: card.id, reference,
          at: Math.max(now, readyAt, presentedAt) + reactionDelay(bot.id, level) });
      }
    }

    const choices: ScheduledBotAction[] = [];
    let nextExpiry = Infinity;
    for (const [playerId, reaction] of reactions) {
      const level = levelFor(playerId);
      const at = Math.max(reaction.at, readyAt);
      const expiry = reactionExpiry(state, reaction.reference);
      if (expiry < at) {
        nextExpiry = Math.min(nextExpiry, expiry);
        continue;
      }
      if (state.turn.finalReaction && at >= state.turn.deadline) continue;
      choices.push({ at, take: () => {
        if (reactions.get(playerId) !== reaction) return;
        reactions.delete(playerId);
        attempted.set(playerId, reaction.reference);
        return (latest, time) => {
          if (latest.roundNumber !== state.roundNumber || latest.phase !== "playing" ||
              (keepsReactionReference(level) && latest.reaction.reference !== reaction.reference) ||
              time > reactionExpiry(latest, reaction.reference)) return latest;
          const bot = latest.players.find(({ id, isBot, hasLeft }) => id === playerId && isBot && !hasLeft);
          if (!bot) return latest;
          const card = level === "expert" ? getBotReactionCard(latest, bot, level)?.id : reaction.cardId;
          const position = bot.cards.findIndex(({ id }) => id === card);
          if (position < 0) return latest;
          return playBotStep(latest, { playerId, action: { kind: "reaction",
            reference: latest.reaction.reference, position, handVersion: bot.handVersion } }, time);
        };
      } });
    }
    if (turn && !turn.played) {
      const pending = turn;
      const at = Math.max(pending.at, readyAt, swapSettlesAt);
      if (at < state.turn.deadline) choices.push({ at, take: () => {
        if (turn !== pending || pending.played) return;
        pending.played = true;
        return (latest, time) => {
          if (!sameTurnStage(state, latest)) return latest;
          const current = getBotTurnStep(latest, turnLevel, random);
          return current ? playBotStep(latest, current, time) : latest;
        };
      } });
    }

    // Each action keeps its own deadline. One wake-up commits the earliest action against the live state.
    const firstAt = Math.min(...choices.map(({ at }) => at));
    if (nextExpiry < firstAt) return { at: nextExpiry, take: () => undefined };
    const first = choices.filter(({ at }) => at === firstAt);
    return first.length > 1 ? first[Math.floor(random() * first.length)] : first[0];
  }

  function snapshot(): BotTimers {
    return { reactions: [...reactions], attempted: [...attempted], swapSettlesAt,
      ...(turn && { turn: { at: turn.at, played: turn.played } }) };
  }

  return { plan, reset, snapshot };
}
