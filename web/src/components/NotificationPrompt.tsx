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
    <div className="card" style={{ display: "grid", gap: 10, marginBottom: 12 }}>
      <strong style={{ fontSize: 14 }}>{reconnect ? "Reconnect this device to resume seat alerts" : "Get alerts when a sniped section opens"}</strong>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="row-flex" style={{ flexWrap: "wrap" }}>
        <button className="btn" onClick={handleEnable} disabled={busy}>
          {busy ? "Connecting…" : reconnect ? "Reconnect notifications" : "Enable notifications"}
        </button>
        <button className="btn-secondary btn" onClick={handleDismiss} disabled={busy}>Not now</button>
      </div>
    </div>
  );
}
