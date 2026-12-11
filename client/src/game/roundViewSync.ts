import type { GameState } from "./gameTypes";
import type { RoundResultView } from "./hands";
import type { MemorizedCard } from "./memorization";
import type { CardMotionView, TurnView } from "./turn";
import type { GameVariants } from "./variants";

type SetupPlayers = Array<{ id: string; pseudo: string; cardCount: number }>;
export type RoundView = {
  roundNumber: number;
  clockVersion: number;
  remainingMs: number | null;
  playerIds: string[];
  leaderIds?: string[];
  variants?: GameVariants;
  isUnranked?: true;
  anonymousProfiles?: GameState["anonymousProfiles"];
} & (
  | { phase: "dealing"; players: SetupPlayers; sixCards: boolean }
  | { phase: "memorization"; players: SetupPlayers; sixCards: boolean; memorized: MemorizedCard[];
      observedPositions: Record<string, number[]> }
  | { phase: "playing"; turn: TurnView }
  | { phase: "results"; result: RoundResultView; cardMotion: CardMotionView | null; startingNextRound?: true; nextRoundUnranked?: true }
);

export const phaseRank: Record<RoundView["phase"], number> = {
  dealing: 0, memorization: 1, playing: 2, results: 3,
};

type Snapshot = { type: "round-view"; game: number; sequence: number; view: RoundView };
type Delta = { type: "round-delta"; game: number; sequence: number; base: number;
  remainingMs: number | null; turn: Partial<TurnView> };
export type RoundViewVersion = Pick<Snapshot, "sequence" | "view">;

const sameValue = (left: unknown, right: unknown) =>
  Object.is(left, right) || (left !== null && right !== null &&
    typeof left === "object" && typeof right === "object" && JSON.stringify(left) === JSON.stringify(right));

export function roundPacket(game: number, sequence: number, view: RoundView, base?: RoundViewVersion): Snapshot | Delta {
  const full: Snapshot = { type: "round-view", game, sequence, view };
  const previous = base?.view;
  if (!base || previous?.phase !== "playing" || view.phase !== "playing" ||
      previous.roundNumber !== view.roundNumber || previous.clockVersion !== view.clockVersion ||
      !sameValue(previous.playerIds, view.playerIds) || !sameValue(previous.leaderIds, view.leaderIds) ||
      !sameValue(previous.variants, view.variants) || previous.isUnranked !== view.isUnranked ||
      !sameValue(previous.anonymousProfiles, view.anonymousProfiles)) return full;

  const changed = Object.entries(view.turn).filter(([key, value]) => !sameValue(previous.turn[key as keyof TurnView], value));
  const delta: Delta = { type: "round-delta", game, sequence, base: base.sequence, remainingMs: view.remainingMs,
    turn: Object.fromEntries(changed) };
  return JSON.stringify(delta).length < JSON.stringify(full).length ? delta : full;
}

function readRoundView(value: unknown): RoundView | null {
  if (!value || typeof value !== "object") return null;
  const view = value as RoundView;
  if (!Number.isSafeInteger(view.roundNumber) || view.roundNumber < 1 || !Number.isSafeInteger(view.clockVersion) ||
      !Object.hasOwn(phaseRank, view.phase) || !Array.isArray(view.playerIds) ||
      (view.remainingMs !== null && !Number.isFinite(view.remainingMs))) return null;
  if (view.phase === "playing") return Number.isSafeInteger(view.turn?.number) ? view : null;
  if (view.phase === "results") {
    return Array.isArray(view.result?.players) && Array.isArray(view.result.gameWinnerIds) ? view : null;
  }
  return Array.isArray(view.players) && typeof view.sixCards === "boolean" &&
    (view.phase !== "memorization" || (Array.isArray(view.memorized) && view.observedPositions &&
      typeof view.observedPositions === "object")) ? view : null;
}

// Undefined is irrelevant or stale. Null means the receiver needs a fresh snapshot.
export function readRoundPacket(message: { type: unknown }, game: number, current?: RoundViewVersion): RoundViewVersion | null | undefined {
  const packet = message as Snapshot | Delta;
  if (packet.game !== game || !Number.isSafeInteger(packet.sequence) || packet.sequence < 1 ||
      packet.sequence <= (current?.sequence ?? 0)) return undefined;
  if (packet.type === "round-view") {
    const view = readRoundView(packet.view);
    return view ? { sequence: packet.sequence, view } : null;
  }
  if (packet.type !== "round-delta") return undefined;
  const previous = current?.view;
  if (!current || previous?.phase !== "playing" || packet.base !== current.sequence || packet.sequence !== packet.base + 1 ||
      !packet.turn || typeof packet.turn !== "object" || Array.isArray(packet.turn) ||
      Object.keys(packet.turn).some((key) => !Object.hasOwn(previous.turn, key))) return null;
  const view = readRoundView({ ...previous, remainingMs: packet.remainingMs, turn: { ...previous.turn, ...packet.turn } });
  return view ? { sequence: packet.sequence, view } : null;
}
