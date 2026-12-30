import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { courseSearchFilter, filterCourseSearch, matchesCourseSearch, matchesProfessorFilters, sortSectionsByRating } from "../../web/src/lib/courseSearch.js";
import type { Course, ProfessorRmpMatch, SectionWithCourse } from "../../web/src/types/db.js";
import { filterByAvailability } from "../../web/src/lib/availability.js";
import { byCatalogOrder, exactCourses, rankBySearchRelevance } from "../../web/src/lib/courseSearch.js";

const course = { subject_code: "119", subject_description: "Biological Sciences", course_number: "101", title: "GENERAL BIOLOGY", core_codes: ["NS", "WCd"] } as Course;
const rating = (num_ratings: number | null, avg_rating = 4.5, confidence = 1) => ({ num_ratings, avg_rating, confidence, match_method: "exact", rmp_first_name: "Alex", rmp_last_name: "Prof", rmp_legacy_id: "123", profile_url: "https://www.ratemyprofessors.com/professor/123" }) as ProfessorRmpMatch;
const section = (ratings: (ProfessorRmpMatch | null)[]) => ({ instructors: ratings.map((_, i) => `Teacher ${i}`), professorRatings: ratings }) as SectionWithCourse;

test("exact title shortcuts distinguish schools, remove duplicate sections and preserve result order", () => {
  const rows = ["15:256:531", "01:447:380", "01:447:380", "01:447:390"].map((code, i) => ({
    id: String(i), course_id: code, section_number: String(i),
    courses: { ...course, subject_code: code.slice(3,6), course_string: code, title: i === 3 ? "HUMAN GENETICS" : "GENETICS" },
    professorRating: i === 2 ? rating(10) : null
  } as SectionWithCourse));
  assert.deepEqual(exactCourses(rows, " Genetics ").map(s => s.course_id), ["01:447:380", "15:256:531"]);
  assert.deepEqual(exactCourses(rows, "gene"), []);
  assert.deepEqual(sortSectionsByRating(rows, byCatalogOrder), sortSectionsByRating([...rows].sort(byCatalogOrder)));
  assert.equal(rows[0].course_id, "15:256:531");
});

test("core search is case insensitive and exact; subject search accepts names and subject numbers", () => {
  for (const code of ["NS", "ns", "wcd", " WCd "]) assert.equal(matchesCourseSearch(course, code, "core"), true);
  assert.equal(matchesCourseSearch(course, "WC", "core"), false);
  assert.equal(matchesCourseSearch(course, "Biological", "subject"), true);
  assert.equal(matchesCourseSearch(course, "119", "subject"), true);
  assert.equal(matchesCourseSearch(course, "101", "subject"), false, "Subject scope must not match a course number");
  assert.equal(matchesCourseSearch(course, "101", "all"), true);
  assert.equal(matchesCourseSearch({ ...course, subject_code: "014" }, "14", "subject"), true);
});

test("search filter quotes punctuation and escapes wildcard input", () => {
  const filter = courseSearchFilter('Women\'s, "Gender" (Studies)', "subject");
  assert.equal(filter, 'subject_description.ilike.' + JSON.stringify('%Women\'s, "Gender" (Studies)%'));
  assert.equal(courseSearchFilter("119", "subject"), "subject_code.eq.119");
  assert.equal(courseSearchFilter("100%", "subject"), "subject_description.ilike." + JSON.stringify("%100\\%%"));
});

test("smart search handles single typos, swapped letters, reordered words and catalog abbreviations", () => {
  for(const query of ['biolgy','biollogy','biologu','bioloyg','biology general','gen bio','scienecs'])
    assert.equal(matchesCourseSearch(course,query,'all'),true,query);
  const organic={...course,title:'ORGANIC CHEM',subject_description:'Chemistry'};
  for(const query of ['organic chemsitry','orgo chemistry','chem organic','chemisry'])
    assert.equal(matchesCourseSearch(organic,query,'all'),true,query);
  assert.equal(matchesCourseSearch({...course,title:'CALC II',subject_description:'Mathematics'},'calculus','all'),true);
  assert.equal(matchesCourseSearch({...course,title:'CALC II',subject_description:'Mathematics'},'calc2','all'),true);
  assert.equal(matchesCourseSearch(course,'biology 101','all'),true);
  assert.equal(matchesCourseSearch(course,'biolgy 101','all'),true);
  assert.equal(matchesCourseSearch(course,'biolgy 102','all'),false,'Typos never change the requested course number');
  assert.equal(matchesCourseSearch({...course,title:'PHYSICS FOR SCI LAB'},'phsyics science lab','all'),true);
  assert.equal(matchesCourseSearch({...course,title:'PHYSICS FOR SCI'},'physics lab','all'),false,'A lecture cannot inherit lab results');
  for(const query of ['totally unrelated','biolgy generla','12346','NSs','01:119:102'])
    assert.equal(matchesCourseSearch(course,query,'all'),false,query);
  assert.equal(matchesCourseSearch(course,'NSs','core'),false,'Core codes remain exact');
  assert.equal(matchesCourseSearch(course,'biolgy','core'),false);
  assert.equal(matchesCourseSearch(organic,'organic','subject'),false,'Subject scope does not leak title-only matches');
  assert.equal(matchesCourseSearch({...course,title:'PHYSICS FOR SCI'},'phsy','all'),true,'A typo in a partial word still works');
  const rows=[{courses:{...course,title:'LOGISTICS'}},{courses:{...course,title:'LOGIC'}}];
  assert.deepEqual(filterCourseSearch(rows,'logic').map(r=>r.courses.title),['LOGIC'],'An exact word beats approximate prefix matches');
});

