import options from "./hubOptions.json" with { type: "json" };
import type { BotDifficulty } from "./hubTypes";
import type { MatchBotGroup } from "./statistics";

export const DEFAULT_BOT_DIFFICULTY = "standard-v2";
export const LEGACY_DEFAULT_BOT_DIFFICULTY = "easy";
export const BOT_DIFFICULTIES = Object.keys(options.botDifficulty) as BotDifficulty[];

export function isBotDifficulty(value: unknown): value is BotDifficulty {
  return typeof value === "string" && Object.hasOwn(options.botDifficulty, value);
}

export function botDifficultyLabel(difficulty: BotDifficulty, historical = false) {
  const profile = options.botDifficulty[difficulty];
  return historical && "historicalLabel" in profile ? profile.historicalLabel : profile.label;
}

export function matchBotGroupLabel({ engine, count, label }: MatchBotGroup) {
  const level = (label ?? botDifficultyLabel(engine)).slice("Bot ".length);
  return `${count} ${count === 1 ? "bot" : "bots"} ${level}${count > 1 && level !== "standard" ? "s" : ""}`;
}

export function keepsReactionReference(difficulty: BotDifficulty) {
  return difficulty === "standard-v2" || difficulty === "standard" || difficulty === "expert";
}
