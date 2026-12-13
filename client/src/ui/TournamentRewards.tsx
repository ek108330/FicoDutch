import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { Trophy } from "lucide-react";
import definitions from "../../../shared/tournamentRewards.json";
import { seeTournamentEvents, type BadgeCategory, type TournamentData } from "../network/tournamentApi";
import { RewardCategoryTile, RewardTierDialog } from "./RewardsPanel";
import { rewardNumber } from "./rewardLabels";

const categories = {
  tournaments: { name: "Tournois terminés", icon: "rounds", description: "Terminer des tournois" },
  quarters: { name: "Quarts terminés", icon: "discards", description: "Terminer les quarts de finale" },
  victories: { name: "Victoires en tournoi", icon: "wins", description: "Remporter des tournois" },
  ...definitions,
};
const compactNames: Partial<Record<BadgeCategory, ReactNode>> = {
  rounds: <>Manches<br />jouées</>, semifinals: <>Demi-<wbr />finales</>, finals: "Finales",
};

export default function TournamentRewards({ data, refresh }: { data: TournamentData; refresh: () => void }) {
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
  const collections = data.rewards.map(({ category, thresholds, total, population }) => {
    const categoryEvents = data.rewardEvents.filter(({ payload }) => payload.category === category);
    const badges = thresholds.flatMap((threshold, tier) => {
      if (threshold > total) return [];
      const event = categoryEvents.find(({ payload }) => payload.threshold === threshold);
      return [{ tier, unlockedAt: event?.at === undefined ? undefined : Number(event.at), unseen: event?.unseen }];
    });
    return { ...categories[category], category, thresholds, count: total, badges, population };
  });
  const selected = collections.find(({ category }) => category === expanded);
  const inspected = useCallback(() => setOpenedDot(true), []);
  const mark = useCallback(async (tiers: number[]) => {
    const thresholds = data.rewards.find(({ category }) => category === expanded)?.thresholds ?? [];
    const targets = new Set(tiers.map((tier) => thresholds[tier]));
    const events = data.rewardEvents.filter(({ payload, unseen }) =>
      unseen && payload.category === expanded && payload.threshold !== undefined && targets.has(payload.threshold));
    if (events.length) { await seeTournamentEvents(events); refresh(); }
  }, [data, expanded, refresh]);
  const total = collections.reduce((sum, { thresholds }) => sum + thresholds.length, 0);
  const unlocked = collections.reduce((sum, { badges }) => sum + badges.length, 0);
  const wins = data.tournamentWins;

  return <section className="archive-card rewards-panel tournament-reward-collection" aria-label="Tournois">
    <div className="tournament-collection-heading">
      <h2>Tournois</h2><strong>{unlocked} / {total} récompenses débloquées</strong>
    </div>
    <div className="reward-grid" role="group" aria-label="Catégories de récompenses de tournoi">
      {collections.map((collection) => {
        const { category, badges } = collection;
        const isOpen = expanded === category;
        const unread = badges.some(({ unseen }) => unseen) || (isOpen && openedDot);
        return <RewardCategoryTile key={category} collection={collection} isOpen={isOpen} detailId={detailId} unread={unread}
          label={wins != null ? compactNames[category] : undefined}
          onOpen={() => {
            if (window.history.state?.tournamentReward !== category) window.history.pushState({
              ficoDutch: true, previous: window.location.pathname, tournamentReward: category,
            }, "");
            setExpanded(category);
            setOpenedDot(unread);
          }} />;
      })}
      {wins != null && <div className="reward-tile tournament-wins-tile" role="group" aria-label="Victoires en tournoi">
        <div className="tournament-wins-total"><Trophy size={18} aria-hidden="true" />
          <strong>{rewardNumber.format(wins)}</strong></div>
        <strong className="reward-category-name">Victoires<br />en tournoi</strong>
      </div>}
    </div>
    {selected && <RewardTierDialog key={`${data.week.weeklyV3}/${selected.category}`} collection={selected} id={detailId}
      mark={mark} onInspect={inspected} onClose={() => {
        if (window.history.state?.tournamentReward === selected.category) window.history.back();
      }} />}
  </section>;
}
