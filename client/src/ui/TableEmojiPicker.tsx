import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { emojis } from "../../../shared/hubSocial.json";
import type { HubEmoji } from "../../../shared/hubTypes";

const defaultEmoji = "wave";
const choices = (Object.keys(emojis) as HubEmoji[]).filter((emoji) => emoji !== defaultEmoji);
const holdMs = 350;
const moveTolerance = 12;

type Press = { id: number; x: number; y: number; timer: number; opened: boolean; moved: boolean };
type Picker = { x: number; y: number; keyboard: boolean };

export default function TableEmojiPicker({ disabled, onChoose }: {
  disabled: boolean;
  onChoose: (emoji: HubEmoji) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const press = useRef<Press | null>(null);
  const id = useId();
  const [picker, setPicker] = useState<Picker | null>(null);
  const [hovered, setHovered] = useState<HubEmoji>();
  const open = picker !== null && !disabled;

  useEffect(() => () => window.clearTimeout(press.current?.timer), []);

  useEffect(() => {
    if (!open) return;
    if (picker?.keyboard) menu.current?.querySelector("button")?.focus();

    function dismiss(event: Event) {
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      if (event.type === "pointerdown" && (menu.current?.contains(event.target as Node) ||
        trigger.current?.contains(event.target as Node))) return;
      window.clearTimeout(press.current?.timer);
      press.current = null;
      setPicker(null);
      setHovered(undefined);
      if (picker?.keyboard && event.type !== "pointerdown") trigger.current?.focus();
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

  function emojiAt({ clientX, clientY }: PointerEvent) {
    return document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>("[data-table-emoji-choice]")
      ?.dataset.tableEmojiChoice as HubEmoji | undefined;
  }

  function pointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || disabled) return;
    const { pointerId: id, clientX: x, clientY: y } = event;
    event.currentTarget.setPointerCapture(id);
    setPicker(null);
    setHovered(undefined);
    const current: Press = { id, x, y, timer: 0, opened: false, moved: false };
    current.timer = window.setTimeout(() => {
      current.opened = true;
      setPicker({ x, y, keyboard: false });
    }, holdMs);
    press.current = current;
  }

  function pointerMove(event: PointerEvent<HTMLButtonElement>) {
    const current = press.current;
    if (!current || current.id !== event.pointerId) return;
    if (current.opened) setHovered(emojiAt(event));
    else if (!current.moved && Math.hypot(event.clientX - current.x, event.clientY - current.y) > moveTolerance) {
      current.moved = true;
      window.clearTimeout(current.timer);
    }
  }

  function finish(event: PointerEvent<HTMLButtonElement>, released = false) {
    const current = press.current;
    if (!current || current.id !== event.pointerId) return;
    window.clearTimeout(current.timer);
    press.current = null;
    const emoji = current.opened ? emojiAt(event) : !current.moved ? defaultEmoji : undefined;
    setPicker(null);
    setHovered(undefined);
    if (released && emoji && !disabled) onChoose(emoji);
  }

  return <>
    <button type="button" ref={trigger} className="table-emoji-trigger" disabled={disabled}
      aria-label="Émojis de la table" aria-expanded={open} aria-controls={open ? id : undefined}
      aria-description="Touche pour saluer. Maintiens et glisse pour choisir un autre émoji. Au clavier, Entrée ouvre le choix."
      title="Maintiens et glisse pour choisir un émoji"
      onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={(event) => finish(event, true)}
      onPointerCancel={finish} onLostPointerCapture={finish} onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => {
        if (event.detail !== 0) return;
        const rect = event.currentTarget.getBoundingClientRect();
        setPicker({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, keyboard: true });
      }}>
      <span aria-hidden="true">{emojis[defaultEmoji].symbol}</span>
    </button>
    {open && picker && createPortal(
      <div ref={menu} id={id} className="table-emoji-picker" role="group" aria-label="Choisir un émoji de table"
        style={{ left: picker.x, top: picker.y }} onBlur={(event) => {
          if (picker.keyboard && !event.currentTarget.contains(event.relatedTarget)) setPicker(null);
        }}>
        {(picker.keyboard ? [defaultEmoji, ...choices] as HubEmoji[] : choices).map((emoji, index, options) => {
          const angle = Math.PI * (1.11 + 0.78 * index / (options.length - 1));
          const radius = picker.keyboard ? 122 : 108;
          return <button type="button" className="table-emoji-choice" key={emoji} data-table-emoji-choice={emoji}
            style={{ left: radius * Math.cos(angle), top: radius * Math.sin(angle) }}
            data-highlighted={hovered === emoji || undefined} tabIndex={picker.keyboard ? undefined : -1}
            aria-label={`Envoyer l’émoji ${emojis[emoji].label}`} title={emojis[emoji].label} onClick={() => {
              onChoose(emoji);
              setPicker(null);
              setHovered(undefined);
              trigger.current?.focus();
            }}>
            <span aria-hidden="true">{emojis[emoji].symbol}</span>
          </button>;
        })}
      </div>, document.body,
    )}
  </>;
}
