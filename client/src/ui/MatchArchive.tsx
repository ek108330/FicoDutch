import { Fragment, useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ArrowLeft, ArrowLeftRight, Crosshair, Crown, Gift, ShieldX,
  Swords, Timer, TriangleAlert, Trophy } from "lucide-react";
import type { Award, AwardId, DirectoryPlayer, MatchPlayer, Profile, SavedMatch } from "../../../shared/statistics";
import { matchBotGroupLabel } from "../../../shared/botDifficulty";
import { matchPath, readMatch, readPlayers, readPodium, readProfile, readRecentMatches,
  readTableSummary, tableSummaryPath, type DirectorySort } from "../network/accountApi";
import PlayerAvatar from "./PlayerAvatar";
import AvatarReport from "./AvatarReport";
import { BotDifficultyBadge } from "./BotDifficultyBadge";
import Link, { ProfileLink } from "./ScreenLink";
import FriendProfileActions from "./FriendProfileActions";
import RatingBadge from "./RatingBadge";
import RatingPodium from "./RatingPodium";
import { serverNow } from "../network/serverClock";
import RatingChange from "./RatingChange";
import { describeCardFace, suits } from "./cardLabels";
import type { CardRank } from "../game/cards";
import { rankPlayers } from "../game/hands";
import type { OwnRewards } from "../network/useRewards";
import RewardsPanel from "./RewardsPanel";
import { TournamentMedal } from "./TournamentTiles";
import TournamentRewards from "./TournamentRewards";
import { tournamentRewardProgress } from "./rewardLabels";

type Navigate = (path: string) => void;
type TournamentRewardsProps = ComponentProps<typeof TournamentRewards>;
type RouteProps = { navigate: Navigate; backToTable?: boolean; leaveTable?: () => void; rankingPath?: string };
type Loader<T> = (signal: AbortSignal) => Promise<T>;
const date = new Intl.DateTimeFormat("fr", { dateStyle: "medium", timeStyle: "short" });
const dayDate = new Intl.DateTimeFormat("fr", { dateStyle: "short" });
const chartDate = new Intl.DateTimeFormat("fr", { day: "2-digit", month: "2-digit", timeZone: "UTC" });
const number = new Intl.NumberFormat("fr", { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat("fr", { style: "percent", maximumFractionDigits: 0 });
const weeklyRatingDelta = new Intl.NumberFormat("fr", { maximumFractionDigits: 0, signDisplay: "exceptZero" });
const seconds = new Intl.NumberFormat("fr", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const individual = [
  ["shuriken", "Le défausseur", Swords], ["luckyLuke", "Lucky Lucke", Timer], ["boulet", "Le boulet", TriangleAlert],
  ["cible", "Cible dans le dos", Crosshair], ["roisNoirs", "Mr. Roinoir", Crown],
  ["distributeur", "Le distributeur", Gift],
] as const;
const interactions = [
  ["victime", "Victime préférée", Crosshair], ["rivalite", "Rivalité principale", Swords],
  ["pire", "Pire échange", ArrowLeftRight], ["bourreau", "Bourreau des Dutch", ShieldX],
] as const;

function ArchiveFrame({ title, children, navigate, backToTable, leaveTable, rankingPath, className, compactHeader }: RouteProps & {
  title: string; children: ReactNode; className?: string; compactHeader?: boolean;
}) {
  const leaveButton = leaveTable && <button type="button" className="leave-table-button" onClick={leaveTable}>Quitter la table</button>;
  const backLabel = rankingPath ? "Retour au classement" :
    backToTable ? "Retour à la table" : compactHeader ? "Retour à l’accueil" : "Accueil";
  return <main className={className ? `archive-screen ${className}` : "archive-screen"}>
    <header className={compactHeader ? "archive-header archive-header-inline" : "archive-header"}>
      <nav className="archive-actions" aria-label="Navigation">
        <Link path={rankingPath ?? "/"} navigate={rankingPath ? () => window.history.back() : navigate}>
          <ArrowLeft size={17} aria-hidden="true" />
          {compactHeader ? <span className="sr-only">{backLabel}</span> : backLabel}
        </Link>
        {!compactHeader && leaveButton}
      </nav>
      <h1>{title}</h1>
      {compactHeader && leaveButton}
    </header>
    {children}
  </main>;
}

function Load<T>({ loader, children, reloadAt }: { loader: Loader<T>; children: (result: T) => ReactNode; reloadAt?: (result: T) => number }) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    loader(controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setError(undefined);
      setData(next);
    }, (caught: Error) => {
      if (!controller.signal.aborted) setError(caught.message);
    });
    return () => controller.abort();
  }, [attempt, loader]);
  useEffect(() => {
    if (!data || !reloadAt) return;
    const deadline = reloadAt(data);
    if (!Number.isFinite(deadline)) return;
    const timer = window.setTimeout(() => retry((number) => number + 1), Math.max(0, deadline - serverNow()) + 20);
    return () => window.clearTimeout(timer);
  }, [data, reloadAt]);
  if (error) return <div className="archive-card">
    <p role="alert">{error}</p>
    <button type="button" onClick={() => { setError(undefined); retry(attempt + 1); }}>Réessayer</button>
  </div>;
  return data !== undefined ? children(data) : <p role="status">Chargement…</p>;
}

