import labels from "../../../shared/hubOptions.json";
import type { CSSProperties } from "react";
import type { HubOption, HubOptions } from "../../../shared/hubTypes";
import { DEFAULT_BOT_DIFFICULTY, botDifficultyLabel } from "../../../shared/botDifficulty";

const optionKeys = Object.keys(labels) as HubOption[];
const optionTips: Partial<Record<HubOption, string>> = {
  isAnonymous: "Des noms de personnalités sont attribués au hasard pendant la partie.",
  isUnranked: "Manche d’entraînement sans effet sur le RN, les statistiques et les récompenses.",
};

export default function HubOptionTiles({ options, hostHasAccount, label = "Options de partie", withRanking = false, id, hidden, disabled, onToggle }: {
  options: HubOptions;
  hostHasAccount: boolean;
  label?: string;
  withRanking?: boolean;
  id?: string;
  hidden?: boolean;
  disabled?: boolean;
  onToggle: (option: HubOption) => void;
}) {
  return <div className={`variant-grid hub-option-tiles${withRanking ? " hub-options-with-ranking" : ""}`} role="group" aria-label={label}
    id={id} hidden={hidden}>
    {optionKeys.filter((option) => withRanking || option !== "isUnranked").map((option) => {
      if (option === "botDifficulty") {
        const difficulty = options.botDifficulty ?? DEFAULT_BOT_DIFFICULTY;
        return <button key={option} type="button" data-bot-difficulty={difficulty} disabled={disabled}
          style={{ "--bot-difficulty-color": labels.botDifficulty[difficulty].color } as CSSProperties}
          title={disabled ? undefined : "Changer le niveau des bots"} onClick={() => onToggle(option)}>
          {botDifficultyLabel(difficulty)}
        </button>;
      }
      const active = !!options[option];
      const needsAccount = option === "isFriendsOnly" && !hostHasAccount;
      return <button key={option} type="button" aria-pressed={active} disabled={disabled || (needsAccount && !active)}
        title={needsAccount && !active ? "Connecte-toi à un compte pour créer un Hub Amis." : optionTips[option]}
        onClick={() => onToggle(option)}>
        {labels[option]}
      </button>;
    })}
  </div>;
}
