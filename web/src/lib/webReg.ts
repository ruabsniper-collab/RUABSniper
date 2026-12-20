import type { Term } from "./term";

/** Rutgers' own registration links use term code + year, e.g. 12027 for Spring 2027. */
export function buildWebRegUrl(index: string, term?: Term | null): string | null {
  if (!/^\d{4,6}$/.test(index) || !term || !Number.isInteger(term.year) || term.year < 1000 || term.year > 9999 ||
      ![0, 1, 7, 9].includes(term.code)) return null;
  const url = new URL("https://sims.rutgers.edu/webreg/editSchedule.htm");
  url.searchParams.set("login", "cas");
  url.searchParams.set("semesterSelection", `${term.code}${term.year}`);
  url.searchParams.set("indexList", index);
  return url.href;
}

// Only installed mobile apps need to leave their standalone browser window.
// Keep the original HTTPS URL intact, including zero-padded semester and index.
export function webRegHandoff(url: string, standalone: boolean, ua: string, touchPoints: number): string | null {
  if (!standalone || !url.startsWith("https://sims.rutgers.edu/webreg/editSchedule.htm?") || /[#;]/.test(url)) return null;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) {
    // Best effort. iOS does not expose a general default-browser API to PWAs.
    return "x-safari-" + url;
  }
  if (/Android/.test(ua)) {
    // Avoid pinning to Chrome. Let Android resolve the HTTPS handler.
    return "intent:" + url.slice("https:".length) +
      "#Intent;scheme=https;action=android.intent.action.VIEW;S.browser_fallback_url=" +
      encodeURIComponent(url) + ";end";
  }
  return null;
}
