import type { GameState } from "./gameTypes";

export function resumeGameClock(state: GameState, pausedFor: number): GameState {
  if (pausedFor <= 0) return state;
  return {
    ...state,
    phaseDeadline: state.phaseDeadline === null ? null : state.phaseDeadline + pausedFor,
    turn: state.turn && { ...state.turn, deadline: state.turn.deadline + pausedFor },
    reaction: state.reaction.presentedAt === null ? state.reaction
      : { ...state.reaction, presentedAt: state.reaction.presentedAt + pausedFor,
        ...(state.reaction.recentChanges && { recentChanges: state.reaction.recentChanges.map(
          (change) => ({ ...change, at: change.at + pausedFor })) }) },
    dutch: state.dutch?.announcedAt === undefined ? state.dutch
      : { ...state.dutch, announcedAt: state.dutch.announcedAt + pausedFor },
  };
}
