import { useEffect, useRef, useState } from "react";
import { Bug, Check, CircleAlert } from "lucide-react";
import type { CardBlockReport } from "../../../shared/cardBlockReport";
import { socket } from "../network/socket";

type Status = "pending" | "saved" | "failed";
const messages: Record<Status, string> = {
  pending: "Envoi du signalement…",
  saved: "Signalement enregistré",
  failed: "Envoi impossible. Réessaie.",
};

export default function CardBlockReportButton({ report, tournament }: { report: CardBlockReport; tournament?: boolean }) {
  const [status, setStatus] = useState<Status>();
  const pending = useRef(false);

  useEffect(() => {
    if (!status || status === "pending") return;
    const timer = window.setTimeout(() => setStatus(undefined), 4_000);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function sendReport() {
    if (pending.current) return;
    if (!socket.connected) {
      setStatus("failed");
      return;
    }
    pending.current = true;
    setStatus("pending");
    try {
      const saved = await socket.timeout(4_000).emitWithAck(tournament ? "tournament:card-blocked" : "hub:card-blocked", report);
      setStatus(saved === true ? "saved" : "failed");
    } catch {
      setStatus("failed");
    } finally {
      pending.current = false;
    }
  }

  const Icon = status === "saved" ? Check : status === "failed" ? CircleAlert : Bug;
  return <div className="card-block-report">
    <button className="card-block-trigger" type="button" aria-label="Signaler un blocage de carte"
      title="Signaler un blocage de carte" data-report-status={status} disabled={status === "pending" || status === "saved"}
      onClick={() => void sendReport()}>
      <Icon aria-hidden="true" />
    </button>
    <span role="status" className="card-block-status">{status && messages[status]}</span>
  </div>;
}
