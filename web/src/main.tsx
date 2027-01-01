import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { applyTheme, getTheme } from "./lib/theme";
import { restoreNotificationOnLaunch } from "./lib/notificationNavigation";
import { traceNotification } from "./lib/notificationTrace";
import { guessCurrentTerm, loadTermPreference } from "./lib/term";
import { getSearchAvailability } from "./lib/availability";
import "@fontsource-variable/space-grotesk/index.css";
import "./styles.css";

// The data-theme attribute itself was already set (if any) by the inline
// script in index.html <head>, before first paint. This just brings the
// theme-color meta tag and the system-preference listener up to speed —
// see lib/theme.ts.
applyTheme(getTheme());

// Register the service worker as early as possible so a push subscription
// (created later, from Settings) always has a controller to attach to. Safe
// to no-op on browsers without support — see lib/push.ts's pushSupported().
// NotificationNavigation handles warm resumes; bootstrap restores a tapped
// section before mounting the router if the installed app opens at home.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch((err) => {
    console.warn("[sw] registration failed:", err);
  });
}

// Start routing code in parallel with the service worker's launch-intent check.
if (location.pathname === "/" && !document.hidden) void import("./pages/SearchPage").catch(() => {});

void restoreNotificationOnLaunch().finally(() => {
  traceNotification("app-start", window.location.href);
  // Start the catalog alongside the search UI. Notification deep links
  // must get to WebReg without competing with a full semester download.
  if (window.location.pathname === "/" && !document.hidden) {
    const term = loadTermPreference() ?? guessCurrentTerm();
    void import("./lib/catalogSnapshot").then(({ warmCatalogSnapshot }) => warmCatalogSnapshot(term)).catch(() => {});
    // Fetch seats while the lazy Search page and catalog are getting ready.
    void getSearchAvailability(term).catch(() => {});
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </StrictMode>,
  );
});
