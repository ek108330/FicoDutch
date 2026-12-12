import { useLayoutEffect, useRef, useState } from "react";

export default function ChatTypingIndicator({ names }: { names: readonly string[] }) {
  const [first, second] = names;
  const named = names.length === 1 ? `${first} est en train d’écrire…` :
    names.length === 2 ? `${first} et ${second} sont en train d’écrire…` : "";
  const counted = names.length === 0 ? "" : names.length === 1 ? "1 joueur est en train d’écrire…" :
    `${names.length} joueurs sont en train d’écrire…`;
  const line = useRef<HTMLSpanElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(false);

  useLayoutEffect(() => {
    const available = line.current;
    const candidate = measure.current;
    if (!available || !candidate) return;

    const update = () => setFits(candidate.getBoundingClientRect().width <= available.getBoundingClientRect().width);

    update();
    const resize = new ResizeObserver(update);
    resize.observe(available);
    resize.observe(candidate);
    return () => resize.disconnect();
  }, [named]);

  return <div className="chat-typing">
    <span className="chat-typing-text" aria-live="polite" aria-atomic="true" ref={line}>{named && fits ? named : counted}</span>
    {named && <span className="chat-typing-measure" aria-hidden="true" ref={measure}>{named}</span>}
  </div>;
}
