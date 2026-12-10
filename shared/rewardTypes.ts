import type { categories } from "./rewards.json";

export type RewardCategory = keyof typeof categories;
export type RewardKey = { category: RewardCategory; tier: number };
export type RewardRound = { matchId: string; number: number };
export type RewardBadge = RewardKey & {
  unlockedAt: number; historical: boolean; threshold?: number; unseen?: boolean; round?: RewardRound;
};
export type Rewards = {
  counters: Partial<Record<RewardCategory, number>>;
  population: Partial<Record<RewardCategory, number[]>>;
  badges: RewardBadge[];
};

export type CardRewardCounts = { discards: number; exchanges: number; blackKings: number; duo: number; magnet: number };
export type RoundRewardActivity = { firstDutch: boolean; cards: Record<string, CardRewardCounts> };
