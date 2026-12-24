// Mondays before the weekly county scan: adds vacant acreage with out-of-state or heir owners
// from NC's statewide parcel map. One county per run keeps each run short.
import type { Config } from "@netlify/functions";
import { runStateScan } from "../../lib/scanrun.mts";
import { SCAN_COUNTIES } from "../../lib/statescan.mts";

export default async () => {
  // 10:05, 10:25, 10:45 UTC: Harnett, Johnston, Franklin.
  const slot = Math.floor(new Date().getUTCMinutes() / 20);
  const c = SCAN_COUNTIES[slot];
  if (!c) return new Response("no county");
  try {
    const r = await runStateScan(c.county);
    for (const x of r.results) console.log(`state-scan ${x.county}: ${x.vacant} vacant, ${x.eligible} eligible, ${x.created} added${x.error ? `, error: ${x.error}` : ""}`);
  } catch (e: any) {
    console.error("state-scan:", e?.message);
  }
  return new Response("ok");
};

export const config: Config = { schedule: "5,25,45 10 * * 1" };
