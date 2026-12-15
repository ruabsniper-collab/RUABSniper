import { useEffect, useRef, useState } from "react";
import { addScheduleBlocks, getScheduleById } from "../lib/schedule";
import { runScheduleOcr, parseScheduleImage, parseScheduleText } from "../lib/scheduleOcr";
import { DAY_LABELS, formatMilitaryTime, parseTimeToMilitary, timeInputValue } from "../lib/time";
import { CAMPUS_PICKER_OPTIONS } from "../lib/campus";
import { loadImageCanvas, sampleRegionColor } from "../lib/colorSample";
import { prepareCalendarRetry, prepareScheduleImage } from "../lib/scheduleImage";
import { importRowError, prepareScheduleImport, toImportRow, type ScheduleImportRow as DraftRow } from "../lib/scheduleImport";

const DAYS = ["M", "T", "W", "H", "F", "S", "U"];

/**
 * "Import from screenshot": pick a photo, OCR it (see lib/scheduleOcr.ts),
 * then show every guessed class as an editable row so nothing gets added
 * to My Schedule without the user looking at it first.
 */
export function ScreenshotImport({ scheduleId, visible, onImported }: { scheduleId: string; visible: boolean; onImported: () => void }) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const scanRef = useRef<AbortController | null>(null);
  const lastFileRef = useRef<File | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "scanning" | "done" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [rawText, setRawText] = useState("");
  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const [skippedMsg, setSkippedMsg] = useState<string | null>(null);
  const [foundCount, setFoundCount] = useState(0);
  const [scanMessage, setScanMessage] = useState("");
  useEffect(() => () => scanRef.current?.abort(), []);
  useEffect(() => {
    if (!visible && status === "scanning") {
      scanRef.current?.abort();
      setStatus("idle");
    }
  }, [status, visible]);
  useEffect(() => () => { if (imageUrl) URL.revokeObjectURL(imageUrl); }, [imageUrl]);

  async function onFileChosen(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow retrying the very same screenshot
    if (!file) return;
    lastFileRef.current = file;
    await scanFile(file);
  }

  async function scanFile(file: File) {
    scanRef.current?.abort();
    const scan = new AbortController();
    scanRef.current = scan;

    setImageUrl(URL.createObjectURL(file));
    setStatus("scanning");
    setError(null);
    setSkippedMsg(null);
    setDrafts([]);
    setRawText("");
    setFoundCount(0);

    try {
      setScanMessage("Reading your schedule…");
      let base64 = await prepareScheduleImage(file, scan.signal);
      let result = await runScheduleOcr(base64, scan.signal);
      let parsed = parseScheduleImage(result);
      if (parsed.length === 0 || parsed.some(row => row.dayGuessed || row.label === "Imported class")) {
        const retryImage = await prepareCalendarRetry(base64, result.lines, scan.signal).catch(() => null);
        if (scan.signal.aborted) return;
        if (retryImage) {
          setScanMessage("Small calendar detected. Taking a closer look…");
          try {
            const retry = await runScheduleOcr(retryImage, scan.signal);
            const retryRows = parseScheduleImage(retry);
            const score = (rows: typeof parsed) => rows.reduce((sum, row) => sum + (row.dayGuessed ? 0 : 2) + (row.label === "Imported class" ? 0 : 1), 0);
            if (score(retryRows) > score(parsed)) { result = retry; parsed = retryRows; base64 = retryImage; }
          } catch (error) { if (scan.signal.aborted) throw error; /* Keep the first reading if the optional retry fails. */ }
        }
      }
      if (scan.signal.aborted) return;
      setRawText(result.text);

      // Color-based campus detection is a bonus signal, not a required one
      // -- if decoding the image for pixel access fails for any reason, the
      // import should still proceed on text alone rather than erroring out
      // over a fallback that didn't even need to work.
      let sampleColor: ((left: number, top: number, width: number, height: number) => import("../lib/colorSample").RGB | null) | undefined;
      try {
        const { ctx, width, height } = await loadImageCanvas(base64);
        sampleColor = (left, top, w, h) => sampleRegionColor(ctx, left, top, w, h, width, height);
      } catch {
        sampleColor = undefined;
      }

      if (scan.signal.aborted) return;
      const rows = parseScheduleImage(result, sampleColor).map(toImportRow);
      setDrafts(rows);
      setFoundCount(rows.length);
      setStatus("done");
    } catch (err) {
      if (scan.signal.aborted) return;
      setError(err instanceof Error && err.name === "TimeoutError" ? "The screenshot reader took too long. Try again or crop to the schedule grid." : err instanceof Error ? err.message : "Scan failed");
      setStatus("error");
    }
  }

  function updateDraft(index: number, patch: Partial<DraftRow>) {
    setDrafts((prev) => prev.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  }

  function removeDraft(index: number) {
    setDrafts((prev) => prev.filter((_, i) => i !== index));
  }

  function commitSelected() {
    try {
      const result = prepareScheduleImport(drafts, getScheduleById(scheduleId).blocks);
      if (result.blocks.length > 0) addScheduleBlocks(result.blocks, scheduleId);
      setDrafts(result.remaining);
      setSkippedMsg(`Added ${result.blocks.length} meeting${result.blocks.length === 1 ? "" : "s"}.${result.duplicates ? ` Already saved · ${result.duplicates}.` : ""}${result.invalid ? ` Check the highlighted fields below.` : ""}`);
      if (!result.remaining.length) {
        setRawText(""); setImageUrl(null); lastFileRef.current = null; setStatus("idle");
      }
      setError(null);
      if (result.blocks.length > 0) onImported();
    } catch {
      setError("Couldn’t save the import. Your review rows are still here. Check browser storage and try again.");
    }
  }

  const includedCount = drafts.filter(d => d.included && !importRowError(d)).length;

  return (
    <div className="schedule-import">
      <p className="hint">
        Crop to the calendar grid, including days and times. Remove your name and student ID before sending the image to OCR.space.
      </p>

      {/* No `capture` attribute on purpose — that forces mobile browsers
          straight to the camera, but this is for picking an *existing*
          screenshot (from the photo library/Files), not taking a new photo.
          Leaving it off lets the browser show its normal picker (Photos /
          Camera / Files on iOS, Photos / Camera / Files on Android) instead. */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={onFileChosen}
      />
      <button className="btn" onClick={() => fileInputRef.current?.click()}>
        {imageUrl ? "Choose a different screenshot" : "Choose screenshot"}
      </button>

      {imageUrl && (
        <img
          src={imageUrl}
          alt="Schedule screenshot preview"
          style={{ width: "100%", maxHeight: 200, objectFit: "contain", borderRadius: 8, background: "#eaeef2" }}
        />
      )}

      {status === "scanning" && <><p className="hint" role="status">{scanMessage || "Preparing your screenshot…"}</p>
        <button className="btn btn-secondary" onClick={() => { scanRef.current?.abort(); setStatus("idle"); }}>Cancel scan</button></>}
      {status !== "scanning" && lastFileRef.current && <button className="btn btn-secondary" onClick={() => { if (lastFileRef.current) void scanFile(lastFileRef.current); }}>Scan again</button>}
      {error && <p role="alert" className="error-text">{error}</p>}
      {skippedMsg && <p role="status" className="hint">{skippedMsg}</p>}

      {status === "done" && foundCount === 0 && drafts.length === 0 && !error && (
        <div>
          <p className="warning-box">
            Couldn’t find a meeting. Check the text below or switch to manual entry.
          </p>
        </div>
      )}

      {drafts.length > 0 && <div className="agenda-review-heading">
        <strong>Review meetings</strong><span role="status">{includedCount} of {drafts.length} ready</span>
      </div>}
      {drafts.map((d, i) => (
        <div key={d.id} className="agenda-review">
          <label className="agenda-include">
            <input
              type="checkbox"
              aria-label={`Include ${d.label || "class"} ${DAY_LABELS[d.day]}`}
              checked={d.included}
              onChange={(e) => updateDraft(i, { included: e.target.checked })}
            />
          </label>
          <details>
            <summary>
              <strong>{d.label || "Unnamed class"}</strong>
              <span>{d.dayGuessed ? "Check day" : DAY_LABELS[d.day]} · {formatMilitaryTime(parseTimeToMilitary(d.startText)) || "?"} – {formatMilitaryTime(parseTimeToMilitary(d.endText)) || "?"}</span>
              {importRowError(d) && <span className="agenda-collision">Needs review</span>}
            </summary>
            <div className="agenda-review-body">
              <label className="agenda-caption">Course name
                <input
                  className="input"
                  value={d.label}
                  aria-label="Class name"
                  onChange={(e) => updateDraft(i, { label: e.target.value })}
                />
              </label>
              <p className="meta">Read as “{d.sourceLine}”</p>
              {d.label === "Imported class" && <p className="warning-box">Couldn't read the class name. Enter it above before including this meeting.</p>}
              {d.dayGuessed && (
                <p className="warning-box">
                  Couldn't confidently read this class's day. Choose the correct day before including it.
                </p>
              )}
              {d.timeGuessed && <div className="warning-box">AM/PM was unclear. Check the times below.
                <button className="btn btn-small" onClick={() => updateDraft(i, { timeGuessed: false })}>These times are correct</button>
              </div>}
              {d.included && importRowError(d) && <p className="error-text" role="status">{importRowError(d)}</p>}
              <div className="schedule-days" role="group" aria-label="Meeting day">
                {DAYS.map((day) => (
                  <button
                    key={day}
                    className={`day-chip ${d.day === day && !d.dayGuessed ? "active" : ""}`}
                    aria-pressed={d.day === day && !d.dayGuessed}
                    onClick={() => updateDraft(i, { day, dayGuessed: false })}
                  >
                    {DAY_LABELS[day]}
                  </button>
                ))}
              </div>
              <div className="schedule-times">
                <label><span>Start time</span>
                <input
                  className="input"
                  type="time"
                  step={60}
                  aria-label="Start time"
                  value={timeInputValue(d.startText)}
                  onChange={(e) => updateDraft(i, { startText: e.target.value, timeGuessed: false })}
                />
                </label><label><span>End time</span>
                <input
                  className="input"
                  type="time"
                  step={60}
                  aria-label="End time"
                  value={timeInputValue(d.endText)}
                  onChange={(e) => updateDraft(i, { endText: e.target.value, timeGuessed: false })}
                />
                </label>
              </div>
              <label className="agenda-caption">Campus
                <select
                  className="input"
                  value={d.campus ?? ""}
                  onChange={(e) => updateDraft(i, { campus: e.target.value || undefined })}
                >
                  <option value="">Campus not detected</option>
                  {CAMPUS_PICKER_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <button className="agenda-link agenda-remove" onClick={() => removeDraft(i)}>Discard meeting</button>
            </div>
          </details>
        </div>
      ))}

      {drafts.length > 0 && (
        <button className="btn" onClick={commitSelected} disabled={includedCount === 0}>
          {includedCount ? `Add ${includedCount} meeting${includedCount === 1 ? "" : "s"}` : "Check and select meetings"}
        </button>
      )}
      {status !== "scanning" && <details className="agenda-paste"><summary>{imageUrl ? "Review recognized text" : "Paste a schedule instead"}</summary>
        <p className="hint">Use one class per line. Pasted text stays on this device.</p>
        <textarea className="input" aria-label="Schedule text" placeholder="Biology Mon/Wed 9:00 AM–10:20 AM" rows={5} value={rawText} onChange={e => setRawText(e.target.value)} />
        <button className="btn btn-secondary" disabled={!rawText.trim()} onClick={e => {
          const rows = parseScheduleText(rawText).map(toImportRow);
          if (!rows.length) { setError("No times found. Try a line like Biology Mon/Wed 9:00 AM–10:20 AM."); return; }
          const details = e.currentTarget.closest("details");
          if (details) details.open = false;
          setError(null); setDrafts(rows); setFoundCount(rows.length); setSkippedMsg(null); setStatus("done");
        }}>{drafts.length ? "Replace review rows with text" : "Review meetings"}</button>
      </details>}
    </div>
  );
}
