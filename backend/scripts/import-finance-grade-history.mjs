import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../../', import.meta.url));
const snapshot = 'backend/data/finance-grades-2026-12-06.json';
const sourceText = fs.readFileSync(path.join(root, snapshot), 'utf8');
const source = JSON.parse(sourceText);
const manifestPath = path.join(root, 'web/src/data/grade-history-manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const previous = path.join(root, 'web/public/data/grades/2026-12-06-engineering');
const dataPath = '/data/grades/2026-12-06-finance';
const destination = path.join(root, 'web/public', dataPath);
const sourceId = 'mcgFinance2026';
const points = { A:4, 'B+':3.5, B:3, 'C+':2.5, C:2, D:1, F:0, XF:0 };
const start = source.period.from.year * 10 + source.period.from.code;
const end = source.period.to.year * 10 + source.period.to.code;
if (start !== 20211 || end !== 20259 || JSON.stringify(source.gradeOrder) !== JSON.stringify(['A','B+','B','C+','C','D','F'])) throw Error('Unexpected source period or grading scale');
const subjects = new Map(manifest.subjects.map(subject => [subject, JSON.parse(fs.readFileSync(path.join(previous, `${subject}.json`), 'utf8'))]));
const summaries = JSON.parse(fs.readFileSync(path.join(previous, 'summaries.json'), 'utf8'));
const totals = manifest.grades.map(() => 0);
const importedTotals = manifest.grades.map(() => 0);
const seen = new Set();
let letters = 0, newCourses = 0, unknownOutcomes = 0;
for (const histories of subjects.values()) for (const terms of Object.values(histories)) for (const term of terms) {
  term.counts.forEach((n,i) => totals[i] += n);
  unknownOutcomes += term.unclassifiedOtherGrades ?? 0;
}
for (const [code, title, letterCounts] of source.courses) {
  if (!/^33:390:\d{3}$/.test(code) || typeof title !== 'string' || !title || seen.has(code)) throw Error('Invalid or duplicate Finance course');
  seen.add(code);
  if (!Array.isArray(letterCounts) || letterCounts.length !== 7 || !letterCounts.every(n => Number.isSafeInteger(n) && n >= 0) || !letterCounts.some(n => n > 0)) throw Error('Invalid grade counts');
  const histories = subjects.get(code.split(':')[1]);
  if (!histories) throw Error('Unexpected Finance subject');
  const existing = histories[code] ?? [];
  // An aggregate period can only be added when no existing record intersects it.
  if (existing.some(t => {
    const from = t.period ? t.period.from.year * 10 + t.period.from.code : t.year * 10 + t.code;
    const to = t.period ? t.period.to.year * 10 + t.period.to.code : t.year * 10 + t.code;
    return from <= end && to >= start;
  })) throw Error(`Overlapping grade coverage: ${code}`);
  const counts = manifest.grades.map(() => 0);
  source.gradeOrder.forEach((grade,i) => {
    const index = manifest.grades.indexOf(grade);
    if (index < 0) throw Error('Unknown mark');
    counts[index] = letterCounts[i]; importedTotals[index] += letterCounts[i]; totals[index] += letterCounts[i]; letters += letterCounts[i];
  });
  if (!existing.length) newCourses++;
  histories[code] = [...existing, {year:source.period.to.year, code:source.period.to.code, period:source.period,
    counts, sections:null, sourceId, nonLetterGradesComplete:false}].sort((a,b) => b.year-a.year || b.code-a.code);
  let n=0, weighted=0;
  for (const t of histories[code]) for (const [grade,value] of Object.entries(points)) {
    const count=t.counts[manifest.grades.indexOf(grade)]; n+=count; weighted+=count*value;
  }
  summaries[code]=[n ? weighted/n : null,n];
}
if (seen.size !== source.expectedCourses || letters !== source.expectedLetterGrades) throw Error('Source totals do not reconcile');
fs.mkdirSync(destination, {recursive:true});
for (const [subject,data] of subjects) fs.writeFileSync(path.join(destination, `${subject}.json`), JSON.stringify(data)+'\n');
fs.writeFileSync(path.join(destination, 'summaries.json'), JSON.stringify(summaries)+'\n');
manifest.dataPath=dataPath; manifest.releasedFileDate=source.checkedAt;
manifest.gradeTotals=totals; manifest.unclassifiedOtherGrades=unknownOutcomes;
manifest.courses=Object.keys(summaries).length;
manifest.coverageNote='SAS: Winter 2021–Spring 2026. Engineering and Finance: combined 2021–2025 letter grades plus Spring 2026 where available. Other included New Brunswick schools: Spring 2026, plus older terms for Academic Mentoring and Intro Financial Accounting.';
manifest.sources=manifest.sources.filter(s => s.id !== sourceId);
manifest.sources.push({id:sourceId,label:'My Class Grades published Finance histories',source:source.source,snapshot,
  sha256:createHash('sha256').update(sourceText).digest('hex'),importedRows:seen.size,importedLetterGrades:letters,
  importedGradeTotals:importedTotals,newCourses,period:source.period,
  coverage:'Combined Spring 2021–Fall 2025 letter-grade distributions for 26 Finance courses (33:390). No individual semester, section count, professor attribution, or non-letter outcome totals are inferred.'});
fs.writeFileSync(manifestPath, JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({importedCourses:seen.size,addedLetterGrades:letters,newCourses,courses:manifest.courses,financialManagement:summaries['33:390:300'],corporateFinance:summaries['33:390:400'],derivatives:summaries['33:390:420']}));