function plural(value: number, one: string, many = one + "s") { return `${number.format(value)} ${value === 1 ? one : many}`; }
function awardValue(id: AwardId, { value, extra }: Award, shared = false) {
  switch (id) {
    case "luckyLuke": return `en ${seconds.format(value / 1_000)} s`;
    case "boulet": return `avec ${plural(value, "erreur")}${extra === undefined ? "" : ` pour ${plural(extra, "point")}`}`;
    case "cible": return `${shared ? "ont chacun subi" : "avec"} ${plural(value, "action")} de ${plural(extra ?? 0, "adversaire")}`;
    case "roisNoirs": return `avec ${plural(value, "roi noir", "rois noirs")}`;
    default: return `avec ${plural(value, "carte")}${extra === undefined ? "" : ` pour ${plural(extra, "point")}`}`;
  }
}

function exchangeCard(id: string) {
  if (id.startsWith("joker-")) return "un joker";
  const [suit, rank] = id.split("-") as [keyof typeof suits, CardRank];
  if (rank === "K" && (suit === "clubs" || suit === "spades")) return "un roi noir";
  const article = rank === "Q" ? "une" : "un";
  return `${article} ${describeCardFace({ rank }).toLocaleLowerCase("fr")}`;
}

function PlayerName({ player, navigate }: { player: MatchPlayer | undefined; navigate: Navigate }) {
  if (!player) return null;
  return player.accountId && !player.botAlias
    ? <ProfileLink accountId={player.accountId} navigate={navigate}>{player.name}</ProfileLink>
    : player.name;
}

function Interaction({ id, award, roster, navigate }: {
  id: AwardId; award: Award; roster: Map<string, MatchPlayer>; navigate: Navigate;
}) {
  const { value, exchange, players } = award;
  const names = players.map((key) => <PlayerName key={key} player={roster.get(key)} navigate={navigate} />);
  const [a, b] = names;
  switch (id) {
    case "victime": return <>{a} a ciblé {b} dans {plural(value, "échange")}.</>;
    case "rivalite": return <>{a} et {b} ont échangé {plural(value, "fois", "fois")}.</>;
    case "pire": return exchange
      ? <><PlayerName player={roster.get(exchange.opponentId)} navigate={navigate} />
        {" a donné "}{exchangeCard(exchange.received)} à {a} contre {exchangeCard(exchange.given)}.</>
      : <>{a} a pris {plural(value, "point")} de plus en un échange.</>;
    case "bourreau": return <>{names.map((name, index) =>
      <Fragment key={players[index]}>{index > 0 && " & "}{name}</Fragment>)}
      {names.length === 1 ? " a" : " ont"} fait échouer {plural(value, "Dutch", "Dutch")}.</>;
    default: return null;
  }
}

