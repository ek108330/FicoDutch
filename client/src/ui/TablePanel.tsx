import { useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

export default function TablePanel({ label, icon, badge = 0, countdown, onOpenChange, children }: {
  label: string;
  icon: ReactNode;
  badge?: number;
  countdown?: { label: string; seconds: number };
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  return <>
    <button type="button" className="table-panel-trigger" aria-haspopup="dialog" aria-expanded={open}
      aria-label={badge ? `${label} · ${badge} ${badge === 1 ? "nouvelle" : "nouvelles"}` : label} title={label}
      onClick={() => {
        dialog.current?.showModal();
        setOpen(true);
        onOpenChange?.(true);
      }}>
      {icon}
      {badge > 0 && <span className="table-panel-badge" aria-hidden="true">{badge}</span>}
    </button>
    {createPortal(
      <dialog ref={dialog} className="hub-management table-social-dialog" aria-labelledby={id}
        onClose={() => {
          setOpen(false);
          onOpenChange?.(false);
        }}>
        <header>
          <h2 id={id}>{label}</h2>
          <button type="button" aria-label={`Fermer · ${label}`} autoFocus onClick={() => dialog.current?.close()}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        {open && countdown && <p className="table-dialog-countdown" role="status">{countdown.label} {countdown.seconds}</p>}
        {open && children}
      </dialog>, document.body,
    )}
  </>;
}
