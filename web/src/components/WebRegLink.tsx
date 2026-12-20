import { haptic } from "../lib/haptics";
import { webRegHandoff } from "../lib/webReg";

export function WebRegLink({ url, card = false }: { url: string; card?: boolean }) {
  return <a className={card ? "btn section-register" : "btn"} href={url}
      style={card ? undefined : { minHeight: 52, fontSize: 16 }}
      target="_blank" rel="noopener noreferrer" onClick={event => {
        event.stopPropagation();
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        haptic("tap");
        const installed = (navigator as Navigator & { standalone?: boolean }).standalone === true ||
          window.matchMedia("(display-mode: standalone)").matches;
        const destination = webRegHandoff(url, installed, navigator.userAgent, navigator.maxTouchPoints);
        if (!destination) return;
        try {
          window.location.assign(destination);
          event.preventDefault();
        } catch { /* The anchor's normal HTTPS navigation remains active. */ }
      }}>Open in WebReg →</a>;
}
