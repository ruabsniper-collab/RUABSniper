import { supabase } from "./supabase";
import { getDeviceId } from "./deviceId";
import type { Term } from "./term";
import type { Watch } from "../types/db";
import { getAvailability, type AvailabilityFilter } from "./availability";
import { bulkRows } from "./snipeGroups";

// Search, course detail and Snipes often mount together. Share only reads
// already in flight, invalidating immediately on a successful mutation.
let reading: Promise<Watch[]> | undefined;
let recent: {rows:Watch[]; at:number} | undefined;
export function listWatches(forPlanning = false): Promise<Watch[]> {
  if (!reading) {
    // Only planning can reuse membership. Seat status always needs fresh data.
    if (forPlanning && recent && performance.now() - recent.at < 30_000) {
      return Promise.resolve(recent.rows);
    }
    const request: Promise<Watch[]> = readWatches().then(rows => {
      if (reading === request) recent = {rows, at:performance.now()};
      return rows;
    }).finally(() => { if (reading === request) reading = undefined; });
    reading = request;
  }
  return reading;
}
export function onWatchChange(listener: () => void) {
  window.addEventListener("ruab-watch-change", listener);
  return () => window.removeEventListener("ruab-watch-change", listener);
}
function changed() {
  reading = undefined;
  recent = undefined;
  if (typeof window !== "undefined") window.dispatchEvent(new Event("ruab-watch-change"));
}

async function readWatches(): Promise<Watch[]> {
  const deviceId = getDeviceId();
  const rows: Watch[] = [];
  while (true) {
    const { data, error } = await supabase.from("watches").select("*")
      .eq("device_id", deviceId).order("created_at", { ascending: false }).order("id")
      .range(rows.length, rows.length + 999);
    if (error) throw error;
    rows.push(...((data ?? []) as Watch[]));
    if (!data || data.length < 1000) return rows;
  }
}

export async function addWatch(term: Term, indexNumber: string, currentlyOpen: boolean | null): Promise<void> {
  const deviceId = getDeviceId();
  const { error } = await supabase.from("watches").upsert(
    {
      device_id: deviceId,
      term_year: term.year,
      term_code: term.code,
      index_number: indexNumber,
      last_status: currentlyOpen === true,
      // If it's already open when you add the watch, don't fire an
      // immediate "it opened!" push — only notify on the next real flip.
      notified_at: currentlyOpen ? new Date().toISOString() : null,
    },
    { onConflict: "device_id,term_year,term_code,index_number" },
  );
  if (error) throw error;
  changed();
}

export async function removeWatch(watchId: string): Promise<void> {
  const { error } = await supabase.from("watches").delete().eq("id", watchId);
  if (error) throw error;
  changed();
}

// Serial batches keep writes bounded and allow a single list refresh. Returning
// only the affected keys makes a retry safe even after a lost response.
export async function addMatchingWatches(term: Term, indexes: string[], availability: AvailabilityFilter) {
  const device = getDeviceId();
  const live = await getAvailability(term);
  if (Date.now() - Date.parse(live.checkedAt) >= 45_000) throw new Error("Seat check expired");
  const rows = bulkRows(term, device, indexes, availability, live.openIndexes, new Date().toISOString());
  const added: string[] = [];
  try {
    for (let i = 0; i < rows.length; i += 100) {
      const { data, error } = await supabase.from("watches").upsert(rows.slice(i, i + 100), {
        onConflict: "device_id,term_year,term_code,index_number", ignoreDuplicates: true,
      }).select("index_number");
      if (error) throw error;
      added.push(...(data ?? []).map(row => row.index_number as string));
    }
    return { added, skipped: indexes.length - rows.length };
  } finally { if (rows.length) changed(); }
}

export async function removeMatchingWatches(watches: Watch[]) {
  const device = getDeviceId();
  const ids = [...new Set(watches.filter(w => w.device_id === device).map(w => w.id))];
  if (!ids.length) throw new Error("No matching device");
  try {
    for (let i = 0; i < ids.length; i += 75) {
      const { error } = await supabase.from("watches").delete().eq("device_id", device).in("id", ids.slice(i, i + 75));
      if (error) throw error;
    }
  } finally { changed(); }
}
