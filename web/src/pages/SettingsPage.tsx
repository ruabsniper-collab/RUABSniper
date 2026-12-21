import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { disablePush, enablePush, sendTestNotification, type PushStatus } from "../lib/push";
import { usePushStatus } from "../lib/usePushStatus";
import { getTheme, setTheme, type ThemePref } from "../lib/theme";
import { haptic } from "../lib/haptics";
import { showToast } from "../lib/toast";
import { APP_VERSION } from "../lib/appVersion";
import { PageHeader } from "../components/PageHeader";
import "./settings.css";

const copies: Record<PushStatus, [string, string]> = {
  unsupported: ["Unavailable", "This browser can’t receive push alerts. On iPhone, use Share → Add to Home Screen, then open RUAB from its icon."],
  denied: ["Blocked", "Allow notifications in this site’s browser settings or your device’s notification settings. Return here to check again."],
  unsubscribed: ["Off", "Enable alerts on this device to hear when a sniped section opens."],
  subscribed: ["Enabled", "Send a test to check that alerts reach this device."],
  repair: ["Reconnect", "Reconnect this browser to resume alerts. Your snipes will stay saved."],
};

const themeOptions: { value: ThemePref; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "oled", label: "OLED" },
];

function AlertsPanel({ active }: { active: boolean }) {
  const { status, failed, refresh } = usePushStatus(active);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<"enable" | "disable" | "test" | null>(null);
  const [testSent, setTestSent] = useState(false);
  const [until, setUntil] = useState(0);
  const [seconds, setSeconds] = useState(0);

  // Tabs stay mounted after navigation. Don't leave the previous test's
  // success message on a later visit or after permission was revoked.
  useEffect(() => {
    if (!active || (status && status !== "subscribed")) setTestSent(false);
    if (!active) setError(null);
  }, [active, status]);

  useEffect(() => {
    if (!active || !until) return;
    function tick() {
      const remaining = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setSeconds(remaining);
      if (!remaining) setUntil(0);
    }
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [until, active]);

  async function update(action: "enable" | "disable" | "test") {
    if (pending) return;
    setPending(action);
    setTestSent(false);
    setError(null);
    try {
      if (action === "test") {
        await sendTestNotification();
        setTestSent(true);
        setSeconds(30);
        setUntil(Date.now() + 30_000);
      } else if (action === "enable") await enablePush();
      else await disablePush();
      haptic("confirm");
    } catch (e) {
      if (e instanceof Error && e.name === "TimeoutError") setError("The request timed out. Check your connection and retry.");
      else setError(e instanceof Error ? e.message : "Couldn’t update notifications. Try again.");
    } finally {
      await refresh();
      setPending(null);
    }
  }

  const busy = pending !== null;
  return <section className="card settings-alerts" aria-labelledby="settings-push">
    <div className="settings-title">
      <h2 id="settings-push"><svg className="setting-symbol" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9a7 7 0 0 1 14 0v5l2 3H3l2-3V9M10 20q2 3 4 0"/></svg>Seat-open notifications</h2>
      <span role="status" data-status={status} className="settings-push-state">
        {status ? copies[status][0] : failed ? "Unknown" : "Checking…"}
      </span>
    </div>
    {status && <p className="hint">{copies[status][1]}</p>}
    {failed && <p className="error-text" role="alert">Couldn’t check notification settings.</p>}
    {error && <p className="error-text" role="alert">{error}</p>}
    {(status === "subscribed" || status === "unsubscribed" || status === "repair") ? <div className="settings-alert-actions">
      {status === "subscribed" ? <button className="btn" onClick={() => update("test")} disabled={busy || seconds > 0}>
        {pending === "test" ? "Sending…" : seconds > 0 ? `Test again in ${seconds}s` : "Send test notification"}
      </button> : <button className="btn" onClick={() => update("enable")} disabled={busy}>
        {pending === "enable" ? "Connecting…" : status === "repair" ? "Reconnect notifications" : "Enable notifications"}
      </button>}
      {status !== "unsubscribed" && <button className="btn btn-secondary" onClick={() => update("disable")} disabled={busy}>
        {pending === "disable" ? "Turning off…" : "Turn off notifications"}
      </button>}
    </div> : (failed || status === "denied" || status === "unsupported") &&
      <button className="btn btn-secondary" onClick={refresh} disabled={busy}>Check again</button>}
    {testSent && status === "subscribed" && <p className="settings-test-sent" role="status">
      Test sent. Look for “RUAB Sniper test notification” on this device to confirm delivery.
    </p>}
    {!window.matchMedia("(display-mode: standalone)").matches && !(navigator as Navigator & { standalone?: boolean }).standalone &&
      <details className="settings-help">
        <summary>Add RUAB to your Home Screen</summary>
        <p className="hint"><strong>iPhone or iPad</strong> · In Safari, tap Share → Add to Home Screen → Add.</p>
        <p className="hint"><strong>Android</strong> · In Chrome, open the ⋮ menu and choose Add to Home screen or Install app.</p>
        <p className="hint">Open RUAB from the new icon. Check your snipes and send a test notification from Settings.</p>
      </details>}
    <details className="settings-help">
      <summary>Missing or silent alerts?</summary>
      <p className="hint"><strong>iPhone</strong> · Open RUAB from the Home Screen. In Settings → Notifications → RUAB Sniper, check Lock Screen, Banners and Sounds.</p>
      <p className="hint"><strong>Android</strong> · Allow notifications for your browser in phone settings and for this site in the browser.</p>
      <p className="hint">Also check Focus or Do Not Disturb, then send another test.</p>
    </details>
  </section>;
}

export function SettingsPage() {
  const { pathname } = useLocation();
  const [theme, setThemeState] = useState<ThemePref>(getTheme);
  const [showLink, setShowLink] = useState(false);

  async function shareApp() {
    haptic("tap");
    const url = window.location.origin;
    if (navigator.share) {
      try {
        await navigator.share({ title: "RUAB Sniper", text: "Track Rutgers courses and get seat alerts.", url });
        return;
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      showToast("Link copied", "success");
      setShowLink(false);
    } catch {
      setShowLink(true);
    }
  }

  return <div className="settings-page">
    <PageHeader title="Settings" />
    <div className="settings-grid">
      <AlertsPanel active={pathname === "/settings"} />
      <section className="card">
        <h2><svg className="setting-symbol" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 3v18M16 6v12M19 9v6"/></svg>Appearance</h2>
        <div className="segmented theme-options" role="group" aria-label="Color theme">
          {themeOptions.map(opt => (
            <button key={opt.value} className={theme === opt.value ? "active" : ""}
              aria-pressed={theme === opt.value}
              onClick={() => { setTheme(opt.value); setThemeState(opt.value); }}>{opt.label}</button>
          ))}
        </div>
        <p className="hint">{theme === "oled" ? "Black background with subtle color accents." :
          "System uses Light or OLED based on your device setting."}</p>
      </section>
      <section className="card">
        <h2><svg className="setting-symbol" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V2m-4 4 4-4 4 4M6 10H4v11h16V10h-2"/></svg>Share RUAB Sniper</h2>
        <p className="hint">The link includes only the app address.</p>
        <button className="btn btn-secondary" onClick={shareApp}>Share app</button>
        {showLink && <label className="hint">Select and copy this link
          <input className="input" readOnly value={window.location.origin} onFocus={e => e.target.select()} />
        </label>}
      </section>
      <section className="card">
        <h2><svg className="setting-symbol" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 9a8 8 0 1 0 0 6M20 4v5h-5"/></svg>App updates</h2>
        <p className="hint">Version {APP_VERSION}</p>
        <button className="btn btn-secondary" onClick={() => window.location.replace(`/settings?refresh=${Date.now()}`)}>
          Refresh app
        </button>
      </section>
      <section className="card">
        <h2><svg className="setting-symbol" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 1 0 16 0V6M4 12a8 3 0 1 0 16 0"/></svg>Your data</h2>
        <p className="hint">A random browser ID links your snipes and alerts. Your schedule stays on this device. RUAB doesn’t need your Rutgers login.</p>
        <p className="hint">Clearing site data or switching browsers can disconnect you from your saved snipes.</p>
      </section>
    </div>
  </div>;
}
