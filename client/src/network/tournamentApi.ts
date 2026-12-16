import { useCallback, useEffect, useState } from "react";
import type { HubPlayer, BotDifficulty } from "../../../shared/hubTypes";
import type { RewardBadge } from "../../../shared/rewardTypes";
import type { GameVariants } from "../game/variants";
import type { RoundView } from "../game/roundViewSync";
import type { RoundResultView } from "../game/hands";
import type tournamentRewards from "../../../shared/tournamentRewards.json";
import { request } from "./accountApi";
import { socket } from "./socket";

export const tournamentPath = "/tournoi";
export const phaseNames = ["Quarts", "Demi-finale", "Finale"] as const;
export const point = 120;
export type Phase = 0 | 1 | 2;
export type Placement = 1 | 2 | 3;
export type TournamentStatus = "cancelled" | "withdrawn" | "eliminated" | "unranked" | "winner" | "finished" |
  "not-registered" | "not-qualified" | "maximum" | "eligible" | "registered" | "rescued" | "finalist" | "qualified";
export type AttemptStatus = "active" | "normal" | "abandoned" | "disconnected" | "closing" | "incident";
export type BadgeCategory = keyof typeof tournamentRewards;
export type TournamentBadge = { category: BadgeCategory; threshold: number };
export type TournamentResult = {
  gameUiVersion?: 2;
  first?: number; tied?: number; positionPoints?: number; bonuses?: { key: string; points: number }[];
  points: number; won: boolean; average?: number | null; provisional?: boolean; retained?: boolean;
  gain?: number | null; rewards?: RewardBadge[]; announcedDutch?: boolean; rank?: number | null;
  previousAverage?: number | null; previousRank?: number | null; hands?: RoundResultView; count?: number; tournamentBadge?: TournamentBadge;
};
export type TournamentAttempt = {
  id: string; phase: Phase; number: number; bots: number; status: AttemptStatus;
  result: TournamentResult | null; retained?: boolean; tournamentId?: string;
};
export type TournamentRnGain = { promised: number; credited: number };
export type Standing = {
  id: string; name: string; avatarStyle?: number;
  rank: number | null; count: number; wins: number; average: number | null; eligible: boolean; withdrew: boolean;
  rnGain?: TournamentRnGain; horsClassement?: boolean; qualified?: boolean;
};
export type TournamentRound = {
  gameUiVersion?: 2;
  id: string; phase: Phase; number: number; version: number; members: HubPlayer[]; view: RoundView; pausedAt: number | null; manualPausedAt?: number | null;
};
type Week = {
  id: string; name: string; week: number; year: number; dates: [number, number | null, number | null, number | null]; phase: Phase; globalPhase?: Phase;
  manual: boolean; weeklyV3?: boolean; resultsDay?: boolean; progressionV4?: boolean; offlinePilot?: boolean;
  botSchedule?: number[]; serverRounds?: number[];
  status: "open" | "cancelled" | "finished";
  rules: { version: string; minimum: number; maximum: number; minimumPlayers: number; qualifications: [number, number, number];
    rescueHours: number; positionMaximum: number; difficulty: BotDifficulty; difficultyEngine?: BotDifficulty; difficultyLabel?: string;
    variants: GameVariants; bonuses: { key: string; value: number }[] };
};
export type TournamentEvent = {
  tournamentId: string; key: string; kind: string; at?: number | string; unseen?: boolean;
  payload: { phase?: Phase; category?: BadgeCategory; threshold?: number; place?: Placement; rnGain?: TournamentRnGain; deadline?: number };
};
export type TournamentHistoryEntry = {
  id: string; name: string; week: number; year: number; start: number; end: number; participants: number;
  manual?: boolean;
  status: "cancelled" | "finished"; podium: Standing[]; finalists: Standing[]; personal?: Standing;
};
export type TournamentData = {
  now: number; nextStartsAt?: number; refreshAt?: number; week: Week; viewer?: string; player: {
    count: number; average: number | null; normal: number; abandoned: number; disconnected: number;
    closing: number; incidents: number; retained: number[]; wins: number; improveAbove: number | null;
    eligible: boolean; rank: number | null; provisionalRank?: number | null;
    phase: Phase; status: TournamentStatus; canWithdraw: boolean; registered: boolean;
  };
  eligibleCount?: number;
  ranking: Standing[]; rankingFrozen?: boolean;
  active: string | null; next: { number: number; bots: number; execution?: "local" | "server" } | null;
  attempts: TournamentAttempt[]; events: TournamentEvent[]; history: TournamentHistoryEntry[];
  phaseOutcome?: { phase: Phase; rank: number | null; average: number | null; nextPhase: Phase | null; rescued: boolean;
    horsClassement?: boolean; qualification?: { method: "standard" | "withdrawal" | "deadline"; at: number } };
  rescue?: { phase: Phase; deadline: number; qualified: number; quota: number };
  closedRankings?: { phase: Phase; rows: Standing[] }[];
  rewards: { category: BadgeCategory; thresholds: number[]; total: number; population: number[] }[];
  rewardEvents: TournamentEvent[]; tournamentWins: number; medals: Record<string, Placement>;
};
export type TournamentSnapshot = TournamentData | { week: null; now: number; nextStartsAt?: number; refreshAt?: number };
const tournament = "/tournament";
export const watchTournament = (signal: AbortSignal) => request<TournamentSnapshot>(tournament, { signal });
export const startTournamentRound = () => request<TournamentRound>(`${tournament}/start`, { method: "POST" });
export const getTournamentAttempt = (id: string) => request<TournamentAttempt>(`${tournament}/attempt/${id}`);
export const abandonTournamentRound = (id: string) => request(`${tournament}/attempt/${id}/abandon`, { method: "POST" });
export const withdrawTournament = (id: string, phase: Phase) =>
  request(`${tournament}/withdraw`, { method: "POST", body: JSON.stringify({ id, phase }) });
