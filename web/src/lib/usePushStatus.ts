import { useCallback, useEffect, useRef, useState } from "react";
import { getPushStatus, type PushStatus } from "./push";

export function usePushStatus(active = true) {
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    if (!active) return;
    const id = ++sequence.current;
    try {
      const next = await getPushStatus();
      if (id !== sequence.current) return;
      setStatus(next);
      setFailed(false);
    } catch {
      if (id !== sequence.current) return;
      setStatus(null);
      setFailed(true);
    }
  }, [active]);
  useEffect(() => {
    if (!active) return;
    const check = () => { if (!document.hidden) void refresh(); };
    check();
    window.addEventListener("focus", check);
    window.addEventListener("ruab-push-changed", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      sequence.current++;
      window.removeEventListener("focus", check);
      window.removeEventListener("ruab-push-changed", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [active, refresh]);
  return { status, failed, refresh };
}
