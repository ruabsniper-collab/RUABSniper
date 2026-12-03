"""Build static course-grade files from Rutgers' unmodified public-records workbook.

Usage: python backend/scripts/build-grade-history.py path/to/rutgers.xlsx path/to/spring-2026-new-brunswick.json
Requires openpyxl for reading only; the app has no Python/runtime dependency.
"""
import hashlib
import json
import sys
from collections import defaultdict
from pathlib import Path

import openpyxl

SOURCE = "https://foia.grades.llc/schools/rutgers/requests/20a826d3/dataset"
DOWNLOAD = "https://files.grades.llc/rutgers/20a826d3/rutgers-20a826d3-2026-09-21-1.xlsx"
EXPECTED_SHA = "23ba5658bec86df80005dd6c57a3e9c944b4c9a10cc92fd6f1168a987afdfa76"
GRADES = ["A", "B", "B+", "C", "C+", "D", "F", "H", "NC", "NG", "PA", "S", "T", "TT", "U", "W", "XF", "Z"]
LEGACY_GRADES = GRADES.copy()
GRADES += ["IN", "PIN"]
SUPPLEMENT = "https://scarletsync.app/data/grade-distributions/spring-2026-new-brunswick.json"
SUPPLEMENT_SHA = "db9324d36a44fbaf97f1be2fca5521a925e48728b0a67e839e06646346beef92"


