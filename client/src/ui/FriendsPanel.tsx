import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Bell, Check, UserRoundPlus, X } from "lucide-react";
import type { FriendHubResponse, FriendPlayer, FriendPresence, OutgoingInvitation } from "../../../shared/friends";
import type { Hub, HubPlayer } from "../../../shared/hubTypes";
import { profilePath, updateFriendship } from "../network/accountApi";
import { socket } from "../network/socket";
import { serverNow } from "../network/serverClock";
import { GAME_CONFIG } from "../config/gameConfig";
import type { useFriends } from "../network/useFriends";
import PlayerAvatar from "./PlayerAvatar";
import RatingBadge from "./RatingBadge";
import TablePanel from "./TablePanel";
import { TournamentMedal } from "./TournamentTiles";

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

function invitationMark(invitation: OutgoingInvitation | undefined) {
  return invitation?.state === "sent" || invitation?.state === "refused" ? invitation.state : undefined;
}

function useOutgoingInvitations(hubId: string | undefined, connected: boolean) {
  const [states, setStates] = useState<Record<string, OutgoingInvitation>>({});

  useEffect(() => {
    if (!hubId || !connected) return;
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
  }, [hubId, connected]);

  useEffect(() => {
    const deadline = Math.min(...Object.values(states).map(({ until }) => until ?? Infinity));
    if (!Number.isFinite(deadline)) return;
    const timer = window.setTimeout(() => setStates((current) => Object.fromEntries(
      Object.entries(current).filter(([, { until }]) => until === undefined || until > serverNow()),
    )), Math.max(0, deadline - serverNow()) + 10);
    return () => window.clearTimeout(timer);
  }, [states]);

  return states;
}

function FriendIdentity({ player, navigate, invite, invitation, truncateName = false, presence }: {
  player: FriendPlayer; navigate: (path: string) => void; truncateName?: boolean; presence?: string;
  invitation?: "sent" | "refused"; invite?: { available: boolean; send: () => void };
}) {
  const identity = <>
    <FriendAvatar player={player} invitation={invitation} />
    {truncateName ? <FriendName name={player.name} /> : <span title={player.name}>{player.name}</span>}
    <span className="friend-rank-icons"><TournamentMedal accountId={player.id} /><RatingBadge rating={player.rating} ratingAt={player.ratingAt} /></span>
  </>;
  if (invite) return <button type="button" className="friend-identity" disabled={!invite.available}
    aria-description={invite.available ? "En ligne · cliquer pour inviter" : presence} onClick={invite.send}>{identity}</button>;

  const path = profilePath(player.id);
  return <a className="friend-identity" href={path} aria-description={presence} onClick={(event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(path);
  }}>{identity}</a>;
}

export default function FriendsPanel({ navigate, connected, directory, hub }: {
  navigate: (path: string) => void; connected: boolean; directory: ReturnType<typeof useFriends>;
  hub?: Pick<Hub, "id" | "players" | "maxPlayers">;
}) {
  const { data, setData, listError } = directory;
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState<string[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const dialogTitle = useId();
  const invitations = useOutgoingInvitations(hub?.id, connected);
  const members = new Set(hub?.players.map(({ accountId }) => accountId));
  const room = !!hub && hub.players.filter(({ isBot }) => !isBot).length < hub.maxPlayers;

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

  const friends = (data?.friends ?? []).filter(({ id }) => !members.has(id)).sort((a, b) => Number(b.online) - Number(a.online));
  const incoming = data?.incoming ?? [];
  const requestLabel = incoming.length === 1 ? "1 demande d’amitié" : `${incoming.length} demandes d’amitié`;

  function sendInvitation(id: string) {
    if (!hub || !connected || sending.includes(id)) return;
    setSending((current) => [...current, id]);
    setActionError("");
    socket.timeout(8_000).emit("hub:invite-friends", { hubId: hub.id, ids: [id] }, (error: Error | null, reply?: FriendHubResponse) => {
      setSending((current) => current.filter((friendId) => friendId !== id));
      if (error || !reply || reply.error) setActionError(reply?.error ?? "Impossible d’envoyer l’invitation.");
    });
  }

  return <section className="home-friends" aria-labelledby={title}>
    <header>
      <h2 id={title}>Amis</h2>
      {!hub && <>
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
      </>}
    </header>
    {friends.length ? <ul className="home-friends-list" aria-label="Liste d’amis" tabIndex={friends.length > 4 ? 0 : undefined}>
      {friends.map((friend) => {
        const invitation = invitationMark(invitations[friend.id]);
        const status = invitation === "sent" ? "Invitation envoyée" : invitation === "refused" ? "Invitation refusée" :
          !friend.online ? "Hors ligne" : friend.playing ? "En partie" : "En ligne";
        return <li key={friend.id} data-online={friend.online} title={status}>
          <FriendIdentity player={friend} navigate={navigate} presence={status} invitation={invitation} truncateName invite={hub ? {
            available: connected && room && friend.online && canInvite(friend) && !invitation && !sending.includes(friend.id),
            send: () => sendInvitation(friend.id),
          } : undefined} />
        </li>;
      })}
    </ul> : <p className="home-friends-empty">{listError ? "Liste indisponible" : data ? "Aucun ami" : "Chargement…"}</p>}
    {hub && actionError && <p className="home-friends-empty" role="alert">{actionError}</p>}
    {!hub && <dialog className="hub-management friend-requests" ref={dialog} aria-labelledby={dialogTitle}>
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
    </dialog>}
  </section>;
}

export type FriendDirectory = Pick<ReturnType<typeof useFriends>, "data" | "listError">;

type HubInviteProps = { hubId: string; members: readonly HubPlayer[]; connected: boolean; directory: FriendDirectory };

export function HubInvitePanel(props: HubInviteProps) {
  return <TablePanel label="Amis connectés" triggerLabel="Ajouter des amis" icon={<UserRoundPlus aria-hidden="true" />}>
    <TableFriends {...props} />
  </TablePanel>;
}

function TableFriends({ hubId, members, connected, directory }: HubInviteProps) {
  const { data, listError } = directory;
  const [sending, setSending] = useState<string>();
  const states = useOutgoingInvitations(hubId, connected);
  const [notice, setNotice] = useState("");
  const memberAccounts = new Set(members.map(({ accountId }) => accountId));
  const full = members.filter(({ isBot }) => !isBot).length >= GAME_CONFIG.players.max;
  const friends = data?.friends;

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
        const invitation = invitationMark(states[friend.id]);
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
