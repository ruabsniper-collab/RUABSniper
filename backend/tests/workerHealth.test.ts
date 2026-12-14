import assert from "node:assert/strict";
import test from "node:test";
import { WorkerHealth, heartbeatUrl } from "../lib/workerHealth.js";

const spring = {year:2027,code:1}, fall = {year:2027,code:9};

test("monitor needs successful sync and dispatch for each current term, allowing no watches", () => {
  const h = new WorkerHealth();
  assert.equal(h.ready(0),false);
  h.sync(new Set(),0);
  assert.equal(h.ready(1),true);
  h.sync(new Set(["2027-1","2027-9"]),100);
  h.success(spring,120);
  assert.equal(h.ready(150),false);
  h.success(fall,200);
  assert.equal(h.ready(201),true);
  assert.equal(h.ready(30100),false);
  h.sync(new Set(["2027-1","2027-9"]),30120);
  assert.equal(h.ready(30121),false);
  h.sync(new Set(["2027-9"]),30130);
  assert.equal(h.ready(30131),true);
  assert.equal(h.ready(30200),false);
});
test("monitor accepts only a private Healthchecks ping URL", () => {
  const url = "https://hc-ping.com/01234567-abcd-4321-aaaa-123456789abc";
  assert.equal(heartbeatUrl(url),url);
  for (const invalid of [undefined, "bad", url+"/fail",url.replace("https","http"),url.replace(".com",".com.example.org")])
    assert.equal(heartbeatUrl(invalid),null);
});
