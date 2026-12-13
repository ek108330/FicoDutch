import { Infinity as InfinityIcon, Layers } from "lucide-react";
import type { CardFace } from "../game/cards";
import { VARIANT_LABELS, type GameVariants } from "../game/variants";
import { CardFaceMark } from "./PlayingCard";
import type { BotDifficulty } from "../../../shared/hubTypes";
import { BotDifficultyBadge } from "./BotDifficultyBadge";

const badges = {
  jokerPlus: "Jok",
  plusMinusOne: "+1−1",
  infinitePose: <InfinityIcon size={17} />,
  sixCards: <span className="six-cards-icon"><Layers size={16} /><b>6</b></span>,
};
const variantKeys = Object.keys(badges) as (keyof GameVariants)[];
const announcementOrder = ["sixCards", "infinitePose", "plusMinusOne", "jokerPlus"] as const;
const announcementIcons = {
  sixCards: (
    <svg width="35" height="31" viewBox="0 0 35 31" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <rect x="1" y="1" width="9" height="12" rx="1.5" />
      <rect x="13" y="1" width="9" height="12" rx="1.5" />
      <rect x="25" y="1" width="9" height="12" rx="1.5" />
      <rect x="1" y="17" width="9" height="12" rx="1.5" />
      <rect x="13" y="17" width="9" height="12" rx="1.5" />
      <rect x="25" y="17" width="9" height="12" rx="1.5" />
    </svg>
  ),
  infinitePose: <InfinityIcon size={31} strokeWidth={3} />,
  plusMinusOne: <span className="start-variant-adjacent">{VARIANT_LABELS.plusMinusOne}</span>,
  jokerPlus: (
    <svg width="41" height="31" viewBox="0 0 48 36" fill="none" stroke="currentColor" strokeWidth="2.5"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6.5 20C9 12.5 17 12.5 21.5 17C24.5 20 25.5 25 26 28
        C27 21 31.5 14 37 14Q42.5 14 44 20C38.5 17 35 18.5 35 24V28H15V24C15 18.5 11 17.5 6.5 20Z" />
      <path d="M21 16.4Q22.5 11.5 16.5 5Q26 6.5 31.5 15.6M15.5 32H34.5" />
      <g strokeWidth="2">
        <circle cx="3.5" cy="23" r="1.65" />
        <circle cx="12.5" cy="4" r="1.65" />
        <circle cx="45" cy="23" r="1.65" />
      </g>
    </svg>
  ),
};

export function ActiveVariants({ variants, announcement }: { variants: GameVariants; announcement?: boolean }) {
  const active = (announcement ? announcementOrder : variantKeys).filter((key) => variants[key]);
  if (!active.length) return null;
  return <div className="active-variants" role="group" aria-label="Variantes actives">
    {active.map((key) => <span key={key} role="img" aria-label={VARIANT_LABELS[key]} title={VARIANT_LABELS[key]}>
      <span aria-hidden="true">{(announcement ? announcementIcons : badges)[key]}</span>
    </span>)}
  </div>;
}

const actionCards: { face: CardFace; action: string; label?: string }[] = [
  { face: { rank: "8", suit: "hearts" }, action: "Voir une de tes cartes" },
  { face: { rank: "9", suit: "spades" }, action: "Voir une carte adverse" },
  { face: { rank: "10", suit: "diamonds" }, action: "Échanger à l’aveugle" },
  { face: { rank: "J", suit: "clubs" }, action: "Voir puis échanger", label: "Valet" },
  { face: { rank: "K", suit: "spades" }, action: "Roi noir = 0 point", label: "Roi noir" },
];

export function ActionCardGuide({ id, difficulty, difficultyLabel }: { id: string; difficulty?: BotDifficulty; difficultyLabel?: string }) {
  return <aside id={id} className="action-card-guide" aria-label="Aide des cartes action">
    <ul>
      {actionCards.map(({ face, action, label }) => <li key={face.rank}>
        <span className="action-card-guide-face" role="img" aria-label={label ?? face.rank}>
          <CardFaceMark face={face} />
        </span>
        <span>{action}</span>
      </li>)}
    </ul>
    {difficulty && <BotDifficultyBadge difficulty={difficulty} label={difficultyLabel} />}
  </aside>;
}
