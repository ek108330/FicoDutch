import { categories, levels, thresholds } from "../../../shared/rewards.json";
import tournamentDefinitions from "../../../shared/tournamentRewards.json";
import type { RewardCategory, RewardKey } from "../../../shared/rewardTypes";
import type { BadgeCategory, TournamentData } from "../network/tournamentApi";

export const rewardNumber = new Intl.NumberFormat("fr");
export const getThresholds = (id: RewardCategory) => thresholds[categories[id].maximum as keyof typeof thresholds];
export const tierLabel = ({ category, tier }: RewardKey) => `${levels[tier].name} · ${rewardNumber.format(getThresholds(category)[tier])}`;

export function tournamentCollections(data?: TournamentData) {
  const rewards = new Map(data?.rewards.map((reward) => [reward.category, reward]));
  return (Object.keys(tournamentDefinitions) as BadgeCategory[]).map((category) => ({
    ...tournamentDefinitions[category], category,
    total: rewards.get(category)?.total ?? 0, population: rewards.get(category)?.population,
  }));
}

export function tournamentRewardProgress(data?: TournamentData) {
  return tournamentCollections(data).reduce((progress, { thresholds, total }) => ({
    total: progress.total + thresholds.length,
    unlocked: progress.unlocked + thresholds.filter((threshold) => threshold <= total).length,
  }), { total: 0, unlocked: 0 });
}