test("minimum rating count excludes low, missing, and uncertain counts, including co-teachers", () => {
  const filters = { minRatingCount: 10, includeUnratedWhenFiltering: true };
  assert.equal(matchesProfessorFilters(section([rating(10)]), filters), true);
  for (const ratings of [[rating(9)], [rating(null)], [null], [], [rating(100), rating(2)], [rating(100), null], [rating(100, 5, 0.5)]])
    assert.equal(matchesProfessorFilters(section(ratings), filters), false);
  assert.equal(matchesProfessorFilters(section([rating(100), rating(10)]), filters), true);
  assert.equal(matchesProfessorFilters(section([null]), {}), true, "Any keeps unrated sections available");
});

test("minimum score and count work together without letting a tiny five-star sample through", () => {
  assert.equal(matchesProfessorFilters(section([rating(2, 5)]), { minRating: 4, minRatingCount: 10 }), false);
  assert.equal(matchesProfessorFilters(section([rating(30, 3)]), { minRating: 4, minRatingCount: 10 }), false);
  assert.equal(matchesProfessorFilters(section([rating(30, 4.2)]), { minRating: 4, minRatingCount: 10 }), true);
});

test("relevance ranking puts exact core courses ahead of higher-rated electives and subject matches", () => {
  const mk = (id: string, title: string, avg: number, subject_description = "Genetics") => ({
    id, course_id: id, section_number: "01", instructors: ["Prof"],
    courses: { ...course, title, subject_description },
    professorRating: rating(20, avg),
  }) as SectionWithCourse;

  const geneticsRows = [
    mk("repro", "REPRO GEN COUN", 5.0),
    mk("honors", "HONORS IN GENETICS", 5.0),
    mk("research", "RESEARCH IN GENETICS", 4.9),
    mk("counsel", "GENETIC COUNSELING", 4.8),
    mk("lab", "GENETICS LAB", 4.0),
    mk("core-low", "GENETICS", 3.6),
    mk("core-high", "GENETICS", 4.2),
  ];
  const rankedGenetics = rankBySearchRelevance(sortSectionsByRating(geneticsRows), "genetics");
  assert.deepEqual(
    rankedGenetics.map(r => r.id),
    ["core-high", "core-low", "lab", "honors", "research", "counsel", "repro"],
  );

  const orgoRows = [
    mk("env", "ENVIRONMENTAL ORGANIC CHEMISTRY", 4.9, "Environmental Sciences"),
    mk("lab", "ORGANIC CHEMISTRY LAB", 4.5, "Chemistry"),
    mk("orgo", "ORGANIC CHEMISTRY", 3.2, "Chemistry"),
  ];
  assert.deepEqual(
    rankBySearchRelevance(sortSectionsByRating(orgoRows), "organic chemistry").map(r => r.id),
    ["orgo", "lab", "env"],
  );
  assert.deepEqual(
    rankBySearchRelevance(sortSectionsByRating(orgoRows), "orgo chemistry").map(r => r.id),
    ["orgo", "lab", "env"],
  );

  // Instructor searches stay ordered purely by rating.
  assert.deepEqual(
    rankBySearchRelevance(sortSectionsByRating(orgoRows), "soliman").map(r => r.id),
    ["env", "lab", "orgo"],
  );
});

test("Rutgers chemistry sequence nicknames resolve to exact course numbers", () => {
  const chem = (course_number: string, title: string, avg = 3.5) => ({
    id: `160:${course_number}`, course_id: `160:${course_number}`, section_number: "01", instructors: ["Prof"],
    courses: { ...course, subject_code: "160", subject_description: "Chemistry", course_number, title },
    professorRating: rating(20, avg),
  }) as SectionWithCourse;
  const rows = [
    chem("159", "GEN CHEM FOR ENGRS", 4.9),
    chem("160", "GEN CHEM FOR ENGRS", 4.9),
    chem("161", "GENERAL CHEMISTRY", 3.5),
    chem("162", "GENERAL CHEMISTRY", 3.4),
    chem("163", "HONORS GENERAL CHEM", 4.8),
    chem("164", "HONORS GENERAL CHEM", 4.8),
    chem("307", "ORGANIC CHEMISTRY", 3.2),
    chem("308", "ORGANIC CHEMISTRY", 3.1),
    chem("315", "HONORS ORGANIC CHEM", 4.7),
    chem("316", "HONORS ORGANIC CHEM", 4.7),
    chem("309", "ORGANIC CHEM LAB", 4.0),
  ];

  for (const q of ["orgo chem 1", "orgo 1", "orgo1", "organic chem i", "organic chemistry 1"]) {
    assert.deepEqual(rankBySearchRelevance(filterCourseSearch(rows, q), q).map(r => r.id), ["160:307", "160:315"], q);
  }
  for (const q of ["orgo chem 2", "orgo 2", "orgo2", "organic chem ii", "organic chemistry 2"]) {
    assert.deepEqual(rankBySearchRelevance(filterCourseSearch(rows, q), q).map(r => r.id), ["160:308", "160:316"], q);
  }
  for (const q of ["gen chem 1", "gen chem i", "general chemistry 1", "chem 1"]) {
    assert.deepEqual(rankBySearchRelevance(filterCourseSearch(rows, q), q).map(r => r.id), ["160:161", "160:159", "160:163"], q);
  }
  for (const q of ["gen chem 2", "gen chem ii", "general chemistry 2", "chem 2"]) {
    assert.deepEqual(rankBySearchRelevance(filterCourseSearch(rows, q), q).map(r => r.id), ["160:162", "160:160", "160:164"], q);
  }

  assert.ok(courseSearchFilter("orgo chem 2", "all").includes("and(subject_code.eq.160,course_number.eq.308),and(subject_code.eq.160,course_number.eq.316)"));
  assert.ok(courseSearchFilter("orgo chem 2", "all").includes("title.ilike."));
});

