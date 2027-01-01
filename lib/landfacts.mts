// Looks up land facts for a lead from free public map services:
//  - parcel boundary: NC OneMap statewide parcels / Florida DOR statewide parcels
//  - flood zone: FEMA National Flood Hazard Layer
//  - land cover and wetlands: USGS National Land Cover Database (MRLC)
//  - roads, water and power substations: OpenStreetMap (Overpass API)
// Every result is an estimate from maps; the manager can correct any fact on the lead page.
import { ownerSignals, swfLayer, SWF_PARCELS, flToCommon } from "./statescan.mts";
import type { Facts } from "./valuation.mts";

type Pt = [number, number]; // [lon, lat]
type Ring = Pt[];

export const SOURCES = {
  ncParcels: "https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/MapServer/1/query",
  flParcels: "https://gis.fdacs.gov/mapping/rest/services/GIO_Parcels_for_OAWP_Optimized/FeatureServer/0/query",
  fema: "https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query",
  nlcd: "https://www.mrlc.gov/geoserver/mrlc_display/NLCD_2021_Land_Cover_L48/wms",
  nlcdBackup: "https://geo.fas.usda.gov/arcgis2/rest/services/G_Land_Cover/NLCD/MapServer/identify",
  roads: "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer",
  water: "https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer",
  // overpass-api.de blocks automated cloud traffic (since Nov 2026), so we don't use it.
  // Private.coffee welcomes app use, including commercial, without sign-up. Only road surface and substations come from here.
  overpass: "https://overpass.private.coffee/api/interpreter",
  // USGS Protected Areas Database (PAD-US): parks, refuges, game lands and conservation easements.
  padus: "https://services.arcgis.com/v01gqwM5QqNysAAi/ArcGIS/rest/services/Protection_Mechanism_Category/FeatureServer/0/query",
  // FEMA / Oak Ridge National Lab building footprints over 450 sq ft, mapped from imagery (catches what tax rolls miss).
  structures: "https://services2.arcgis.com/FiaPA4ga0iQKduv3/ArcGIS/rest/services/USA_Structures_View/FeatureServer/0/query",
  // Florida Department of Health: drinking water and wastewater for every parcel in the state.
  flwmi: "https://maps.floridahealth.gov/server/rest/services/FLWMI/FLWMI_Wastewater/FeatureServer/0/query",
  // NC OneMap public water (layer 4) and sewer (layer 2) service areas. The newest public statewide copy is from 2004.
  ncWaterSewer: "https://services.nconemap.gov/secure/rest/services/NC1Map_Water_Sewer_2004/MapServer",
};

// Florida DOR county numbers (alphabetical order + 10).
const FL_COUNTIES = ["Alachua", "Baker", "Bay", "Bradford", "Brevard", "Broward", "Calhoun", "Charlotte", "Citrus", "Clay", "Collier", "Columbia", "Miami-Dade", "DeSoto", "Dixie", "Duval", "Escambia", "Flagler", "Franklin", "Gadsden", "Gilchrist", "Glades", "Gulf", "Hamilton", "Hardee", "Hendry", "Hernando", "Highlands", "Hillsborough", "Holmes", "Indian River", "Jackson", "Jefferson", "Lafayette", "Lake", "Lee", "Leon", "Levy", "Liberty", "Madison", "Manatee", "Marion", "Martin", "Monroe", "Nassau", "Okaloosa", "Okeechobee", "Orange", "Osceola", "Palm Beach", "Pasco", "Pinellas", "Polk", "Putnam", "St. Johns", "St. Lucie", "Santa Rosa", "Sarasota", "Seminole", "Sumter", "Suwannee", "Taylor", "Union", "Volusia", "Wakulla", "Walton", "Washington"];
export const flCountyNo = (c: string) => { const i = FL_COUNTIES.findIndex((x) => x.toLowerCase() === c.toLowerCase().replace(/\s+county$/, "")); return i < 0 ? null : i + 11; };

export async function getJSON(url: string, init: RequestInit = {}, ms = 7000): Promise<any> {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { ...init, signal: ctl.signal, headers: { "User-Agent": "LandDesk/1.0 (aboriginallandmanagement.netlify.app)", Accept: "application/json", ...(init.headers || {}) } });
    if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
    return await res.json();
  } finally { clearTimeout(t); }
}
const qs = (o: Record<string, any>) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
const sq = (s: string) => `'${s.replace(/'/g, "''")}'`;

export function apnVariants(apn: string): string[] {
  const raw = String(apn || "").trim();
  if (!raw) return [];
  const v = new Set([raw, raw.toUpperCase(), raw.replace(/[^0-9A-Za-z]/g, ""), raw.replace(/\.0+$/, ""), raw.replace(/\.0+$/, "").replace(/[^0-9A-Za-z]/g, ""), raw.replace(/\s+/g, "")]);
  return [...v].filter(Boolean).slice(0, 6);
}

