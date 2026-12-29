import { useState } from "react";
import { useLocation } from "react-router-dom";
import { enablePush, optedOutOfPush } from "../lib/push";
import { usePushStatus } from "../lib/usePushStatus";
import { Link } from "react-router-dom";
import { CloseIcon } from "./icons";

const DISMISS_KEY = "ruabsniper:notifPromptDismissed";

export function NotificationPrompt() {
  const { pathname } = useLocation();
  const [hidden, setHidden] = useState(() => {
    try { return !!localStorage.getItem(DISMISS_KEY); }
    catch { return false; }
  });
  const { status } = usePushStatus(!hidden && pathname === "/");
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reconnect = status === "repair";
  if (connected && status === "subscribed") return <div className="alert-help">
    <p role="status">Seat alerts enabled. <Link to="/settings" onClick={() => setConnected(false)}>Test on this device</Link></p>
    <button type="button" aria-label="Dismiss confirmation" onClick={() => setConnected(false)}><CloseIcon /></button>
  </div>;
  if (hidden || !status || status === "subscribed" || optedOutOfPush()) return null;
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const install = apple && !window.matchMedia("(display-mode: standalone)").matches &&
    !(navigator as Navigator & { standalone?: boolean }).standalone;

  async function handleEnable() {
    setBusy(true);
    setError(null);
    try { await enablePush(); setConnected(true); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn’t enable notifications."); }
    finally { setBusy(false); }
  }

  function handleDismiss() {
    setHidden(true);
    try { localStorage.setItem(DISMISS_KEY, "1"); } catch { /* Hidden for this session. */ }
  }

  if (status === "denied" || status === "unsupported" || install) {
    return <div className="alert-help">
      <details>
        <summary>{install ? "Set up seat alerts on this device" : status === "denied" ? "Seat alerts are blocked" : "How to get seat alerts"}</summary>
        {install ? <ol>
          <li>In Safari, tap Share → Add to Home Screen.</li>
          <li>Open RUAB from its new icon and tap Enable seat alerts.</li>
          <li>Choose Allow, then send a test from Settings.</li>
        </ol> : <p>{status === "denied" ? "Allow notifications for RUAB in your browser and device settings." : "Open RUAB in a browser that supports notifications."} <Link to="/settings">Check alert settings</Link></p>}
      </details>
      <button type="button" aria-label="Dismiss alert help" onClick={handleDismiss}><CloseIcon /></button>
    </div>;
  }
  return (
    <div className="seat-prompt">
        <button className="btn" onClick={handleEnable} disabled={busy}>
          {busy ? "Connecting…" : reconnect ? "Reconnect seat alerts" : "Enable seat alerts"}
        </button>
        <button className="btn btn-secondary" onClick={handleDismiss} disabled={busy}>Not now</button>
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  );
}
