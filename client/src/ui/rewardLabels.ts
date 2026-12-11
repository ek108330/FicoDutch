import { categories, levels, thresholds } from "../../../shared/rewards.json";
import type { RewardCategory, RewardKey } from "../../../shared/rewardTypes";

export const rewardNumber = new Intl.NumberFormat("fr");
export const getThresholds = (id: RewardCategory) => thresholds[categories[id].maximum as keyof typeof thresholds];
export const tierLabel = ({ category, tier }: RewardKey) => `${levels[tier].name} · ${rewardNumber.format(getThresholds(category)[tier])}`;