def build(path: Path, supplement_path: Path):
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != EXPECTED_SHA:
        raise ValueError("Unexpected workbook: review the new source before replacing the historical dataset")
    workbook = openpyxl.load_workbook(path, read_only=True, data_only=True)
    sheet = workbook.worksheets[0]
    headers = next(sheet.iter_rows(min_row=2, max_row=2, values_only=True))
    if list(headers) != ["Year", "Term", "Offering Unit Cd", "Subj Cd", "Course No", "Section No", *LEGACY_GRADES]:
        raise ValueError("Unexpected source columns")
    courses = defaultdict(dict)
    seen = set()
    source_totals = [0] * len(GRADES)
    for row_number, row in enumerate(sheet.iter_rows(min_row=3, values_only=True), 3):
        year, code, unit, subject, number, section, *raw_counts = row
        if not isinstance(year, int) or code not in (0, 1, 7, 9):
            raise ValueError(f"Invalid semester in row {row_number}")
        unit, subject, number = str(unit).zfill(2), str(subject).zfill(3), str(number).zfill(3)
        if not (unit.isdigit() and len(unit) == 2 and subject.isdigit() and len(subject) == 3 and number.isdigit() and len(number) == 3):
            raise ValueError(f"Invalid course code in row {row_number}")
        # The release has two numeric/text section-ID pairs with different
        # counts. Preserve both published rows rather than discarding grades.
        key = tuple(row[:6])
        if key in seen:
            raise ValueError(f"Duplicate section in row {row_number}")
        seen.add(key)
        counts = [0 if value is None else value for value in raw_counts] + [0, 0]
        if any(type(value) is not int or value < 0 for value in counts):
            raise ValueError(f"Invalid grade count in row {row_number}")
        course_code = f"{unit}:{subject}:{number}"
        term = courses[course_code].setdefault((year, code), {"year": year, "code": code, "counts": [0] * len(GRADES), "sections": 0, "sourceId": "sas"})
        term["sections"] += 1
        for i, count in enumerate(counts):
            term["counts"][i] += count
            source_totals[i] += count
    workbook.close()
    if len(seen) != 43532:
        raise ValueError("Unexpected section count")
    sas_totals = source_totals.copy()
    supplement_digest = hashlib.sha256(supplement_path.read_bytes()).hexdigest()
    if supplement_digest != SUPPLEMENT_SHA:
        raise ValueError("Unexpected supplemental dataset: review the source before replacing it")
    supplement = json.loads(supplement_path.read_text(encoding="utf-8"))
    metadata = supplement["metadata"]
    if metadata["requestId"] != "R011116-070526" or metadata["term"] != {"code": 1, "name": "Spring", "year": 2026} or metadata["campus"] != "New Brunswick":
        raise ValueError("Unexpected supplemental coverage")
    added = overlaps = differing = empty_unmatched = 0
    used_totals = [0] * len(GRADES)
    published_totals = [0] * len(GRADES)
    supplemental_seen = set()
    for record in supplement["records"]:
        course_code = record["courseCode"]
        unit, subject, number = record["offeringUnit"], record["subject"], record["course"]
        if course_code != f"{unit}:{subject}:{number}" or record["baseId"] != f"{unit}{subject}{number}" or len(unit) != 2 or len(subject) != 3 or len(number) != 3 or not f"{unit}{subject}{number}".isdigit():
            raise ValueError("Invalid supplemental course identity")
        if course_code in supplemental_seen:
            raise ValueError("Duplicate supplemental course")
        supplemental_seen.add(course_code)
        if set(record["grades"]) - set(GRADES):
            raise ValueError("Unknown supplemental grade mark")
        counts = [record["grades"].get(grade, 0) for grade in GRADES]
        if any(type(value) is not int or value < 0 for value in counts) or sum(counts) != record["totalOutcomes"]:
            raise ValueError("Invalid supplemental grade counts")
        for i, count in enumerate(counts):
            published_totals[i] += count
        existing = courses.get(course_code, {}).get((2026, 1))
        if existing is not None:
            # The newer SAS release already covers this course-semester.
            # Preserve its counts; never add the overlapping aggregate again.
            overlaps += 1
            differing += int(existing["counts"] != counts)
            continue
        if not sum(counts):
            empty_unmatched += 1
            continue
        courses[course_code][(2026, 1)] = {"year": 2026, "code": 1, "counts": counts, "sections": None, "sourceId": "nb2026"}
        added += 1
        for i, count in enumerate(counts):
            source_totals[i] += count
            used_totals[i] += count
    if len(supplemental_seen) != 4068 or sum(published_totals) != 219270:
        raise ValueError("Supplemental source totals changed")
    subjects = defaultdict(dict)
    output_totals = [0] * len(GRADES)
    for course_code, terms in sorted(courses.items()):
        series = sorted(terms.values(), key=lambda term: (term["year"], term["code"]), reverse=True)
        subjects[course_code.split(":")[1]][course_code] = series
        for term in series:
            for i, count in enumerate(term["counts"]):
                output_totals[i] += count
    assert output_totals == source_totals, "Export must preserve every released grade count"
    root = Path(__file__).resolve().parents[2]
    destination = root / "web/public/data/grades/2026-12-02"
    destination.mkdir(parents=True, exist_ok=True)
    for subject, histories in subjects.items():
        (destination / f"{subject}.json").write_text(json.dumps(histories, separators=(",", ":")) + "\n", encoding="utf-8")
    points = {"A": 4, "B+": 3.5, "B": 3, "C+": 2.5, "C": 2, "D": 1, "F": 0, "XF": 0}
    summaries = {}
    for course_code, terms in courses.items():
        counts = [sum(term["counts"][i] for term in terms.values()) for i in range(len(GRADES))]
        letter_grades = sum(counts[GRADES.index(grade)] for grade in points)
        total_points = sum(counts[GRADES.index(grade)] * value for grade, value in points.items())
        summaries[course_code] = [total_points / letter_grades if letter_grades else None, letter_grades]
    (destination / "summaries.json").write_text(json.dumps(summaries, separators=(",", ":"), sort_keys=True) + "\n", encoding="utf-8")
    manifest = {"source": SOURCE, "download": DOWNLOAD, "sha256": digest, "releasedFileDate": "2026-12-02", "dataPath": "/data/grades/2026-12-02",
                "grades": GRADES, "subjects": sorted(subjects), "units": sorted({key.split(":")[0] for key in courses}),
                "courses": len(courses), "sectionTerms": len(seen), "gradeTotals": source_totals,
                "firstTerm": {"year": 2021, "code": 0}, "lastTerm": {"year": 2026, "code": 1},
                "coverageNote": "SAS: Winter 2021–Spring 2026. Other included New Brunswick schools: Spring 2026 only.",
                "sources": [
                    {"id": "sas", "label": "Rutgers University, via Grades LLC", "source": SOURCE, "download": DOWNLOAD, "sha256": digest,
                     "sourceRows": len(seen), "gradeTotals": sas_totals, "coverage": "School 01, Winter 2021–Spring 2026"},
                    {"id": "nb2026", "label": "Rutgers University OPRA R011116-070526, via Scarlet Sync", "source": SUPPLEMENT, "download": SUPPLEMENT,
                     "sha256": supplement_digest, "receivedDate": metadata["receivedDate"], "sourceFile": metadata["sourceFile"], "sourceWorkbookSha256": metadata["sourceSha256"],
                     "sourceRows": len(supplemental_seen), "gradeTotals": published_totals, "importedRows": added, "importedGradeTotals": used_totals,
                     "overlappingRowsSkipped": overlaps, "overlappingRowsWithDifferentCounts": differing, "emptyUnmatchedRowsSkipped": empty_unmatched,
                     "coverage": metadata["coverageNote"]}
                ]}
    manifest_path = root / "web/src/data/grade-history-manifest.json"
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"courses": len(courses), "subjects": len(subjects), "sectionTerms": len(seen), "grades": sum(source_totals), "bytes": sum(p.stat().st_size for p in destination.glob("*.json"))}))


if __name__ == "__main__":
    build(Path(sys.argv[1]), Path(sys.argv[2]))
