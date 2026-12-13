import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ArrowLeft, Bell, Bot, History, List, ScrollText, Settings, Timer, TriangleAlert } from "lucide-react";
import type { Account } from "../../../shared/statistics";
import type { RewardRound } from "../../../shared/rewardTypes";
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

type Props = {
  account: Account; connected: boolean; data?: TournamentData; unavailable: boolean; error?: string;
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
  "phase-closed": "Phase clôturée", finished: "Tournoi terminé", cancelled: "Tournoi annulé", badge: "Récompense débloquée", medal: "Médaille obtenue",
};

function Rules({ week }: { week: TournamentData["week"] }) {
  const rules = week.rules;
  const variants = Object.entries(rules.variants).filter(([, active]) => active).map(([key]) => VARIANT_LABELS[key as keyof typeof VARIANT_LABELS]);
  return <section className="tournament-panel tournament-rules">
    <h2>Règlement · version {rules.version}</h2>
    <p>{week.manual ? "L’ouverture de chaque phase de test est annoncée manuellement." :
      "Les phases commencent à 00 h 00, heure de Paris. La date de fin est exclusive."}</p>
    <ul>{phaseNames.map((name, phase) => <li key={name}>{name} · {tournamentPhaseDates(tournamentDate, week.dates[phase], week.dates[phase + 1])}</li>)}
      {week.weeklyV3 && <li>Dimanche · Résultats définitifs</li>}</ul>
    <p>{rules.minimum} manches minimum, {rules.maximum} maximum par phase. Les {rules.minimum} meilleurs scores comptent. Les quarts exigent {rules.minimumPlayers} joueurs ayant atteint le minimum. Jusqu’à {rules.qualifications[0]} joueurs se qualifient en demie, puis {rules.qualifications[1]} en finale.</p>
    <p><BotDifficultyBadge difficulty={rules.difficultyEngine ?? rules.difficulty}
      label={rules.difficultyLabel ?? botDifficultyLabel(rules.difficulty, true)} /> · {variants.length ? variants.join(" · ") : "Règles standard, sans variante"}. Le nombre de bots varie selon le numéro de manche et suit le même programme pour tous.</p>
    <p>Points de position = {rules.positionMaximum} × (nombre de joueurs − position) ÷ (nombre de joueurs − 1). Les positions encore à égalité partagent leurs points moyens.</p>
    <p>Bonus {rules.bonuses.map(({ key, value }) => `${tournamentBonusLabels[key]} +${value}`).join(" · ")}. Perfect-0 utilise le score des cartes avant la pénalité Dutch.</p>
    <p>Départage par moyenne, victoires retenues, manches normales, moyenne globale, phase précédente, total de victoires, scores retenus dans l’ordre décroissant, abandons et déconnexions, puis tirage serveur enregistré.</p>
    <p>Abandon, déconnexion définitive et fermeture de phase consomment une tentative à zéro. Un incident serveur confirmé libère la tentative. Le repêchage est déclenché par un désistement dans les {rules.rescueHours} premières heures, avant la première manche du qualifié.</p>
    {week.weeklyV3 && <p>Le désistement est possible pendant les {rules.rescueHours} premières heures de la phase. La finale peut se terminer plus tôt quand chaque finaliste encore en lice a joué toutes ses manches obligatoires et facultatives.</p>}
    {week.progressionV4 && <p>Les manches jouées comptent immédiatement pour les récompenses de tournoi, y compris les abandons et les déconnexions définitives. Les qualifications, podiums et victoires comptent à leur validation officielle.</p>}
    {week.progressionV4 && <p>À la clôture du tournoi, le classement attribue 3 RN à la première place, 2 RN à la deuxième et 1 RN à la troisième, dans la limite de 100 RN par joueur.</p>}
  </section>;
}

