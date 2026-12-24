// Mondays before the weekly county scan: adds vacant acreage with out-of-state or heir owners
// from official parcel records (NC OneMap; Pasco and Polk property appraiser rolls). One county per run.
import type { Config } from "@netlify/functions";
import { runStateScan, scanSettings } from "../../lib/scanrun.mts";
import { loadPricing } from "../../lib/pricingload.mts";
import { SCAN_COUNTIES } from "../../lib/statescan.mts";
import { mergeOwners } from "../../lib/ownermerge.mts";

export default async () => {
  // 10:05, 10:17, 10:29, 10:41, 10:53 UTC: Harnett, Johnston, Franklin, Pasco, Polk.
  const slot = Math.floor(new Date().getUTCMinutes() / 12);
  const c = SCAN_COUNTIES[slot];
  if (!c) return new Response("no county");
  const started = Date.now();
  try {
    let left = scanSettings((await loadPricing()).setRecs).perCounty, added = 0;
    // Scheduled runs get 30 seconds: add the week's leads in batches of 20 while there's time.
    while (left > 0 && Date.now() - started < 18000) {
      const r = await runStateScan(c.county, Math.min(20, left));
      const x = r.results[0];
      if (x?.error) { console.log(`state-scan ${c.county}: ${x.error}`); break; }
      added += x?.created || 0; left -= x?.created || 0;
      if (!x?.created) break;
    }
    console.log(`state-scan ${c.county}: ${added} added`);
    if (Date.now() - started < 20000) { const m = await mergeOwners(); if (m.removed) console.log(`owner merge: ${m.removed} repeats removed`); }
  } catch (e: any) {
    console.error("state-scan:", e?.message);
  }
  return new Response("ok");
};

export const config: Config = { schedule: "5,17,29,41,53 10 * * 1" };
