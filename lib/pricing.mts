// Automatic pricing: market value from your price-per-acre table, offer from your percentage,
// capped by what a matching buyer will pay minus your assignment fee. Every number is marked as an estimate
// until you set it yourself; recalculating never touches leads you set by hand.
export type Rate = { id?: string; County?: string; State?: string; "Min Acres"?: number; "Max Acres"?: number; "Price per Acre"?: number };
export type Settings = { offerPct: number; fee: number };
export const DEFAULTS: Settings = { offerPct: 0, fee: 0 };
export const SET_BY_YOU = "Set by you";
const CLOSED = ["Assigned to buyer", "Acquired for CLT", "Dead / pass"];

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/\s+county$/, "");
export const round100 = (n: number) => Math.round(n / 100) * 100;

// The most specific rate that covers this county, state and acreage (a county rate beats a statewide one; a narrower band wins).
export function pickRate(rates: Rate[], county: unknown, state: unknown, acres: number): Rate | null {
  const c = norm(county), st = norm(state);
  const ok = rates.filter((r) => {
    if (!(Number(r["Price per Acre"]) > 0)) return false;
    if (r.State && st && norm(r.State) !== st) return false;
    if (r.County && norm(r.County) !== c) return false;
    const lo = Number(r["Min Acres"]) || 0, hi = r["Max Acres"] == null || r["Max Acres"] === ("" as any) ? Infinity : Number(r["Max Acres"]);
    return acres >= lo && acres <= hi;
  });
  const width = (r: Rate) => (r["Max Acres"] == null ? Infinity : Number(r["Max Acres"])) - (Number(r["Min Acres"]) || 0);
  ok.sort((a, b) => Number(!!b.County) - Number(!!a.County) || width(a) - width(b));
  return ok[0] || null;
}

export function bandText(r: Rate) {
  const lo = Number(r["Min Acres"]) || 0; const hi = r["Max Acres"];
  return hi == null ? `${lo}+ acres` : `${lo}–${hi} acres`;
}

type Buyer = { fields: Record<string, any> };
// The highest price per acre among active buyers whose buy box fits this lead.
export function bestBuyerPerAcre(buyers: Buyer[], p: Record<string, any>): number {
  const ac = Number(p.Acres) || 0; let best = 0;
  for (const b of buyers) {
    const B = b.fields;
    if (!B.Active || /^TEMPLATE/i.test(B["Buyer Name"] || "") || !(Number(B["Max Price per Acre"]) > 0)) continue;
    if (ac && B["Min Acres"] && ac < B["Min Acres"]) continue;
    if (ac && B["Max Acres"] && ac > B["Max Acres"]) continue;
    const where = String(B["Target States / Counties"] || "").toLowerCase();
    if (where && !(p.County && where.includes(norm(p.County))) && !(p.State && new RegExp(`\\b${norm(p.State)}\\b`).test(where))) continue;
    best = Math.max(best, Number(B["Max Price per Acre"]));
  }
  return best;
}

// Returns the fields to write, or null when there's nothing to estimate.
export function estimate(p: Record<string, any>, rates: Rate[], s: Settings, buyers: Buyer[], marketFromFile?: number) {
  const acres = Number(p.Acres) || 0;
  if (!acres) return null;
  let market = Number(marketFromFile) || 0; let source = "";
  if (market) source = "Market value from your list";
  else {
    const r = pickRate(rates, p.County, p.State, acres);
    if (!r) return null;
    market = round100(acres * Number(r["Price per Acre"]));
    source = `Estimate: ${r.County ? r.County + " County" : (r.State || "statewide")}, ${bandText(r)} at $${Number(r["Price per Acre"]).toLocaleString("en-US")}/acre`;
  }
  const out: Record<string, any> = { "Est. Market Value": market, "Price Source": source };
  if (s.offerPct > 0) {
    let offer = round100(market * (s.offerPct / 100));
    const perAcre = bestBuyerPerAcre(buyers, p);
    if (perAcre) {
      const cap = round100(perAcre * acres - (s.fee || 0));
      if (cap > 0 && cap < offer) { offer = cap; out["Price Source"] += ` · offer capped by your best buyer ($${perAcre.toLocaleString("en-US")}/acre less your fee)`; }
    }
    out["Target Offer"] = offer;
    out["Price Source"] += ` · offer ${s.offerPct}%`;
  }
  return out;
}

export const needsPricing = (f: Record<string, any>) => f["Price Source"] !== SET_BY_YOU && !CLOSED.includes(f.Status);
