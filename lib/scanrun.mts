// Runs the state records scan and writes new leads to Airtable.
import { T, list, createMany } from "./airtable.mts";
import { getJSON } from "./landfacts.mts";
import { dupKey } from "./importlead.mts";
import { priceLead } from "./leadprice.mts";
import { loadPricing } from "./pricingload.mts";
import { SCAN_COUNTIES, SCAN_DEFAULTS, fetchCounty, pickLeads } from "./statescan.mts";

export function scanSettings(setRecs: { fields: Record<string, any> }[]) {
  const v = (n: string) => setRecs.find((r) => r.fields.Name === n)?.fields.Value;
  const minAcres = Number(v("State scan min acres")) || SCAN_DEFAULTS.minAcres;
  const perCounty = v("State scan leads per county") === 0 ? 0 : Number(v("State scan leads per county")) || SCAN_DEFAULTS.perCounty;
  return { minAcres: Math.max(2, Math.min(1000, minAcres)), perCounty: Math.max(0, Math.min(1000, perCounty)) };
}

export type CountyResult = { county: string; vacant: number; eligible: number; created: number; error?: string; examples: string[] };

export async function runStateScan(onlyCounty?: string, batch?: number): Promise<{ results: CountyResult[]; minAcres: number; perCounty: number }> {
  // Load settings, existing leads and the county's parcels at the same time: each request must finish in 10 seconds.
  const [pc, existing, owners] = await Promise.all([loadPricing(), list(T.parcels, { fields: ["County", "APN / Parcel ID"], max: 20000 }), list(T.owners, { fields: ["Owner Name", "Mailing Address"], max: 20000 })]);
  // One owner record per owner: the same name at the same mailing address is the same owner, however many tracts they hold.
  const ownerKey = (name: unknown, mail: unknown) => `${String(name || "").toUpperCase().replace(/[^A-Z0-9]/g, "")}|${String(mail || "").toUpperCase().replace(/[^A-Z0-9]/g, "")}`;
  const ownerIds = new Map(owners.map((o) => [ownerKey(o.fields["Owner Name"], o.fields["Mailing Address"]), o.id] as const));
  const { minAcres, perCounty: weekly } = scanSettings(pc.setRecs);
  // One request saves a batch (about 20 leads fit in the time limit); the app repeats requests to add more.
  const perCounty = batch != null ? Math.max(1, Math.min(25, Number(batch) || 20)) : weekly;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const seen = new Set(existing.map((r) => dupKey(String(r.fields.County || ""), String(r.fields["APN / Parcel ID"] || ""))).filter(Boolean));
  const counties = SCAN_COUNTIES.filter((c) => !onlyCounty || c.county.toLowerCase() === onlyCounty.toLowerCase());
  const results: CountyResult[] = [];
  for (const c of counties) {
    const r: CountyResult = { county: c.county, vacant: 0, eligible: 0, created: 0, examples: [] };
    results.push(r);
    try {
      const rows = await fetchCounty(c.county, minAcres, (u) => getJSON(u, {}, 9000));
      r.vacant = rows.length;
      const { picks, eligible } = pickLeads(rows, c, seen, perCounty, today);
      r.eligible = eligible;
      if (!picks.length) continue;
      const keys = picks.map((p) => ownerKey(p.owner!["Owner Name"], p.owner!["Mailing Address"]));
      const toMake = [...new Set(keys.filter((k) => !ownerIds.has(k)))];
      const made = toMake.length ? await createMany(T.owners, toMake.map((k) => picks[keys.indexOf(k)].owner!)) : [];
      made.forEach((o, i) => ownerIds.set(toMake[i], o.id));
      const parcels = picks.map((p, i) => {
        const f: Record<string, any> = { ...p.parcel, Owner: [ownerIds.get(keys[i])!] };
        const est = priceLead(f, pc.rates, pc.settings, pc.buyers, pc.cfg);
        return est["Est. Market Value"] ? { ...f, ...est } : f;
      });
      const saved = await createMany(T.parcels, parcels);
      r.created = saved.length;
      r.examples = picks.slice(0, 3).map((p) => `${p.parcel.Acres} ac (${p.parcel["Lead Signals"].join(", ")})`);
    } catch (e: any) {
      r.error = /abort/i.test(e?.message || "") ? "The state parcel map was too slow; it will try again next run." : e?.message || "failed";
    }
  }
  return { results, minAcres, perCounty };
}
