import { PreviewContext } from "../lib/preview";
import { lazy, useContext, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import {
  createSchedule, deleteSchedule, getActiveScheduleId, listSchedules,
  removeScheduleBlock, renameSchedule, restoreDeletedSchedule, restoreScheduleBlock,
  scheduleBlocksByDay, setActiveScheduleId, type ScheduleBlock, type ScheduleSet,
} from "../lib/schedule";
import { DAY_LABELS, DAY_NAMES, formatMilitaryTime } from "../lib/time";
import { CAMPUS_PICKER_OPTIONS, normalizeCampusName } from "../lib/campus";
import { Sheet } from "../components/Sheet";
import { haptic } from "../lib/haptics";
import { showToast } from "../lib/toast";
import { CalendarIcon, ClockIcon, SettingsIcon } from "../components/icons";
import { PageHeader } from "../components/PageHeader";
import { ScheduleEditor } from "../components/ScheduleEditor";
import "../components/week.css";
import "./schedule.css";

const loadPlanner = ()=>import("../components/PlanSheet");
const PlanSheet = lazy(loadPlanner);
const ScreenshotImport = lazy(() => import("../components/ScreenshotImport").then(m => ({ default: m.ScreenshotImport })));


export function MySchedulePage() {
  const [planning,setPlanning] = useState(false);
  const preview = useContext(PreviewContext);
  const { pathname } = useLocation();
  const [schedules, setSchedules] = useState<ScheduleSet[]>([]);
  const [activeId, setActiveId] = useState("");
  const [storageError, setStorageError] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [addMode, setAddMode] = useState<"manual" | "screenshot">("screenshot");
  const addRef = useRef<HTMLElement>(null);

  const refresh = useCallback(() => {
    try {
      const sets = listSchedules();
      setSchedules(sets);
      setActiveId(getActiveScheduleId(sets));
      setStorageError(false);
    } catch { setStorageError(true); }
  }, []);

  // Search can select another schedule while this tab stays mounted.
  useEffect(() => {
    if (pathname !== "/schedule") return;
    setAddMode("screenshot");
    refresh();
    // Warm just the UI on this tab. Fetch snipes only when the planner opens.
    const warm = window.setTimeout(()=>void loadPlanner().catch(()=>{}), 250);
    function onStorage(e: StorageEvent) {
      if (!e.key || e.key === "ruabsniper:scheduleSets" || e.key === "ruabsniper:activeScheduleId") refresh();
    }
    window.addEventListener("storage", onStorage);
    return () => {
      clearTimeout(warm);
      window.removeEventListener("storage", onStorage);
    };
  }, [pathname, refresh]);

  useEffect(() => { setEditing(null); setRenaming(false); }, [activeId]);

  const active = schedules.find(s => s.id === activeId);
  if (storageError) return <div className="schedule-page">
    <PageHeader mark={<CalendarIcon />} title="My schedule" />
    <p role="alert">Your schedule couldn’t be saved or opened. Check browser storage, then try again.</p>
    <button className="btn" onClick={refresh}>Try again</button>
  </div>;
  if (!active) return <div className="skeleton-row" aria-label="Loading schedule" />;

  function change(action: () => void) {
    try {
      action();
      refresh();
    } catch { setStorageError(true); }
  }

  function handleDeleteSchedule(schedule: ScheduleSet) {
    const index = schedules.indexOf(schedule);
    const next = deleteSchedule(schedule.id);
    haptic("tap");
    showToast(`Deleted ${schedule.name}`, "default", {
      label: "Undo",
      onClick: () => {
        restoreDeletedSchedule(schedule, index, schedules.length === 1 ? next[0] : undefined);
        haptic("confirm");
        refresh();
      },
    });
  }

  function removeBlock(block: ScheduleBlock) {
    removeScheduleBlock(block.id, activeId);
    setEditing(null);
    haptic("tap");
    showToast(`Removed ${block.label}`, "default", {
      label: "Undo",
      onClick: () => {
        restoreScheduleBlock(activeId, block);
        haptic("confirm");
        refresh();
      },
    });
  }

  const agenda = scheduleBlocksByDay(active.blocks);
  const online = active.blocks.filter(b=>b.asynchronous);
  const count = active.blocks.length;
  const timedCount = count - online.length;
  return (
    <div className="schedule-page">
      <PageHeader mark={<CalendarIcon />} title="My schedule"
        action={count > 0 && <button className="btn" onClick={() => {
          addRef.current?.focus({ preventScroll: true });
          addRef.current?.scrollIntoView({ block: "start" });
        }}>+ Add class</button>} />
      <div className="schedule-tabs" role="group" aria-label="Schedules">
        {schedules.map(s => (
          <button key={s.id} className={s.id === activeId ? "mode-tab active" : "mode-tab"}
            aria-pressed={s.id === activeId} onClick={() => change(() => setActiveScheduleId(s.id))}>
            {s.name}
          </button>
        ))}
        <button className="btn-secondary btn btn-small" onClick={() => change(() => createSchedule())}>+ New schedule</button>
      </div>
      <section className="agenda-overview" aria-labelledby="active-schedule-name">
        <h2 id="active-schedule-name">{active.name}</h2>
        {timedCount > 0 && !renaming && <div className="agenda-strip" role="group" aria-label="Jump to a day">
          {Array.from(agenda.has("S") || agenda.has("U") ? "MTWHFSU" : "MTWHF", day => {
            const meetings = agenda.get(day) ?? [];
            return <button key={day} disabled={!meetings.length}
              aria-label={`${DAY_NAMES[day]}, ${meetings.length} ${meetings.length === 1 ? "meeting" : "meetings"}`}
              onClick={() => {
                const heading = document.getElementById("agenda-" + day);
                heading?.focus({ preventScroll: true });
                heading?.scrollIntoView({ block: "start" });
              }}>
              {DAY_LABELS[day]}
              <span aria-hidden="true">{meetings.map(m => <i key={m.id} data-campus={normalizeCampusName(m.campus)} />)}</span>
            </button>;
          })}
        </div>}
        <div className="schedule-management">
          {renaming ? <form className="agenda-rename" onSubmit={e => {
            e.preventDefault();
            if (!renameValue.trim()) return;
            change(() => renameSchedule(activeId, renameValue));
            setRenaming(false);
          }}>
            <input className="input" aria-label="Schedule name" value={renameValue} autoFocus
              onChange={e => setRenameValue(e.target.value)} onKeyDown={e => { if (e.key === "Escape") setRenaming(false); }} />
            <button className="btn btn-small" type="submit" disabled={!renameValue.trim()}>Save</button>
            <button className="agenda-link" type="button" onClick={() => setRenaming(false)}>Cancel</button>
          </form> : <>
            <p className="agenda-count">
              {timedCount > 0 && <>{timedCount} {timedCount === 1 ? "meeting" : "meetings"} · {agenda.size} {agenda.size === 1 ? "day" : "days"}</>}
              {timedCount > 0 && online.length > 0 && " · "}
              {online.length > 0 && <>{online.length} async</>}
              {!count && "No classes added"}
            </p>
            <button className="agenda-link" onClick={() => { setRenameValue(active.name); setRenaming(true); }}>Rename</button>
            <button className="agenda-link agenda-remove" aria-label={`Delete schedule ${active.name}`}
              onClick={() => change(() => handleDeleteSchedule(active))}>Delete schedule</button>
          </>}
        </div>
        <div className="schedule-actions">
          {count > 0 && <button type="button" aria-haspopup="dialog" onClick={() => preview({})}>
            <span className="schedule-action-icon" aria-hidden="true"><CalendarIcon /></span>Week view
          </button>}
          <button type="button" aria-haspopup="dialog" onClick={() => setPlanning(true)}>
            <span className="schedule-action-icon" aria-hidden="true"><SettingsIcon /></span>Build a schedule
          </button>
        </div>
      </section>
      <div className={count ? "agenda-layout" : "agenda-start"}>
        {planning && pathname === "/schedule" && <Suspense fallback={<Sheet title="Build a schedule" onClose={() => setPlanning(false)}>
          <p role="status">Loading planner…</p>
        </Sheet>}>
          <PlanSheet schedules={schedules} close={()=>{setPlanning(false);refresh();}} />
        </Suspense>}
        {count > 0 && <div className="schedule-blocks">

          {Array.from(agenda, ([day, meetings]) => <section key={day} className="agenda-day">
            <h2 id={"agenda-" + day} tabIndex={-1}>{DAY_NAMES[day]}</h2>
            {meetings.map(item => {
              const location = normalizeCampusName(item.campus);
              const campus = CAMPUS_PICKER_OPTIONS.find(option => option.value === location)?.label ?? item.campus;
              const time = `${formatMilitaryTime(item.start)} – ${formatMilitaryTime(item.end)}`;
              const conflict = meetings.some(other => other !== item && item.start < other.end && other.start < item.end);
              return <div className="agenda-entry" data-campus={location} key={item.id}>
                <div className="agenda-meeting">
                  <button className="agenda-meeting-edit" aria-expanded={editing === item.id}
                    aria-label={`Edit ${item.label}, ${DAY_NAMES[day]}, ${time}${campus ? ", " + campus : ""}${conflict ? ", time conflict" : ""}`}
                    onClick={() => setEditing(editing === item.id ? null : item.id)}>
                    <span className="agenda-info">
                      <strong>{item.label}</strong>
                      <span className="agenda-meta">
                        <span className="agenda-time"><span aria-hidden="true"><ClockIcon /></span>{time}</span>
                        {campus && <span className="agenda-campus">{campus}</span>}
                      </span>
                      {conflict && <span className="agenda-collision">Time conflict</span>}
                    </span>
                    <span className="agenda-edit-label">{editing === item.id ? "Close" : "Edit"}</span>
                  </button>
                  <button className="agenda-delete" aria-label={`Remove ${item.label}, ${DAY_NAMES[day]}, ${time}`}
                    onClick={() => change(() => removeBlock(item))}>
                    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>
                    </svg>
                  </button>
                </div>
                {editing === item.id && <ScheduleEditor scheduleId={activeId} block={item}
                  onSaved={() => { setEditing(null); refresh(); }} onCancel={() => setEditing(null)} />}
              </div>;
            })}
          </section>)}
          {online.length>0 && <section className="agenda-day">
            <h2>Online · No fixed time</h2>
            {online.map(item=><div className="agenda-entry" data-campus="ONLINE" key={item.id}>
              <div className="agenda-meeting">
                <span className="agenda-info"><strong>{item.label}</strong></span>
                <button className="agenda-link agenda-remove" aria-label={"Remove "+item.label}
                  onClick={()=>change(()=>removeBlock(item))}>Remove</button>
              </div>
            </div>)}
          </section>}
        </div>}
        <section ref={addRef} tabIndex={-1} className="schedule-add" aria-label="Add classes to schedule">
          <div className="content-heading"><h2>{count ? "Add a class" : "Add your first class"}</h2></div>
          <div className="mode-tabs" role="group" aria-label="Add classes">
            <button className={addMode === "screenshot" ? "mode-tab active" : "mode-tab"} aria-pressed={addMode === "screenshot"}
              onClick={() => setAddMode("screenshot")}>Import schedule</button>
            <button className={addMode === "manual" ? "mode-tab active" : "mode-tab"} aria-pressed={addMode === "manual"}
              onClick={() => setAddMode("manual")}>Add manually</button>
          </div>
          <div hidden={addMode !== "manual"}>
            <ScheduleEditor key={activeId} scheduleId={activeId} onSaved={refresh} />
          </div>
          <div hidden={addMode !== "screenshot"}>
            <Suspense fallback={<p role="status">Loading import…</p>}>
              <ScreenshotImport key={activeId} visible={addMode === "screenshot"} scheduleId={activeId} onImported={refresh} />
            </Suspense>
          </div>
        </section>
      </div>
    </div>
  );
}
