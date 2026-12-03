import { useCallback, useEffect, useState } from "react";
import {
  addScheduleBlock,
  createSchedule,
  deleteSchedule,
  getActiveScheduleId,
  listSchedules,
  loadMySchedule,
  removeScheduleBlock,
  renameSchedule,
  restoreSchedules,
  setActiveScheduleId,
  type ScheduleBlock,
  type ScheduleSet,
} from "../lib/schedule";
import { DAY_LABELS, formatMilitaryTime, parseTimeToMilitary } from "../lib/time";
import { CAMPUS_PICKER_OPTIONS } from "../lib/campus";
import { ScreenshotImport } from "../components/ScreenshotImport";
import { haptic } from "../lib/haptics";
import { showToast } from "../lib/toast";
import { PageHeader } from "../components/PageHeader";

const DAYS = ["M", "T", "W", "H", "F"];

export function MySchedulePage() {
  const [schedules, setSchedules] = useState<ScheduleSet[]>([]);
  const [activeId, setActiveId] = useState<string>("");
  const [blocks, setBlocks] = useState<ScheduleBlock[]>([]);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [addMode, setAddMode] = useState<"manual" | "screenshot">("manual");
  const [label, setLabel] = useState("");
  const [day, setDay] = useState("M");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [campus, setCampus] = useState("");
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    setSchedules(listSchedules());
    setActiveId(getActiveScheduleId());
    setBlocks(loadMySchedule());
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const activeSchedule = schedules.find((s) => s.id === activeId);

  function switchTo(id: string) {
    setActiveScheduleId(id);
    setRenaming(false);
    refresh();
  }

  function handleNewSchedule() {
    createSchedule();
    setRenaming(false);
    refresh();
  }

  function startRename() {
    setRenameValue(activeSchedule?.name ?? "");
    setRenaming(true);
  }

  function commitRename() {
    if (activeId) renameSchedule(activeId, renameValue);
    setRenaming(false);
    refresh();
  }

  // Instant delete + an Undo toast, same pattern as unsniping (see
  // WatchesPage/SearchPage) -- no more window.confirm(), which was the one
  // place left in the whole app that broke out to a plain, unstyled browser
  // dialog instead of the app's own UI. Undo restores a full snapshot of
  // the schedule list + active pointer taken right before deleting, rather
  // than recreating just the one deleted schedule -- deleteSchedule()
  // always leaves at least one schedule behind, so deleting your only one
  // auto-creates a blank replacement first, and a create-based "undo"
  // would stack a second one on top of it instead of cleanly reversing.
  function handleDeleteSchedule() {
    if (!activeSchedule) return;
    const priorSets = schedules;
    const priorActiveId = activeId;
    const deletedName = activeSchedule.name;
    deleteSchedule(activeId);
    setRenaming(false);
    refresh();
    haptic("tap");
    showToast(`Deleted "${deletedName}"`, "default", {
      label: "Undo",
      onClick: () => {
        restoreSchedules(priorSets, priorActiveId);
        haptic("confirm");
        refresh();
      },
    });
  }

  function submit() {
    const startMilitary = parseTimeToMilitary(start);
    const endMilitary = parseTimeToMilitary(end);
    if (!label.trim()) return setError('Give it a name, e.g. "CS 111".');
    if (!startMilitary || !endMilitary) return setError('Use a time like "3:50 PM" or "15:50" for both fields.');
    setError(null);
    addScheduleBlock({ label: label.trim(), day, start: startMilitary, end: endMilitary, campus: campus || undefined });
    refresh();
    haptic("confirm");
    showToast(`Added ${label.trim()} to ${activeSchedule?.name ?? "schedule"}`, "success");
    setLabel("");
    setStart("");
    setEnd("");
  }

  function removeBlock(block: ScheduleBlock) {
    removeScheduleBlock(block.id);
    refresh();
    haptic("tap");
    showToast(`Removed ${block.label}`, "default", {
      label: "Undo",
      onClick: () => {
        addScheduleBlock({
          label: block.label,
          day: block.day,
          start: block.start,
          end: block.end,
          courseKey: block.courseKey,
          campus: block.campus,
        });
        haptic("confirm");
        refresh();
      },
    });
  }

  return (
    <div className="schedule-page">
      <PageHeader eyebrow="Plan your semester" title="My schedule" description="Your classes, with room for what's next." />
      <p className="hint">Add your registered classes to filter out conflicts in Search.</p>

      <div className="schedule-tabs">
        {schedules.map((s) => (
          <button
            key={s.id}
            className={`mode-tab ${s.id === activeId ? "active" : ""}`}
            aria-pressed={s.id === activeId}
            style={{ flex: "0 1 auto" }}
            onClick={() => switchTo(s.id)}
          >
            {s.name}
          </button>
        ))}
        <button className="btn-secondary btn btn-small" onClick={handleNewSchedule}>
          + New schedule
        </button>
      </div>

      <div className="schedule-management">
        {renaming ? (
          <input
            className="input"
            style={{ flex: 1 }}
            aria-label="Schedule name"
            value={renameValue}
            autoFocus
            onChange={(e) => setRenameValue(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => e.key === "Enter" && commitRename()}
          />
        ) : (
          <h3 style={{ flex: 1, margin: 0 }}>{activeSchedule?.name}</h3>
        )}
        {!renaming && (
          <button className="btn-secondary btn btn-small" onClick={startRename}>
            Rename
          </button>
        )}
        <button className="btn-danger btn btn-small" onClick={handleDeleteSchedule}>
          Delete schedule
        </button>
      </div>

      <div className="schedule-blocks">
        {blocks.map((item) => (
          <div key={item.id} className="card card-row schedule-block">
            <span className="schedule-day">{DAY_LABELS[item.day]}</span>
            <div style={{ flex: 1 }}>
              <p className="schedule-block-title">{item.label}</p>
              <p className="meta">
                {DAY_LABELS[item.day]} {formatMilitaryTime(item.start)} – {formatMilitaryTime(item.end)}
              </p>
            </div>
            <button className="btn btn-danger btn-small" onClick={() => removeBlock(item)}>
              Remove
            </button>
          </div>
        ))}
        {blocks.length === 0 && <div className="schedule-empty"><h2>A little room to plan.</h2><p>Add your classes below or import a schedule screenshot.</p></div>}
      </div>

      <section className="schedule-add" aria-label="Add classes to schedule">
      <div className="content-heading"><h2>Add your classes</h2></div>
      <div className="mode-tabs">
        <button
          className={`mode-tab ${addMode === "manual" ? "active" : ""}`}
          aria-pressed={addMode === "manual"}
          onClick={() => setAddMode("manual")}
        >
          Add manually
        </button>
        <button
          className={`mode-tab ${addMode === "screenshot" ? "active" : ""}`}
          aria-pressed={addMode === "screenshot"}
          onClick={() => setAddMode("screenshot")}
        >
          Import from screenshot
        </button>
      </div>

      {addMode === "manual" ? (
        <div className="schedule-form">
          <label><span>Course name</span>
          <input
            className="input"
            placeholder="Course name (e.g. CS 111)"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          </label>
          <div className="schedule-days" role="group" aria-label="Day of the week">
            {DAYS.map((d) => (
              <button key={d} className={`day-chip ${day === d ? "active" : ""}`} aria-pressed={day === d} onClick={() => setDay(d)}>
                {DAY_LABELS[d]}
              </button>
            ))}
          </div>
          <div className="schedule-times">
            <label><span>Start time</span>
            <input
              className="input"
              placeholder="Start, e.g. 3:50 PM"
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
            </label><label><span>End time</span>
            <input
              className="input"
              placeholder="End, e.g. 5:10 PM"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
            </label>
          </div>
          <label><span>Campus</span>
          <select className="input" value={campus} onChange={(e) => setCampus(e.target.value)}>
            <option value="">Campus (optional)</option>
            {CAMPUS_PICKER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          </label>
          {error && <p className="error-text">{error}</p>}
          <button className="btn btn-green" onClick={submit}>
            Add to my schedule
          </button>
        </div>
      ) : (
        <ScreenshotImport key={activeId} onImported={refresh} />
      )}
      </section>
    </div>
  );
}
