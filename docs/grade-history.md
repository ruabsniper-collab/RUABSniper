# Rutgers grade history

Source: Rutgers University, via [Grades LLC's public-records archive](https://foia.grades.llc/schools/rutgers/requests/20a826d3/dataset).

The individually released [workbook](https://files.grades.llc/rutgers/20a826d3/rutgers-20a826d3-2026-09-21-1.xlsx) is published as received from Rutgers. Its SHA-256 is `23ba5658bec86df80005dd6c57a3e9c944b4c9a10cc92fd6f1168a987afdfa76`. Credit Rutgers University and Grades LLC with the source link when displaying its data, as requested in the [archive's terms](https://grades.llc/terms).

## Coverage and matching

- Actual rows cover Winter 2021 through Spring 2026, rather than every term originally requested.
- All 43,532 source rows have offering unit `01` (School of Arts and Sciences). There are 3,148 distinct full course codes across 86 subjects and 1,166,385 reported grade observations, including non-GPA marks.
- Course identity is the full school:subject:course code from Rutgers SOC's `courseString`. Never infer school `01` from a subject/course pair or match by title. Alternate listings whose old cached metadata lacks a full code remain unmatched until the catalog import refreshes them.
- The workbook has no instructor identifiers. The UI describes all-instructor course totals and does not present them as a professor's grade distribution.
- SEBS courses such as Academic Mentoring (`11:015:112`) are outside this release. Do not infer an SAS GPA for them or treat a missing record as zero/pass-fail. Missing-data badges link to coverage details and a subject lookup on My Class Grades; the external site's records are not imported or presented as our verified GPA data.

## Calculations

Sum released counts by full course code and semester. Empty grade-count cells contribute zero. Preserve every released count, including two numeric/text section-ID pairs with different counts; do not discard either row by normalizing the section ID. The importer rejects exact duplicate source row identifiers and reconciles every grade column across input and exported files.

GPA is weighted by counts, not an average of section averages. Use A=4, B+=3.5, B=3, C+=2.5, C=2, D=1, F/XF=0. Exclude other marks (including PA, NC, S and W) from both the GPA denominator and letter-grade chart percentages. Combine XF with F in the chart, retain it separately in the data. A-rate means A count divided by letter-grade count. Withdrawals are shown as a count outside those metrics. Zero letter grades produces no GPA or A percentage rather than zero GPA.

## Rebuild

Download the individual source workbook without modifying it. With Python and `openpyxl` available:

```text
python backend/scripts/build-grade-history.py path/to/rutgers.xlsx
```

The importer verifies the pinned source hash and columns, then writes versioned per-subject files under `web/public/data/grades/2026-08-03/` and a small source manifest under `web/src/data/`. Full grade histories load only on course details. A separate 100 KB summary file supplies GPA badges and filters, shared across all cards with one cached request. Registration and notification routing do not wait for it. No database migration or new service is required.

GPA searches paginate matching catalog rows instead of using the ordinary first-200-course bound. Public catalog details are cached for five minutes (up to four search scopes), also reused by ordinary searches; a truncated ordinary result cannot satisfy an exhaustive GPA search. Current Rutgers availability is still fetched on each refresh, concurrently with catalog/RMP loading.

RMP metadata is shared across search, course details, registration, and watches for ten minutes. Small lookups use batches of 100 names; broad lookups fetch the public directory in 1,000-row pages with up to four later pages at once. Failed or aborted requests never publish partial directory caches. Subject/core options also fetch later pages concurrently. No seat availability is cached with this metadata.

Search also warms `/api/catalog?year=...&term=...` in the background. This public endpoint packs course, section, alternate-listing and RMP metadata into compact tuples, with a five-minute CDN cache. It never includes watches, push subscriptions, credentials, or seat flags. The client decodes at most two semester snapshots, filters/ranks locally, and still requests live Rutgers availability for each search. Background refresh runs every four minutes while visible; failed warming retains the original database search as a fallback. CDN and client caching can make non-seat metadata up to about ten minutes old.

Unknown-grade courses are excluded by a minimum GPA, and placed last when only GPA sorting is enabled. GPA is a historical course-wide measure, separate from instructor RMP ratings. Card badge colors use the same light/dark semantic palette as seat status: green for GPA 3.0+, amber for 2.0–2.99, red below 2.0, and neutral for missing data. The numeric GPA and grade count remain visible so color is not the only signal.

For a new released workbook, review its schema, coverage and counts before updating the pinned hash and versioned data path. The original workbook is retained locally under ignored build-cache storage; it is not required by the deployed app.