// ---------- geometry (small areas: treat lon/lat as a local flat plane in meters)
const M_LAT = 111320;
const mLon = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180);
export function ringsFromGeoJSON(g: any): Ring[] {
  if (!g) return [];
  if (g.type === "Polygon") return g.coordinates.slice(0, 1);
  if (g.type === "MultiPolygon") return g.coordinates.map((p: any) => p[0]);
  return [];
}
export function pointInRing(p: Pt, r: Ring) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inAny = (p: Pt, rings: Ring[]) => rings.some((r) => pointInRing(p, r));
export function bbox(rings: Ring[]) {
  let w = 180, s = 90, e = -180, n = -90;
  for (const r of rings) for (const [x, y] of r) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  return { w, s, e, n };
}
export function centroid(rings: Ring[]): Pt {
  // area-weighted centroid of the largest ring
  const r = rings.slice().sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)))[0];
  let A = 0, cx = 0, cy = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const f = r[j][0] * r[i][1] - r[i][0] * r[j][1];
    A += f; cx += (r[j][0] + r[i][0]) * f; cy += (r[j][1] + r[i][1]) * f;
  }
  if (!A) { const b = bbox([r]); return [(b.w + b.e) / 2, (b.s + b.n) / 2]; }
  const c: Pt = [cx / (3 * A), cy / (3 * A)];
  return pointInRing(c, r) ? c : samplePoints([r], 1)[0] || c;
}
function area(r: Ring) { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return a / 2; }
// Evenly spaced points inside the parcel (up to n).
export function samplePoints(rings: Ring[], n: number): Pt[] {
  const b = bbox(rings); const out: Pt[] = [];
  for (let g = Math.ceil(Math.sqrt(n)); g <= 40 && out.length < n; g += 2) {
    out.length = 0;
    for (let i = 0; i < g; i++) for (let j = 0; j < g; j++) {
      const p: Pt = [b.w + ((i + 0.5) / g) * (b.e - b.w), b.s + ((j + 0.5) / g) * (b.n - b.s)];
      if (inAny(p, rings)) out.push(p);
    }
  }
  if (out.length > n) { const step = out.length / n; return Array.from({ length: n }, (_, i) => out[Math.floor(i * step)]); }
  return out;
}
export function distM(a: Pt, b: Pt) { const lat = (a[1] + b[1]) / 2; return Math.hypot((a[0] - b[0]) * mLon(lat), (a[1] - b[1]) * M_LAT); }
function distToSeg(p: Pt, a: Pt, b: Pt) {
  const k = mLon(p[1]);
  const ax = (a[0] - p[0]) * k, ay = (a[1] - p[1]) * M_LAT, bx = (b[0] - p[0]) * k, by = (b[1] - p[1]) * M_LAT;
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}
// Feet of parcel boundary that run within `near` meters of any of the lines.
export function frontageFeet(rings: Ring[], lines: Pt[][], near = 25): number {
  if (!lines.length) return 0;
  let m = 0;
  for (const r of rings) for (let i = 1; i < r.length; i++) {
    const a = r[i - 1], b = r[i], len = distM(a, b), steps = Math.max(1, Math.ceil(len / 10));
    for (let s = 0; s < steps; s++) {
      const t = (s + 0.5) / steps, p: Pt = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
      if (lines.some((L) => L.some((q, j) => j > 0 && distToSeg(p, L[j - 1], q) <= near))) m += len / steps;
    }
  }
  return Math.round(m * 3.28084);
}

