import { GAME_CONFIG } from "../config/gameConfig.ts";
import { createRound } from "./createRound.ts";
import type { GameState, GamePlayer } from "./gameTypes";
import type { GameVariants } from "./variants";
import type { HubPlayer } from "../../../shared/hubTypes";
import { rankPlayers } from "./hands.ts";
import { logDeal } from "./matchJournal.ts";
import { dealAnonymousProfiles } from "./anonymousProfiles.ts";
import roundTiming from "../../../shared/roundTiming.json" with { type: "json" };

type RoundMember = Pick<HubPlayer, "id" | "pseudo" | "connected" | "accountId" | "isBot" | "zeroScoreRound">;

export function variantsChanged(previous: GameVariants, next: GameVariants) {
  return (Object.keys(previous) as (keyof GameVariants)[]).some((key) => previous[key] !== next[key]);
}

export function toggleNextVariant(state: GameState, roundNumber: number, key: keyof GameVariants): GameState {
  const { result } = state;
  if (state.phase !== "results" || state.startingNextRound || state.roundNumber !== roundNumber || !result ||
      !Object.hasOwn(result.nextVariants, key)) return state;
  return {
    ...state,
    result: {
      ...result,
      nextVariants: { ...result.nextVariants, [key]: !result.nextVariants[key] },
      variantProposals: result.variantProposals?.filter((proposal) => proposal.variant !== key),
    },
  };
}

export function toggleVariantProposal(
  state: GameState, roundNumber: number, playerId: string, key: keyof GameVariants, enabled: boolean,
): GameState {
  const { result } = state;
  if (state.phase !== "results" || state.startingNextRound || state.roundNumber !== roundNumber || !result ||
      !Object.hasOwn(result.nextVariants, key) || enabled === result.nextVariants[key]) return state;
  const proposals = result.variantProposals ?? [];
  const isSameProposal = (proposal: (typeof proposals)[number]) => proposal.playerId === playerId && proposal.variant === key;
  const variantProposals = proposals.some(isSameProposal)
    ? proposals.filter((proposal) => !isSameProposal(proposal)) : [...proposals, { playerId, variant: key, enabled }];
  return { ...state, result: { ...result, variantProposals } };
}

export function scheduleNextRound(state: GameState, roundNumber: number, now: number, isUnranked = !!state.isUnranked): GameState {
  if (state.phase !== "results" || state.startingNextRound || state.roundNumber !== roundNumber ||
      !state.result || state.result.gameWinnerIds.length) return state;
  return { ...state, startingNextRound: true, nextRoundUnranked: isUnranked ? true : undefined,
    phaseDeadline: now + roundTiming.roundStartMs };
}

function chooseOpeningPlayer(players: GamePlayer[], winners: string[], random: () => number) {
  const availableWinners = players.filter(({ id }) => winners.includes(id));
  const bestRoundScore = Math.min(...players.map(({ roundScore }) => roundScore));
  const candidates = availableWinners.length
    ? availableWinners
    : players.filter(({ roundScore }) => roundScore === bestRoundScore);
  const highestTotal = Math.max(...candidates.map(({ totalScore }) => totalScore));
  const tied = candidates.filter(({ totalScore }) => totalScore === highestTotal);
  return tied[Math.floor(random() * tied.length)].id;
}

export function startNextRound(
  state: GameState,
  roundNumber: number,
  members: readonly RoundMember[],
  now: number,
  random = Math.random,
  anonymous = !!state.anonymousProfiles,
): GameState {
  const { result } = state;
  if (state.phase !== "results" || state.roundNumber !== roundNumber ||
      !result || result.gameWinnerIds.length > 0) return state;

  const isUnranked = state.startingNextRound ? state.nextRoundUnranked : state.isUnranked;
  const switchingMode = isUnranked !== state.isUnranked;
  const previousRanks = new Map((switchingMode ? [] : rankPlayers(state.players)).map(({ player, rank }) => [player.id, rank]));
  const departedScores = { ...(switchingMode ? state.otherModeScores : state.departedScores) };
  const otherModeScores = switchingMode ? { ...state.departedScores, ...Object.fromEntries(state.players.map(
    ({ id, pseudo, totalScore, scoreHistory }) => {
      const alias = state.anonymousProfiles?.[id]?.pseudo;
      return [id, { totalScore, scoreHistory, displayName: alias ?? pseudo, ...(alias && { anonymous: true as const }) }];
    })) } : state.otherModeScores;
  const startingScore = Math.max(0, ...(switchingMode
    ? Object.values(departedScores).map(({ totalScore }) => totalScore)
    : state.players.map(({ totalScore }) => totalScore)));
  const players = state.players.filter(({ hasLeft }) => !hasLeft)
    .map((player) => {
      const score = switchingMode ? departedScores[player.id] ?? { totalScore: startingScore, scoreHistory: [] } : player;
      delete departedScores[player.id];
      return { ...player, totalScore: score.totalScore, scoreHistory: score.scoreHistory,
        pseudo: members.find(({ id }) => id === player.id)?.pseudo ?? player.pseudo, previousRank: previousRanks.get(player.id) };
    });
  const previousIds = new Set(players.map(({ id }) => id));
  for (const { id, pseudo, hasLeft, totalScore, scoreHistory } of state.players) {
    if (!hasLeft || switchingMode) continue;
    const alias = state.anonymousProfiles?.[id]?.pseudo;
    departedScores[id] = { totalScore, scoreHistory, displayName: alias ?? pseudo, ...(alias && { anonymous: true }) };
  }
  const arrivals = members.filter(({ id, connected }) => connected && !previousIds.has(id))
    .map(({ id, pseudo, accountId, isBot, zeroScoreRound }) => {
      const score = zeroScoreRound === roundNumber + 1 ? { totalScore: 0, scoreHistory: [] }
        : departedScores[id] ?? { totalScore: startingScore, scoreHistory: [startingScore] };
      delete departedScores[id];
      return { id, pseudo, accountId, isBot, ...score };
    });
  const participants = [...players, ...arrivals];
  const onlineIds = new Set(members.filter(({ connected }) => connected).map(({ id }) => id));
  if (participants.filter(({ id }) => onlineIds.has(id)).length < GAME_CONFIG.players.min) return state;
  const next = { ...createRound(participants, result.nextVariants, state.endThreshold, roundNumber + 1, Math.random, true), isUnranked };
  return {
    ...(state.journal ? logDeal({ ...next, matchId: state.matchId, journal: state.journal }, now) : next),
    ...(anonymous && { anonymousProfiles: dealAnonymousProfiles(participants, state.anonymousProfiles) }),
    phase: "dealing",
    phaseDeadline: now + GAME_CONFIG.round.dealingMs,
    departedScores,
    otherModeScores,
    openingPlayerId: switchingMode ? null : chooseOpeningPlayer(players.length ? players : next.players, result.winnerIds, random),
  };
}

export function advanceRoundSetup(
  state: GameState, roundNumber: number, members: readonly RoundMember[], now: number, anonymous?: boolean
): GameState {
  if (state.roundNumber !== roundNumber || state.phaseDeadline === null || now < state.phaseDeadline) return state;
  if (state.phase === "results" && state.startingNextRound) {
    const next = startNextRound(state, roundNumber, members, now, Math.random, anonymous);
    return next === state ? { ...state, phaseDeadline: null, startingNextRound: undefined, nextRoundUnranked: undefined } : next;
  }
  if (state.phase === "dealing") {
    return { ...state, phase: "memorization", phaseDeadline: now + GAME_CONFIG.round.memorizationMs };
  }
  return state;
}
