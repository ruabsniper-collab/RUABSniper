import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CloseIcon } from "./icons";

export function Sheet({ title, subtitle, onClose, children, busy, actions }: {
  title: string; subtitle?: string; onClose: () => void; children: ReactNode; busy?: boolean; actions?: ReactNode;
}) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(<dialog ref={ref} className="planner-sheet" aria-labelledby={id}
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}
    onClick={e => {
      e.stopPropagation();
      if (busy || e.target !== e.currentTarget) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (e.clientY < rect.top || e.clientY > rect.bottom || e.clientX < rect.left || e.clientX > rect.right) onClose();
    }}>
    <header><div><h2 id={id}>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
      <button className="sheet-close" disabled={busy} onClick={onClose} aria-label="Close"><CloseIcon /></button>
    </header>
    <div className="sheet-content">{children}</div>
    {actions && <footer>{actions}</footer>}
  </dialog>, document.body);
}
