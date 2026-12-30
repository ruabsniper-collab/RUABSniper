import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Component, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { BottomNav } from "./components/BottomNav";
import { ToastHost } from "./components/ToastHost";
import { NotificationNavigation } from "./components/NotificationNavigation";
import { RegisterPage } from "./pages/RegisterPage";
import { Sheet } from "./components/Sheet";
import { PreviewContext, type Preview } from "./lib/preview";
import "./planner.css";
const WeekPreview = lazy(() => import("./components/WeekPreview"));
const SearchPage = lazy(() => import("./pages/SearchPage").then((m) => ({ default: m.SearchPage })));
const CourseDetailPage = lazy(() => import("./pages/CourseDetailPage").then((m) => ({ default: m.CourseDetailPage })));
const OpenSnipesPage = lazy(() => import("./pages/OpenSnipesPage").then((m) => ({ default: m.OpenSnipesPage })));
const WatchesPage = lazy(() => import("./pages/WatchesPage").then((m) => ({ default: m.WatchesPage })));
const MySchedulePage = lazy(() => import("./pages/MySchedulePage").then((m) => ({ default: m.MySchedulePage })));
const SettingsPage = lazy(() => import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));

// Visited bottom-nav destinations stay mounted instead of being
// swapped in/out by <Routes> -- react-router unmounts whatever page isn't
// the current route match, which was wiping every tab's component state
// (a search query, its results, open filters) the moment you switched to
// another tab and back. That's not how tabs are supposed to behave -- the
// original Expo app's bottom tab navigator kept every tab's screen alive in
// the background for exactly this reason, and this restores the same
// behavior: each tab's own useState survives switching away and back,
// because the component itself never unmounts, it's just hidden with CSS.
//
// CourseDetail/Register aren't tabs -- they're a real navigation stack
// reached *from* Search, so they still go through normal routing (mount
// fresh per param, real back-button semantics), rendered on top of the
// hidden tabs when their path matches.
const TABS = [
  { path: "/", Page: SearchPage },
  { path: "/watches", Page: WatchesPage },
  { path: "/schedule", Page: MySchedulePage },
  { path: "/settings", Page: SettingsPage },
];

// A bad chunk after a deployment or a failed view shouldn't strand the
// other tabs. Reload only on request, never during a schedule edit.
class PageBoundary extends Component<{children: ReactNode}, {failed: boolean}> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <section className="card" role="alert">
      <h2>This page couldn’t load</h2>
      <p className="hint">Check your connection and reload to get the latest version.</p>
      <button className="btn" onClick={() => window.location.reload()}>Reload app</button>
    </section>;
  }
}

function TabSkeleton() {
  return (
    <div className="tab-skeleton" role="status" aria-label="Loading">
      <div className="skeleton-row tab-skeleton-title" />
      <div className="tab-skeleton-chips">
        <div className="skeleton-row" />
        <div className="skeleton-row" />
        <div className="skeleton-row" />
      </div>
      <div className="skeleton-row tab-skeleton-card" />
    </div>
  );
}

export default function App() {
  const { pathname, search } = useLocation();
  const [preview, setPreview] = useState<Preview | null>(null);
  const main = useRef<HTMLElement>(null);
  const tabScroll = useRef(new Map<string, number>());
  const onStackPage = pathname.startsWith("/course/") || pathname === "/register" || pathname === "/watches/open";
  const pathRef = useRef(pathname);
  const stackRef = useRef(onStackPage);
  pathRef.current = pathname;
  stackRef.current = onStackPage;
  // Save window scroll position per tab and restore it on tab switch.
  useEffect(() => {
    const onScroll = () => {
      if (!stackRef.current) tabScroll.current.set(pathRef.current, window.scrollY);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useLayoutEffect(() => {
    setPreview(null);
    window.scrollTo({ top: tabScroll.current.get(pathname) ?? 0, behavior: "instant" as ScrollBehavior });
  }, [pathname, search]);
  const [visitedTabs, setVisitedTabs] = useState(() => new Set(TABS.some((tab) => tab.path === pathname) ? [pathname, "/watches"] : []));
  useEffect(() => {
    if (TABS.some((tab) => tab.path === pathname)) {
      setVisitedTabs((visited) => visited.has(pathname) && visited.has("/watches") ? visited : new Set([...visited, pathname, "/watches"]));
    }
  }, [pathname]);

  return (
    <>
      <NotificationNavigation />
      <PreviewContext.Provider value={setPreview}>
      <main className="app-main" ref={main}>
        {!onStackPage && !TABS.some(tab => tab.path === pathname) && <Navigate to="/" replace />}
        {TABS.filter(({ path }) => visitedTabs.has(path) || pathname === path).map(({ path, Page }) => (
          <div key={path} className="page-surface" style={{ display: !onStackPage && pathname === path ? "block" : "none" }}>
            <Suspense fallback={<TabSkeleton />}>
              <PageBoundary><Page /></PageBoundary>
            </Suspense>
          </div>
        ))}
        {onStackPage && (
          <Suspense fallback={<TabSkeleton />}>
            <div className="page-surface stack-page" key={pathname}><PageBoundary><Routes>
              <Route path="/course/:courseId" element={<CourseDetailPage />} />
              <Route path="/register" element={<RegisterPage key={search} />} />
              <Route path="/watches/open" element={<OpenSnipesPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes></PageBoundary></div>
          </Suspense>
        )}
      </main>
      </PreviewContext.Provider>
      {preview && <Sheet title={preview.section ? "Schedule preview" : "Your week"}
        subtitle={preview.section && preview.section.courses.title + " · Section " + preview.section.section_number}
        onClose={() => setPreview(null)}>
        <PageBoundary><Suspense fallback={<div role="status" aria-label="Loading week" className="skeleton-row" />}>
          <WeekPreview {...preview} />
        </Suspense></PageBoundary>
      </Sheet>}
      <ToastHost />
      <BottomNav />
    </>
  );
}
