// Color theme preference. The actual color tokens live in
// styles.css as CSS variables; this decides which preference is
// active, persists the choice, and keeps the browser-chrome `theme-color`
// meta tag matching. The very first application (so there's no flash of the
// wrong theme before React even mounts) happens in an inline script in
// index.html <head> -- keep STORAGE_KEY and THEME_COLORS in sync with that
// script if either ever changes.

export type ThemePref =
  | "system"
  | "light"
  | "dark"
  | "oled"
  | "super-oled"
  | "midnight"
  | "paper"
  | "pink"
  | "winter"
  | "spring";

type ConcreteTheme = Exclude<ThemePref, "system">;

const STORAGE_KEY = "ruabsniper:theme";

const THEME_COLORS: Record<ConcreteTheme, string> = {
  light: "#f4f5f8",
  dark: "#111116",
  oled: "#000000",
  "super-oled": "#000000",
  midnight: "#070c18",
  paper: "#f3ede1",
  pink: "#f9cfe0",
  winter: "#9ec0e6",
  spring: "#b9e4c9",
};

const VALID_THEMES = new Set<string>(Object.keys(THEME_COLORS));

let systemMediaQuery: MediaQueryList | null = null;

function applyPalette(theme: ConcreteTheme): void {
  const color = THEME_COLORS[theme];
  document.documentElement.dataset.theme = theme;
  // Keep inline html background in sync with the initial pre-paint script in index.html.
  document.documentElement.style.backgroundColor = color;
  // Replace the meta node rather than only mutating `content` so iOS PWAs repaint immediately.
  const previous = document.getElementById("theme-color-meta");
  const next = document.createElement("meta");
  next.id = "theme-color-meta";
  next.name = "theme-color";
  next.content = color;
  if (previous) previous.replaceWith(next);
  else document.head.appendChild(next);
}

export function getTheme(): ThemePref {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored && VALID_THEMES.has(stored) ? (stored as ConcreteTheme) : "system";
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
