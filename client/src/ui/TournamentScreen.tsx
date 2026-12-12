import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Crown, Trophy } from "lucide-react";
import type { Account } from "../../../shared/statistics";
import hubOptions from "../../../shared/hubOptions.json";
import { VARIANT_LABELS } from "../game/variants";
import { roundPacket } from "../game/roundViewSync";
import { socket } from "../network/socket";
import {
  abandonTournamentRound, getTournamentAttempt, phaseNames, point, seeTournamentEvents, startTournamentRound, withdrawTournament,
  type TournamentAttempt, type TournamentData, type TournamentEvent, type TournamentRound,
} from "../network/tournamentApi";
import { usePersonalTheme } from "../config/personalTheme";
import PlayerAvatar from "./PlayerAvatar";
import RoundScreen from "./RoundScreen";
import { RoundRewards } from "./RewardBadge";
import { TournamentCountdown, TournamentMedal, TournamentPhases, TournamentProgress } from "./TournamentTiles";
import { points, tournamentDate, tournamentPhaseDates, tournamentStatus } from "./tournamentPresentation";
import TournamentRewards from "./TournamentRewards";
import type { PlayAudioCue, PlayGameSound } from "./useGameAudio";
import type { PlayHaptic } from "./useGameHaptics";

type Props = {
  account: Account; connected: boolean; data?: TournamentData; unavailable: boolean; error?: string;
  navigate: (path: string) => void; refresh: () => void; playSound: PlayGameSound; playCue: PlayAudioCue; vibrate: PlayHaptic;
  onAudioMode: (mode: "game" | "score" | null) => void;
};
type View = "overview" | "rounds" | "rules" | "history" | "rewards" | "notices";
type Listener = (senderId: string, message: unknown) => void;
type RoundEvent = TournamentRound | { id: string; status: string };
const authority = "tournament-authority";
const ignoreHostUpdate = () => {};
const bonusLabels: Record<string, string> = { dutch: "Dutch réussi", perfect: "Perfect-0", domination: "Domination" };
const attemptLabels: Record<TournamentAttempt["status"], string> = {
  active: "En cours", normal: "Terminée", abandoned: "Abandon", disconnected: "Déconnexion définitive",
  closing: "Interrompue à la clôture", incident: "Incident serveur · Tentative restituée",
};
const noticeLabels: Record<string, string> = {
  open: "Tournoi ouvert", qualified: "Qualification", rescued: "Repêchage", eliminated: "Élimination",
  "phase-closed": "Phase clôturée", finished: "Tournoi terminé", cancelled: "Tournoi annulé", badge: "Récompense débloquée", medal: "Médaille obtenue",
};

function position(attempt: TournamentAttempt) {
  if (!attempt.result?.first) return "—";
  const { first, tied = 1 } = attempt.result;
  return tied > 1 ? `${first}–${first + tied - 1} ex æquo` : `${first}${first === 1 ? "re" : "e"} sur ${attempt.bots + 1}`;
}

function Standings({ players, accountId, qualification }: { players: TournamentData["ranking"]; accountId: string; qualification?: number }) {
  return <section className="tournament-panel">
    <div className="tournament-section-heading"><h2>Classement</h2>{qualification !== undefined && <small>{qualification} place{qualification > 1 && "s"} qualificative{qualification > 1 && "s"}</small>}</div>
    {!players.length ? <p>Aucun joueur classé pour cette phase.</p> : <table className="tournament-ranks">
      <thead><tr><th>Rang</th><th>Joueur</th><th>Moy.</th><th><abbr title="Manches comptabilisées">M.</abbr></th><th><abbr title="Victoires">V.</abbr></th></tr></thead>
      <tbody>{players.map((player) => <tr key={player.id} data-me={player.id === accountId}
        data-qualified={qualification !== undefined && player.rank !== null && player.rank <= qualification}>
        <td>{player.rank ?? "—"}</td><th scope="row"><span className="tournament-player-name">
          <PlayerAvatar id={player.id} name={player.name} style={player.avatarStyle} photoId={player.avatarPhotoId} mini />
          <span>{player.name}{player.id === accountId ? " (toi)" : ""}</span><TournamentMedal accountId={player.id} />
        </span></th><td>{points(player.average)}{!player.eligible && player.average !== null && <sup>*</sup>}</td>
        <td>{player.count}</td><td>{player.wins}</td>
      </tr>)}</tbody>
    </table>}
    {players.some(({ eligible, average }) => !eligible && average !== null) && <small>* Moyenne provisoire</small>}
  </section>;
}

