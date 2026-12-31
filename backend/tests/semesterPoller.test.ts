import assert from "node:assert/strict";
import test from "node:test";
import { SemesterPoller } from "../lib/semesterPoller.js";

class FakeClock {
  time = 0;
  sequence = 0;
  timers = new Map<number, { due: number; work: () => void }>();
  now = () => this.time;
  random = () => 0;
  setTimer = (work: () => void, ms: number) => {
    const id = ++this.sequence; this.timers.set(id, { due: this.time + ms, work }); return id;
  };
  clearTimer = (id: unknown) => { this.timers.delete(id as number); };
  async flush() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
  async advance(ms: number) {
    const end = this.time + ms;
    await this.flush();
    let iterations = 0;
    while (true) {
      const next = [...this.timers].sort((a, b) => a[1].due - b[1].due)[0];
      if (!next || next[1].due > end) break;
      assert.ok(++iterations < 10_000, "No busy timer loop");
      this.time = next[1].due; this.timers.delete(next[0]); next[1].work(); await this.flush();
    }
    this.time = end; await this.flush();
  }
  wait(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const abort = () => { this.clearTimer(id); reject(new Error("Aborted")); };
      const id = this.setTimer(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
      if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
    });
  }
}
const spring = { year: 2027, code: 1 }, fall = { year: 2027, code: 9 };

test("a ten-second semester stall does not delay healthy semester starts or overlap requests", async () => {
  const clock = new FakeClock();
  const starts = new Map<number, number[]>(), running = new Set<number>(), received: number[] = [];
  const poller = new SemesterPoller(async (term, signal) => {
    assert.ok(!running.has(term.code), "At most one request per semester"); running.add(term.code);
    starts.set(term.code, [...starts.get(term.code) ?? [], clock.time]);
    try { await clock.wait(term.code === 1 ? 10_000 : 100, signal); return term.code; }
    finally { running.delete(term.code); }
  }, async (_, value) => { received.push(value); }, () => assert.fail("Unexpected feed failure"), clock);
  poller.reconcile([spring, fall]);
  await clock.advance(9_900);
  assert.deepEqual(starts.get(1), [0]);
  assert.deepEqual(starts.get(9), Array.from({ length: 40 }, (_, i) => i * 250));
  assert.equal(received.filter(code => code === 9).length, 40);
  assert.equal(received.includes(1), false);
  assert.equal(poller.errors, 0);
  await poller.close();
  assert.equal(clock.timers.size, 0); assert.equal(poller.active, 0);
});

test("a failed semester backs off without reducing healthy polling", async () => {
  const clock = new FakeClock(), starts: { code: number; at: number }[] = [];
  const poller = new SemesterPoller(async term => {
    starts.push({ code: term.code, at: clock.time });
    if (term.code === 1) throw new Error("Unavailable");
    return 1;
  }, async () => {}, () => {}, clock);
  poller.reconcile([spring, fall]); await clock.advance(5_000);
  assert.deepEqual(starts.filter(s => s.code === 1).map(s => s.at), [0, 5_000]);
  assert.equal(starts.filter(s => s.code === 9).length, 21);
  assert.equal(poller.failureBackoff, 0, "One failed semester must not slow healthy watch synchronization");
  await poller.close();
});

test("all-semester failures retain outage backoff without multiplying timers", async () => {
  const clock = new FakeClock(); let requests = 0;
  const poller = new SemesterPoller(async () => { requests++; throw new Error("Unavailable"); }, async () => {}, () => {}, clock);
  poller.reconcile([spring, fall]); await clock.flush();
  assert.equal(poller.failureBackoff, 1); assert.equal(requests, 2); assert.equal(clock.timers.size, 1);
  for (let i = 0; i < 100; i++) poller.reconcile([spring, fall]);
  await clock.advance(4_999); assert.equal(requests, 2);
  await clock.advance(1); assert.equal(requests, 4); assert.equal(poller.failureBackoff, 2);
  await poller.close();
});

test("Retry-After still pauses all new requests and is not reset by watch refreshes", async () => {
  const clock = new FakeClock(), starts: { code: number; at: number }[] = [];
  const poller = new SemesterPoller(async term => {
    starts.push({ code: term.code, at: clock.time });
    if (term.code === 1) throw Object.assign(new Error("Rate limited"), { retryAfterMs: 10_000 });
    return 1;
  }, async () => {}, () => {}, clock);
  poller.reconcile([spring, fall]); await clock.advance(1_000);
  poller.reconcile([fall, { year: 2027, code: 7 }]); await clock.advance(8_999);
  assert.equal(starts.length, 2);
  await clock.advance(1);
  assert.equal(starts.length, 4);
  assert.ok(starts.slice(2).every(s => s.at >= 10_000));
  await poller.close();
});

test("removing and re-adding a semester cannot overlap its outstanding request or dispatch its old response", async () => {
  const clock = new FakeClock(); let release!: () => void, calls = 0, deliveries = 0;
  const poller = new SemesterPoller(async () => { calls++; await new Promise<void>(resolve => { release = resolve; }); return 1; },
    async () => { deliveries++; }, () => {}, clock);
  poller.reconcile([spring]); await clock.flush();
  const firstRelease = release;
  poller.reconcile([]); poller.reconcile([spring]); await clock.flush();
  assert.equal(calls, 1); firstRelease(); await clock.flush();
  assert.equal(deliveries, 0); assert.equal(calls, 2);
  const closing = poller.close(); release(); await closing;
  assert.equal(deliveries, 0);
});

