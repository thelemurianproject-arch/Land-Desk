// Loads your pricing rates, settings and buyer model from Airtable.
import { T, list } from "./airtable.mts";
import { DEFAULTS, type Rate, type Settings } from "./pricing.mts";
import { mergeConfig } from "./valuation.mts";

export async function loadPricing() {
  const [rateRecs, setRecs, buyers] = await Promise.all([list(T.rates, {}), list(T.settings, {}), list(T.buyers, {})]);
  const rates: Rate[] = rateRecs.map((r) => ({ id: r.id, ...r.fields }));
  const val = (name: string) => Number(setRecs.find((r) => r.fields.Name === name)?.fields.Value) || 0;
  const fee = val("Assignment fee"), low = setRecs.find((r) => r.fields.Name === "Lowest assignment fee")?.fields.Value;
  const settings: Settings = { ...DEFAULTS, offerPct: val("Offer %"), fee, feeMin: low == null || low === "" ? fee : Math.min(Number(low) || 0, fee) };
  const modelRow = setRecs.find((r) => r.fields.Name === "Buyer model");
  let saved: any = null; try { saved = modelRow?.fields.Config ? JSON.parse(modelRow.fields.Config) : null; } catch { saved = null; }
  const cfg = mergeConfig(saved);
  return { rates, settings, buyers, setRecs, rateRecs, cfg, modelRow };
}