function MatchRanking({ match, navigate }: { match: SavedMatch; navigate: Navigate }) {
  const movements = new Map(match.ratingMovements?.map((entry) => [entry.accountId, entry]));
  const participants = match.players.map((player) => {
    const movement = player.accountId ? movements.get(player.accountId) : undefined;
    if (player.accountId) movements.delete(player.accountId);
    return { record: player, delta: movement?.delta };
  });
  const remainingMovements = [...movements.values()].sort((a, b) => b.delta - a.delta);
  if (!participants.length && !remainingMovements.length) return null;

  const hasParticipants = participants.length > 0;
  const showStats = hasParticipants && (participants.some(({ record }) => record.rank === undefined) || remainingMovements.length > 0);
  const title = showStats ? "Classement des participants" : hasParticipants ? "Classement officiel" : "Variations de l’indice RN";
  const cumulativeTable = showStats && (match.games ?? 1) > 1;
  const scores = participants.map((player) => ({
    ...player, totalScore: cumulativeTable ? player.record.scoreSum : player.record.total ?? player.record.scoreSum,
  }));
  const rows = [...rankPlayers(scores.filter(({ record }) => record.rounds > 0 || record.rank !== undefined)),
    ...scores.filter(({ record }) => !record.rounds && record.rank === undefined).map((player) => ({ player, rank: undefined }))];

  return <section className="archive-card archive-ranking" aria-labelledby="archive-ranking-title">
    <h2 id="archive-ranking-title">{title}</h2>
    {hasParticipants && !showStats && match.status === "interrupted" && <p>Dernière partie terminée</p>}
    <table aria-labelledby="archive-ranking-title">
      <thead><tr>
        {hasParticipants && <th scope="col">Rang</th>}
        <th scope="col">Joueur</th>
        <th scope="col" className="archive-ranking-rn">RN</th>
        {hasParticipants && <th scope="col">Total</th>}
      </tr></thead>
      <tbody>
        {rows.map(({ player: { record, delta, totalScore }, rank }) => <tr key={record.id}>
          <td>{rank ?? "—"}</td><th scope="row"><span className="archive-match-avatar">
            {record.accountId && !record.botAlias && <PlayerAvatar id={record.accountId} accountId={record.accountId} name={record.name} mini />}
            <PlayerName player={record} navigate={navigate} />
          </span></th>
          {!record.botAlias && <td className="archive-ranking-rn">{delta === undefined ? "—" : <RatingChange delta={delta} />}</td>}
          <td colSpan={record.botAlias ? 2 : undefined}>{totalScore}</td>
        </tr>)}
        {remainingMovements.map(({ accountId, name, delta }) => <tr key={`movement-${accountId}`}>
          {hasParticipants && <td>—</td>}
          <th scope="row"><span className="archive-match-avatar"><PlayerAvatar id={accountId} accountId={accountId} name={name} mini />
            <ProfileLink accountId={accountId} navigate={navigate}>{name}</ProfileLink></span></th>
          <td className="archive-ranking-rn"><RatingChange delta={delta} /></td>
          {hasParticipants && <td>—</td>}
        </tr>)}
      </tbody>
    </table>
  </section>;
}