test("more than four semesters remain bounded and waiting semesters get a turn", async () => {
  const clock = new FakeClock(), started: number[] = [];
  const poller = new SemesterPoller(async (term, signal) => { started.push(term.year); await clock.wait(100, signal); return 1; },
    async () => {}, () => {}, clock);
  poller.reconcile(Array.from({ length: 10 }, (_, i) => ({ year: 2020 + i, code: 1 })));
  await clock.flush(); assert.equal(poller.active, 4);
  await clock.advance(200);
  assert.equal(new Set(started).size, 10); assert.ok(poller.active <= 4);
  await poller.close(); assert.equal(clock.timers.size, 0);
});

test("slow healthy requests keep their original minimum rest and fast requests keep jittered cadence", async () => {
  for (const [latency, expected] of [[270, 370], [100, 350]] as const) {
    const clock = new FakeClock(); clock.random = () => 1;
    const starts: number[] = [];
    const poller = new SemesterPoller(async (_, signal) => { starts.push(clock.time); await clock.wait(latency, signal); return 1; },
      async () => {}, () => {}, clock);
    poller.reconcile([spring]); await clock.advance(expected * 3);
    assert.deepEqual(starts, [0, expected, expected * 2, expected * 3]);
    await poller.close();
  }
});

test("two warm stalls get bounded retries, then full deadlines and outage backoff", async () => {
  const clock = new FakeClock();
  const starts: number[] = [], deadlines: number[] = [];
  const poller = new SemesterPoller(async (_, signal, deadline) => {
    starts.push(clock.time);
    if (starts.length <= 10) return 1;
    deadlines.push(deadline);
    await clock.wait(deadline, signal);
    throw new DOMException("timeout", "TimeoutError");
  }, async () => {}, () => {}, clock);
  poller.reconcile([spring]);
  await clock.advance(36700);
  assert.deepEqual(starts.slice(10), [2500, 4100, 6700, 36700]);
  assert.deepEqual(deadlines, [1500,2500,10000,10000]);
  await poller.close();
});

test("a brief success does not reset the recovery budget or delay an opening", async () => {
  const clock = new FakeClock(), deadlines: number[] = [], alerts: number[] = [];
  const poller = new SemesterPoller(async (_, signal, deadline) => {
    const n = deadlines.push(deadline);
    if (n === 11 || n === 13) {
      await clock.wait(deadline, signal);
      throw new DOMException("timeout","TimeoutError");
    }
    return n;
  }, async (_, n) => { if (n === 14) alerts.push(clock.time); }, () => {}, clock);
  poller.reconcile([spring]);
  await clock.advance(6950);
  assert.deepEqual(deadlines.slice(10), [1500,2500,2500,10000]);
  assert.deepEqual(alerts,[6950]);
  await poller.close();
});

test("only elapsed network deadlines get the shorter jittered rest", async () => {
  for (const elapsed of [0, 1500]) {
    const clock = new FakeClock(), starts: number[] = [];
    clock.random = () => 0.5;
    const poller = new SemesterPoller(async (_, signal) => {
      starts.push(clock.time);
      if (starts.length === 11) {
        await clock.wait(elapsed, signal);
        throw new DOMException("timeout", "TimeoutError");
      }
      return 1;
    }, async () => {}, () => {}, clock);
    poller.reconcile([spring]);
    const expected = 3000 + elapsed + (elapsed ? 125 : 275);
    await clock.advance(expected - 1);
    assert.equal(starts.length, 11);
    await clock.advance(1);
    assert.equal(starts[11], expected);
    await poller.close();
  }
});

test("a slow successful recovery returns to full deadlines for a sluggish feed", async () => {
  const clock = new FakeClock(), deadlines: number[] = [], received: number[] = [];
  const poller = new SemesterPoller(async (_, signal, deadline) => {
    const n = deadlines.push(deadline);
    if (n === 11) throw new DOMException("timeout", "TimeoutError");
    const latency = n === 12 ? 2300 : n === 13 ? 6000 : 0;
    if (latency > deadline) throw new DOMException("timeout", "TimeoutError");
    if (latency) await clock.wait(latency, signal);
    return n;
  }, async (_, n) => { received.push(n); }, () => {}, clock);
  poller.reconcile([spring]);
  await clock.advance(11100);
  assert.deepEqual(deadlines.slice(10), [1500, 2500, 10000]);
  assert.deepEqual(received.slice(10), [12, 13]);
  assert.equal(poller.errors, 1);
  await poller.close();
});

test("a server pause during timeout recovery still takes priority", async () => {
  const clock = new FakeClock(), deadlines: number[] = [];
  const poller = new SemesterPoller(async (_, __, deadline) => {
    const n = deadlines.push(deadline);
    if (n === 11) throw new DOMException("timeout","TimeoutError");
    if (n === 12) throw Object.assign(new Error("busy"), {retryAfterMs: 15000});
    return n;
  }, async () => {}, () => {}, clock);
  poller.reconcile([spring]);
  await clock.advance(17699);
  assert.equal(deadlines.length,12);
  await clock.advance(1);
  assert.deepEqual(deadlines.slice(10),[1500,2500,10000]);
  await poller.close();
});

test("a warm feed still respects server pauses and dispatch failures", async () => {
  for (const dispatch of [false,true]) {
    const clock = new FakeClock();
    let calls = 0;
    const poller = new SemesterPoller(async () => {
      if (++calls === 11 && !dispatch) throw Object.assign(new Error("busy"), {retryAfterMs:9000});
      return calls;
    }, async (_,n) => { if (n === 11) throw new DOMException("timeout","TimeoutError"); }, () => {}, clock);
    poller.reconcile([spring]);
    await clock.advance(2500 + (dispatch ? 5000 : 9000) - 1);
    assert.equal(calls,11);
    await clock.advance(1);
    assert.equal(calls,12);
    await poller.close();
  }
});
