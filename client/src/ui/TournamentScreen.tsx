import { tournamentNotifications } from "../../../shared/tournamentNotifications";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ArrowLeft, Bell, Bot, History, List, ScrollText, Settings, Timer, TriangleAlert } from "lucide-react";
import type { Account } from "../../../shared/statistics";
import type { RewardRound } from "../../../shared/rewardTypes";
import { performance as tournamentPerformance } from "../../../shared/tournamentScoring";
import { botDifficultyLabel } from "../../../shared/botDifficulty";
import { BotDifficultyBadge } from "./BotDifficultyBadge";
import { VARIANT_LABELS } from "../game/variants";
import { roundPacket } from "../game/roundViewSync";
import { socket } from "../network/socket";
import {
  abandonTournamentRound, getTournamentAttempt, phaseNames, seeTournamentEvents, startTournamentRound, withdrawTournament,
  type TournamentAttempt, type TournamentData, type TournamentEvent, type TournamentRound,
} from "../network/tournamentApi";
import { usePersonalTheme } from "../config/personalTheme";
import RoundScreen from "./RoundScreen";
import { TournamentCountdown, TournamentPhases, TournamentProgress } from "./TournamentTiles";
import { TournamentPhaseOutcome, TournamentRank, TournamentStandings } from "./TournamentStandings";
import { TournamentRoundResults } from "./TournamentResults";
import { TournamentFinal, TournamentHistory, TournamentRounds } from "./TournamentHistory";
import { points, tournamentBonusLabels, tournamentDate, tournamentPhaseDates, tournamentRnNotice, tournamentStatus } from "./tournamentPresentation";
import { InterruptConfirmation } from "./HubManagement";
import { useTournamentNavigation } from "./useTournamentNavigation";
import type { PlayAudioCue, PlayGameSound } from "./useGameAudio";
import type { PlayHaptic } from "./useGameHaptics";
import { prepareLocalTournament, readLocalAttempts, watchTournamentStorage, type SavedAttempt } from "../network/localTournamentStorage";
import type { Command } from "../game/tournamentEngine";
import { useLocalTournamentRound } from "./useLocalTournamentRound";

type Props = {
  account: Account; connected: boolean; android?: boolean; savedAt?: number; sessionExpiresAt?: number;
  data?: TournamentData; unavailable: boolean; error?: string;
  navigate: (path: string) => void; refresh: () => void; playSound: PlayGameSound; playCue: PlayAudioCue; vibrate: PlayHaptic;
  onAudioMode: (mode: "game" | "score" | null) => void;
  onScoresVisible: (round: RewardRound | null) => void;
  settingsDialog: RefObject<HTMLDialogElement | null>;
};
type Listener = (senderId: string, message: unknown) => void;
type RoundEvent = TournamentRound | { id: string; status: string };
const authority = "tournament-authority";
const ignoreHostUpdate = () => {};
const noticeLabels: Record<string, string> = {
  open: "Tournoi ouvert", qualified: "Qualification", rescued: "Repêchage", eliminated: "Élimination",
  "rescue-open": "Repêchage ouvert", "rescue-qualified": "Qualification par repêchage",
  "phase-closed": "Phase clôturée", finished: "Tournoi terminé", cancelled: "Tournoi annulé", badge: "Médaille débloquée", medal: "Médaille obtenue",
};

