import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../../', import.meta.url));
const snapshot = 'backend/data/all-school-grades-2026-12-06.json';
const sourceText = fs.readFileSync(path.join(root, snapshot), 'utf8');
const source = JSON.parse(sourceText);
const manifestPath = path.join(root, 'web/src/data/grade-history-manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
// Always rebuild from the immutable prior release, including on a second run.
const previous = path.join(root, 'web/public/data/grades/2026-12-06-finance');
const dataPath = '/data/grades/2026-12-06-all-schools';
const destination = path.join(root, 'web/public', dataPath);
const sourceId = 'mcgAllSchools2026';
const points = { A:4, 'B+':3.5, B:3, 'C+':2.5, C:2, D:1, F:0, XF:0 };
const start = source.period.from.year * 10 + source.period.from.code;
const end = source.period.to.year * 10 + source.period.to.code;
if (start !== 20211 || end !== 20259 || JSON.stringify(source.gradeOrder) !== JSON.stringify(['A','B+','B','C+','C','D','F'])) throw Error('Unexpected source period or grading scale');
const subjects = new Map(fs.readdirSync(previous).filter(f => /^\d{3}\.json$/.test(f)).map(file =>
  [file.slice(0,3), JSON.parse(fs.readFileSync(path.join(previous,file), 'utf8'))]));
const summaries = JSON.parse(fs.readFileSync(path.join(previous,'summaries.json'),'utf8'));
const totals = manifest.grades.map(() => 0);
const importedTotals = manifest.grades.map(() => 0);
const seen = new Set();
const schools = {};
let letters = 0, newCourses = 0, unknownOutcomes = 0;
for (const histories of subjects.values()) for (const terms of Object.values(histories)) for (const term of terms) {
  term.counts.forEach((n,i) => totals[i] += n);
  unknownOutcomes += term.unclassifiedOtherGrades ?? 0;
}
for (const [code, letterCounts] of source.courses) {
  if (!/^\d{2}:\d{3}:\d{3}$/.test(code) || seen.has(code)) throw Error('Invalid or duplicate course identity');
  seen.add(code);
  if (!Array.isArray(letterCounts) || letterCounts.length !== 7 || !letterCounts.every(n => Number.isSafeInteger(n) && n >= 0) || !letterCounts.some(n => n > 0)) throw Error('Invalid grade counts');
  const [school,subject] = code.split(':');
  if (!subjects.has(subject)) subjects.set(subject,{});
  const histories = subjects.get(subject);
  const existing = histories[code] ?? [];
  if (existing.some(t => {
    const from = t.period ? t.period.from.year * 10 + t.period.from.code : t.year * 10 + t.code;
    const to = t.period ? t.period.to.year * 10 + t.period.to.code : t.year * 10 + t.code;
    return from <= end && to >= start;
  })) throw Error(`Overlapping grade coverage: ${code}`);
  const counts = manifest.grades.map(() => 0);
  source.gradeOrder.forEach((grade,i) => {
    const index = manifest.grades.indexOf(grade);
    if (index < 0) throw Error('Unknown grade');
    counts[index] = letterCounts[i]; importedTotals[index] += letterCounts[i]; totals[index] += letterCounts[i]; letters += letterCounts[i];
  });
  if (!existing.length) newCourses++;
  schools[school] ??= { courses:0,letterGrades:0 };
  schools[school].courses++;
  schools[school].letterGrades += letterCounts.reduce((a,b)=>a+b,0);
  histories[code] = [...existing, {year:2025,code:9,period:source.period,counts,sections:null,sourceId,nonLetterGradesComplete:false}]
    .sort((a,b) => b.year-a.year || b.code-a.code);
  let n=0, weighted=0;
  for (const t of histories[code]) for (const [grade,value] of Object.entries(points)) {
    const count=t.counts[manifest.grades.indexOf(grade)]; n+=count; weighted+=count*value;
  }
  summaries[code]=[n ? weighted/n : null,n];
}
if (seen.size !== source.expectedCourses || letters !== source.expectedLetterGrades) throw Error('Source totals do not reconcile');
fs.mkdirSync(destination,{recursive:true});
for (const [subject,data] of [...subjects].sort(([a],[b])=>a.localeCompare(b))) fs.writeFileSync(path.join(destination,`${subject}.json`),JSON.stringify(data)+'\n');
fs.writeFileSync(path.join(destination,'summaries.json'),JSON.stringify(summaries)+'\n');
manifest.dataPath=dataPath; manifest.releasedFileDate=source.checkedAt;
manifest.gradeTotals=totals; manifest.unclassifiedOtherGrades=unknownOutcomes;
manifest.courses=Object.keys(summaries).length;
manifest.subjects=[...subjects.keys()].sort();
manifest.units=[...new Set(Object.keys(summaries).map(c=>c.slice(0,2)))].sort();
manifest.coverageNote='Published grade histories across Rutgers schools. SAS retains semester records; other schools include combined Spring 2021–Fall 2025 letter grades and separate Spring 2026 records where available. Coverage varies by exact course; unavailable grades and school-code mappings are not inferred.';
manifest.sources=manifest.sources.filter(s=>s.id!==sourceId);
manifest.sources.push({id:sourceId,label:'My Class Grades published Rutgers histories',source:source.source,snapshot,
  sha256:createHash('sha256').update(sourceText).digest('hex'),importedRows:seen.size,importedLetterGrades:letters,
  importedGradeTotals:importedTotals,newCourses,period:source.period,
  coverage:'Combined Spring 2021–Fall 2025 letter-grade distributions, matched by exact school/subject/course code. Previously covered periods are excluded. No individual semester, section count, professor attribution, or non-letter outcome totals are inferred.'});
fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({importedCourses:seen.size,addedLetterGrades:letters,newCourses,courses:manifest.courses,subjects:manifest.subjects.length,units:manifest.units,schools}));
