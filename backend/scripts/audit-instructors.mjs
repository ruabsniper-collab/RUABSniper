import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
const cache = fileURLToPath(new URL("../node_modules/.cache/grade-history/",import.meta.url));
const output = new URL("../../web/src/data/course-matches.json",import.meta.url);
const aliases = {
  "013":["AMES"],"070":["ANTHR","ANTHRO"],"080":["ART","ARTAPPREC"],"082":["ARTHI"],
  "115":["BIOCHEM"],"126":["BIOTE"],"136":["BAIT","BUSPROG"],"155":["CBE"],"180":["CEE"],
  "189":["INTROTOCOMM","DCIM"],"195":["COLIT"],"206":["DANCE"],"216":["EENR"],
  "351":["CRWR","CW","CRWRI"],"358":["ENGL"],"375":["ENVSCI"],"377":["EXSCI","EXS"],
  "400":["FOODS","FOOD"],"470":["GER"],"506":["HIST"],"533":["HRM"],"547":["ITI"],
  "565":["JAPANESE","JPN"],"567":["JMS","JOURN"],"575":["LABOR","LSER"],"578":["LER"],
  "615":["LING"],"620":["MNGMT"],"630":["MARKETING","MKTG","MKT"],"635":["MSE"],
  "667":["MEDST"],"680":["MICROBIO","GENMICRO"],"681":["MOLGEN"],"694":["MBB","MOLBIO"],
  "700":["MUS"],"776":["PLANTSCI"],"833":["PUBLICPOLICY"],"840":["REL","RELIGION","RELIG"],
  "910":["SSW","SW"],"988":["GENDER"],
  "119":["BIO"],"125":["BME"],"160":["CHEM"],"192":["COMM"],"198":["CS"],
  "202":["CRIM"],"220":["ECON","ECO"],"332":["ECE"],"350":["ENGL"],"355":["EXPOS"],
  "390":["FIN"],"447":["GENETICS"],"512":["HIST"],"640":["MATH","CALC"],
  "650":["MAE"],"730":["PHIL"],"750":["PHY","PHYS","PHYSICS"],"790":["POLSCI"],
  "830":["PSYCH","PSY","PSYC"],"920":["SOC"],"960":["STAT","STATS"]
};
const norm = value => value?.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^a-z]/g,"");
export function evidence(profile, code, subject) {
  if (profile?.school?.legacyId !== 825 || !profile.firstName || !profile.lastName) return;
  const [unit,dept,num] = code.split(":");
  const same = norm(profile.department) === norm(subject) && !!norm(subject);
  for (const row of profile.courseCodes ?? []) {
    const key = row.courseName.toUpperCase().replace(/[: -]/g,"");
    if (key === unit+dept+num || key === dept+num ||
      (aliases[dept] ?? []).some(a => key === a+num) ||
      (same && key === num && row.courseCount >= 2)) return row.courseName;
  }
}
async function query(ids){const query='{'+ids.map(id=>'t'+id+':node(id:"'+Buffer.from('Teacher-'+id).toString('base64')+'"){... on Teacher {legacyId firstName lastName department school {legacyId} courseCodes {courseName courseCount}}}').join(' ')+'}';const resp=await fetch('https://www.ratemyprofessors.com/graphql',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Basic dGVzdDp0ZXN0'},body:JSON.stringify({query}),signal:AbortSignal.timeout(15000)});if(!resp.ok)throw Error(resp.status);return resp.json()}
async function run() {
  const file = cache+"catalog-2027-1.json", profiles = cache+"rmp-codes.json";
  if (!existsSync(file) || process.argv.includes("--refresh")) {
    const resp=await fetch("https://ruabsniper.xyz/api/catalog?year=2027&term=1");
    if (!resp.ok) throw Error("Catalog unavailable");
    writeFileSync(file,JSON.stringify(await resp.json()));
  }
  const snapshot=JSON.parse(readFileSync(file));
  if(snapshot.year!==2027 || snapshot.code!==1) throw Error("Wrong semester");
  const ratings=new Map(snapshot.ratings.map(r=>[r[0],r]));
  const listings=snapshot.courses.flatMap(c=>c[9].flatMap(section=>section[3].map(n=>({
    key:n.trim().toLowerCase(),code:c[8]?.[section[1]]?.course_string ?? c[4],subject:c[2]
  }))));
  const data=existsSync(profiles)&&!process.argv.includes("--refresh")?JSON.parse(readFileSync(profiles)):{};
  const ids=[...new Set(listings.filter(l=>!l.key.includes(",")).map(l=>ratings.get(l.key)).filter(r=>r?.[10]&&r[2]>0&&!data[r[10]]).map(r=>r[10]))];
  for(let i=0;i<ids.length;i+=10){
    const res=await query(ids.slice(i,i+10));
    if(res.errors)throw Error(res.errors[0].message);
    for(const p of Object.values(res.data))if(p)data[p.legacyId]=p;
    writeFileSync(profiles,JSON.stringify(data));
    await wait(600);
  }
  const matches=new Map();
  const conflicting=new Set(listings.filter(l=>l.key.includes(",")).map(l=>l.key.split(",")[0]));
  for(const {key,code,subject} of listings){
    if(key.includes(",")||conflicting.has(key)||!code)continue;
    const r=ratings.get(key),p=data[r?.[10]];
    if(!p || r[3]<0.9 || r[4]!=="exact" || !r[2] || norm(p.lastName)!==norm(key)
      || norm(p.firstName)!==norm(r[8]) || norm(p.firstName).length<2 || !evidence(p,code,subject))continue;
    if(!matches.has(key))matches.set(key,[key,p.firstName.trim().toLowerCase(),r[10],new Set()]);
    matches.get(key)[3].add(code);
  }
  const rows=[...matches.values()].map(([k,n,id,codes])=>[k,n,id,[...codes].sort()]).sort((a,b)=>a[0].localeCompare(b[0]));
  console.log("Subjects audited",new Set(snapshot.courses.map(c=>c[1])).size,"matches",rows.length,"subjects matched",new Set(rows.flatMap(r=>r[3].map(c=>c.slice(3,6)))).size);
  writeFileSync(output,"[\n"+rows.map(row=>"  "+JSON.stringify(row)).join(",\n")+"\n]\n");
}
if (process.argv[1]===fileURLToPath(import.meta.url)) await run();