function Rules({ week }: { week: TournamentData["week"] }) {
  const rules = week.rules;
  const optional = rules.maximum - rules.minimum;
  const variants = Object.entries(rules.variants).filter(([, active]) => active).map(([key]) => VARIANT_LABELS[key as keyof typeof VARIANT_LABELS]);
  return <section className="tournament-panel tournament-rules">
    <h2>Règlement · version {rules.version}</h2>
    <p>{week.manual ? "L’ouverture de chaque phase de test est annoncée manuellement." :
      "Les phases commencent à 00 h 00, heure de Paris. La date de fin est exclusive."}</p>
    <ul>{phaseNames.map((name, phase) => <li key={name}>{name} · {tournamentPhaseDates(tournamentDate, week.dates[phase], week.dates[phase + 1])}</li>)}
      {week.weeklyV3 && <li>Dimanche · Résultats définitifs</li>}</ul>
    <p>{rules.minimum} manche{rules.minimum === 1 ? " obligatoire" : "s obligatoires"}{optional > 0 &&
      ` et ${optional} manche${optional === 1 ? " facultative" : "s facultatives"}`} par phase.
      {" "}{rules.minimum === 1 ? "Le meilleur score compte." : `Les ${rules.minimum} meilleurs scores comptent.`}
      {week.manual && ` Les quarts exigent ${rules.minimumPlayers} joueurs ayant atteint le minimum.`} Jusqu’à {rules.qualifications[0]} joueurs se qualifient en demie, puis {rules.qualifications[1]} en finale.</p>
    <p><BotDifficultyBadge difficulty={rules.difficultyEngine ?? rules.difficulty}
      label={rules.difficultyLabel ?? botDifficultyLabel(rules.difficulty, true)} /> · {variants.length ? variants.join(" · ") : "Règles standard, sans variante"}. Le nombre de bots varie selon le numéro de manche et suit le même programme pour tous.</p>
    <p>Points de position = {rules.positionMaximum} × (nombre de joueurs − position) ÷ (nombre de joueurs − 1). Les positions encore à égalité partagent leurs points moyens.</p>
    <p>Bonus {rules.bonuses.map(({ key, value }) => `${tournamentBonusLabels[key]} +${value}`).join(" · ")}. Perfect-0 utilise le score des cartes avant la pénalité Dutch.</p>
    <p>Départage par moyenne, victoires retenues, manches normales, moyenne globale, phase précédente, total de victoires, scores retenus dans l’ordre décroissant, abandons et déconnexions, puis tirage serveur enregistré.</p>
    <p>Un abandon, une déconnexion définitive ou une manche interrompue par la fermeture consomme une tentative à zéro. Un incident serveur confirmé libère la tentative. Un désistement avant la première manche du qualifié peut libérer une place dans les {rules.rescueHours} premières heures.</p>
    {!week.manual && <p>Si des places restent libres après les quarts ou la demi-finale, le repêchage dure jusqu’à 24 heures. Il est possible de s’inscrire pendant le repêchage des quarts et d’y jouer toutes ses manches obligatoires. Les qualifications sont attribuées dans l’ordre où le minimum est atteint. Le classement officiel est figé à la clôture standard.</p>}
    {week.weeklyV3 && <p>Le désistement est possible pendant les {rules.rescueHours} premières heures de la phase. La finale peut se terminer plus tôt quand chaque finaliste encore en lice a joué toutes ses manches obligatoires et facultatives.</p>}
    {week.progressionV4 && <p>Les manches jouées comptent immédiatement pour les médailles de tournoi, y compris les abandons et les déconnexions définitives. Les qualifications, podiums et victoires comptent à leur validation officielle.</p>}
    {week.progressionV4 && <p>À la clôture du tournoi, le classement attribue 3 RN à la première place, 2 RN à la deuxième et 1 RN à la troisième, dans la limite de 100 RN par joueur.</p>}
    {week.offlinePilot && <p>Les résultats des manches locales doivent parvenir au serveur avant la fin de la phase pour compter au classement. Au-delà du délai, les manches terminées et validées comptent pour les statistiques et médailles standard.</p>}
  </section>;
}

