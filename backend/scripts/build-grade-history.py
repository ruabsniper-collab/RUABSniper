"""Build static course-grade files from Rutgers' unmodified public-records workbook.

Usage: python backend/scripts/build-grade-history.py path/to/rutgers.xlsx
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


def build(path: Path):
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != EXPECTED_SHA:
        raise ValueError("Unexpected workbook: review the new source before replacing the historical dataset")
    workbook = openpyxl.load_workbook(path, read_only=True, data_only=True)
    sheet = workbook.worksheets[0]
    headers = next(sheet.iter_rows(min_row=2, max_row=2, values_only=True))
    if list(headers) != ["Year", "Term", "Offering Unit Cd", "Subj Cd", "Course No", "Section No", *GRADES]:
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
        counts = [0 if value is None else value for value in raw_counts]
        if any(type(value) is not int or value < 0 for value in counts):
            raise ValueError(f"Invalid grade count in row {row_number}")
        course_code = f"{unit}:{subject}:{number}"
        term = courses[course_code].setdefault((year, code), {"year": year, "code": code, "counts": [0] * len(GRADES), "sections": 0})
        term["sections"] += 1
        for i, count in enumerate(counts):
            term["counts"][i] += count
            source_totals[i] += count
    workbook.close()
    if len(seen) != 43532:
        raise ValueError("Unexpected section count")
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
    destination = root / "web/public/data/grades/2026-08-03"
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
    manifest = {"source": SOURCE, "download": DOWNLOAD, "sha256": digest, "releasedFileDate": "2026-08-03", "dataPath": "/data/grades/2026-08-03",
                "grades": GRADES, "subjects": sorted(subjects), "units": sorted({key.split(":")[0] for key in courses}),
                "courses": len(courses), "sectionTerms": len(seen), "gradeTotals": source_totals,
                "firstTerm": {"year": 2021, "code": 0}, "lastTerm": {"year": 2026, "code": 1}}
    manifest_path = root / "web/src/data/grade-history-manifest.json"
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"courses": len(courses), "subjects": len(subjects), "sectionTerms": len(seen), "grades": sum(source_totals), "bytes": sum(p.stat().st_size for p in destination.glob("*.json"))}))


if __name__ == "__main__":
    build(Path(sys.argv[1]))