function MatchContent({ match, navigate }: { match: SavedMatch; navigate: Navigate }) {
  const roster = new Map(match.players.map((player) => [player.id, player]));
  const awardedInteractions = interactions.filter(([id]) => match.awards[id]?.some(({ players }) => players.length));
  const rounds = match.totalRounds ?? match.rounds + Number(!!match.unfinished);
  if (match.includesUnranked && rounds === 0) return <>
    <p className="archive-note">Aucune manche classée à récapituler.</p>
    <button type="button" className="archive-home-button" onClick={() => navigate("/")}>
      <ArrowLeft size={17} aria-hidden="true" /> Revenir à l’accueil
    </button>
  </>;
  const activity = match.unfinished;
  const elapsed = Math.floor(Math.max(0, match.endedAt - match.startedAt) / 1_000);
  const duration = elapsed >= 60 ? `${Math.floor(elapsed / 60)} min ${elapsed % 60} s` : `${elapsed} s`;
  const awarded = individual.flatMap(([id, title, Icon]) => {
    const awards = match.awards[id];
    return awards?.length ? [{ id, title, Icon, awards }] : [];
  });
  return <>
    <div className="archive-meta" role="group" aria-label="Totaux">
      {!match.includesUnranked && <span>{duration}</span>}
      <span>{plural(match.playerCount ?? match.players.length, "joueur")}</span>
      <span>{plural(rounds, "manche")}</span>
      <span>{plural(match.games ?? 1, "partie")}</span>
    </div>
    {!!match.lastRoundBots?.length && <div className="archive-meta archive-bots" role="group" aria-label="Difficultés des bots">
      {match.lastRoundBots.map((group) => <BotDifficultyBadge key={group.engine} difficulty={group.engine}
        label={matchBotGroupLabel(group)} />)}
    </div>}
    {match.scopeIncomplete && <p className="archive-note">Certaines médailles et interactions des parties précédentes peuvent manquer dans ce bilan.</p>}
    {match.partial && <p className="archive-note">Bilan partiel établi avec les dernières données reçues. Certaines actions et valeurs peuvent manquer.</p>}
    {activity && !!(activity.reactions || activity.penalties || activity.exchanges || activity.gifts) &&
      <section className="archive-card" aria-label={`Activité de la manche ${activity.round} interrompue`}>
      <h2>Manche {activity.round} interrompue</h2>
      <p>{plural(activity.reactions, "réaction valide", "réactions valides")} · {plural(activity.penalties, "pénalité")} · {plural(activity.exchanges, "échange")} · {plural(activity.gifts, "carte donnée", "cartes données")} (Joker +)</p>
    </section>}
    <MatchRanking match={match} navigate={navigate} />
    {!!awarded.length && <section className="archive-card archive-individual" aria-labelledby="individual-title">
      <h2 id="individual-title">Médailles individuelles</h2>
      <ul className="archive-awards" role="list">{awarded.map(({ id, title, Icon, awards }) => (
        <li key={id}>
          <Icon size={16} aria-hidden="true" />
          <span><strong>{title}&nbsp;:</strong>{" "}
          {id === "roisNoirs" || id === "cible" ? <>
            <strong>{awards.map((award, index) => <Fragment key={award.players[0]}>
              {index > 0 && " & "}<PlayerName player={roster.get(award.players[0])} navigate={navigate} />
            </Fragment>)}</strong>{" "}{awardValue(id, awards[0], awards.length > 1)}.
          </> : awards.map((award, index) => <Fragment key={award.players[0]}>
            {index > 0 && " "}
            <strong><PlayerName player={roster.get(award.players[0])} navigate={navigate} /></strong>{" "}
            {awardValue(id, award)}.
          </Fragment>)}</span>
        </li>
      ))}</ul>
    </section>}
    {awardedInteractions.length > 0 && <section aria-labelledby="interaction-title">
      <h2 id="interaction-title">Interactions et rivalités</h2>
      <dl className="archive-interactions">
        {awardedInteractions.map(([id, title, Icon]) => {
          const awards = (match.awards[id] ?? []).filter(({ players }) => players.length);
          const entries = id === "bourreau" && awards.length > 1
            ? [{ ...awards[0], players: awards.flatMap(({ players }) => players) }]
            : awards;
          return <div className="archive-card" key={id}>
            <dt><Icon size={16} aria-hidden="true" />{title}</dt>
            {entries.map((award) => <dd key={award.players.join(":")}>
              <Interaction id={id} award={award} roster={roster} navigate={navigate} />
            </dd>)}
          </div>;
        })}
      </dl>
    </section>}
    {match.status === "interrupted" && <button type="button" className="archive-home-button" onClick={() => navigate("/")}>
      <ArrowLeft size={17} aria-hidden="true" /> Revenir à l’accueil
    </button>}
  </>;
}

export function MatchArchive({ id, tableSummary, ...props }: RouteProps & { id: string; tableSummary: boolean }) {
  const loader = useCallback((signal: AbortSignal) => (tableSummary ? readTableSummary : readMatch)(id, signal), [id, tableSummary]);
  return <ArchiveFrame title="Statistiques de la partie" compactHeader {...props}>
    <Load loader={loader}>{(match) => <MatchContent match={match} navigate={props.navigate} />}</Load>
  </ArchiveFrame>;
}
function ratingLevel(rating: number) {
  if (rating < 30) return "Débutant";
  if (rating < 60) return "Challenger";
  if (rating < 80) return "Expert";
  if (rating < 95) return "Maître";
  return "Légende";
}

function calendarDay(at: number) {
  const day = new Date(at);
  return Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) / 86_400_000;
}

