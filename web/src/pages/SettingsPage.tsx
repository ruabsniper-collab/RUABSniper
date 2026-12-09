import { useEffect, useState } from "react";
import { disablePush, enablePush, getPushStatus, sendTestNotification, type PushStatus } from "../lib/push";
import { getTheme, setTheme, type ThemePref } from "../lib/theme";
import { haptic } from "../lib/haptics";
import { showToast } from "../lib/toast";
import { APP_VERSION } from "../lib/appVersion";
import { PageHeader } from "../components/PageHeader";

const STATUS_COPY: Record<PushStatus, string> = {
  unsupported: "This browser doesn't support push notifications.",
  denied: "Notifications are blocked for this site — re-enable them in your browser's site settings.",
  unsubscribed: "Not enabled yet.",
  subscribed: "Enabled for this browser. Send a test to check delivery on this device.",
};

const THEME_OPTIONS: { value: ThemePref; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export function SettingsPage() {
  const [status, setStatus] = useState<PushStatus | "checking">("checking");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testSent, setTestSent] = useState(false);
  const [cooldown, setCooldown] = useState(false);
  const [theme, setThemeState] = useState<ThemePref>(getTheme());

  useEffect(() => {
    const refresh = () => { getPushStatus().then(setStatus).catch(() => setError("Couldn't check notification settings.")); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  useEffect(() => {
    if (!cooldown) return;
    const timer = window.setTimeout(() => setCooldown(false), 30_000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  async function handleTest() {
    setTesting(true);
    setTestSent(false);
    setError(null);
    try {
      await sendTestNotification();
      setTestSent(true);
      setCooldown(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send the test.");
    } finally {
      setTesting(false);
    }
  }

  function handleThemeChange(pref: ThemePref) {
    setTheme(pref);
    setThemeState(pref);
  }

  async function handleEnable() {
    setBusy(true);
    setError(null);
    try {
      await enablePush();
      setStatus(await getPushStatus());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't enable notifications");
    } finally {
      setBusy(false);
    }
  }

  async function handleDisable() {
    setBusy(true);
    setError(null);
    try {
      await disablePush();
      setStatus(await getPushStatus());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't disable notifications");
    } finally {
      setBusy(false);
    }
  }

  // navigator.share() opens the OS's own share sheet (Messages/iMessage,
  // WhatsApp, copy link, etc.) -- the whole reason this app exists right
  // now is to be shared with friends, so this closes the loop instead of
  // making someone manually copy the URL out of their address bar.
  // Desktop Firefox and a few others don't implement it at all, so this
  // falls back to just copying the link, same shape as RegisterPage's
  // "Copy index" -- always some visible confirmation, never a silent no-op.
  async function shareApp() {
    haptic("tap");
    const shareData = {
      title: "RUAB Sniper",
      text: "Get a push the instant a closed Rutgers class opens up.",
      url: window.location.origin,
    };
    if (navigator.share) {
      try {
        await navigator.share(shareData);
      } catch (e) {
        // AbortError just means they closed the share sheet without
        // picking anything -- not a failure worth surfacing.
        if (e instanceof Error && e.name !== "AbortError") {
          showToast("Couldn't open the share sheet");
        }
      }
    } else {
      try {
        await navigator.clipboard.writeText(shareData.url);
        showToast("Link copied!", "success");
      } catch {
        // Clipboard access can fail too (permissions, insecure context,
        // an unfocused document) -- this branch only runs on a browser
        // that also lacks navigator.share, so there's no second fallback
        // left; at least say so instead of silently doing nothing.
        showToast(`Couldn't copy — the link is ${shareData.url}`);
      }
    }
  }

  return (
    <div className="settings-page">
      <PageHeader title="Settings" />
      <div className="settings-grid">
      <div className="card">
        <h3>Appearance</h3>
        <p className="hint">"System" follows your phone/browser's own light or dark setting.</p>
        <div className="segmented" style={{ marginTop: 8 }}>
          {THEME_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              className={theme === opt.value ? "active" : ""}
              aria-pressed={theme === opt.value}
              onClick={() => handleThemeChange(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="card">
        <h3>Seat-open notifications</h3>
        <p className="hint">{status === "checking" ? "Checking…" : STATUS_COPY[status]}</p>
        {error && <p className="error-text" role="alert">{error}</p>}
        {status === "unsubscribed" && (
          <button className="btn" style={{ marginTop: 8 }} onClick={handleEnable} disabled={busy}>
            Enable notifications
          </button>
        )}
        {status === "subscribed" && (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 8, marginTop: 8 }}>
          <button className="btn" onClick={handleTest} disabled={busy || testing || cooldown}>
            {testing ? "Sending…" : cooldown ? "Wait 30 seconds to test again" : "Send test notification"}
          </button>
          <button className="btn btn-secondary" onClick={handleDisable} disabled={busy || testing}>
            Turn off notifications
          </button>
          </div>
        )}
        {testSent && <p className="hint" role="status" style={{ marginTop: 8 }}>Test sent. Check your notification panel for “RUAB Sniper test notification.” Delivery to your screen isn't confirmed automatically.</p>}
        <p className="hint" style={{ marginTop: 8 }}>
          No test notification? On Android, allow notifications for your browser in phone Settings.
          On iPhone, check Settings → Notifications → RUAB Sniper. If it arrives silently, check
          Focus / Do Not Disturb and notification sound and banner settings.
        </p>
        <p className="hint" style={{ marginTop: 8 }}>
          On iPhone, real push only works after you "Add to Home Screen" first (Share → Add to Home
          Screen) — a regular Safari tab can't receive push. Everything else works fine either way.
        </p>
      </div>

      <div className="card">
        <h3>What this app stores</h3>
        <p className="hint">
          No Rutgers account, no NetID, no password — ever. A random id for this browser is used only to
          remember what you're sniping and where to send notifications. Your "My Schedule" list stays on
          this device only.
        </p>
      </div>

      <div className="card">
        <h3>Share this app</h3>
        <p className="hint">Know someone else fighting for a seat? Send them the link.</p>
        <button className="btn" style={{ marginTop: 8 }} onClick={shareApp}>
          Invite a friend
        </button>
      </div>
      <div className="card settings-update">
        <h3>App updates</h3>
        <p className="hint">Version {APP_VERSION}</p>
        <button className="btn btn-secondary" style={{ marginTop: 8 }} onClick={() => window.location.replace(`/settings?refresh=${Date.now()}`)}>
          Refresh app
        </button>
        <p className="hint" style={{ marginTop: 8 }}>Reload the latest version. Your saved snipes stay on this device.</p>
      </div>
      </div>
    </div>
  );
}
