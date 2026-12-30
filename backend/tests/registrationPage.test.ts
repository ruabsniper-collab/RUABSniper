import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildWebRegUrl, webRegHandoff } from "../../web/src/lib/webReg.js";

test("iPhone seat taps launch Safari once on startup or resume and leave other visits alone", () => {
  const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  const script = html.match(/<script id="iphone-seat-handoff">([\s\S]*?)<\/script>/)![1];
  const path = "/register?index=00286&label=Chemistry&year=2027&code=0";
  const dest = "x-safari-" + buildWebRegUrl("00286", {year:2027,code:0});
  function simulate(start: string, type = "navigate", standalone = true, userAgent = "iPhone", hidden = false) {
    const sent: string[] = [];
    const origin = "https://ruabsniper.xyz";
    let tap!: (event: {detail:{url:string;id:string}})=>void;
    let flush!: ()=>void;
    const document = {hidden, addEventListener:(_:string, fn:typeof flush)=>{flush=fn}};
    runInNewContext(script, { URL, document, navigator:{standalone,userAgent},
      location:{origin,href:origin+start,assign:(url:string)=>sent.push(url)},
      performance:{now:()=>50,getEntriesByType:()=>[{type}]},
      window:{addEventListener:(event:string, fn:typeof tap)=>{if(event==="ruab-seat-tap") tap=fn}} });
    return {sent, resume:(id:string,url=path)=>tap({detail:{url,id}}), show:()=>{document.hidden=false;flush()}};
  }
  const cold = simulate(path);
  assert.deepEqual(cold.sent,[dest]);
  cold.resume("first");
  cold.resume("first");
  assert.deepEqual(cold.sent,[dest]);
  const warm = simulate("/watches");
  warm.resume("second");
  warm.resume("second");
  assert.deepEqual(warm.sent,[dest]);
  const background = simulate("/watches","navigate",true,"iPhone",true);
  background.resume("older",path.replace("00286","13913"));
  background.resume("current");
  assert.deepEqual(background.sent,[]);
  background.show();
  background.show();
  background.resume("current");
  assert.deepEqual(background.sent,[dest]);
  const locked = simulate(path,"navigate",true,"iPhone",true);
  assert.deepEqual(locked.sent,[]);
  locked.show();
  assert.deepEqual(locked.sent,[dest]);
  for (const type of ["reload","back_forward"]) assert.deepEqual(simulate(path,type).sent,[]);
  for (const bad of [path+"&notificationTest=1",path.replace("00286","abc"),path.replace("code=0","code=5"),
    path.replace("label=","other="),"/settings"]) assert.deepEqual(simulate(bad).sent,[]);
  assert.deepEqual(simulate(path,"navigate",false).sent,[]);
  assert.deepEqual(simulate(path,"navigate",true,"Android").sent,[]);
});

test("returning to RUAB after an aborted Safari handoff reloads cleanly without looping back to Safari", () => {
  const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  const script = html.match(/<script id="iphone-seat-handoff">([\s\S]*?)<\/script>/)![1];
  const path = "/register?index=00286&label=Chemistry&year=2027&code=0";
  const parsed = new URL(path, "https://ruabsniper.xyz");
  const store = new Map<string, string>();
  const sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  function boot(hasRootChildren: boolean) {
    const sent: string[] = [];
    let reloads = 0;
    let onVis: (() => void) | undefined;
    const timers: (() => void)[] = [];
    const document = {
      hidden: false,
      getElementById: (id: string) => id === "root" ? { hasChildNodes: () => hasRootChildren } : null,
      addEventListener: (ev: string, fn: () => void) => { if (ev === "visibilitychange") onVis = fn; },
    };
    runInNewContext(script, {
      URL, document, sessionStorage,
      navigator: { standalone: true, userAgent: "iPhone" },
      location: {
        origin: parsed.origin, href: parsed.href, pathname: parsed.pathname, search: parsed.search,
        assign: (url: string) => sent.push(url),
        reload: () => { reloads++; },
      },
      performance: { now: () => 50, getEntriesByType: () => [{ type: "navigate" }] },
      setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; },
      clearTimeout: () => {},
      window: { addEventListener: () => {} },
    });
    return { sent, get reloads() { return reloads; }, returnToApp: () => { onVis?.(); while (timers.length) timers.shift()!(); } };
  }
  // Empty #root after returning from Safari triggers one reload and records recovery guard.
  const blank = boot(false);
  assert.equal(blank.sent.length, 1);
  blank.returnToApp();
  assert.equal(blank.reloads, 1);
  assert.equal(store.get("ruab:handoff-recover"), path);

  // Subsequent reload does not jump back to Safari even if navigation.type reports "navigate".
  const recovered = boot(false);
  assert.deepEqual(recovered.sent, []);
  assert.equal(store.has("ruab:handoff-recover"), false);

  // If React mounted fine, returning from Safari does not trigger an unnecessary reload.
  const healthy = boot(true);
  assert.equal(healthy.sent.length, 1);
  healthy.returnToApp();
  assert.equal(healthy.reloads, 0);
});

