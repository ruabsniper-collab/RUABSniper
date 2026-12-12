import assert from "node:assert/strict";
import test from "node:test";
import { createPushOriginSync } from "../../web/src/lib/pushOrigin.js";

test("existing devices register origin once; concurrent checks and reloads add no repeat write", async () => {
  let saved = 0;
  let marker: string | null = null;
  const deps = { read: () => marker, remember: (endpoint: string) => { marker = endpoint; },
    save: async () => { saved++; } };
  const sync = createPushOriginSync(deps);
  await Promise.all([sync({ endpoint: "one" }), sync({ endpoint: "one" })]);
  await sync({ endpoint: "one" });
  await createPushOriginSync(deps)({ endpoint: "one" });
  assert.equal(saved, 1);
  await sync({ endpoint: "renewed" });
  assert.equal(saved, 2);
});

test("failed origin registration stays recoverable without rejecting notification status", async () => {
  let attempts = 0, remembered = 0;
  const sync = createPushOriginSync({ read: () => null, remember: () => { remembered++; },
    save: async () => { if (++attempts === 1) throw Error("offline"); } });
  await assert.doesNotReject(sync({ endpoint: "one" }));
  assert.equal(remembered, 0);
  await sync({ endpoint: "one" });
  assert.equal(attempts, 2); assert.equal(remembered, 1);
});
