import { useContext, useEffect, useState } from "react";
import { Check, ChevronRight, LockKeyhole, Play, Trophy, X } from "lucide-react";
import { phaseNames, type TournamentData, type TournamentSnapshot } from "../network/tournamentApi";
import PlayerAvatar from "./PlayerAvatar";
import { medalNames, points, TournamentMedalContext, tournamentStatus } from "./tournamentPresentation";
import "./Tournament.css";

export function TournamentMedal({ accountId }: { accountId?: string }) {
  const medals = useContext(TournamentMedalContext);
  const place = accountId ? medals[accountId] : undefined;
  return place ? <span className="tournament-medal" data-place={place} role="img"
    aria-label={`Médaille de tournoi ${medalNames[place - 1].toLowerCase()}`} title={`Médaille de tournoi · ${medalNames[place - 1]}`}>
    <Trophy aria-hidden="true" size={11} />
  </span> : null;
}

export function TournamentCountdown({ until, now, opening = false }: { until: number | null; now: number; opening?: boolean }) {
  const [sample, setSample] = useState(() => ({ now, local: Date.now() }));
  const [stamp, setStamp] = useState(Date.now);
  if (sample.now !== now) setSample({ now, local: stamp });
  useEffect(() => {
    if (until == null) return;
    const timer = window.setInterval(() => setStamp(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [until]);
  if (until == null) return <span>Clôture à annoncer</span>;
  const minutes = Math.max(0, Math.ceil((until - sample.now - Math.max(0, stamp - sample.local)) / 60_000));
  const hours = Math.floor(minutes / 60);
  if (opening) {
    const remainingMinutes = minutes % 60;
    return <time dateTime={`PT${hours}H${remainingMinutes}M`}>{hours} h {String(remainingMinutes).padStart(2, "0")} min</time>;
  }
  if (!minutes) return <span>Clôture en cours</span>;
  return <span>{hours >= 24 ? `${Math.floor(hours / 24)} j ${hours % 24} h` : hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`}</span>;
}

export function TournamentPhases({ week, player, rescue }: Pick<TournamentData, "week" | "player" | "rescue">) {
  const phase = rescue?.phase ?? week.globalPhase ?? week.phase;
  const eliminated = player.registered && ["eliminated", "unranked"].includes(player.status);
  return <ol className="tournament-phases" aria-label="Phases du tournoi">
    {["Quarts", "Demies", "Finale"].map((name, index) => {
      const state = eliminated && player.phase === index ? "eliminated" : week.status === "cancelled" ? index === 0 ? "cancelled" : "locked"
        : index < phase || week.status === "finished" ? "done" : index === phase ? "active" : "locked";
      const Icon = state === "done" ? Check : state === "active" ? Play : state === "cancelled" || state === "eliminated" ? X : LockKeyhole;
      return <li key={name} data-phase-state={state} aria-current={state === "active" ? "step" : undefined}>
        <strong>{name}</strong>
        <Icon size={13} aria-hidden="true" />
        <span className="sr-only">{state === "done" ? "Terminée" : state === "active" ? "En cours" : state === "eliminated" ? "Éliminé" : state === "cancelled" ? "Annulée" : "Verrouillée"}</span>
      </li>;
    })}
  </ol>;
}

export function TournamentProgress({ count, minimum, maximum }: { count: number; minimum: number; maximum: number }) {
  const optional = maximum - minimum;
  return <div className="tournament-progress">
    <div className="tournament-progress-label">
      <strong>{count}/{maximum} manches</strong>
      <small>{minimum} obligatoire{minimum !== 1 && "s"}{optional > 0 && ` · ${optional} facultative${optional === 1 ? "" : "s"}`}</small>
    </div>
    <div className="tournament-progress-segments" role="progressbar" aria-label="Manches comptabilisées"
      aria-valuenow={Math.min(count, maximum)} aria-valuemax={maximum} style={{ gridTemplateColumns: `repeat(${maximum}, minmax(0, 1fr))` }}>
      {Array.from({ length: maximum }, (_, index) => <span key={index} data-extra={index >= minimum || undefined}
        data-first-extra={index === minimum || undefined} data-counted={index < count || undefined} />)}
    </div>
  </div>;
}

function NextTournament({ startsAt, now, announcement = false }: { startsAt: number; now: number; announcement?: boolean }) {
  return <small className="tournament-next-countdown">{announcement ? "Début dans" : "Prochain tournoi dans"}{" "}
    <TournamentCountdown until={startsAt} now={now} opening />
  </small>;
}

export function TournamentHomeTile({ snapshot, pending, asGuest, offline, onOpen }: {
  snapshot?: TournamentSnapshot; pending?: boolean; asGuest: boolean; offline?: boolean; onOpen: () => void;
}) {
  const data = snapshot?.week ? snapshot : undefined;
  const nextStartsAt = snapshot?.nextStartsAt;
  if (!offline && snapshot && nextStartsAt !== undefined && !data?.week.resultsDay) {
    return <aside className="tournament-home-tile tournament-home-announcement" aria-label="Tournoi hebdomadaire">
      <Trophy size={20} aria-hidden="true" />
      <span><strong>Tournoi hebdomadaire</strong><NextTournament startsAt={nextStartsAt} now={snapshot.now} announcement /></span>
    </aside>;
  }
  if (pending && !offline) return <aside className="tournament-home-tile tournament-home-announcement" aria-label="Tournoi hebdomadaire">
    <Trophy size={20} aria-hidden="true" /><strong>Tournoi hebdomadaire</strong>
  </aside>;
  if (asGuest) return <button className="tournament-home-tile" type="button" onClick={onOpen}>
    <Trophy size={20} aria-hidden="true" />
    <span><strong>Tournoi hebdomadaire</strong><small>{offline ? "Hors ligne" : "Connecte-toi pour participer"}</small></span><ChevronRight size={17} aria-hidden="true" />
  </button>;
  if (!data) return <button className="tournament-home-tile" type="button" onClick={onOpen}><Trophy size={20} aria-hidden="true" />
    <strong>Tournoi hebdomadaire</strong><ChevronRight size={17} aria-hidden="true" /></button>;
  const { player, week, now } = data;
  if (week.resultsDay) {
    const winner = data.history.find(({ id }) => id === week.id)?.podium[0];
    const outcome = winner ? `Vainqueur : ${winner.name}` : "Aucun vainqueur cette semaine";
    return <button className="tournament-home-tile tournament-home-winner" type="button" onClick={onOpen}
      data-winner={!!winner} aria-label="Ouvrir les résultats définitifs du tournoi" aria-description={outcome}>
      {winner ? <span className="tournament-winner-portrait">
        <PlayerAvatar id={winner.id} name={winner.name} accountId={winner.id} mini />
        <span className="tournament-winner-cup"><Trophy size={18} aria-hidden="true" /></span>
      </span>
        : <Trophy size={20} aria-hidden="true" />}
      <span><strong>{week.name}</strong><b>{winner
        ? <>Vainqueur : <span className="tournament-winner-name">{winner.name}</span></> : outcome}</b>
        {nextStartsAt !== undefined && <NextTournament startsAt={nextStartsAt} now={now} />}</span>
    </button>;
  }
  const personal = ["eliminated", "unranked", "withdrawn"].includes(player.status);
  const { minimum } = week.rules;
  const reached = player.count >= minimum;
  const played = `${player.count} manche${player.count !== 1 ? "s" : ""} jouée${player.count !== 1 ? "s" : ""}`;
  const provisional = !reached;
  const average = player.average;
  const rank = data.rescue ? null : reached ? player.rank : player.provisionalRank ??
    (average !== null && !personal ? 1 + data.ranking.filter((entry) =>
      !entry.withdrew && entry.average !== null && entry.average > average).length : null);
  const eligibleCount = data.eligibleCount ?? data.ranking.filter(({ count, withdrew }) => count >= minimum && !withdrew).length;
  const position = rank === null ? "" : `${rank}${rank === 1 ? "er" : "e"}`;
  const status = data.rescue ? "Repêchage" : personal || ["cancelled", "not-registered", "not-qualified", "rescued", "winner", "finished"].includes(player.status)
    ? tournamentStatus[player.status] : undefined;
  const description = [status, player.count > 0 && position && `${provisional ? "Rang provisoire" : "Rang"} ${position} / ${eligibleCount}`,
    played, reached && `${minimum} manches obligatoires comptabilisées`].filter(Boolean).join(" · ");
  return <button className="tournament-home-tile" type="button" onClick={onOpen} aria-label="Ouvrir le tournoi hebdomadaire"
    aria-description={description}>
    <Trophy size={20} aria-hidden="true" />
    <span><strong>{week.name}</strong><small>{phaseNames[player.phase]} {offline ? "· Hors ligne" : week.status === "open" && !personal &&
      <>· <TournamentCountdown until={data.rescue?.deadline ?? week.dates[week.phase + 1]} now={now} /></>}</small></span>
    {data.events.length ? <span className="tournament-notification-count" aria-label={`${data.events.length} notifications`}>{data.events.length}</span>
      : <ChevronRight size={17} aria-hidden="true" />}
    {!personal && <span className="tournament-home-phases">
      {phaseNames.map((phase, index) => <span key={phase} data-current={week.status === "open" && week.phase === index}>{phase}</span>)}
    </span>}
    {(status || player.count > 0) && <span className="tournament-home-metrics">
      {status && <span className="tournament-home-status">{status}</span>}
      {player.count > 0 && rank !== null && <span className="tournament-home-rank" data-provisional={provisional || undefined}>
        <strong>{rank}<sup>{rank === 1 ? "er" : "e"}</sup></strong> <span>/ {eligibleCount}</span>
        {provisional && <small>Provisoire</small>}
      </span>}
      {player.average != null && <span className="tournament-home-average">{points(player.average)} pts</span>}
    </span>}
    {(!personal || player.count > 0) && <span className="tournament-home-meter" data-complete={reached || undefined}
      role="progressbar" aria-label="Manches obligatoires" aria-valuenow={Math.min(player.count, minimum)} aria-valuemax={minimum}
      aria-valuetext={played}>
      <span className="tournament-home-meter-fill" style={{ width: `${Math.min(100, player.count / minimum * 100)}%` }} />
      <span className="tournament-home-meter-label">{played}{reached && <Check size={14} aria-hidden="true" />}</span>
    </span>}
  </button>;
}
