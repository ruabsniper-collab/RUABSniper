import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { disablePush, enablePush, sendTestNotification, type PushStatus } from "../lib/push";
import { usePushStatus } from "../lib/usePushStatus";
import { getTheme, setTheme, type ThemePref } from "../lib/theme";
import { haptic } from "../lib/haptics";
import { showToast } from "../lib/toast";
import { APP_VERSION } from "../lib/appVersion";
import { PageHeader } from "../components/PageHeader";
import { Sheet } from "../components/Sheet";
import { SettingsIcon, CheckIcon, ChevronRightIcon } from "../components/icons";
import "./settings.css";

const copies: Record<PushStatus, [string, string]> = {
  unsupported: ["Unavailable", "This browser can’t receive push alerts. On iPhone, use Share → Add to Home Screen, then open RUAB from its icon."],
  denied: ["Blocked", "Allow notifications in this site’s browser settings or your device’s notification settings. Return here to check again."],
  unsubscribed: ["Off", "Enable alerts on this device to hear when a sniped section opens."],
  subscribed: ["Enabled", "Tap a seat alert to open WebReg."],
  repair: ["Reconnect", "Reconnect this browser to resume alerts. Your snipes will stay saved."],
};

const themeOptions: { value: ThemePref; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "oled", label: "OLED" },
];

const extraThemes: {
  value: ThemePref;
  label: string;
  desc: string;
  sky: string;
  card: string;
  border: string;
  accent: string;
  open: string;
  closed: string;
  art?: string;
  ink: string;
}[] = [
  {
    value: "super-oled", label: "Super OLED", desc: "Pure black & scarlet glow",
    sky: "#000000", card: "#000000", border: "#383845", accent: "#e00038",
    open: "#00f076", closed: "#ff3b66", ink: "#ffffff",
  },
  {
    value: "midnight", label: "Midnight", desc: "Deep sapphire night",
    sky: "linear-gradient(160deg, #070c18, #121c38)", card: "#121b33", border: "#2c3d66",
    accent: "#cc0033", open: "#42cf7a", closed: "#ff7392", ink: "#eef4ff",
  },
  {
    value: "paper", label: "Paper", desc: "Warm stationery cream",
    sky: "linear-gradient(160deg, #efe6d5, #f8f3e9)", card: "#fbf7ef", border: "#d8ceba",
    accent: "#a80028", open: "#1d6933", closed: "#941932", ink: "#251e17",
  },
  {
    value: "pink", label: "Pink", desc: "Sakura tree & blush",
    sky: "linear-gradient(160deg, #f6bfd6, #fdeaf2)", card: "rgb(255 247 251 / .86)", border: "#e8a2bf",
    accent: "#c2185d", open: "#146a31", closed: "#a81010", art: "/themes/pink-bg-thumb.jpg", ink: "#381024",
  },
  {
    value: "winter", label: "Winter", desc: "Snowman & drifting snow",
    sky: "linear-gradient(160deg, #b8d3ee, #eaf3fc)", card: "rgb(250 253 255 / .88)", border: "#8fb5dc",
    accent: "#125ea3", open: "#0b5231", closed: "#82132e", art: "/themes/winter-bg-thumb.jpg", ink: "#0d2238",
  },
  {
    value: "spring", label: "Spring", desc: "Meadow & floral cards",
    sky: "linear-gradient(160deg, #cbe9d6, #f4fbf0)", card: "rgb(252 255 251 / .9)", border: "#99c9a8",
    accent: "#17723c", open: "#146c38", closed: "#9f1b3a", art: "/themes/spring-bg-thumb.jpg", ink: "#12281b",
  },
];

const themeHints: Record<ThemePref, string> = {
  system: "Follows your device’s appearance, switching between Light and OLED.",
  light: "White cards on a cool gray background.",
  dark: "Charcoal cards with a soft scarlet and violet glow.",
  oled: "Black background with subtle color accents.",
  "super-oled": "Pure black cards and background with electric Rutgers Scarlet accents.",
  midnight: "Deep sapphire night sky with starlight sheen and scarlet accents.",
  paper: "Cream paper, fine ruling and serif headings.",
  pink: "Watercolor cherry blossom tree over a blush sakura sky with frosted cards.",
  winter: "Watercolor snowman & pines scene with drifting snow and frosted cards.",
  spring: "Watercolor cherry blossom branch and wildflower meadow with frosted cards.",
};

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
      <p className="hint"><strong>Android</strong> · Allow notifications for your browser in phone settings and for this site in the browser. For pop-up banners while unlocked, long-press the first RUAB alert → Settings and turn on <strong>Pop on screen</strong> (Pixel) or <strong>Show as pop-up</strong> (Samsung).</p>
      <p className="hint">Also check Focus or Do Not Disturb, then send another test.</p>
    </details>
  </section>;
}

