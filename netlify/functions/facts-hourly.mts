// Every 3 minutes, looks up land facts for up to 3 new leads, so nobody has to tap "Look up from maps".
// A lead that already has facts is never looked up again here; tap the button on the lead to redo it.
// When nothing needs a lookup, a run only reads the lead list and stops.
import type { Config } from "@netlify/functions";
import { factsCandidates, factsParcel, factsLand } from "../../lib/factsrun.mts";
import { mergeOwners } from "../../lib/ownermerge.mts";

async function one(id: string) {
  const a = await factsParcel(id);
  if (a.next === "land") await factsLand(id);
}
export default async () => {
  // Once a day (the 3am Central run), merge repeat owner records: same name and mailing address.
  const now = new Date();
  if (now.getUTCHours() === 9 && now.getUTCMinutes() < 3) {
    try { const m = await mergeOwners(); console.log(`owner merge: ${m.merged} owners, ${m.removed} repeats removed, ${m.skipped.length} left for you`); }
    catch (e: any) { console.error("owner merge:", e?.message); }
    return new Response("ok");
  }
  try {
    const ids = (await factsCandidates()).slice(0, 3);
    const r = await Promise.allSettled(ids.map(one));
    console.log(`facts-auto: ${ids.length} looked up, ${r.filter((x) => x.status === "rejected").length} failed`);
  } catch (e: any) {
    console.error("facts-hourly:", e?.message);
  }
  return new Response("ok");
};

export const config: Config = { schedule: "*/3 * * * *" };
