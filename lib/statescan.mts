// State records scan: finds vacant acreage with motivated owners straight from official parcel records:
// NC OneMap (NC's county tax records compiled by the state) and, for Pasco and Polk, the Southwest Florida
// Water Management District's copy of the property appraiser rolls.
// No owner is contacted. Leads come in as "New lead", owners as DNC "Not checked".
import { dupKey } from "./importlead.mts";

export type ScanCounty = { county: string; state: "NC" | "FL"; targetId: string; layer?: number };
export const SCAN_COUNTIES: ScanCounty[] = [
  { county: "Harnett", state: "NC", targetId: "rechI8ZgUUnO0tJoa" },
  { county: "Johnston", state: "NC", targetId: "recZs4MRYJWUmHaFS" },
  { county: "Franklin", state: "NC", targetId: "recIW6tmUJzwF2hTE" },
  // Florida: Southwest Florida Water Management District's copy of the county property appraiser rolls.
  { county: "Pasco", state: "FL", targetId: "reczYtZUFbk9u6pwV", layer: 12 },
  { county: "Polk", state: "FL", targetId: "recWnaZDjDyGOUZNb", layer: 14 },
];
export const SWF_PARCELS = "https://www25.swfwmd.state.fl.us/arcgis12/rest/services/BaseVector/parcel_search/MapServer";
export const swfLayer = (county: string) => SCAN_COUNTIES.find((c) => c.state === "FL" && c.county.toLowerCase() === county.toLowerCase().replace(/\s+county$/, "").trim())?.layer;
// Florida DOR land-use codes for vacant land: 00 vacant residential, 10 vacant commercial, 40 vacant industrial,
// 51-69 agricultural (cropland, timber, grazing, orchards...; 50 is improved agriculture, so it's left out), 70 vacant institutional, 99 acreage.
export const FL_VACANT_SQL = "(DORUSECODE IN (0,10,40,70,99) OR DORUSECODE BETWEEN 51 AND 69)";
export const flVacantCode = (c: unknown) => { const n = Number(c); return c != null && c !== "" && ([0, 10, 40, 70, 99].includes(n) || (n >= 51 && n <= 69)); };
const FL_FIELDS = "PARNO,WPARNO,OWNNAME,MAILADD,MCITY,MSTATE,MZIP,SITEADD,SCITY,AREANO,DORUSECODE,PARUSEDESC,SALE1_YEAR,NO_BULDNG";
// Same column names as NC's, so one set of rules covers both states.
export function flToCommon(a: Record<string, any>) {
  const y = Number(a.SALE1_YEAR);
  return {
    parno: a.PARNO, altparno: a.WPARNO, ownname: a.OWNNAME, mailadd: a.MAILADD, mcity: a.MCITY, mstate: a.MSTATE, mzip: a.MZIP,
    siteadd: a.SITEADD, scity: a.SCITY, gisacres: Number(a.AREANO) || 0, parusedesc: a.PARUSEDESC,
    improvval: Number(a.NO_BULDNG) > 0 || !flVacantCode(a.DORUSECODE) ? 1 : 0, saledatetx: y > 1901 ? `${y}0101` : "",
  };
}
export const SCAN_DEFAULTS = { minAcres: 20, perCounty: 25 };
const NC_PARCELS = "https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/MapServer/1/query";
export const SCAN_SOURCE_URL = "https://www.nconemap.gov/pages/parcels";
export const FL_SCAN_SOURCE_URL = "https://www25.swfwmd.state.fl.us/arcgis12/rest/services/BaseVector/parcel_search/MapServer";

const FIELDS = "parno,altparno,ownname,ownname2,mailadd,mcity,mstate,mzip,siteadd,scity,gisacres,saledatetx,parusedesc,landval,improvval,struct";
const sq = (s: string) => `'${s.replace(/'/g, "''")}'`;
const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();

// Motivation signals from the owner columns.
// Home-state ZIPs: NC 27-28, FL 32-34.
const HOME_ZIP: Record<string, RegExp> = { NC: /^2[78]/, FL: /^3[2-4]/ };
export function ownerSignals(a: Record<string, any>, year = new Date().getFullYear(), home = "NC") {
  const st = clean(a.mstate).toUpperCase();
  const zip = clean(a.mzip).replace(/\D/g, "").slice(0, 5);
  const outOfState = (st.length === 2 && st !== home) || (!st && zip.length === 5 && !(HOME_ZIP[home] || HOME_ZIP.NC).test(zip));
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
  const layer = swfLayer(county);
  if (layer) {
    const where = `AREANO>=${Number(minAcres) || 20} AND ${FL_VACANT_SQL}`;
    const out: Record<string, any>[] = [];
    for (let offset = 0; offset < max; offset += 1000) {
      const p = new URLSearchParams({ where, outFields: FL_FIELDS, orderByFields: "AREANO DESC", returnGeometry: "false", resultOffset: String(offset), resultRecordCount: "1000", f: "json" });
      const j = await fetchJSON(`${SWF_PARCELS}/${layer}/query?${p}`);
      if (j?.error) throw new Error(`Florida parcel map: ${j.error.message || "error"}`);
      const got = (j?.features || []).map((f: any) => flToCommon(f.attributes || {}));
      out.push(...got);
      if (!j?.exceededTransferLimit || got.length < 1000) break;
    }
    return out;
  }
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
    const s = ownerSignals(a, year, c.state);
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
      "Source URL": c.state === "FL" ? FL_SCAN_SOURCE_URL : SCAN_SOURCE_URL,
      "Date Found": today,
      Status: "New lead",
      "Target County": [c.targetId],
      Notes: `Found by the state records scan on ${today}: vacant ${acres} ac (${c.state === "FL" ? "vacant land-use code and no buildings on the property appraiser roll" : "no building value on county tax records"})${clean(a.parusedesc) ? `, use: ${clean(a.parusedesc).toLowerCase()}` : ""}. Why: ${why}.`,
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
