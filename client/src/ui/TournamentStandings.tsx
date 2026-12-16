import { ArrowRight, CircleCheck, CircleX } from "lucide-react";
import { phaseNames, type Standing, type TournamentData } from "../network/tournamentApi";
import PlayerAvatar from "./PlayerAvatar";
import { TournamentMedal } from "./TournamentTiles";
import { points, tournamentRnLabel } from "./tournamentPresentation";

export function TournamentRank({ rank }: { rank: number | null | undefined }) {
  return rank == null ? "—" : <>{rank}<sup>{rank === 1 ? "er" : "e"}</sup></>;
}

export function TournamentStandings({ players, accountId, qualification, final = false }: {
  players: readonly Standing[];
  accountId: string;
  qualification?: number;
  final?: boolean;
}) {
  const label = final ? "Classement définitif" : "Classement";
  const sections = qualification === undefined ? [{ title: "", players }] : [
    { title: "Places qualificatives", players: players.filter(({ rank }) => rank !== null && rank <= qualification) },
    { title: "Sous le seuil de qualification", players: players.filter(({ rank }) => rank !== null && rank > qualification) },
    { title: "Moyennes provisoires", players: players.filter(({ rank, withdrew }) => rank === null && !withdrew) },
    { title: "Désistements", players: players.filter(({ rank, withdrew }) => rank === null && withdrew) },
  ];
  return <section className="tournament-panel tournament-standings">
    <div className="tournament-section-heading"><h2>{label}</h2>
      {qualification !== undefined && <small>{qualification} place{qualification > 1 && "s"} qualificative{qualification > 1 && "s"}</small>}
    </div>
    {!players.length ? <p>Aucun joueur classé pour cette phase.</p> : <div className="tournament-table-scroll">
      <table className="directory-ranking tournament-ranks" aria-label={label}>
        <colgroup><col className="directory-rank" /><col /><col className="tournament-average-column" />
          <col className="tournament-count-column" /><col className="tournament-count-column" /></colgroup>
        <thead><tr><th scope="col">Rang</th><th scope="col">Joueur</th><th scope="col">Moy.</th>
          <th scope="col"><abbr title="Manches comptabilisées">M.</abbr></th><th scope="col"><abbr title="Victoires">V.</abbr></th></tr></thead>
        {sections.filter(({ players: rows }) => rows.length).map(({ title, players: rows }) => <tbody key={title}>
          {title && <tr className="tournament-ranking-section"><th colSpan={5} scope="rowgroup">{title}</th></tr>}
          {rows.map((player) => <tr key={player.id} data-me={player.id === accountId || undefined}
            data-place={player.rank !== null && player.rank <= 3 ? player.rank : undefined}>
            <td><span className="directory-position">{player.horsClassement ? <abbr title="Hors classement">HC</abbr> : <TournamentRank rank={player.rank} />}</span></td>
            <th scope="row"><span className="tournament-player-name">
              <PlayerAvatar id={player.id} name={player.name} accountId={player.id} mini />
              <span className="tournament-pseudo" title={player.name}>{player.name}</span>
              {player.id === accountId && <span className="sr-only"> (toi)</span>}
              <TournamentMedal accountId={player.id} />
              {final && player.rnGain && <span className="tournament-rn-gain"
                title={player.rnGain.credited < player.rnGain.promised ? "Gain limité par le plafond de 100 RN" : undefined}>
                {tournamentRnLabel(player.rnGain)}
              </span>}
            </span>{player.qualified !== undefined && <small className="tournament-qualification-label">
              {player.qualified ? "Qualifié" : "Non qualifié"}</small>}</th>
            <td>{points(player.average)}{!player.horsClassement && !player.eligible && player.average !== null && <sup>*</sup>}</td>
            <td>{player.count}</td><td>{player.wins}</td>
          </tr>)}
        </tbody>)}
      </table>
    </div>}
    {players.some(({ eligible, average, horsClassement }) => !horsClassement && !eligible && average !== null) && <small>* Moyenne provisoire</small>}
  </section>;
}

export function TournamentPhaseOutcome({ outcome }: { outcome: NonNullable<TournamentData["phaseOutcome"]> }) {
  const qualified = outcome.nextPhase !== null;
  const Icon = qualified ? CircleCheck : CircleX;
  return <section className="tournament-panel tournament-phase-outcome" data-qualified={qualified} aria-label="Résultat de phase">
    <div className="tournament-transition"><span>{phaseNames[outcome.phase]} · classement définitif</span>
      <strong>{outcome.horsClassement ? "HC" : <TournamentRank rank={outcome.rank} />}{outcome.average !== null && ` · ${points(outcome.average)} pts`}</strong></div>
    <div className="tournament-transition"><strong><Icon size={16} aria-hidden="true" /> {qualified
      ? outcome.rescued && !outcome.horsClassement ? "Repêché" : "Qualifié" : outcome.horsClassement ? "Non qualifié" : "Éliminé"}</strong>
      {outcome.nextPhase !== null && <span><ArrowRight size={14} aria-hidden="true" /> {phaseNames[outcome.nextPhase]}</span>}</div>
  </section>;
}