function RatingHistory({ ratings, days, today }: Pick<Profile, "ratings"> & { days: number; today: number }) {
  const start = calendarDay(today) - days + 1;
  const daily = new Map<number, Profile["ratings"][number]>();
  for (const point of ratings) {
    const day = Math.max(0, calendarDay(point.date) - start);
    if (day < days) daily.set(day, point);
  }
  const points = [...daily];
  const last = points.at(-1);
  if (!last) return <p className="archive-muted">Aucune manche classée.</p>;

  const values = points.map(([, { rating }]) => rating);
  const best = Math.max(...values);
  const lowest = Math.min(...values);
  const floor = Math.max(0, Math.floor((lowest - 1) / 10) * 10);
  const ceiling = Math.min(100, Math.ceil((best + 1) / 10) * 10);
  const left = 40;
  const right = 308;
  const top = 12;
  const bottom = 116;
  const x = (day: number) => left + (right - left) * day / (days - 1);
  const y = (rating: number) => bottom - (bottom - top) * (rating - floor) / (ceiling - floor);
  const ticks = Array.from({ length: (ceiling - floor) / 10 + 1 }, (_, index) => floor + index * 10);
  const dayTicks = days === 7 ? [0, 1, 2, 3, 4, 5, 6] : [0, 6, 13, 20, 29];
  const line = points.map(([day, { rating }]) => `${x(day)},${y(rating)}`);
  if (last[0] < days - 1) line.push(`${right},${y(last[1].rating)}`);

  return <svg className="archive-rating-chart" viewBox="0 0 320 150" role="img"
    aria-label={`Évolution du RN sur ${days} jours`}>
    <desc>Du RN {number.format(values[0])} au RN {number.format(last[1].rating)}.</desc>
    <g className="rating-chart-grid">
      {ticks.map((rating) => <line key={rating} x1={left} y1={y(rating)} x2={right} y2={y(rating)} />)}
      <line x1={left} y1={top} x2={left} y2={bottom} />
    </g>
    <g className="rating-chart-labels">
      <text transform={`translate(11 ${(top + bottom) / 2}) rotate(-90)`} textAnchor="middle">Indice RN</text>
      {ticks.map((rating) => <text key={rating} x={left - 5} y={y(rating)} dominantBaseline="central" textAnchor="end">{rating}</text>)}
      {dayTicks.map((day) => <text key={day} x={x(day)} y={bottom + 12} textAnchor={day === days - 1 ? "end" : "middle"}>
        {chartDate.format((start + day) * 86_400_000)}
      </text>)}
      <text x={(left + right) / 2} y={145} textAnchor="middle">Date</text>
    </g>
    {line.length > 1 && <polyline className="rating-chart-line" points={line.join(" ")} />}
    {points.map(([day, entry]) => <circle className="rating-chart-point" key={day} cx={x(day)} cy={y(entry.rating)}
      r={day === last[0] ? 3 : 2}>
      <title>{`${number.format(entry.rating)} RN · ${date.format(entry.date)}`}</title>
    </circle>)}
  </svg>;
}

function outcomeRate(successes: number, total: number) {
  return total ? percent.format(successes / total) : "—";
}

function RivalResults({ wins, losses }: Pick<Profile["rivals"][number], "wins" | "losses">) {
  const victories = plural(wins, "victoire");
  const defeats = plural(losses, "défaite");
  return <div className="rival-results">
    <span className="rival-wins" role="img" aria-label={victories} title={victories}>
      <Trophy size={14} aria-hidden="true" />{number.format(wins)}
    </span>
    <span className="rival-losses" role="img" aria-label={defeats} title={defeats}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M20 13c0 5-3.5 7.5-7.7 8.9a1 1 0 0 1-.7 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2.1 0 4.7-1.2 6.4-2.8a1 1 0 0 1 1.2 0C14.3 3.8 16.9 5 19 5a1 1 0 0 1 1 1Z" />
        <path d="m13 6-4 6 5 1-3 5" />
      </svg>{number.format(losses)}
    </span>
  </div>;
}