function History({ data, accountId }: { data: TournamentData; accountId: string }) {
  const [selected, setSelected] = useState(data.history[0]?.id ?? "");
  const entry = data.history.find(({ id }) => id === selected);
  return <section className="tournament-panel">
    <h2>Historique</h2>
    {data.history.length ? <label className="tournament-select">Semaine <select value={selected} onChange={(event) => setSelected(event.target.value)}>
      {data.history.map(({ id, week, year }) => <option key={id} value={id}>Semaine {week} · {year}</option>)}
    </select></label> : <p>Aucun tournoi terminé.</p>}
    {entry && <>
      <p>{entry.name} · {tournamentDate.format(entry.start)} – {tournamentDate.format(entry.end)} · {entry.participants} participants</p>
      {entry.personal && <p>Ton résultat · {entry.personal.rank === null ? "Non classé" : `Rang ${entry.personal.rank}`} · {points(entry.personal.average)} pts</p>}
      {entry.status === "cancelled" ? <p>Tournoi annulé.</p> : !entry.podium.length ? <p>Tournoi terminé sans vainqueur.</p> : <>
        <h3>Podium final</h3>
        <div className="tournament-podium" aria-label="Podium final">
          {[2, 1, 3].map((place) => {
            const player = entry.podium.find(({ rank }) => rank === place);
            return player ? <div key={place} data-place={place}><strong>{place === 1 && <Crown size={16} aria-hidden="true" />} {place}</strong>
              <span>{player.name}</span><small>{points(player.average)} pts</small></div> : <span key={place} aria-hidden="true" />;
          })}
        </div>
        <Standings players={entry.finalists} accountId={accountId} />
      </>}
    </>}
    </section>;
}

function RoundList({ data, open }: { data: TournamentData; open: (attempt: TournamentAttempt) => void }) {
  return <section className="tournament-panel">
    <h2>Mes manches · {phaseNames[data.player.phase]}</h2>
    <ol className="tournament-round-list">
      {Array.from({ length: data.week.rules.maximum }, (_, index) => {
        const number = index + 1;
        const attempt = data.attempts.find((row) => row.number === number && row.status !== "incident");
        const incident = data.attempts.some((row) => row.number === number && row.status === "incident");
        return <li key={number}><strong>Manche {number}</strong>
          {attempt ? <><span>{attemptLabels[attempt.status]} · {attempt.bots} bot{attempt.bots !== 1 && "s"}</span>
            {attempt.result && <button type="button" onClick={() => open(attempt)}>{points(attempt.result.points / point)} pts · Détail</button>}
            {attempt.retained && <small>Retenue</small>}</>
            : <span>{data.next?.number === number ? `À jouer · ${data.next.bots} bot(s)` : "Non jouée"}</span>}
          {incident && <small>Incident serveur enregistré</small>}
        </li>;
      })}
    </ol>
  </section>;
}

