import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Smile } from "lucide-react";
import { emojis, maxMessageLength, typingIdleMs, typingRefreshMs } from "../../../shared/hubSocial.json";
import type { LobbyChatContent, LobbyChatMessage, LobbyChatPage, LobbyChatStatus, LobbyChatTyping } from "../../../shared/hubTypes";
import { socket } from "../network/socket";
import EmojiButtons from "./EmojiButtons";
import { TournamentMedal } from "./TournamentTiles";
import type { HubPlayer } from "../../../shared/hubTypes";

type Props = { hubId: string; connected: boolean; playerNames?: Record<string, { pseudo: string }>; players?: readonly HubPlayer[];
  followLatestOnResize?: boolean };
const chatTime = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });
const systemActions = {
  joined: "rejoint le Hub.",
  left: "quitte le Hub.",
  disconnected: "se déconnecte.",
  reconnected: "se reconnecte.",
  host: "devient l’hôte du Hub.",
};

function systemMessage(message: Extract<LobbyChatMessage, { kind: "system" }>, playerName?: string) {
  switch (message.action) {
    case "invitation-sent": return `Invitation envoyée à ${message.pseudo}.`;
    case "invitation-refused": return `Invitation refusée par ${message.pseudo}.`;
    case "invitation-cancelled": return `Invitation annulée pour ${message.pseudo}.`;
    case "admission-requested": return `${message.pseudo} demande à rejoindre le Hub.`;
    case "admission-accepted": return `Demande d’accès de ${message.pseudo} acceptée.`;
    case "admission-refused": return `Demande d’accès de ${message.pseudo} refusée.`;
    case "admission-cancelled": return `Demande d’accès de ${message.pseudo} annulée.`;
    default: return `${playerName ?? message.pseudo} ${systemActions[message.action]}`;
  }
}

