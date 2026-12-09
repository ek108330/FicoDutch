import { useEffect, useRef, useState } from "react";
import type { TurnView } from "../game/turn";
import type { PlayGameSound } from "./useGameAudio";
import type { PlayHaptic } from "./useGameHaptics";

export type { PlayGameSound } from "./useGameAudio";

type FeedbackKind = "draw" | "discard" | "power" | "reaction";
export type CardFeedback = { kind: FeedbackKind; pile: "deck" | "discard"; id: number };

export function useCardFeedback(view: TurnView | null, roundNumber: number, clockVersion: number,
  playSound: PlayGameSound, playerId?: string, vibrate?: PlayHaptic) {
  const [feedback, setFeedback] = useState<CardFeedback | null>(null);
  const previous = useRef<{ view: TurnView; roundNumber: number; clockVersion: number } | null>(null);
  const nextId = useRef(0);

  useEffect(() => {
    const prior = previous.current;
    previous.current = view && { view, roundNumber, clockVersion };
    if (!view || !prior || prior.roundNumber !== roundNumber || prior.clockVersion !== clockVersion) {
      setFeedback(null);
      return;
    }
    const before = prior.view;
    const faces = view.power?.selection?.revealed.length ?? 0;
    const previousFaces = before.power?.selection?.revealed.length ?? 0;
    const newMove = view.cardMotion && view.cardMotion.id !== before.cardMotion?.id;
    if ((faces !== previousFaces || !!view.power?.lookTarget !== !!before.power?.lookTarget) && !newMove) playSound("flip");
    else if ((view.power?.exchangeTargets?.length ?? 0) > (before.power?.exchangeTargets?.length ?? 0)) playSound("select");
    if (newMove && view.cardMotion?.move.kind === "swap" && before.playerId === playerId) vibrate?.(24);

    let kind: FeedbackKind;
    let pile: CardFeedback["pile"] = "discard";
    if (view.reaction.notice && view.reaction.notice !== before.reaction.notice &&
        (view.reaction.reference !== before.reaction.reference ||
          view.players.some((player, index) => player.handVersion !== before.players[index]?.handVersion))) kind = "reaction";
    else if (view.power && !before.power) kind = "power";
    else if (view.hasDrawn && !before.hasDrawn) {
      kind = "draw";
      pile = "deck";
    } else if (view.discardCount > before.discardCount || view.reaction.reference > before.reaction.reference) kind = "discard";
    else return;

    setFeedback({ kind, pile, id: ++nextId.current });
    if ((kind === "discard" || kind === "power") && before.hasDrawn && before.playerId === playerId) vibrate?.(14);
    if (kind === "reaction" && view.reaction.notice?.playerId === playerId &&
        view.reaction.notice?.outcome === "played") vibrate?.(24);
    if (kind !== "reaction" && (!newMove || view.cardMotion?.move.kind !== "bot-discard")) playSound(kind);
    else if (view.reaction.notice?.outcome === "empty-pile") playSound("penalty");
  }, [clockVersion, playerId, playSound, roundNumber, vibrate, view]);

  return feedback;
}
