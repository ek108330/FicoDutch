import { useLayoutEffect, useRef, type RefObject } from "react";
import { Pointer } from "lucide-react";
import type { CardTarget } from "../game/gameTypes";
import type { Prompt } from "../game/tutorial";

const handCard = ({ playerId, position }: CardTarget) =>
  `[data-hand-player="${playerId}"] [data-card-position="${position}"]`;

function points({ action, gesture, hint, target, demoTarget }: Prompt, gestureTarget?: CardTarget) {
  const card = demoTarget ?? target ?? gestureTarget;
  const hand = card ? handCard(card) : "";
  switch (action) {
    case "draw": return [".deck-slot"];
    case "replace": return gesture === "drag" ? [".position-bottom .drawn-card", hand] : [hand];
    case "discard": return gesture === "drag" ? [".position-bottom .drawn-card", ".discard-slot"] : [".discard-slot"];
    case "reaction": return gesture === "drag" ? [hand, ".discard-slot"] : [hand];
    case "power-player": return [".deck-slot", card ? `[data-hand-player="${card.playerId}"] .player-cards` : ""];
    case "dutch-intent": return [".position-bottom button.dutch-icon"];
    case "power-swap": return [".turn-swap"];
    case "power-pass": return [".turn-cancel"];
    default: return [hand || (hint ? `.${hint}` : "")];
  }
}

export default function TutorialGestureDemo({ step, table, gestureTarget, duration }: {
  step: Prompt;
  table: RefObject<HTMLElement | null>;
  gestureTarget?: CardTarget;
  duration: number;
}) {
  const finger = useRef<HTMLSpanElement>(null);
  const targetId = gestureTarget?.playerId;
  const targetPosition = gestureTarget?.position;

  useLayoutEffect(() => {
    const pointer = finger.current;
    const root = table.current;
    if (!root || !pointer) return;
    const [from, to] = points(step, targetId !== undefined && targetPosition !== undefined
      ? { playerId: targetId, position: targetPosition } : undefined)
      .map((selector) => selector ? root.querySelector<HTMLElement>(selector) : null);
    if (!from) return;

    const start = from.getBoundingClientRect();
    const end = to?.getBoundingClientRect() ?? start;
    const x = start.x + start.width / 2;
    const y = start.y + start.height / 2;
    const dx = end.x + end.width / 2 - x;
    const dy = end.y + end.height / 2 - y;
    pointer.style.left = `${x}px`;
    pointer.style.top = `${y}px`;
    pointer.style.visibility = "visible";
    from.setAttribute("data-demo-focus", "");
    to?.setAttribute("data-demo-focus", "");

    const animations: Animation[] = [];
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let ghost: HTMLElement | undefined;
    if (!reduced && to) {
      const path = [
        { transform: "translate(0, 0)", offset: 0 },
        { transform: "translate(0, 0)", offset: 0.24 },
        { transform: `translate(${dx}px, ${dy}px)`, offset: 0.82 },
        { transform: `translate(${dx}px, ${dy}px)`, offset: 1 },
      ];
      animations.push(pointer.animate(path, { duration, easing: "ease-in-out", fill: "both" }));
      if (step.action === "replace" || step.action === "discard") {
        ghost = from.cloneNode(true) as HTMLElement;
        ghost.classList.add("tutorial-demo-card");
        ghost.removeAttribute("data-animated");
        ghost.setAttribute("aria-hidden", "true");
        ghost.inert = true;
        Object.assign(ghost.style, { left: `${start.left}px`, top: `${start.top}px`,
          width: `${start.width}px`, height: `${start.height}px` });
        pointer.before(ghost);
        from.setAttribute("data-demo-moving", "");
        animations.push(ghost.animate(path, { duration, easing: "ease-in-out", fill: "both" }));
      }
    } else if (!reduced) {
      const tripleTap = step.gesture === "triple-tap" || step.action === "reaction";
      const tapDuration = 200;
      animations.push(pointer.animate([
        { transform: "scale(1.18)" },
        { transform: "scale(.8)", offset: 0.45 },
        { transform: "scale(1.18)" },
      ], { duration: tripleTap ? tapDuration : duration, delay: tripleTap ? duration - 3 * tapDuration : 0,
        iterations: tripleTap ? 3 : 1, easing: "ease-in-out" }));
    }

    return () => {
      animations.forEach((animation) => animation.cancel());
      ghost?.remove();
      pointer.style.visibility = "hidden";
      from.removeAttribute("data-demo-focus");
      from.removeAttribute("data-demo-moving");
      to?.removeAttribute("data-demo-focus");
    };
  }, [duration, step, table, targetId, targetPosition]);

  return <span ref={finger} className="tutorial-demo-finger" aria-hidden="true"><Pointer size={33} /></span>;
}