/** Small PostgREST filter evaluator for testing DB/local search parity without a live database. */
function evalPostgrest(expr: string, row: { subject_code: string; subject_description: string; course_number: string; title: string; listing_titles: string[]; core_codes?: string[] }): boolean {
  const splitTop = (input: string): string[] => {
    const parts: string[] = [];
    let depth = 0, inQuote = false, esc = false, start = 0;
    for (let i = 0; i < input.length; i++) {
      const ch = input[i];
      if (esc) { esc = false; continue; }
      if (ch === "\\" && inQuote) { esc = true; continue; }
      if (ch === '"') { inQuote = !inQuote; continue; }
      if (!inQuote) {
        if (ch === "(") depth++;
        else if (ch === ")") depth--;
        else if (ch === "," && depth === 0) { parts.push(input.slice(start, i)); start = i + 1; }
      }
    }
    parts.push(input.slice(start));
    return parts;
  };
  const unquote = (raw: string) => raw.startsWith('"') && raw.endsWith('"') ? JSON.parse(raw) as string : raw;
  const fieldVal = (field: string): string => {
    if (field === "subject_code") return row.subject_code;
    if (field === "course_number") return row.course_number;
    if (field === "subject_description") return row.subject_description;
    if (field === "title") return row.title;
    if (field === "raw->>listing_titles") return JSON.stringify(row.listing_titles);
    if (field === "raw->>coreCodes") return JSON.stringify(row.core_codes ?? []);
    if (field === "raw->>section_listings") return "";
    throw new Error(`Unsupported test field: ${field}`);
  };
  const trimmed = expr.trim();
  if (trimmed.startsWith("and(") && trimmed.endsWith(")")) {
    return splitTop(trimmed.slice(4, -1)).every(part => evalPostgrest(part, row));
  }
  if (trimmed.startsWith("or(") && trimmed.endsWith(")")) {
    return splitTop(trimmed.slice(3, -1)).some(part => evalPostgrest(part, row));
  }
  const m = trimmed.match(/^([a-zA-Z0-9_>-]+)\.(eq|ilike|imatch)\.([\s\S]+)$/);
  if (!m) throw new Error(`Unsupported PostgREST expression: ${trimmed}`);
  const [, field, op, rawVal] = m;
  const actual = fieldVal(field);
  const val = unquote(rawVal);
  if (op === "eq") return actual === val;
  if (op === "ilike") {
    const pattern = val.replace(/\\(.)/g, (_, c: string) => `\0${c}`).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/%/g, ".*").replace(/_/g, ".").replace(/\0(.)/g, (_, c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return new RegExp(`^${pattern}$`, "i").test(actual);
  }
  return new RegExp(val, "i").test(actual);
}

test("local and database searches return identical results for course aliases and natural-language queries", () => {
  type Fixture = { subject_code: string; subject_description: string; course_number: string; title: string; listing_titles?: string[]; avg?: number };
  const catalog: Fixture[] = [
    { subject_code: "750", subject_description: "Physics", course_number: "106", title: "CONCEPTS OF PHYSICS" },
    { subject_code: "750", subject_description: "Physics", course_number: "123", title: "ANALYTICAL PHYSICS I" },
    { subject_code: "750", subject_description: "Physics", course_number: "124", title: "ANALYTICAL PHYSICS I" },
    { subject_code: "750", subject_description: "Physics", course_number: "193", title: "PHYSICS FOR SCI LAB", listing_titles: ["PHYSICS FOR SCI LAB", "PHYSICS FOR SCIENCES"] },
    { subject_code: "750", subject_description: "Physics", course_number: "203", title: "GENERAL PHYSICS" },
    { subject_code: "750", subject_description: "Physics", course_number: "204", title: "GENERAL PHYSICS" },
    { subject_code: "750", subject_description: "Physics", course_number: "205", title: "GENERAL PHYSICS LAB" },
    { subject_code: "750", subject_description: "Physics", course_number: "227", title: "ANALYT PHYSICS II" },
    { subject_code: "750", subject_description: "Physics", course_number: "271", title: "HONORS PHYSICS I" },
    { subject_code: "750", subject_description: "Physics", course_number: "301", title: "PHYSICS OF SOUND" },
    { subject_code: "750", subject_description: "Physics", course_number: "351", title: "THERMAL PHYSICS" },
    { subject_code: "460", subject_description: "Geological Sciences", course_number: "555", title: "GEOPHYSICS I" },
    { subject_code: "640", subject_description: "Mathematics", course_number: "151", title: "CALC I MATH/PHYS" },
    { subject_code: "640", subject_description: "Mathematics", course_number: "152", title: "CALC II FOR MATH" },
    { subject_code: "640", subject_description: "Mathematics", course_number: "251", title: "MULTIVARIABLE CALC" },
    { subject_code: "160", subject_description: "Chemistry", course_number: "307", title: "ORGANIC CHEMISTRY" },
    { subject_code: "160", subject_description: "Chemistry", course_number: "308", title: "ORGANIC CHEMISTRY" },
    { subject_code: "160", subject_description: "Chemistry", course_number: "316", title: "HONORS ORGANIC CHEM" },
    { subject_code: "999", subject_description: "Chemistry", course_number: "999", title: "ORGANIC CHEMISTRY II" },
    { subject_code: "220", subject_description: "Economics", course_number: "102", title: "INTRO TO MICROECONOM" },
    { subject_code: "220", subject_description: "Economics", course_number: "103", title: "INTRO TO MACROECON" },
    { subject_code: "119", subject_description: "Biological Sciences", course_number: "115", title: "GENERAL BIOLOGY I" },
    { subject_code: "119", subject_description: "Biological Sciences", course_number: "116", title: "GENERAL BIOLOGY II" },
    { subject_code: "447", subject_description: "Genetics", course_number: "380", title: "GENETICS" },
    { subject_code: "447", subject_description: "Genetics", course_number: "381", title: "HONORS IN GENETICS" },
  ];
  const rows = catalog.map(item => ({
    id: `${item.subject_code}:${item.course_number}`,
    course_id: `${item.subject_code}:${item.course_number}`,
    section_number: "01",
    instructors: ["Prof"],
    courses: { ...course, subject_code: item.subject_code, subject_description: item.subject_description, course_number: item.course_number, title: item.title, core_codes: [] },
    listing_titles: item.listing_titles ?? [item.title],
    professorRating: rating(20, item.avg ?? 3.5),
  })) as (SectionWithCourse & { listing_titles: string[] })[];

  const localIds = (q: string) => rankBySearchRelevance(filterCourseSearch(rows, q), q).map(r => r.id);
  const dbIds = (q: string) => {
    const filter = `or(${courseSearchFilter(q, "all")})`;
    const dbCandidates = rows.filter(r => evalPostgrest(filter, {
      subject_code: r.courses.subject_code,
      subject_description: r.courses.subject_description ?? "",
      course_number: r.courses.course_number,
      title: r.courses.title,
      listing_titles: r.listing_titles,
    }));
    return rankBySearchRelevance(filterCourseSearch(dbCandidates, q), q).map(r => r.id);
  };

  for (const q of [
    "Physics 1",
    "orgo chem 2",
    "calc 2",
    "bio 1",
    "intro microeconomics",
    "intro to microeconomics",
    "intro macroeconomics",
    "intro to macroeconomics",
    "the genetics",
    "concepts of physics",
    "physics of sound",
    "the physics of sound",
    "honors in genetics",
    "analytical physics 1a",
  ]) {
    assert.deepEqual(dbIds(q), localIds(q), `DB vs local mismatch for "${q}"`);
  }

  // Specific regressions flagged in review:
  const physics1 = localIds("Physics 1");
  assert.ok(physics1.includes("750:203") && physics1.includes("750:193") && physics1.includes("750:124"),
    "Physics 1 includes both sequence targets and ANALYTICAL PHYSICS I on local and DB search");
  assert.ok(localIds("orgo chem 2").includes("999:999"), "orgo chem 2 retains literal ORGANIC CHEMISTRY II matches on both paths");
  assert.deepEqual(localIds("intro to microeconomics"), ["220:102"]);
  assert.deepEqual(localIds("intro to macroeconomics"), ["220:103"]);
  assert.deepEqual(localIds("the genetics").slice(0, 1), ["447:380"]);
  assert.deepEqual(localIds("the physics of sound"), ["750:301"]);
  assert.deepEqual(localIds("concepts of physics"), ["750:106"]);
  assert.deepEqual(localIds("analytical physics 1a"), ["750:123"]);
  assert.deepEqual(localIds("the"), ["750:351"], "A lone stop word keeps normal word-start matching (THERMAL) instead of matching the whole catalog");
  assert.deepEqual(localIds("of"), ["750:106", "750:301"], "A lone stop word matches only titles containing that word (OF)");
});

test("Rutgers physics, biochem, bio, calc, econ, stats, and language sequence nicknames resolve accurately", () => {
  const mk = (subject_code: string, course_number: string, title: string, avg = 3.5) => ({
    id: `${subject_code}:${course_number}`, course_id: `${subject_code}:${course_number}`, section_number: "01", instructors: ["Prof"],
    courses: { ...course, subject_code, subject_description: subject_code, course_number, title },
    professorRating: rating(20, avg),
  }) as SectionWithCourse;
  const rows = [
    mk("750", "123", "ANALYTICAL PHYSICS I"), mk("750", "124", "ANALYTICAL PHYSICS I"),
    mk("750", "193", "PHYSICS FOR SCIENCES", 4.4), mk("750", "194", "PHYSICS FOR SCIENCES", 4.4),
    mk("750", "203", "GENERAL PHYSICS", 3.1), mk("750", "204", "GENERAL PHYSICS", 3.1),
    mk("750", "205", "GENERAL PHYSICS LAB", 3.0), mk("750", "206", "GENERAL PHYSICS LAB", 3.0),
    mk("750", "227", "ANALYT PHYSICS II"), mk("750", "228", "ANALYT PHYSICS II"),
    mk("750", "271", "HONORS PHYSICS I", 4.8), mk("750", "272", "HONORS PHYSICS II", 4.8),
    mk("750", "275", "CLASSICAL PHYS LAB I", 4.5), mk("750", "276", "CLASSICL PHYS LAB II", 4.5),
    mk("115", "403", "GENERAL BIOCHEMISTRY"), mk("115", "404", "GENERAL BIOCHEMISTRY"),
    mk("119", "115", "GENERAL BIOLOGY I"), mk("119", "116", "GENERAL BIOLOGY II"),
    mk("640", "135", "CALC I LIFE&SOC SCI"), mk("640", "151", "CALC I MATH/PHYS"),
    mk("640", "152", "CALC II FOR MATH"), mk("640", "251", "MULTIVARIABLE CALC"),
    mk("960", "211", "STATISTICS I"), mk("960", "212", "STATISTICS II"),
    mk("220", "102", "INTRO TO MICROECONOM"), mk("220", "103", "INTRO TO MACROECON"),
    mk("940", "101", "ELEMENTARY SPANISH"), mk("940", "102", "ELEMENTARY SPANISH"),
    mk("420", "132", "INTERMEDIATE FRENCH"),
  ];
  const hit = (q: string) => rankBySearchRelevance(filterCourseSearch(rows, q), q).map(r => r.id);

  assert.deepEqual(hit("physics 1").slice(0, 3), ["750:203", "750:193", "750:271"]);
  assert.ok(hit("physics 1").includes("750:123") && hit("physics 1").includes("750:124"));
  assert.deepEqual(hit("gen phys 2").slice(0, 3), ["750:204", "750:194", "750:272"]);
  assert.deepEqual(hit("physics 1 lab").slice(0, 2), ["750:205", "750:275"]);
  assert.deepEqual(hit("gen phys lab 2").slice(0, 2), ["750:206", "750:276"]);
  assert.deepEqual(hit("analytical physics 1a"), ["750:123"]);
  assert.deepEqual(hit("physics 2b"), ["750:228"]);
  assert.deepEqual(hit("biochem 1"), ["115:403"]);
  assert.deepEqual(hit("biochem 2"), ["115:404"]);
  assert.deepEqual(hit("bio 2"), ["119:116"]);
  assert.deepEqual(hit("calc 1").slice(0, 2), ["640:135", "640:151"]);
  assert.deepEqual(hit("calc 3"), ["640:251"]);
  assert.deepEqual(hit("stats 2"), ["960:212"]);
  assert.deepEqual(hit("macro"), ["220:103"]);
  assert.deepEqual(hit("spanish 2"), ["940:102"]);
  assert.deepEqual(hit("intermediate french 2"), ["420:132"]);
});

test("best-rated order keeps unrated and uncertain profiles last and does not mutate the original list", () => {
  const row = (id: string, match: ProfessorRmpMatch | null) => ({ id, professorRating: match }) as SectionWithCourse;
  const input = [row("unrated", null), row("good", rating(50, 4)), row("uncertain", rating(20, 5, 0.4)),
    row("best", rating(40, 4.8)), row("no-reviews", rating(0, 5)), row("tied", rating(30, 4))];
  assert.deepEqual(sortSectionsByRating(input).map(row => row.id), ["best", "good", "tied", "unrated", "uncertain", "no-reviews"]);
  assert.equal(input[0].id, "unrated");
});

test("availability filtering keeps unknown statuses out of open and closed results", () => {
  const rows = [true, false].map((open, id) => ({ id: String(id), open })) as SectionWithCourse[];
  assert.equal(filterByAvailability(rows, "all"), rows);
  assert.deepEqual(filterByAvailability(rows, "open").map(s => s.open), [true]);
  assert.deepEqual(filterByAvailability(rows, "closed").map(s => s.open), [false]);
  const unknown = [...rows, { open: null } as SectionWithCourse];
  assert.equal(filterByAvailability(unknown, "all").length, 3);
  assert.throws(() => filterByAvailability(unknown, "closed"), /Could not verify seats/);
  assert.throws(() => filterByAvailability(unknown, "open"), /Could not verify seats/);
});

test("catalog loading overlaps seat checks and cached searches still fetch fresh seats", async () => {
  const webRequire = createRequire(new URL("../../web/package.json", import.meta.url));
  const { createServer } = await import(pathToFileURL(webRequire.resolve("vite")).href);
  const server = await createServer({ root: fileURLToPath(new URL("../../web/", import.meta.url)), logLevel: "error", server: { middlewareMode: true, hmr: false },
    define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.test"), "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify("test-key") } });
  const originalFetch = globalThis.fetch;
  let releaseSeats!: (value: Response) => void;
  let startedSeats = 0, catalogReads = 0;
  let catalogStarted!: () => void;
  const started = new Promise<void>(resolve => { catalogStarted = resolve; });
  let holdSeats = true;
  globalThis.fetch = async input => {
    const url = new URL(String(input), "https://example.test");
    if (url.pathname === "/api/availability") {
      startedSeats++;
      if (holdSeats) return new Promise<Response>(resolve => { releaseSeats = resolve; });
      return new Response(JSON.stringify({ openIndexes: [], checkedAt: new Date().toISOString() }));
    }
    assert.ok(url.pathname.endsWith("/courses"));
    assert.equal(startedSeats, 1, "Seat request starts before the catalog finishes");
    catalogReads++; catalogStarted();
    return new Response(JSON.stringify([{ ...course, id: "course", sections: [{ id: "s", index_number: "12345", term_year: 2027, term_code: 1, instructors: [], meeting_times: [], open: false }] }]));
  };
  try {
    const { searchCourses } = await server.ssrLoadModule("/src/lib/courses.ts");
    const filters = { term: { year: 2027, code: 1 }, query: "biology", availability: "open" };
    const first = searchCourses(filters, new AbortController().signal);
    await started;
    releaseSeats(new Response(JSON.stringify({ openIndexes: ["12345"], checkedAt: new Date().toISOString() })));
    assert.equal((await first)[0].open, true);
    holdSeats = false;
    assert.equal((await searchCourses(filters, new AbortController().signal)).length, 0, "Closed seats must not remain open from a cached result");
    assert.equal(catalogReads, 1);
    assert.equal(startedSeats, 2);
  } finally { globalThis.fetch = originalFetch; await server.close(); }
});