export const seeTournamentEvents = (events: TournamentEvent[]) => request(`${tournament}/seen`, {
  method: "POST", body: JSON.stringify({ events: events.map(({ tournamentId, key }) => ({ tournamentId, key })) }),
});

export function useTournament(viewer?: string, viewingTournament = false) {
  const [snapshot, setSnapshot] = useState<{ viewer: string; data: TournamentSnapshot } | null>(null);
  const [error, setError] = useState<{ viewer: string; text: string } | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((previous) => previous + 1), []);
  useEffect(() => {
    if (!viewer) return;
    const request = new AbortController();
    void watchTournament(request.signal).then((data) => {
      if (request.signal.aborted) return;
      setSnapshot({ viewer, data });
      setError(null);
    }, (failure) => {
      if (!request.signal.aborted) setError({ viewer, text: failure.message });
    });
    return () => request.abort();
  }, [viewer, version, viewingTournament]);
  useEffect(() => {
    if (!viewer) return;
    const whenVisible = () => { if (!document.hidden) refresh(); };
    socket.on("tournament:changed", refresh);
    socket.on("connect", refresh);
    document.addEventListener("visibilitychange", whenVisible);
    const timer = viewingTournament ? window.setInterval(whenVisible, 30_000) : undefined;
    return () => {
      socket.off("tournament:changed", refresh);
      socket.off("connect", refresh);
      document.removeEventListener("visibilitychange", whenVisible);
      window.clearInterval(timer);
    };
  }, [viewer, refresh, viewingTournament]);
  const data = snapshot?.viewer === viewer ? snapshot?.data : undefined;
  useEffect(() => {
    if (data?.refreshAt === undefined) return;
    const timer = window.setTimeout(refresh, Math.max(100, data.refreshAt - data.now + 100));
    return () => window.clearTimeout(timer);
  }, [data, refresh]);
  return { data, error: error?.viewer === viewer ? error?.text : undefined, refresh };
}
