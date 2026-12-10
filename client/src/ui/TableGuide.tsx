import { Infinity as InfinityIcon, Layers, Minus, Plus, Sparkles } from "lucide-react";
import type { CardFace } from "../game/cards";
import { VARIANT_LABELS, type GameVariants } from "../game/variants";
import { CardFaceMark } from "./PlayingCard";

const badges = {
  jokerPlus: "Jok",
  plusMinusOne: "+1−1",
  infinitePose: <InfinityIcon size={17} />,
  sixCards: <span className="six-cards-icon"><Layers size={16} /><b>6</b></span>,
};
const variantKeys = Object.keys(badges) as (keyof GameVariants)[];
const tileIcons = {
  jokerPlus: <Sparkles size={23} />,
  plusMinusOne: <span className="variant-plus-minus"><Plus size={14} /><Minus size={14} /></span>,
  infinitePose: <InfinityIcon size={24} />,
  sixCards: <Layers size={23} />,
};

export function ActiveVariants({ variants, iconsOnly }: { variants: GameVariants; iconsOnly?: boolean }) {
  const active = variantKeys.filter((key) => variants[key]);
  if (!active.length) return null;
  return <div className="active-variants" role="group" aria-label="Variantes actives">
    {active.map((key) => <span key={key} role="img" aria-label={VARIANT_LABELS[key]} title={VARIANT_LABELS[key]}>
      <span aria-hidden="true">{(iconsOnly ? tileIcons : badges)[key]}</span>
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

export function ActionCardGuide({ id }: { id: string }) {
  return <aside id={id} className="action-card-guide" aria-label="Aide des cartes action">
    <ul>
      {actionCards.map(({ face, action, label }) => <li key={face.rank}>
        <span className="action-card-guide-face" role="img" aria-label={label ?? face.rank}>
          <CardFaceMark face={face} />
        </span>
        <span>{action}</span>
      </li>)}
    </ul>
  </aside>;
}
