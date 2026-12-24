// Values a lead for each type of end buyer, using the land facts on the lead.
// Each buyer works backward from what *they* will do with the land; the highest one sets the walk-away offer.
import { perAcre, round100, type Rate } from "./pricing.mts";

export type Facts = {
  access?: "Paved road" | "Dirt road" | "Easement" | "Landlocked";
  frontage?: number; // feet of road frontage
  utilities?: "Public sewer" | "Public water only" | "Well & septic";
  wetPct?: number; // 0-100, wetland or flood zone
  cover?: "Cleared" | "Mixed" | "Mature timber" | "Young timber";
  busyRoad?: boolean;
  water?: boolean;
  substationMi?: number;
};

export type Config = {
  profitPct: number; // what investors build in as profit
  sellCostPct: number; // commissions + closing + holding for resale
  splitCostPerLot: number; // survey, plat, perc, driveway per new lot
  roomForError: number; // % knocked off the best buyer's price for the walk-away offer
  timber: Record<string, number>; // merchantable timber $/acre by cover
  rvLandPerSite: number;
  mhLandPerSite: number;
  solarLease: number; // $/acre/year
  solarCap: number; // %
  states: Record<string, { rec: number; bareTimber: number; cropland: number; homePrice: number }>;
  counties: Record<string, { rec?: number; homePrice?: number }>;
};

export const DEFAULT_CONFIG: Config = {
  profitPct: 25,
  sellCostPct: 10,
  splitCostPerLot: 6000,
  roomForError: 10,
  timber: { "Mature timber": 2500, Mixed: 1200, "Young timber": 400, Cleared: 0 },
  rvLandPerSite: 1200,
  mhLandPerSite: 4500,
  solarLease: 513,
  solarCap: 8,
  states: {
    NC: { rec: 4000, bareTimber: 2000, cropland: 5580, homePrice: 320000 },
    FL: { rec: 5000, bareTimber: 2300, cropland: 8780, homePrice: 350000 },
  },
  counties: {
    Harnett: { rec: 5000, homePrice: 330000 },
    Johnston: { rec: 7000, homePrice: 380000 },
    Franklin: { rec: 5500, homePrice: 350000 },
    Pasco: { rec: 8000, homePrice: 400000 },
    Polk: { rec: 6000, homePrice: 330000 },
  },
};

export function mergeConfig(saved: any): Config {
  const c = { ...DEFAULT_CONFIG, ...(saved || {}) };
  c.timber = { ...DEFAULT_CONFIG.timber, ...(saved?.timber || {}) };
  c.states = { ...DEFAULT_CONFIG.states, ...(saved?.states || {}) };
  c.counties = { ...DEFAULT_CONFIG.counties, ...(saved?.counties || {}) };
  return c;
}

export const BUYER_LABELS: Record<string, string> = {
  splitter: "Lot splitter", builder: "Homebuilder", rv: "RV park", mh: "Mobile-home park", commercial: "Commercial",
  timber: "Timber investor", hunting: "Hunting buyer", solar: "Solar developer", farmer: "Farmer",
  neighbor: "Neighbor", flipper: "Land flipper", conservation: "Conservation / CLT",
};

export type BuyerValue = { key: string; label: string; fits: boolean; value: number | null; why: string };

const cleanCounty = (c: unknown) => String(c ?? "").trim().replace(/\s+county$/i, "");
const stateCode = (s: unknown) => String(s ?? "").trim().toUpperCase().slice(0, 2);

// Read the facts out of a lead record.
export function factsFrom(f: Record<string, any>): Facts {
  const num = (v: any) => (v === "" || v == null || isNaN(Number(v)) ? undefined : Number(v));
  return {
    access: f.Access || undefined,
    frontage: num(f["Road Frontage (ft)"]),
    utilities: f["Sewer & Water"] || undefined,
    wetPct: num(f["Wet Ground %"]),
    cover: f.Cover || undefined,
    busyRoad: f["Busy Road"] === true ? true : undefined,
    water: f["Water Present"] === true ? true : undefined,
    substationMi: num(f["Substation Miles"]),
  };
}
export const hasFacts = (x: Facts) => Object.values(x).some((v) => v !== undefined);