// ---------- 1. parcel boundary
export async function findParcel(p: Record<string, any>): Promise<{ rings: Ring[]; acres?: number; source: string; building?: boolean; use?: string; owner?: Record<string, any>; mismatch?: boolean } | null> {
  const apns = apnVariants(p["APN / Parcel ID"]); const st = String(p.State || "").toUpperCase(); const county = String(p.County || "").replace(/\s+county$/i, "").trim();
  if (!apns.length) return null;
  const list = apns.map(sq).join(",");
  const title = county.toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase());
  if (st === "NC") {
    // Keep the query light so the statewide server answers fast: one field, county first.
    // A dashed PIN (0670-04-3021.000, or Johnston's 272000-19-1441) is the state's parcel number; anything else is the county account
    // number, which counties store with extra spaces (Harnett: "11067001  0051"), so match its digits loosely.
    const raw = String(p["APN / Parcel ID"]).trim();
    const isPin = /^\d{4,6}-\d{2}-\d{4}/.test(raw); // Franklin 2911-43-1837, Johnston 272000-19-1441
    const tokens = raw.split(/[^0-9A-Za-z]+/).filter(Boolean);
    const match = isPin ? `parno IN (${list})` : `altparno LIKE ${sq(tokens.join("%") + "%")}`;
    // One old number can cover 60+ house lots split off a tract, so only ask for the exact number or a similar
    // acreage: that way the real tract is never crowded out of the results.
    const size = Number(p.Acres) || 0;
    const near = !isPin && size > 0 ? ` AND (altparno LIKE ${sq(tokens.join("%"))} OR gisacres BETWEEN ${size / 2} AND ${size * 2})` : "";
    const where = `${county ? `cntyname=${sq(title)} AND ` : ""}${match}${near}`;
    const j = await getJSON(`${SOURCES.ncParcels}?${qs({ where, outFields: "parno,altparno,gisacres,improvval,struct,parusedesc,ownname,ownname2,mailadd,mcity,mstate,mzip,siteadd,scity,saledatetx", returnGeometry: true, outSR: 4326, resultRecordCount: 50, f: "geojson" })}`, {}, 8500);
    const feats = j?.features || []; if (!feats.length) return null;
    const want = Number(p.Acres) || 0;
    // Split tracts share a number ("130529 0035", "130529 0035 02"...): the exact number wins, then the closest acreage.
    const norm = (v: unknown) => String(v ?? "").trim().split(/[^0-9A-Za-z]+/).filter(Boolean).join(" ");
    const exact = (f: any) => norm(f.properties?.altparno) === tokens.join(" ") || norm(f.properties?.parno) === tokens.join(" ");
    const gap = (f: any) => Math.abs((Number(f.properties?.gisacres) || 0) - want);
    const f = feats.slice().sort((a: any, b: any) => Number(exact(b)) - Number(exact(a)) || gap(a) - gap(b))[0];
    const pr = f.properties || {};
    // Not the exact number and less than half (or over twice) the acreage: probably a different parcel, so don't use it.
    const ga = Number(pr.gisacres) || 0;
    if (!isPin && !exact(f) && want > 0 && ga > 0 && (ga / want < 0.5 || ga / want > 2)) return { rings: [], acres: ga, source: "NC OneMap parcels", mismatch: true };
    const building = countyBuilding({ struct: pr.struct, improv: pr.improvval, use: pr.parusedesc });
    return { rings: ringsFromGeoJSON(f.geometry), acres: Number(pr.gisacres) || undefined, source: "NC OneMap parcels", building, use: String(pr.parusedesc || "").replace(/\s+/g, " ").trim(), owner: pr };
  }
  if (st === "FL" && swfLayer(county)) {
    const where = `PARNO IN (${apns.map((a) => sq(a.replace(/[^0-9A-Za-z]/g, ""))).filter((v, i, x) => x.indexOf(v) === i).join(",")}) OR WPARNO IN (${list})`;
    const j = await getJSON(`${SWF_PARCELS}/${swfLayer(county)}/query?${qs({ where, outFields: "PARNO,WPARNO,OWNNAME,MAILADD,MCITY,MSTATE,MZIP,SITEADD,SCITY,AREANO,DORUSECODE,PARUSEDESC,SALE1_YEAR,NO_BULDNG", returnGeometry: true, outSR: 4326, resultRecordCount: 5, f: "geojson" })}`, {}, 8500);
    const f = j?.features?.[0]; if (!f) return null;
    const pr = flToCommon(f.properties || {});
    return { rings: ringsFromGeoJSON(f.geometry), acres: Number(pr.gisacres) || undefined, source: "Florida property appraiser parcels", building: countyBuilding({ count: pr.NO_BULDNG, use: pr.PARUSEDESC }), use: String(pr.parusedesc || "").replace(/\s+/g, " ").trim(), owner: pr };
  }
  if (st === "FL") {
    const co = flCountyNo(county);
    const where = `${co ? `CO_NO=${co} AND ` : ""}PARCEL_ID IN (${list})`;
    const j = await getJSON(`${SOURCES.flParcels}?${qs({ where, outFields: "PARCEL_ID", returnGeometry: true, outSR: 4326, f: "geojson" })}`, {}, 8500);
    const f = j?.features?.[0]; if (!f) return null;
    return { rings: ringsFromGeoJSON(f.geometry), source: "Florida DOR parcels" };
  }
  return null;
}

// ---------- 2. flood zone (share of the parcel in FEMA's 100-year flood zone)
export async function floodShare(rings: Ring[], pts: Pt[]): Promise<{ pct: number; zones: string[] }> {
  const b = bbox(rings);
  const j = await getJSON(`${SOURCES.fema}?${qs({ geometry: `${b.w},${b.s},${b.e},${b.n}`, geometryType: "esriGeometryEnvelope", inSR: 4326, spatialRel: "esriSpatialRelIntersects", outFields: "FLD_ZONE,SFHA_TF", returnGeometry: true, outSR: 4326, maxAllowableOffset: 0.00003, f: "geojson" })}`, {}, 8000);
  const sfha = (j?.features || []).filter((f: any) => f.properties?.SFHA_TF === "T" || /^(A|V)/.test(String(f.properties?.FLD_ZONE || "")));
  const zones = [...new Set<string>((j?.features || []).map((f: any) => String(f.properties?.FLD_ZONE || "")).filter(Boolean))];
  const polys = sfha.flatMap((f: any) => ringsFromGeoJSON(f.geometry));
  if (!pts.length || !polys.length) return { pct: 0, zones };
  return { pct: Math.round((100 * pts.filter((p) => inAny(p, polys)).length) / pts.length), zones };
}

