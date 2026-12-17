import { useLayoutEffect, useRef, type RefObject } from "react";
import { usePersonalTheme } from "../config/personalTheme";
import type { CardFace } from "../game/cards";
import { LOOK_DURATION_MS } from "../game/powers";
import { describeCardFace, suits } from "./cardLabels";
import { useCardGestures, type CardReaction } from "./useCardGestures";
import { reducedMotion } from "./cardAnimations";
import PerimeterClock from "./PerimeterClock";
import { useTapAction } from "./useTapAction";

type PlayingCardProps = {
  index: number;
  slot?: number;
  face?: CardFace;
  onToggle?: () => void;
  disabled?: boolean;
  actionLabel?: string;
  replacementScope?: string;
  selected?: boolean;
  exchangeSelected?: boolean;
  dealOrder?: number;
  reaction?: CardReaction;
  powerReveal?: boolean;
  lookRemaining?: number;
  guided?: boolean;
  memorized?: boolean;
};

export function CardFaceMark({ face }: { face: CardFace }) {
  const theme = usePersonalTheme();
  const suit = face.suit ? suits[face.suit] : undefined;
  const joker = face.rank === "JOKER";
  const blackKing = face.rank === "K" && (face.suit === "spades" || face.suit === "clubs");
  if (theme === "presidentielle") {
    const art = face.rank === "A" && face.suit === "spades" ? "ace"
      : face.rank === "Q" && face.suit === "hearts" ? "queen" : undefined;
    return (
      <span className={`card-face election-card-face${suit?.red ? " red-suit" : ""}${joker ? " joker-face" : ""}`}
        data-black-king={blackKing || undefined} aria-hidden="true">
        {suit && <span className="election-card-index">{face.rank}<span>{suit.symbol}</span></span>}
        <span className="election-card-value">{joker ? "Joker" : face.rank}{suit && <span>{suit.symbol}</span>}</span>
        {suit && <span className="election-card-index">{face.rank}<span>{suit.symbol}</span></span>}
        {art && <span className="election-card-art" data-illustration={art} />}
      </span>
    );
  }
  return (
    <span className={`card-face${suit?.red ? " red-suit" : ""}${joker ? " joker-face" : ""}`}
      data-black-king={blackKing || undefined} aria-hidden="true">
      <b>{joker ? "Joker" : face.rank}</b>
      {suit && <span>{suit.symbol}</span>}
    </span>
  );
}

export function CardBackMark({ backRef }: { backRef?: RefObject<HTMLSpanElement | null> } = {}) {
  return <span ref={backRef} className="card-back-pattern" aria-hidden="true"><span>N</span></span>;
}

export default function PlayingCard({ index, slot, face, onToggle, disabled, actionLabel, replacementScope, selected, exchangeSelected, dealOrder, reaction,
  powerReveal = false, lookRemaining, guided, memorized }: PlayingCardProps) {
  const card = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLSpanElement>(null);
  const previouslyRevealed = useRef(false);
  const gestures = useCardGestures(card, reaction, onToggle, actionLabel, replacementScope);
  const lookTap = useTapAction(lookRemaining === undefined ? undefined : onToggle);
  useLayoutEffect(() => {
    if (previouslyRevealed.current && !powerReveal && !reducedMotion()) {
      back.current?.animate([{ transform: "rotateY(90deg)" }, { transform: "rotateY(0deg)" }], { duration: 200 });
    }
    previouslyRevealed.current = powerReveal;
  }, [powerReveal]);
  const shared = {
    className: `playing-card ${face ? "face-up" : "face-down"}`,
    "aria-label": actionLabel ?? `Carte ${index + 1} ${face ? describeCardFace(face) : memorized ? "consultée, face cachée" : "face cachée"}`,
    "data-selected": selected || undefined,
    "data-exchange-selected": exchangeSelected || undefined,
    "data-card-position": index,
    "data-hand-slot": slot,
    "data-deal-order": dealOrder,
    "data-power-reveal": powerReveal || undefined,
    "data-look-card": lookRemaining !== undefined || undefined,
    "data-tutorial-target": guided || undefined,
    "data-memorized": memorized || undefined,
    style: {
      gridColumn: slot === undefined ? undefined : Math.floor(slot / 2) + 1,
      gridRow: slot === undefined ? undefined : slot % 2 + 1,
    },
  };
  const content = face && powerReveal ? (
    <span className="power-card-turn" aria-hidden="true">
      <span className="drawn-card-front"><CardFaceMark face={face} /></span>
      <span className="drawn-card-back"><CardBackMark /></span>
    </span>
  ) : face ? <CardFaceMark face={face} /> : <CardBackMark backRef={back} />;
  const clock = lookRemaining !== undefined && (
    <PerimeterClock remaining={lookRemaining} duration={LOOK_DURATION_MS} label="Temps de consultation de la carte" />
  );

  if (reaction) {
    const hasShortcut = reaction.keyboardShortcut !== false;
    return (
      <button {...shared} ref={card} type="button" data-reactable="true" data-react-only={onToggle ? undefined : "true"}
        aria-keyshortcuts={hasShortcut ? "R" : undefined}
        aria-description={hasShortcut ? "Au clavier, appuyez sur R pour réagir." : undefined}
        onPointerDown={gestures.pointerDown} onPointerMove={gestures.pointerMove} onPointerUp={gestures.pointerUp}
        onPointerCancel={gestures.cancelPointer} onLostPointerCapture={gestures.cancelPointer}
        onClick={(event) => {
          if (event.detail === 0) {
            if (onToggle) onToggle();
            else gestures.playReaction(event.currentTarget, "keyboard");
          }
        }}
        onKeyDown={hasShortcut ? (event) => {
          if (event.key.toLowerCase() !== "r" || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
          event.preventDefault();
          gestures.playReaction(event.currentTarget, "keyboard");
        } : undefined}>
        {content}
        {clock}
      </button>
    );
  }

  if (onToggle) {
    return (
      <button {...shared} type="button" disabled={disabled}
        aria-pressed={actionLabel ? undefined : !!face} {...(lookRemaining === undefined ? { onClick: onToggle } : lookTap)}>
        {content}
        {clock}
      </button>
    );
  }
  return <div {...shared} role={memorized ? "img" : undefined}>{content}{clock}</div>;
}