function ProfileContent({ profile, navigate, personal, viewerId, rewards, tournamentRewards }: {
  profile: Profile; navigate: Navigate; personal?: boolean; viewerId?: string; rewards?: OwnRewards; tournamentRewards?: TournamentRewardsProps;
}) {
  const [ratingDays, setRatingDays] = useState<7 | 30>(7);
  const [today] = useState(Date.now);
  const record = profile.fastestReaction;
  const rating = Math.round(profile.rating);
  const roundWinRate = outcomeRate(profile.roundWins, profile.rounds);
  const totals = [
    { title: "Parties", played: profile.matches, wins: profile.victories, rate: outcomeRate(profile.victories, profile.finished),
      rateTitle: "Sur les parties terminées" },
    { title: "Manches", played: profile.rounds, wins: profile.roundWins, rate: roundWinRate },
    { title: "Dutch", played: profile.dutch, wins: profile.dutchWon, rate: outcomeRate(profile.dutchWon, profile.dutch) },
  ];
  const details: [string, string | number][] = [
    ["Score moyen par manche", profile.rounds ? number.format(profile.scoreSum / profile.rounds) : "—"],
    ["Réactions réussies", profile.reactions], ["Pénalités de réaction", profile.penalties], ["10 et Valets utilisés", profile.exchanges],
  ];
  const groups = [
    { title: "Rivaux réguliers", rivals: profile.rivals.filter(({ played }) => played >= 3).slice(0, 3) },
    { title: "Joueurs dominés", rivals: profile.rivals.filter(({ played, wins, losses }) => played >= 3 && wins > losses).slice(0, 3),
      rate: "wins" as const },
    { title: "Bêtes noires", rivals: profile.rivals.filter(({ played, wins, losses }) => played >= 3 && losses > wins).slice(0, 3),
      rate: "losses" as const },
  ];
  return <>
    <div className="profile-overview">
      <div className="profile-identity">
        {personal ? <Link path="/compte" navigate={navigate} className="account-identity-link" aria-label="Mon compte">
          <PlayerAvatar id={profile.id} name={profile.name} accountId={profile.id} />
        </Link> : <PlayerAvatar id={profile.id} name={profile.name} accountId={profile.id} />}
        <h2>{personal ? <Link path="/compte" navigate={navigate} className="account-identity-link">{profile.name}</Link>
          : profile.name}<TournamentMedal accountId={profile.id} /></h2>
      </div>
      <dl className="archive-card profile-headline" aria-label="Indicateurs du profil">
        <div><dt>Indice RN</dt><dd><RatingBadge rating={rating} ratingAt={profile.ratingAt} /><small>{ratingLevel(rating)}</small></dd></div>
        <div><dt>Manches gagnées</dt><dd>{roundWinRate}</dd></div>
      </dl>
    </div>
    {viewerId && viewerId !== profile.id && <AvatarReport key={profile.id} accountId={profile.id} />}
    <FriendProfileActions key={viewerId} id={viewerId && viewerId !== profile.id ? profile.id : undefined}>
    <div className="profile-stat-groups">
      {totals.map(({ title, played, wins, rate, rateTitle }) => <section key={title} className="archive-card profile-stat-group"
        aria-label={title}>
        <h2>{title} <strong>{number.format(played)}</strong></h2>
        <dl>
          <div className="profile-stat-count"><dt>{title === "Dutch" ? "Réussis" : "Gagnées"}</dt><dd>{number.format(wins)}</dd></div>
          <div className="profile-stat-count"><dt title={rateTitle}>{title === "Dutch" ? "Réussite" : "Victoires"}</dt><dd>{rate}</dd></div>
        </dl>
      </section>)}
    </div>
    <dl className="archive-card profile-numbers" aria-label="Scores détaillés">{details.map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      <div className="profile-reaction-record">
        <dt>Réaction la plus rapide</dt>
        <dd>{record ? <>
          <strong>{seconds.format(record.durationMs / 1_000)} s</strong>
          <small>{dayDate.format(record.date)}</small>
          {record.topPercent !== null && <small title="Classement des meilleurs temps par joueur, bots compris">
            Top {Math.max(1, Math.round(record.topPercent))} %
          </small>}
        </> : "—"}</dd>
      </div>
    </dl>
    <RewardsPanel key={profile.id} id={profile.id} own={rewards}>
      {tournamentRewards && <TournamentRewards {...tournamentRewards} />}
    </RewardsPanel>
    <section className="archive-card">
      <h2>Évolution de l’indice RN</h2>
      <fieldset className="rating-period" aria-label="Période du graphique RN">
        <label><input type="radio" name="rating-period" checked={ratingDays === 7} onChange={() => setRatingDays(7)} /> 1 semaine</label>
        <label><input type="radio" name="rating-period" checked={ratingDays === 30} onChange={() => setRatingDays(30)} /> 1 mois</label>
      </fieldset>
      <RatingHistory ratings={profile.ratings} days={ratingDays} today={today} />
    </section>
    {groups.map(({ title, rivals, rate }) => <section key={title} className="archive-card profile-rival-group" aria-label={title}>
      <h2>{title}</h2>
      {rivals.length ? <ul className="archive-list profile-rivals">{rivals.map((rival) => <li key={`${rival.id}/${rival.name}`} data-bot={rival.rating === null || undefined}>
        {rival.rating === null ? <span className="profile-rival-name">{rival.name}</span> : <>
          <ProfileLink accountId={rival.id} navigate={navigate}>{rival.name}</ProfileLink>
          <span className="profile-rival-rating"><RatingBadge className="table-rn" rating={rival.rating} ratingAt={rival.ratingAt} /></span>
        </>}
        <span>{plural(rival.played, "manche")}</span>
        <div className="rival-record">
          <RivalResults wins={rival.wins} losses={rival.losses} />
          {rate && <span className={`rival-rate rival-${rate}`}>
            {outcomeRate(rival[rate], rival.played)} de {rate === "wins" ? "victoires" : "défaites"}
          </span>}
        </div>
      </li>)}</ul> : <p className="archive-muted">Aucun résultat à afficher.</p>}
    </section>)}
    </FriendProfileActions>
  </>;
}
export function PublicProfile({ id, personal, viewerId, rewards, tournamentRewards, ...props }: RouteProps & {
  id: string; personal?: boolean; viewerId?: string; rewards?: OwnRewards; tournamentRewards?: TournamentRewardsProps;
}) {
  const [loader] = useState(() => (signal: AbortSignal) => readProfile(id, signal));
  return <ArchiveFrame title={personal ? "Mes stats" : "Profil public"} compactHeader {...props}>
    <Load loader={loader}>{(profile) => <ProfileContent profile={profile} navigate={props.navigate} personal={personal}
      viewerId={viewerId} rewards={rewards} tournamentRewards={tournamentRewards} />}</Load>
  </ArchiveFrame>;
}

export function RewardsScreen({ id, rewards, tournamentRewards, ...props }: RouteProps & {
  id: string; rewards: OwnRewards; tournamentRewards?: TournamentRewardsProps;
}) {
  return <ArchiveFrame title="Médailles" className="rewards-screen" compactHeader {...props}>
    <RewardsPanel id={id} own={rewards} standalone tournamentProgress={tournamentRewardProgress(tournamentRewards?.data)}>
      <TournamentRewards {...tournamentRewards} standalone />
    </RewardsPanel>
  </ArchiveFrame>;
}

export function RecentMatches(props: RouteProps) {
  const [pages, setPages] = useState<Array<string | null>>([null]);
  const cursor = pages.at(-1) ?? null;
  const loader = useCallback((signal: AbortSignal) => readRecentMatches(cursor, signal), [cursor]);
  return <ArchiveFrame title="Mes parties" {...props}>
    <Load key={cursor} loader={loader}>{({ matches, next }) =>
      <section className="archive-card">{matches.length ? <ul className="archive-list">{matches.map((entry) =>
        <li key={entry.id}><Link navigate={props.navigate}
          path={(entry.status === "interrupted" ? tableSummaryPath : matchPath)(entry.id)}>{date.format(entry.date)}</Link>
          <span>{entry.status === "finished" ? "Terminée" : "Interrompue"}</span></li>,
      )}</ul> : <p>Aucune partie enregistrée.</p>}
        {(pages.length > 1 || next) && <nav className="archive-actions" aria-label="Pages de l’historique">
          {pages.length > 1 && <button type="button" onClick={() => setPages(pages.slice(0, -1))}>Parties plus récentes</button>}
          {next && <button type="button" onClick={() => setPages([...pages, next])}>Parties plus anciennes</button>}
        </nav>}
      </section>
    }</Load>
  </ArchiveFrame>;
}

function nextRatingActivation({ players }: { players: { ratingAt?: number | null; position: number | null }[] }) {
  return players.reduce((deadline, player) => player.position == null && player.ratingAt != null
    ? Math.min(deadline, player.ratingAt) : deadline, Infinity);
}

type DirectoryHistory = { query: string; pages: string[]; sort: DirectorySort; scrollTop: number };

export function PlayersDirectory(props: RouteProps) {
  const [saved] = useState<DirectoryHistory | undefined>(() => window.history.state?.directory);
  const [query, setQuery] = useState(saved?.query ?? "");
  const [pages, setPages] = useState(saved?.pages ?? [""]);
  const [sort, setSort] = useState<DirectorySort>(saved?.sort ?? { column: "rating", direction: "desc" });
  const [podium, setPodium] = useState<DirectoryPlayer[]>();
  const cursor = pages.at(-1) ?? "";
  const requestKey = `${query}:${sort.column}:${sort.direction}:${cursor}`;
  const directoryCard = useRef<HTMLElement>(null);
  const scrollToRestore = useRef(saved?.scrollTop ?? 0);
  const attachDirectory = useCallback((element: HTMLElement | null) => {
    directoryCard.current = element;
    if (element && podium && scrollToRestore.current) {
      element.scrollTop = scrollToRestore.current;
      scrollToRestore.current = 0;
    }
  }, [podium]);
  const loader = useCallback(async (signal: AbortSignal) => ({
    ...await readPlayers(query, cursor, sort, signal), key: requestKey,
  }), [query, cursor, sort, requestKey]);
  useEffect(() => {
    const controller = new AbortController();
    void readPodium(controller.signal).then(setPodium, () => {
      if (!controller.signal.aborted) setPodium([]);
    });
    return () => controller.abort();
  }, []);

  function resetScroll() {
    scrollToRestore.current = 0;
    if (directoryCard.current) directoryCard.current.scrollTop = 0;
  }

  function viewProfile(path: string) {
    const directory: DirectoryHistory = { query, pages, sort, scrollTop: directoryCard.current?.scrollTop ?? scrollToRestore.current };
    window.history.replaceState({ ...window.history.state, directory }, "");
    props.navigate(path);
  }

  const columns = [
    ["position", "Rang", "Position au classement RN"], ["name", "Nom", "Pseudo du joueur"],
    ["rounds", "Manches", "Nombre de manches jouées"],
    ["wins", "Victoires", "Taux de victoire des manches"], ["rating", "RN", "Indice RN"],
    ["week", "7j", "Évolution du RN sur les sept derniers jours"],
  ] as const;
  return <ArchiveFrame title="Classement" className="directory-screen" compactHeader {...props}>
    <input className="player-search" type="search" placeholder="Rechercher un joueur" aria-label="Rechercher un joueur"
      autoComplete="off" maxLength={15} value={query} onChange={(event) => {
        resetScroll();
        setQuery(event.target.value.normalize("NFC").replace(/[^\p{L}0-9]/gu, ""));
        setPages([""]);
      }} />
    {podium && <RatingPodium players={podium} navigate={viewProfile} />}
    <Load loader={loader} reloadAt={nextRatingActivation}>{({ players, next, key }) => <section
      className="archive-card directory-card" aria-label="Liste des joueurs" tabIndex={0}
      aria-busy={key !== requestKey} ref={attachDirectory}>
      {players.length ? <table className="directory-ranking" aria-label="Classement des joueurs">
        <colgroup><col className="directory-rank" /><col /><col className="directory-rounds" /><col className="directory-win-rate" />
          <col className="directory-rating" /><col className="directory-rating-week" /></colgroup>
        <thead><tr>{columns.map(([column, label, title]) => {
          const active = sort.column === column;
          return <th key={column} scope="col" aria-sort={active ? sort.direction === "asc" ? "ascending" : "descending" : undefined}>
            <button type="button" title={title} onClick={() => {
              const direction = active ? sort.direction === "desc" ? "asc" : "desc" :
                column === "name" || column === "position" ? "asc" : "desc";
              resetScroll();
              setSort({ column, direction });
              setPages([""]);
            }}>
              {label}{active && <span className="directory-sort-indicator" aria-hidden="true" />}
            </button>
          </th>;
        })}</tr></thead>
        <tbody>{players.map((player) => {
          const weekStart = player.ratingWeekStart;
          const change = weekStart == null ? null : player.rating - weekStart;
          const place = player.position != null && player.position <= 3 ? player.position : undefined;
          return <tr key={player.id} data-place={place}>
            <td><span className="directory-position">{player.position ?? "-"}</span></td>
            <th scope="row"><span className="directory-player">
              <PlayerAvatar id={player.id} name={player.name} accountId={player.id} mini />
              <ProfileLink accountId={player.id} navigate={viewProfile}>{player.name}<TournamentMedal accountId={player.id} /></ProfileLink>
            </span></th>
            <td>{number.format(player.rounds)}</td><td>{percent.format(player.roundWinRate)}</td>
            <td><RatingBadge rating={player.rating} ratingAt={player.ratingAt} /></td>
            <td data-change={change != null && Math.abs(change) >= 0.5 ? Math.sign(change) : undefined}
              title={weekStart == null ? "Aucune manche classée ces sept derniers jours" :
                `RN au début de la période · ${Math.round(weekStart)}`}>
              {change == null ? "—" : weeklyRatingDelta.format(change)}
            </td>
          </tr>;
        })}</tbody>
      </table> : <p>Aucun joueur trouvé.</p>}
      {key === requestKey && (pages.length > 1 || next) && <nav className="archive-actions" aria-label="Pages des joueurs">
        {pages.length > 1 && <button type="button" onClick={() => { resetScroll(); setPages(pages.slice(0, -1)); }}>Précédent</button>}
        {next && <button type="button" onClick={() => { resetScroll(); setPages([...pages, next]); }}>Suivant</button>}
      </nav>}
    </section>}</Load>
  </ArchiveFrame>;
}
