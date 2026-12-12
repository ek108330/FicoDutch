import { useState, type ComponentPropsWithoutRef, type PointerEvent } from "react";

type Props = Omit<ComponentPropsWithoutRef<"li">, "onPointerDown" | "onPointerUp" | "onPointerCancel" | "onLostPointerCapture">;

export default function PlayerTile({ className, ...props }: Props) {
  const [pressedPointer, setPressedPointer] = useState<number>();

  function release({ pointerId }: PointerEvent<HTMLLIElement>) {
    setPressedPointer((current) => current === pointerId ? undefined : current);
  }

  return <li {...props} className={className ? `player-tile ${className}` : "player-tile"}
    data-pressed={pressedPointer !== undefined || undefined}
    onPointerDown={(event) => {
      if (!event.isPrimary || event.pointerType === "mouse" || !(event.target instanceof Element)) return;
      const action = event.target.closest(".player-tile-action:not(:disabled)");
      if (action?.parentElement === event.currentTarget) setPressedPointer(event.pointerId);
    }}
    onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} />;
}
