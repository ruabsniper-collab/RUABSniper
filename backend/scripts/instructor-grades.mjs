import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cache = join(root, "backend/node_modules/.cache/grade-history");
const read = path => JSON.parse(readFileSync(path, "utf8"));
const sha = data => createHash("sha256").update(data).digest("hex");
const workbookHash = "23ba5658bec86df80005dd6c57a3e9c944b4c9a10cc92fd6f1168a987afdfa76";
const normalizedSection = number => String(number).trim().padStart(2, "0");

// The parser is deliberately specific to the pinned, immutable SAS workbook.
// Reconcile every cell against the original openpyxl course totals before writing.
function workbookRows() {
  const file = join(cache, "rutgers.xlsx");
  if (sha(readFileSync(file)) !== workbookHash) throw new Error("Unexpected SAS workbook");
  function extract(path) {
    const windows = process.platform === "win32";
    return execFileSync(windows ? "tar" : "unzip", [windows ? "-xOf" : "-p", file, path],
      { encoding: "utf8", maxBuffer: 60_000_000 });
  }
  const strings = [...extract("xl/sharedStrings.xml").matchAll(/<si><t[^>]*>([^<]*)<\/t><\/si>/g)].map(m => m[1]);
  const sheet = extract("xl/worksheets/sheet1.xml");
  const rows = [];
  for (const [, xml] of sheet.matchAll(/<row [^>]*>(.*?)<\/row>/g)) {
    const row = Array(24).fill(null);
    for (const [, column, options, value] of xml.matchAll(/<c r="([A-X])\d+"([^>]*?)><v>(\d+)<\/v>/g)) {
      row[column.charCodeAt(0)-65] = options.includes('t="s"') ? strings[Number(value)] : Number(value);
    }
    if (typeof row[0] !== "number") continue;
    const [year, code, unit, subject, number, section, ...counts] = row;
    const course = [String(unit).padStart(2,"0"),String(subject).padStart(3,"0"),String(number).padStart(3,"0")].join(":");
    rows.push({ year, code, course, section, counts: counts.map(c => c ?? 0).concat(0,0) });
  }
  if (rows.length !== 43532) throw new Error("Workbook row count mismatch");
  return rows;
}

export function soleInstructor(names) {
  if (!names.length || names.some(n => typeof n !== "string" || !n.trim())) return null;
  const unique = new Set(names.map(n => n.toUpperCase().trim().replace(/\s+/g," ")));
  const [name] = unique;
  if (unique.size !== 1 || !/^[\p{L}][\p{L}.' -]+, [\p{L}][\p{L}.' -]+$/u.test(name)
    || /\b(STAFF|TBA|TBD|UNKNOWN|INSTRUCTOR)\b/.test(name) || name.split(", ")[1].split(" ")[0].replace(/\./g,"").length<2) return null;
  return name;
}

