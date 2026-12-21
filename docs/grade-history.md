# Rutgers grade history

## Instructor breakdowns (December 14)

Data comes from Rutgers University through the [Grades LLC archive](https://foia.grades.llc/schools/rutgers) and the [Rutgers Schedule of Classes](https://classes.rutgers.edu/). The instructor picker is a subset of the SAS workbook. It adds no grades to the default course totals. It covers 993,239 letter grades, 8,284 course/listing combinations and 2,108 courses in 73 subjects from Spring 2021 through Spring 2026. Withdrawals use the original course totals and only appear when the selected records have complete outcome data.

The archived schedule lists the instructor assigned to the section. This is not proof of who graded each student. Join only New Brunswick listings with a matching year, term, full course code and section number. Drop ambiguous section keys, staff placeholders and instructor/course terms with fewer than ten letter grades. Keep surname-only listings separate from full names. Group shared sections by their exact sorted roster, counting each section once. Surname labels may combine people with the same surname. For math, the [department schedules](https://www.math.rutgers.edu/resources/teaching-schedules) can resolve a surname or shared assignment when one explicit lecture listing covers that section and the archived class roster corroborates it. The current files live in 2026-12-14-listings. Earlier files remain available for older clients. Winter 2021 had no matching archived schedule. The other schools' aggregate releases cannot establish section instructors.

With the original pinned workbook in `backend/node_modules/.cache/grade-history/rutgers.xlsx`, run `node backend/scripts/instructor-grades.mjs` from the repository root. This uses Windows tar or Unix unzip and caches the public schedule extracts by term. Review any differences in the recorded SHA-256 digests in `backend/data/instructor-grade-sources.json` before publishing. The importer reconciles workbook counts to the existing course histories and the tests bound each named grade count by that same semester's course total. Instructor files are split by subject and only requested on a course page. Bump the instructor data directory and the loader together on future releases.

## All-school extension (December 6)

The `/data/grades/2026-12-06-all-schools/` release preserves all 5,878 previously covered courses and adds **841,188 letter grades across 4,788 exact course histories**. This includes 2,703 new course identities, bringing the full dataset to **8,581 courses, 241 subject codes and 23 school codes**. Older distributions now extend ROTC, SC&I, Education, Mason Gross, Social Work, Bloustein, SEBS, Psychology, Pharmacy, Business, labor studies and Nursing, including their published graduate listings. SAS and Engineering retain their existing records.

Exact public chart counts are retained in `backend/data/all-school-grades-2026-12-06.json`, with independently reconciled transfer fingerprints, school totals and a source SHA-256 in the manifest. The sorted My Class Grades catalog has 703 pages / 8,432 listings with some grade data. We reviewed pages 1–179 and every non-SAS page (244–703); the remaining SAS-only pages retain the original, more detailed Rutgers semester workbook. Some listings have only non-letter outcomes or no letter chart and do not yield a GPA. Following a browser interruption, overlapping pages were reread; 18 identical vectors were deduplicated, and 27 already-covered Finance/Accounting vectors were excluded rather than summed.

These additional records are **combined Spring 2021–Fall 2025 letter distributions**, labeled “2021–2025 combined,” with Spring 2026 retained separately. GPA, A-rate, cards and filters use the same weighted counts. Non-letter outcome totals, professor attribution, section counts and individual-semester breakdowns are not inferred. The underlying historical non-SAS workbooks were not independently obtained; these are publisher-displayed Rutgers distributions. No source links are added to the app interface.

Course matching remains exact. In particular, older graduate Social Work `19:910` histories are not assigned to current `19:912`, `19:913` or `19:914` listings by title. The current catalog also includes school codes `22`, `26`, `50` and `75`; no usable historical letter distributions for those exact codes were found in this public catalog, and this update does not imply complete Rutgers coverage. A small or missing published sample remains small or missing.

Rebuild with `node backend/scripts/import-all-school-grade-history.mjs` after the Finance release. It always starts from that immutable release, independently rejects intersecting periods, validates identities/counts/totals, creates any newly covered subject files, and regenerates summaries and manifest totals. Repeating it is idempotent. Older versioned assets remain available for existing clients. No database migration or Ubuntu worker update is required.

## Finance extension (December 6)

The `/data/grades/2026-12-06-finance/` release retains every Engineering-release record and adds **27,602 letter grades across 26 Finance courses (`33:390`)**, including six new course IDs. There are now 5,878 courses in the full dataset. Exact published chart counts from all three Finance catalog pages are retained in `backend/data/finance-grades-2026-12-06.json`, with its SHA-256 in the source manifest.

As with Engineering, these are **combined Spring 2021–Fall 2025 letter distributions**, labeled “2021–2025 combined,” with Spring 2026 kept separate. Neither professor/individual-semester attribution nor non-letter outcome totals are inferred. Source links are not added to the app interface. Financial Management (`33:390:300`) expands from 766 to 5,936 letter grades; Corporate Finance (`33:390:400`), 399 to 3,345; Derivatives (`33:390:420`), 334 to 2,874. Their combined weighted GPAs are approximately 3.14, 3.23 and 3.28 respectively.

Run `node backend/scripts/import-finance-grade-history.mjs` after the Engineering importer to rebuild this extension. It always starts from the immutable Engineering release, validates exact course identity/counts/source totals, rejects intersecting coverage, and recalculates weighted summaries. Old assets remain available to older clients. These are publisher-displayed Rutgers distributions; the underlying historical Finance workbook was not independently downloaded.

## Engineering extension (December 6)

The `/data/grades/2026-12-06-engineering/` release retains every previous record and adds **109,405 letter grades for 273 School of Engineering courses**, captured from exact accessible chart descriptions across all 27 public My Class Grades catalog pages. The checked snapshot is `backend/data/engineering-grades-2026-12-06.json`. Its 273-row transfer fingerprint was independently reconciled against the browser capture (`dad2246d334a9bc3`, FNV-1a 64); the source manifest records the snapshot's SHA-256. Eight subjects are covered: 125, 155, 180, 332, 440, 540, 635 and 650. There are 119 newly covered course IDs, taking the entire dataset from 5,753 to 5,872 courses.

These are **combined Spring 2021–Fall 2025 course distributions**, not individual semester records. Each carries an explicit `period`, a null section count and `nonLetterGradesComplete: false`. The UI labels the selection “2021–2025 combined”; it never labels it Fall 2025 or counts it as one semester. Spring 2026 stays separate. GPA and A-rate use the exact letter counts. Non-letter totals and withdrawals remain unknown, rather than being reported as zero. Publisher prose, professor ratings and instructor identities are not imported. No source links are added to the app interface.

The repeatable `node backend/scripts/import-engineering-grade-history.mjs` importer starts from the immutable December 6 release. It validates school/subject/course identity, uniqueness, grade counts and source totals, and rejects **any intersecting existing term or period**, rather than adding overlapping populations. It recalculates weighted summaries used by cards, filters and details. Old asset paths remain available to old clients. Electromagnetic Fields (`14:332:382`) grows from 32 to 172 letter grades, with combined GPA `584.5 / 172 = 3.3982558139534884`.

To reproduce the full chain, build December 2 first, run the mentoring/accounting extension below, then run the Engineering importer. These records were published by My Class Grades as Rutgers-released distributions; the underlying historical Engineering workbook was not independently downloaded. This expands the available historical sample, not every Engineering course or every semester.

## December 6 extension

The versioned `/data/grades/2026-12-06/` dataset preserves every record in the December 2 release and adds 15 disjoint course-semesters from My Class Grades' public Rutgers history tables. Source snapshots are checked into `backend/data/my-class-grades-2026-12-06.json`, including exact letter-grade counts, exact displayed semester totals, source URLs, and the displayed non-letter percentages. These are publisher-displayed records, not an independently obtained Rutgers workbook. No professor identity is inferred.

- Academic Mentoring (`11:015:112`): five fall terms, 2021–2025; 1,064 additional letter grades and 15 withdrawals. Combined with Spring 2026: 1,137 letter grades across six terms; weighted GPA 3.6103781882145998.
- Intro Financial Accounting (`33:010:272`): ten spring/fall terms, 2021–2025; 10,045 additional letter grades. Combined with Spring 2026: 11,290 letter grades across eleven terms; weighted GPA 2.5352967227635075.
- The Accounting snapshot contains 953 additional non-letter outcomes. Its displayed mark breakdown does not fully reconcile with exact published totals. These outcomes are preserved as `unclassifiedOtherGrades`, excluded from GPA and A-rate, and never relabeled as a guessed withdrawal or pass/fail count. A combined withdrawal total is returned as unknown when these records are included. Mentoring's withdrawal counts reconcile uniquely to each exact semester total and the displayed percentages.
- Electroanalytical Chemistry (`01:160:459`) remains unchanged: the additional publisher also reports just one A and one B from Fall 2022.

Rebuild the original December 2 dataset using the command below first, then run `node backend/scripts/import-additional-grade-history.mjs`. The extension always starts from the immutable December 2 files, rejects overlapping exact course-semesters, validates totals, regenerates the two course GPA summaries, and writes to a new versioned path so older clients keep their original files. Repeating this command does not add counts twice. The source hash and coverage limits remain in the manifest; no source links are added to the app interface.

The remaining sections describe the unchanged baseline release.

Sources: Rutgers University, via [Grades LLC's public-records archive](https://foia.grades.llc/schools/rutgers/requests/20a826d3/dataset) and [Scarlet Sync's published Spring 2026 New Brunswick OPRA dataset](https://scarletsync.app/data/grade-distributions/spring-2026-new-brunswick.json).

The individually released [workbook](https://files.grades.llc/rutgers/20a826d3/rutgers-20a826d3-2026-09-21-1.xlsx) is published as received from Rutgers. Its SHA-256 is `23ba5658bec86df80005dd6c57a3e9c944b4c9a10cc92fd6f1168a987afdfa76`. Credit Rutgers University and Grades LLC with the source link when displaying its data, as requested in the [archive's terms](https://grades.llc/terms).

The supplemental public JSON has SHA-256 `db9324d36a44fbaf97f1be2fca5521a925e48728b0a67e839e06646346beef92`. Its metadata identifies Rutgers OPRA request `R011116-070526`, received July 15, 2026, and source workbook `S26_NB_Grade_Distribution_OPRA_7.15.26.xlsx` (publisher-reported workbook SHA-256 `57a3258fbe90f3a23a5201dda4b1797fd05cc6b142924b65164708269dfc8d1f`). The JSON's identity, counts, totals, and hash are verified by our importer; the underlying workbook is not independently downloaded. Credit Rutgers and Scarlet Sync for this supplemental publication. No course-guide prose, ratings, or site code is imported.

## Coverage and matching

- SAS history covers Winter 2021 through Spring 2026. Other included New Brunswick schools have Spring 2026 only; do not describe them as multi-year histories.
- The original SAS release has 43,532 section rows, 3,148 courses, 86 subjects, and 1,166,385 reported outcomes.
- The supplement has 4,068 unique course aggregates and 219,270 outcomes. We import 2,605 additional nonempty courses, adding 123,011 outcomes. We skip 233 unmatched empty records and 1,230 overlapping course-semesters, including 22 whose counts differ. The existing newer SAS release wins each overlap; counts from the two releases are never summed for the same course-semester.
- Combined coverage: 5,753 courses, 233 subject codes, 22 school codes, and 1,289,396 reported outcomes. This includes SEBS, Engineering, Business, Mason Gross, and graduate schools, not every Rutgers course or campus.
- Course identity is the full school:subject:course code from Rutgers SOC's `courseString`. Never infer school `01` from a subject/course pair or match by title. Alternate listings whose old cached metadata lacks a full code remain unmatched until the catalog import refreshes them.
- Neither source supplies usable professor identifiers. The UI describes all-instructor course totals and does not present them as a professor's grade distribution. Supplemental records have `sections: null` because a course aggregate is not a section count.
- Academic Mentoring (`11:015:112`) now has Spring 2026 records: 77 total outcomes, 73 letter grades, 4 withdrawals, and GPA `230.5 / 73 = 3.1575342465753424`. Missing records still do not mean zero GPA or pass/fail. My Class Grades remains only an external fallback link; its data is not imported.

## Calculations

Sum released counts by full course code and semester. Empty grade-count cells contribute zero. Preserve every released count, including two numeric/text section-ID pairs with different counts; do not discard either row by normalizing the section ID. The importer rejects exact duplicate source row identifiers and reconciles every grade column across input and exported files.

GPA is weighted by counts, not an average of section averages. Use A=4, B+=3.5, B=3, C+=2.5, C=2, D=1, F/XF=0. Exclude other marks (including PA, NC, S, W, IN and PIN) from both the GPA denominator and letter-grade chart percentages. Combine XF with F in the chart, retain it separately in the data. A-rate means A count divided by letter-grade count. Withdrawals are shown as a count outside those metrics. Zero letter grades produces no GPA or A percentage rather than zero GPA.

## Rebuild

Download both individual source files without modifying them. With Python and `openpyxl` available for read-only workbook extraction:

```text
python backend/scripts/build-grade-history.py path/to/rutgers.xlsx path/to/spring-2026-new-brunswick.json
```

The importer verifies both pinned hashes, source columns, exact IDs, unique records, and totals, then writes versioned per-subject files under `web/public/data/grades/2026-12-02/` and a source manifest under `web/src/data/`. Existing SAS files remain available at the earlier versioned URL for older clients. Every exported term records its source, and the UI cites the source(s) for the selected terms. Full histories load only on course details. A separate 178 KB summary file supplies GPA badges and filters through one shared cached request. Registration and notification routing do not wait for it. No database migration or server update is required.

GPA searches paginate matching catalog rows instead of using the ordinary first-200-course bound. Public catalog details are cached for five minutes (up to four search scopes), also reused by ordinary searches; a truncated ordinary result cannot satisfy an exhaustive GPA search. Current Rutgers availability is still fetched on each refresh, concurrently with catalog/RMP loading.

RMP metadata is shared across search, course details, registration, and watches for ten minutes. Small lookups use batches of 100 names; broad lookups fetch the public directory in 1,000-row pages with up to four later pages at once. Failed or aborted requests never publish partial directory caches. Subject/core options also fetch later pages concurrently. No seat availability is cached with this metadata.

Search also warms `/api/catalog?year=...&term=...` in the background. This public endpoint packs course, section, alternate-listing and RMP metadata into compact tuples, with a five-minute CDN cache. It never includes watches, push subscriptions, credentials, or seat flags. The client decodes at most two semester snapshots, filters/ranks locally, and still requests live Rutgers availability for each search. Background refresh runs every four minutes while visible; failed warming retains the original database search as a fallback. CDN and client caching can make non-seat metadata up to about ten minutes old.

Unknown-grade courses are excluded by a minimum GPA, and placed last when only GPA sorting is enabled. GPA is a historical course-wide measure, separate from instructor RMP ratings. Card badge colors use the same light/dark semantic palette as seat status: green for GPA 3.0+, amber for 2.0–2.99, red below 2.0, and neutral for missing data. The numeric GPA and grade count remain visible so color is not the only signal.

For a new released workbook, review its schema, coverage and counts before updating the pinned hash and versioned data path. The original workbook is retained locally under ignored build-cache storage; it is not required by the deployed app.

## Semester detail for the largest combined records

On December 14, 2026 we transcribed 99 semester charts covering 94,174 letter grades from the public My Class Grades course pages. The ten largest combined records by letter count are in `web/src/data/semester-breakdowns.json`. Each row contains year, Rutgers term code, A, B, B+, C, C+, D and F, in that order. For example, [Theater Appreciation](https://myclassgrades.com/school/rutgers/course/07:965-211) has ten terms before Spring 2026. To locate another source page, replace the course code's last colon with a hyphen in the URL.

The course detail loader replaces a combined record only if every count reconciles and each semester is unique and within the original period. Keep the original totals for search and fallback. Never infer missing semesters, instructor assignments or withdrawals from the charts. Add new rows from the public semester tables and run the full grade-history tests before release.

[Quantitative Designs](https://myclassgrades.com/school/rutgers/course/15:291-518?term=20271) has one published term, Fall 2025. The record contains 16 A grades, one B+, and two other outcomes. When the source supplies an exact semester total, append it to the row after the F count. This preserves the published total without assigning a mark to the two other outcomes. The GPA sample remains 17 letter grades. The public [Intro to Stats ED listing](https://myclassgrades.com/school/rutgers/course/15:291-530?term=20271) has no grade distribution.

## Spring 2027 professor audit

Run `node backend/scripts/audit-instructors.mjs --refresh` from the repo root to refresh the public catalog and RMP course codes. Review the generated course-matches.json diff before release. Matches use a Rutgers profile with course evidence and a pinned ID. User-entered course codes can be inaccurate. Keep ambiguous profiles unresolved. This audit is separate from grade attribution and adds no requests at runtime.