// ---------- 3. land cover (NLCD class at sample points)
export const NLCD = { forest: [41, 42, 43], wet: [90, 95], open: [21, 31, 71, 81, 82], shrub: [52], water: [11], developed: [22, 23, 24] };
const NLCD_NAMES: Record<string, number> = { "open water": 11, "developed, open space": 21, "developed, low intensity": 22, "developed, medium intensity": 23, "developed, high intensity": 24, "barren land": 31, "deciduous forest": 41, "evergreen forest": 42, "mixed forest": 43, "shrub/scrub": 52, "grassland/herbaceous": 71, "pasture/hay": 81, "cultivated crops": 82, "woody wetlands": 90, "emergent herbaceous wetlands": 95 };
export function nlcdCode(attrs: Record<string, any>): number | null {
  for (const k of ["PALETTE_INDEX", "GRAY_INDEX", "Pixel Value", "Value", "value", "Class Value"]) { const v = Number(attrs?.[k]); if (attrs?.[k] != null && !isNaN(v) && v > 0) return v; }
  const name = String(attrs?.["NLCD Land Cover Class"] ?? attrs?.NLCD_Land_Cover_Class ?? attrs?.["Class Name"] ?? "").toLowerCase().trim();
  return NLCD_NAMES[name] ?? null;
}
export async function landCover(pts: Pt[]): Promise<{ classes: number[] }> {
  const mrlc = async ([x, y]: Pt) => {
    const e = 0.0002;
    const j = await getJSON(`${SOURCES.nlcd}?${qs({ SERVICE: "WMS", VERSION: "1.1.1", REQUEST: "GetFeatureInfo", LAYERS: "NLCD_2021_Land_Cover_L48", QUERY_LAYERS: "NLCD_2021_Land_Cover_L48", SRS: "EPSG:4326", BBOX: `${x - e},${y - e},${x + e},${y + e}`, WIDTH: 3, HEIGHT: 3, X: 1, Y: 1, INFO_FORMAT: "application/json" })}`, {}, 7000);
    return nlcdCode(j?.features?.[0]?.properties || {});
  };
  const usda = async ([x, y]: Pt) => {
    const e = 0.001;
    const j = await getJSON(`${SOURCES.nlcdBackup}?${qs({ geometry: `${x},${y}`, geometryType: "esriGeometryPoint", sr: 4326, layers: "all", tolerance: 0, mapExtent: `${x - e},${y - e},${x + e},${y + e}`, imageDisplay: "100,100,96", returnGeometry: false, f: "json" })}`, {}, 7000);
    return nlcdCode(j?.results?.[0]?.attributes || {});
  };
  const run = async (fn: (p: Pt) => Promise<number | null>) => (await Promise.allSettled(pts.map(fn))).flatMap((g) => (g.status === "fulfilled" && g.value != null ? [g.value] : []));
  // Ask both copies of the map at once (keeps us inside the 10-second function limit); prefer MRLC's answer.
  const [a, b] = await Promise.all([run(mrlc), run(usda)]);
  return { classes: a.length ? a : b };
}
export function coverFromClasses(cl: number[]) {
  if (!cl.length) return null;
  const share = (set: number[]) => cl.filter((c) => set.includes(c)).length / cl.length;
  const forest = share(NLCD.forest) + share([90]), open = share(NLCD.open), shrub = share(NLCD.shrub);
  const cover: Facts["cover"] = forest >= 0.65 ? "Mature timber" : open >= 0.65 ? "Cleared" : shrub >= 0.4 ? "Young timber" : "Mixed";
  return { cover, wetPct: Math.round(100 * share(NLCD.wet)), canopy: Math.round(100 * (share(NLCD.forest) + share([90]))) / 100, waterPct: Math.round(100 * share(NLCD.water)) };
}

