import { getRoundResultView } from "./hands.ts";
import { seededRandom } from "./seededRandom.ts";
import { createGame, resultFromGame, roundView, updateGame, type Command, type EngineConfig, type SavedGame } from "./tournamentEngine.ts";
import type { ScoreConfig } from "../../../shared/tournamentScoring.ts";
import { tournamentEngineVersion } from "../../../shared/tournamentLocalProtocol.ts";

export const maxTournamentActions = 512;
export const maxTournamentElapsed = 7_200_000;

export type LocalPermit = {
  id: string;
  tournamentId: string;
  phase: 0 | 1 | 2;
  number: number;
  bots: number;
  closesAt: number;
  issuedAt: number;
  gameUiVersion?: 2;
  version: number;
  seed: string;
  player: { id: string; name: string };
  config: EngineConfig & ScoreConfig;
};
export type SignedPermit = { permit: LocalPermit; token: string };
export type ReplayAction = { at: number; command: Command };
export type LocalProof = { actions: ReplayAction[]; elapsed: number; outcome: "normal" | "abandoned" | "disconnected" };
export type LocalRun = { state: SavedGame; at: number; sequence: number };

export function newTournamentRun(permit: LocalPermit): LocalRun {
  const { player, number, bots, config, seed, id } = permit;
  const state = createGame(player, number, bots, config, 0, seededRandom(seed), (index) => `${id}:bot:${index + 1}`, seed, permit.version >= 2);
  return { state: { ...state, gameUiVersion: permit.gameUiVersion }, at: 0, sequence: 1 };
}

export function playTournamentRun(permit: LocalPermit, initial: LocalRun, elapsed: number, command: Command | null = null) {
  let run = initial;
  let ticks = 0;
  const step = (at: number, action: Command | null) =>
    updateGame(run.state, action, permit.player.id, run.at, at, permit.config, seededRandom(permit.seed, -run.sequence));
  // Use only canonical timer instants. Polling, frame rate and JVM/WebView suspension cannot change the deal.
  let due = step(run.at, null).due;
  while (due !== null && due <= elapsed) {
    if (++ticks > 4096) throw new Error("Limite de rejeu dépassée.");
    const advanced = step(due, null);
    if (advanced.state === run.state) throw new Error("Horloge de rejeu bloquée.");
    run = { state: advanced.state, at: advanced.at, sequence: run.sequence + 1 };
    due = step(run.at, null).due;
  }
  if (!command) return { run, due, accepted: false };
  const advanced = step(elapsed, command);
  if (advanced.accepted) {
    run = { state: advanced.state, at: elapsed, sequence: run.sequence + 1 };
    due = step(run.at, null).due;
  }
  return { run, due, accepted: advanced.accepted };
}

export function localTournamentView(permit: LocalPermit, run: LocalRun, elapsed: number) {
  const round = roundView({
    id: permit.id, phase: permit.phase, number: permit.number, version: run.sequence, status: "active",
    account_id: permit.player.id, disconnected_at: null, state: run.state,
  }, elapsed);
  if (!round?.view) throw new Error("Manche locale indisponible.");
  return { ...round, view: round.view };
}

export function localTournamentResult(permit: LocalPermit, run: LocalRun) {
  const { round, result, reactions } = resultFromGame(run.state, permit.player.id, permit.config);
  return {
    round, reactions, result: { ...result, gameUiVersion: permit.gameUiVersion, hands: getRoundResultView(run.state.game) ?? undefined,
      announcedDutch: round.announcer === permit.player.id },
  };
}

export function replayTournament(permit: LocalPermit, proof: LocalProof) {
  if (!proof || ![1, tournamentEngineVersion].includes(permit.version) || !Array.isArray(proof.actions) ||
      proof.actions.length > maxTournamentActions || !Number.isSafeInteger(proof.elapsed) ||
      proof.elapsed < 0 || proof.elapsed > maxTournamentElapsed ||
      !["normal", "abandoned", "disconnected"].includes(proof.outcome)) throw new Error("Journal de manche invalide.");
  let run = newTournamentRun(permit);
  let previous = 0;
  for (const entry of proof.actions) {
    if (!entry || !Number.isSafeInteger(entry.at) || entry.at < previous || entry.at > proof.elapsed ||
        !entry.command || typeof entry.command !== "object") throw new Error("Action de manche invalide.");
    const next = playTournamentRun(permit, run, entry.at, entry.command);
    if (!next.accepted) throw new Error("Action non autorisée dans le journal.");
    run = next.run;
    previous = entry.at;
  }
  run = playTournamentRun(permit, run, proof.elapsed).run;
  if ((proof.outcome === "normal") !== (run.state.game.phase === "results")) throw new Error("Manche incomplète.");
  return run;
}
