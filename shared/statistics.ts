import type { DiscardRewardCounts } from "./rewardTypes";
import type { BotDifficulty } from "./hubTypes";
import type { PixelAvatar } from "./pixelAvatar";

export type MatchStatus = "finished" | "interrupted";
export type ReactionTiming = { durationMs: number; date: number };

export type MatchPlayer = {
  id: string;
  name: string;
  botAlias?: true;
  rounds: number;
  wins: number;
  scoreSum: number;
  bestScore: number | null;
  dutch: number;
  dutchWon: number;
  reactions: number;
  reactionTimings?: ReactionTiming[];
  penalties: number;
  exchanges: number;
  rank?: number;
  total?: number;
  eligible?: boolean;
  accountId?: string;
};

export type AwardId = "shuriken" | "luckyLuke" | "boulet" | "cible" | "pyromane" | "roisNoirs" |
  "distributeur" | "victime" | "rivalite" | "meilleur" | "pire" | "bourreau";

export type Award = { players: string[]; value: number; extra?: number;
  exchange?: { opponentId: string; given: string; received: string } };

export type MatchStats = {
  status: MatchStatus;
  partial: boolean;
  rounds: number;
  includesUnranked?: true;
  players: MatchPlayer[];
  awards: Partial<Record<AwardId, Award[]>>;
  unfinished?: { round: number; gameRound?: number; reactions: number; penalties: number; exchanges: number; gifts: number;
    discardsByPlayer?: Record<string, DiscardRewardCounts> };
};

export type RatingMovement = { accountId: string; name: string; delta: number };
export type MatchBotGroup = { engine: BotDifficulty; count: number; label?: string };
export type SavedMatch = MatchStats & { id: string; startedAt: number; endedAt: number;
  botDifficulties?: { engine: BotDifficulty; label: string; round: number; game: number }[];
  lastRoundBots?: MatchBotGroup[];
  games?: number; totalRounds?: number; playerCount?: number; scopeIncomplete?: boolean; ratingMovements?: RatingMovement[] };
export type DirectoryPlayer = { id: string; name: string; matches: number; rating: number;
  rounds: number; ratingWeekStart: number | null; roundWinRate: number; avatarStyle: number | null; ratingAt?: number | null };

export type Account = { id: string; handle: string; name: string; avatarStyle?: number; pixelAvatar?: PixelAvatar; registeredAt?: number; helpUntil?: number; tournaments?: true; tournamentPilotAccess?: true; avatarModerator?: true };

export type Profile = {
  id: string;
  name: string;
  avatarStyle?: number;
  rating: number;
  ratingAt?: number;
  matches: number;
  finished: number;
  interrupted: number;
  victories: number;
  rounds: number;
  roundWins: number;
  scoreSum: number;
  bestScore: number | null;
  dutch: number;
  dutchWon: number;
  reactions: number;
  penalties: number;
  exchanges: number;
  ratings: { rating: number; date: number }[];
  fastestReaction?: ReactionTiming & { topPercent: number | null; dateIsMatchEnd: boolean };
  rivals: { id: string; name: string; played: number; wins: number; losses: number; rating: number | null; ratingAt?: number | null }[];
  encounters: { date: number; opponents: { id: string; name: string; outcome: number }[] }[];
};
