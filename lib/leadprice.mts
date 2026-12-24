// One place that prices a lead: county-rate market value and opening offer, then the best buyer type and walk-away offer.
import { estimate, needsPricing, round100, type Rate, type Settings } from "./pricing.mts";
import { valueBuyers, bestBuyer, factsFrom, hasFacts, type Config } from "./valuation.mts";

export function priceLead(f: Record<string, any>, rates: Rate[], s: Settings, buyers: any[], cfg: Config, marketFromFile?: number) {
  const out: Record<string, any> = {};
  const auto = needsPricing(f);
  if (auto) Object.assign(out, estimate(f, rates, s, buyers, marketFromFile) || {});
  const facts = factsFrom(f);
  if (!hasFacts(facts) || !(Number(f.Acres) > 0)) return out;
  const vals = valueBuyers({ ...f, ...out }, facts, rates, cfg);
  const best = bestBuyer(vals);
  out["Buyer Values"] = JSON.stringify(vals.map(({ key, fits, value, why }) => ({ key, fits, value, why })));
  out["Best Buyer"] = best ? best.label : "";
  out["Best Buyer Price"] = best ? best.value : null;
  // Walk away above: the best buyer, less room for error and the lowest fee you would take.
  const max = best ? round100((best.value as number) * (1 - cfg.roomForError / 100) - (s.feeMin ?? s.fee ?? 0)) : null;
  out["Max Offer"] = max != null && max > 0 ? max : null;
  if (auto && out["Max Offer"] != null && Number(out["Target Offer"]) > out["Max Offer"]) {
    out["Target Offer"] = out["Max Offer"];
    out["Price Source"] = (out["Price Source"] || "") + ` · offer lowered to the walk-away price for a ${best!.label.toLowerCase()}`;
  }
  if (auto && best && out["Price Source"]) out["Price Source"] += ` · best buyer: ${best.label.toLowerCase()}`;
  return out;
}
