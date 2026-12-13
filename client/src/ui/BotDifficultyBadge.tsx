import type { CSSProperties } from "react";
import options from "../../../shared/hubOptions.json";
import { botDifficultyLabel } from "../../../shared/botDifficulty";
import type { BotDifficulty } from "../../../shared/hubTypes";

export function BotDifficultyBadge({ difficulty, label, title }: { difficulty: BotDifficulty; label?: string; title?: string }) {
  return <span className="bot-difficulty-badge" style={{ "--bot-difficulty-color": options.botDifficulty[difficulty].color } as CSSProperties} title={title}>
    {label ?? botDifficultyLabel(difficulty)}
  </span>;
}