test("RMP metadata caches only complete successful requests, expires, and retries failed or aborted pages", async () => {
  const webRequire = createRequire(new URL("../../web/package.json", import.meta.url));
  const { createServer } = await import(pathToFileURL(webRequire.resolve("vite")).href);
  const server = await createServer({ root: fileURLToPath(new URL("../../web/", import.meta.url)), logLevel: "error", server: { middlewareMode: true, hmr: false },
    define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.test"), "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify("test-key") } });
  const originalFetch = globalThis.fetch, originalNow = Date.now;
  let now = originalNow(), requests = 0, failLater = true, omitCount = false;
  Date.now = () => now;
  const names = Array.from({ length: 1001 }, (_, i) => `prof${String(i).padStart(4, "0")}, Alex`);
  let abort: AbortController | null = null;
  globalThis.fetch = async input => {
    const url = new URL(String(input)); requests++;
    const offset = Number(url.searchParams.get("offset") ?? 0);
    if (offset > 0 && failLater) return new Response(JSON.stringify({ message: "offline" }), { status: 400 });
    if (abort) abort.abort();
    return new Response(JSON.stringify(names.slice(offset, offset + 1000).map(instructor_name => ({ ...rating(20), instructor_name, rmp_last_name: instructor_name.split(",")[0] }))),
      { headers: omitCount ? {} : { "content-range": `${offset}-${Math.min(1000, offset + 999)}/1001` } });
  };
  try {
    const { loadProfessorRatings } = await server.ssrLoadModule("/src/lib/professorRatings.ts");
    await assert.rejects(loadProfessorRatings(names), { message: "offline" });
    failLater = false;
    const loaded = await loadProfessorRatings(names);
    assert.equal(loaded.size, 1001);
    assert.equal(requests, 4, "A failed later page must not cache a partial directory");
    await loadProfessorRatings([names[0], "missing"]);
    assert.equal(requests, 4, "A complete directory also remembers absent profiles");
    now += 10 * 60_000 + 1;
    omitCount = true;
    assert.equal((await loadProfessorRatings(names)).size, 1001, "Missing count headers use safe sequential paging");
    assert.equal(requests, 6);
    now += 10 * 60_000 + 1;
    abort = new AbortController();
    await assert.rejects(loadProfessorRatings(names, abort.signal));
    abort = null;
    const beforeRetry = requests;
    assert.equal((await loadProfessorRatings(names)).size, 1001);
    assert.equal(requests, beforeRetry + 2, "Aborted reads must not populate the metadata cache");
  } finally { globalThis.fetch = originalFetch; Date.now = originalNow; await server.close(); }
});

