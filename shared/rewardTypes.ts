import type { categories } from "./rewards.json";

export type RewardCategory = keyof typeof categories;
export type RewardKey = { category: RewardCategory; tier: number };
export type RewardRound = { matchId: string; number: number };
export type RewardBadge = RewardKey & { unlockedAt: number; historical: boolean; unseen?: boolean; round?: RewardRound };
export type Rewards = {
  counters: Partial<Record<RewardCategory, number>>;
  population: Partial<Record<RewardCategory, number[]>>;
  badges: RewardBadge[];
};

export type DiscardRewardCounts = { discards: number; duoSeries: number };
export type CardRewardCounts = DiscardRewardCounts & { exchanges: number; blackKings: number; magnet: number };
export type RoundRewardActivity = { firstDutch: boolean; cards: Record<string, CardRewardCounts> };
