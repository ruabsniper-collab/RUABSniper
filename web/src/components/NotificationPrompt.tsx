import { useState } from "react";
import { useLocation } from "react-router-dom";
import { enablePush, optedOutOfPush } from "../lib/push";
import { usePushStatus } from "../lib/usePushStatus";

const DISMISS_KEY = "ruabsniper:notifPromptDismissed";

export function NotificationPrompt() {
  const { pathname } = useLocation();
  const [hidden, setHidden] = useState(() => {
    try { return !!localStorage.getItem(DISMISS_KEY); }
    catch { return false; }
  });
  const { status } = usePushStatus(!hidden && pathname === "/");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reconnect = status === "repair";
  if (hidden || (!reconnect && status !== "unsubscribed") || optedOutOfPush()) return null;

  async function handleEnable() {
    setBusy(true);
    setError(null);
    try { await enablePush(); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn’t enable notifications."); }
    finally { setBusy(false); }
  }

  function handleDismiss() {
    setHidden(true);
    try { localStorage.setItem(DISMISS_KEY, "1"); } catch { /* Hidden for this session. */ }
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
