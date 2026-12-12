type Subscription = { endpoint: string; keys?: { p256dh?: string; auth?: string } };
type Dependencies = {
  read(): string | null;
  remember(endpoint: string): void;
  save(subscription: Subscription): Promise<void>;
};

/** One best-effort registration update per subscription, never part of alert delivery. */
export function createPushOriginSync(deps: Dependencies) {
  let pending: Promise<void> | undefined;
  let completed: string | undefined;
  return (subscription: Subscription): Promise<void> => {
    if (completed === subscription.endpoint) return Promise.resolve();
    if (pending) return pending;
    pending = (async () => {
      try {
        if (deps.read() !== subscription.endpoint) {
          await deps.save(subscription);
          deps.remember(subscription.endpoint);
        }
        completed = subscription.endpoint;
      } catch { /* Preserve enabled status and legacy delivery; retry on a later check. */ }
    })().finally(() => { pending = undefined; });
    return pending;
  };
}