export function valueBuyers(p: Record<string, any>, x: Facts, rates: Rate[], cfg: Config): BuyerValue[] {
  const acres = Number(p.Acres) || 0;
  const county = cleanCounty(p.County), st = stateCode(p.State);
  const S = cfg.states[st] || cfg.states.NC;
  const C = cfg.counties[county] || {};
  const wet = Math.min(100, Math.max(0, x.wetPct ?? 0));
  const usable = acres * (1 - wet / 100);
  const landlocked = x.access === "Landlocked";
  const paved = x.access === "Paved road";
  const marketPA = perAcre(rates, county, st, Math.max(acres, 0.01))?.price || 0;
  const market = marketPA * acres;
  const out: BuyerValue[] = [];
  const add = (key: string, fits: boolean, value: number | null, why: string) =>
    out.push({ key, label: BUYER_LABELS[key], fits, value: fits && value != null ? round100(Math.max(0, value)) : null, why });
  const k = (n: number) => "$" + Math.round(n).toLocaleString("en-US");
  if (!acres) return out;

  // Lot splitter: retail value of the lots they can create, less costs and profit.
  {
    let why = "", fits = false, value: number | null = null;
    if (landlocked) why = "Landlocked: no road to split along";
    else if (x.access === "Easement") why = "Only easement access: new lots need road frontage";
    else if (wet >= 60) why = "Mostly wet ground";
    else {
      const big = acres >= 20.2; // NC: lots over 10 acres need no county subdivision approval
      let n = big ? Math.floor(usable / 10.1) : Math.floor(usable / 3);
      const frontKnown = x.frontage != null;
      if (frontKnown) n = Math.min(n, Math.floor((x.frontage as number) / 100));
      n = Math.min(n, 8);
      if (n < 2) why = frontKnown && (x.frontage as number) < 200 ? `Only ${Math.round(x.frontage as number)} ft of road frontage` : "Too small to split";
      else {
        const lotAc = acres / n;
        const lotPA = perAcre(rates, county, st, lotAc)?.price || marketPA;
        const lot = lotPA * lotAc, gross = n * lot;
        value = (gross * (1 - cfg.sellCostPct / 100) - n * cfg.splitCostPerLot) / (1 + cfg.profitPct / 100);
        fits = true;
        why = `${n} lots of about ${lotAc.toFixed(1)} ac at ~${k(lot)} each${big ? " (over 10 ac, no county subdivision approval in NC)" : " (needs county approval and perc tests)"}${frontKnown ? "" : " · assumes enough road frontage"}`;
      }
    }
    add("splitter", fits, value, why);
  }

  // Homebuilder: residual land value. Needs public sewer for real density.
  {
    const home = C.homePrice || S.homePrice;
    if (x.utilities !== "Public sewer") add("builder", false, null, x.utilities ? "No public sewer" : "Needs public sewer (unknown)");
    else if (landlocked || acres < 5) add("builder", false, null, landlocked ? "Landlocked" : "Under 5 acres");
    else {
      const lots = usable * 0.75 * 3; // 3 lots per net acre after roads and ponds
      add("builder", true, lots * home * 0.03, `About ${Math.floor(lots)} lots × 3% of a ${k(home)} new home`);
    }
  }

  // RV park: priced per site, needs a good location.
  {
    if (!paved) add("rv", false, null, "Needs paved road access");
    else if (acres < 5 || acres > 60) add("rv", false, null, acres < 5 ? "Under 5 acres" : "Larger than RV builders want");
    else if (wet >= 40) add("rv", false, null, "Too much wet ground");
    else if (!x.busyRoad && !x.water) add("rv", false, null, "Needs a busy road or water nearby");
    else {
      const sites = Math.min(usable * 10, 150);
      add("rv", true, Math.min(sites * cfg.rvLandPerSite, market * 1.15), `About ${Math.floor(sites)} sites at ${k(cfg.rvLandPerSite)} of land each`);
    }
  }

  // Mobile-home community: needs sewer.
  {
    if (x.utilities !== "Public sewer") add("mh", false, null, "Needs public water and sewer");
    else if (!paved || acres < 5 || acres > 40) add("mh", false, null, !paved ? "Needs paved road access" : "Best at 5–40 acres");
    else {
      const sites = usable * 7;
      add("mh", true, sites * cfg.mhLandPerSite, `About ${Math.floor(sites)} home sites at ${k(cfg.mhLandPerSite)} each`);
    }
  }

  // Commercial: flag only; too site-specific to estimate.
  {
    const ok = !!x.busyRoad && (x.frontage ?? 0) >= 150 && acres >= 1 && acres <= 25;
    add("commercial", ok, null, ok ? "On a busy road with frontage: get a commercial broker's opinion" : "Needs 150+ ft on a busy road");
  }

  // Timber investor: bare land plus standing timber.
  {
    if (acres < 20) add("timber", false, null, "Under 20 acres");
    else {
      const cover = x.cover || "Mixed";
      const bare = S.bareTimber * (wet > 50 ? 0.6 : 1);
      const v = acres * (bare + (cfg.timber[cover] ?? 0)) * (landlocked ? 0.9 : 1);
      add("timber", true, v, `${k(bare)}/ac bare land + ${k(cfg.timber[cover] ?? 0)}/ac timber (${x.cover ? cover.toLowerCase() : "assumed mixed"})`);
    }
  }

  // Hunting / recreational buyer.
  {
    if (acres < 10) add("hunting", false, null, "Under 10 acres");
    else {
      let rate = C.rec || S.rec; const notes: string[] = [];
      if (x.cover === "Mature timber" || x.cover === "Mixed") { rate *= 1.15; notes.push("good cover"); }
      if (x.cover === "Cleared") rate *= 0.9;
      if (x.water) { rate *= 1.15; notes.push("water"); }
      if (landlocked) { rate *= 0.7; notes.push("landlocked"); }
      if (wet > 60) rate *= 0.85;
      add("hunting", true, acres * rate, `About ${k(rate)}/acre${notes.length ? " (" + notes.join(", ") + ")" : ""}`);
    }
  }

  // Solar: open, flat, near the grid. Valued as the lease to an income buyer.
  {
    if (x.cover !== "Cleared") add("solar", false, null, "Needs open, cleared land");
    else if (acres < 25) add("solar", false, null, "Under 25 acres");
    else if (x.substationMi == null || x.substationMi > 2) add("solar", false, null, x.substationMi == null ? "Distance to a substation unknown" : `Substation ${x.substationMi.toFixed(1)} mi away`);
    else if (wet >= 25) add("solar", false, null, "Too much wet ground");
    else add("solar", true, usable * (cfg.solarLease / (cfg.solarCap / 100)) * 0.8, `Lease ~${k(cfg.solarLease)}/acre/yr; substation ${x.substationMi.toFixed(1)} mi`);
  }

  // Farmer.
  {
    const ok = x.cover === "Cleared" && acres >= 10 && wet < 20;
    add("farmer", ok, ok ? acres * S.cropland : null, ok ? `Cropland ~${k(S.cropland)}/acre` : "Needs 10+ cleared, dry acres");
  }

  // Neighbor: best bet for tiny or landlocked parcels.
  {
    const ok = acres < 2 || landlocked;
    add("neighbor", ok, ok ? market * (landlocked ? 0.6 : 1) : null, ok ? (landlocked ? "Landlocked: the adjoining owners are the natural buyers" : "Small lot: offer it to the neighbors first") : "Only for small or landlocked parcels");
  }

  // Land flipper.
  {
    const ok = acres < 5;
    add("flipper", ok, ok ? market * 0.35 : null, ok ? "Flippers pay about a third of retail" : "Flippers buy small, cheap lots");
  }

  // Conservation buyer / keep for the land trust.
  {
    const ok = acres >= 10 && (wet >= 40 || (!!x.water && (x.cover === "Mature timber" || x.cover === "Mixed")));
    const rate = (C.rec || S.rec) * 0.8;
    add("conservation", ok, ok ? acres * rate : null, ok ? "Wet, wooded or on water: conservation agencies and the land trust" : "For wet, wooded or waterfront land");
  }
  return out;
}

export function bestBuyer(values: BuyerValue[]) {
  return values.filter((v) => v.fits && v.value).sort((a, b) => (b.value as number) - (a.value as number))[0] || null;
}