test("installed mobile WebReg handoffs and the Android fallback preserve the full Rutgers URL", () => {
  for (const code of [0, 1, 7, 9]) {
    const url = buildWebRegUrl("00286", { year: 2027, code })!;
    for (const device of ["iPhone", "iPad", "Macintosh"]) {
      assert.equal(webRegHandoff(url, true, device, 5), "x-safari-" + url);
    }
    const android = webRegHandoff(url, true, "Android", 5)!;
    const [target, intent] = android.split("#Intent;");
    assert.equal(target.replace(/^intent:/, "https:"), url);
    assert.match(intent, /^scheme=https;action=android.intent.action.VIEW;/);
    assert.equal(decodeURIComponent(intent.split("S.browser_fallback_url=")[1].split(";")[0]), url);
    assert.doesNotMatch(intent, /package=/);
    for (const device of ["iPhone", "Android"]) assert.equal(webRegHandoff(url, false, device, 5), null);
    assert.equal(webRegHandoff(url, true, "Macintosh", 0), null);
    assert.equal(webRegHandoff(url+"#Intent;end", true, "Android", 5), null);
  }
});

test("WebReg links prefill the exact index and semester using Rutgers' published format", () => {
  assert.equal(buildWebRegUrl("13916", { year: 2027, code: 1 }),
    "https://sims.rutgers.edu/webreg/editSchedule.htm?login=cas&semesterSelection=12027&indexList=13916");
  for (const code of [0, 1, 7, 9]) {
    const url = new URL(buildWebRegUrl("00286", { year: 2027, code })!);
    assert.equal(url.searchParams.get("semesterSelection"), `${code}2027`);
    assert.equal(url.searchParams.get("indexList"), "00286", "Leading zeroes are part of the section index");
    assert.equal(url.searchParams.get("login"), "cas");
  }
});

test("missing or invalid section/term data never builds a misleading registration link", () => {
  for (const index of ["", "12", "13913&indexList=99999", "abcde", "1234567"]) assert.equal(buildWebRegUrl(index, { year: 2027, code: 1 }), null);
  for (const term of [null, undefined, { year: NaN, code: 1 }, { year: 27, code: 1 }, { year: 2027.5, code: 1 }, { year: 2027, code: 5 }])
    assert.equal(buildWebRegUrl("13913", term), null);
});

