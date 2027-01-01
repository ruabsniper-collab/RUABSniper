import { useEffect, useState, type PointerEvent } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { SearchIcon, TargetIcon, CalendarIcon, SettingsIcon } from "./icons";
import { subscribeOpenSnipeCount } from "../lib/watchStatus";

// Mirrors the mobile app's 4-tab bottom bar (see the old
// mobile/src/navigation/RootNavigator.tsx) — "/" covers the Search ->
// CourseDetail -> Register flow, all nested under one nav item like the
// mobile app's SearchStack was.
const TABS = [
  { to: "/", end: true, label: "Search", Icon: SearchIcon },
  { to: "/watches", end: false, label: "Snipes", Icon: TargetIcon },
  { to: "/schedule", end: false, label: "My Schedule", Icon: CalendarIcon },
  { to: "/settings", end: false, label: "Settings", Icon: SettingsIcon },
];

function preloadTab(to: string) {
  if (to === "/schedule") void import("../pages/MySchedulePage").catch(() => {});
  if (to === "/watches") void import("../pages/WatchesPage").catch(() => {});
  if (to === "/settings") void import("../pages/SettingsPage").catch(() => {});
  if (to === "/") void import("../pages/SearchPage").catch(() => {});
}

export function BottomNav() {
  const { pathname, state } = useLocation();
  const courseParent = state?.fromSnipes ? "/watches" : "/";
  // Published by WatchesPage, which polls continuously once mounted
  // regardless of which tab is active -- see its own comment -- so this
  // dot stays live even while you're sitting on a different tab.
  const [openSnipeCount, setOpenSnipeCount] = useState(0);
  useEffect(() => subscribeOpenSnipeCount(setOpenSnipeCount), []);

  function placeHighlight(event: PointerEvent<HTMLElement>) {
    const dock = event.currentTarget;
    const bounds = dock.getBoundingClientRect();
    dock.style.setProperty("--glass-light-x", `${event.clientX - bounds.left}px`);
    dock.style.setProperty("--glass-light-y", `${event.clientY - bounds.top}px`);
  }

  return (
    <nav className="bottom-nav" aria-label="Main navigation"
      onPointerDown={placeHighlight}
      onPointerMove={event => {
        if (event.pointerType === "mouse" || event.buttons) placeHighlight(event);
      }}
      onPointerLeave={event => {
        event.currentTarget.style.removeProperty("--glass-light-x");
        event.currentTarget.style.removeProperty("--glass-light-y");
      }}>
      {TABS.map(({ to, end, label, Icon }) => (
        <NavLink key={to} to={to} end={end}
          className={({ isActive }) => isActive || to === courseParent && pathname.startsWith("/course/") || to === "/watches" && pathname === "/register" ? "active" : ""}
          onPointerDown={() => preloadTab(to)} onFocus={() => preloadTab(to)}
          aria-label={to === "/watches" && openSnipeCount ? `Snipes, ${openSnipeCount} open` : label}
          onClick={(event) => {
          if (pathname !== to || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          window.scrollTo({
            top: 0,
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
          });
        }}>
          <span className="nav-icon">
            <Icon />
            {to === "/watches" && openSnipeCount > 0 && <span className="nav-badge" />}
          </span>
          <span>{label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
