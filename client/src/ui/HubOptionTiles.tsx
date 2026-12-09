import labels from "../../../shared/hubOptions.json";
import type { HubOption, HubOptions } from "../../../shared/hubTypes";

const optionKeys = Object.keys(labels) as HubOption[];
const optionTips: Partial<Record<HubOption, string>> = {
  isAnonymous: "Des noms de personnalités sont attribués au hasard pendant la partie.",
  extraBotDiscardDelay: "Ajoute une seconde avant les réactions, défausses et remplacements des bots.",
};

export default function HubOptionTiles({ options, hostHasAccount, label = "Options de partie", onToggle }: {
  options: HubOptions;
  hostHasAccount: boolean;
  label?: string;
  onToggle: (option: HubOption) => void;
}) {
  return <div className="variant-grid hub-option-tiles" role="group" aria-label={label}>
    {optionKeys.map((option) => {
      const active = !!options[option];
      const needsAccount = option === "isFriendsOnly" && !hostHasAccount;
      return <button key={option} type="button" aria-pressed={active} disabled={needsAccount && !active}
        title={needsAccount && !active ? "Connecte-toi à un compte pour créer un Hub Amis." : optionTips[option]}
        onClick={() => onToggle(option)}>
        {labels[option]}
      </button>;
    })}
  </div>;
}
