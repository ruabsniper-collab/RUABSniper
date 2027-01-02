import { MIN_TRAVEL, TRAVEL_OPTIONS } from "../lib/campus";
import { useState } from "react";
import { CREDITS_OPTIONS, LOCATION_OPTIONS } from "../lib/courses";
import { DAY_LABELS, formatMilitaryTime, parseTimeToMilitary } from "../lib/time";
import type { CatalogOptions } from "../lib/catalogOptions";
import type { ScheduleSet } from "../lib/schedule";
import type { AvailabilityFilter } from "../lib/availability";
import { ChevronDownIcon, CloseIcon, SettingsIcon, StarIcon } from "./icons";

export type CourseFilterValues = {
  availability: AvailabilityFilter;
  minGpa: number | null; minGradeCount: number; sortByGpa: boolean;
  subjectCode: string; coreCodes: string[]; minRating: number | null; minRatingCount: number;
  creditsFilter: number | null; includeUnrated: boolean; requireRmpMatch: boolean; sortByRating: boolean;
  locations: string[]; filterDays: string[]; earliestStartText: string; latestEndText: string;
  hideConflicts: boolean; travelBuffer: number;
};
export const DEFAULT_COURSE_FILTERS: CourseFilterValues = {
  availability: "all",
  minGpa: null, minGradeCount: 0, sortByGpa: false,
  subjectCode: "", coreCodes: [], minRating: null, minRatingCount: 0, creditsFilter: null,
  includeUnrated: false, requireRmpMatch: false, sortByRating: true, locations: [], filterDays: [],
  earliestStartText: "", latestEndText: "", hideConflicts: false, travelBuffer: MIN_TRAVEL,
};
export function activeFilterCount(v: CourseFilterValues): number {
  return Number(v.minGradeCount > 0) + Number(v.minGpa != null) + Number(v.availability !== "all") + Number(Boolean(v.subjectCode)) + v.coreCodes.length + Number(v.minRating != null) + Number(v.minRatingCount > 0) +
    Number(v.creditsFilter != null) + Number(v.requireRmpMatch) + v.locations.length +
    Number(v.filterDays.length > 0) + Number(Boolean(v.earliestStartText || v.latestEndText)) + Number(v.hideConflicts);
}
const toggle = (values: string[], value: string) => values.includes(value) ? values.filter(v => v !== value) : [...values, value];

