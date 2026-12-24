// Looks up land facts for a lead from free public map services:
//  - parcel boundary: NC OneMap statewide parcels / Florida DOR statewide parcels
//  - flood zone: FEMA National Flood Hazard Layer
//  - land cover and wetlands: USGS National Land Cover Database (MRLC)
//  - roads, water and power substations: OpenStreetMap (Overpass API)
// Every result is an estimate from maps; the manager can correct any fact on the lead page.
import type { Facts } from "./valuation.mts";

type Pt = [number, number]; // [lon, lat]
type Ring = Pt[];

export const SOURCES = {
  ncParcels: "https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/MapServer/1/query",
  flParcels: "https://gis.fdacs.gov/mapping/rest/services/GIO_Parcels_for_OAWP_Optimized/FeatureServer/0/query",
  fema: "https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query",
  nlcd: "https://www.mrlc.gov/geoserver/mrlc_display/NLCD_2021_Land_Cover_L48/wms",
  nlcdBackup: "https://geo.fas.usda.gov/arcgis2/rest/services/G_Land_Cover/NLCD/MapServer/identify",
  overpass: "https://overpass-api.de/api/interpreter",
};

// Florida DOR county numbers (alphabetical order + 10).
const FL_COUNTIES = ["Alachua", "Baker", "Bay", "Bradford", "Brevard", "Broward", "Calhoun", "Charlotte", "Citrus", "Clay", "Collier", "Columbia", "Miami-Dade", "DeSoto", "Dixie", "Duval", "Escambia", "Flagler", "Franklin", "Gadsden", "Gilchrist", "Glades", "Gulf", "Hamilton", "Hardee", "Hendry", "Hernando", "Highlands", "Hillsborough", "Holmes", "Indian River", "Jackson", "Jefferson", "Lafayette", "Lake", "Lee", "Leon", "Levy", "Liberty", "Madison", "Manatee", "Marion", "Martin", "Monroe", "Nassau", "Okaloosa", "Okeechobee", "Orange", "Osceola", "Palm Beach", "Pasco", "Pinellas", "Polk", "Putnam", "St. Johns", "St. Lucie", "Santa Rosa", "Sarasota", "Seminole", "Sumter", "Suwannee", "Taylor", "Union", "Volusia", "Wakulla", "Walton", "Washington"];
export const flCountyNo = (c: string) => { const i = FL_COUNTIES.findIndex((x) => x.toLowerCase() === c.toLowerCase().replace(/\s+county$/, "")); return i < 0 ? null : i + 11; };

