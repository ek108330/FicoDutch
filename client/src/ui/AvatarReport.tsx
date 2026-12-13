import { useEffect, useState, type FormEvent } from "react";
import { avatarReportReasons } from "../../../shared/pixelAvatar";
import { AccountRequestError, readPixelAvatars, reportPixelAvatar } from "../network/accountApi";
import { publishPixelAvatar, usePixelAvatar } from "../network/pixelAvatarDirectory";
import { socket } from "../network/socket";

export default function AvatarReport({ accountId }: { accountId: string }) {
  const avatar = usePixelAvatar(accountId);
  const [online, setOnline] = useState(() => navigator.onLine && socket.connected);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const change = () => setOnline(navigator.onLine && socket.connected);
    const native = (event: Event) => setOnline((event as CustomEvent<boolean>).detail && socket.connected);
    socket.on("connect", change); socket.on("disconnect", change);
    window.addEventListener("online", change); window.addEventListener("offline", change);
    window.addEventListener("ficodutch:native-network", native);
    return () => {
      window.removeEventListener("online", change); window.removeEventListener("offline", change);
      window.removeEventListener("ficodutch:native-network", native);
      socket.off("connect", change); socket.off("disconnect", change);
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!avatar || !online || pending || !reason) return;
    setPending(true); setError("");
    try { await reportPixelAvatar(accountId, avatar.revision, Number(reason)); setOpen(false); setSent(true); }
    catch (caught) {
      setError(caught instanceof AccountRequestError ? caught.message : "Signalement momentanément indisponible.");
      if (caught instanceof AccountRequestError && caught.status === 409) {
        void readPixelAvatars([accountId]).then((fresh) => {
          if (fresh[accountId]) publishPixelAvatar(accountId, fresh[accountId]);
        }).catch(() => {});
      }
    }
    finally { setPending(false); }
  }

  return <div className="profile-avatar-report">
    <button type="button" className="archive-secondary" aria-expanded={open} disabled={!online || !avatar || sent}
      onClick={() => setOpen(!open)}>Signaler l’avatar</button>
    {open && <form onSubmit={submit}>
      <select aria-label="Motif du signalement" value={reason} onChange={(event) => setReason(event.target.value)} disabled={!online || pending} required>
        <option value="" disabled>Choisir un motif</option>
        {avatarReportReasons.map((label, index) => <option key={label} value={index}>{label}</option>)}
      </select>
      <button type="submit" disabled={!online || !reason || pending}>Envoyer</button>
    </form>}
    {sent && <p role="status">Signalement envoyé.</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
