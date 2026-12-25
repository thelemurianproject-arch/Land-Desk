// Automatic pricing: market value from your price-per-acre table, offer from your percentage,
// capped by what a matching buyer will pay minus your assignment fee. Every number is marked as an estimate
// until you set it yourself; recalculating never touches leads you set by hand.
export type Rate = { id?: string; County?: string; State?: string; "Min Acres"?: number; "Max Acres"?: number; "Price per Acre"?: number };
// fee: the assignment fee you aim for (sets the opening offer). feeMin: the lowest you would take (sets the walk-away).
export type Settings = { offerPct: number; fee: number; feeMin?: number };
// The smallest fee that still makes a deal worth doing, when you haven't set one: you always aim for the full fee,
// but a deal that leaves at least this much is still worth taking.
export const FEE_FLOOR_DEFAULT = 1000;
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

// Price per acre for this lead. Rates are anchored at the middle of each size range and blended smoothly
// between neighbouring ranges (on a log scale), so a 20.5-acre tract isn't priced very differently from a 19.5-acre one.
const mid = (r: Rate) => {
  const lo = Number(r["Min Acres"]) || 0; const hi = r["Max Acres"] == null ? null : Number(r["Max Acres"]);
  if (hi == null) return Math.max(lo * 1.5, lo + 1);
  return lo > 0 ? Math.sqrt(lo * hi) : hi / 2;
};
export function perAcre(rates: Rate[], county: unknown, state: unknown, acres: number): { price: number; label: string } | null {
  const hit = pickRate(rates, county, state, acres);
  if (!hit) return null;
  const st = norm(state);
  const group = rates.filter((r) => Number(r["Price per Acre"]) > 0 && norm(r.County) === norm(hit.County) && (!r.State || !st || norm(r.State) === st))
    .map((r) => ({ r, m: mid(r) })).sort((a, b) => a.m - b.m);
  const where = hit.County ? `${hit.County} County` : (hit.State || "statewide");
  let lo = group[0], hi = group[group.length - 1];
  if (acres <= lo.m) return { price: Number(lo.r["Price per Acre"]), label: `${where}, ${bandText(lo.r)} rate` };
  if (acres >= hi.m) return { price: Number(hi.r["Price per Acre"]), label: `${where}, ${bandText(hi.r)} rate` };
  for (let i = 0; i < group.length - 1; i++) if (acres >= group[i].m && acres <= group[i + 1].m) { lo = group[i]; hi = group[i + 1]; break; }
  const t = Math.log(acres / lo.m) / Math.log(hi.m / lo.m);
  const price = Math.round(Number(lo.r["Price per Acre"]) + t * (Number(hi.r["Price per Acre"]) - Number(lo.r["Price per Acre"])));
  return { price, label: `${where}, between the ${bandText(lo.r)} and ${bandText(hi.r)} rates` };
}

// Returns the fields to write, or null when there's nothing to estimate.
export function estimate(p: Record<string, any>, rates: Rate[], s: Settings, buyers: Buyer[], marketFromFile?: number) {
  const acres = Number(p.Acres) || 0;
  if (!acres) return null;
  let market = Number(marketFromFile) || 0; let source = "";
  if (market) source = "Market value from your list";
  else {
    const pa = perAcre(rates, p.County, p.State, acres);
    if (!pa) return null;
    market = round100(acres * pa.price);
    source = `Estimate: about $${pa.price.toLocaleString("en-US")}/acre (${pa.label})`;
  }
  const out: Record<string, any> = { "Est. Market Value": market, "Price Source": source };
  if (s.offerPct > 0) {
    let offer = round100(market * (s.offerPct / 100));
    const best = bestBuyerPerAcre(buyers, p);
    if (best) {
      const cap = round100(best * acres - (s.fee || 0));
      if (cap > 0 && cap < offer) { offer = cap; out["Price Source"] += ` · offer capped by your best buyer ($${best.toLocaleString("en-US")}/acre less your fee)`; }
    }
    out["Target Offer"] = offer;
    out["Price Source"] += ` · offer ${s.offerPct}%`;
  }
  return out;
}

export const needsPricing = (f: Record<string, any>) => f["Price Source"] !== SET_BY_YOU && !CLOSED.includes(f.Status);
