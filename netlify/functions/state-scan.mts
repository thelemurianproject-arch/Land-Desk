// Mondays before the weekly county scan: adds vacant acreage with out-of-state or heir owners
// from official parcel records (NC OneMap; Pasco and Polk property appraiser rolls). One county per run keeps each run short.
import type { Config } from "@netlify/functions";
import { runStateScan } from "../../lib/scanrun.mts";
import { SCAN_COUNTIES } from "../../lib/statescan.mts";

export default async () => {
  // 10:05, 10:17, 10:29, 10:41, 10:53 UTC: Harnett, Johnston, Franklin, Pasco, Polk.
  const slot = Math.floor(new Date().getUTCMinutes() / 12);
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

export const config: Config = { schedule: "5,17,29,41,53 10 * * 1" };
