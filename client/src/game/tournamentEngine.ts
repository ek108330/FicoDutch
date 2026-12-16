import { createRound } from "./createRound.ts";
import { createBotScheduler } from "./botScheduler.ts";
import { getBotReactionDelay } from "./bot.ts";
import { completedRoundsAfter, logDeal, matchEntries } from "./matchJournal.ts";
import { allPlayersMemorized, memorizeCard, setMemorizationReady } from "./memorization.ts";
import { beginPlay, expireTurn, playTurn } from "./turn.ts";
import { projectRound } from "./projectRound.ts";
import { resumeGameClock } from "./gameClock.ts";
import roundTiming from "../../../shared/roundTiming.json" with { type: "json" };
import { scoreRound, type ScoreConfig } from "../../../shared/tournamentScoring.ts";
import type { BotDifficulty } from "../../../shared/hubTypes.ts";
import type { GameState } from "./gameTypes.ts";
import type { GameVariants } from "./variants.ts";

const { dealingMs, memorizationMs, roundStartMs } = roundTiming;

export type EngineConfig = { variants: GameVariants; difficulty: BotDifficulty };
export type SavedGame = { gameUiVersion?: 2; game: GameState; clock: number; bots?: ReturnType<ReturnType<typeof createBotScheduler>["snapshot"]> };
export type Command = { roundNumber: number; clockVersion: number } & (
  { type: "memorize"; position: unknown; revealed: boolean } |
  { type: "memorization-ready"; ready: unknown } |
  { type: "turn-action"; turnNumber: unknown; action: unknown }
);
type RoundRow = { status: string; id: string; phase: 0 | 1 | 2; number: number; version: number;
  account_id: string; disconnected_at: number | string | null; manual_paused_at?: number | string | null; state?: SavedGame };

export function createGame(account: { id: string; name: string }, number: number, bots: number,
  config: EngineConfig, at: number, random: () => number, botId: (index: number) => string, seed?: string, randomizeSeats = true): SavedGame {
  const players = [{ id: account.id, pseudo: account.name, accountId: account.id, totalScore: 0 },
    ...Array.from({ length: bots }, (_, i) => ({ id: botId(i), pseudo: `Bot ${i + 1}`, isBot: true as const, totalScore: 0 }))];
  const game = logDeal({ ...createRound(players, config.variants, null, number, random, randomizeSeats), ...(seed && { deckSeed: seed }) }, at);
  return { game: { ...game, phase: "dealing", phaseDeadline: at + roundStartMs + dealingMs }, clock: 1 };
}

function firstTimer(state: SavedGame, at: number, config: EngineConfig, scheduler: ReturnType<typeof createBotScheduler>, random: () => number) {
  const { game } = state;
  if (game.phase === "playing" && game.turn) {
    const bot = scheduler.plan(game, at, config.difficulty);
    if (bot && bot.at < game.turn.deadline) return bot;
    return { at: game.turn.deadline, take: () => (latest: GameState, time: number) => expireTurn(latest, latest.turn!.number, time) };
  }
  if (game.phase === "dealing" && game.phaseDeadline !== null) return { at: game.phaseDeadline, take: () => (latest: GameState, time: number): GameState => ({
    ...latest, phase: "memorization", phaseDeadline: time + memorizationMs,
  }) };
  if (game.phase === "memorization" && game.phaseDeadline !== null) return { at: game.phaseDeadline, take: () => (latest: GameState, time: number) => beginPlay(latest, time, random) };
}

export function updateGame(saved: SavedGame, command: Command | null, actor: string, previousAt: number,
  now: number, config: EngineConfig, random: () => number, pausedFor = 0) {
  const scheduler = createBotScheduler(saved.game.deckSeed ? (_, difficulty) => getBotReactionDelay(difficulty, random) : undefined,
    random, saved.bots && { state: saved.game, timers: saved.bots });
  let state = pausedFor ? { ...saved, clock: saved.clock + 1, game: resumeGameClock(saved.game, pausedFor) } : saved;
  let at = pausedFor ? now : previousAt;
  let timer = firstTimer(state, at, config, scheduler, random);
  let changed = state !== saved;
  // A recoverable timer delay should not apply any human action ahead of an expired turn.
  for (let count = 0; timer && timer.at <= now && count < 48; count++) {
    at = timer.at;
    const apply = timer.take();
    if (apply) state = { ...state, game: apply(state.game, at) };
    changed = true;
    timer = firstTimer(state, at, config, scheduler, random);
  }
  const game = state.game;
  let next = game;
  if (command?.roundNumber === game.roundNumber && command.clockVersion === state.clock && (!timer || timer.at > now)) {
    if (command.type === "memorize" && typeof command.revealed === "boolean") {
      next = memorizeCard(game, actor, command.position, now, game.phaseDeadline ?? now, command.revealed);
    } else if (command.type === "memorization-ready" && game.phase === "memorization") {
      next = setMemorizationReady(game, actor, command.ready, now, game.phaseDeadline ?? now);
      if (allPlayersMemorized(next)) next = beginPlay(next, now, random);
    } else if (command.type === "turn-action") {
      next = playTurn(game, actor, command.turnNumber, command.action, now);
    }
  }
  if (next !== game) {
    changed = true;
    state = { ...state, game: next };
    at = now;
    timer = firstTimer(state, at, config, scheduler, random);
  }
  return { state: changed ? { ...state, bots: scheduler.snapshot() } : saved, at, due: timer?.at ?? null, accepted: next !== game };
}

export function resultFromGame(state: SavedGame, actor: string, config: ScoreConfig) {
  const round = completedRoundsAfter(state.game.journal, 0).at(-1);
  if (!round || !state.game.result) throw new Error("Missing authoritative tournament result");
  const reactions = matchEntries(state.game.journal).filter((entry) => entry.kind === "reaction" && entry.playerId === actor).length;
  return { round, reactions, result: scoreRound(round, actor, state.game.result.winnerIds, config) };
}

export function roundView(row: RoundRow, now: number) {
  if (row.status !== "active" || !row.state) return null;
  const { state, account_id: accountId } = row;
  const members = state.game.players.map(({ id, pseudo, isBot }) =>
    ({ id, pseudo, isBot, connected: true, connectionVersion: 1, isHost: false, ...(isBot ? {} : { accountId }) }));
  const manualPausedAt = row.manual_paused_at == null ? null : Number(row.manual_paused_at);
  const pausedAt = row.disconnected_at === null ? null : Number(row.disconnected_at);
  const view = projectRound(state.game, accountId, manualPausedAt ?? pausedAt ?? now, state.game.phaseDeadline ?? now, state.clock);
  return { gameUiVersion: state.gameUiVersion, id: row.id, phase: row.phase, number: row.number, version: row.version, members, view, pausedAt, manualPausedAt };
}
