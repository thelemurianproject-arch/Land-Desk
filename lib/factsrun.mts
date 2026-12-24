// Land facts for one lead, in two steps (each fits inside the app's 10-second limit),
// shared by the "Look up from maps" button and the hourly automatic run.
import { T, get, update, list } from "./airtable.mts";
import { parcelStep, landStep, setByYou, sourceText } from "./landfacts.mts";
import { priceLead } from "./leadprice.mts";
import { loadPricing } from "./pricingload.mts";

export const CLOSED_STAGES = ["Assigned to buyer", "Acquired for CLT", "Dead / pass"];
const today = () => new Date().toISOString().slice(0, 10);
function changed(cur: Record<string, any>, next: Record<string, any>) {
  const d: Record<string, any> = {};
  for (const [k, v] of Object.entries(next)) if ((cur[k] ?? null) !== (v ?? null) && !(v === "" && cur[k] == null)) d[k] = v;
  return d;
}
const keepMine = (o: Record<string, any>, mine: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !mine.includes(k)));

export async function factsParcel(id: string) {
  let rec = await get(T.parcels, id);
  const mine = setByYou(rec.fields["Facts Source"]);
  const r = await parcelStep(rec.fields);
  if (!r.shape) {
    rec = await update(T.parcels, id, { "Facts Source": sourceText(`Auto ${today()}: nothing found. ${r.notes.join(" ")}`, mine) });
    return { record: rec, found: [] as string[], notes: r.notes, next: null as null | "land" };
  }
  rec = await update(T.parcels, id, { ...keepMine(r.fields, mine), "Parcel Shape": JSON.stringify(r.shape) });
  return { record: rec, found: [r.shape.source], notes: r.notes, next: "land" as const };
}

export async function factsLand(id: string) {
  let rec = await get(T.parcels, id);
  const mine = setByYou(rec.fields["Facts Source"]);
  let shape: any = null; try { shape = JSON.parse(rec.fields["Parcel Shape"] || "null"); } catch { shape = null; }
  if (!shape?.rings?.length) { const e: any = new Error("Find the parcel first"); e.status = 400; throw e; }
  const r = await landStep(shape);
  const auto = `Auto ${today()}: ${r.found.join(", ")}${r.notes.length ? ". " + r.notes.join(" ") : ""}`;
  rec = await update(T.parcels, id, { ...keepMine(r.fields, mine), "Facts Source": sourceText(auto, mine) });
  if (!CLOSED_STAGES.includes(rec.fields.Status)) {
    const pc = await loadPricing();
    const d = changed(rec.fields, priceLead(rec.fields, pc.rates, pc.settings, pc.buyers, pc.cfg));
    if (Object.keys(d).length) rec = await update(T.parcels, id, d);
  }
  return { record: rec, found: r.found, notes: r.notes, next: null };
}

// Leads that have never been looked up (or whose last try got no answer), newest first.
export const needsFacts = (f: Record<string, any>) => {
  const src = String(f["Facts Source"] || "");
  return !CLOSED_STAGES.includes(f.Status) && !!f["APN / Parcel ID"] && ["NC", "FL"].includes(String(f.State || "").toUpperCase()) &&
    (!/^Auto /m.test(src) || /^Auto [^\n]*(nothing found[^\n]*(too slow|didn't answer|aborted)|didn't answer)/m.test(src));
};
export async function factsCandidates() {
  const recs = await list(T.parcels, { fields: ["Status", "APN / Parcel ID", "State", "Facts Source", "Date Found"], max: 20000 });
  return recs.filter((r) => needsFacts(r.fields)).sort((a, b) => String(b.fields["Date Found"] || "").localeCompare(String(a.fields["Date Found"] || ""))).map((r) => r.id);
}
