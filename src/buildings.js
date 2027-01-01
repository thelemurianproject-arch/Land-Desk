// Every lead is checked for buildings automatically: the national building footprint map and the county's
// own records. A lead with a building is left out of skip trace and of the main Leads list on its own, with
// nothing for you to approve. If a check is wrong (a shed, or a house since torn down) you can keep the lead:
// that's stored as "Buildings on Map" in the lead's "Set by you" list, so later lookups keep it.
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

// Not ready for skip trace yet: the building checks haven't run, or the footprint map didn't answer,
// or the parcel wasn't found on the state map (so the county records couldn't be read).
export function buildingPending(f) {
  if (buildingOK(f)) return "";
  const line = String(f["Facts Source"] || "").split("\n").find((l) => /^Auto /.test(l)) || "";
  if (!line) return "Still checking this land for buildings.";
  if (/nothing found/.test(line)) return "Couldn't find this parcel on the state map, so it can't be checked for buildings.";
  if (/Buildings: /.test(line) || !/USA Structures|Buildings on Map|building map/i.test(line)) return "The building map didn't answer yet. It's tried again automatically.";
  return "";
}
