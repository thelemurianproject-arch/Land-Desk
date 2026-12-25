// Map-based land-trust check: a first read of the land from public maps, before anyone visits.
// Amber "CLT suggested" on a lead card means this check scores 80 or more out of 100.
// Emerald "CLT approved" means you approved it (Exit Path = Keep for CLT, or already acquired).
export const CLT_SUGGEST_AT = 80;
export const cltApproved = (f) => f["Exit Path"] === "Keep for CLT" || f.Status === "Acquired for CLT";
const FOREST_POINTS = { "Old growth / mature native": 20, "Mixed native hardwood": 15, "Native conifer": 8, "Second growth recovering": 8 };
export function cltAssess(f) {
  const canopy = Number(f["Canopy Cover %"]);
  if (!Number.isFinite(canopy) || f["Canopy Cover %"] == null) return null; // not looked up yet
  const acres = Number(f.Acres) || 0;
  const why = [];
  let pts = 0;
  if (canopy >= 0.6) { pts += 30; why.push(`${Math.round(canopy * 100)}% tree cover`); } else if (canopy >= 0.4) { pts += 15; why.push(`${Math.round(canopy * 100)}% tree cover`); }
  const ft = FOREST_POINTS[f["Forest Type"]] || 0;
  if (ft) { pts += ft; why.push(String(f["Forest Type"]).toLowerCase().replace("native conifer", "pine or other conifer")); }
  if (f["Water Present"]) { pts += 15; why.push("water on the land"); }
  if (f["Adjacent to Protected Land"]) { pts += 15; why.push("next to protected land"); }
  if (acres >= 100) { pts += 20; why.push(`${Math.round(acres)} acres`); } else if (acres >= 50) { pts += 12; why.push(`${Math.round(acres)} acres`); } else if (acres >= 20) pts += 6;
  if (f["Legal Road Access"]) pts += 5;
  const score = Math.min(100, pts);
  // Raw land only: a building on the footprint map holds the tag back until you've looked.
  const buildings = Number(f["Buildings on Map"]) || 0;
  return { score, why, buildings, suggested: score >= CLT_SUGGEST_AT && canopy >= 0.5 && !buildings && !["Dead / pass", "Assigned to buyer"].includes(f.Status) };
}