export default function TournamentScreen({ account, connected, data, unavailable, error, navigate, refresh, playSound, playCue, vibrate, onAudioMode, onScoresVisible, settingsDialog }: Props) {
  const theme = usePersonalTheme();
  const { view: storedView, detail, modal, open, toggleDetail, openModal, closeModal, back } = useTournamentNavigation(navigate);
  const [round, setRound] = useState<TournamentRound | null>(null);
  const [lastResult, setLastResult] = useState<TournamentAttempt | null>(null);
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
  const resultsDay = !!data?.week.resultsDay;
  const view = resultsDay ? "overview" : storedView;
  const resultId = view === "result" ? detail : undefined;
  const result = !round && resultId && lastResult?.id === resultId ? lastResult : null;
  const audioMode = round ? "game" : result ? "score" : null;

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
    if (!resultId || resultId === cachedResultId || round) return;
    let active = true;
    void getTournamentAttempt(resultId).then((attempt) => {
      if (active) setLastResult(attempt);
    }, (failure) => { if (active) setNotice(failure.message); });
    return () => { active = false; };
  }, [resultId, cachedResultId, round]);

  const setActive = useCallback((next: TournamentRound) => {
    const previous = roundRef.current;
    if (previous?.id === next.id && previous.version > next.version || closingId.current === next.id) return;
    roundRef.current = next;
    setRound(next);
  }, []);

  useEffect(() => {
    let active = true;
    function receive(event: RoundEvent) {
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
      else if (roundRef.current) receive({ id: roundRef.current.id, status: "closed" });
    });
    return () => { active = false; socket.off("tournament:round", receive); };
  }, [connected, refresh, setActive, open]);

  useEffect(() => {
    if (round) for (const listener of listeners.current) listener(authority, roundPacket(1, round.version, round.view));
  }, [round]);

  useEffect(() => {
    onAudioMode(audioMode);
    return () => onAudioMode(null);
  }, [audioMode, onAudioMode]);

  useLayoutEffect(() => {
    if (result?.status !== "normal") return;
    onScoresVisible({ matchId: `tournoi:${result.id}`, number: result.number });
    return () => onScoresVisible(null);
  }, [result, onScoresVisible]);

  useEffect(() => {
    if (!result?.result || heard.current === result.id ||
      (!result.result.won && !result.result.announcedDutch)) return;
    heard.current = result.id;
    if (result.result.won) vibrate(38);
    return playCue(result.result.won ? "round-win" : "dutch-loss");
  }, [result, playCue, vibrate]);

  const send = useCallback((_target: string, message: unknown) => {
    const attempt = roundRef.current;
    if (!socket.connected || !attempt || !message || typeof message !== "object" || !("type" in message) ||
      !["memorize", "memorization-ready", "turn-action"].includes(String(message.type))) return false;
    socket.emit("tournament:action", { id: attempt.id, command: message });
    return true;
  }, []);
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
    void run(async () => setActive(await startTournamentRound()));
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
    return <>
      {notice && <p className="tournament-game-error" role="alert">{notice}</p>}
      <RoundScreen key={round.id} hubId={round.id} gameNumber={1} hostId={authority} playerId={account.id}
        deadline={0} members={round.members} roundRating={undefined}
        botDifficulty={data?.week.rules.difficultyEngine ?? data?.week.rules.difficulty} botDifficultyLabel={data?.week.rules.difficultyLabel}
        gameFinished={false} hostRound={null} peers={{ hostConnected: connected, connectedPeers: [authority], relayedPeers: [], send, subscribe }}
        updateHostRound={ignoreHostUpdate} onRestart={ignoreHostUpdate} onLeave={() => navigate("/tournoi")}
        restarting={false} playSound={playSound} playCue={playCue} vibrate={vibrate} connected={connected} clockVersion={round.view.clockVersion}
        pause={!connected || round.pausedAt !== null ? { reason: "local" } : null} practice
        tournamentLabel={`${round.phase === 1 ? "Demies" : phaseNames[round.phase]} · Manche ${round.number}/${data?.week.rules.maximum ?? 20}`}
        settings={<button className="table-settings tournament-abandon" type="button" disabled={pending}
          onClick={() => { if (window.confirm("Abandonner cette manche ? La tentative sera comptabilisée à zéro.")) void run(() => abandonTournamentRound(round.id)); }}>
          Abandonner
        </button>} />
    </>;
  }

  const withdrawn = data?.player.status === "withdrawn" || !!data && withdrawnWeek === data.week.id;
  const personal = data && (withdrawn || ["eliminated", "unranked", "not-qualified"].includes(data.player.status));
  const finished = data && (resultsDay || data.week.status === "finished") ? data.history.find(({ id }) => id === data.week.id) : undefined;
  const qualification = data?.week.status === "open" && data.week.phase < 2 ? data.week.rules.qualifications[data.week.phase] : undefined;
  const canPlay = connected && !pending && !withdrawn && !resultsDay && !!data?.next;
  const backLabel = view === "overview" ? "Retour à l’accueil" : detail && view === "history"
    ? "Retour à l’historique" : detail && view === "rounds" ? "Retour aux manches" : "Retour à la vue du tournoi";
  return <main className="archive-screen tournament-page" data-theme={theme}>
    <header className="tournament-heading">
      <button type="button" className="tournament-icon-button" aria-label={backLabel}
        onClick={back}><ArrowLeft size={20} aria-hidden="true" /></button>
      <h1>{result ? `Résultat de la manche ${result.number}` : data?.week.name ?? "Tournoi hebdomadaire"}</h1>
      {data && !resultsDay && view === "overview" && !result && <button type="button" className="tournament-icon-button tournament-notices"
        aria-label={`Notifications${data.events.length ? ` (${data.events.length})` : ""}`} onClick={() => open("notices")}>
        <Bell size={17} aria-hidden="true" />
        {data.events.length > 0 && <span className="tournament-notification-count" aria-hidden="true">{data.events.length}</span>}
      </button>}
      {!resultsDay && <button type="button" className="settings-trigger" aria-label="Paramètres du jeu" aria-haspopup="dialog"
        onClick={() => openModal("settings")}><Settings size={21} aria-hidden="true" /></button>}
    </header>
    {(notice || error) && <p className="tournament-error" role="status">{notice || error}</p>}
    {!data && <section className="tournament-panel"><p>{unavailable ? "Aucun tournoi disponible." : "Chargement du tournoi…"}</p></section>}
    {data && view === "result" && !result && !notice && <section className="tournament-panel"><p>Chargement du résultat…</p></section>}
    {data && view !== "result" && <div className="tournament-body" key={view}>
      {view === "overview" && <>
        {finished ? <TournamentFinal entry={finished} accountId={account.id} navigate={navigate} /> : <div className="tournament-overview-grid">
          <section className="tournament-panel tournament-overview">
            {data.phaseOutcome && <TournamentPhaseOutcome outcome={data.phaseOutcome} />}
            <div className="tournament-phase-heading">
              <h2>{data.week.status === "cancelled" ? "Quarts" : data.week.phase === 1 ? "Demies" : phaseNames[data.week.phase]}</h2>
              {data.week.status === "open" && !personal ? <span className="tournament-deadline"><Timer size={15} aria-hidden="true" />
                <TournamentCountdown until={data.week.dates[data.week.phase + 1]} now={data.now} /></span>
                : (withdrawn || !data.phaseOutcome) && <strong>{withdrawn ? "Désisté" : tournamentStatus[data.player.status]}</strong>}
            </div>
            {!personal && <TournamentPhases week={data.week} />}
            <dl className="tournament-metrics">
              <div><dt>Rang</dt><dd><TournamentRank rank={data.player.rank} /></dd></div>
              <div><dt>{data.player.eligible ? "Moyenne" : "Moyenne provisoire"}</dt><dd>{points(data.player.average)}</dd></div>
              <div><dt>Victoires</dt><dd>{data.player.wins}</dd></div>
            </dl>
            <TournamentProgress count={data.player.count} minimum={data.week.rules.minimum} maximum={data.week.rules.maximum} />
            {data.next && !personal && <div className="tournament-next">
              <strong>Manche {data.next.number}</strong>
              <span><Bot size={16} aria-hidden="true" /> {data.next.bots} bot{data.next.bots !== 1 ? "s" : ""}</span>
              <button type="button" className="tournament-primary" disabled={!canPlay}
                aria-label={`Jouer la manche ${data.next.number}`} onClick={launch}>Jouer</button>
            </div>}
            {!data.next && !personal && data.week.status === "open" &&
              <p>{data.active ? "Manche en cours" : tournamentStatus[data.player.status]}</p>}
            {!personal && data.next && data.player.improveAbove !== null &&
              <small>Score à dépasser · <strong>{points(data.player.improveAbove)} pts</strong></small>}
          </section>
          {!personal && <TournamentStandings players={data.ranking} accountId={account.id} qualification={qualification} />}
        </div>}
      </>}
      {view === "rounds" && <TournamentRounds data={data} detail={detail} onToggle={toggleDetail} />}
      {view === "rules" && <Rules week={data.week} />}
      {view === "history" && <TournamentHistory data={data} accountId={account.id} navigate={navigate} detail={detail} onToggle={toggleDetail} />}
      {view === "notices" && <section className="tournament-panel">
        <h2>Notifications</h2>
        {data.events.length ? <><ul>{data.events.map((event) => <li key={`${event.tournamentId}/${event.key}`}>
          {event.payload.rnGain ? tournamentRnNotice(event.payload.rnGain) : noticeLabels[event.kind]}
          {event.payload.phase !== undefined && ` · ${phaseNames[event.payload.phase]}`}</li>)}</ul>
          <button type="button" onClick={() => mark(data.events)}>Marquer comme lues</button></>
          : <p>Aucune nouvelle notification.</p>}
      </section>}
    </div>}
    {data && !resultsDay && view !== "result" && <nav className="tournament-actions" aria-label="Détails du tournoi">
      {data.player.registered && !personal && <button type="button" aria-label="Mes manches" aria-current={view === "rounds" ? "page" : undefined}
        onClick={() => open("rounds")}><List size={15} aria-hidden="true" /> Manches</button>}
      {!personal && <button type="button" aria-label="Règlement" aria-current={view === "rules" ? "page" : undefined}
        onClick={() => open("rules")}><ScrollText size={15} aria-hidden="true" /> Règles</button>}
      <button type="button" aria-current={view === "history" ? "page" : undefined} onClick={() => open("history")}>
        <History size={15} aria-hidden="true" /> Historique</button>
      {view === "overview" && data.player.canWithdraw && !withdrawn && <button type="button" className="tournament-danger"
        aria-haspopup="dialog" disabled={pending} onClick={() => {
          withdrawalWeek.current = data.week;
          setWithdrawFailure("");
          openModal("withdraw");
        }}>Se désister</button>}
    </nav>}
    {data && result && <TournamentRoundResults attempt={result} data={data} onBack={back} onNext={launch}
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
