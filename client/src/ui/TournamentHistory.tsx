import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { phaseNames, point, type TournamentAttempt, type TournamentData, type TournamentHistoryEntry } from "../network/tournamentApi";
import { PlayerPodium } from "./RatingPodium";
import { TournamentPosition, TournamentScore } from "./TournamentResults";
import { TournamentRank, TournamentStandings } from "./TournamentStandings";
import { points, tournamentAttemptLabels, tournamentDate, tournamentRnNotice } from "./tournamentPresentation";

const shortDate = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "Europe/Paris" });
const month = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric", timeZone: "Europe/Paris" });

type DetailProps = { detail?: string; onToggle: (id: string) => void };

export function TournamentRounds({ data, detail, onToggle }: { data: TournamentData } & DetailProps) {
  const attempts = data.attempts.toReversed();
  return <section className="tournament-panel tournament-rounds-panel">
    <div className="tournament-section-heading"><h2>Mes manches · {phaseNames[data.player.phase]}</h2>
      <small>{data.player.count}/{data.week.rules.maximum} comptabilisées</small></div>
    {!attempts.length ? <p>Aucune manche jouée pour cette phase.</p> : <div className="tournament-table-scroll">
      <table className="directory-ranking tournament-round-log" aria-label="Historique des manches">
        <colgroup><col style={{ width: "9%" }} /><col style={{ width: "12%" }} /><col style={{ width: "13%" }} />
          <col style={{ width: "17%" }} /><col style={{ width: "16%" }} /><col /></colgroup>
        <thead><tr><th scope="col">N°</th><th scope="col">Bots</th><th scope="col">Rang</th><th scope="col">Pts</th>
          <th scope="col">Top {data.week.rules.minimum}</th><th scope="col">Statut</th></tr></thead>
        {attempts.map((attempt) => {
          const { id, number, bots, status, result, retained } = attempt;
          const open = detail === id;
          return <tbody key={id}>
            <tr className="tournament-round-row" data-status={status}>
              <th scope="row"><button type="button" className="tournament-detail-trigger" aria-expanded={open}
                aria-label={`Détail de la manche ${number} · ${tournamentAttemptLabels[status]}`}
                onClick={() => onToggle(id)}>{number}</button></th>
              <td>{bots}</td><td><TournamentPosition attempt={attempt} /></td>
              <td>{result ? points(result.points / point) : "—"}</td>
              <td>{retained ? <span className="tournament-top-ten" aria-label={`Retenue dans le Top ${data.week.rules.minimum}`}><Check size={15} aria-hidden="true" /></span> : "—"}</td>
              <td>{tournamentAttemptLabels[status]}</td>
            </tr>
            {open && <tr className="tournament-round-expansion"><td colSpan={6}>
              <RoundDetail attempt={attempt} />
            </td></tr>}
          </tbody>;
        })}
      </table>
    </div>}
  </section>;
}

function RoundDetail({ attempt }: { attempt: TournamentAttempt }) {
  if (attempt.status === "incident") return <p>Incident serveur · Tentative restituée.</p>;
  if (!attempt.result) return <p>{tournamentAttemptLabels[attempt.status]}</p>;
  return <TournamentScore result={attempt.result} />;
}

export function TournamentFinal({ entry, accountId, navigate }: {
  entry: TournamentHistoryEntry;
  accountId: string;
  navigate: (path: string) => void;
}) {
  return <div className="tournament-final">
    <section className="tournament-panel">
      <div className="tournament-section-heading"><h2>{entry.manual ? "Édition d’essai" : `Semaine ${entry.week}`}</h2>
        <small>{entry.participants} participant{entry.participants !== 1 ? "s" : ""}</small></div>
      <p>{tournamentDate.format(entry.start)} – {tournamentDate.format(entry.end)}</p>
      {entry.personal && <p><strong>Ton résultat</strong> · {entry.personal.rank === null ? "Non classé" : <TournamentRank rank={entry.personal.rank} />}
        {entry.personal.eligible && entry.personal.average !== null && ` · ${points(entry.personal.average)} pts`}</p>}
      {entry.personal?.rnGain && <p className="tournament-rn-notice" role="status">{tournamentRnNotice(entry.personal.rnGain)}</p>}
      {entry.status === "cancelled" ? <p>Tournoi annulé.</p> : !entry.podium.length && <p>Tournoi terminé sans vainqueur.</p>}
    </section>
    {entry.podium.length > 0 && <section className="tournament-podium-section">
      <h2>Podium final</h2>
      <PlayerPodium players={entry.podium} navigate={navigate} label="Podium final"
        renderScore={({ average }) => <span className="tournament-podium-score">{points(average)} pts</span>} />
    </section>}
    {!!entry.finalists.length && <TournamentStandings final players={entry.finalists} accountId={accountId} />}
  </div>;
}

export function TournamentHistory({ data, accountId, navigate, detail, onToggle }: {
  data: TournamentData;
  accountId: string;
  navigate: (path: string) => void;
} & DetailProps) {
  const months = new Map<string, TournamentHistoryEntry[]>();
  for (const entry of data.history) {
    const label = month.format(entry.end);
    const entries = months.get(label);
    if (entries) entries.push(entry);
    else months.set(label, [entry]);
  }
  return <section className="tournament-log tournament-history">
    <h2>Historique des tournois</h2>
    {!data.history.length ? <p>Aucun tournoi terminé.</p> : [...months].map(([label, entries]) =>
      <section className="tournament-history-month" key={label} aria-label={label}>
        <h3>{label}</h3>
        <ul>{entries.map((entry) => {
          const open = detail === entry.id;
          const Icon = open ? ChevronDown : ChevronRight;
          return <li key={entry.id}>
            <button type="button" className="tournament-history-row" aria-expanded={open}
              onClick={() => onToggle(entry.id)}>
              <strong>{entry.manual ? "Édition d’essai" : `Semaine ${entry.week}`}</strong>
              <small>{shortDate.format(entry.start)} – {shortDate.format(entry.end)}</small>
              <span>{entry.status === "cancelled" ? "Annulé" : "Terminé"}</span>
              <span><TournamentRank rank={entry.personal?.rank} /></span><Icon size={15} aria-hidden="true" />
            </button>
            {open && <TournamentFinal entry={entry} accountId={accountId} navigate={navigate} />}
          </li>;
        })}</ul>
      </section>)}
  </section>;
}
