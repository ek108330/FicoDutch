import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Megaphone, Trophy } from "lucide-react";
import type { Hub, HubOption, HubOptions } from "../../../shared/hubTypes";
import type { RewardBadge } from "../../../shared/rewardTypes";
import { roundStartMs } from "../../../shared/roundTiming.json";
import { GAME_CONFIG } from "../config/gameConfig";
import { usePersonalTheme } from "../config/personalTheme";
import { anonymousThemeName } from "../game/anonymousProfiles";
import type { AnonymousProfiles } from "../game/gameTypes";
import { rankPlayers, type RoundResultView } from "../game/hands";
import { VARIANT_LABELS, type GameVariants } from "../game/variants";
import PlayingCard from "./PlayingCard";
import PerimeterClock from "./PerimeterClock";
import { InterruptConfirmation } from "./HubManagement";
import RatingChange from "./RatingChange";
import EndThresholdSetting from "./EndThresholdSetting";
import HubOptionTiles from "./HubOptionTiles";
import { RoundRewards } from "./RewardsPanel";

type Props = {
  result: RoundResultView;
  anonymousProfiles?: AnonymousProfiles;
  settings: ReactNode;
  chat?: ReactNode;
  rewards?: RewardBadge[];
  roundNumber: number;
  ratingDeltas?: Record<string, number>;
  remaining: number;
  waitingForNextRound?: boolean;
  isHost: boolean;
  canEditVariants: boolean;
  options?: HubOptions;
  hostHasAccount: boolean;
  onToggleOption?: (option: HubOption) => void;
  canStartNext: boolean;
  waitingNotice: ReactNode;
  countdown?: number;
  playerId: string;
  proposalPlayerName: (id: string) => string;
  proposeVariant?: (variant: keyof GameVariants) => void;
  toggleVariant: (key: keyof GameVariants) => void;
  startNext: () => void;
  onRestart: (endThreshold: Hub["endThreshold"]) => void;
  onInterrupt?: () => void;
  gameFinished: boolean;
  canRestart: boolean;
};

const variantKeys = Object.keys(VARIANT_LABELS) as Array<keyof GameVariants>;
const signedScore = new Intl.NumberFormat("fr", { signDisplay: "always" });

function ResultHands({ result }: { result: RoundResultView }) {
  const winners = result.players.filter(({ id }) => result.winnerIds.includes(id));
  const winnerNames = new Intl.ListFormat("fr").format(winners.map(({ pseudo }) => pseudo));

  return (
    <section aria-labelledby="round-detail-title">
      <h2 id="round-detail-title" className="result-section-title">Détail de la manche</h2>
      <p className="sr-only">{winnerNames} {winners.length > 1 ? "remportent" : "remporte"} la manche.</p>
      <div className="result-hands">
        {result.players.map(({ id, pseudo, cards, roundScore, penaltyPoints }) => (
          <section key={id} className="result-hand" data-winner={result.winnerIds.includes(id)} aria-label={`Main de ${pseudo}`}>
            <div className="result-player-heading">
              <h3 title={pseudo}>{pseudo}</h3>
              <PlayerBadges id={id} result={result} />
              <span className="sr-only">Points de la manche </span>
              <span className="result-points">{penaltyPoints > 0 ? (
                <>{roundScore - penaltyPoints} <span className="result-penalty">+{penaltyPoints}</span></>
              ) : roundScore}</span>
            </div>
            {cards.length ? (
              <div className="result-cards">
                {cards.map((face, index) => <PlayingCard key={index} face={face} index={index} />)}
              </div>
            ) : <p>Aucune carte</p>}
          </section>
        ))}
      </div>
    </section>
  );
}

function PlayerBadges({ id, result }: { id: string; result: RoundResultView }) {
  const won = result.winnerIds.includes(id);
  const announced = id === result.dutchAnnouncerId;
  return (
    <>
      {won && <span className="result-badge" role="img" aria-label="Manche remportée" title="Manche remportée"><Trophy size={13} /></span>}
      {announced && (
        <span className="result-badge result-dutch" role="img" title={result.dutchPenalty ? "Dutch · pénalité de 10 points" : "Annonce Dutch"}
          aria-label={result.dutchPenalty ? "Annonce Dutch, pénalité de 10 points" : "Annonce Dutch"}>
          <Megaphone size={13} />
        </span>
      )}
    </>
  );
}

