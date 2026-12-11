import assert from "node:assert/strict";
import test from "node:test";
import { createSubscriptionLookup } from "../../web/server/subscriptionLookup.js";

test("fresh recipient lookups share bounded batches, preserve missing recipients, and do not survive a cycle", async () => {
  const groups: string[][] = [];
  const load = async (ids: string[]) => {
    groups.push(ids);
    return new Map(ids.filter(id => id !== "missing").map(id => [id, { data: { endpoint: id, p256dh: "key", auth: "auth" }, error: null }]));
  };
  const lookup = createSubscriptionLookup(load);
  assert.equal(lookup("person0"), lookup("person0"));
  const results = await Promise.all([...Array.from({ length: 205 }, (_, i) => `person${i}`), "missing"].map(lookup));
  assert.deepEqual(groups.map(ids => ids.length), [100, 100, 6]);
  assert.equal(results[204].data?.endpoint, "person204");
  assert.equal(results[205].data, null);
  await createSubscriptionLookup(load)("person0");
  assert.equal(groups.length, 4, "The next cycle makes a fresh read");
});

test("rejected batch reads settle all recipients with errors so delivery claims can retry", async () => {
  const offline = Error("offline");
  const lookup = createSubscriptionLookup(async () => { throw offline; });
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => lookup(String(i))));
  assert.ok(results.every(result => result.error === offline && result.data === null));
});
