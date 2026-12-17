import { tournamentNotifications } from "../../../shared/tournamentNotifications";
import { useCallback, useEffect, useId, useState, type CSSProperties, type ReactNode } from "react";
import { Leaf, Trophy } from "lucide-react";
import definitions from "../../../shared/tournamentRewards.json";
import { seeTournamentEvents, type BadgeCategory, type TournamentData } from "../network/tournamentApi";
import { RewardCategoryTile, RewardTierDialog } from "./RewardsPanel";
import { rewardNumber, tournamentCollections } from "./rewardLabels";

const compactNames: Partial<Record<BadgeCategory, ReactNode>> = {
  rounds: <>Manche<br />de tournois</>, semifinals: <>Demi-<wbr />finale</>,
};

export default function TournamentRewards({ data, refresh, standalone }: {
  data?: TournamentData; refresh?: () => void; standalone?: boolean;
}) {
  const [expanded, setExpanded] = useState<BadgeCategory | undefined>(() => window.history.state?.tournamentReward);
  const [openedDot, setOpenedDot] = useState(false);
  const detailId = useId();
  useEffect(() => {
    function restore() {
      setExpanded(window.history.state?.tournamentReward);
      setOpenedDot(false);
    }
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  const collections = tournamentCollections(data).map(({ category, thresholds, total, population, ...definition }) => {
    const categoryEvents = data?.rewardEvents.filter(({ payload }) => payload.category === category) ?? [];
    const badges = thresholds.flatMap((threshold, tier) => {
      if (threshold > total) return [];
      const event = categoryEvents.find(({ payload }) => payload.threshold === threshold);
      return [{ tier, unlockedAt: event?.at === undefined ? undefined : Number(event.at), unseen: tournamentNotifications && event?.unseen }];
    });
    return { ...definition, category, thresholds, count: total, badges, population };
  });
  const selected = collections.find(({ category }) => category === expanded);
  const inspected = useCallback(() => setOpenedDot(true), []);
  const mark = useCallback(async (tiers: number[]) => {
    if (!data || !expanded || !tournamentNotifications) return;
    const thresholds = definitions[expanded].thresholds;
    const targets = new Set(tiers.map((tier) => thresholds[tier]));
    const events = data.rewardEvents.filter(({ payload, unseen }) =>
      unseen && payload.category === expanded && payload.threshold !== undefined && targets.has(payload.threshold));
    if (events.length) { await seeTournamentEvents(events); refresh?.(); }
  }, [data, expanded, refresh]);
  const total = collections.reduce((sum, { thresholds }) => sum + thresholds.length, 0);
  const unlocked = collections.reduce((sum, { badges }) => sum + badges.length, 0);
  const wonTournament = (data?.tournamentWins ?? 0) > 0;
  const wins = rewardNumber.format(data?.tournamentWins ?? 0);

  return <section className={`archive-card rewards-panel tournament-reward-collection${standalone ? " reward-group" : ""}`} aria-label="Tournois">
    <div className="tournament-collection-heading">
      <h2>Tournois</h2><strong>{unlocked}{!standalone && ` / ${total}`} médailles débloquées</strong>
    </div>
    <div className="reward-grid" role="group" aria-label="Catégories de médailles de tournoi">
      {collections.map((collection) => {
        const { category, badges } = collection;
        const isOpen = expanded === category;
        const unread = badges.some(({ unseen }) => unseen) || (isOpen && openedDot);
        return <RewardCategoryTile key={category} collection={collection} isOpen={isOpen} detailId={detailId} unread={unread}
          label={compactNames[category]}
          onOpen={() => {
            if (window.history.state?.tournamentReward !== category) window.history.pushState({
              ficoDutch: true, previous: window.location.pathname, tournamentReward: category,
            }, "");
            setExpanded(category);
            setOpenedDot(unread);
          }} />;
      })}
      <div className="reward-tile tournament-wins" data-gold={wonTournament || undefined} role="group" aria-label="Victoires">
        <strong className="reward-category-name" aria-hidden="true">Victoires</strong>
        <strong className="tournament-wins-count" style={{ "--wins-length": wins.length } as CSSProperties}>{wins}</strong>
        {wonTournament && <svg className="tournament-wins-cup" viewBox="0 0 42 29" aria-hidden="true">
          <Trophy x="10" y="1" size={22} />
          <g transform="translate(7 20) scale(-1 1) rotate(-30)">
            <Leaf x="-6" y="-6" size={12} />
          </g>
          <g transform="translate(35 20) rotate(-30)">
            <Leaf x="-6" y="-6" size={12} />
          </g>
        </svg>}
      </div>
    </div>
    {selected && <RewardTierDialog key={selected.category} collection={selected} id={detailId}
      mark={mark} onInspect={inspected} onClose={() => {
        if (window.history.state?.tournamentReward === selected.category) window.history.back();
      }} />}
  </section>;
}
