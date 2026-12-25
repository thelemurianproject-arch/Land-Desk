// Loads your pricing rates, settings and buyer model from Airtable.
import { T, list } from "./airtable.mts";
import { DEFAULTS, FEE_FLOOR_DEFAULT, type Rate, type Settings } from "./pricing.mts";
import { mergeConfig } from "./valuation.mts";

// maxAgeMs > 0 reuses a copy loaded that recently (for background lookups that reprice one lead at a time).
// Anything that shows or saves pricing passes nothing and always reads fresh.
let cached: { at: number; value: Awaited<ReturnType<typeof readPricing>> } | null = null;
export function forgetPricing() { cached = null; }
export async function loadPricing(maxAgeMs = 0) {
  if (maxAgeMs > 0 && cached && Date.now() - cached.at < maxAgeMs) return cached.value;
  const value = await readPricing();
  cached = { at: Date.now(), value };
  return value;
}
async function readPricing() {
  const [rateRecs, setRecs, buyers] = await Promise.all([list(T.rates, {}), list(T.settings, {}), list(T.buyers, {})]);
  const rates: Rate[] = rateRecs.map((r) => ({ id: r.id, ...r.fields }));
  const val = (name: string) => Number(setRecs.find((r) => r.fields.Name === name)?.fields.Value) || 0;
  const fee = val("Assignment fee"), low = setRecs.find((r) => r.fields.Name === "Lowest assignment fee")?.fields.Value;
  const settings: Settings = { ...DEFAULTS, offerPct: val("Offer %"), fee, feeMin: low == null || low === "" ? Math.min(FEE_FLOOR_DEFAULT, fee) : Math.min(Number(low) || 0, fee) };
  const modelRow = setRecs.find((r) => r.fields.Name === "Buyer model");
  let saved: any = null; try { saved = modelRow?.fields.Config ? JSON.parse(modelRow.fields.Config) : null; } catch { saved = null; }
  const cfg = mergeConfig(saved);
  return { rates, settings, buyers, setRecs, rateRecs, cfg, modelRow };
}
