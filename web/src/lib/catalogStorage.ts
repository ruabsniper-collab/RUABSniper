import type { CatalogSnapshot } from "../../server/catalogSnapshot";
import type { Term } from "./term";

const STORE="ruab-public-catalog-v1";
const path=(term:Term)=>`/api/catalog?year=${term.year}&term=${term.code}`;

// Keep the last good catalog through short outages. This window never applies to seats.
export const FALLBACK_MS = 24 * 60 * 60_000;
export async function readStoredCatalog(term:Term):Promise<{body:CatalogSnapshot;expires:number}|null>{
  try{
    if(typeof caches==="undefined") return null;
    const store=await caches.open(STORE), response=await store.match(path(term));
    if(!response) return null;
    const saved=await response.json();
    if(!saved.body?.coreNames || !Number.isFinite(saved.expires) || saved.expires+FALLBACK_MS<=Date.now() || saved.expires>Date.now()+5*60_000 ||
      saved.body?.year!==term.year || saved.body?.code!==term.code){await store.delete(path(term));return null;}
    return saved;
  }catch{return null;}
}

export async function storeCatalog(term:Term,json:string,expires:number):Promise<void>{
  try{
    if(typeof caches==="undefined") return;
    const store=await caches.open(STORE);
    await store.put(path(term),new Response('{"expires":'+expires+',"body":'+json+'}',{headers:{"Content-Type":"application/json"}}));
    const keys=await store.keys();
    for(const key of keys.slice(0,Math.max(0,keys.length-2)))await store.delete(key);
  }catch{/* Storage denied or full: memory and network search remain available. */}
}
