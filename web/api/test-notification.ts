import { createClient } from "@supabase/supabase-js";
import webpush from "web-push";
import { createTestNotificationHandler } from "../server/testNotification.js";
import { buildPushMessage } from "../server/pushMessage.js";
import { PushTransport } from "../server/pushTransport.js";

const transport = new PushTransport();

const testNotification = createTestNotificationHandler({
  async lookup(deviceId) {
    const client = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
    const { data, error } = await client.from("push_subscriptions").select("endpoint,p256dh,auth,app_origin").eq("device_id", deviceId).maybeSingle();
    if (error) throw error;
    return data;
  },
  async send(subscription) {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT!, process.env.VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!);
    await transport.measure(agent => webpush.sendNotification({ endpoint: subscription.endpoint, keys: { auth: subscription.auth, p256dh: subscription.p256dh } }, JSON.stringify(buildPushMessage({
      title: "RUAB Sniper test notification",
      body: "Notifications reached this device. This is a test, not a seat-opening alert.",
      url: "/settings",
    }, subscription.app_origin ?? undefined)), { urgency: "high", TTL: 60, timeout: 10_000, agent }));
  },
});

type Request = { method?: string; body?: unknown; headers: Record<string, string | string[] | undefined> };
type Response = { setHeader(name: string, value: string): void; status(code: number): { json(body: unknown): void } };

export default async function handler(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Use POST." });
    return;
  }
  if (!req.headers["content-type"]?.includes("application/json")) {
    res.status(415).json({ error: "Use JSON." });
    return;
  }
  try {
    const result = await testNotification(req.body);
    res.status(result.status).json(result.error ? { error: result.error } : { accepted: true });
  } catch {
    res.status(503).json({ error: "Couldn't send the test. Please try again shortly." });
  }
}