test("exact-section controls render before course/seat data or unrelated tabs load", async () => {
  const webRequire = createRequire(new URL("../../web/package.json", import.meta.url));
  const { createServer } = await import(pathToFileURL(webRequire.resolve("vite")).href);
  const root = fileURLToPath(new URL("../../web/", import.meta.url));
  const renderId = root.replaceAll("\\", "/") + "__registration_render__.ts";
  const server = await createServer({
    root, logLevel: "error", server: { middlewareMode: true, hmr: false },
    plugins: [{
      name: "isolated-registration-render",
      resolveId(id: string) { if (id === "virtual:registration-render") return renderId; },
      load(id: string) {
        if (id === renderId) return `
          import React from 'react';
          import { renderToString } from 'react-dom/server';
          import { MemoryRouter } from 'react-router-dom';
          import App from '/src/App.tsx';
          import { SectionRow } from '/src/components/SectionRow.tsx';
          export function render(url) {
            return renderToString(React.createElement(MemoryRouter, { initialEntries: [url] }, React.createElement(App)));
          }
          export function renderSection(section, props = {}) {
            return renderToString(React.createElement(MemoryRouter, null, React.createElement(SectionRow, { section, ...props })));
          }
        `;
      },
    }],
    define: {
      "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.test"),
      "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify("test-key"),
    },
  });
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; throw new Error("Unexpected network request before registration controls render"); };
  try {
    const { render, renderSection } = await server.ssrLoadModule("virtual:registration-render");
    const html = render("/register?index=13913&year=2027&code=1&label=Organic%20Chemistry%20section%2004");
    assert.match(html, /Index <!-- -->13913/);
    assert.match(html, /Organic Chemistry section 04/);
    assert.match(html, /Spring 2027/);
    assert.match(html, /Open in WebReg/);
    assert.match(html, /href="https:\/\/sims.rutgers.edu\/webreg\/editSchedule.htm\?login=cas&amp;semesterSelection=12027&amp;indexList=13913"/);
    assert.ok(html.indexOf("Open in WebReg") < html.indexOf("skeleton-row"));
    assert.equal(html.match(/href="https:\/\/sims\.rutgers\.edu\//g)?.length, 1);
    assert.doesNotMatch(html, /Copy index|Copy WebReg link|Try standard WebReg link/);
    assert.doesNotMatch(render("/register?index=13913"), /href="https:\/\/sims.rutgers.edu/,
      "Older links wait for their actual semester rather than guessing one");
    assert.match(render("/register?index=00286&year=2027&code=0"), /semesterSelection=02027&amp;indexList=00286/);
    const card = renderSection({ index_number: "00286", term_year: 2027, term_code: 1, section_number: "01", open: true,
      availabilityCheckedAt: new Date().toISOString(), instructors: [], meeting_times: [], courses: { subject_code: "015", course_number: "112", title: "Academic Mentoring", credits: 1 } });
    assert.match(card, /href="https:\/\/sims.rutgers.edu\/webreg\/editSchedule.htm\?login=cas&amp;semesterSelection=12027&amp;indexList=00286"/);
    assert.doesNotMatch(card, /href="\/register|Copy index/, "Course cards skip the intermediary registration screen");
    const preview = { index_number: "00286", term_year: 2027, term_code: 1, section_number: "01", open: null,
      availabilityCheckedAt: null, instructors: [], meeting_times: [], courses: { subject_code: "015", course_number: "112", title: "Academic Mentoring", credits: 1 } };
    const watched = renderSection(preview, { isWatched: true, onToggleWatch: () => {} });
    assert.match(watched, /aria-label="Sniped · Academic Mentoring, section 01, index 00286"/);
    assert.doesNotMatch(watched, /\[object Object\]/);
    const checking = renderSection(preview, { checkingSeats: true });
    assert.doesNotMatch(checking, /section-details-link/, "Course details should not link back to themselves");
    const linked = renderSection(preview, { courseHref: "/course/abc?year=2027&code=1" });
    assert.match(linked, /href="\/course\/abc\?year=2027&amp;code=1"/);
    assert.match(linked, /aria-label="Grades &amp; sections for Academic Mentoring, section 01"/);
    assert.match(checking, /CHECKING|Checking live seats/);
    assert.doesNotMatch(checking, /Open in WebReg|>OPEN</, "Preview cards never invent an open seat or expose a registration action");
    const expired = renderSection({ ...preview, open: true, availabilityCheckedAt: new Date(Date.now() - 46_000).toISOString() }, { checkingSeats: true });
    assert.doesNotMatch(expired, /Open in WebReg|>OPEN</, "Existing seat status still expires during a background refresh");
    assert.doesNotMatch(html, /The server did not finish this Suspense boundary/);
    assert.equal(requests, 0);
  } finally {
    globalThis.fetch = originalFetch;
    await server.close();
  }
});
