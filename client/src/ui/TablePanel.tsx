import { useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

export default function TablePanel({ label, triggerLabel = label, icon, children }: {
  label: string;
  triggerLabel?: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  return <>
    <button type="button" className="table-panel-trigger" aria-haspopup="dialog" aria-expanded={open}
      aria-label={triggerLabel} title={triggerLabel}
      onClick={() => {
        dialog.current?.showModal();
        setOpen(true);
      }}>
      {icon}
    </button>
    {createPortal(
      <dialog ref={dialog} className="hub-management table-social-dialog" aria-labelledby={id}
        onClose={() => setOpen(false)}>
        <header>
          <h2 id={id}>{label}</h2>
          <button type="button" aria-label={`Fermer · ${label}`} autoFocus onClick={() => dialog.current?.close()}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        {open && children}
      </dialog>, document.body,
    )}
  </>;
}
