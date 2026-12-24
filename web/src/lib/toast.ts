// Minimal pub/sub toast store. No context provider needed -- there's only
// ever one <ToastHost/>, mounted once in App.tsx -- so any lib or component
// anywhere in the tree can call showToast() directly, the same way they'd
// call haptic() from lib/haptics.ts.
export type Toast = {
  id: number;
  message: string;
  kind: "default" | "success";
  action?: { label: string; onClick: () => void };
  icon?: "target";
  leaving?: boolean;
};

type Listener = (toasts: Toast[]) => void;

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<Listener>();

function emit() {
  for (const l of listeners) l(toasts);
}

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  listener(toasts);
  return () => listeners.delete(listener);
}

export function dismissToast(id: number) {
  const target = toasts.find((t) => t.id === id);
  if (!target || target.leaving) return;
  toasts = toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t));
  emit();
  setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id);
    emit();
  }, 180);
}

export function showToast(
  message: string,
  kind: Toast["kind"] = "default",
  action?: Toast["action"],
  icon?: Toast["icon"],
) {
  const id = nextId++;
  toasts = [...toasts, { id, message, kind, action, icon }];
  emit();
  // A toast with an action (e.g. "Undo") stays up longer -- 2.4s isn't
  // enough time to read a message AND decide to tap a button on it.
  setTimeout(() => dismissToast(id), action ? 4500 : 2400);
}
