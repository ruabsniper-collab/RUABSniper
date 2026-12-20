import { MIN_TRAVEL, TRAVEL_OPTIONS } from "../lib/campus";

export function TravelGap({value,change}:{value:number;change:(v:number)=>void}) {
  return <label>Min. travel time<select className="input" value={value} onChange={e=>change(Number(e.target.value))}>
    {TRAVEL_OPTIONS.map(v=><option key={v} value={v}>{v === MIN_TRAVEL ? "Rutgers minimum" : v + " min"}</option>)}
  </select></label>;
}