// ---------- 4. roads, water, power (OpenStreetMap)
// Roads come from the Census Bureau (TIGERweb). Road types (MTFCC):
// S1100 primary, S1200 secondary, S1400 local, S1500 4WD trail, S1630 ramp, S1640 service drive, S1730 alley, S1740 private road.
const ROAD_SKIP = new Set(["S1710", "S1720", "S1750", "S1780", "S1820", "S1830"]); // walkways, stairs, parking lots, bike and horse paths
const ROAD_BUSY = new Set(["S1100", "S1200"]);
const ROAD_LIKELY_PAVED = new Set(["S1100", "S1200", "S1400", "S1630"]);
export type Road = { mtfcc: string; line: Pt[] };
function envelope(rings: Ring[], pad: number) { const b = bbox(rings); return `${b.w - pad},${b.s - pad},${b.e + pad},${b.n + pad}`; }
async function arcFeatures(base: string, layer: number, env: string, fields: string, ms = 7000): Promise<{ a: any; lines: Pt[][] }[]> {
  const j = await getJSON(`${base}/${layer}/query?geometry=${env}&geometryType=esriGeometryEnvelope&inSR=4326&outSR=4326&spatialRel=esriSpatialRelIntersects&outFields=${fields}&returnGeometry=true&f=json`, {}, ms);
  if (j?.error) throw new Error(`${new URL(base).host}: ${j.error.message || "error"}`);
  return (j?.features || []).map((f: any) => ({ a: f.attributes || {}, lines: (f.geometry?.paths || f.geometry?.rings || []) as Pt[][] }));
}
export async function censusRoads(rings: Ring[]): Promise<Road[]> {
  const env = envelope(rings, 0.0007); // ~70 m
  const got = await Promise.allSettled([2, 6, 8].map((l) => arcFeatures(SOURCES.roads, l, env, "MTFCC")));
  // Local roads (layer 8) hold almost every rural road. Without them we can't tell frontage, so don't guess "landlocked".
  if (got[2].status === "rejected") throw got[2].reason;
  return got.flatMap((g) => (g.status === "fulfilled" ? g.value : [])).flatMap((f) => f.lines.map((line) => ({ mtfcc: String(f.a.MTFCC || ""), line })));
}
// surface: OpenStreetMap road lines tagged paved / unpaved, when that answered.
export function roadSummarize(rings: Ring[], roads: Road[], surface?: { paved: Pt[][]; unpaved: Pt[][] } | null) {
  const use = roads.filter((r) => !ROAD_SKIP.has(r.mtfcc));
  const frontage = frontageFeet(rings, use.map((r) => r.line));
  const busyRoad = frontageFeet(rings, use.filter((r) => ROAD_BUSY.has(r.mtfcc)).map((r) => r.line)) >= 100;
  let access: Facts["access"], guessed = false;
  if (frontage < 20) access = "Landlocked";
  else if (surface && frontageFeet(rings, surface.paved) >= 20) access = "Paved road";
  else if (surface && frontageFeet(rings, surface.unpaved) >= 20) access = "Dirt road";
  else { guessed = true; access = frontageFeet(rings, use.filter((r) => ROAD_LIKELY_PAVED.has(r.mtfcc)).map((r) => r.line)) >= 20 ? "Paved road" : "Dirt road"; }
  return { access, frontage, busyRoad, guessed };
}
// Creeks, rivers and ponds from the USGS National Hydrography Dataset.
export async function usgsWater(rings: Ring[]): Promise<boolean> {
  const env = envelope(rings, 0.0002);
  const [lines, bodies] = await Promise.all([arcFeatures(SOURCES.water, 6, env, "ftype"), arcFeatures(SOURCES.water, 12, env, "ftype")]);
  const all = [...lines, ...bodies].flatMap((f) => f.lines);
  const c = centroid(rings);
  return all.some((l) => l.some((p) => inAny(p, rings))) || frontageFeet(rings, all, 10) > 0 || bodies.some((b) => b.lines.some((r) => pointInRing(c, r)));
}
// An ArcGIS query sent as a form, so a parcel outline of any size fits.
async function arcPost(url: string, params: Record<string, string>, ms = 7000) {
  const j = await getJSON(url, { method: "POST", body: new URLSearchParams({ f: "json", ...params }).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } }, ms);
  if (j?.error) throw new Error(j.error.message || `${new URL(url).host} error`);
  return j;
}
const polyParams = (rings: Ring[]) => ({ geometry: JSON.stringify({ rings, spatialReference: { wkid: 4326 } }), geometryType: "esriGeometryPolygon", inSR: "4326", spatialRel: "esriSpatialRelIntersects" });
// Building footprints whose middle sits inside the parcel (a neighbor's house that only touches the line doesn't count).
// County records say there's a building: the structure flag, a building count, improvements worth $10,000 or
// more (smaller amounts are often a well, fence or shed), or a land use that names a home.
export function countyBuilding(x: { struct?: unknown; count?: unknown; improv?: unknown; use?: unknown }) {
  const use = String(x.use ?? "").toUpperCase();
  return String(x.struct ?? "").toUpperCase() === "Y" || Number(x.count) > 0 || Number(x.improv) >= 10000
    || (/RESIDEN|HOME|DWELL|MOBILE|MANUFACTURED|HOUSE|CONDO|DUPLEX/.test(use) && !/VACANT/.test(use));
}
// Footprint area in square feet (a small ring in longitude/latitude).
export function ringSqft(r: Pt[]) {
  if (r.length < 3) return 0;
  const lat = (r.reduce((t, p) => t + p[1], 0) / r.length) * Math.PI / 180, kx = 111320 * Math.cos(lat), ky = 110540;
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] * kx) * (r[i][1] * ky) - (r[i][0] * kx) * (r[j][1] * ky);
  return Math.abs(a / 2) * 10.7639;
}
// Footprints of 300 sq ft or more inside the parcel: smaller ones are sheds, carports and pump houses.
export async function buildingsInside(rings: Ring[]): Promise<number> {
  const j = await arcPost(SOURCES.structures, { ...polyParams(rings), outFields: "OBJECTID", returnGeometry: "true", outSR: "4326", maxAllowableOffset: "0.00002", resultRecordCount: "300" });
  return (j?.features || []).filter((f: any) => {
    const r: Pt[] = f.geometry?.rings?.[0] || [];
    if (!r.length || ringSqft(r) < 300) return false;
    const mid: Pt = [r.reduce((t, p) => t + p[0], 0) / r.length, r.reduce((t, p) => t + p[1], 0) / r.length];
    return inAny(mid, rings);
  }).length;
}
// Public water and sewer near the parcel. Florida: what neighboring parcels within 400 m use (the inventory records
// developed parcels, so a vacant tract is judged by its neighbors). North Carolina: the state's 2004 service-area map.
export type Utilities = { sewerWater: "Public sewer" | "Public water only" | "Well & septic" | null; publicNearby: boolean; source: string; note: string };
export async function waterSewer(rings: Ring[], state: string): Promise<Utilities | null> {
  const st = state.toUpperCase();
  if (st === "FL") {
    // A box about 400 m beyond the parcel's edges: the state's server refuses big detailed outlines with a buffer.
    const b = bbox(rings), pad = 0.004;
    const j = await arcPost(SOURCES.flwmi, { geometry: `${b.w - pad},${b.s - pad},${b.e + pad},${b.n + pad}`, geometryType: "esriGeometryEnvelope", inSR: "4326", spatialRel: "esriSpatialRelIntersects", outFields: "WW,DW", returnGeometry: "false", resultRecordCount: "2000" });
    const rows = (j?.features || []).map((f: any) => f.attributes || {});
    const sewer = rows.filter((a: any) => /^(Known|Likely)Sewer$/.test(a.WW)).length;
    const water = rows.filter((a: any) => /^(Known|Likely)Public$/.test(a.DW)).length;
    const onsite = rows.filter((a: any) => /Septic$/.test(a.WW) || /Well$/.test(a.DW)).length;
    const sewerWater = sewer ? "Public sewer" : water ? "Public water only" : onsite ? "Well & septic" : null;
    const note = sewer ? `Public sewer reaches ${sewer} neighboring ${sewer === 1 ? "parcel" : "parcels"} within 400 m.`
      : water ? `Public water (no sewer) reaches ${water} neighboring ${water === 1 ? "parcel" : "parcels"} within 400 m.`
      : onsite ? "Neighbors within 400 m use wells and septic." : "No water or sewer records for neighbors within 400 m.";
    return { sewerWater, publicNearby: !!(sewer || water), source: "Florida water and sewer inventory", note };
  }
  if (st === "NC") {
    const q = (layer: number, field: string) => arcPost(`${SOURCES.ncWaterSewer}/${layer}/query`, { ...polyParams(rings), distance: "100", units: "esriSRUnit_Meter", outFields: field, returnGeometry: "false", resultRecordCount: "5" })
      .then((j) => (j?.features || []).map((f: any) => String(f.attributes?.[field] || "").trim()).filter(Boolean));
    const [sewer, water] = await Promise.all([q(2, "sssyname"), q(4, "wasyname")]);
    const sewerWater = sewer.length ? "Public sewer" : water.length ? "Public water only" : "Well & septic";
    const note = sewer.length ? `Inside the ${sewer[0]} sewer service area` : water.length ? `Inside the ${water[0]} water service area (no public sewer)` : "Outside public water and sewer areas";
    return { sewerWater, publicNearby: !!(sewer.length || water.length), source: "NC water and sewer map (2004)", note: `${note} on the state's 2004 map: confirm with the county.` };
  }
  return null;
}
// Protected land touching or within about 150 m of the parcel (USGS PAD-US). Returns the nearest area's name, or null.
export async function protectedNearby(rings: Ring[]): Promise<string | null> {
  const body = new URLSearchParams({ geometry: JSON.stringify({ rings, spatialReference: { wkid: 4326 } }), geometryType: "esriGeometryPolygon", inSR: "4326",
    spatialRel: "esriSpatialRelIntersects", distance: "150", units: "esriSRUnit_Meter", outFields: "Unit_Nm,Loc_Ds", returnGeometry: "false", resultRecordCount: "3", f: "json" });
  const j = await getJSON(SOURCES.padus, { method: "POST", body: body.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } }, 7000);
  if (j?.error) throw new Error(j.error.message || "protected areas map error");
  const a = (j?.features || [])[0]?.attributes;
  return a ? String(a.Unit_Nm || a.Loc_Ds || "protected land").trim() : null;
}
// Forest type from land-cover classes: 41 deciduous, 42 evergreen, 43 mixed forest; open land counts as cleared.
// The map can't tell planted pine from native pine, so the note says so.
export function forestTypeFromClasses(cl: number[]): string | null {
  if (!cl.length) return null;
  const n = (set: number[]) => cl.filter((c) => set.includes(c)).length;
  const forest = n([41, 42, 43, 90]);
  if (n(NLCD.open) / cl.length >= 0.65) return "Cleared / field";
  if (forest / cl.length < 0.5) return null;
  return n([42]) > n([41, 43]) ? "Native conifer" : "Mixed native hardwood";
}
// Road surface tags and the nearest substation, from OpenStreetMap. Extra detail: the lookup works without it.
const UNPAVED = /unpaved|gravel|dirt|ground|sand|compacted|grass|fine_gravel|earth|mud/;
const PAVED = /^(paved|asphalt|concrete|chipseal|concrete:plates|paving_stones)$/;
export async function osmExtras(rings: Ring[], c: Pt) {
  const b = bbox(rings), pad = 0.0007;
  const box = `${b.s - pad},${b.w - pad},${b.n + pad},${b.e + pad}`;
  const pb = 0.0014; // about 150 m around the parcel
  const pbox = `${b.s - pb},${b.w - pb},${b.n + pb},${b.e + pb}`;
  const q = `[out:json][timeout:6];way["highway"]["surface"](${box});out geom;way["power"~"^(line|minor_line)$"](${pbox});out ids tags;(node["power"="substation"](around:4828,${c[1]},${c[0]});way["power"="substation"](around:4828,${c[1]},${c[0]}););out center;`;
  const j = await getJSON(SOURCES.overpass, { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "Content-Type": "application/x-www-form-urlencoded" } }, 6500);
  return osmSummarize(c, j?.elements || []);
}
export function osmSummarize(c: Pt, els: any[]) {
  const line = (e: any): Pt[] => (e.geometry || []).map((g: any) => [g.lon, g.lat] as Pt);
  const ways = els.filter((e) => e.type === "way" && e.tags?.highway && e.tags?.surface);
  const subs = els.filter((e) => e.tags?.power === "substation").map((e) => (e.type === "node" ? [e.lon, e.lat] : [e.center?.lon, e.center?.lat]) as Pt).filter((p) => p[0] != null);
  return {
    surface: { paved: ways.filter((w) => PAVED.test(w.tags.surface)).map(line), unpaved: ways.filter((w) => UNPAVED.test(w.tags.surface)).map(line) },
    powerLines: els.some((e) => e.type === "way" && /^(line|minor_line)$/.test(e.tags?.power || "")),
    substationMi: subs.length ? Math.round((Math.min(...subs.map((p) => distM(c, p))) / 1609.34) * 10) / 10 : null,
  };
}