function Rules({ week }: { week: TournamentData["week"] }) {
  const rules = week.rules;
  const variants = Object.entries(rules.variants).filter(([, active]) => active).map(([key]) => VARIANT_LABELS[key as keyof typeof VARIANT_LABELS]);
  return <section className="tournament-panel tournament-rules">
    <h2>Règlement · version {rules.version}</h2>
    <p>{week.manual ? "L’ouverture de chaque phase de test est annoncée manuellement." :
      "Les phases commencent à 00 h 00, heure de Paris. La date de fin est exclusive."}</p>
    <ul>{phaseNames.map((name, phase) => <li key={name}>{name} · {tournamentPhaseDates(tournamentDate, week.dates[phase], week.dates[phase + 1])}</li>)}</ul>
    <p>{rules.minimum} manches minimum, {rules.maximum} maximum par phase. Les {rules.minimum} meilleurs scores comptent. Les quarts exigent {rules.minimumPlayers} joueurs ayant atteint le minimum. Jusqu’à {rules.qualifications[0]} joueurs se qualifient en demie, puis {rules.qualifications[1]} en finale.</p>
    <p>{hubOptions.botDifficulty[rules.difficulty].label} · {variants.length ? variants.join(" · ") : "Règles standard, sans variante"}. Le nombre de bots varie selon le numéro de manche et suit le même programme pour tous.</p>
    <p>Points de position = {rules.positionMaximum} × (nombre de joueurs − position) ÷ (nombre de joueurs − 1). Les positions encore à égalité partagent leurs points moyens.</p>
    <p>Bonus {rules.bonuses.map(({ key, value }) => `${bonusLabels[key]} +${value}`).join(" · ")}. Perfect-0 utilise le score des cartes avant la pénalité Dutch.</p>
    <p>Départage par moyenne, victoires retenues, manches normales, moyenne globale, phase précédente, total de victoires, scores retenus dans l’ordre décroissant, abandons et déconnexions, puis tirage serveur enregistré.</p>
    <p>Abandon, déconnexion définitive et fermeture de phase consomment une tentative à zéro. Un incident serveur confirmé libère la tentative. Le repêchage est déclenché par un désistement dans les {rules.rescueHours} premières heures, avant la première manche du qualifié.</p>
    <p>Les récompenses classiques restent disponibles. Les badges du tournoi sont attribués à la clôture des phases et les médailles au dernier podium valide.</p>
  </section>;
}

function Results({ attempt, data, onBack, onNext, pending }: {
  attempt: TournamentAttempt; data: TournamentData; onBack: () => void; onNext: () => void; pending: boolean;
}) {
  const { result } = attempt;
  const currentlyRetained = data.attempts.find(({ id }) => id === attempt.id)?.retained ?? result?.retained;
  return <>
    {result?.rewards && result.rewards.length > 0 && <RoundRewards badges={result.rewards} />}
    <section className="tournament-panel tournament-result">
      <div className="tournament-section-heading"><h2>Résultat de la manche {attempt.number}</h2>
        <strong>{attempt.status === "normal" ? currentlyRetained ? "Retenue" : "Non retenue" : attemptLabels[attempt.status]}</strong></div>
      <small>{phaseNames[attempt.phase]} · {attempt.bots} bot{attempt.bots !== 1 && "s"}</small>
      <div className="tournament-result-grid">
        <div>
          <h3>{position(attempt)}</h3>
          {result?.positionPoints !== undefined && <p>Points de position <strong>{points(result.positionPoints / point)}</strong></p>}
          {result?.bonuses?.map(({ key, points: value }) => <p key={key}>{bonusLabels[key]} <strong>+{points(value / point)}</strong></p>)}
          <p>Total <strong>{points((result?.points ?? 0) / point)} pts</strong></p>
        </div>
        <div>
          <h3>{result?.provisional ? "Moyenne provisoire" : "Moyenne"}</h3>
          <p><strong>{points(result?.average ?? data.player.average)} pts</strong></p>
          {result?.gain !== undefined && result.gain !== null && <p>{result.gain > 0 ? `+${points(result.gain)} pt` : "Moyenne inchangée"}</p>}
          <p>Rang {result?.rank ?? data.player.rank ?? "—"} · {data.player.count}/{data.week.rules.maximum} manches</p>
        </div>
      </div>
      <div className="tournament-actions"><button type="button" onClick={onBack}>Retour au tournoi</button>
        <button type="button" className="tournament-primary" disabled={pending || !data.next} onClick={onNext}>Manche suivante</button></div>
    </section>
  </>;
}

