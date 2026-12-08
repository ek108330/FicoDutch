import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { tableEmojis } from "../config/tableEmojis";
import type { TableEmojiId } from "../../../shared/hubTypes";

const choices = Object.keys(tableEmojis) as TableEmojiId[];

export default function TableEmojiPicker({ disabled, onChoose }: {
  disabled: boolean;
  onChoose: (emoji: TableEmojiId) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const [picker, setPicker] = useState<{ x: number; y: number; radius: number; keyboard: boolean } | null>(null);
  const open = picker !== null && !disabled;

  useEffect(() => {
    if (!open) return;
    if (picker.keyboard) menu.current?.querySelector("button")?.focus();
    function dismiss(event: Event) {
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      if (event.type === "pointerdown" && (menu.current?.contains(event.target as Node) ||
        trigger.current?.contains(event.target as Node))) return;
      setPicker(null);
      if (event.type === "keydown" || event.type === "ficodutch:back") trigger.current?.focus();
    }

    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", dismiss);
    window.addEventListener("ficodutch:back", dismiss);
    window.addEventListener("resize", dismiss);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("keydown", dismiss);
      window.removeEventListener("ficodutch:back", dismiss);
      window.removeEventListener("resize", dismiss);
    };
  }, [open, picker]);

  return <>
    <button type="button" ref={trigger} className="table-emoji-trigger" disabled={disabled}
      aria-label="Émojis de la table" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={(event) => {
        if (open) {
          setPicker(null);
          return;
        }
        const { x, y, width, height } = event.currentTarget.getBoundingClientRect();
        const viewportWidth = document.documentElement.clientWidth;
        const radius = Math.min(134, viewportWidth / 2 - 22);
        const edge = radius + 20;
        setPicker({ x: Math.max(edge, Math.min(viewportWidth - edge, x + width / 2)),
          y: y + height / 2, radius, keyboard: event.detail === 0 });
      }}>
      <span aria-hidden="true">{tableEmojis.wave.symbol}</span>
    </button>
    {open && createPortal(
      <div ref={menu} id={id} className="table-emoji-picker" role="group" aria-label="Choisir un émoji de table"
        style={{ left: picker.x, top: picker.y }}>
        {[choices.slice(0, 9), choices.slice(9)].map((row, rowIndex) => row.map((emoji, index) => {
          const angle = Math.PI * (1.05 + 0.9 * index / (row.length - 1));
          const radius = picker.radius - rowIndex * 45;
          return <button type="button" className="table-emoji-choice" key={emoji} data-emoji={emoji}
            style={{ left: radius * Math.cos(angle), top: radius * Math.sin(angle) }}
            aria-label={`Envoyer l’émoji ${tableEmojis[emoji].label}`} title={tableEmojis[emoji].label} onClick={() => {
              onChoose(emoji);
              setPicker(null);
              trigger.current?.focus();
            }}>
            <span aria-hidden="true">{tableEmojis[emoji].symbol}</span>
          </button>;
        }))}
      </div>, document.body,
    )}
  </>;
}
