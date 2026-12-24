// Merges owner records that are the same owner: same name and same mailing address, ignoring spacing,
// punctuation and capitals. One owner, one record, however many tracts they hold.
// Safety: a group is only merged when the records don't disagree about anything a person did
// (different phone numbers, contact history, Do Not Call results or an opt-out). Those groups are left for you.
import { T, list, update, updateMany, removeMany, type Rec } from "./airtable.mts";
import { OWNER_EDITABLE } from "./policy.mts";
// Only fields a person can edit are copied between records (never formulas, lookups or links).
const COPYABLE = new Set<string>([...OWNER_EDITABLE, "Skip Trace Status", "Skip Trace Date"]);

export const ownerKey = (name: unknown, mail: unknown) => {
  const n = String(name || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return n ? `${n}|${String(mail || "").toUpperCase().replace(/[^A-Z0-9]/g, "")}` : "";
};
const blank = (v: unknown) => v == null || v === "" || (Array.isArray(v) && !v.length);
const DEFAULTS: Record<string, unknown> = { "Contact Status": "Not contacted", "DNC Status": "Not checked" };
// Fields where two different real answers mean a person needs to look.
const CONFLICT = ["Phone", "Contact Status", "DNC Status", "Skip Trace Status", "Email"];
const isDefault = (k: string, v: unknown) => blank(v) || DEFAULTS[k] === v;
// The record with the most history wins, then the oldest.
const progress = (r: Rec) => ["Phone", "Email", "Skip Trace Status", "Motivation Notes"].filter((k) => !blank(r.fields[k])).length
  + (isDefault("Contact Status", r.fields["Contact Status"]) ? 0 : 2) + (isDefault("DNC Status", r.fields["DNC Status"]) ? 0 : 2);

export type MergePlan = { keep: Rec; drop: Rec[]; fill: Record<string, unknown> };
export function planMerges(owners: Rec[]): { plans: MergePlan[]; skipped: { name: string; why: string }[] } {
  const groups = new Map<string, Rec[]>();
  for (const o of owners) { const k = ownerKey(o.fields["Owner Name"], o.fields["Mailing Address"]); if (k) groups.set(k, [...(groups.get(k) || []), o]); }
  const plans: MergePlan[] = [], skipped: { name: string; why: string }[] = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const name = String(g[0].fields["Owner Name"]);
    if (g.some((r) => r.fields["Opted Out"]) && !g.every((r) => r.fields["Opted Out"])) { skipped.push({ name, why: "one record is opted out and another isn't" }); continue; }
    const clash = CONFLICT.find((k) => new Set(g.map((r) => r.fields[k]).filter((v) => !isDefault(k, v)).map((v) => String(v).replace(/\D/g, "") || String(v))).size > 1);
    if (clash) { skipped.push({ name, why: `the records have different ${clash === "Phone" ? "phone numbers" : clash.toLowerCase()}` }); continue; }
    const sorted = g.slice().sort((a, b) => progress(b) - progress(a) || String(a.createdTime || "").localeCompare(String(b.createdTime || "")));
    const keep = sorted[0], drop = sorted.slice(1), fill: Record<string, unknown> = {};
    // Keep anything useful the repeats have that the kept record doesn't.
    for (const r of drop) for (const [k, v] of Object.entries(r.fields)) if (COPYABLE.has(k) && !blank(v) && isDefault(k, keep.fields[k]) && isDefault(k, fill[k]) && !isDefault(k, v)) fill[k] = v;
    plans.push({ keep, drop, fill });
  }
  return { plans, skipped };
}

// Moves every tract (and outreach log entry) onto the kept owner, then deletes the repeats.
export async function mergeOwners(): Promise<{ merged: number; removed: number; skipped: { name: string; why: string }[] }> {
  const [owners, parcels, outreach] = await Promise.all([list(T.owners, { max: 20000 }), list(T.parcels, { fields: ["Owner"], max: 20000 }), list(T.outreach, { fields: ["Owner"], max: 20000 }).catch(() => [] as Rec[])]);
  const { plans, skipped } = planMerges(owners);
  if (!plans.length) return { merged: 0, removed: 0, skipped };
  const to = new Map<string, string>();
  plans.forEach((p) => p.drop.forEach((d) => to.set(d.id, p.keep.id)));
  const relink = (rows: Rec[]) => rows.filter((p) => (p.fields.Owner || []).some((id: string) => to.has(id)))
    .map((p) => ({ id: p.id, fields: { Owner: [...new Set((p.fields.Owner as string[]).map((id) => to.get(id) || id))] } }));
  await updateMany(T.parcels, relink(parcels));
  await updateMany(T.outreach, relink(outreach));
  for (const p of plans) if (Object.keys(p.fill).length) await update(T.owners, p.keep.id, p.fill);
  const ids = plans.flatMap((p) => p.drop.map((d) => d.id));
  await removeMany(T.owners, ids);
  return { merged: plans.length, removed: ids.length, skipped };
}
