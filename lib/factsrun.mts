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
// Every note ends with a period, so joined notes read as sentences.
const sentences = (notes: string[]) => notes.map((n) => (/[.!?)]$/.test(n.trim()) ? n.trim() : `${n.trim()}.`)).join(" ");
const keepMine = (o: Record<string, any>, mine: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !mine.includes(k)));

// force: "Look up again" on a lead. Otherwise a lead that's already done (by the 10-minute job or another
// device) is skipped, so the same lead is never looked up twice.
export async function factsParcel(id: string, force = false) {
  let rec = await get(T.parcels, id);
  if (!force && !needsFacts(rec.fields)) return { record: rec, found: [] as string[], notes: [] as string[], next: null as null | "land", skipped: true };
  const mine = setByYou(rec.fields["Facts Source"]);
  const r = await parcelStep(rec.fields);
  if (!r.shape) {
    rec = await update(T.parcels, id, { "Facts Source": sourceText(`Auto ${today()}: nothing found. ${sentences(r.notes)}`, mine) });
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
  const r = await landStep(shape, String(rec.fields.State || ""));
  const auto = `Auto ${today()}: ${r.found.join(", ")}${r.notes.length ? ". " + sentences(r.notes) : ""}`;
  rec = await update(T.parcels, id, { ...keepMine(r.fields, mine), "Facts Source": sourceText(auto, mine) });
  if (!CLOSED_STAGES.includes(rec.fields.Status)) {
    const pc = await loadPricing(5 * 60_000);
    const d = changed(rec.fields, priceLead(rec.fields, pc.rates, pc.settings, pc.buyers, pc.cfg));
    if (Object.keys(d).length) rec = await update(T.parcels, id, d);
  }
  return { record: rec, found: r.found, notes: r.notes, next: null };
}

// Leads that need a lookup, newest first:
// - never looked up;
// - the map servers didn't answer last time (retried right away);
// - part of the lookup failed (roads, flood map, land cover, creeks, protected land, buildings, water and sewer
//   or substation distance): retried once a day;
// - looked up on or before Dec 24, 2026 with "No road found" (an older version could read a slow road
//   server as "landlocked"), "Couldn't find" on a Johnston-style parcel number, or an acreage so different
//   it may have matched the wrong parcel (all fixed since);
// - looked up before the building map and water/sewer checks were added.
export const needsFacts = (f: Record<string, any>, now = today()) => {
  const src = String(f["Facts Source"] || "");
  if (CLOSED_STAGES.includes(f.Status) || !f["APN / Parcel ID"] || !["NC", "FL"].includes(String(f.State || "").toUpperCase())) return false;
  const line = src.split("\n").find((l) => /^Auto /.test(l));
  if (!line) return true;
  const when = (line.match(/^Auto (\d{4}-\d{2}-\d{2})/) || [])[1] || "";
  if (/nothing found[^\n]*(too slow|didn't answer|aborted)|didn't answer/.test(line)) return true;
  if (when < now && /(Roads|Flood map|Land cover|Creeks and ponds|Protected areas|Buildings|Water and sewer|Substation distance): /.test(line)) return true;
  if (when <= "2026-12-24" && /No road found/.test(line)) return true;
  const gap = line.match(/State map shows ([\d.]+) acres \(your list says ([\d.]+)\)/);
  if (when <= "2026-12-24" && gap && (Number(gap[1]) / Number(gap[2]) < 0.5 || Number(gap[1]) / Number(gap[2]) > 2)) return true; // possibly the wrong parcel
  // Looked up before the building map and water/sewer checks were added (Dec 25, 2026): once more, to fill them in.
  if (when <= "2026-12-26" && !/USA Structures|Buildings: /.test(line) && /USGS land cover|Census roads/.test(line)) return true;
  if (when <= "2026-12-24" && /Couldn't find/.test(line) && /^\d{6}-\d{2}-\d{4}/.test(String(f["APN / Parcel ID"]).trim())) return true;
  return false;
};
export async function factsCandidates() {
  const recs = await list(T.parcels, { fields: ["Status", "APN / Parcel ID", "State", "Facts Source", "Date Found"], max: 20000 });
  const fresh = (r: any) => Number(!/^Auto /m.test(String(r.fields["Facts Source"] || ""))); // never looked up goes first
  return recs.filter((r) => needsFacts(r.fields)).sort((a, b) => fresh(b) - fresh(a) || String(b.fields["Date Found"] || "").localeCompare(String(a.fields["Date Found"] || ""))).map((r) => r.id);
}
