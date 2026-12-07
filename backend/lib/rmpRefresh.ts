export type SavedRmpMatch={instructor_name:string;rmp_legacy_id:string|null;updated_at:string;confidence:number;match_method:"exact"|"fuzzy"|"none"};
export const MAX_RMP_REFRESHES=1200;
const DAY=24*60*60_000;

export function planRmpRefresh(names:string[],saved:SavedRmpMatch[],now=Date.now(),limit=MAX_RMP_REFRESHES){
  const existing=new Map(saved.map(row=>[row.instructor_name,row]));
  return [...new Set(names)].filter(name=>name && !/^(staff|tba|to be announced)$/i.test(name)).map(name=>({name,previous:existing.get(name)}))
    .filter(({previous})=>!previous || !Number.isFinite(Date.parse(previous.updated_at)) ||
      Date.parse(previous.updated_at)<=now-(previous.rmp_legacy_id && previous.confidence>=0.72 && previous.match_method!=="none"?DAY:7*DAY))
    .sort((a,b)=>(Date.parse(a.previous?.updated_at??"")||0)-(Date.parse(b.previous?.updated_at??"")||0)||a.name.localeCompare(b.name))
    .slice(0,limit);
}