export default function LobbyChat({ hubId, connected, playerNames, players, followLatestOnResize = false }: Props) {
  const [messages, setMessages] = useState<LobbyChatMessage[]>([]);
  const [pagination, setPagination] = useState<{ connection?: string; before: number | null; loading?: boolean }>();
  const [text, setText] = useState("");
  const [notice, setNotice] = useState("");
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [writers, setWriters] = useState<Record<string, string>>({});
  const typing = useRef({ advertised: false, idleTimer: 0, refreshTimer: 0 });
  const emojiId = useId();
  const emojiPicker = useRef<HTMLDivElement>(null);
  const emojiTrigger = useRef<HTMLButtonElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const historyRequest = useRef<AbortController | null>(null);
  const scroll = useRef<"bottom" | { top: number; height: number } | null>(null);
  const connection = connected ? socket.id : undefined;
  const currentPage = pagination?.connection === connection ? pagination : undefined;
  const nextBefore = connection === undefined ? null : currentPage?.before ?? null;
  const loadingPrevious = currentPage?.loading ?? false;

  const stopTyping = useCallback(() => {
    window.clearTimeout(typing.current.idleTimer);
    window.clearTimeout(typing.current.refreshTimer);
    if (typing.current.advertised && socket.connected) socket.emit("hub:chat-typing", { hubId, typing: false });
    typing.current = { advertised: false, idleTimer: 0, refreshTimer: 0 };
  }, [hubId]);

  useEffect(() => {
    const request = new AbortController();
    historyRequest.current = request;
    const expiry = new Map<string, number>();
    let tail: Set<string> | undefined = new Set();
    function clearWriters() {
      for (const timer of expiry.values()) window.clearTimeout(timer);
      expiry.clear();
      setWriters({});
    }
    function removeWriter(id: string) {
      window.clearTimeout(expiry.get(id));
      expiry.delete(id);
      setWriters((current) => {
        if (!Object.hasOwn(current, id)) return current;
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
    function receiveTyping(signal: LobbyChatTyping) {
      if (!connected || document.hidden || signal.hubId !== hubId) return;
      if (!signal.typing) return removeWriter(signal.playerId);
      window.clearTimeout(expiry.get(signal.playerId));
      expiry.set(signal.playerId, window.setTimeout(() => removeWriter(signal.playerId), typingIdleMs + typingRefreshMs));
      setWriters((current) => current[signal.playerId] === signal.pseudo ? current : { ...current, [signal.playerId]: signal.pseudo });
    }
    function receive(message: LobbyChatMessage) {
      if (message.hubId !== hubId) return;
      if (message.kind !== "system" || !message.action.startsWith("invitation-")) removeWriter(message.playerId);
      tail?.add(message.id);
      const box = log.current;
      if (box && box.scrollHeight - box.scrollTop - box.clientHeight < 24) scroll.current ??= "bottom";
      setMessages((current) => current.some(({ id }) => id === message.id) ? current : [...current, message]);
    }
    function watchTyping() {
      if (!connected || !socket.connected) return;
      if (document.hidden) {
        stopTyping();
        clearWriters();
      }
      socket.emit("hub:chat-watch", { hubId, enabled: !document.hidden });
    }
    socket.on("hub:lobby-chat", receive);
    socket.on("hub:chat-typing", receiveTyping);
    document.addEventListener("visibilitychange", watchTyping);
    if (connected && socket.connected && !document.hidden) socket.emit("hub:chat-watch", { hubId, enabled: true });
    if (connected) socket.timeout(3_000).emit("hub:chat-history", { hubId },
      (error: Error | null, page: LobbyChatPage | null) => {
        if (request.signal.aborted) return;
        const received = tail;
        tail = undefined;
        if (error || !page) return;
        const ids = new Set(page.messages.map(({ id }) => id));
        scroll.current = "bottom";
        setPagination({ connection, before: page.nextBefore });
        setMessages((current) => [...page.messages, ...current.filter(({ id }) => received?.has(id) && !ids.has(id))]);
      });
    return () => {
      request.abort();
      socket.off("hub:lobby-chat", receive);
      socket.off("hub:chat-typing", receiveTyping);
      document.removeEventListener("visibilitychange", watchTyping);
      clearWriters();
      stopTyping();
      if (connected && socket.connected) socket.emit("hub:chat-watch", { hubId, enabled: false });
    };
  }, [connected, connection, hubId, stopTyping]);

  useLayoutEffect(() => {
    const box = log.current;
    const position = scroll.current;
    if (box && position) box.scrollTop = position === "bottom" ? box.scrollHeight
      : position.top + box.scrollHeight - position.height;
    scroll.current = null;
  }, [messages]);

  useLayoutEffect(() => {
    const box = log.current;
    if (!followLatestOnResize || !box) return;
    const resize = new ResizeObserver(() => {
      if (atEnd.current) box.scrollTop = box.scrollHeight;
    });
    resize.observe(box);
    return () => resize.disconnect();
  }, [followLatestOnResize]);

  useEffect(() => {
    if (!emojiOpen) return;
    function dismiss(event: Event) {
      if (event.type === "pointerdown" && emojiPicker.current?.contains(event.target as Node)) return;
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      if (event.type !== "pointerdown") emojiTrigger.current?.focus();
      setEmojiOpen(false);
    }
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", dismiss);
    window.addEventListener("ficodutch:back", dismiss);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("keydown", dismiss);
      window.removeEventListener("ficodutch:back", dismiss);
    };
  }, [emojiOpen]);

  function loadPrevious() {
    if (!connected || !socket.connected || loadingPrevious || nextBefore === null) return;
    const signal = historyRequest.current?.signal;
    if (!signal || signal.aborted) return;
    setPagination({ connection, before: nextBefore, loading: true });
    setNotice("");
    socket.timeout(3_000).emit("hub:chat-history", { hubId, before: nextBefore },
      (error: Error | null, page: LobbyChatPage | null) => {
        if (signal.aborted) return;
        if (error || !page) {
          setPagination({ connection, before: nextBefore });
          setNotice("Les messages précédents n’ont pas pu être chargés.");
          return;
        }
        const box = log.current;
        if (box) scroll.current = { top: box.scrollTop, height: box.scrollHeight };
        setPagination({ connection, before: page.nextBefore });
        const ids = new Set(page.messages.map(({ id }) => id));
        setMessages((current) => [...page.messages, ...current.filter(({ id }) => !ids.has(id))]);
      });
  }

  function reportTyping() {
    if (!connected || !socket.connected || document.hidden) return;
    if (typing.current.refreshTimer === 0) {
      socket.emit("hub:chat-typing", { hubId, typing: true });
      typing.current.advertised = true;
      typing.current.refreshTimer = window.setTimeout(() => { typing.current.refreshTimer = 0; }, typingRefreshMs);
    }
    window.clearTimeout(typing.current.idleTimer);
    typing.current.idleTimer = window.setTimeout(stopTyping, typingIdleMs);
  }

  function send(content: LobbyChatContent) {
    if (!connected || !socket.connected) return;
    stopTyping();
    setNotice("");
    socket.timeout(3_000).emit("hub:lobby-chat", { hubId, ...content }, (error: Error | null, status: LobbyChatStatus) => {
      if (error || status === "unavailable") {
        setNotice("Le message n’a pas été envoyé.");
      } else if (status === "invalid") {
        setNotice("Ce message ne peut pas être envoyé.");
      } else if (status === "slow") {
        setNotice("Attends un instant avant de renvoyer un message.");
      } else if (status === "ok" && content.kind === "text") {
        setText((draft) => draft.trim() === content.text ? "" : draft);
      }
    });
  }

  return (
    <section className="lobby-chat" aria-label="Chat du Hub">
      <div className="chat-log" ref={log} role="log" aria-label="Messages du Hub" tabIndex={0}
        onScroll={followLatestOnResize ? ({ currentTarget }) => {
          atEnd.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 2;
        } : undefined}>
        {nextBefore !== null && <button className="chat-previous" type="button" onClick={loadPrevious}
          disabled={!connected || loadingPrevious}>{loadingPrevious ? "Chargement…" : "Messages précédents"}</button>}
        {messages.length ? (
          <ol>
            {messages.map((message) => message.kind === "system" ? (
              <li key={message.id} className="chat-system">
                <strong>{systemMessage(message, playerNames?.[message.playerId]?.pseudo)}</strong>
              </li>
            ) : (
              <li key={message.id}>
                <strong title={playerNames?.[message.playerId]?.pseudo ?? message.pseudo}>{playerNames?.[message.playerId]?.pseudo ?? message.pseudo}
                  {!playerNames && <TournamentMedal accountId={players?.find(({ id }) => id === message.playerId)?.accountId} />}</strong>
                <time dateTime={Number.isFinite(message.sentAt) ? new Date(message.sentAt).toISOString() : undefined}>
                  {Number.isFinite(message.sentAt) ? chatTime.format(message.sentAt) : ""}
                </time>
                {message.kind === "text" ? <span>{message.text}</span>
                  : <span role="img" data-emoji={message.emoji}
                    aria-label={emojis[message.emoji].label}>{emojis[message.emoji].symbol}</span>}
              </li>
            ))}
          </ol>
        ) : <p>Aucun message pour le moment.</p>}
      </div>
      {connected && Object.keys(writers).length > 0 && <div className="chat-typing" role="status">
        {Object.entries(writers).map(([id, name]) => <span key={id}>{playerNames?.[id]?.pseudo ?? name}
          <span className="chat-typing-dots" aria-hidden="true"><i /><i /><i /></span><span className="sr-only"> écrit</span>
        </span>)}
      </div>}
      <form className="chat-composer" onSubmit={(event) => {
        event.preventDefault();
        if (text.trim()) send({ kind: "text", text: text.trim() });
      }}>
        <input aria-label="Message du Hub" placeholder="Écris un message" type="text" autoComplete="off"
          value={text} maxLength={maxMessageLength} disabled={!connected}
          onBlur={stopTyping}
          onChange={(event) => {
            const draft = event.target.value;
            setText(draft);
            if (draft.trim()) reportTyping();
            else stopTyping();
          }} />
        <div className="chat-emoji-picker" ref={emojiPicker}>
          <button type="button" className="chat-emoji-trigger" ref={emojiTrigger} aria-label="Émojis du Hub"
            aria-expanded={emojiOpen && connected} aria-controls={emojiId} disabled={!connected}
            onClick={() => setEmojiOpen(!emojiOpen)}><Smile size={19} aria-hidden="true" /></button>
          <div className="chat-emoji-options" id={emojiId} hidden={!emojiOpen || !connected}>
            <EmojiButtons label="Choisir un émoji" onChoose={(emoji) => {
              send({ kind: "emoji", emoji });
              setEmojiOpen(false);
              emojiTrigger.current?.focus();
            }} />
          </div>
        </div>
        <button type="submit" disabled={!connected || !text.trim()}>Envoyer</button>
      </form>
      {notice && <p className="chat-notice" role="status">{notice}</p>}
    </section>
  );
}
