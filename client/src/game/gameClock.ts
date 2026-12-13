import type { GameState } from "./gameTypes";

export function resumeGameClock(state: GameState, pausedFor: number): GameState {
  if (pausedFor <= 0) return state;
  return shiftGameClock(state, pausedFor);
}

export function shiftGameClock(state: GameState, offset: number): GameState {
  return {
    ...state,
    phaseDeadline: state.phaseDeadline === null ? null : state.phaseDeadline + offset,
    turn: state.turn && { ...state.turn, deadline: state.turn.deadline + offset },
    cardMotion: state.cardMotion && { ...state.cardMotion, at: state.cardMotion.at + offset },
    reaction: state.reaction.presentedAt === null ? state.reaction
      : { ...state.reaction, presentedAt: state.reaction.presentedAt + offset,
        ...(state.reaction.recentChanges && { recentChanges: state.reaction.recentChanges.map(
          (change) => ({ ...change, at: change.at + offset })) }) },
    dutch: state.dutch?.announcedAt === undefined ? state.dutch
      : { ...state.dutch, announcedAt: state.dutch.announcedAt + offset },
  };
}
