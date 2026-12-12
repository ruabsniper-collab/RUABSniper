-- Additive rollout: older clients and workers continue to use existing columns.
-- Apply before deploying clients/senders that select app_origin.
alter table public.push_subscriptions
  add column if not exists app_origin text
  check (app_origin in ('https://ruab-sniper.vercel.app', 'https://ruabsniper.xyz'));
-- Do not guess an origin for existing installations. The browser records its
-- own origin once, matching its current endpoint and both subscription keys.
-- RLS and existing permissions are unchanged; no secret values are returned.
