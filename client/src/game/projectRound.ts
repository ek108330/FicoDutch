import { GAME_CONFIG } from "../config/gameConfig.ts";
import { getRoundLeaders, getRoundResultView } from "./hands.ts";
import { getMemorizedCards, getOtherMemorizedPositions } from "./memorization.ts";
import { dutchAnnouncementRemaining, getCardMotionView, getTurnView, TURN_DURATION_MS } from "./turn.ts";
import type { GameState } from "./gameTypes";
import type { RoundView } from "./roundViewSync";

export const phaseLength: Record<RoundView["phase"], number> = {
  dealing: GAME_CONFIG.round.roundStartMs + GAME_CONFIG.round.dealingMs,
  memorization: GAME_CONFIG.round.memorizationMs,
  playing: TURN_DURATION_MS,
  results: GAME_CONFIG.round.resultsMs,
};

export function getDeadline(state: GameState, firstDeadline: number) {
  if (state.phase === "playing") return state.turn?.deadline ?? null;
  return state.phase === "memorization" ? state.phaseDeadline ?? firstDeadline : state.phaseDeadline;
}

export function projectRound(
  state: GameState, viewer: string, now: number, firstDeadline: number, clockVersion: number
): RoundView | null {
  const playerIds = state.players.filter(({ hasLeft }) => !hasLeft).map(({ id }) => id);
  const isPlayingRound = playerIds.includes(viewer);
  const anonymous = state.anonymousProfiles && { anonymousProfiles: state.anonymousProfiles };
  const deadline = getDeadline(state, firstDeadline);
  const base = {
    roundNumber: state.roundNumber,
    clockVersion,
    remainingMs: deadline === null ? null
      : Math.max(0, Math.min(phaseLength[state.phase] + dutchAnnouncementRemaining(state, now), deadline - now)),
    leaderIds: getRoundLeaders(state),
    variants: state.variants,
    isUnranked: state.isUnranked,
    playerIds,
    ...anonymous,
  };
  if (state.phase === "playing") {
    const turn = getTurnView(state, isPlayingRound ? viewer : undefined, now);
    return turn && { ...base, phase: "playing", turn };
  }
  if (state.phase === "results") {
    const result = getRoundResultView(state, isPlayingRound);
    return result && { ...base, phase: "results", result, startingNextRound: state.startingNextRound,
      nextRoundUnranked: state.nextRoundUnranked,
      cardMotion: isPlayingRound ? getCardMotionView(state, now) : null };
  }
  const setup = {
    ...base,
    sixCards: state.variants.sixCards,
    players: state.players.map(({ id, pseudo, cards }) => ({ id, pseudo, cardCount: cards.length })),
  };
  return state.phase === "memorization"
    ? { ...setup, phase: state.phase, memorized: isPlayingRound ? getMemorizedCards(state, viewer) : [],
      observedPositions: getOtherMemorizedPositions(state, viewer) }
    : { ...setup, phase: state.phase };
}