export function SettingsPage() {
  const { pathname } = useLocation();
  const [theme, setThemeState] = useState<ThemePref>(getTheme);
  const [themesOpen, setThemesOpen] = useState(false);
  const activeExtra = extraThemes.find(opt => opt.value === theme);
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
    <PageHeader mark={<SettingsIcon />} title="Settings" />
    <div className="settings-grid">
      <AlertsPanel active={pathname === "/settings"} />
      <section className="card">
        <h2><svg className="setting-symbol" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 3v18M16 6v12M19 9v6"/></svg>Appearance</h2>
        <div className="segmented theme-options" role="group" aria-label="Color theme">
          {themeOptions.map(opt => (
            <button key={opt.value} className={theme === opt.value ? "active" : ""}
              aria-pressed={theme === opt.value}
              onClick={() => { setTheme(opt.value); setThemeState(opt.value); }}>
              <span aria-hidden="true" className="theme-window" data-preview={opt.value} />
              {opt.label}
            </button>
          ))}
        </div>
        <button type="button" className="theme-gallery-trigger" onClick={() => setThemesOpen(true)}
          aria-expanded={themesOpen} aria-haspopup="dialog">
          <span className="theme-gallery-trigger-label">
            <strong>More themes</strong>
            {activeExtra ? <small>{activeExtra.desc}</small> :
              <span className="theme-palette" aria-hidden="true">
                {extraThemes.map(t => <span key={t.value}
                  style={{ background: `linear-gradient(135deg, ${t.card} 50%, ${t.accent} 50%)` }} />)}
              </span>}
          </span>
          <span className="theme-gallery-trigger-value">
            {activeExtra && <span className="theme-swatch-dot" aria-hidden="true"
              style={{ background: `linear-gradient(135deg, ${activeExtra.card} 48%, ${activeExtra.accent} 48%)` }} />}
            <span>{activeExtra ? activeExtra.label : `${extraThemes.length} themes`}</span>
            <span className="theme-gallery-chevron" aria-hidden="true"><ChevronRightIcon /></span>
          </span>
        </button>
        <p className="hint">{themeHints[theme]}</p>
        {themesOpen && (
          <Sheet title="More themes" subtitle="Tap a theme to apply it." onClose={() => setThemesOpen(false)}
            actions={<button type="button" className="btn" onClick={() => setThemesOpen(false)}>Done</button>}>
            <div className="theme-gallery-grid" role="group" aria-label="Extra color themes">
              {extraThemes.map(opt => {
                const selected = theme === opt.value;
                return (
                  <button key={opt.value} type="button" className="theme-preview-card"
                    aria-pressed={selected}
                    onClick={() => { setTheme(opt.value); setThemeState(opt.value); haptic("tap"); }}>
                    <span className="theme-preview-stage" data-preview={opt.value} aria-hidden="true" style={{
                      background: opt.art
                        ? `url(${opt.art}) center bottom / cover no-repeat, ${opt.sky}`
                        : opt.sky,
                    }}>
                      <span className="theme-preview-mini" style={{
                        background: opt.card,
                        borderColor: opt.border,
                        borderLeftColor: opt.open,
                        color: opt.ink,
                      }}>
                        <strong>Biology</strong>
                        <span className="theme-preview-line" />
                        <span className="theme-preview-pills">
                          <b style={{ background: opt.open }} />
                          <b style={{ background: opt.closed }} />
                        </span>
                        <span className="theme-preview-action" style={{ background: opt.accent }} />
                      </span>
                      {selected && <span className="theme-preview-check"><CheckIcon /></span>}
                    </span>
                    <span className="theme-preview-meta">
                      <strong>{opt.label}</strong>
                      <small>{opt.desc}</small>
                    </span>
                  </button>
                );
              })}
            </div>
          </Sheet>
        )}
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