async function getJSON(url: string, init: RequestInit = {}, ms = 7000): Promise<any> {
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
export async function findParcel(p: Record<string, any>): Promise<{ rings: Ring[]; acres?: number; source: string; building?: boolean; use?: string } | null> {
  const apns = apnVariants(p["APN / Parcel ID"]); const st = String(p.State || "").toUpperCase(); const county = String(p.County || "").replace(/\s+county$/i, "").trim();
  if (!apns.length) return null;
  const list = apns.map(sq).join(",");
  const title = county.toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase());
  if (st === "NC") {
    // Keep the query light so the statewide server answers fast: one field, county first.
    // A dashed PIN (0670-04-3021.000) is the state's parcel number; anything else is the county account
    // number, which counties store with extra spaces (Harnett: "11067001  0051"), so match its digits loosely.
    const raw = String(p["APN / Parcel ID"]).trim();
    const isPin = /^\d{4}-\d{2}-\d{4}/.test(raw);
    const tokens = raw.split(/[^0-9A-Za-z]+/).filter(Boolean);
    const match = isPin ? `parno IN (${list})` : `altparno LIKE ${sq(tokens.join("%") + "%")}`;
    const where = `${county ? `cntyname=${sq(title)} AND ` : ""}${match}`;
    const j = await getJSON(`${SOURCES.ncParcels}?${qs({ where, outFields: "parno,altparno,gisacres,improvval,struct,parusedesc", returnGeometry: true, outSR: 4326, resultRecordCount: 10, f: "geojson" })}`, {}, 8500);
    const feats = j?.features || []; if (!feats.length) return null;
    const want = Number(p.Acres) || 0;
    // Split tracts share a number ("130529 0035", "130529 0035 02"...): the exact number wins, then the closest acreage.
    const norm = (v: unknown) => String(v ?? "").trim().split(/[^0-9A-Za-z]+/).filter(Boolean).join(" ");
    const exact = (f: any) => norm(f.properties?.altparno) === tokens.join(" ") || norm(f.properties?.parno) === tokens.join(" ");
    const gap = (f: any) => Math.abs((Number(f.properties?.gisacres) || 0) - want);
    const f = feats.slice().sort((a: any, b: any) => Number(exact(b)) - Number(exact(a)) || gap(a) - gap(b))[0];
    const pr = f.properties || {};
    const building = String(pr.struct || "").toUpperCase() === "Y" || Number(pr.improvval) > 0;
    return { rings: ringsFromGeoJSON(f.geometry), acres: Number(pr.gisacres) || undefined, source: "NC OneMap parcels", building, use: String(pr.parusedesc || "").replace(/\s+/g, " ").trim() };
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
const NOT_ROADS = /^(footway|path|cycleway|bridleway|steps|proposed|construction|corridor|platform|raceway)$/;
const PAVED_CLASSES = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|living_street)$/;
const BUSY = /^(motorway|trunk|primary|secondary|motorway_link|trunk_link|primary_link)$/;
export async function osmFacts(rings: Ring[], c: Pt) {
  const b = bbox(rings), pad = 0.0007; // ~70 m
  const box = `${b.s - pad},${b.w - pad},${b.n + pad},${b.e + pad}`;
  const q = `[out:json][timeout:15];(way["highway"](${box});way["waterway"~"river|stream|canal"](${box});way["natural"="water"](${box}););out geom;(node["power"="substation"](around:4828,${c[1]},${c[0]});way["power"="substation"](around:4828,${c[1]},${c[0]}););out center;`;
  const j = await getJSON(SOURCES.overpass, { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "Content-Type": "application/x-www-form-urlencoded" } }, 8000);
  return osmSummarize(rings, c, j?.elements || []);
}
export function osmSummarize(rings: Ring[], c: Pt, els: any[]) {
  const line = (e: any): Pt[] => (e.geometry || []).map((g: any) => [g.lon, g.lat] as Pt);
  const roads = els.filter((e) => e.type === "way" && e.tags?.highway && !NOT_ROADS.test(e.tags.highway));
  const isPaved = (e: any) => (PAVED_CLASSES.test(e.tags.highway) || (e.tags.highway === "service" && /paved|asphalt|concrete/.test(e.tags.surface || ""))) && !/unpaved|gravel|dirt|ground|sand|compacted|grass|fine_gravel/.test(e.tags.surface || "");
  const frontAll = frontageFeet(rings, roads.map(line));
  const frontPaved = frontageFeet(rings, roads.filter(isPaved).map(line));
  const frontBusy = frontageFeet(rings, roads.filter((e) => BUSY.test(e.tags.highway)).map(line));
  const waters = els.filter((e) => e.type === "way" && (e.tags?.waterway || e.tags?.natural === "water"));
  const water = waters.some((w) => line(w).some((p) => inAny(p, rings))) || frontageFeet(rings, waters.map(line), 10) > 0;
  const subs = els.filter((e) => e.tags?.power === "substation").map((e) => (e.type === "node" ? [e.lon, e.lat] : [e.center?.lon, e.center?.lat]) as Pt).filter((p) => p[0] != null);
  const subMi = subs.length ? Math.round((Math.min(...subs.map((p) => distM(c, p))) / 1609.34) * 10) / 10 : null;
  const access: Facts["access"] = frontAll < 20 ? "Landlocked" : frontPaved >= 20 ? "Paved road" : "Dirt road";
  return { access, frontage: frontAll, busyRoad: frontBusy >= 100, water, substationMi: subMi };
}

