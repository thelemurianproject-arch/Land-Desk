// Land facts for one lead, in two steps (each fits inside the app's 10-second limit),
// shared by the "Look up from maps" button and the hourly automatic run.
import { T, get, update, list } from "./airtable.mts";
import { parcelStep, landStep, setByYou, sourceText, FACT_FIELDS } from "./landfacts.mts";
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

// Facts read off the wrong parcel are worse than none: blank every automatic one (yours stay).
const blankFacts = (mine: string[]) => keepMine(Object.fromEntries(FACT_FIELDS.map((k) => [k, null])), mine);
const shapeOf = (f: Record<string, any>) => { try { return JSON.parse(f["Parcel Shape"] || "null"); } catch { return null; } };
// True when the saved outline belongs to different land than the one just found.
function movedParcel(old: any, now: any) {
  const box = (s: any) => { const p = (s?.rings || []).flat(); return p.length ? [0, 1].flatMap((i) => { const v = p.map((q: number[]) => q[i]); return [Math.min(...v), Math.max(...v)]; }) : null; };
  const a = box(old), b = box(now);
  return !!a && !!b && a.some((v, i) => Math.abs(v - b[i]) > 0.0005); // about 50 m
}
async function reprice(rec: any) {
  if (CLOSED_STAGES.includes(rec.fields.Status)) return rec;
  const pc = await loadPricing(5 * 60_000);
  const d = changed(rec.fields, priceLead(rec.fields, pc.rates, pc.settings, pc.buyers, pc.cfg));
  return Object.keys(d).length ? update(T.parcels, rec.id, d) : rec;
}

// force: "Look up again" on a lead. Otherwise a lead that's already done (by the 10-minute job or another
// device) is skipped, so the same lead is never looked up twice.
export async function factsParcel(id: string, force = false) {
  let rec = await get(T.parcels, id);
  if (!force && !needsFacts(rec.fields)) return { record: rec, found: [] as string[], notes: [] as string[], next: null as null | "land", skipped: true };
  const mine = setByYou(rec.fields["Facts Source"]);
  const r = await parcelStep(rec.fields);
  if (!r.shape) {
    // Wrong parcel: also remove any outline and facts an earlier lookup left behind, then price without them.
    const wipe = r.mismatch && shapeOf(rec.fields) ? { ...blankFacts(mine), "Parcel Shape": null } : null;
    rec = await update(T.parcels, id, { ...wipe, "Facts Source": sourceText(`Auto ${today()}: nothing found. ${sentences(r.notes)}`, mine) });
    if (wipe) rec = await reprice(rec);
    return { record: rec, found: [] as string[], notes: r.notes, next: null as null | "land" };
  }
  const wipe = movedParcel(shapeOf(rec.fields), r.shape) ? blankFacts(mine) : {};
  rec = await update(T.parcels, id, { ...wipe, ...keepMine(r.fields, mine), "Parcel Shape": JSON.stringify(r.shape) });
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
  rec = await reprice(rec);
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
// - looked up before the building map and water/sewer checks were added;
// - "The closest parcel with this number": the old search could miss the real tract behind dozens of split-off lots.
export const needsFacts = (f: Record<string, any>, now = today()) => {
  const src = String(f["Facts Source"] || "");
  if (CLOSED_STAGES.includes(f.Status) || !f["APN / Parcel ID"] || !["NC", "FL"].includes(String(f.State || "").toUpperCase())) return false;
  const line = src.split("\n").find((l) => /^Auto /.test(l));
  if (!line) return true;
  const when = (line.match(/^Auto (\d{4}-\d{2}-\d{2})/) || [])[1] || "";
  if (/nothing found[^\n]*(too slow|didn't answer|aborted)|didn't answer/.test(line)) return true;
  if (/The closest parcel with this number is/.test(line)) return true;
  if (when < now && /(Roads|Flood map|Land cover|Creeks and ponds|Protected areas|Buildings|Water and sewer|Substation distance): /.test(line)) return true;
  if (when <= "2026-12-24" && /No road found/.test(line)) return true;
  const gap = line.match(/State map shows ([\d.]+) acres \(your list says ([\d.]+)\)/);
  if (when <= "2026-12-24" && gap && (Number(gap[1]) / Number(gap[2]) < 0.5 || Number(gap[1]) / Number(gap[2]) > 2)) return true; // possibly the wrong parcel
  // Looked up before the building map and water/sewer checks were added (Dec 25, 2026): once more, to fill them in.
  if (when <= "2026-12-26" && !/USA Structures|Buildings: /.test(line) && /USGS land cover|Census roads/.test(line)) return true;
  // Building checks changed on Dec 31, 2026 (sheds under 300 sq ft ignored, small county improvements ignored,
  // Florida's building count read for the first time): leads they could change get one more lookup.
  if (!/300\+ sq ft/.test(line) && (/County records show a building/.test(line) || Number(f["Buildings on Map"]) > 0 || String(f.State || "").toUpperCase() === "FL") && !/nothing found/.test(line)) return true;
  if (when <= "2026-12-24" && /Couldn't find/.test(line) && /^\d{6}-\d{2}-\d{4}/.test(String(f["APN / Parcel ID"]).trim())) return true;
  return false;
};
export async function factsCandidates() {
  const recs = await list(T.parcels, { fields: ["Status", "APN / Parcel ID", "State", "Facts Source", "Date Found", "Buildings on Map"], max: 20000 });
  const fresh = (r: any) => Number(!/^Auto /m.test(String(r.fields["Facts Source"] || ""))); // never looked up goes first
  return recs.filter((r) => needsFacts(r.fields)).sort((a, b) => fresh(b) - fresh(a) || String(b.fields["Date Found"] || "").localeCompare(String(a.fields["Date Found"] || ""))).map((r) => r.id);
}
