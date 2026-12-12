import { useId, type RefObject } from "react";
import { Anchor, Landmark, Leaf, Snowflake, Spade, X, Zap } from "lucide-react";
import { themeLabels, type PersonalTheme } from "../config/personalTheme";

const themes = [
  ["standard", Spade], ["pokemon", Zap], ["one-piece", Anchor], ["noel", Snowflake],
  ["ghibli", Leaf], ["presidentielle", Landmark],
] as const;

export default function HomeThemes({ dialog, theme, onThemeChange }: {
  dialog: RefObject<HTMLDialogElement | null>; theme: PersonalTheme; onThemeChange: (theme: PersonalTheme) => void;
}) {
  const title = useId();
  return <dialog className="hub-management game-settings home-theme-dialog" aria-labelledby={title} ref={dialog}>
    <header className="settings-heading">
      <h2 id={title}>Thèmes</h2>
      <button type="button" className="settings-close" aria-label="Fermer les thèmes" autoFocus
        onClick={() => dialog.current?.close()}><X size={19} aria-hidden="true" /></button>
    </header>
    <div className="home-theme-options">
      {themes.map(([id, Icon]) => (
        <button type="button" key={id} aria-pressed={theme === id} onClick={() => onThemeChange(id)}>
          <Icon size={18} aria-hidden="true" />
          <span>{id === "ghibli" ? "Ghibli" : themeLabels[id]}</span>
        </button>
      ))}
    </div>
  </dialog>;
}
