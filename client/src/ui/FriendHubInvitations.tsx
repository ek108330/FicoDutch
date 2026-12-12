import { useEffect, useId, useRef, useState } from "react";
import type { FriendHubInvitation, FriendHubResponse } from "../../../shared/friends";
import { socket } from "../network/socket";

export default function FriendHubInvitations({ available, onJoin }: { available: boolean; onJoin: () => void }) {
  const [invitations, setInvitations] = useState<FriendHubInvitation[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const description = useId();
  const invitation = invitations[0];
  const open = available && (!!invitation || !!error);

  useEffect(() => {
    function receive(invite: FriendHubInvitation) {
      setInvitations((current) => current.some(({ id }) => id === invite.id) ? current : [...current, invite]);
    }
    function remove(id: string) {
      setInvitations((current) => current.filter((invite) => invite.id !== id));
    }
    function disconnect() {
      setInvitations([]);
      setBusy(false);
      setError("");
    }
    socket.on("hub:friend-invitation", receive);
    socket.on("hub:friend-invitation-closed", remove);
    socket.on("disconnect", disconnect);
    return () => {
      socket.off("hub:friend-invitation", receive);
      socket.off("hub:friend-invitation-closed", remove);
      socket.off("disconnect", disconnect);
    };
  }, []);

  useEffect(() => {
    const element = dialog.current;
    if (open && element && !element.open) element.showModal();
    else if (!open && element?.open) element.close();
  }, [open]);

  function decide(accept: boolean) {
    if (busy) return;
    if (!invitation || error) {
      setError("");
      return;
    }
    setBusy(true);
    socket.timeout(8_000).emit("hub:friend-invitation-decision", { id: invitation.id, accept },
      (failure: Error | null, reply?: FriendHubResponse) => {
        setBusy(false);
        setInvitations((current) => current.filter(({ id }) => id !== invitation.id));
        if (reply?.invalidated) return;
        if (failure || !reply || reply.error) setError(reply?.error ?? "Impossible de répondre à cette invitation.");
        else if (accept) {
          setInvitations([]);
          onJoin();
        }
      });
  }

  return <dialog ref={dialog} className="hub-management friend-invitation" aria-labelledby={title} aria-describedby={description}
    onCancel={(event) => { event.preventDefault(); decide(false); }}>
    <h2 id={title}>Invitation à un Hub</h2>
    {error ? <p id={description} role="alert">{error}</p>
      : <p id={description}><strong>{invitation?.hostName}</strong> t’invite à rejoindre son Hub.</p>}
    <div className="friend-invitation-actions">
      <button type="button" disabled={busy} onClick={() => decide(false)}>{error ? "Fermer" : "Refuser"}</button>
      {!error && <button type="button" disabled={busy} onClick={() => decide(true)}>Rejoindre le Hub</button>}
    </div>
  </dialog>;
}