test("real search keeps alternate-listing core codes separate and applies rating count before results", async () => {
  const webRequire = createRequire(new URL("../../web/package.json", import.meta.url));
  const { createServer } = await import(pathToFileURL(webRequire.resolve("vite")).href);
  const server = await createServer({ root: fileURLToPath(new URL("../../web/", import.meta.url)), logLevel: "error",
    server: { middlewareMode: true, hmr: false }, define: {
      "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.test"),
      "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify("test-key"),
    },
  });
  const originalFetch = globalThis.fetch;
  const requests: URL[] = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input), "https://example.test");
    requests.push(url);
    let data: unknown;
    if (url.pathname.endsWith("/courses")) data = [{ ...course, course_string: "01:119:101", id: "course", term_year: 2027, term_code: 1, core_codes: [],
      section_listings: { "12345": { title: "HISTORY SEMINAR", credits: 3, core_codes: ["HST"] } },
      sections: [{ id: "lecture", index_number: "12344", instructors: ["Prof, Alex"], meeting_times: [] }, { id: "seminar", index_number: "12345", instructors: ["Prof, Alex"], meeting_times: [] }],
    }];
    else if (url.pathname.endsWith("/sections")) data = [{ id: "exact", index_number: "12345", term_year: 2027, term_code: 1, instructors: ["Prof, Alex"], courses: course }];
    else if (url.pathname.endsWith("/professor_rmp_matches")) data = [{ ...rating(12), instructor_name: "prof, alex" }];
    else if (url.pathname === "/api/availability") data = { openIndexes: ["12345"], checkedAt: new Date().toISOString() };
    else throw Error(`Unexpected request ${url}`);
    return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
  };
  try {
    const { searchCourses, browseSections } = await server.ssrLoadModule("/src/lib/courses.ts");
    const filters = { term: { year: 2027, code: 1 }, query: "hst", searchScope: "core", minRatingCount: 10 };
    const results = await searchCourses(filters, new AbortController().signal);
    assert.deepEqual(results.map((s: SectionWithCourse) => s.id), ["seminar"]);
    assert.equal(results[0].courses.title, "HISTORY SEMINAR");
    assert.equal(results[0].courses.course_string, null, "An old alternate listing must not inherit another listing's grade identity");
    assert.ok(requests.some(url => url.searchParams.get("or")?.includes("raw->>section_listings")));
    assert.equal((await searchCourses({ ...filters, minRatingCount: 20 }, new AbortController().signal)).length, 0);
    requests.length = 0;
    const picked = await searchCourses({ term: filters.term, query: "", coreCodes: ["HST"], subjectCode: "119" }, new AbortController().signal);
    assert.deepEqual(picked.map((s: SectionWithCourse) => s.id), ["seminar"], "A tapped core works with an empty search box and respects section listings");
    const pickedRequest = requests.find(url => url.pathname.endsWith("/courses"))!;
    assert.equal(pickedRequest.searchParams.get("subject_code"), "eq.119");
    assert.ok(pickedRequest.searchParams.get("or")?.includes("HST"));
    assert.equal((await searchCourses({ term: filters.term, coreCodes: ["NS"] }, new AbortController().signal)).length, 0);
    assert.equal((await searchCourses({ term: filters.term, coreCodes: ["NS", "HST"] }, new AbortController().signal)).length, 1, "Multiple core choices match any selected code");
    const exact = await searchCourses({ term: filters.term, query: "12345" }, new AbortController().signal);
    assert.equal(exact[0].id, "exact", "Existing exact-index search stays available");
    assert.equal((await searchCourses({ term: filters.term, query: "12345", subjectCode: "160" }, new AbortController().signal)).length, 0, "Exact-index search cannot bypass a chosen subject");
    requests.length = 0;
    await browseSections(filters.term, new AbortController().signal, true, "open");
    assert.equal(requests.some(url => url.pathname.endsWith("/courses")), false, "Default rating sorting retains the bounded open-section browse path");
    assert.equal(requests.find(url => url.pathname.endsWith("/sections"))?.searchParams.get("limit"), "24");
  } finally { globalThis.fetch = originalFetch; await server.close(); }
});