// ---------- put it together (two calls, so each fits inside the server's 10-second limit)
export type Shape = { rings: Ring[]; source: string; notes: string[] };
export type ParcelResult = { fields: Record<string, any>; shape: Shape | null; notes: string[]; mismatch?: boolean };
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
function simplify(r: Ring, max = 200): Ring { if (r.length <= max) return r; const step = r.length / max; const out = Array.from({ length: max }, (_, i) => r[Math.floor(i * step)]); out.push(r[r.length - 1]); return out; }
export async function parcelStep(p: Record<string, any>): Promise<ParcelResult> {
  const notes: string[] = [];
  let parcel: Awaited<ReturnType<typeof findParcel>> = null;
  try { parcel = await findParcel(p); } catch (e: any) { notes.push(`The state parcel map didn't answer (${/abort/i.test(e?.message || "") ? "too slow" : e?.message || "no answer"}); try again later.`); return { fields: {}, shape: null, notes }; }
  if (parcel?.mismatch) {
    notes.push(`The nearest match on the state map is ${parcel.acres} acres (your list says ${p.Acres}), so it may be a different parcel: check the parcel number.`);
    return { fields: {}, shape: null, notes, mismatch: true };
  }
  if (!parcel || !parcel.rings.length) {
    notes.push(["NC", "FL"].includes(String(p.State || "").toUpperCase()) ? "Couldn't find this parcel number on the state parcel map." : "Automatic lookups cover NC and FL parcels.");
    return { fields: {}, shape: null, notes };
  }
  const rings = parcel.rings.map((r) => simplify(r).map(([x, y]) => [r6(x), r6(y)] as Pt));
  const c = centroid(rings);
  const fields: Record<string, any> = { Latitude: r6(c[1]), Longitude: r6(c[0]) };
  if (!(Number(p.Acres) > 0) && parcel.acres) fields.Acres = Math.round(parcel.acres * 100) / 100;
  else if (parcel.acres && Number(p.Acres) > 0 && Math.abs(parcel.acres - Number(p.Acres)) / Number(p.Acres) > 0.1) notes.push(`State map shows ${parcel.acres} acres (your list says ${p.Acres}).`);
  if (parcel.owner) {
    // Motivation signals from county tax records: out-of-state mailing address, heirs or estate, long-held.
    const o = ownerSignals(parcel.owner, undefined, String(p.State || "NC").toUpperCase());
    const had: string[] = Array.isArray(p["Lead Signals"]) ? p["Lead Signals"] : [];
    const add = o.signals.filter((s) => !had.includes(s));
    if (add.length) fields["Lead Signals"] = [...had, ...add];
    if (o.outOfState && o.mailing) notes.push(`Owner mails from out of state (${o.mailing}).`);
    // The land's own street address, when the county has one (much raw land has none). Never overwrites yours.
    const cl = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
    const site = cl(parcel.owner.siteadd);
    if (site && !/^0+(\s|$)/.test(site) && !/\bACS?\b|\bACRES?\b/i.test(site) && !String(p["Location / Address"] || "").trim()) fields["Location / Address"] = [site, cl(parcel.owner.scity)].filter(Boolean).join(", ");
  }
  if (parcel.building) notes.push(`County records show a building on this parcel${parcel.use ? ` (${parcel.use.toLowerCase()})` : ""}: check that it's vacant land.`);
  return { fields, shape: { rings, source: parcel.source, notes }, notes };
}
export type LookupResult = { fields: Record<string, any>; found: string[]; notes: string[] };
export async function landStep(shape: Shape, state = ""): Promise<LookupResult> {
  const notes = [...(shape.notes || [])], found = [shape.source];
  const rings = shape.rings, c = centroid(rings);
  const fields: Record<string, any> = {};
  const pts = samplePoints(rings, 60), coverPts = samplePoints(rings, 6);
  // Hard budget: whatever hasn't answered in 9 seconds counts as "too slow" and is retried another day.
  const budget = <T,>(pr: Promise<T>) => { let t: any; return Promise.race([pr, new Promise<T>((_, no) => { t = setTimeout(() => no(new Error("too slow")), 9000); })]).finally(() => clearTimeout(t)); };
  const [fl, lc, rd, wt, os, pa, bd, ws] = await Promise.allSettled([floodShare(rings, pts), landCover(coverPts), censusRoads(rings), usgsWater(rings), osmExtras(rings, c), protectedNearby(rings), buildingsInside(rings), waterSewer(rings, state)].map(budget));
  let wet = 0;
  if (fl.status === "fulfilled") { found.push("FEMA flood map"); wet = fl.value.pct; fields["Flood Zone"] = fl.value.pct >= 25; } else notes.push(`Flood map: ${fl.reason?.message || "no answer"}`);
  if (lc.status === "fulfilled" && lc.value.classes.length) {
    const cv = coverFromClasses(lc.value.classes)!;
    found.push("USGS land cover");
    fields.Cover = cv.cover; fields["Canopy Cover %"] = cv.canopy; wet = Math.max(wet, cv.wetPct);
    if (cv.waterPct > 0) fields["Water Present"] = true;
    const ft = forestTypeFromClasses(lc.value.classes);
    if (ft) { fields["Forest Type"] = ft; if (ft === "Native conifer") notes.push("Mostly pine: the map can't tell planted pine from native, so check on your visit."); }
  } else notes.push(`Land cover: ${lc.status === "rejected" ? lc.reason?.message || "no answer" : "no answer"}`);
  if (fl.status === "fulfilled" || (lc.status === "fulfilled" && lc.value.classes.length)) fields["Wet Ground %"] = wet;
  const extras = os.status === "fulfilled" ? os.value : null;
  if (rd.status === "fulfilled") {
    found.push("Census roads");
    const o = roadSummarize(rings, rd.value, extras?.surface);
    fields.Access = o.access; fields["Road Frontage (ft)"] = o.frontage; fields["Legal Road Access"] = o.access !== "Landlocked";
    fields["Busy Road"] = o.busyRoad;
    if (o.access === "Landlocked") notes.push("No road found along the boundary. It may have a recorded easement: check the deed.");
    else if (o.guessed) notes.push(`Road surface (${o.access === "Paved road" ? "paved" : "dirt"}) is a guess from the road's type: check it.`);
  } else notes.push(`Roads: ${rd.reason?.message || "no answer"}`);
  if (wt.status === "fulfilled") { found.push("USGS streams"); if (wt.value) fields["Water Present"] = true; } else notes.push(`Creeks and ponds: ${wt.reason?.message || "no answer"}`);
  if (bd.status === "fulfilled") {
    found.push("USA Structures (300+ sq ft)"); fields["Buildings on Map"] = bd.value;
    if (bd.value) notes.push(`The building map shows ${bd.value === 1 ? "a building" : `${bd.value} buildings`} on this parcel: check the satellite view before you approve it.`);
  } else notes.push(`Buildings: ${bd.reason?.message || "no answer"}`);
  const util = ws.status === "fulfilled" ? ws.value : null;
  if (util) { found.push(util.source); if (util.sewerWater) fields["Sewer & Water"] = util.sewerWater; notes.push(util.note); }
  else if (ws.status === "rejected") notes.push(`Water and sewer: ${ws.reason?.message || "no answer"}`);
  if (extras?.powerLines) notes.push("Power lines run within about 150 m.");
  if (util?.publicNearby || extras?.powerLines) fields["Utilities Nearby"] = true;
  else if (util && extras) fields["Utilities Nearby"] = false;
  if (pa.status === "fulfilled") { found.push("USGS protected areas"); fields["Adjacent to Protected Land"] = !!pa.value; if (pa.value) notes.push(`Next to protected land: ${pa.value}.`); }
  else notes.push(`Protected areas: ${pa.reason?.message || "no answer"}`);
  if (extras) { found.push("OpenStreetMap power"); if (extras.substationMi != null) fields["Substation Miles"] = extras.substationMi; }
  else notes.push(`Substation distance: ${os.status === "rejected" ? os.reason?.message || "no answer" : "no answer"}`);
  return { fields, found, notes };
}
// Both steps in one go (used by tests and anything that isn't time-limited).
export async function lookupFacts(p: Record<string, any>): Promise<LookupResult> {
  const a = await parcelStep(p);
  if (!a.shape) return { fields: a.fields, found: [], notes: a.notes };
  const b = await landStep(a.shape, String(p.State || ""));
  return { fields: { ...a.fields, ...b.fields }, found: b.found, notes: b.notes };
}

// Which facts the manager set by hand (auto lookups never overwrite them).
export const FACT_FIELDS = ["Access", "Road Frontage (ft)", "Sewer & Water", "Wet Ground %", "Cover", "Busy Road", "Water Present", "Substation Miles", "Flood Zone", "Canopy Cover %", "Legal Road Access", "Latitude", "Longitude", "Forest Type", "Adjacent to Protected Land", "Utilities Nearby", "Buildings on Map"];
export function setByYou(src: unknown): string[] {
  const m = String(src || "").match(/^Set by you: (.*)$/m);
  return m ? m[1].split(",").map((s) => s.trim()).filter(Boolean) : [];
}
export function sourceText(auto: string | null, mine: string[]) {
  return [auto, mine.length ? `Set by you: ${[...new Set(mine)].join(", ")}` : null].filter(Boolean).join("\n");
}