export default function TournamentScreen({ account, connected, data, unavailable, error, navigate, refresh, playSound, playCue, vibrate, onAudioMode }: Props) {
  const theme = usePersonalTheme();
  const [view, setView] = useState<View>("overview");
  const [round, setRound] = useState<TournamentRound | null>(null);
  const [result, setResult] = useState<TournamentAttempt | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const roundRef = useRef<TournamentRound | null>(null);
  const closingId = useRef<string | null>(null);
  const listeners = useRef(new Set<Listener>());
  const heard = useRef<string | null>(null);
  const audioMode = round ? "game" : result ? "score" : null;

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
          setResult(attempt);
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
  }, [connected, refresh, setActive]);

  useEffect(() => {
    if (round) for (const listener of listeners.current) listener(authority, roundPacket(1, round.version, round.view));
  }, [round]);

  useEffect(() => {
    onAudioMode(audioMode);
    return () => onAudioMode(null);
  }, [audioMode, onAudioMode]);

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

  async function run(action: () => Promise<unknown>) {
    if (pending) return;
    setPending(true);
    setNotice("");
    try { await action(); refresh(); }
    catch (failure) { setNotice(failure instanceof Error ? failure.message : "Le tournoi est indisponible."); }
    finally { setPending(false); }
  }

  function launch() {
    void run(async () => { const next = await startTournamentRound(); setResult(null); setActive(next); });
  }

  function mark(events: TournamentEvent[]) {
    if (events.length) void seeTournamentEvents(events).then(refresh, (failure) => setNotice(failure.message));
  }

  if (round) {
    return <>
      {notice && <p className="tournament-game-error" role="alert">{notice}</p>}
      <RoundScreen key={round.id} hubId={round.id} gameNumber={1} hostId={authority} playerId={account.id}
        deadline={0} members={round.members} roundRating={undefined}
        gameFinished={false} hostRound={null} peers={{ hostConnected: connected, connectedPeers: [authority], relayedPeers: [], send, subscribe }}
        updateHostRound={ignoreHostUpdate} onRestart={ignoreHostUpdate} onLeave={() => navigate("/tournoi")}
        restarting={false} playSound={playSound} playCue={playCue} vibrate={vibrate} connected={connected} clockVersion={round.view.clockVersion}
        pause={!connected || round.pausedAt !== null ? { reason: "local" } : null} practice
        tournamentLabel={`Tournoi hebdomadaire · ${phaseNames[round.phase]} · Manche ${round.number}/${data?.week.rules.maximum ?? 20}`}
        settings={<button className="table-settings tournament-abandon" type="button" disabled={pending}
          onClick={() => { if (window.confirm("Abandonner cette manche ? La tentative sera comptabilisée à zéro.")) void run(() => abandonTournamentRound(round.id)); }}>
          Abandonner
        </button>} />
    </>;
  }

  const personal = data && ["eliminated", "unranked", "withdrawn", "not-qualified"].includes(data.player.status);
  return <main className="archive-screen tournament-page" data-theme={theme}>
    <header className="tournament-heading">
      <button type="button" className="tournament-back" aria-label={view === "overview" && !result ? "Retour à l’accueil" : "Retour au tournoi"}
        onClick={() => result || view !== "overview" ? (setResult(null), setView("overview")) : navigate("/")}><ArrowLeft size={20} aria-hidden="true" /></button>
      <div><h1>{data?.week.name ?? "Tournoi hebdomadaire"}</h1>
        {data && <small>{data.week.manual ? "Édition d’essai" : `Semaine ${data.week.week}`} · {tournamentPhaseDates(tournamentDate, data.week.dates[0], data.week.dates[3])}</small>}</div>
      {data && data.week.status === "open" && !personal && <strong><TournamentCountdown until={data.week.dates[data.week.phase + 1]} now={data.now} /></strong>}
    </header>
    {(notice || error) && <p className="tournament-error" role="status">{notice || error}</p>}
    {!data && <section className="tournament-panel"><p>{unavailable ? "Aucun tournoi disponible." : "Chargement du tournoi…"}</p></section>}
    {data && !result && <>
      {view === "overview" && <>
        {!personal && <TournamentPhases week={data.week} />}
        <div className="tournament-overview-grid">
          <section className="tournament-panel">
            <div className="tournament-section-heading"><h2>{personal ? phaseNames[data.player.phase] : "Ma progression"}</h2><strong>{tournamentStatus[data.player.status]}</strong></div>
            <dl className="tournament-metrics">
              <div><dt>Rang</dt><dd>{data.player.rank ?? "—"}</dd></div>
              <div><dt>{data.player.eligible ? "Moyenne" : "Moyenne provisoire"}</dt><dd>{points(data.player.average)}</dd></div>
              <div><dt>Victoires</dt><dd>{data.player.wins}</dd></div>
            </dl>
            <strong>{data.player.count}/{data.week.rules.maximum} manches</strong>
            <TournamentProgress count={data.player.count} minimum={data.week.rules.minimum} maximum={data.week.rules.maximum} />
          </section>
          {!personal && <section className="tournament-panel tournament-next">
            <div className="tournament-section-heading"><h2>Prochaine manche</h2>{data.next && <small>{data.next.number}/{data.week.rules.maximum}</small>}</div>
            {data.next && <p><strong>{data.next.bots} bot{data.next.bots !== 1 && "s"}</strong> · {hubOptions.botDifficulty[data.week.rules.difficulty].label}</p>}
            {data.next && <small>{Object.entries(data.week.rules.variants).filter(([, active]) => active)
              .map(([key]) => VARIANT_LABELS[key as keyof typeof VARIANT_LABELS]).join(" · ") || "Règles standard · Sans variante"}</small>}
            {data.next && data.player.improveAbove !== null && <p>Score à dépasser · <strong>{points(data.player.improveAbove)} pts</strong></p>}
            <button type="button" className="tournament-primary" disabled={!data.next || !connected || pending} onClick={launch}>
              {data.next ? `Lancer la manche ${data.next.number}` : data.active ? "Manche en cours" : "Lancer une manche"}
            </button>
          </section>}
        </div>
        {!personal && <Standings players={data.ranking} accountId={account.id} qualification={data.week.status === "open" && data.week.phase < 2
          ? data.week.rules.qualifications[data.week.phase] : undefined} />}
      </>}
      {view === "rounds" && <RoundList data={data} open={setResult} />}
      {view === "rules" && <Rules week={data.week} />}
      {view === "history" && <History data={data} accountId={account.id} />}
      {view === "rewards" && <TournamentRewards data={data} onSeen={mark} />}
      {view === "notices" && <section className="tournament-panel">
        <h2>Notifications</h2>
        {data.events.length ? <><ul>{data.events.map((event) => <li key={`${event.tournamentId}/${event.key}`}>
          {noticeLabels[event.kind]}{event.payload.phase !== undefined && ` · ${phaseNames[event.payload.phase]}`}</li>)}</ul>
          <button type="button" onClick={() => mark(data.events.filter(({ kind }) => kind !== "badge"))}>Marquer comme lues</button></>
          : <p>Aucune nouvelle notification.</p>}
      </section>}
      {view === "overview" && <nav className="tournament-actions" aria-label="Détails du tournoi">
        {data.player.registered && !personal && <button type="button" onClick={() => setView("rounds")}>Mes manches</button>}
        {!personal && <button type="button" onClick={() => setView("rules")}>Règlement</button>}
        <button type="button" onClick={() => setView("history")}>Historique</button>
        <button type="button" onClick={() => setView("rewards")}><Trophy size={15} aria-hidden="true" /> Récompenses</button>
        <button type="button" onClick={() => setView("notices")}>Notifications{data.events.length > 0 && ` (${data.events.length})`}</button>
        {data.player.canWithdraw && <button type="button" disabled={pending} className="tournament-danger" onClick={() => {
          if (window.confirm("Te désister de ce tournoi ? Le désistement est définitif.")) void run(withdrawTournament);
        }}>Se désister</button>}
      </nav>}
    </>}
    {data && result && <Results attempt={result} data={data} onBack={() => { setResult(null); setView("overview"); }} onNext={launch} pending={pending} />}
  </main>;
}
