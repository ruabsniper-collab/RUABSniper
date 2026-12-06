import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../../', import.meta.url));
const sourcePath = path.join(root, 'backend/data/my-class-grades-2026-12-06.json');
const sourceText = fs.readFileSync(sourcePath, 'utf8');
const source = JSON.parse(sourceText);
const manifestPath = path.join(root, 'web/src/data/grade-history-manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const sourceId = 'mcg2026';
const outputPath = '/data/grades/2026-12-06';
const previousPath = '/data/grades/2026-12-02';
// Start from the immutable previous release so rerunning cannot duplicate grades.
const previous = path.join(root, 'web/public', previousPath);
const destination = path.join(root, 'web/public', outputPath);
const points = { A:4, 'B+':3.5, B:3, 'C+':2.5, C:2, D:1, F:0, XF:0 };
const importedTotals = manifest.grades.map(() => 0);
let addedTerms = 0, addedLetterGrades = 0, unclassifiedOtherGrades = 0;
fs.mkdirSync(destination, {recursive:true});
for (const file of fs.readdirSync(previous)) fs.copyFileSync(path.join(previous,file), path.join(destination,file));
const editedSubjects = new Map();
for (const course of source.courses) {
  const subject = course.code.split(':')[1];
  if (!/^\d{2}:\d{3}:\d{3}$/.test(course.code)) throw Error('Invalid course identity');
  let data = editedSubjects.get(subject);
  if (!data) { data = JSON.parse(fs.readFileSync(path.join(destination,`${subject}.json`),'utf8')); editedSubjects.set(subject,data); }
  if (!data[course.code]) throw Error('Supplement must extend an existing exact course');
  let courseTotal=0;
  for (const term of course.terms) {
    if (data[course.code].some(t=>t.year===term.year && t.code===term.code)) throw Error('Overlapping source semester');
    if (!Number.isInteger(term.year) || ![0,1,7,9].includes(term.code) || term.letterCounts.length!==source.gradeOrder.length) throw Error('Invalid source term');
    const counts = manifest.grades.map(()=>0);
    source.gradeOrder.forEach((grade,i)=>{ if (!(grade in points)) throw Error('Unexpected letter mark'); counts[manifest.grades.indexOf(grade)]=term.letterCounts[i]; });
    for (const [grade,count] of Object.entries(term.nonLetterCounts ?? {})) {
      if (!(manifest.grades.includes(grade)) || grade in points) throw Error('Unrecognized non-letter mark');
      counts[manifest.grades.indexOf(grade)]=count;
    }
    const unknown = term.unclassifiedOtherGrades ?? 0;
    if (![...counts,unknown].every(n=>Number.isSafeInteger(n)&&n>=0) || counts.reduce((a,b)=>a+b,0)+unknown!==term.reportedTotal) throw Error('Source outcome totals do not reconcile');
    data[course.code].push({year:term.year,code:term.code,counts,sections:null,sourceId,...(unknown?{unclassifiedOtherGrades:unknown}:{})});
    counts.forEach((count,i)=>importedTotals[i]+=count);
    unclassifiedOtherGrades+=unknown;
    addedLetterGrades+=term.letterCounts.reduce((a,b)=>a+b,0); addedTerms++; courseTotal+=term.reportedTotal;
  }
  if (courseTotal!==course.reportedAllOutcomes) throw Error('Course source totals do not reconcile');
  data[course.code].sort((a,b)=>b.year-a.year||b.code-a.code);
}
for (const [subject,data] of editedSubjects) fs.writeFileSync(path.join(destination,`${subject}.json`),JSON.stringify(data)+'\n');
const summaries = JSON.parse(fs.readFileSync(path.join(previous,'summaries.json'),'utf8'));
for (const data of editedSubjects.values()) for (const course of source.courses) {
  if (!data[course.code]) continue;
  let n=0,p=0;
  for(const t of data[course.code]) for(const [grade,value] of Object.entries(points)){const count=t.counts[manifest.grades.indexOf(grade)];n+=count;p+=count*value;}
  summaries[course.code]=[n?p/n:null,n];
}
fs.writeFileSync(path.join(destination,'summaries.json'),JSON.stringify(summaries)+'\n');
const previousTotals = manifest.grades.map(()=>0);
for (const subject of manifest.subjects) {
  const histories=JSON.parse(fs.readFileSync(path.join(previous,`${subject}.json`),'utf8'));
  for(const terms of Object.values(histories)) for(const term of terms) term.counts.forEach((n,i)=>previousTotals[i]+=n);
}
manifest.gradeTotals=previousTotals.map((n,i)=>n+importedTotals[i]);
manifest.unclassifiedOtherGrades=unclassifiedOtherGrades;
manifest.releasedFileDate='2026-12-06'; manifest.dataPath=outputPath;
manifest.coverageNote='SAS: Winter 2021–Spring 2026. Other included New Brunswick schools: Spring 2026, plus older terms for Academic Mentoring and Intro Financial Accounting.';
manifest.sources=manifest.sources.filter(s=>s.id!==sourceId);
manifest.sources.push({id:sourceId,label:'My Class Grades published Rutgers course histories',source:'https://myclassgrades.com/school/rutgers',snapshot:'backend/data/my-class-grades-2026-12-06.json',sha256:createHash('sha256').update(sourceText).digest('hex'),importedRows:addedTerms,importedLetterGrades:addedLetterGrades,importedGradeTotals:importedTotals,unclassifiedOtherGrades,coverage:'Academic Mentoring: Fall 2021–Fall 2025; Intro Financial Accounting: Spring 2021–Fall 2025. No professor attribution. Accounting non-letter marks are not individually classified.'});
fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({addedTerms,addedLetterGrades,unclassifiedOtherGrades,summaries:source.courses.map(c=>({code:c.code,summary:summaries[c.code]}))}));