export default function TournamentScreen({ account, connected, android, savedAt, sessionExpiresAt, data: snapshot, unavailable, error,
  navigate, refresh, playSound, playCue, vibrate, onAudioMode, onScoresVisible, settingsDialog }: Props) {
  const theme = usePersonalTheme();
  const { view: storedView, detail, modal, open, toggleDetail, openModal, closeModal, back } = useTournamentNavigation(navigate);
  const [round, setRound] = useState<TournamentRound | null>(null);
  const [lastResult, setLastResult] = useState<TournamentAttempt | null>(null);
  const [savedAttempts, setSavedAttempts] = useState<SavedAttempt[]>([]);
  const [timeSample, setTimeSample] = useState(Date.now);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [withdrawFailure, setWithdrawFailure] = useState("");
  const [withdrawnWeek, setWithdrawnWeek] = useState<string>();
  const withdrawDialog = useRef<HTMLDialogElement>(null);
  const withdrawalWeek = useRef<TournamentData["week"]>(null);
  const withdrawTitle = useId();
  const inFlight = useRef(false);
  const roundRef = useRef<TournamentRound | null>(null);
  const closingId = useRef<string | null>(null);
  const listeners = useRef(new Set<Listener>());
  const heard = useRef<string | null>(null);
  const data = useMemo(() => {
    if (!snapshot || snapshot.rescue) return snapshot;
    const matches = savedAttempts.filter(({ signed: { permit } }) =>
      permit.tournamentId === snapshot.week.id && permit.phase === snapshot.player.phase);
    const official = new Set(snapshot.attempts.map(({ id }) => id));
    const completed = matches.filter(({ result, submitted }) => result && submitted !== "late" && submitted !== "invalid" && !official.has(result.id));
    if (!completed.length) return snapshot;
    const attempts = [...snapshot.attempts, ...completed.map(({ result }) => result!)].sort((a, b) => a.number - b.number);
    const summary = tournamentPerformance(attempts, snapshot.week.rules.minimum);
    const nextNumber = summary.count + 1;
    const localNext = matches.find(({ signed: { permit }, result }) => permit.number === nextNumber && !result);
    return { ...snapshot, attempts: attempts.map((entry) => ({ ...entry, retained: summary.retained.includes(entry.number) })),
      player: { ...snapshot.player, ...summary, eligible: snapshot.player.eligible, registered: true },
      next: snapshot.next && (localNext ? { number: nextNumber, bots: localNext.signed.permit.bots, execution: "local" as const }
        : nextNumber <= snapshot.week.rules.maximum
          ? { ...snapshot.next, number: nextNumber, bots: snapshot.week.botSchedule?.[nextNumber - 1] ?? snapshot.next.bots,
            execution: snapshot.week.serverRounds?.includes(nextNumber) ? "server" as const : "local" as const }
          : null),
    };
  }, [snapshot, savedAttempts]);
  const localEnabled = !!android && !!data?.week.offlinePilot && !!navigator.locks;
  const localMode = localEnabled && data?.next?.execution === "local";
  const localNext = localMode && savedAttempts.find(({ signed: { permit }, result }) =>
    permit.tournamentId === data?.week.id && permit.phase === data.week.phase && permit.number === data.next?.number && !result);
  const logicalNow = data ? data.now + Math.max(0, timeSample - (savedAt ?? timeSample)) : timeSample;
  const mayStartLocal = !!sessionExpiresAt && logicalNow < sessionExpiresAt &&
    (data?.rescue ? connected && logicalNow < data.rescue.deadline
      : localNext ? logicalNow < localNext.signed.permit.closesAt : !!connected);
  const resultsDay = !!data?.week.resultsDay;
  const noticesEnabled = tournamentNotifications || !!data?.events.length;
  const view = resultsDay || (!noticesEnabled && storedView === "notices") ? "overview" : storedView;
  const resultId = view === "result" ? detail : undefined;
  const storedResult = savedAttempts.find(({ id }) => id === resultId);
  const cachedResult = !round && resultId ? storedResult?.result ?? (lastResult?.id === resultId ? lastResult : null) : null;
  const result = cachedResult?.result && data && storedResult && !storedResult.submitted ? {
    ...cachedResult,
    result: { ...cachedResult.result, provisional: true, average: data.player.average,
      count: data.player.count, retained: data.player.retained.includes(cachedResult.number) },
  } : cachedResult;
  const audioMode = round ? "game" : result ? "score" : null;
  const announcedQualification = useRef("");
  const qualificationNotice = data?.phaseOutcome?.qualification;
  const qualificationKey = qualificationNotice?.method === "deadline" ? `${data?.week.id}/${qualificationNotice.at}` : "";
  useEffect(() => {
    if (!qualificationKey || announcedQualification.current === qualificationKey || round) return;
    announcedQualification.current = qualificationKey;
    open("overview");
  }, [qualificationKey, open, round]);

  useLayoutEffect(() => {
    const dialog = settingsDialog.current;
    if (!dialog) return;
    const close = () => { if (!dialog.open) closeModal("settings"); };
    dialog.addEventListener("close", close);
    return () => { dialog.removeEventListener("close", close); dialog.close(); };
  }, [settingsDialog, closeModal]);

  useLayoutEffect(() => {
    const dialog = settingsDialog.current;
    if (!dialog) return;
    if (modal === "settings" && !resultsDay && !dialog.open) dialog.showModal();
    else if ((modal !== "settings" || resultsDay) && dialog.open) dialog.close();
  }, [settingsDialog, modal, resultsDay]);

  useLayoutEffect(() => {
    const dialog = withdrawDialog.current;
    if (!dialog) return;
    if (modal === "withdraw" && !round && !resultsDay) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) dialog.close();
  }, [modal, round, resultsDay]);

  const cachedResultId = lastResult?.id;
  useEffect(() => {
    if (!resultId || resultId === cachedResultId || round || !connected || storedResult?.result) return;
    let active = true;
    void getTournamentAttempt(resultId).then((attempt) => {
      if (active) setLastResult(attempt);
    }, (failure) => { if (active) setNotice(failure.message); });
    return () => { active = false; };
  }, [resultId, cachedResultId, round, connected, storedResult]);

  const setActive = useCallback((next: TournamentRound) => {
    const previous = roundRef.current;
    if (previous?.id === next.id && previous.version > next.version || closingId.current === next.id) return;
    roundRef.current = next;
    setRound(next);
  }, []);

  const { start: startLocal, advance: advanceLocal, togglePause: toggleLocalPause, active: localActive, localId, cancelQualifiedRound } = useLocalTournamentRound(setActive, (attempt) => {
    roundRef.current = null;
    setRound(null);
    setLastResult(attempt);
    open("result", attempt.id);
  }, setNotice);

  useEffect(() => {
    if (!android) return;
    let active = true;
    const load = () => void readLocalAttempts(account.id).then((rows) => { if (active) setSavedAttempts(rows); }).catch(() => {});
    load();
    const unwatch = watchTournamentStorage(load);
    return () => { active = false; unwatch(); };
  }, [account.id, android]);

  useEffect(() => {
    if (!android) return;
    const timer = window.setInterval(() => setTimeSample(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [android]);

  const resumed = useRef<string>(null);
  useEffect(() => {
    if (!localEnabled) return;
    const current = savedAttempts.find(({ startedAt, proof, submitted }) => startedAt !== undefined && !proof && !submitted);
    if (current && qualificationKey && current.signed.permit.tournamentId === data?.week.id &&
        current.signed.permit.phase === data?.phaseOutcome?.phase) {
      void cancelQualifiedRound(current).then(() => {
        if (roundRef.current?.id !== current.id) return;
        roundRef.current = null;
        setRound(null);
      });
      return;
    }
    if (roundRef.current) return;
    if (!current || resumed.current === current.id) return;
    resumed.current = current.id;
    void startLocal(current).catch((failure) => setNotice(failure.message));
  }, [localEnabled, startLocal, savedAttempts, qualificationKey, data?.phaseOutcome?.phase, data?.week.id, cancelQualifiedRound]);

  useEffect(() => {
    let active = true;
    function receive(event: RoundEvent) {
      if (localActive.current) return;
      if ("view" in event) {
        setActive(event);
      } else if (roundRef.current?.id === event.id) {
        void getTournamentAttempt(event.id).then((attempt) => {
          if (!active || attempt.status === "active" || roundRef.current?.id !== attempt.id) return;
          closingId.current = attempt.id;
          roundRef.current = null;
          setRound(null);
          setLastResult(attempt);
          open("result", attempt.id);
          refresh();
        }, (failure) => { if (active) setNotice(failure.message); });
      }
    }
    socket.on("tournament:round", receive);
    if (connected) socket.timeout(6_000).emit("tournament:watch", (failure: Error | null, snapshot?: TournamentRound) => {
      if (!active || failure) return;
      if (snapshot) setActive(snapshot);
      else if (roundRef.current && !localActive.current) receive({ id: roundRef.current.id, status: "closed" });
    });
    return () => { active = false; socket.off("tournament:round", receive); };
  }, [connected, refresh, setActive, open, localActive]);

  useEffect(() => {
    if (round) for (const listener of listeners.current) listener(authority, roundPacket(1, round.version, round.view));
  }, [round]);

  useEffect(() => {
    onAudioMode(audioMode);
    return () => onAudioMode(null);
  }, [audioMode, onAudioMode]);

  useLayoutEffect(() => {
    if (cachedResult?.status !== "normal") return;
    onScoresVisible({ matchId: `tournoi:${cachedResult.id}`, number: cachedResult.number });
    return () => onScoresVisible(null);
  }, [cachedResult, onScoresVisible]);

  useEffect(() => {
    if (!cachedResult?.result || heard.current === cachedResult.id ||
      (!cachedResult.result.won && !cachedResult.result.announcedDutch)) return;
    heard.current = cachedResult.id;
    if (cachedResult.result.won) vibrate(38);
    return playCue(cachedResult.result.won ? "round-win" : "dutch-loss");
  }, [cachedResult, playCue, vibrate]);

  const send = useCallback((_target: string, message: unknown) => {
    const attempt = roundRef.current;
    if (!attempt || !message || typeof message !== "object" || !("type" in message) ||
      !["memorize", "memorization-ready", "turn-action"].includes(String(message.type))) return false;
    if (localActive.current) return advanceLocal(message as Command);
    if (!socket.connected) return false;
    socket.emit("tournament:action", { id: attempt.id, command: message });
    return true;
  }, [localActive, advanceLocal]);
  const subscribe = useCallback((listener: Listener) => {
    listeners.current.add(listener);
    const snapshot = roundRef.current;
    if (snapshot) listener(authority, roundPacket(1, snapshot.version, snapshot.view));
    return () => { listeners.current.delete(listener); };
  }, []);

  async function run(action: () => Promise<unknown>, onFailure = setNotice) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setNotice("");
    try { await action(); refresh(); }
    catch (failure) { onFailure(failure instanceof Error ? failure.message : "Le tournoi est indisponible."); refresh(); }
    finally { inFlight.current = false; setPending(false); }
  }

  function launch() {
    void run(async () => {
      if (!localMode) return setActive(await startTournamentRound());
      let permit = localNext || undefined;
      if (!permit && connected) {
        await prepareLocalTournament(account.id);
        permit = (await readLocalAttempts(account.id)).find(({ signed, result }) => !result &&
          signed.permit.tournamentId === data?.week.id && signed.permit.phase === data.week.phase && signed.permit.number === data.next?.number);
      }
      if (!permit) throw new Error("Connecte-toi pour autoriser cette manche.");
      await startLocal(permit);
    });
  }

  function mark(events: TournamentEvent[]) {
    if (events.length) void seeTournamentEvents(events).then(refresh, (failure) => setNotice(failure.message));
  }

  function confirmWithdrawal() {
    const week = withdrawalWeek.current ?? data?.week;
    if (!week) return;
    setWithdrawFailure("");
    void run(async () => {
      await withdrawTournament(week.id, week.phase);
      setWithdrawnWeek(week.id);
      closeModal("withdraw");
    }, setWithdrawFailure);
  }

  if (round) {
    const isLocal = localId === round.id;
    return <>
      {notice && <p className="tournament-game-error" role="alert">{notice}</p>}
      <RoundScreen gameUiVersion={round.gameUiVersion} key={round.id} hubId={round.id} gameNumber={1} hostId={authority} playerId={account.id}
        deadline={0} members={round.members} roundRating={undefined}
        botDifficulty={data?.week.rules.difficultyEngine ?? data?.week.rules.difficulty} botDifficultyLabel={data?.week.rules.difficultyLabel}
        gameFinished={false} hostRound={null} peers={{ hostConnected: connected || isLocal, connectedPeers: [authority], relayedPeers: [], send, subscribe }}
        updateHostRound={ignoreHostUpdate} onRestart={ignoreHostUpdate} onLeave={() => navigate("/tournoi")}
        restarting={false} playSound={playSound} playCue={playCue} vibrate={vibrate} connected={connected || isLocal} clockVersion={round.view.clockVersion}
        pause={!isLocal && (!connected || round.pausedAt !== null) ? { reason: "local" }
          : round.manualPausedAt != null ? { reason: "manual", startedAt: round.manualPausedAt } : null}
        onTogglePause={() => {
          if (isLocal) return toggleLocalPause();
          void run(async () => {
            const accepted = await socket.timeout(6000).emitWithAck("tournament:pause", {
              id: round.id, paused: round.manualPausedAt == null,
            });
            if (!accepted) throw new Error("Impossible de modifier la pause.");
          });
        }} practice
        tournamentLabel={`${round.phase === 1 ? "Demies" : phaseNames[round.phase]} · Manche ${round.number}/${data?.rescue?.phase === round.phase
          ? data.week.rules.minimum : data?.week.rules.maximum ?? 20}`}
        settings={<button type="button" className="settings-trigger" aria-label="Options" aria-haspopup="dialog"
          onClick={() => settingsDialog.current?.showModal()}><Settings size={21} aria-hidden="true" /></button>}
        tournamentAbandon={<button className="table-settings tournament-abandon" type="button" disabled={pending}
          onClick={() => {
            if (!window.confirm("Abandonner cette manche ? La tentative sera comptabilisée à zéro.")) return;
            if (isLocal) advanceLocal(null, "abandoned");
            else void run(() => abandonTournamentRound(round.id));
          }}>
          Abandonner
        </button>} />
    </>;
  }

  const withdrawn = data?.player.status === "withdrawn" || !!data && withdrawnWeek === data.week.id;
  const personal = data && (withdrawn || ["eliminated", "unranked", "not-qualified"].includes(data.player.status));
  const finished = data && (resultsDay || data.week.status === "finished") ? data.history.find(({ id }) => id === data.week.id) : undefined;
  const qualification = data?.week.status === "open" && data.week.phase < 2 ? data.week.rules.qualifications[data.week.phase] : undefined;
  const rescue = data?.rescue;
  const maximum = data && (rescue ? data.week.rules.minimum : data.week.rules.maximum);
  const canPlay = (localMode ? mayStartLocal : connected) && !pending && !withdrawn && !resultsDay && !!data?.next;
  const backLabel = view === "overview" ? "Retour à l’accueil" : detail && view === "history"
    ? "Retour à l’historique" : detail && view === "rounds" ? "Retour aux manches" : "Retour à la vue du tournoi";
  return <main className="archive-screen tournament-page" data-theme={theme}>
    <header className="tournament-heading">
      <button type="button" className="tournament-icon-button" aria-label={backLabel}
        onClick={back}><ArrowLeft size={20} aria-hidden="true" /></button>
      <h1>{result ? `Manche ${result.number}` : data?.week.name ?? "Tournoi hebdomadaire"}</h1>
      {noticesEnabled && data && !resultsDay && view === "overview" && !result && <button type="button" className="tournament-icon-button tournament-notices"
        aria-label={`Notifications${data.events.length ? ` (${data.events.length})` : ""}`} onClick={() => open("notices")}>
        <Bell size={17} aria-hidden="true" />
        {data.events.length > 0 && <span className="tournament-notification-count" aria-hidden="true">{data.events.length}</span>}
      </button>}
      {!resultsDay && <button type="button" className="settings-trigger" aria-label="Paramètres du jeu" aria-haspopup="dialog"
        onClick={() => openModal("settings")}><Settings size={21} aria-hidden="true" /></button>}
    </header>
    {(notice || error) && <p className="tournament-error" role="status">{notice || error}</p>}
    {!data && <section className="tournament-panel"><p>{!connected && android ? "Connecte-toi pour récupérer les informations du tournoi." :
      unavailable ? "Aucun tournoi disponible." : "Chargement du tournoi…"}</p></section>}
    {data && view === "result" && !result && !notice && <section className="tournament-panel"><p>Chargement du résultat…</p></section>}
    {data && view !== "result" && <div className="tournament-body" key={view}>
      {view === "overview" && <>
        {finished ? <TournamentFinal entry={finished} accountId={account.id} navigate={navigate} /> : <div className="tournament-overview-grid">
          <section className="tournament-panel tournament-overview">
            {data.phaseOutcome && <TournamentPhaseOutcome outcome={data.phaseOutcome} />}
            <TournamentPhases week={data.week} player={data.player} rescue={rescue} />
            {rescue && <div className="tournament-rescue">
              <div className="tournament-phase-heading">
                <h2>{phaseNames[rescue.phase]} · Repêchage</h2>
                <span className="tournament-deadline"><Timer size={15} aria-hidden="true" />
                  <TournamentCountdown until={rescue.deadline} now={connected ? data.now : logicalNow} /></span>
              </div>
              <p>{rescue.qualified}/{rescue.quota} qualifiés · {rescue.quota - rescue.qualified} place{rescue.quota - rescue.qualified !== 1 && "s"} disponible{rescue.quota - rescue.qualified !== 1 && "s"}</p>
              <p>Manches obligatoires jouées · {data.player.count}/{data.week.rules.minimum}</p>
              <p>Manches obligatoires restantes · {Math.max(0, data.week.rules.minimum - data.player.count)}</p>
              <small>Le classement officiel est figé. Les qualifications par repêchage sont hors classement.</small>
            </div>}
            {!rescue && <>
              <dl className="tournament-metrics">
                <div><dt>Rang</dt><dd><TournamentRank rank={data.player.rank} /></dd></div>
                <div><dt>{data.player.eligible ? "Moyenne" : "Moyenne provisoire"}</dt><dd>{points(data.player.average)}</dd></div>
                <div><dt>Victoires</dt><dd>{data.player.wins}</dd></div>
              </dl>
              <TournamentProgress count={data.player.count} minimum={data.week.rules.minimum} maximum={data.week.rules.maximum} />
            </>}
            {!personal && localMode && connected && !localNext && data.next?.number === 1 &&
              <button type="button" className="tournament-prepare" disabled={pending}
                onClick={() => void run(() => prepareLocalTournament(account.id))}>Autoriser le jeu hors ligne</button>}
            {!personal && data.next && !connected && !canPlay && <small>{localMode
              ? "Connecte-toi pour autoriser la prochaine manche." : data.week.offlinePilot
                ? "Cette manche nécessite une connexion Internet." : "Les manches de ce tournoi sont uniquement accessibles en ligne."}</small>}
            {!data.next && data.player.count < data.week.rules.maximum && !personal && data.week.status === "open" &&
              <p>{data.active ? "Manche en cours" : tournamentStatus[data.player.status]}</p>}
            {!rescue && <div className="tournament-phase-heading">
              {!personal && data.next && data.player.improveAbove !== null &&
                <small>Score à dépasser · <strong>{points(data.player.improveAbove)} pts</strong></small>}
              {data.week.status === "open" && !withdrawn ? <span className="tournament-deadline"><Timer size={15} aria-hidden="true" />
                <TournamentCountdown until={data.week.dates[(data.week.globalPhase ?? data.week.phase) + 1]} now={connected ? data.now : logicalNow} /></span>
                : (withdrawn || !data.phaseOutcome) && <strong>{withdrawn ? "Désisté" : tournamentStatus[data.player.status]}</strong>}
            </div>}
          </section>
          {(!personal || data.ranking.length > 0) && <div className="tournament-ranking-column">
            {!connected && <small className="tournament-cached-note">Classement enregistré le {new Date(data.now).toLocaleString("fr-FR", { timeZone: "Europe/Paris" })}</small>}
            <TournamentStandings players={data.ranking} accountId={account.id}
              qualification={data.rankingFrozen ? undefined : qualification} final={data.rankingFrozen} />
          </div>}
        </div>}
        {data.closedRankings?.map(({ phase, rows }) => <details className="tournament-panel tournament-past-ranking" key={phase}>
          <summary>{phaseNames[phase]} · classement définitif</summary>
          <TournamentStandings players={rows} accountId={account.id} final />
        </details>)}
      </>}
      {view === "rounds" && <TournamentRounds data={data} detail={detail} onToggle={toggleDetail} />}
      {view === "rules" && <Rules week={data.week} />}
      {view === "history" && <TournamentHistory data={data} accountId={account.id} navigate={navigate} detail={detail} onToggle={toggleDetail} />}
      {noticesEnabled && view === "notices" && <section className="tournament-panel">
        <h2>Notifications</h2>
        {data.events.length ? <><ul>{data.events.map((event) => <li key={`${event.tournamentId}/${event.key}`}>
          {event.payload.rnGain ? tournamentRnNotice(event.payload.rnGain) : noticeLabels[event.kind]}
          {event.payload.phase !== undefined && ` · ${phaseNames[event.payload.phase]}`}
          {event.kind === "rescue-open" && event.payload.deadline && <> · <TournamentCountdown until={event.payload.deadline} now={data.now} /></>}</li>)}</ul>
          <button type="button" disabled={!connected} onClick={() => mark(data.events)}>Marquer comme lues</button></>
          : <p>Aucune nouvelle notification.</p>}
      </section>}
    </div>}
    {data?.next && !personal && !finished && !resultsDay && view === "overview" &&
      <button type="button" className="tournament-next tournament-primary" disabled={!canPlay}
        aria-label={`Lancer la manche suivante, n°${data.next.number}/${maximum} · ${data.next.bots} bot${data.next.bots > 1 ? "s" : ""}`} onClick={launch}>
        <span>Lancer la manche suivante,</span><strong>n°{data.next.number}/{maximum}</strong> ·
        <span className="tournament-bots"><Bot size={15} aria-hidden="true" />{data.next.bots}</span>
      </button>}
    {data && view === "overview" && !personal && !finished && !resultsDay && data.week.status === "open" &&
      data.player.count === data.week.rules.maximum &&
      <div className="tournament-complete">{data.player.count}/{data.week.rules.maximum} manches jouées</div>}
    {data && !resultsDay && view !== "result" && <nav className="tournament-actions" aria-label="Détails du tournoi">
      {data.player.registered && !personal && <button type="button" aria-label="Mes manches" aria-current={view === "rounds" ? "page" : undefined}
        onClick={() => open("rounds")}><List size={15} aria-hidden="true" /> Manches</button>}
      {!personal && <button type="button" aria-label="Règlement" aria-current={view === "rules" ? "page" : undefined}
        onClick={() => open("rules")}><ScrollText size={15} aria-hidden="true" /> Règles</button>}
      <button type="button" aria-current={view === "history" ? "page" : undefined} onClick={() => open("history")}>
        <History size={15} aria-hidden="true" /> Historique</button>
      {view === "overview" && data.player.canWithdraw && connected && !withdrawn && <button type="button" className="tournament-danger"
        aria-haspopup="dialog" disabled={pending} onClick={() => {
          withdrawalWeek.current = data.week;
          setWithdrawFailure("");
          openModal("withdraw");
        }}>Se désister</button>}
    </nav>}
    {data && result && <TournamentRoundResults playerId={account.id} attempt={result} data={data} onBack={back} onNext={launch} verification={storedResult?.submitted}
      canPlay={canPlay && data.week.id === result.tournamentId && data.week.phase === result.phase} />}
    <dialog ref={withdrawDialog} className="hub-management tournament-withdraw-dialog" aria-labelledby={withdrawTitle}
      onClose={() => { if (!withdrawDialog.current?.open) closeModal("withdraw"); }}
      onClick={(event) => {
        if (event.target !== event.currentTarget || pending) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) {
          event.currentTarget.close();
        }
      }}>
      <InterruptConfirmation titleId={withdrawTitle} heading="Se désister du tournoi ?" confirmLabel="Se désister"
        icon={<TriangleAlert size={20} aria-hidden="true" />} pending={pending} error={withdrawFailure}
        description="Vous ne pourrez plus poursuivre ce tournoi hebdomadaire. Le désistement est définitif."
        onCancel={() => withdrawDialog.current?.close()} onConfirm={confirmWithdrawal} />
    </dialog>
  </main>;
}