export function CourseFilters({ value: v, onChange, onDone, resultCount, options, optionsLoading, optionsError, onRetryOptions,
  schedules, activeScheduleId, onScheduleChange, scheduleName, scheduleBlocks }: {
  value: CourseFilterValues; onChange: (patch: Partial<CourseFilterValues>) => void; onDone: () => void;
  resultCount?: number;
  options: CatalogOptions; optionsLoading: boolean; optionsError: boolean; onRetryOptions: () => void;
  schedules: ScheduleSet[]; activeScheduleId: string; onScheduleChange: (id: string) => void; scheduleName: string; scheduleBlocks: number;
}) {
  const [collapsed, setCollapsed] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const count = activeFilterCount(v);
  const extraCount = Number(v.minGradeCount > 0) + Number(v.creditsFilter != null) + Number(v.requireRmpMatch) + v.locations.length +
    Number(v.filterDays.length > 0) + Number(Boolean(v.earliestStartText || v.latestEndText)) + Number(v.hideConflicts);
  const reset = () => onChange(DEFAULT_COURSE_FILTERS);
  const updateTime = (field: "earliestStartText" | "latestEndText", value: string) => {
    if (v[field] !== value) onChange({ [field]: value });
  };
  const invalidTimes = Boolean(v.earliestStartText && v.latestEndText && v.earliestStartText >= v.latestEndText);
  const selected: { label: string; campus?: string; remove: Partial<CourseFilterValues> }[] = [];
  if (v.subjectCode) selected.push({ label: options.subjects.find(o => o.code === v.subjectCode)?.name || v.subjectCode, remove: { subjectCode: "" } });
  for (const code of v.coreCodes) selected.push({ label: code, remove: { coreCodes: toggle(v.coreCodes, code) } });
  if (v.minRatingCount) selected.push({ label: `${v.minRatingCount}+ rating${v.minRatingCount === 1 ? "" : "s"}`, remove: { minRatingCount: 0 } });
  if (v.minGpa != null) selected.push({ label: `GPA ${v.minGpa.toFixed(1)}+`, remove: { minGpa: null } });
  if (v.minGradeCount) selected.push({ label: `${v.minGradeCount}+ grades`, remove: { minGradeCount: 0 } });
  if (v.creditsFilter != null) selected.push({ label: `${v.creditsFilter} credit${v.creditsFilter === 1 ? "" : "s"}`, remove: { creditsFilter: null } });
  for (const location of LOCATION_OPTIONS) if (v.locations.includes(location.value)) selected.push({ label: location.label, campus: location.value === "ASYNCHRONOUS" ? "ONLINE" : location.value, remove: { locations: toggle(v.locations, location.value) } });
  if (v.filterDays.length) selected.push({ label: Object.keys(DAY_LABELS).filter(day => v.filterDays.includes(day)).map(day => DAY_LABELS[day]).join("/"), remove: { filterDays: [] } });
  if (v.earliestStartText || v.latestEndText) {
    const start = formatMilitaryTime(parseTimeToMilitary(v.earliestStartText));
    const end = formatMilitaryTime(parseTimeToMilitary(v.latestEndText));
    selected.push({ label: start && end ? `${start} – ${end}` : start ? `From ${start}` : `Until ${end}`, remove: { earliestStartText: "", latestEndText: "" } });
  }
  if (v.hideConflicts) selected.push({ label: `Fits ${scheduleName || "my schedule"}`, remove: { hideConflicts: false } });
  return <div className="course-discovery">
    <div className="discovery-order">
      <label><span>Sort by</span><select className="input" aria-label="Sort results" value={v.sortByGpa ? "gpa" : v.sortByRating ? "rating" : "default"}
        onChange={e => onChange({ sortByGpa: e.target.value === "gpa", sortByRating: e.target.value === "rating" })}>
        <option value="rating">Top professors</option><option value="gpa">Highest GPA</option><option value="default">Course order</option>
      </select></label>
      <button className="refinement-fold" aria-controls="search-refinements" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
        <SettingsIcon />{collapsed ? "Filters" : "Close"}{collapsed && count > 0 && <b>{count}</b>}
      </button>
    </div>

    <div className="search-quick-panel">
    <section className="professor-priority" aria-label="Rate My Professors">
      <div className="professor-priority-heading"><h2><StarIcon /> Minimum RMP rating</h2>
        {(count > 0 || !v.sortByRating) && <button className="filter-reset" onClick={reset}>Reset all</button>}
      </div>
      <fieldset className="rating-quick-picks"><legend>Minimum rating</legend>
        <div className="rating-options">{[null, 3, 3.5, 4, 4.5].map(rating => <button key={String(rating)}
          aria-pressed={v.minRating === rating} className={v.minRating === rating ? "selected" : ""}
          onClick={() => onChange({ minRating: rating, includeUnrated: false })}>{rating == null ? "Any" : `${rating}+`}</button>)}</div>
      </fieldset>
    </section>
    <fieldset className="section-status-filter"><legend>Seat availability</legend>
      <div className="section-status-options">{(["all", "open", "closed"] as const).map(status => <button key={status} data-status={status}
        aria-pressed={v.availability === status} className={v.availability === status ? "selected" : ""}
        onClick={() => onChange({ availability: status })}>{status === "all" ? "All" : status === "open" ? "Open" : "Closed"}</button>)}</div>
    </fieldset>
    </div>
    {collapsed && selected.length > 0 && <div className="applied-filters" role="group" aria-label="Applied filters">
      {selected.map(({ label, remove, campus }) => <button key={label} data-campus={campus} aria-label={`Remove ${label} filter`} onClick={() => onChange(remove)}><span>{label}</span> <CloseIcon /></button>)}
    </div>}
    <div id="search-refinements" hidden={collapsed}>
    <div className="discovery-refinements">
    <section className="catalog-pickers" aria-label="Browse by subject and core">
      <div className="professor-quick-controls">
        <label><span>RMP ratings</span><select className="input" aria-label="Number of ratings" value={v.minRatingCount} onChange={e => onChange({ minRatingCount: Number(e.target.value) })}>
          <option value={0}>Any count</option><option value={1}>1+ rating</option>{[5, 10, 20, 50, 100].map(n => <option key={n} value={n}>{n}+ ratings</option>)}</select></label>
        <label><span>Minimum GPA</span><select className="input" aria-label="Minimum course GPA" value={v.minGpa ?? ""}
          onChange={e => onChange({ minGpa: e.target.value === "" ? null : Number(e.target.value) })}>
          <option value="">Any GPA</option>{[2, 2.5, 3, 3.5].map(gpa => <option key={gpa} value={gpa}>{gpa.toFixed(1)}+</option>)}
        </select></label>
      </div>
      {v.minRatingCount > 0 && <p className="filter-footnote">Each instructor needs at least {v.minRatingCount} rating{v.minRatingCount === 1 ? "" : "s"}.</p>}
      {(v.minGpa != null || v.sortByGpa) && <p className="filter-footnote">Historical GPA across all instructors.{v.minGpa != null ? " Courses without grade records are excluded." : " Courses without grade records appear last."}</p>}
      <label className="subject-picker"><span>Subject</span>
        <select className="input" aria-label="Subject" value={v.subjectCode} disabled={optionsLoading} onChange={e => onChange({ subjectCode: e.target.value })}>
          <option value="">{optionsLoading ? "Loading subjects…" : "All subjects"}</option>
          {!collapsed && options.subjects.map(subject => <option key={subject.code} value={subject.code}>{subject.name} · {subject.code}</option>)}
        </select>
      </label>
      <details className="core-disclosure">
        <summary><span>Core requirements</span><small>{v.coreCodes.length ? v.coreCodes.join(", ") : "Any core"}</small><span className="disclosure-chevron" aria-hidden="true"><ChevronDownIcon /></span></summary>
        <fieldset className="core-picker"><legend className="visually-hidden">Choose core requirements</legend>
        {optionsLoading ? <div className="core-loading" role="status">Loading core codes…</div> :
          <div className="core-code-grid">{options.cores.map(core => <button key={core.code} className={`core-code ${core.code.length > 4 ? "core-code-long" : ""} ${v.coreCodes.includes(core.code) ? "selected" : ""}`}
            title={core.name} aria-label={`${core.code}: ${core.name}`} aria-pressed={v.coreCodes.includes(core.code)} onClick={() => onChange({ coreCodes: toggle(v.coreCodes, core.code) })}>{core.code}</button>)}</div>}
        {v.coreCodes.length > 0 && <div className="core-selection-note"><p>{v.coreCodes.map(code => options.cores.find(core => core.code === code)?.name || code).join(" · ")}</p>
          <button onClick={() => onChange({ coreCodes: [] })}>Clear cores</button></div>}
        {!optionsLoading && options.cores.length === 0 && !optionsError && <p className="hint">No core codes listed for this semester.</p>}
        {v.coreCodes.length > 1 && <p className="hint">Showing classes that satisfy any selected core.</p>}
        </fieldset>
      </details>
      {optionsError && <div className="catalog-options-error" role="status">Couldn't load subject and core choices. <button onClick={onRetryOptions}>Try again</button></div>}
    </section>
    </div>
    <button className={`discovery-filter-toggle more-course-filters ${expanded ? "is-open" : ""}`} aria-expanded={expanded} aria-controls="course-filter-panel" onClick={() => setExpanded(open => !open)}>
      <span aria-hidden="true"><SettingsIcon /></span><span>Credits, time &amp; schedule</span>{extraCount > 0 && <b>{extraCount}</b>}<span aria-hidden="true">{expanded ? "−" : "+"}</span>
    </button>
    {expanded && <section className="course-filter-panel" id="course-filter-panel" aria-label="Course filters">
      <fieldset className="filter-section filter-section-first"><legend>Credits &amp; grade history</legend>
        <div className="filter-control-grid">
          <label><select className="input" aria-label="Credits" value={v.creditsFilter ?? ""} onChange={e => onChange({ creditsFilter: e.target.value === "" ? null : Number(e.target.value) })}>
            <option value="">Any credits</option>{CREDITS_OPTIONS.map(n => <option key={n} value={n}>{n} credit{n === 1 ? "" : "s"}</option>)}</select></label>
          <label><select className="input" aria-label="Minimum number of letter grades" value={v.minGradeCount} onChange={e => onChange({ minGradeCount: Number(e.target.value) })}>
            <option value={0}>Any sample size</option>{[10, 25, 50, 100, 250, 500].map(n => <option key={n} value={n}>{n}+ grades</option>)}
          </select></label>
        </div>
      </fieldset>

      <fieldset className="filter-section"><legend>Where & when</legend>
        <p className="filter-field-label">Campus / format</p><div className="filter-choice-wrap">
          <button className={`filter-choice ${!v.locations.length ? "selected" : ""}`} aria-pressed={!v.locations.length} onClick={() => onChange({ locations: [] })}>Anywhere</button>
          {LOCATION_OPTIONS.map(option => <button key={option.value} data-campus={option.value === "ASYNCHRONOUS" ? "ONLINE" : option.value} className={`filter-choice ${v.locations.includes(option.value) ? "selected" : ""}`} aria-pressed={v.locations.includes(option.value)} onClick={() => onChange({ locations: toggle(v.locations, option.value) })}>{option.label}</button>)}
        </div>
        <p className="filter-field-label">Allowed days</p><div className="filter-days" role="group" aria-label="Allowed days">
          {["M", "T", "W", "H", "F", "S", "U"].map(day => <button key={day} aria-pressed={v.filterDays.includes(day)} className={v.filterDays.includes(day) ? "selected" : ""} onClick={() => onChange({ filterDays: toggle(v.filterDays, day) })}>{DAY_LABELS[day]}</button>)}
        </div>
        <div className="filter-time-heading"><span>Time window</span><button type="button" className="filter-reset" disabled={!v.earliestStartText && !v.latestEndText}
          onClick={() => onChange({ earliestStartText: "", latestEndText: "" })}>Reset times</button></div>
        <div className="filter-control-grid filter-time-controls">
          <label><span>Earliest start</span><span className="time-input-wrap"><input className="input" aria-label="Earliest start" type="time" data-empty={!v.earliestStartText} value={v.earliestStartText}
            onInput={e => updateTime("earliestStartText", e.currentTarget.value)} onChange={e => updateTime("earliestStartText", e.currentTarget.value)} onBlur={e => updateTime("earliestStartText", e.currentTarget.value)} />{!v.earliestStartText && <span className="time-empty-label" aria-hidden="true">Any time</span>}</span></label>
          <label><span>Latest end</span><span className="time-input-wrap"><input className="input" aria-label="Latest end" type="time" data-empty={!v.latestEndText} value={v.latestEndText}
            onInput={e => updateTime("latestEndText", e.currentTarget.value)} onChange={e => updateTime("latestEndText", e.currentTarget.value)} onBlur={e => updateTime("latestEndText", e.currentTarget.value)} />{!v.latestEndText && <span className="time-empty-label" aria-hidden="true">Any time</span>}</span></label>
        </div>
      </fieldset>

      <fieldset className="filter-section"><legend>Your schedule</legend>
        <label className="filter-switch"><span>Hide conflicting sections<small>{scheduleName || "My Schedule"} · {scheduleBlocks} {scheduleBlocks === 1 ? "meeting" : "meetings"}</small></span><input type="checkbox" role="switch" checked={v.hideConflicts} onChange={e => onChange({ hideConflicts: e.target.checked })} /></label>
        {v.hideConflicts && <div className="filter-control-grid">
          {schedules.length > 1 && <label><span>Check against</span><select className="input" aria-label="Schedule to check" value={activeScheduleId} onChange={e => onScheduleChange(e.target.value)}>{schedules.map(schedule => <option key={schedule.id} value={schedule.id}>{schedule.name}</option>)}</select></label>}
          <label><span>Cross-campus travel</span><select className="input" aria-label="Cross-campus travel" value={v.travelBuffer} onChange={e => onChange({ travelBuffer: Number(e.target.value) })}>
            {TRAVEL_OPTIONS.map(n => <option key={n} value={n}>{n === MIN_TRAVEL ? "Rutgers minimum" : n + " minutes"}</option>)}</select></label>
        </div>}
      </fieldset>
    </section>}
    <button className="btn filter-done" disabled={invalidTimes} onClick={() => { setCollapsed(true); onDone(); }}>
      {resultCount === undefined ? "Show results" : resultCount === 0 ? "No matches · View options" :
        `Show ${resultCount.toLocaleString("en-US")} ${resultCount === 1 ? "section" : "sections"}`}
    </button>
    </div>
    {invalidTimes && <p role="alert" className="error-text">Choose an end time after your start time. <button className="filter-reset" onClick={() => onChange({ earliestStartText: "", latestEndText: "" })}>Clear time window</button></p>}
  </div>;
}
