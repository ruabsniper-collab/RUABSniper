import { createClient } from "@supabase/supabase-js";
import { SupabaseTransport, type ConnectionTiming } from "./supabaseTransport.js";

const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !serviceKey) {
  throw new Error(
    "Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY env vars. " +
      "Backend scripts write with the service role key (bypasses RLS) — " +
      "never ship this key in the mobile app, only the anon key.",
  );
}

const defaultFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);
let activeFetch: typeof fetch = defaultFetch;
let transport: SupabaseTransport | undefined;

export function enableSupabaseKeepAlive(): SupabaseTransport {
  if (!transport) {
    transport = new SupabaseTransport();
    activeFetch = transport.createFetch(new URL(url!).origin, defaultFetch);
  }
  return transport;
}

export async function measureSupabaseConnection<T>(
  work: () => PromiseLike<T>,
): Promise<{ value: T; connection?: ConnectionTiming }> {
  if (!transport) return { value: await work() };
  return transport.measure(work);
}

export function closeSupabaseTransport(): void {
  activeFetch = defaultFetch;
  transport?.destroy();
  transport = undefined;
}

export const supabaseAdmin = createClient(url, serviceKey, {
  auth: { persistSession: false },
  global: { fetch: (input, init) => activeFetch(input, init) },
});
