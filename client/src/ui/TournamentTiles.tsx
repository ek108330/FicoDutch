import { useContext, useEffect, useState } from "react";
import { ChevronRight, Trophy } from "lucide-react";
import { phaseNames, type TournamentData } from "../network/tournamentApi";
import { medalNames, points, TournamentMedalContext, tournamentPhaseDates, tournamentStatus } from "./tournamentPresentation";
import "./Tournament.css";

const shortDate = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "Europe/Paris" });

export function TournamentMedal({ accountId }: { accountId?: string }) {
  const medals = useContext(TournamentMedalContext);
  const place = accountId ? medals[accountId] : undefined;
  return place ? <span className="tournament-medal" data-place={place} role="img"
    aria-label={`Médaille de tournoi ${medalNames[place - 1].toLowerCase()}`} title={`Médaille de tournoi · ${medalNames[place - 1]}`}>
    <Trophy aria-hidden="true" size={11} />
  </span> : null;
}

export function TournamentCountdown({ until, now }: { until: number | null; now: number }) {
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
  if (!minutes) return <span>Clôture en cours</span>;
  return <span>{hours >= 24 ? `${Math.floor(hours / 24)} j ${hours % 24} h` : hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`}</span>;
}

export function TournamentPhases({ week }: { week: TournamentData["week"] }) {
  return <ol className="tournament-phases" aria-label="Phases du tournoi">
    {phaseNames.map((name, index) => {
      const state = index < week.phase || week.status === "finished" ? "done" : index === week.phase ? week.status === "cancelled" ? "cancelled" : "active" : "locked";
      return <li key={name} data-phase-state={state} aria-current={state === "active" ? "step" : undefined}>
        <strong>{name}</strong>
        <small>{state === "done" ? "Terminée" : state === "active" ? "En cours" : state === "cancelled" ? "Annulée" : "Verrouillée"}</small>
        <small>{tournamentPhaseDates(shortDate, week.dates[index], week.dates[index + 1])}</small>
      </li>;
    })}
  </ol>;
}

export function TournamentProgress({ count, minimum, maximum }: { count: number; minimum: number; maximum: number }) {
  return <div className="tournament-progress">
    <div role="img" aria-label={`${count} manche(s) comptabilisée(s) sur ${maximum}, minimum ${minimum}`}>
      <progress value={Math.min(count, minimum)} max={minimum} />
      {minimum < maximum && <progress value={Math.max(0, count - minimum)} max={maximum - minimum} />}
    </div>
    <small>{minimum} obligatoires</small>
    {minimum < maximum && <small>{maximum - minimum} complémentaires</small>}
  </div>;
}

export function TournamentHomeTile({ data, onOpen }: { data: TournamentData | undefined; onOpen: () => void }) {
  if (!data) return <button className="tournament-home-tile" type="button" onClick={onOpen}><Trophy size={20} aria-hidden="true" />
    <strong>Tournoi hebdomadaire</strong><ChevronRight size={17} aria-hidden="true" /></button>;
  const { player, week, now } = data;
  const personal = ["eliminated", "unranked", "withdrawn"].includes(player.status);
  return <button className="tournament-home-tile" type="button" onClick={onOpen} aria-label="Ouvrir le tournoi hebdomadaire">
    <Trophy size={20} aria-hidden="true" />
    <span><strong>{week.name}</strong><small>{phaseNames[player.phase]} {week.status === "open" && !personal &&
      <>· <TournamentCountdown until={week.dates[week.phase + 1]} now={now} /></>}</small></span>
    {data.events.length ? <span className="tournament-notification-count" aria-label={`${data.events.length} notifications`}>{data.events.length}</span>
      : <ChevronRight size={17} aria-hidden="true" />}
    {!personal && <span className="tournament-home-phases">
      {phaseNames.map((phase, index) => <span key={phase} data-current={week.status === "open" && week.phase === index}>{phase}</span>)}
    </span>}
    <span className="tournament-home-metrics">
      <span>{tournamentStatus[player.status]} · {player.count}/{week.rules.maximum} manches</span>
      {player.average != null && <span>{player.rank !== null && <>{player.rank}<sup>e</sup> · </>}{points(player.average)} pts</span>}
    </span>
    {!personal && <span className="tournament-home-meter" aria-hidden="true" style={{
      background: `linear-gradient(90deg, var(--tournament-gold) ${Math.min(100, player.count / week.rules.maximum * 100)}%, #10342a 0)`,
    }} />}
  </button>;
}
