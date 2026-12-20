import { useCallback, useEffect, useRef, useState } from "react";

// Keep the first paint small. Only mount more cards as the reader approaches
// them. The button also works with a keyboard or without IntersectionObserver.
export function useSectionWindow(total: number, active = true) {
  const [limit, setLimit] = useState(6);
  const resetWindow = useCallback(() => setLimit(6), []);
  const more = useRef<HTMLButtonElement>(null);
  const remaining = total - limit;
  useEffect(() => {
    const target = more.current;
    if (!active || !target || remaining <= 0 || typeof IntersectionObserver === "undefined") return;
    let live = true;
    const observer = new IntersectionObserver(entries => {
      if (live && entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        setLimit(current => current + 10);
      }
    }, { rootMargin: "0px 0px 900px" });
    observer.observe(target);
    return () => { live = false; observer.disconnect(); };
  }, [active, remaining, limit]);
  return { visibleCount: limit, more, resetWindow,
    showMore: () => setLimit(current => current + 40) };
}