// Math publishes lecture assignments separately from recitations. A range
// such as H1-H3 identifies the lecturer for all three sections.
export function mathLectures(html) {
  const map = new Map();
  for (const block of html.split(/<h2\b/i)) {
    const course = block.match(/(01:640:\d{3}) -/)?.[1];
    if (!course) continue;
    const [header,...rows] = block.split("</table>")[0].split("<tr>").slice(1);
    const columns = [...(header ?? "").matchAll(/<th>(.*?)<\/th>/g)].map(m=>m[1]);
    for (const row of rows) {
      const cells = [...row.matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map(m=>m[1].replace(/<[^>]*>/g,"").trim());
      const field = key => cells[columns.indexOf(key)];
      if (field("Meeting Type") !== "Lecture") continue;
      const range = field("Section")?.match(/^([A-Z]?)(\d{1,2})(?:-\1(\d{1,2}))?$/);
      if (!range) continue;
      const name = soleInstructor([field("Instructor")])?.replace(/ [A-Z]\.?$/, "") ?? null;
      for (let n=Number(range[2]);n<=Number(range[3]??range[2]);n++) {
        const key = course+":"+normalizedSection(range[1]+n);
        map.set(key, map.has(key) ? null : name);
      }
    }
  }
  return map;
}

// Preserve exactly what the schedule identifies. Never expand a surname
// from today's ratings, or credit each team member with the same grades.
export function listingLabel(names) {
  if (!names.length || names.some(n => typeof n !== "string")) return null;
  const group = [...new Set(names.map(n => n.toUpperCase().trim().replace(/\s+/g," ")))].sort();
  if (group.some(n => /\b(STAFF|TBA|TBD|UNKNOWN|INSTRUCTOR|DEPARTMENT|ARRANGED|FACULTY|VARIOUS|PENDING|ASSIGNED)\b/.test(n)
    || !(soleInstructor([n]) || /^[\p{L}][\p{L}'’ -]+$/u.test(n)))) return null;
  return group.join(" + ");
}

export function matchSections(grades, listings, lectures = new Map()) {
  const key = (course, section) => course + ":" + normalizedSection(section);
  const map = new Map(), seen = new Set(), ambiguous = new Set();
  for (const [course, number, names] of listings) {
    const id = key(course, number);
    const lecturer = lectures.get(id);
    const matches = lecturer ? names.filter(n => n?.trim().toUpperCase().split(",")[0] === lecturer.split(",")[0]) : [];
    const confirmed = matches.length && matches.every(n => {
      const listed = n.trim().toUpperCase();
      return listed === lecturer.split(",")[0] || listed === lecturer || listed.startsWith(lecturer+" ");
    });
    map.set(id, map.has(id) ? null : lectures.has(id) ? (confirmed ? lecturer : null) : listingLabel(names));
  }
  for (const {course,section} of grades) {
    const id = key(course,section);
    if (seen.has(id)) ambiguous.add(id);
    seen.add(id);
  }
  const matched = [];
  for (const row of grades) {
    const id = key(row.course,row.section);
    const name = map.get(id);
    if (name && row.section != null && !ambiguous.has(id)) matched.push({...row,name});
  }
  return matched;
}

async function run() {
  const rows = workbookRows();
  const terms = [...new Set(rows.map(row => row.year+"-"+row.code))].sort();
  const output = {}, hashes = {}, totals = new Map();
  const manifest = read(join(root, "web/src/data/grade-history-manifest.json"));
  for (const row of rows) {
    const id = [row.course,row.year,row.code].join("/");
    const sum = totals.get(id) ?? Array(20).fill(0);
    row.counts.forEach((n,i)=> sum[i]+=n);
    totals.set(id,sum);
  }
  for (const subject of new Set(rows.map(row=>row.course.slice(3,6)))) {
    const data = read(join(root, "web/public", manifest.dataPath, subject+".json"));
    for (const [course, records] of Object.entries(data)) for (const term of records) {
      if (term.sourceId !== "sas") continue;
      const key = [course,term.year,term.code].join("/");
      if (JSON.stringify(totals.get(key)) !== JSON.stringify(term.counts)) throw new Error("Unreconciled "+key);
      totals.delete(key);
    }
  }
  if (totals.size) throw new Error("Missing course totals "+totals.size);
  for (const term of terms) {
    if (term === "2021-0") continue; // No matching archived NB schedule.
    const [year,code] = term.split("-");
    const path = join(cache, "sections-"+term+".json");
    if (!existsSync(path)) {
      const response = await fetch("https://sis.rutgers.edu/soc/api/courses.json?year="+year+"&term="+code+"&campus=NB", {signal:AbortSignal.timeout(30000)});
      if (!response.ok) throw new Error("Schedule unavailable "+term);
      const data = await response.json();
      const list = data.filter(c=>c.courseString?.startsWith("01:")).flatMap(c=>c.sections.map(s=>[c.courseString,s.number,s.instructors?.map(i=>i.name)??[]]));
      if (!list.length) throw new Error("No sections "+term);
      writeFileSync(path,JSON.stringify(list));
      await wait(1200);
    }
    hashes[term] = sha(readFileSync(path));
    let lectures;
    const season = {1:"spring",7:"summer",9:"fall"}[code];
    if (season) {
      const semester = year+"-"+season;
      const file = join(cache,"math-"+semester+".html");
      if (!existsSync(file)) {
        const response = await fetch("https://iw3.math.rutgers.edu/schedule/undergraduate-"+semester+".html",{signal:AbortSignal.timeout(30000)});
        if (!response.ok) throw new Error("Math schedule unavailable "+semester);
        writeFileSync(file,await response.text());
        await wait(1200);
      }
      const html = readFileSync(file,"utf8");
      hashes["math-"+term] = sha(html);
      lectures = mathLectures(html);
    }
    const matching = matchSections(rows.filter(row=>row.year+"-"+row.code===term), read(path), lectures);
    for (const {course,name,counts} of matching) {
      const byName = output[course] ??= {};
      const byTerm = byName[name] ??= {};
      const total = byTerm[term] ??= Array(7).fill(0);
      for(let i=0;i<7;i++) total[i]+=counts[i];
      total[6]+=counts[16]; // XF is included in F.
    }
  }
  // Suppress small named groups even if the underlying section is public.
  const subjects = {};
  let grades = 0, groups = 0, courses = 0;
  for (const [course, byName] of Object.entries(output)) {
    for (const [name, byTerm] of Object.entries(byName)) {
      for (const [term,counts] of Object.entries(byTerm)) {
        const size = counts.reduce((a,b)=>a+b,0);
        if (size < 10) delete byTerm[term];
        else grades+=size;
      }
      if (!Object.keys(byTerm).length) delete byName[name];
      else groups++;
    }
    if (Object.keys(byName).length) {
      (subjects[course.slice(3,6)] ??= {})[course] = byName;
      courses++;
    }
  }
  const dir = join(root,"web/public/data/instructors/2026-12-14-listings");
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(root,"web/src/data/instructor-subjects.json"), JSON.stringify(Object.keys(subjects).sort())+"\n");
  for (const [subject,data] of Object.entries(subjects)) writeFileSync(join(dir,subject+".json"), JSON.stringify(data));
  writeFileSync(join(root,"backend/data/instructor-grade-sources.json"),JSON.stringify({workbookHash,hashes,grades,groups,courses},null,2)+"\n");
  console.log({grades,groups,courses,subjects:Object.keys(subjects).length});
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await run();
