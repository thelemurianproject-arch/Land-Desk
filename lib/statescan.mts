// State records scan: finds vacant acreage with motivated owners straight from North Carolina's
// statewide parcel map (NC OneMap, the official county tax records compiled by the state).
// No owner is contacted. Leads come in as "New lead", owners as DNC "Not checked".
import { dupKey } from "./importlead.mts";

export const SCAN_COUNTIES: { county: string; state: "NC"; targetId: string }[] = [
  { county: "Harnett", state: "NC", targetId: "rechI8ZgUUnO0tJoa" },
  { county: "Johnston", state: "NC", targetId: "recZs4MRYJWUmHaFS" },
  { county: "Franklin", state: "NC", targetId: "recIW6tmUJzwF2hTE" },
];
export const SCAN_DEFAULTS = { minAcres: 20, perCounty: 25 };
const NC_PARCELS = "https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/MapServer/1/query";
export const SCAN_SOURCE_URL = "https://www.nconemap.gov/pages/parcels";

const FIELDS = "parno,altparno,ownname,ownname2,mailadd,mcity,mstate,mzip,siteadd,scity,gisacres,saledatetx,parusedesc,landval,improvval,struct";
const sq = (s: string) => `'${s.replace(/'/g, "''")}'`;
const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();

// Motivation signals from the owner columns. NC ZIP codes all start with 27 or 28.
export function ownerSignals(a: Record<string, any>, year = new Date().getFullYear()) {
  const st = clean(a.mstate).toUpperCase();
  const zip = clean(a.mzip).replace(/\D/g, "").slice(0, 5);
  const outOfState = (st.length === 2 && st !== "NC") || (!st && zip.length === 5 && !/^2[78]/.test(zip));
  const names = `${clean(a.ownname)} ${clean(a.ownname2)}`.toUpperCase();
  const heirs = /\bHEIRS?\b|\bESTATE\b|\bEST OF\b|\bDECEASED\b|\bDECD\b/.test(names);
  const y = Number(clean(a.saledatetx).slice(0, 4));
  const longHeld = y > 1901 && y <= year - 20;
  const signals = [outOfState && "Out-of-state owner", heirs && "Probate / heirs", longHeld && "Long-held (20+ yrs)"].filter(Boolean) as string[];
  const mailing = [clean(a.mailadd), clean(a.mcity), [st, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return { outOfState, heirs, longHeld, saleYear: y > 1901 ? y : null, signals, mailing };
}
export const isVacant = (a: Record<string, any>) => !(Number(a.improvval) > 0) && clean(a.struct).toUpperCase() !== "Y";
// The county account number as callers and lists write it ("130529 0035"); the state PIN if there's none.
export const apnOf = (a: Record<string, any>) => clean(a.altparno) || clean(a.parno);

// Vacant parcels of minAcres+ in one county, biggest first.
export async function fetchCounty(county: string, minAcres: number, fetchJSON: (url: string) => Promise<any>, max = 4000) {
  const where = `cntyname=${sq(county)} AND gisacres>=${Number(minAcres) || 20} AND (improvval=0 OR improvval IS NULL) AND (struct IS NULL OR struct<>'Y')`;
  const out: Record<string, any>[] = [];
  for (let offset = 0; offset < max; offset += 2000) {
    const p = new URLSearchParams({ where, outFields: FIELDS, orderByFields: "gisacres DESC", returnGeometry: "false", resultOffset: String(offset), resultRecordCount: "2000", f: "json" });
    const j = await fetchJSON(`${NC_PARCELS}?${p}`);
    if (j?.error) throw new Error(`NC OneMap: ${j.error.message || "error"}`);
    const got = (j?.features || []).map((f: any) => f.attributes || {});
    out.push(...got);
    if (!j?.exceededTransferLimit || got.length < 2000) break;
  }
  return out;
}

export type ScanPick = { parcel: Record<string, any>; owner: Record<string, any> | null; key: string; keys: string[] };
// Turn state rows into new leads: only motivated owners (out of state or heirs), skipping parcels you already have.
export function pickLeads(rows: Record<string, any>[], c: { county: string; state: string; targetId: string }, seen: Set<string>, limit: number, today: string): { picks: ScanPick[]; eligible: number } {
  const picks: ScanPick[] = [];
  let eligible = 0;
  const year = Number(today.slice(0, 4)) || new Date().getFullYear();
  for (const a of rows) {
    if (!isVacant(a)) continue;
    const s = ownerSignals(a, year);
    if (!s.outOfState && !s.heirs) continue;
    const keys = [dupKey(c.county, clean(a.altparno)), dupKey(c.county, clean(a.parno))].filter(Boolean);
    if (!keys.length || keys.some((k) => seen.has(k))) continue;
    eligible++;
    if (picks.length >= limit) continue;
    keys.forEach((k) => seen.add(k));
    const apn = apnOf(a), acres = Math.round((Number(a.gisacres) || 0) * 100) / 100;
    const name = clean(a.ownname) || "Unknown owner";
    const why = [s.outOfState && "owner mails from out of state", s.heirs && "owner name shows heirs or an estate", s.longHeld && `last sold ${s.saleYear}`].filter(Boolean).join("; ");
    const parcel: Record<string, any> = {
      "Parcel Label": `${c.county} - ${apn} - ${s.heirs ? "Heirs" : "Out-of-state owner"}`,
      State: c.state, County: c.county, "APN / Parcel ID": apn,
      "Location / Address": [clean(a.siteadd), clean(a.scity)].filter(Boolean).join(", ") || undefined,
      Acres: acres || undefined,
      "Lead Signals": s.signals,
      "Source URL": SCAN_SOURCE_URL,
      "Date Found": today,
      Status: "New lead",
      "Target County": [c.targetId],
      Notes: `Found by the state records scan on ${today}: vacant ${acres} ac (no building value on county tax records)${clean(a.parusedesc) ? `, use: ${clean(a.parusedesc).toLowerCase()}` : ""}. Why: ${why}.`,
    };
    for (const k of Object.keys(parcel)) if (parcel[k] === undefined) delete parcel[k];
    const owner = {
      "Owner Name": name,
      "Owner Type": s.heirs ? "Heirs / estate" : /\b(LLC|INC|CORP|LP|LTD|COMPANY|HOLDINGS|PROPERTIES)\b/i.test(name) ? "LLC / company" : /\bTRUST|\bTR\b/i.test(name) ? "Trust" : "Individual",
      ...(s.mailing ? { "Mailing Address": s.mailing } : {}),
      "DNC Status": "Not checked",
      "Contact Status": "Not contacted",
    };
    picks.push({ parcel, owner, key: keys[0], keys });
  }
  return { picks, eligible };
}
