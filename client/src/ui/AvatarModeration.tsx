import { useEffect, useState } from "react";
import { avatarReportReasons } from "../../../shared/pixelAvatar";
import { decideAvatarCase, readAvatarCases, type AvatarCase } from "../network/accountApi";
import { PixelAvatarImage } from "./PixelAvatarImage";

export default function AvatarModeration({ online }: { online: boolean }) {
  const [open, setOpen] = useState(false);
  const [queue, setQueue] = useState<AvatarCase[]>();
  const [pending, setPending] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!online || !open) return;
    const controller = new AbortController();
    void readAvatarCases(controller.signal).then(setQueue, () => {
      if (!controller.signal.aborted) setNotice("La liste des signalements est indisponible.");
    });
    return () => controller.abort();
  }, [open, online]);

  async function decide(entry: AvatarCase, action: "dismiss" | "replace") {
    if (pending || !online) return;
    setPending(true); setNotice("");
    try {
      const { decision } = await decideAvatarCase(entry.accountId, entry.avatar.revision, action);
      setQueue((all) => all?.filter(({ accountId, avatar }) => accountId !== entry.accountId || avatar.revision !== entry.avatar.revision));
      setNotice(decision === "changed" ? "L’avatar avait déjà changé. Le dossier est clos." : "Dossier traité.");
    } catch { setNotice("La décision n’a pas pu être enregistrée."); }
    finally { setPending(false); setSelected(undefined); }
  }

  return <section className="account-custom-details" aria-label="Modération des avatars">
    <h2>Modération des avatars</h2>
    <button type="button" aria-expanded={open} disabled={!online} onClick={() => setOpen(!open)}>Signalements</button>
    {open && online && (queue?.length === 0 ? <p>Aucun signalement en attente.</p> : queue?.map((entry) => {
      const key = `${entry.accountId}:${entry.avatar.revision}`;
      return <div key={key} className="pixel-moderation-case">
        <PixelAvatarImage avatar={entry.avatar} label={`Avatar signalé de ${entry.name}`} />
        <div><strong>{entry.name}</strong><p>{entry.reports} signalement{entry.reports > 1 ? "s" : ""} · {entry.reasons.map((reason) => avatarReportReasons[reason]).join(", ")}</p></div>
        <div>{selected === key ? <>
          <button type="button" disabled={pending} onClick={() => setSelected(undefined)}>Annuler</button>
          <button type="button" disabled={pending} onClick={() => void decide(entry, "replace")}>Confirmer le remplacement</button>
        </> : <>
          <button type="button" disabled={pending} onClick={() => void decide(entry, "dismiss")}>Rejeter</button>
          <button type="button" disabled={pending} onClick={() => setSelected(key)}>Remplacer l’avatar</button>
        </>}</div>
      </div>;
    }))}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