function RankingPosition({ rank, previousRank }: { rank: number; previousRank?: number }) {
  const change = previousRank === undefined ? 0 : previousRank - rank;
  const Icon = change > 0 ? ArrowUp : ArrowDown;
  const places = Math.abs(change);
  const label = `${change > 0 ? "Gagne" : "Perd"} ${places} ${places === 1 ? "place" : "places"}`;
  return <span className="ranking-position">
    <span><span className="sr-only">Rang </span>{rank}</span>
    {change !== 0 && <span className="rank-movement" data-direction={change > 0 ? "up" : "down"}
      role="img" aria-label={label} title={label}><Icon size={13} strokeWidth={2.8} aria-hidden="true" /></span>}
  </span>;
}

function Ranking({ result, ratingDeltas }: Pick<Props, "result" | "ratingDeltas">) {
  return (
    <table className="score-ranking" aria-label="Classement cumulé">
      <caption className="result-section-title">Classement général</caption>
      <thead>
        <tr>
          <th scope="col" className="ranking-rank">Rang</th><th scope="col">Joueur</th>
          <th scope="col" className="ranking-rn">RN</th>
          <th scope="col" className="ranking-round-score">Dernière<br /> manche</th>
          <th scope="col" className="result-total">Total</th>
        </tr>
      </thead>
      <tbody>
        {rankPlayers(result.players).map(({ rank, player: { id, pseudo, totalScore, roundScore, previousRank } }) => (
          <tr key={id}>
            <td><RankingPosition rank={rank} previousRank={previousRank} /></td>
            <th scope="row"><span className="ranking-player"><span title={pseudo}>{pseudo}</span><PlayerBadges id={id} result={result} /></span></th>
            <td className="ranking-rn">{ratingDeltas?.[id] === undefined ? "—" : <RatingChange delta={ratingDeltas[id]} />}</td>
            <td className="ranking-round-score">{signedScore.format(roundScore)}</td>
            <td className="result-total">{totalScore}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function RoundResults({
  result, anonymousProfiles, settings, chat, rewards, roundNumber, ratingDeltas, remaining, waitingForNextRound, isHost, canEditVariants,
  options, hostHasAccount, onToggleOption, canStartNext, waitingNotice, countdown, playerId, proposalPlayerName,
  proposeVariant, toggleVariant, startNext,
  onRestart, onInterrupt, canRestart, gameFinished,
}: Props) {
  const interruptDialog = useRef<HTMLDialogElement>(null);
  const theme = usePersonalTheme();
  const scorePane = useRef<HTMLDivElement>(null);
  const interruptTitle = useId();
  const optionsId = useId();
  const [nextEndThreshold, setNextEndThreshold] = useState(result.endThreshold);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const proposals = result.variantProposals ?? [];
  const gameWinners = result.players.filter(({ id }) => result.gameWinnerIds.includes(id));
  const isFinal = gameWinners.length > 0;
  const variantsDisabled = isHost ? !canEditVariants : !proposeVariant;
  const seconds = Math.ceil(remaining / 1_000);
  const winnerNames = new Intl.ListFormat("fr").format(gameWinners.map(({ id, pseudo }) => anonymousProfiles?.[id]?.pseudo ?? pseudo));
  const startLabel = isFinal ? "Nouvelle partie dans" : "Manche suivante dans";
  const startSeconds = countdown === undefined ? undefined : Math.max(1, Math.ceil(countdown / 1_000));
  const starting = countdown !== undefined;
  const endButton = onInterrupt && <button type="button" className="hub-danger" aria-haspopup="dialog"
    disabled={isFinal && !gameFinished} onClick={() => interruptDialog.current?.showModal()}>
    Fin de partie
  </button>;

  useEffect(() => {
    if (starting && scorePane.current) scorePane.current.scrollTop = 0;
  }, [starting]);

  return (
    <main className="game-screen result-screen" data-final={isFinal || undefined} data-chat={!!chat || undefined}>
      <div className="result-score-pane" ref={scorePane}>
        <section className="round-results" aria-labelledby="result-title">
          {countdown !== undefined ? <PerimeterClock remaining={countdown} duration={roundStartMs} label={startLabel} radius={15} />
            : !isFinal && <PerimeterClock remaining={remaining} duration={GAME_CONFIG.round.resultsMs}
              label="Temps avant la manche suivante" radius={15} />}
          <div className="result-heading">
            <h1 id="result-title">{isFinal ? "Fin de la partie" : `Manche ${roundNumber}`}</h1>
            <div className="result-tools">{settings}</div>
          </div>
          {countdown !== undefined && <p className="result-countdown" aria-hidden="true">
            {startLabel} <strong>{startSeconds}</strong>
          </p>}
          {chat && <div className="result-chat">{chat}</div>}
          {!!rewards?.length && <RoundRewards badges={rewards} />}
          {isFinal ? (
            <div className="result-summary">
              <p className="round-winners">{winnerNames} {gameWinners.length > 1 ? "remportent" : "remporte"} la partie.</p>
            </div>
          ) : waitingForNextRound ? <p role="status">Tu entreras en jeu à la prochaine manche.</p>
            : seconds === 0 && <p role="status">En attente de joueurs disponibles.</p>}
          {waitingNotice}
          <div className="result-details">
            {!waitingForNextRound && <ResultHands result={result} />}
            <Ranking result={result} ratingDeltas={ratingDeltas} />
          </div>
          {!!result.departed?.length && <section className="result-departed" aria-label="Joueurs sortis de la table">
            <h2 className="result-section-title">Joueurs sortis de la table</h2>
            <ul>{result.departed.map(({ id, name, totalScore, anonymous }) => (
              <li key={id}><span>{anonymous ? anonymousThemeName(theme, name) : name}</span><strong>{totalScore} pts</strong></li>
            ))}</ul>
          </section>}
          <div className="result-footer">
            <div className="result-configuration">
              <fieldset className="result-variants"
                aria-label={isFinal ? "Variantes de la prochaine partie" : "Variantes de la prochaine manche"}>
                <div className="result-variant-tiles">
                  {variantKeys.map((key) => {
                    const active = result.nextVariants[key];
                    const proposed = proposals.filter(({ variant }) => variant === key);
                    const ownProposal = proposed.some((proposal) => proposal.playerId === playerId);
                    const otherProposals = proposed.filter((proposal) => proposal.playerId !== playerId);
                    const action = active ? "désactiver" : "activer";
                    const names = new Intl.ListFormat("fr").format(otherProposals.map((proposal) => proposalPlayerName(proposal.playerId)));
                    const description = [
                      active ? "Variante activée." : "Variante désactivée.",
                      !isHost && (ownProposal ? "Clique pour retirer ta proposition."
                        : `Clique pour proposer ${active ? "de désactiver" : "d’activer"} la variante.`),
                      names && `Proposition de ${names} pour ${action} la variante.`,
                    ].filter(Boolean).join(" ");
                    return <button key={key} type="button" disabled={variantsDisabled} data-active={active}
                      data-proposed={proposed.length > 0 || undefined} data-own-proposal={ownProposal || undefined}
                      aria-pressed={isHost ? active : ownProposal} aria-description={description} title={description}
                      onClick={() => isHost ? toggleVariant(key) : proposeVariant?.(key)}>
                      {VARIANT_LABELS[key]}
                      {otherProposals.length > 0 && <span className="variant-proposal-count" aria-hidden="true">{otherProposals.length}</span>}
                    </button>;
                  })}
                  {options && <button type="button" className="result-options-toggle" aria-expanded={optionsOpen}
                    aria-controls={optionsId} onClick={() => setOptionsOpen((open) => !open)}>Options</button>}
                </div>
              </fieldset>
              {options && <fieldset id={optionsId} className="result-options" hidden={!optionsOpen} disabled={!onToggleOption}
                aria-label={isFinal ? "Options de la prochaine partie" : "Options de la prochaine manche"}>
                <HubOptionTiles options={options} hostHasAccount={hostHasAccount} onToggle={(option) => onToggleOption?.(option)} />
              </fieldset>}
            </div>
            {isHost ? (
              <div className="result-actions">
                {isFinal && <EndThresholdSetting label="Seuil de fin" value={nextEndThreshold} onChange={setNextEndThreshold} />}
                {endButton}
                <button type="button" className="result-primary" disabled={isFinal ? !canRestart : !canStartNext}
                  onClick={isFinal ? () => onRestart(nextEndThreshold) : startNext}>
                  {isFinal ? "Nouvelle partie" : "Manche suivante"}
                </button>
              </div>
            ) : null}
          </div>
        </section>
      </div>
      {isHost && onInterrupt && <dialog className="hub-management game-settings" ref={interruptDialog} aria-labelledby={interruptTitle}>
        <InterruptConfirmation titleId={interruptTitle} onCancel={() => interruptDialog.current?.close()} onConfirm={() => {
          interruptDialog.current?.close();
          onInterrupt();
        }} />
      </dialog>}
    </main>
  );
}
