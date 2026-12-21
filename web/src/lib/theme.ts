// Color theme preference. The actual color tokens live in
// styles.css as CSS variables; this decides which preference is
// active, persists the choice, and keeps the browser-chrome `theme-color`
// meta tag matching. The very first application (so there's no flash of the
// wrong theme before React even mounts) happens in an inline script in
// index.html <head> -- keep STORAGE_KEY in sync with that script if it ever
// changes.

export type ThemePref = "system" | "light" | "dark" | "oled";

const STORAGE_KEY = "ruabsniper:theme";
const LIGHT_THEME_COLOR = "#cc0033";
const DARK_THEME_COLOR = "#111116";

let systemMediaQuery: MediaQueryList | null = null;

function applyPalette(theme: Exclude<ThemePref, "system">): void {
  document.documentElement.dataset.theme = theme;
  document.getElementById("theme-color-meta")?.setAttribute("content",
    theme === "oled" ? "#000000" : theme === "dark" ? DARK_THEME_COLOR : LIGHT_THEME_COLOR);
}

export function getTheme(): ThemePref {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === "light" || stored === "dark" || stored === "oled" ? stored : "system";
  } catch { return "system"; }
}

export function applyTheme(pref: ThemePref): void {
  systemMediaQuery?.removeEventListener("change", onSystemChange);
  systemMediaQuery = null;
  if (pref === "system") {
    systemMediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    systemMediaQuery.addEventListener("change", onSystemChange);
    onSystemChange();
  } else {
    applyPalette(pref);
  }
}

function onSystemChange(): void {
  applyPalette(systemMediaQuery?.matches ? "oled" : "light");
}

export function setTheme(pref: ThemePref): void {
  try { localStorage.setItem(STORAGE_KEY, pref); } catch { /* Still apply the theme for this visit. */ }
  applyTheme(pref);
}
