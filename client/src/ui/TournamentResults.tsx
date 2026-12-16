import { tournamentNotifications } from "../../../shared/tournamentNotifications";
import { ArrowDown, ArrowLeft, ArrowUp, Check, Crown, Flame, Sparkles } from "lucide-react";
import { point, type TournamentAttempt, type TournamentData } from "../network/tournamentApi";
import RatingChange from "./RatingChange";
import { RoundRewards } from "./RewardBadge";
import { ResultHands } from "./RoundResults";
import { TournamentRank } from "./TournamentStandings";
import { TournamentProgress } from "./TournamentTiles";
import { points, tournamentAttemptLabels, tournamentBonusLabels } from "./tournamentPresentation";

const bonusIcons = { dutch: Crown, perfect: Sparkles, domination: Flame };

export function TournamentScore({ result }: { result: NonNullable<TournamentAttempt["result"]> }) {
  return <div className="tournament-score-line">
    <strong>{points(result.points / point)} pts</strong>
    {result.positionPoints !== undefined && <div className="tournament-score-details" aria-label="Détail du calcul">
      <span title="Points de position"><span className="sr-only">Position </span>{points(result.positionPoints / point)}</span>
      {result.bonuses?.map(({ key, points: value }) => {
        const Icon = key === "dutch" && result.gameUiVersion === 2 ? undefined : bonusIcons[key as keyof typeof bonusIcons];
        const label = tournamentBonusLabels[key];
        return <span key={key} title={label}>{Icon && <Icon size={14} aria-hidden="true" />}
          <span className="sr-only">{label} </span>+{value / point}</span>;
      })}
    </div>}
  </div>;
}

export function TournamentPosition({ attempt }: { attempt: TournamentAttempt }) {
  const { first, tied = 1 } = attempt.result ?? {};
  if (first === undefined) return "—";
  return tied > 1 ? <span title="Ex æquo">{first}–{first + tied - 1}</span> : <TournamentRank rank={first} />;
}

export function TournamentRoundResults({ playerId, attempt, data, onBack, onNext, canPlay, verification }: {
  playerId: string;
  attempt: TournamentAttempt;
  data: TournamentData;
  onBack: () => void;
  onNext: () => void;
  canPlay: boolean;
  verification?: "official" | "late" | "invalid";
}) {
  const { result } = attempt;
  const retained = data.attempts.find(({ id, status }) => id === attempt.id && status === attempt.status)?.retained ?? result?.retained;
  const official = result?.provisional === false;
  const excluded = verification === "late" || verification === "invalid";
  const previousAverage = result?.previousAverage ?? (official && result.average != null && result.gain != null
    ? result.average - result.gain : null);
  const rankChange = result?.rank != null && result.previousRank != null ? result.previousRank - result.rank : 0;
  const count = result?.count ?? (attempt.status === "incident" ? attempt.number - 1 : attempt.number);
  const Direction = rankChange > 0 ? ArrowUp : ArrowDown;
  return <>
    <div className="tournament-body tournament-result-body">
      {tournamentNotifications && (!!result?.rewards?.length || result?.tournamentBadge) &&
        <RoundRewards badges={result.rewards ?? []} tournamentBadge={result.tournamentBadge} />}
      {result?.hands && <div className="tournament-panel tournament-standard-result"><ResultHands viewerId={result.gameUiVersion === 2 ? playerId : undefined} result={result.hands} showHeading /></div>}
      <section className="tournament-panel tournament-result">
        <div className="tournament-section-heading"><h2>{excluded ? "Score de la manche" : "Score du tournoi"}</h2>
          {excluded ? <small>{verification === "late" ? "Hors délai" : "Résultat non validé"}</small> : attempt.status === "normal" ? retained
            ? <strong className="tournament-top-ten"><Check size={15} aria-hidden="true" /> Top {data.week.rules.minimum}{result?.provisional ? " provisoire" : ""}</strong>
            : <small>Non retenue</small> : <small>{tournamentAttemptLabels[attempt.status]}</small>}
        </div>
        {result && <TournamentScore result={result} />}
        {result?.average != null && <div className="tournament-result-stat">
          <span>{official ? "Moyenne" : "Moyenne provisoire"}</span>
          <strong>{official && previousAverage !== null && `${points(previousAverage)} → `}{points(result.average)}
            {official && previousAverage !== null && <> (<RatingChange delta={result.average - previousAverage} />)</>}</strong>
        </div>}
        {result?.rank != null && <div className="tournament-result-stat">
          <span>Classement</span><strong><TournamentRank rank={result.rank} />
            {rankChange !== 0 && <span className="rn-change tournament-rank-delta" data-direction={rankChange > 0 ? "up" : "down"}
              aria-label={`${Math.abs(rankChange)} place(s) ${rankChange > 0 ? "gagnée(s)" : "perdue(s)"}`}>
              <Direction size={14} aria-hidden="true" /> {Math.abs(rankChange)}
            </span>}
          </strong>
        </div>}
        {!excluded && <TournamentProgress count={count} minimum={data.week.rules.minimum} maximum={data.week.rules.maximum} />}
      </section>
    </div>
    <footer className="tournament-result-actions">
      <button type="button" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" /> Retour au tournoi</button>
      <button type="button" className="tournament-primary" disabled={!canPlay} onClick={onNext}>Manche suivante</button>
    </footer>
  </>;
}
