import { useCallback, useEffect, useRef, useState } from "react";
import {
  localTournamentResult, localTournamentView, maxTournamentActions, maxTournamentElapsed, newTournamentRun, playTournamentRun,
  type LocalProof, type LocalRun,
} from "../game/localTournament";
import type { Command } from "../game/tournamentEngine";
import { notifyTournamentStorage, readLocalAttempts, saveLocalAttempt, type SavedAttempt } from "../network/localTournamentStorage";
import type { TournamentAttempt, TournamentRound } from "../network/tournamentApi";

type Active = { entry: SavedAttempt; run: LocalRun; elapsedAt: number; pausedAt?: number; release: () => void };
const resumeDelay = 120_000;

export function useLocalTournamentRound(onRound: (round: TournamentRound) => void,
  onResult: (result: TournamentAttempt) => void, onError: (message: string) => void) {
  const active = useRef<Active | null>(null);
  const [localId, setLocalId] = useState<string>();
  const pending = useRef(Promise.resolve());
  const tick = useRef<number>(0);
  const finish = useRef(false);
  const mounted = useRef(false);
  const handlers = useRef({ onRound, onResult, onError });
  useEffect(() => { handlers.current = { onRound, onResult, onError }; }, [onRound, onResult, onError]);

  const cancel = useCallback(() => {
    window.clearTimeout(tick.current);
    active.current?.release();
    active.current = null;
    if (mounted.current) setLocalId(undefined);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(tick.current);
      void pending.current.finally(cancel);
    };
  }, [cancel]);

  const advance = useCallback(function advance(command: Command | null = null, forced?: LocalProof["outcome"]) {
    if (!active.current || finish.current) return false;
    const task = async () => {
      const current = active.current;
      if (!current || finish.current || !mounted.current) return;
      if (current.pausedAt !== undefined && !forced) return;
      const { entry } = current;
      const { permit } = entry.signed;
      const elapsed = Math.min(maxTournamentElapsed, Math.max(current.run.at, Math.floor((current.pausedAt ?? performance.now()) - current.elapsedAt)));
      const actions = entry.actions ?? [];
      const step = playTournamentRun(permit, current.run, elapsed, actions.length < maxTournamentActions ? command : null);
      const logged = step.accepted && command ? [...actions, { at: elapsed, command }] : actions;
      const outcome = step.run.state.game.phase === "results" ? "normal" :
        forced ?? (elapsed === maxTournamentElapsed || logged.length >= maxTournamentActions ? "disconnected" : undefined);
      const checkpoint = { ...entry, actions: logged, elapsed, checkpointAt: Date.now() };
      if (outcome) {
        finish.current = true;
        const result: TournamentAttempt = {
          id: entry.id, tournamentId: permit.tournamentId, phase: permit.phase, number: permit.number, bots: permit.bots, status: outcome,
          result: outcome === "normal" ? { ...localTournamentResult(permit, step.run).result, provisional: true } : { points: 0, won: false },
        };
        await saveLocalAttempt({ ...checkpoint, proof: { elapsed, actions: logged, outcome }, result });
        cancel();
        if (mounted.current) handlers.current.onResult(result);
        notifyTournamentStorage();
        return;
      }
      if (step.run !== current.run || current.entry.elapsed === undefined) {
        await saveLocalAttempt(checkpoint);
        current.entry = checkpoint;
        current.run = step.run;
        if (mounted.current) handlers.current.onRound(localTournamentView(permit, step.run, elapsed));
      }
      window.clearTimeout(tick.current);
      if (mounted.current) tick.current = window.setTimeout(advance,
        Math.max(12, Math.min(step.due ?? maxTournamentElapsed, maxTournamentElapsed) - elapsed));
    };
    pending.current = pending.current.then(task).catch(() => {
      finish.current = false;
      if (mounted.current) handlers.current.onError("Impossible d’enregistrer la manche sur cet appareil.");
    });
    return true;
  }, [cancel]);

  const start = useCallback((requested: SavedAttempt) => new Promise<void>((resolve, reject) => {
    void navigator.locks.request(`noknokdutch-tournament:round:${requested.owner}`, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error("Une manche est déjà ouverte sur cet appareil.");
      const rows = await readLocalAttempts(requested.owner);
      const entry = rows.find(({ id }) => id === requested.id);
      if (!entry || entry.proof || entry.submitted || rows.some((row) => row.startedAt !== undefined && !row.proof && !row.submitted && row.id !== entry.id)) {
        throw new Error("Cette manche est indisponible.");
      }
      if (!mounted.current) { resolve(); return; }
      const { permit } = entry.signed;
      let run = newTournamentRun(permit);
      // Only accepted human actions are stored. Bot actions and timers are reconstructed from the signed seed.
      for (const { at, command } of entry.actions ?? []) run = playTournamentRun(permit, run, at, command).run;
      const elapsed = entry.elapsed ?? 0;
      run = playTournamentRun(permit, run, elapsed).run;
      const disconnected = entry.checkpointAt !== undefined && Date.now() - entry.checkpointAt > resumeDelay;
      const checkpoint = { ...entry, startedAt: entry.startedAt ?? Date.now(), checkpointAt: Date.now() };
      await saveLocalAttempt(checkpoint);
      if (!mounted.current) { resolve(); return; }
      finish.current = false;
      await new Promise<void>((release) => {
        active.current = { entry: checkpoint, run, release, elapsedAt: performance.now() - elapsed };
        setLocalId(entry.id);
        handlers.current.onRound(localTournamentView(permit, run, elapsed));
        advance(null, disconnected ? "disconnected" : undefined);
        resolve();
      });
    }).catch(reject);
  }), [advance]);

  function togglePause() {
    pending.current = pending.current.then(() => {
      const current = active.current;
      if (!current || finish.current) return;
      if (current.pausedAt === undefined) {
        current.pausedAt = performance.now();
        window.clearTimeout(tick.current);
        handlers.current.onRound({ ...localTournamentView(current.entry.signed.permit, current.run, current.entry.elapsed ?? 0),
          manualPausedAt: Date.now() });
      } else {
        current.elapsedAt += performance.now() - current.pausedAt;
        current.pausedAt = undefined;
        handlers.current.onRound(localTournamentView(current.entry.signed.permit, current.run, current.entry.elapsed ?? 0));
        advance();
      }
    });
  }

  const cancelQualifiedRound = useCallback((entry: SavedAttempt) => {
    pending.current = pending.current.then(async () => {
      const current = active.current;
      if (current?.entry.id === entry.id) cancel();
      const saved = (await readLocalAttempts(entry.owner)).find(({ id }) => id === entry.id);
      if (!saved || saved.proof || saved.submitted) return;
      await saveLocalAttempt({ ...saved, submitted: "invalid" });
      notifyTournamentStorage();
    }).catch(() => handlers.current.onError("Impossible de clôturer la manche sur cet appareil."));
    return pending.current;
  }, [cancel]);

  return { start, advance, active, localId, togglePause, cancelQualifiedRound };
}
