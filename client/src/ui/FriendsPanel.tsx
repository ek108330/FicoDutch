import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { Bell, Check, UserRoundPlus, X } from "lucide-react";
import type { FriendHubResponse, FriendPlayer, FriendPresence, OutgoingInvitation } from "../../../shared/friends";
import type { HubPlayer } from "../../../shared/hubTypes";
import { profilePath, updateFriendship } from "../network/accountApi";
import { socket } from "../network/socket";
import { serverNow } from "../network/serverClock";
import { GAME_CONFIG } from "../config/gameConfig";
import type { useFriends } from "../network/useFriends";
import PlayerAvatar from "./PlayerAvatar";
import RatingBadge from "./RatingBadge";
import TablePanel from "./TablePanel";

const holdMs = 460;
type Press = { timer: number; pointer: number; x: number; y: number };
type InviteSelection = { checked: boolean; disabled: boolean; toggle: () => void };
const canInvite = ({ playing }: FriendPresence) => !playing;

function FriendName({ name }: { name: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const [visibleName, setVisibleName] = useState(name);

  useLayoutEffect(() => {
    const label = box.current;
    const measure = probe.current;
    if (!label || !measure) return;

    const update = () => {
      const available = label.getBoundingClientRect().width;
      const characters = Array.from(name);
      let candidate = name;
      measure.textContent = candidate;
      while (characters.length && measure.getBoundingClientRect().width > available) {
        characters.pop();
        candidate = `${characters.join("")}.`;
        measure.textContent = candidate;
      }
      setVisibleName(candidate);
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(label);
    document.fonts.addEventListener("loadingdone", update);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", update);
    };
  }, [name]);

  return <span className="friend-name" title={name} ref={box}>
    <span className="sr-only">{name}</span>
    <span aria-hidden="true" className="friend-name-label">{visibleName}</span>
    <span aria-hidden="true" className="friend-name-measure" ref={probe} />
  </span>;
}

function FriendAvatar({ player, invitation }: { player: FriendPlayer; invitation?: "sent" | "refused" }) {
  if (invitation) return <span className="friend-invitation-avatar" data-state={invitation} aria-hidden="true">
    {invitation === "sent" ? <Check size={12} /> : <X size={12} />}
  </span>;
  return <PlayerAvatar id={player.id} name={player.name} style={player.avatarStyle} photoId={player.avatarPhotoId} mini />;
}

function FriendIdentity({ player, navigate, selection, skipClick, truncateName = false, presence }: {
  player: FriendPlayer; navigate: (path: string) => void; selection?: InviteSelection; skipClick?: () => boolean; truncateName?: boolean;
  presence?: string;
}) {
  const path = profilePath(player.id);
  return <a className="friend-identity" href={path} role={selection ? "button" : undefined}
    aria-pressed={selection?.checked} aria-disabled={selection?.disabled} aria-description={presence}
    onKeyDown={selection && ((event) => {
      if (event.key !== " ") return;
      event.preventDefault();
      if (!selection.disabled) selection.toggle();
    })} onClick={(event) => {
    if (skipClick?.()) {
      event.preventDefault();
      return;
    }
    if (selection) {
      event.preventDefault();
      if (!selection.disabled) selection.toggle();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(path);
  }}>
    <FriendAvatar player={player} />
    {truncateName ? <FriendName name={player.name} /> : <span title={player.name}>{player.name}</span>}
    <RatingBadge rating={player.rating} ratingAt={player.ratingAt} />
  </a>;
}

export default function FriendsPanel({ navigate, connected, directory }: {
  navigate: (path: string) => void; connected: boolean; directory: ReturnType<typeof useFriends>;
}) {
  const { data, setData, listError } = directory;
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<string[] | null>(null);
  const [inviteError, setInviteError] = useState("");
  const [sending, setSending] = useState(false);
  const press = useRef<Press | null>(null);
  const ignoreClick = useRef<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const dialogTitle = useId();

  useEffect(() => () => window.clearTimeout(press.current?.timer), []);

  function cancelPress(event: PointerEvent) {
    if (press.current?.pointer !== event.pointerId) return;
    window.clearTimeout(press.current.timer);
    press.current = null;
  }

  function holdFriend(event: PointerEvent, friend: FriendPresence) {
    ignoreClick.current = null;
    if (selection || !event.isPrimary || event.button !== 0 || !connected || !canInvite(friend)) return;
    window.clearTimeout(press.current?.timer);
    press.current = {
      pointer: event.pointerId, x: event.clientX, y: event.clientY,
      timer: window.setTimeout(() => {
        ignoreClick.current = friend.id;
        setSelection([friend.id]);
        setInviteError("");
      }, holdMs),
    };
  }

  async function decide(id: string, action: "accept" | "remove") {
    setBusy(true);
    setActionError("");
    try {
      await updateFriendship(id, action);
      setData((current) => current && ({ ...current, incoming: current.incoming.filter((player) => player.id !== id) }));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Cette demande est indisponible.");
    } finally {
      setBusy(false);
    }
  }

  const friends = [...(data?.friends ?? [])].sort((a, b) => Number(b.online) - Number(a.online));
  const selected = (selection ?? []).filter((id) => friends.some((friend) => friend.id === id && canInvite(friend)));
  const incoming = data?.incoming ?? [];
  const requestLabel = incoming.length === 1 ? "1 demande d’amitié" : `${incoming.length} demandes d’amitié`;

  function toggleFriend(id: string) {
    if (sending) return;
    setInviteError("");
    setSelection(selected.includes(id) ? selected.filter((player) => player !== id) : [...selected, id]);
  }

  function sendInvitations() {
    if (!selected.length || !connected || sending) return;
    setSending(true);
    setInviteError("");
    socket.timeout(8_000).emit("hub:invite-friends", { ids: selected }, (error: Error | null, reply?: FriendHubResponse) => {
      setSending(false);
      if (error || !reply || reply.error) setInviteError(reply?.error ?? "Impossible d’envoyer les invitations.");
      else setSelection(null);
    });
  }

  return <section className="home-friends" aria-labelledby={title}>
    <header>
      <h2 id={title}>Amis</h2>
      {!selection && friends.some(canInvite) && <button type="button" className="friend-select-toggle"
        aria-label="Sélectionner des amis à inviter" title="Sélectionner des amis à inviter" disabled={!connected}
        onClick={() => { setInviteError(""); setSelection([]); }}><UserRoundPlus size={16} aria-hidden="true" /></button>}
      <button type="button" className="friend-notifications" aria-haspopup="dialog"
        aria-label={incoming.length ? requestLabel : "Demandes d’amitié"}
        title={incoming.length ? requestLabel : "Demandes d’amitié"} onClick={() => {
          setActionError("");
          dialog.current?.showModal();
        }}>
        <Bell size={16} aria-hidden="true" />
        {incoming.length > 0 && <span aria-hidden="true">{incoming.length}</span>}
      </button>
      <span className="sr-only" aria-live="polite">{incoming.length > 0 ? requestLabel : ""}</span>
    </header>
    {friends.length ? <ul className="home-friends-list" aria-label="Liste d’amis" tabIndex={friends.length > 4 ? 0 : undefined}>
      {friends.map((friend) => {
        const status = !friend.online ? "Hors ligne" : friend.playing ? "En partie" : "En ligne";
        return <li key={friend.id} data-online={friend.online} title={status}
          data-selected={selected.includes(friend.id) || undefined}
          onPointerDown={(event) => holdFriend(event, friend)} onPointerUp={cancelPress} onPointerCancel={cancelPress}
          onPointerLeave={cancelPress} onPointerMove={(event) => {
            if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 10) cancelPress(event);
          }} onContextMenu={(event) => {
            if (selection || press.current || ignoreClick.current === friend.id) event.preventDefault();
          }}>
          <FriendIdentity player={friend} navigate={navigate} presence={status} truncateName skipClick={() => {
            if (ignoreClick.current !== friend.id) return false;
            ignoreClick.current = null;
            return true;
          }} selection={selection ? {
            checked: selected.includes(friend.id), disabled: sending || !canInvite(friend), toggle: () => toggleFriend(friend.id),
          } : undefined} />
        </li>;
      })}
    </ul> : <p className="home-friends-empty">{listError ? "Liste indisponible" : data ? "Aucun ami" : "Chargement…"}</p>}
    {selection && <div className="friend-invite-actions">
      <span aria-live="polite">{selected.length}</span>
      <button type="button" className="friend-send-invites" onClick={sendInvitations}
        disabled={!selected.length || sending || !connected}>{sending ? "Envoi…" : "Inviter dans un Hub"}</button>
      <button type="button" className="friend-select-toggle" aria-label="Annuler la sélection" disabled={sending}
        onClick={() => { setSelection(null); setInviteError(""); }}><X size={17} aria-hidden="true" /></button>
      {inviteError && <p role="alert">{inviteError}</p>}
    </div>}
    <dialog className="hub-management friend-requests" ref={dialog} aria-labelledby={dialogTitle}>
      <header>
        <h2 id={dialogTitle}>Demandes d’amitié</h2>
        <button type="button" className="friend-request-icon" aria-label="Fermer les demandes d’amitié" autoFocus
          onClick={() => dialog.current?.close()}><X size={19} aria-hidden="true" /></button>
      </header>
      {incoming.length > 0 ? <ul>{incoming.map((player) => <li key={player.id}>
        <FriendIdentity player={player} navigate={(path) => {
          dialog.current?.close();
          navigate(path);
        }} />
        <button type="button" className="friend-request-icon friend-accept" disabled={busy}
          aria-label={`Accepter la demande de ${player.name}`} onClick={() => void decide(player.id, "accept")}>
          <Check size={18} aria-hidden="true" />
        </button>
        <button type="button" className="friend-request-icon friend-refuse" disabled={busy}
          aria-label={`Refuser la demande de ${player.name}`} onClick={() => void decide(player.id, "remove")}>
          <X size={18} aria-hidden="true" />
        </button>
      </li>)}</ul> : <p>Aucune demande en attente.</p>}
      {actionError && <p role="alert">{actionError}</p>}
    </dialog>
  </section>;
}

export type FriendDirectory = Pick<ReturnType<typeof useFriends>, "data" | "listError">;

type HubInviteProps = { hubId: string; members: readonly HubPlayer[]; connected: boolean; isHost: boolean; directory: FriendDirectory };

export function HubInvitePanel(props: HubInviteProps) {
  return <TablePanel label="Amis connectés" triggerLabel="Ajouter des amis" icon={<UserRoundPlus aria-hidden="true" />}>
    <TableFriends {...props} />
  </TablePanel>;
}

function TableFriends({ hubId, members, connected, isHost, directory }: HubInviteProps) {
  const { data, listError } = directory;
  const [sending, setSending] = useState<string>();
  const [states, setStates] = useState<Record<string, OutgoingInvitation>>({});
  const [notice, setNotice] = useState("");
  const memberAccounts = new Set(members.map(({ accountId }) => accountId));
  const full = members.filter(({ isBot }) => !isBot).length >= GAME_CONFIG.players.max;
  const friends = data?.friends;

  useEffect(() => {
    if (!connected) return;
    let active = true;
    function update(message: OutgoingInvitation & { hubId: string }) {
      if (message.hubId !== hubId) return;
      setStates((current) => ({ ...current, [message.friendId]: message }));
    }
    socket.on("hub:outgoing-invitation", update);
    socket.timeout(5_000).emit("hub:outgoing-invitations", hubId, (error: Error | null, snapshot?: OutgoingInvitation[]) => {
      if (active && !error && snapshot) setStates(Object.fromEntries(snapshot.map((entry) => [entry.friendId, entry])));
    });
    return () => {
      active = false;
      socket.off("hub:outgoing-invitation", update);
    };
  }, [hubId, connected, isHost]);

  useEffect(() => {
    const deadline = Math.min(...Object.values(states).map(({ until }) => until ?? Infinity));
    if (!Number.isFinite(deadline)) return;
    const timer = window.setTimeout(() => setStates((current) => Object.fromEntries(
      Object.entries(current).filter(([, { until }]) => until === undefined || until > serverNow()),
    )), Math.max(0, deadline - serverNow()) + 10);
    return () => window.clearTimeout(timer);
  }, [states]);

  function invite(friend: FriendPlayer) {
    setSending(friend.id);
    setNotice("");
    socket.timeout(8_000).emit("hub:invite-friends", { hubId, ids: [friend.id] }, (error: Error | null, reply?: FriendHubResponse) => {
      setSending(undefined);
      if (error || !reply || reply.error) setNotice(reply?.error ?? "Impossible d’envoyer l’invitation.");
    });
  }

  return <>
    {friends?.length ? <ul className="home-friends-list table-friends-list" aria-label="Liste d’amis à inviter">
      {friends.map((friend) => {
        const available = connected && !full && friend.online && canInvite(friend) && !memberAccounts.has(friend.id);
        const state = states[friend.id]?.state;
        const invitation = state === "sent" || state === "refused" ? state : undefined;
        const status = invitation === "sent" ? "Invitation envoyée" : invitation === "refused" ? "Invitation refusée" :
          available ? "Disponible" : "Indisponible";
        return <li key={friend.id} data-available={available}>
          <button type="button" className="friend-identity" aria-label={`Inviter ${friend.name}`}
            aria-description={status} title={`${friend.name} · ${status}`}
            disabled={!available || !!sending || !!invitation} onClick={() => invite(friend)}>
            <FriendAvatar player={friend} invitation={invitation} /><FriendName name={friend.name} />
          </button>
        </li>;
      })}
    </ul> : <p>{listError ? "Liste indisponible." : data ? "Aucun ami." : "Chargement…"}</p>}
    {notice && <p role="status">{notice}</p>}
  </>;
}
