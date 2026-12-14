import { useEffect } from "react";

export function useSeatRefresh(refresh: () => Promise<unknown>, active = true) {
  useEffect(() => {
    if (!active) return;
    let last = 0;
    const check = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 500) return;
      last = Date.now();
      void refresh();
    };
    const interval = setInterval(check, 30_000);
    window.addEventListener("online", check);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(interval);
      window.removeEventListener("online", check);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [refresh, active]);
}
