// Leads with a building on the land stay out of skip trace until you've looked and said it's OK.
// Your OK is stored as "Buildings on Map" in the lead's "Set by you" list, so later lookups keep it.
export function buildingNote(f) {
  const n = Number(f["Buildings on Map"]) || 0;
  if (n) return n === 1 ? "The building map shows a building on this land." : `The building map shows ${n} buildings on this land.`;
  if (/County records show a building/.test(String(f["Facts Source"] || ""))) return "County records show a building on this land.";
  return "";
}
export function buildingOK(f) {
  const mine = (String(f["Facts Source"] || "").match(/^Set by you: (.*)$/m)?.[1] || "").split(",").map((x) => x.trim());
  return mine.includes("Buildings on Map") || f["Exit Path"] === "Keep for CLT" || f.Status === "Acquired for CLT";
}
export const buildingHold = (f) => (buildingOK(f) ? "" : buildingNote(f));