test("status filters use Rutgers over cached flags, support exact-index searches, and page past open sections when browsing closed", async () => {
  const webRequire = createRequire(new URL("../../web/package.json", import.meta.url));
  const { createServer } = await import(pathToFileURL(webRequire.resolve("vite")).href);
  const server = await createServer({ root: fileURLToPath(new URL("../../web/", import.meta.url)), logLevel: "error", server: { middlewareMode: true, hmr: false },
    define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.test"), "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify("test-key") } });
  const originalFetch = globalThis.fetch;
  const requests: URL[] = [];
  const term = { year: 2027, code: 1 };
  const row = (id: string, open: boolean) => ({ id, index_number: id, open, ...{ term_year: term.year, term_code: term.code }, instructors: [], meeting_times: [], courses: course });
  const firstPage = Array.from({ length: 100 }, (_, i) => row(String(10000 + i), false));
  const lastPage = [row("20000", true), row("20001", true)];
  let unavailable = false;
  globalThis.fetch = async input => {
    const url = new URL(String(input), "https://example.test"); requests.push(url);
    let data: unknown;
    if (url.pathname === "/api/availability") {
      if (unavailable) return new Response("offline", { status: 503 });
      data = { openIndexes: firstPage.map(s => s.index_number), checkedAt: new Date().toISOString() };
    } else if (url.pathname.endsWith("/courses")) {
      data = [{ ...course, sections: [row("10000", false), ...lastPage] }];
    } else if (url.pathname.endsWith("/sections")) {
      const exact = url.searchParams.get("index_number");
      data = exact?.startsWith("eq.") ? [row(exact.slice(3), true)] : url.searchParams.get("offset") === "100" ? lastPage : firstPage;
    } else throw new Error(`Unexpected request ${url}`);
    return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
  };
  try {
    const { searchCourses, browseSections } = await server.ssrLoadModule("/src/lib/courses.ts");
    const search = (availability: string, query?: string) => searchCourses({ term, availability, query }, new AbortController().signal);
    assert.deepEqual((await search("open")).map((s: SectionWithCourse) => s.index_number), ["10000"]);
    assert.deepEqual((await search("closed")).map((s: SectionWithCourse) => s.index_number), ["20000", "20001"]);
    assert.equal((await search("all")).length, 3);
    assert.equal((await search("open", "20000")).length, 0);
    assert.equal((await search("closed", "20000"))[0].open, false);
    requests.length = 0;
    const closed = await browseSections(term, new AbortController().signal, true, "closed");
    assert.deepEqual(closed.map((s: SectionWithCourse) => s.index_number), ["20000", "20001"]);
    assert.equal(requests.filter(url => url.pathname.endsWith("/sections")).length, 2);
    assert.equal(requests.find(url => url.searchParams.get("offset") === "100")?.searchParams.get("order"), "id.asc");
    const all = await browseSections(term, new AbortController().signal);
    assert.equal(all.length, 24, "Default browse stays bounded");
    assert.equal(all.every((s: SectionWithCourse) => s.open === true), true, "Cached closed flags are overridden");
    unavailable = true;
    await assert.rejects(search("closed"), /Could not verify seats/);
    const unverified = await search("all");
    assert.equal(unverified.every((s: SectionWithCourse) => s.open === null), true);
  } finally { globalThis.fetch = originalFetch; await server.close(); }
});