// ---------- put it together (two calls, so each fits inside the server's 10-second limit)
export type Shape = { rings: Ring[]; source: string; notes: string[] };
export type ParcelResult = { fields: Record<string, any>; shape: Shape | null; notes: string[] };
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
function simplify(r: Ring, max = 200): Ring { if (r.length <= max) return r; const step = r.length / max; const out = Array.from({ length: max }, (_, i) => r[Math.floor(i * step)]); out.push(r[r.length - 1]); return out; }
export async function parcelStep(p: Record<string, any>): Promise<ParcelResult> {
  const notes: string[] = [];
  let parcel: Awaited<ReturnType<typeof findParcel>> = null;
  try { parcel = await findParcel(p); } catch (e: any) { notes.push(`The state parcel map didn't answer (${/abort/i.test(e?.message || "") ? "too slow" : e?.message || "no answer"}); try again later.`); return { fields: {}, shape: null, notes }; }
  if (!parcel || !parcel.rings.length) {
    notes.push(["NC", "FL"].includes(String(p.State || "").toUpperCase()) ? "Couldn't find this parcel number on the state parcel map." : "Automatic lookups cover NC and FL parcels.");
    return { fields: {}, shape: null, notes };
  }
  const rings = parcel.rings.map((r) => simplify(r).map(([x, y]) => [r6(x), r6(y)] as Pt));
  const c = centroid(rings);
  const fields: Record<string, any> = { Latitude: r6(c[1]), Longitude: r6(c[0]) };
  if (!(Number(p.Acres) > 0) && parcel.acres) fields.Acres = Math.round(parcel.acres * 100) / 100;
  else if (parcel.acres && Number(p.Acres) > 0 && Math.abs(parcel.acres - Number(p.Acres)) / Number(p.Acres) > 0.1) notes.push(`State map shows ${parcel.acres} acres (your list says ${p.Acres}).`);
  if (parcel.building) notes.push(`County records show a building on this parcel${parcel.use ? ` (${parcel.use.toLowerCase()})` : ""}: check that it's vacant land.`);
  return { fields, shape: { rings, source: parcel.source, notes }, notes };
}
export type LookupResult = { fields: Record<string, any>; found: string[]; notes: string[] };
export async function landStep(shape: Shape): Promise<LookupResult> {
  const notes = [...(shape.notes || [])], found = [shape.source];
  const rings = shape.rings, c = centroid(rings);
  const fields: Record<string, any> = {};
  const pts = samplePoints(rings, 60), coverPts = samplePoints(rings, 9);
  const [fl, lc, os] = await Promise.allSettled([floodShare(rings, pts), landCover(coverPts), osmFacts(rings, c)]);
  let wet = 0;
  if (fl.status === "fulfilled") { found.push("FEMA flood map"); wet = fl.value.pct; fields["Flood Zone"] = fl.value.pct >= 25; } else notes.push(`Flood map: ${fl.reason?.message || "no answer"}`);
  if (lc.status === "fulfilled" && lc.value.classes.length) {
    const cv = coverFromClasses(lc.value.classes)!;
    found.push("USGS land cover");
    fields.Cover = cv.cover; fields["Canopy Cover %"] = cv.canopy; wet = Math.max(wet, cv.wetPct);
    if (cv.waterPct > 0) fields["Water Present"] = true;
  } else notes.push(`Land cover: ${lc.status === "rejected" ? lc.reason?.message || "no answer" : "no answer"}`);
  if (fl.status === "fulfilled" || (lc.status === "fulfilled" && lc.value.classes.length)) fields["Wet Ground %"] = wet;
  if (os.status === "fulfilled") {
    found.push("OpenStreetMap roads, water and power");
    const o = os.value;
    fields.Access = o.access; fields["Road Frontage (ft)"] = o.frontage; fields["Legal Road Access"] = o.access !== "Landlocked";
    fields["Busy Road"] = o.busyRoad; if (o.water) fields["Water Present"] = true;
    if (o.substationMi != null) fields["Substation Miles"] = o.substationMi;
    if (o.access === "Landlocked") notes.push("No road found along the boundary. It may have a recorded easement: check the deed.");
  } else notes.push(`Roads and power: ${os.reason?.message || "no answer"}`);
  return { fields, found, notes };
}
// Both steps in one go (used by tests and anything that isn't time-limited).
export async function lookupFacts(p: Record<string, any>): Promise<LookupResult> {
  const a = await parcelStep(p);
  if (!a.shape) return { fields: a.fields, found: [], notes: a.notes };
  const b = await landStep(a.shape);
  return { fields: { ...a.fields, ...b.fields }, found: b.found, notes: b.notes };
}

// Which facts the manager set by hand (auto lookups never overwrite them).
export const FACT_FIELDS = ["Access", "Road Frontage (ft)", "Sewer & Water", "Wet Ground %", "Cover", "Busy Road", "Water Present", "Substation Miles", "Flood Zone", "Canopy Cover %", "Legal Road Access", "Latitude", "Longitude"];
export function setByYou(src: unknown): string[] {
  const m = String(src || "").match(/^Set by you: (.*)$/m);
  return m ? m[1].split(",").map((s) => s.trim()).filter(Boolean) : [];
}
export function sourceText(auto: string | null, mine: string[]) {
  return [auto, mine.length ? `Set by you: ${[...new Set(mine)].join(", ")}` : null].filter(Boolean).join("\n");
}
