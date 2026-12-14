import { useState } from "react";
import { CREDITS_OPTIONS, LOCATION_OPTIONS } from "../lib/courses";
import { DAY_LABELS } from "../lib/time";
import type { CatalogOptions } from "../lib/catalogOptions";
import type { ScheduleSet } from "../lib/schedule";
import type { AvailabilityFilter } from "../lib/availability";
import { SearchIcon, SettingsIcon } from "./icons";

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
  earliestStartText: "", latestEndText: "", hideConflicts: false, travelBuffer: 30,
};
export function activeFilterCount(v: CourseFilterValues): number {
  return Number(v.minGradeCount > 0) + Number(v.minGpa != null) + Number(v.availability !== "all") + Number(Boolean(v.subjectCode)) + v.coreCodes.length + Number(v.minRating != null) + Number(v.minRatingCount > 0) +
    Number(v.creditsFilter != null) + Number(v.requireRmpMatch) + Number(v.locations.length > 0) +
    Number(v.filterDays.length > 0) + Number(Boolean(v.earliestStartText || v.latestEndText)) + Number(v.hideConflicts);
}
const toggle = (values: string[], value: string) => values.includes(value) ? values.filter(v => v !== value) : [...values, value];

export function CourseFilters({ query, onQueryChange, value: v, onChange, options, optionsLoading, optionsError, onRetryOptions,
  schedules, activeScheduleId, onScheduleChange, scheduleName, scheduleBlocks }: {
  query: string; onQueryChange: (query: string) => void; value: CourseFilterValues; onChange: (patch: Partial<CourseFilterValues>) => void;
  options: CatalogOptions; optionsLoading: boolean; optionsError: boolean; onRetryOptions: () => void;
  schedules: ScheduleSet[]; activeScheduleId: string; onScheduleChange: (id: string) => void; scheduleName: string; scheduleBlocks: number;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const count = activeFilterCount(v);
  const extraCount = Number(v.minGradeCount > 0) + Number(v.creditsFilter != null) + Number(v.requireRmpMatch) + Number(v.locations.length > 0) +
    Number(v.filterDays.length > 0) + Number(Boolean(v.earliestStartText || v.latestEndText)) + Number(v.hideConflicts);
  const reset = () => onChange(DEFAULT_COURSE_FILTERS);
  const updateTime = (field: "earliestStartText" | "latestEndText", value: string) => {
    if (v[field] !== value) onChange({ [field]: value });
  };
  return <div className="course-discovery">
    <div className="discovery-toolbar">
      <div className="search-field discovery-search">
        <span className="discovery-search-icon" aria-hidden="true"><SearchIcon /></span>
        <input className="input search-input" aria-label="Search courses" placeholder="Course, professor, or index" value={query} onChange={e => onQueryChange(e.target.value)} spellCheck={false} />
        {query && <button className="search-clear" aria-label="Clear search" onClick={() => onQueryChange("")}>×</button>}
      </div>
    </div>
    <div className="discovery-order">
      <label><span>Sort by</span><select className="input" aria-label="Sort results" value={v.sortByGpa ? "gpa" : v.sortByRating ? "rating" : "default"}
        onChange={e => onChange({ sortByGpa: e.target.value === "gpa", sortByRating: e.target.value === "rating" })}>
        <option value="rating">Top professors</option><option value="gpa">Highest GPA</option><option value="default">Course order</option>
      </select></label>
      {(count > 0 || !v.sortByRating) && <button className="filter-reset" onClick={reset}>Reset all</button>}
    </div>

    <button className="refinement-fold" aria-controls="search-refinements" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
      <SettingsIcon />{collapsed ? "Show filters" : "Hide filters"}{count > 0 && ` (${count})`}<span aria-hidden="true">{collapsed ? "+" : "−"}</span>
    </button>
    <div id="search-refinements" hidden={collapsed}>
    <div className="discovery-refinements">
    <section className="professor-priority" aria-label="Rate My Professors">
      <div className="professor-priority-heading"><h2><span aria-hidden="true">★</span> Rate My Professors</h2></div>
      <fieldset className="rating-quick-picks"><legend>Minimum rating</legend>
        <div className="rating-options">{[null, 3, 3.5, 4, 4.5].map(rating => <button key={String(rating)}
          aria-pressed={v.minRating === rating} className={v.minRating === rating ? "selected" : ""}
          onClick={() => onChange({ minRating: rating, includeUnrated: false })}>{rating == null ? "Any" : `${rating}+`}</button>)}</div>
      </fieldset>
      <div className="professor-quick-controls">
        <label><span>Rating count</span><select className="input" aria-label="Number of ratings" value={v.minRatingCount} onChange={e => onChange({ minRatingCount: Number(e.target.value) })}>
          <option value={0}>Any count</option>{[5, 10, 20, 50].map(n => <option key={n} value={n}>{n}+ ratings</option>)}</select></label>
        <label><span>Minimum course GPA</span><select className="input" aria-label="Minimum course GPA" value={v.minGpa ?? ""}
          onChange={e => onChange({ minGpa: e.target.value === "" ? null : Number(e.target.value) })}>
          <option value="">Any GPA</option>{[2, 2.5, 3, 3.5].map(gpa => <option key={gpa} value={gpa}>{gpa.toFixed(1)}+</option>)}
        </select></label>
      </div>
      {v.minRatingCount > 0 && <p className="filter-footnote">Each instructor needs at least {v.minRatingCount} ratings.</p>}
      {(v.minGpa != null || v.sortByGpa) && <p className="filter-footnote">Historical GPA across all instructors.{v.minGpa != null ? " Courses without grade records are excluded." : " Courses without grade records appear last."}</p>}
    </section>

    <section className="catalog-pickers" aria-label="Browse by subject and core">
      <fieldset className="section-status-filter"><legend>Sections</legend>
        <div className="section-status-options">{(["all", "open", "closed"] as const).map(status => <button key={status} data-status={status}
          aria-pressed={v.availability === status} className={v.availability === status ? "selected" : ""}
          onClick={() => onChange({ availability: status })}>{status === "all" ? "All" : status === "open" ? "Open" : "Closed"}</button>)}</div>
      </fieldset>
      <label className="subject-picker"><span>Subject</span>
        <select className="input" aria-label="Subject" value={v.subjectCode} disabled={optionsLoading} onChange={e => onChange({ subjectCode: e.target.value })}>
          <option value="">{optionsLoading ? "Loading subjects…" : "All subjects"}</option>
          {options.subjects.map(subject => <option key={subject.code} value={subject.code}>{subject.name} · {subject.code}</option>)}
        </select>
      </label>
      <details className="core-disclosure">
        <summary><span>Core requirements</span><small>{v.coreCodes.length ? v.coreCodes.join(", ") : "Any core"}</small><span className="disclosure-chevron" aria-hidden="true">⌄</span></summary>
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
      <span aria-hidden="true"><SettingsIcon /></span><span>{expanded ? "Fewer filters" : "More filters"}</span>{extraCount > 0 && <b>{extraCount}</b>}<span aria-hidden="true">{expanded ? "−" : "+"}</span>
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
          {LOCATION_OPTIONS.map(option => <button key={option.value} className={`filter-choice ${v.locations.includes(option.value) ? "selected" : ""}`} aria-pressed={v.locations.includes(option.value)} onClick={() => onChange({ locations: toggle(v.locations, option.value) })}>{option.label}</button>)}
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
        <label className="filter-switch"><span>Hide schedule conflicts<small>{scheduleName || "My Schedule"} · {scheduleBlocks} blocks</small></span><input type="checkbox" checked={v.hideConflicts} onChange={e => onChange({ hideConflicts: e.target.checked })} /></label>
        {v.hideConflicts && <div className="filter-control-grid">
          {schedules.length > 1 && <label><span>Check against</span><select className="input" aria-label="Schedule to check" value={activeScheduleId} onChange={e => onScheduleChange(e.target.value)}>{schedules.map(schedule => <option key={schedule.id} value={schedule.id}>{schedule.name}</option>)}</select></label>}
          <label><span>Cross-campus travel</span><select className="input" aria-label="Cross-campus travel" value={v.travelBuffer} onChange={e => onChange({ travelBuffer: Number(e.target.value) })}>
            <option value={0}>No buffer</option>{[15, 30, 45, 60].map(n => <option key={n} value={n}>{n} minutes</option>)}</select></label>
        </div>}
      </fieldset>
      <button className="btn filter-done" onClick={() => setExpanded(false)}>Done</button>
    </section>}
    {!expanded && extraCount > 0 && <div className="filter-summary"><p>{[v.minGradeCount > 0 && `${v.minGradeCount}+ grades`, v.creditsFilter != null && `${v.creditsFilter} credits`, v.locations.length > 0 && `${v.locations.length} locations`,
      v.filterDays.length > 0 && v.filterDays.map(day => DAY_LABELS[day]).join("/"), (v.earliestStartText || v.latestEndText) && "Time window", v.hideConflicts && "No conflicts"].filter(Boolean).join(" · ")}</p><button className="filter-reset" onClick={reset}>Clear all</button></div>}
    </div>
  </div>;
}