test("GPA ranking includes later catalog pages, bounds instructor queries, and combines exact-index, RMP and seat filters", async () => {
  const webRequire = createRequire(new URL("../../web/package.json", import.meta.url));
  const { createServer } = await import(pathToFileURL(webRequire.resolve("vite")).href);
  const server = await createServer({ root: fileURLToPath(new URL("../../web/", import.meta.url)), logLevel: "error", server: { middlewareMode: true, hmr: false },
    define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.test"), "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify("test-key") } });
  const originalFetch = globalThis.fetch;
  const requests: URL[] = [];
  const term = { year: 2027, code: 1 };
  const makeCourse = (id: string, code: string | null, index: string) => ({ ...course, id, course_number: code?.split(":")[2] ?? "103", course_string: code,
    sections: [{ id: index, index_number: index, course_id: id, term_year: 2027, term_code: 1, instructors: [`prof${index}, Alex`], meeting_times: [] }] });
  const firstPage = Array.from({ length: 1000 }, (_, i) => makeCourse(`low${i}`, "01:119:101", String(11000 + i)));
  const high = makeCourse("highest", "01:119:102", "20000");
  const missing = makeCourse("missing", "11:119:103", "20001");
  let withCount = true;
  globalThis.fetch = async input => {
    const url = new URL(String(input), "https://example.test"); requests.push(url);
    let data: unknown;
    if (url.pathname.endsWith("/summaries.json")) data = { "01:119:101": [2.5, 100], "01:119:102": [3.8, 200] };
    else if (url.pathname.endsWith("/courses")) data = url.searchParams.get("offset") === "1000" ? [high, missing] : firstPage.slice(0, Number(url.searchParams.get("limit") ?? 1000));
    else if (url.pathname.endsWith("/sections")) data = [{ ...high.sections[0], courses: high }];
    else if (url.pathname.endsWith("/professor_rmp_matches")) {
      const requested = url.searchParams.get("instructor_name");
      const names = requested ? [...requested.matchAll(/"([^"]+)"/g)].map(match => match[1]) :
        [...firstPage, high, missing].slice(Number(url.searchParams.get("offset")), Number(url.searchParams.get("offset")) + 1000).map(c => `prof${c.sections[0].index_number}, alex`);
      if (requested) assert.ok(names.length <= 100);
      assert.ok(String(url).length < 8000);
      data = names.map(instructor_name => ({ ...rating(20, 4.5), instructor_name, rmp_last_name: instructor_name.split(",")[0] }));
    } else if (url.pathname === "/api/availability") data = { openIndexes: ["20000"], checkedAt: new Date().toISOString() };
    else throw new Error(`Unexpected request ${url}`);
    return new Response(JSON.stringify(data), { headers: { "content-type": "application/json", ...((url.pathname.endsWith("/courses") || url.pathname.endsWith("/professor_rmp_matches")) && withCount ? { "content-range": `${url.searchParams.get("offset") ?? "0"}-1001/1002` } : {}) } });
  };
  try {
    const { searchCourses } = await server.ssrLoadModule("/src/lib/courses.ts");
    const run = (filters: Record<string, unknown>) => searchCourses({ term, ...filters }, new AbortController().signal);
    assert.equal((await run({})).length, 200, "Ordinary searches retain their bounded initial request");
    const sorted = await run({ sortByGpa: true });
    assert.equal(sorted[0].id, "20000", "The highest GPA can come after the first 1,000 courses");
    assert.equal(sorted.at(-1).id, "20001", "Missing released grades appear last");
    assert.equal(sorted.length, 1002);
    assert.equal(requests.filter(url => url.pathname.endsWith("/courses")).length, 3, "A truncated ordinary cache cannot satisfy exhaustive GPA ranking");
    assert.equal(requests.filter(url => url.pathname.endsWith("/professor_rmp_matches")).length, 4, "Broad searches load RMP pages instead of eleven name batches, after two ordinary batches");
    const matches = await run({ minGpa: 3, minRating: 4, minRatingCount: 10, availability: "open" });
    assert.deepEqual(matches.map((s: SectionWithCourse) => s.id), ["20000"]);
    assert.equal(requests.filter(url => url.pathname.endsWith("/courses")).length, 3, "GPA thresholds share the cached catalog scope");
    assert.equal((await run({ minGpa: 3, availability: "closed" })).length, 0);
    assert.equal((await run({ query: "20000", minGpa: 3 }))[0].id, "20000");
    assert.equal((await run({ query: "20000", minGpa: 4 })).length, 0);
    assert.equal(requests.filter(url => url.pathname.endsWith("/professor_rmp_matches")).length, 4, "Rating filters, exact lookups and refreshes share cached RMP data");
    withCount = false;
    const withoutCount = await run({ query: "biology", minGpa: 3, sortByGpa: true });
    assert.deepEqual(withoutCount.map((s: SectionWithCourse) => s.id), ["20000"], "Pagination still works when count headers are unavailable");
  } finally { globalThis.fetch = originalFetch; await server.close(); }
});
