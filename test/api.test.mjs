// End-to-end tests of the API function with a fake Airtable and fake logins.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { makeSession } from "../lib/session.mts";
import { buildCallLog, addBusinessDays, todayET } from "../lib/policy.mts";

// Pin the clock to noon Eastern so calling-hours rules don't depend on when the tests run.
const NOON_ET = "2026-12-14T17:00:00Z";
process.env.NODE_ENV = "test"; process.env.TEST_NOW = NOON_ET;
process.env.AIRTABLE_TOKEN = "test-token";
process.env.AIRTABLE_BASE_ID = "appTEST";
process.env.MANAGER_EMAIL = "boss@example.com";
process.env.COMPANY_NAME = "Test Land Co";
process.env.CALLBACK_NUMBER = "(555) 000-0000";
process.env.TRACERFY_API_KEY = "tf-test";

const { default: handler } = await import("./.api.bundle.mjs");

// ---- fake Airtable
let db, writes;
function reset() {
  writes = [];
  db = {
    tbl95ljz29pzmCOYU: {
      recA: { "Parcel Label": "A", "APN / Parcel ID": "11-22-33", "Dial Status": "READY", Status: "Ready to contact", "Call Priority": 90, "Caller Summary": "10 acres in Polk County, FL",
        "Target Offer": 100000, "Est. Market Value": 200000, "CLT Score (0-100)": 88, "Exit Path": "Keep for CLT", Notes: "secret manager note",
        "Owner Phone": ["(555) 111-1111"], "Owner Name (lookup)": ["Jane Doe"], County: "Polk", Acres: 10, Owner: ["recO1"], "Call Attempts": 0 },
      recB: { "Parcel Label": "B", "Dial Status": "BLOCKED - DNC not clear", Status: "Ready to contact", "Call Priority": 50, Owner: ["recO2"] },
    },
    tblG2XwXNuby6fU8W: { recO1: { "Owner Name": "Jane Doe" }, recO2: { "Owner Name": "John Roe" } },
  };
}
let tracerfyCalls = [];
const tracerfyReplies = {
  "/v1/api/trace/parcel/lookup/": (b) => b.parcel_id === "MISS 1" ? { parcel_id: b.parcel_id, hit: false, credits_deducted: 0, persons: [] } : ({ parcel_id: b.parcel_id, hit: true, credits_deducted: 5, persons: [
    { full_name: "Jane Doe", property_owner: true, deceased: true, litigator: false,
      mailing_address: { street: "1 Elm St", city: "Tampa", state: "FL", zip: "33601" },
      phones: [ { number: "8135550100", type: "Landline", dnc: false, tcpa: false, rank: 1 },
                { number: "8135550111", type: "Mobile", dnc: false, tcpa: false, rank: 2 },
                { number: "8135550122", type: "Mobile", dnc: true, tcpa: false, rank: 3 } ],
      emails: [ { email: "jane@example.com", rank: 1 } ] },
    { full_name: "John Doe", property_owner: false, phones: [] } ] }),
  "/v1/api/trace/lookup/": (b) => {
    const one = (x) => x.address === "3316 Trenton St" && x.find_owner
      ? { hit: true, credits_deducted: 5, persons: [{ full_name: "William Young", property_owner: true, mailing_address: { street: "3316 Trenton St", city: "Florence", state: "SC", zip: "29501" },
          phones: [{ number: "8435550166", type: "Mobile", dnc: false, tcpa: false, rank: 1 }], emails: [] }] }
      : { hit: false, credits_deducted: 0, persons: [] };
    return Array.isArray(b) ? b.map(one) : one(b);
  },
  "/v2/api/dnc/lookup/": (b) => {
    const one = (x) => ({ phone: x.phone, hit: true, national_dnc: x.phone === "8135550111", state_dnc: false, litigator: false, is_clean: x.phone !== "8135550111", credits_deducted: 5 });
    return Array.isArray(b) ? b.map(one) : one(b);
  },
};
// ---- fake public map services (a 40-acre square near Lillington with a paved road along the south edge)
const SQ = { w: -78.8, s: 35.4, e: -78.8 + 0.00443, n: 35.4 + 0.003611 };
const SQ_RING = [[SQ.w, SQ.s], [SQ.e, SQ.s], [SQ.e, SQ.n], [SQ.w, SQ.n], [SQ.w, SQ.s]];
let mapCalls = [];
const mapReply = (u, init) => {
  const h = u.hostname; mapCalls.push(h);
  if (h === "services.nconemap.gov" && u.pathname.includes("NC1Map_Water_Sewer_2004")) // inside a water area, no sewer
    return u.pathname.includes("/MapServer/4/") ? { features: [{ attributes: { wasyname: "Harnett County Public Utilities" } }] } : { features: [] };
  if (h === "services.nconemap.gov") {
    const where = u.searchParams.get("where");
    if (where.includes("parno IN ('272000-19-1441'")) return { type: "FeatureCollection", features: [{ type: "Feature", properties: { parno: "272000-19-1441", gisacres: 31, improvval: 0 }, geometry: { type: "Polygon", coordinates: [[[SQ.w, SQ.s], [SQ.e, SQ.s], [SQ.e, SQ.n], [SQ.w, SQ.n], [SQ.w, SQ.s]]] } }] };
    if (where.includes("altparno LIKE '030507%0043%'")) return { type: "FeatureCollection", features: [{ type: "Feature", properties: { altparno: "030507 0043 07", gisacres: 0.62, improvval: 0 }, geometry: { type: "Polygon", coordinates: [[[SQ.w, SQ.s], [SQ.e, SQ.s], [SQ.e, SQ.n], [SQ.w, SQ.s]]] } }] };
    if (where.includes("gisacres>=")) return { features: [
      { attributes: { parno: "0500-00-0001.000", altparno: "050000    0001", ownname: "SMITH JOHN", mailadd: "1 MAIN ST", mcity: "ATLANTA", mstate: "GA", mzip: "30301", gisacres: 88.4, improvval: 0, struct: "N", saledatetx: "19950301", parusedesc: "AGRICULTURAL" } },
      { attributes: { parno: "0500-00-0002.000", altparno: "050000    0002", ownname: "JONES MARY HEIRS", mailadd: "2 OAK RD", mcity: "DUNN", mstate: "NC", mzip: "28334", gisacres: 41, improvval: 0 } },
      { attributes: { parno: "0500-00-0003.000", altparno: "050000    0003", ownname: "LOCAL OWNER", mailadd: "3 PINE", mcity: "LILLINGTON", mstate: "NC", mzip: "27546", gisacres: 60, improvval: 0 } },
      { attributes: { parno: "0500-00-0004.000", altparno: "050000    0004", ownname: "FAR AWAY LLC", mailadd: "4 ELM", mcity: "MIAMI", mstate: null, mzip: "33101", gisacres: 30, improvval: 0 } },
      { attributes: { parno: "0500-00-0005.000", altparno: "080654    0142", ownname: "ALREADY HAVE", mstate: "VA", mzip: "22201", gisacres: 53.5, improvval: 0 } },
      { attributes: { parno: "0500-00-0006.000", altparno: "050000    0006", ownname: "SMITH JOHN", mailadd: "1 MAIN ST", mcity: "ATLANTA", mstate: "GA", mzip: "30301", gisacres: 22, improvval: 0 } } ], exceededTransferLimit: false };
    if (where.includes("cntyname='Harnett' AND altparno LIKE '080654%0142%'")) return { type: "FeatureCollection", features: [
      { type: "Feature", properties: { parno: "0664-07-6780.000", altparno: "080654    0142 02", gisacres: 58 }, geometry: { type: "Polygon", coordinates: [SQ_RING] } },
      { type: "Feature", properties: { parno: "0664-07-6780.000", altparno: "080654    0142", gisacres: 53.5, improvval: 85000, parusedesc: " RURAL HOME SITE -  SINGLE FAMILY RESIDENTIAL" }, geometry: { type: "Polygon", coordinates: [SQ_RING] } }] };
    return where.includes("altparno LIKE '9%1%'") ? { type: "FeatureCollection", features: [{ type: "Feature", properties: { parno: "9-1", gisacres: 40.2, ownname: "PAT LEE", mailadd: "9 BAY ST", mcity: "TAMPA", mstate: "FL", mzip: "33602" }, geometry: { type: "Polygon", coordinates: [SQ_RING] } }] } : { type: "FeatureCollection", features: [] };
  }
  if (h === "www25.swfwmd.state.fl.us") return { features: [
    { attributes: { PARNO: "222601000000011000", WPARNO: "22-26-01-000000-011000", OWNNAME: "OHIO LAND LLC", MAILADD: "5 LAKE RD", MCITY: "DAYTON", MSTATE: "OH", MZIP: "45402", AREANO: 64.2, DORUSECODE: 99, SALE1_YEAR: 2001 } },
    { attributes: { PARNO: "222601000000021030", WPARNO: "22-26-01-000000-021030", OWNNAME: "LOCAL GROVE", MSTATE: "FL", MZIP: "33830", AREANO: 40, DORUSECODE: 66 } },
    { attributes: { PARNO: "222601000000023010", WPARNO: "22-26-01-000000-023010", OWNNAME: "BARN OWNER", MSTATE: "GA", MZIP: "30301", AREANO: 30, DORUSECODE: 60, NO_BULDNG: 2 } } ], exceededTransferLimit: false };
  if (h === "hazards.fema.gov") { // flood zone covers the north quarter
    const fs = SQ.n - (SQ.n - SQ.s) * 0.35;
    return { type: "FeatureCollection", features: [{ properties: { FLD_ZONE: "AE", SFHA_TF: "T" }, geometry: { type: "Polygon", coordinates: [[[SQ.w - 1e-3, fs], [SQ.e + 1e-3, fs], [SQ.e + 1e-3, SQ.n + 1e-3], [SQ.w - 1e-3, SQ.n + 1e-3], [SQ.w - 1e-3, fs]]] } }, { properties: { FLD_ZONE: "X", SFHA_TF: "F" }, geometry: null }] };
  }
  if (h === "www.mrlc.gov") return { features: [{ properties: { PALETTE_INDEX: 42 } }] };
  if (h === "geo.fas.usda.gov") return { results: [] };
  if (h === "tigerweb.geo.census.gov") { // a local road along the south edge, a walkway along the north
    if (!u.pathname.includes("/MapServer/8/")) return { features: [] };
    return { features: [
      { attributes: { MTFCC: "S1400" }, geometry: { paths: [[[SQ.w - 0.001, SQ.s - 0.00008], [SQ.e + 0.001, SQ.s - 0.00008]]] } },
      { attributes: { MTFCC: "S1710" }, geometry: { paths: [[[SQ.w, SQ.n + 0.00005], [SQ.e, SQ.n + 0.00005]]] } } ] };
  }
  if (h === "hydro.nationalmap.gov") return u.pathname.includes("/MapServer/6/") ? { features: [{ attributes: { ftype: 460 }, geometry: { paths: [[[SQ.w + 0.001, SQ.s - 0.001], [SQ.w + 0.001, SQ.n + 0.001]]] } }] } : { features: [] };
  if (h === "services.arcgis.com" && u.pathname.includes("Protection_Mechanism_Category")) {
    const g = new URLSearchParams(init.body || "");
    assert.equal(g.get("distance"), "150"); assert.ok(JSON.parse(g.get("geometry")).rings.length);
    return { features: [{ attributes: { Unit_Nm: "Raven Rock State Park", Loc_Ds: "State Park" } }] };
  }
  if (h === "services2.arcgis.com" && u.pathname.includes("USA_Structures")) { // one shed inside the parcel, one neighbor's house outside
    const inside = [[SQ.w + 0.001, SQ.s + 0.001], [SQ.w + 0.0012, SQ.s + 0.001], [SQ.w + 0.0012, SQ.s + 0.0012], [SQ.w + 0.001, SQ.s + 0.0012], [SQ.w + 0.001, SQ.s + 0.001]];
    const outside = inside.map(([x, y]) => [x - 0.01, y]);
    return { features: [{ attributes: { OBJECTID: 1 }, geometry: { rings: [inside] } }, { attributes: { OBJECTID: 2 }, geometry: { rings: [outside] } }] };
  }
  if (h === "maps.floridahealth.gov") return { features: [{ attributes: { WW: "KnownSeptic", DW: "KnownWell" } }, { attributes: { WW: "LikelySewer", DW: "KnownPublic" } }] };
  if (h === "overpass.private.coffee") return { elements: [
    { type: "way", tags: { power: "minor_line" } },
    { type: "way", tags: { highway: "tertiary", surface: "asphalt" }, geometry: [{ lat: SQ.s - 0.00008, lon: SQ.w - 0.001 }, { lat: SQ.s - 0.00008, lon: SQ.e + 0.001 }] },
    { type: "node", tags: { power: "substation" }, lat: 35.4 + 0.0145, lon: -78.8 } ] };
  return null;
};
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const m = mapReply(u, init);
  if (m) return new Response(JSON.stringify(m), { status: 200 });
  if (u.hostname === "tracerfy.com") {
    assert.equal(init.headers.Authorization, "Bearer tf-test");
    const b = JSON.parse(init.body);
    tracerfyCalls.push({ path: u.pathname, body: b });
    return new Response(JSON.stringify(tracerfyReplies[u.pathname](b)), { status: 200 });
  }
  assert.equal(init.headers.Authorization, "Bearer test-token");
  const [, , , table, id] = u.pathname.split("/");
  const tbl = db[table] || {};
  const method = init.method || "GET";
  const ok = (b) => new Response(JSON.stringify(b), { status: 200 });
  if (method === "GET" && id) return ok({ id, fields: tbl[id] });
  if (method === "GET") {
    const formula = u.searchParams.get("filterByFormula") || "";
    let recs = Object.entries(tbl).map(([rid, f]) => ({ id: rid, fields: { ...f } }));
    if (formula === "{Dial Status}='READY'") recs = recs.filter((r) => r.fields["Dial Status"] === "READY");
    if (formula === "OR({Dial Status}='READY',{Dial Status}='Wait - outside 8am-8pm ET')") recs = recs.filter((r) => ["READY", "Wait - outside 8am-8pm ET"].includes(r.fields["Dial Status"]));
    const ids = [...formula.matchAll(/RECORD_ID\(\)='(rec\w+)'/g)].map((m) => m[1]);
    if (ids.length) recs = recs.filter((r) => ids.includes(r.id));
    const wanted = u.searchParams.getAll("fields[]");
    if (wanted.length) recs = recs.map((r) => ({ id: r.id, fields: Object.fromEntries(Object.entries(r.fields).filter(([k]) => wanted.includes(k))) }));
    return ok({ records: recs });
  }
  if (method === "DELETE") { for (const d of u.searchParams.getAll("records[]")) delete tbl[d]; return ok({ records: [] }); }
  const body = JSON.parse(init.body);
  writes.push({ table, method, body });
  if (method === "PATCH") for (const r of body.records) Object.assign(tbl[r.id], r.fields);
  let n = 0;
  return ok({ records: body.records.map((r) => {
    const id = r.id || (`recNEW${Object.keys(tbl).length + (++n)}` + "00000000000000").slice(0, 17);
    if (method === "POST") { tbl[id] = { ...r.fields }; db[table] = tbl; }
    return { id, fields: method === "PATCH" ? { ...tbl[r.id] } : r.fields }; // Airtable returns the whole record
  }) });
};

// Log in as a team member: an active Team row plus a signed session cookie.
const TEAM = "tblxMlUGPvbiKhDNw";
let cookie = null;
function setUser(u) {
  if (!u) { cookie = null; return; }
  const id = ("recTEAM" + String(u.id).replace(/\W/g, "") + "0000000000").slice(0, 17);
  const role = u.roles?.includes("manager") ? "manager" : "caller";
  db[TEAM] = db[TEAM] || {};
  db[TEAM][id] = { Name: u.name || u.email, Role: role, Active: true, "Code ID": "TEST" };
  cookie = `ld_session=${makeSession({ uid: id, role, name: u.name || u.email, cid: "TEST" })}`;
  return id;
}
const call = (path, opts = {}) => handler(new Request(`https://app.test/api/${path}`, {
  method: opts.method || "GET",
  headers: { "Content-Type": "application/json", origin: "https://app.test", ...(cookie ? { cookie } : {}) },
  body: opts.body ? JSON.stringify(opts.body) : undefined,
}), {});

beforeEach(reset);

// Land checked for buildings (the footprint map answered, nothing found), as the background lookup leaves it.
function markChecked() { for (const r of Object.values(db.tbl95ljz29pzmCOYU)) if (!r["Facts Source"]) r["Facts Source"] = "Auto 2026-12-30: NC OneMap parcels, USA Structures."; }

test("not logged in: queue is refused", async () => {
  setUser(null);
  const r = await call("queue");
  assert.equal(r.status, 401);
});

test("caller sees only READY leads and no prices, scores or notes", async () => {
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  const r = await call("queue");
  assert.equal(r.status, 200);
  const { records } = await r.json();
  assert.equal(records.length, 1);
  assert.equal(records[0].id, "recA");
  const keys = Object.keys(records[0].fields);
  for (const banned of ["Target Offer", "Est. Market Value", "CLT Score (0-100)", "Exit Path", "Notes", "Call Priority", "Owner"]) {
    assert.ok(!keys.includes(banned), `caller must not receive ${banned}`);
  }
  assert.ok(keys.includes("Owner Phone"));
});

test("caller cannot open manager endpoints", async () => {
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  for (const p of ["parcels", "parcels/recA", "owners", "buyers", "users", "sources"]) {
    const r = await call(p);
    assert.equal(r.status, 403, p);
  }
  const r = await call("parcels/recA", { method: "PATCH", body: { "Target Offer": 1 } });
  assert.equal(r.status, 403);
});

test("caller cannot log a call on a blocked lead", async () => {
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  const r = await call("call/recB", { method: "POST", body: { outcome: "No answer / voicemail" } });
  assert.equal(r.status, 409);
  assert.equal(writes.length, 0);
});

test("logging a call updates attempts, status and owner", async () => {
  setUser({ id: "u1", email: "caller@example.com", name: "Ana", roles: ["caller"] });
  const r = await call("call/recA", { method: "POST", body: { outcome: "Interested - send to manager", notes: "Wants a number" } });
  assert.equal(r.status, 200);
  const p = db.tbl95ljz29pzmCOYU.recA;
  assert.equal(p["Call Attempts"], 1);
  assert.equal(p["Last Call Outcome"], "Interested - send to manager");
  assert.equal(p.Status, "Contacted");
  assert.match(p["Caller Notes"], /Ana - Interested - send to manager: Wants a number/);
  assert.equal(db.tblG2XwXNuby6fU8W.recO1["Contact Status"], "Interested");
});

test("do-not-call request opts the owner out", async () => {
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  await call("call/recA", { method: "POST", body: { outcome: "Asked not to be called" } });
  assert.equal(db.tblG2XwXNuby6fU8W.recO1["Opted Out"], true);
  assert.equal(db.tblG2XwXNuby6fU8W.recO1["Contact Status"], "Do not contact");
});

test("caller cannot write extra fields through the call log", async () => {
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  await call("call/recA", { method: "POST", body: { outcome: "Not interested", "Target Offer": 1, Status: "Acquired for CLT" } });
  const fields = writes.find((w) => w.table === "tbl95ljz29pzmCOYU").body.records[0].fields;
  assert.deepEqual(Object.keys(fields).sort(), ["Call Attempts", "Caller Notes", "Last Call Date", "Last Call Outcome", "Next Call Date", "Status"].sort());
  assert.equal(fields.Status, "Contacted");
});

test("turning someone off or giving a new code ends their session; forged cookies fail", async () => {
  const id = setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  assert.equal((await call("parcels")).status, 200);
  const me = await (await call("me")).json();
  assert.equal(me.role, "manager");
  assert.equal(me.company, "Test Land Co");
  db[TEAM][id].Active = false;
  assert.equal((await call("parcels")).status, 401);
  db[TEAM][id].Active = true; db[TEAM][id]["Code ID"] = "NEW1";
  assert.equal((await call("parcels")).status, 401);
  db[TEAM][id]["Code ID"] = "TEST";
  const [data, sig] = cookie.split("=")[1].split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(data, "base64url")), exp: 9999999999 })).toString("base64url");
  cookie = `ld_session=${forged}.${sig}`;
  assert.equal((await (await call("me")).json()).user, null);
  assert.equal((await call("parcels")).status, 401);
});

test("manager edits are limited to editable fields", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  await call("parcels/recA", { method: "PATCH", body: { "Target Offer": 120000, "Dial Status": "READY", "CLT Score (0-100)": 100 } });
  const fields = writes[0].body.records[0].fields;
  assert.deepEqual(Object.keys(fields), ["Target Offer", "Price Source"]); // a hand-set price is marked so recalculating never overwrites it
});

test("cross-site writes are refused", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  const r = await handler(new Request("https://app.test/api/parcels/recA", {
    method: "PATCH", headers: { "Content-Type": "application/json", origin: "https://evil.test" }, body: "{}" }), {});
  assert.equal(r.status, 403);
});

test("call log rules", () => {
  const now = new Date("2026-12-10T15:00:00Z"); // Thu, 10am ET
  assert.equal(todayET(now), "2026-12-10");
  assert.equal(addBusinessDays("2026-12-10", 2), "2026-12-14"); // Thu -> Mon
  const f = buildCallLog({ "Call Attempts": 2 }, { outcome: "No answer / voicemail" }, now);
  assert.equal(f["Next Call Date"], "2026-12-14");
  assert.equal(f["Call Attempts"], 3);
  assert.throws(() => buildCallLog({}, { outcome: "Call back later" }, now), /callback date/);
  assert.throws(() => buildCallLog({}, { outcome: "made up" }, now), /outcome/);
  assert.throws(() => buildCallLog({}, { outcome: "Call back later", nextDate: "2026-12-01" }, now), /past/);
});

// ---------- bulk import ----------
import { parseCSV, autoMap, buildRows } from "../src/importer.js";
import { cleanRow, phone, signals, ownerType, num, state } from "../lib/importlead.mts";

test("CSV parser handles quotes, commas and Windows line endings", () => {
  const csv = '﻿Owner Name,Situs Address,County,APN,Acres,Phone 1,Lead Type\r\n"Smith, John","12 Oak Rd, Smithfield",Johnston County,11-22-33,"12.5",919-555-0101,Probate; Absentee\r\n,,,,,,\r\n';
  const { headers, rows } = parseCSV(csv);
  assert.deepEqual(headers, ["Owner Name", "Situs Address", "County", "APN", "Acres", "Phone 1", "Lead Type"]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0][0], "Smith, John");
  assert.deepEqual(autoMap(headers), ["owner", "address", "county", "apn", "acres", "phone", "signals"]);
});

test("values are cleaned on the server", () => {
  assert.equal(phone("1-919-555-0101"), "(919) 555-0101");
  assert.equal(phone("555-0101"), "");
  assert.deepEqual(signals("Probate; Absentee, lis pendens, nonsense"), ["Probate / heirs", "Absentee owner", "Pre-foreclosure"]);
  assert.equal(ownerType("", "OAK HOLDINGS LLC"), "LLC / company");
  assert.equal(ownerType("", "ESTATE OF MARY JONES"), "Heirs / estate");
  assert.equal(num("$1,250,000"), 1250000);
  assert.equal(num("12.5 ac"), 12.5);
  assert.equal(state("Florida"), "FL");
  const r = cleanRow({ parcel: { County: "polk county", State: "fl", "APN / Parcel ID": "9", Acres: "40" }, owner: { "Owner Name": "Ann Lee", Phone: "8135550199", Phone2: "8135550100" } },
    { status: "Ready to contact", phoneSource: "Paid skip trace", today: "2026-12-12", fileName: "list.csv" });
  assert.equal(r.parcel.County, "Polk");
  assert.equal(r.parcel.Status, "Ready to contact");
  assert.equal(r.owner["DNC Status"], "Not checked");
  assert.match(r.owner["Motivation Notes"], /555-0100/);
  assert.equal(typeof cleanRow({ parcel: {}, owner: { "Owner Name": "x" } }, { status: "", phoneSource: "", today: "", fileName: "" }), "string");
});

test("caller cannot import", async () => {
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  const r = await call("import", { method: "POST", body: { rows: [{ line: 2, parcel: { County: "Polk" } }] } });
  assert.equal(r.status, 403);
});

test("manager import creates owners and parcels, skips duplicates, never clears DNC", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  const { headers, rows } = parseCSV([
    "Owner,County,State,APN,Acres,Phone,DNC Status",
    "Jane Doe,Polk,FL,11-22-33,5,8135550111,Clear",        // duplicate of recA (same county + APN)
    "Bob Ray,Pasco,FL,77-1,20,8135550122,Clear",
    "Bob Ray,Pasco,FL,77-2,15,8135550122,Clear",           // same owner, second parcel
    "Bob Ray,Pasco,FL,77-1,20,8135550122,Clear",           // duplicate inside the file
    ",,,,,,",
    "No Place,,,,,8135550133,",                            // no county/APN/address
  ].join("\n"));
  const payload = buildRows(rows, autoMap(headers));
  const r = await call("import", { method: "POST", body: { rows: payload, status: "Ready to contact", fileName: "test.csv" } });
  assert.equal(r.status, 200);
  const out = await r.json();
  assert.equal(out.created, 2);
  assert.equal(out.owners, 1);
  assert.equal(out.skipped.length, 3);
  const owners = Object.values(db.tblG2XwXNuby6fU8W).filter((o) => o["Owner Name"] === "Bob Ray");
  assert.equal(owners.length, 1);
  assert.equal(owners[0]["DNC Status"], "Not checked");
  const newParcels = Object.values(db.tbl95ljz29pzmCOYU).filter((p) => p.County === "Pasco");
  assert.equal(newParcels.length, 2);
  assert.ok(newParcels.every((p) => p.Owner?.length === 1 && p.Status === "Ready to contact"));
});

test("import refuses oversized batches", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  const r = await call("import", { method: "POST", body: { rows: Array.from({ length: 101 }, () => ({ parcel: { County: "X" } })) } });
  assert.equal(r.status, 400);
});

// ---------- skip-trace agent ----------
import { splitAddress, splitName, buildQuery, buildQueries, isOrg, pickPerson, decide } from "../lib/skiptrace.mts";

test("skip-trace helpers", () => {
  assert.deepEqual(splitAddress("12 Oak Rd, Smithfield, NC 27577"), { address: "12 Oak Rd", city: "Smithfield", state: "NC", zip: "27577" });
  assert.equal(splitAddress("12 Oak Rd"), null);
  assert.deepEqual(splitName("SMITH, JOHN A"), { first_name: "JOHN", last_name: "SMITH" });
  assert.equal(splitName("OAK HOLDINGS LLC"), null);
  assert.equal(buildQuery({ "APN / Parcel ID": "9", County: "Polk", State: "FL" }, {}).kind, "parcel");
  assert.equal(buildQuery({}, { "Owner Name": "Ann Lee", "Mailing Address": "1 Elm St, Tampa, FL 33601" }).find_owner, false);
  assert.equal(buildQuery({ County: "Polk" }, {}), null);
  const pk = pickPerson({ hit: true, persons: [{ property_owner: true, phones: [{ number: "8135550100", type: "Landline", rank: 1 }, { number: "8135550111", type: "Mobile", rank: 2 }] }] });
  assert.equal(pk.phones[0].number, "(813) 555-0111"); // mobile first
  assert.equal(decide(pk, new Map()).status, "DNC flagged"); // unchecked numbers are never treated as clean
  assert.equal(decide(null, new Map()).status, "No match");
  const lit = pickPerson({ hit: true, persons: [{ litigator: true, phones: [{ number: "8135550100" }] }] });
  assert.equal(decide(lit, new Map()).dnc, "Litigator flag");
});

test("caller cannot skip trace or approve", async () => {
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  assert.equal((await call("skiptrace", { method: "POST", body: { parcelIds: ["recAAAAAAAAAAAAAA"] } })).status, 403);
  assert.equal((await call("skiptrace/approve", { method: "POST" })).status, 403);
});

test("skip trace picks a clean number, blocks nothing it shouldn't, never clears DNC", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  tracerfyCalls = [];
  db.tbl95ljz29pzmCOYU.recA.State = "FL";
  db.tbl95ljz29pzmCOYU.recA.Owner = ["recO1AAAAAAAAAAAA"];
  db.tblG2XwXNuby6fU8W.recO1AAAAAAAAAAAA = { "Owner Name": "Jane Doe", "DNC Status": "Not checked" };
  db.tbl95ljz29pzmCOYU.recA_id_fix = undefined;
  // our fake ids need the rec + 14 chars shape
  db.tbl95ljz29pzmCOYU.recAAAAAAAAAAAAAA = db.tbl95ljz29pzmCOYU.recA;
  const r = await call("skiptrace", { method: "POST", body: { parcelIds: ["recAAAAAAAAAAAAAA"] } });
  assert.equal(r.status, 200);
  const out = await r.json();
  assert.equal(out.results[0].status, "Clean - needs approval");
  const o = db.tblG2XwXNuby6fU8W.recO1AAAAAAAAAAAA;
  // mobile 0111 is on the national list, so the landline 0100 is chosen
  assert.equal(o.Phone, "(813) 555-0100");
  assert.equal(o["DNC Status"], "Not checked");
  assert.equal(o["Skip Trace Status"], "Clean - needs approval");
  assert.match(o["Other Phones"], /555-0122 \(Mobile, DNC\)/);
  assert.equal(o.Email, "jane@example.com");
  assert.match(o["Motivation Notes"], /deceased/);
  assert.ok(db.tbl95ljz29pzmCOYU.recAAAAAAAAAAAAAA["Lead Signals"].includes("Probate / heirs"));
  // only unflagged numbers were DNC-checked (2 of them), the flagged one was not paid for
  const dnc = tracerfyCalls.filter((c) => c.path === "/v2/api/dnc/lookup/").flatMap((c) => (Array.isArray(c.body) ? c.body : [c.body]).map((x) => x.phone));
  assert.deepEqual(dnc.sort(), ["8135550100", "8135550111"]);
  assert.equal(out.credits, 15);
  const log = Object.values(db.tblWhQs6qC0bMcsUI);
  assert.equal(log[0]["Credits Used"], 15);
});

test("skip trace goes deeper when the parcel search finds no one: a church's mailing address", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  tracerfyCalls = [];
  db.tblWhQs6qC0bMcsUI = {};
  db.tbl95ljz29pzmCOYU.recCHURCHAAAAAAAA = { "Parcel Label": "Church land", "APN / Parcel ID": "MISS 1", County: "Harnett", State: "NC", Status: "New lead", Owner: ["recOCHURCHAAAAAAA"], "Facts Source": "Auto 2026-12-30: NC OneMap parcels, USA Structures." };
  db.tblG2XwXNuby6fU8W.recOCHURCHAAAAAAA = { "Owner Name": "NEW CHRIST CHURCH OF DELIVERENCE AND VICTORY", "Owner Type": "LLC / company", "Mailing Address": "3316 Trenton St, Florence SC 29501-7340", "DNC Status": "Not checked" };
  const r = await call("skiptrace", { method: "POST", body: { parcelIds: ["recCHURCHAAAAAAAA"] } });
  assert.equal(r.status, 200);
  const out = await r.json();
  assert.equal(out.results[0].status, "Clean - needs approval");
  const o = db.tblG2XwXNuby6fU8W.recOCHURCHAAAAAAA;
  assert.equal(o.Phone, "(843) 555-0166");
  assert.equal(o["DNC Status"], "Not checked"); // still waits for the manager
  assert.match(o["Motivation Notes"], /William Young by searching the owner of 3316 Trenton St, Florence/);
  // the owner of the mailing address first (never a name search for a church); it found someone,
  // so the parcel search never ran
  const paths = tracerfyCalls.map((c) => c.path);
  assert.deepEqual(paths, ["/v1/api/trace/lookup/", "/v2/api/dnc/lookup/"]);
  assert.equal(tracerfyCalls[0].body.find_owner, true);
  assert.equal(tracerfyCalls[0].body.zip, "29501");
  assert.equal(out.credits, 10);
});

test("search ladder, organisation owners and addresses", async () => {
  // a person with a mailing address: name search misses, owner-of-address misses, then the parcel
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  tracerfyCalls = [];
  db.tbl95ljz29pzmCOYU.recPERSONAAAAAAAA = { "Parcel Label": "P", "APN / Parcel ID": "77", County: "Harnett", State: "NC", Status: "New lead", Owner: ["recOPERSONAAAAAAA"], "Facts Source": "Auto 2026-12-30: NC OneMap parcels, USA Structures." };
  db.tblG2XwXNuby6fU8W.recOPERSONAAAAAAA = { "Owner Name": "SMITH JOHN", "Mailing Address": "1 Main St, Dunn, NC 28334", "DNC Status": "Not checked" };
  const rr = await (await call("skiptrace", { method: "POST", body: { parcelIds: ["recPERSONAAAAAAAA"] } })).json();
  assert.deepEqual(tracerfyCalls.filter((c) => !c.path.includes("dnc")).map((c) => c.path === "/v1/api/trace/parcel/lookup/" ? "parcel" : c.body.find_owner ? "owner-of-address" : "by-name"), ["by-name", "owner-of-address", "parcel"]);
  assert.equal(rr.results[0].status, "Clean - needs approval");
  assert.equal(isOrg("NEW CHRIST CHURCH OF DELIVERENCE AND VICTORY"), true);
  assert.equal(isOrg("SMITH JOHN"), false);
  assert.equal(isOrg("Jane Doe", "LLC / company"), true);
  assert.deepEqual(splitAddress("3316 Trenton St, Florence SC 29501-7340"), { address: "3316 Trenton St", city: "Florence", state: "SC", zip: "29501" });
  const q = buildQueries({ "APN / Parcel ID": "1 2", County: "Harnett", State: "NC", "Location / Address": "60.00 ACS, Cotton" }, { "Owner Name": "SMITH JOHN", "Mailing Address": "1 Main St, Dunn, NC 28334" });
  assert.deepEqual(q.map((x) => x.kind === "parcel" ? "parcel" : x.find_owner ? "owner-of-address" : "by-name"), ["by-name", "owner-of-address", "parcel"]);
  const pk = pickPerson({ hit: true, persons: [
    { full_name: "A", property_owner: false, phones: [{ number: "9195550001", dnc: true }] },
    { full_name: "B", property_owner: false, phones: [{ number: "9195550002", dnc: false }, { number: "9195550003", dnc: false }] }] });
  assert.equal(pk.person.full_name, "B"); // most callable numbers wins when no one is listed as owner
});

test("monthly credit limit stops a run before spending", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  process.env.SKIPTRACE_MONTHLY_CREDITS = "20";
  db.tblWhQs6qC0bMcsUI = { recL: { Date: "2026-12-01", "Credits Used": 10 } };
  tracerfyCalls = [];
  const r = await call("skiptrace", { method: "POST", body: { parcelIds: ["recAAAAAAAAAAAAAA"] } });
  assert.equal(r.status, 402);
  assert.equal(tracerfyCalls.length, 0);
  delete process.env.SKIPTRACE_MONTHLY_CREDITS;
});

// ---------- mail & texts ----------
import { mailDue, textDue, textBody, twilioSignatureOK, textHoursOK } from "../lib/outreach.mts";
import { createHmac } from "node:crypto";

const activeLead = { Status: "Ready to contact", County: "Polk", Acres: 12 };
const mailOwner = { "Owner Name": "Ann Lee", "Mailing Address": "1 Elm St, Tampa, FL 33601" };

test("mail sequence timing and stop rules", () => {
  assert.equal(mailDue(mailOwner, activeLead, "2026-12-12").kind, "letter");
  assert.equal(mailDue({ ...mailOwner, "Mail Step": 1, "Last Mail Date": "2026-12-01" }, activeLead, "2026-12-12"), null); // 11 days < 21
  assert.equal(mailDue({ ...mailOwner, "Mail Step": 1, "Last Mail Date": "2026-11-20" }, activeLead, "2026-12-12").kind, "postcard");
  assert.equal(mailDue({ ...mailOwner, "Mail Step": 3, "Last Mail Date": "2026-01-01" }, activeLead, "2026-12-12"), null);
  // Do Not Call / opted out of calls: mail is still allowed. No Mail stops it.
  assert.equal(mailDue({ ...mailOwner, "Opted Out": true, "Contact Status": "Do not contact", "DNC Status": "On national DNC" }, { ...activeLead, "Last Call Outcome": "Asked not to be called" }, "2026-12-12").kind, "letter");
  assert.equal(mailDue({ ...mailOwner, "No Mail": true }, activeLead, "2026-12-12"), null);
  assert.equal(mailDue(mailOwner, { ...activeLead, "Last Call Outcome": "Not interested" }, "2026-12-12"), null);
  assert.equal(mailDue(mailOwner, { ...activeLead, Status: "Negotiating" }, "2026-12-12"), null);
  assert.equal(mailDue({ ...mailOwner, "Mailing Address": "somewhere" }, activeLead, "2026-12-12"), null);
});

test("text rules: cleared, mailed first, max 2, stop on reply", async () => {
  const ok = { ...mailOwner, Phone: "(813) 555-0100", "DNC Status": "Clear", "Mail Step": 1, "Last Mail Date": "2026-12-01" };
  assert.equal(textDue(ok, activeLead, "2026-12-12").number, 1);
  assert.equal(textDue({ ...ok, "DNC Status": "Not checked" }, activeLead, "2026-12-12"), null);
  assert.equal(textDue({ ...ok, "Mail Step": 0 }, activeLead, "2026-12-12"), null);
  assert.equal(textDue({ ...ok, "Last Mail Date": "2026-12-10" }, activeLead, "2026-12-12"), null); // mail too recent
  assert.equal(textDue({ ...ok, "Texts Sent": 1, "Last Text Date": "2026-12-08" }, activeLead, "2026-12-12"), null);
  assert.equal(textDue({ ...ok, "Texts Sent": 1, "Last Text Date": "2026-12-01" }, activeLead, "2026-12-12").number, 2);
  assert.equal(textDue({ ...ok, "Texts Sent": 2 }, activeLead, "2026-12-12"), null);
  assert.equal(textDue({ ...ok, "Last Text Reply": "who is this" }, activeLead, "2026-12-12"), null);
  assert.equal(textDue({ ...ok, "Opted Out": true }, activeLead, "2026-12-12"), null);
  const body = textBody(1, ok, activeLead, "Moon");
  assert.match(body, /^Hi Ann, this is Moon with Test Land Co\. We buy land in Polk County/);
  assert.match(body, /Reply STOP to opt out\.$/);
  const { greetName } = await import("../lib/outreach.mts");
  assert.equal(greetName("BOOTH, JOHN E"), "John");
  assert.equal(greetName("BOOTH JOHN E"), "there"); // tax-roll order: never "Hi Booth"
  assert.equal(greetName("Ann Lee"), "Ann");
  assert.equal(greetName("SWANN GWENDOLYN HEIRS"), "there");
  assert.equal(greetName("BOOTH, JOHN E FARMS LLC"), "there");
});

test("texting hours are 11am-8pm Eastern", () => {
  assert.equal(textHoursOK(new Date("2026-12-12T15:59:00Z")), false); // 10:59 ET
  assert.equal(textHoursOK(new Date("2026-12-12T16:00:00Z")), true);  // 11:00 ET
  assert.equal(textHoursOK(new Date("2026-12-13T00:59:00Z")), true);  // 19:59 ET
  assert.equal(textHoursOK(new Date("2026-12-13T01:00:00Z")), false); // 20:00 ET
});

test("twilio signature check", () => {
  const params = { Body: "STOP", From: "+18135550100" };
  const url = "https://x.test/hooks/sms";
  const sig = createHmac("sha1", "tok").update(url + "BodySTOPFrom+18135550100").digest("base64");
  assert.equal(twilioSignatureOK("tok", sig, url, params), true);
  assert.equal(twilioSignatureOK("tok", sig, url, { ...params, Body: "hi" }), false);
  assert.equal(twilioSignatureOK("tok", "", url, params), false);
});

test("texting endpoint is off by default and caller-proof", async () => {
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  assert.equal((await call("texts/send/recO1AAAAAAAAAAAA", { method: "POST", body: {} })).status, 403);
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  const r = await call("texts/send/recO1AAAAAAAAAAAA", { method: "POST", body: {} });
  assert.equal(r.status, 403);
  assert.match((await r.json()).error, /switched off/);
});

test("texting endpoint refuses an owner who isn't cleared", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  process.env.TEXTING_ENABLED = "true";
  process.env.NODE_ENV = "test"; process.env.TEST_NOW = "2026-12-12T17:00:00Z";
  db.tblG2XwXNuby6fU8W.recO1AAAAAAAAAAAA = { ...mailOwner, Phone: "(813) 555-0100", "DNC Status": "Not checked", "Mail Step": 1, "Last Mail Date": "2026-12-01" };
  db.tbl95ljz29pzmCOYU.recPPPPPPPPPPPPPP = { ...activeLead, Owner: ["recO1AAAAAAAAAAAA"] };
  const r = await call("texts/send/recO1AAAAAAAAAAAA", { method: "POST", body: { parcelId: "recPPPPPPPPPPPPPP" } });
  assert.equal(r.status, 409);
  delete process.env.TEXTING_ENABLED; process.env.TEST_NOW = NOON_ET;
});

test("STOP reply opts the owner out of calls and texts", async () => {
  process.env.TWILIO_AUTH_TOKEN = "tok";
  process.env.SMS_WEBHOOK_URL = "https://app.test/hooks/sms";
  const { default: inbound } = await import("./.sms.bundle.mjs");
  db.tblG2XwXNuby6fU8W = { recO1AAAAAAAAAAAA: { "Owner Name": "Ann Lee", Phone: "(813) 555-0100", "DNC Status": "Clear" } };
  const params = { Body: "Stop", From: "+18135550100" };
  const sig = createHmac("sha1", "tok").update("https://app.test/hooks/smsBodyStopFrom+18135550100").digest("base64");
  const bad = await inbound(new Request("https://app.test/hooks/sms", { method: "POST", headers: { "x-twilio-signature": "nope" }, body: new URLSearchParams(params) }));
  assert.equal(bad.status, 403);
  assert.equal(db.tblG2XwXNuby6fU8W.recO1AAAAAAAAAAAA["Opted Out"], undefined);
  const r = await inbound(new Request("https://app.test/hooks/sms", { method: "POST", headers: { "x-twilio-signature": sig }, body: new URLSearchParams(params) }));
  assert.equal(r.status, 200);
  assert.equal(db.tblG2XwXNuby6fU8W.recO1AAAAAAAAAAAA["Opted Out"], true);
  assert.equal(db.tblG2XwXNuby6fU8W.recO1AAAAAAAAAAAA["Contact Status"], "Do not contact");
});

// ---------- access-code login ----------
const loginWith = async (code, ip = "10.0.0.1") => {
  const r = await handler(new Request("https://app.test/api/login", { method: "POST", headers: { "Content-Type": "application/json", origin: "https://app.test", "x-nf-client-connection-ip": ip }, body: JSON.stringify({ code }) }), { ip });
  const set = r.headers.get("set-cookie") || "";
  return { status: r.status, cookie: set.split(";")[0], set };
};

test("setup code logs in as manager only while SETUP_CODE is set", async () => {
  setUser(null);
  delete process.env.SETUP_CODE;
  assert.equal((await loginWith("moonland-reset-2026")).status, 401);
  process.env.SETUP_CODE = "moonland-reset-2026";
  const ok = await loginWith("MOONLAND RESET 2026"); // case and dashes don't matter
  assert.equal(ok.status, 200);
  assert.match(ok.set, /HttpOnly/); assert.match(ok.set, /Secure/); assert.match(ok.set, /SameSite=Strict/);
  cookie = ok.cookie;
  assert.equal((await (await call("me")).json()).role, "manager");
  process.env.SETUP_CODE = "a-different-code-now";
  assert.equal((await (await call("me")).json()).user, null); // changing the code ends that session
  delete process.env.SETUP_CODE;
});

test("manager makes a code, the person logs in with it, a new code replaces it, turn off blocks it", async () => {
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  assert.equal((await call("users", { method: "POST", body: { name: "Ana" } })).status, 403);
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  const made = await (await call("users", { method: "POST", body: { name: "Ana", role: "caller" } })).json();
  assert.match(made.code, /^[a-z]+-[a-z]+-[1-9][0-9]$/); // like bear-river-42
  const row = Object.entries(db[TEAM]).find(([, f]) => f.Name === "Ana");
  assert.ok(!JSON.stringify(row[1]).includes(made.code.replace(/-/g, ""))); // only a hash is stored
  assert.equal((await loginWith("wrong-words-11")).status, 401);
  const ana = await loginWith(made.code.toUpperCase().replace(/-/g, " ")); // case and spaces don't matter
  assert.equal(ana.status, 200);
  cookie = ana.cookie;
  const me = await (await call("me")).json();
  assert.deepEqual([me.user.name, me.role], ["Ana", "caller"]);
  assert.equal((await call("parcels")).status, 403);
  // new code: old one stops working, old session ends
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  const fresh = await (await call(`users/${row[0]}/code`, { method: "POST" })).json();
  assert.equal((await loginWith(made.code)).status, 401);
  cookie = ana.cookie;
  assert.equal((await (await call("me")).json()).user, null);
  assert.equal((await loginWith(fresh.code)).status, 200);
  // turned off: can't log in
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  await call(`users/${row[0]}/active`, { method: "POST", body: { active: false } });
  assert.equal((await loginWith(fresh.code)).status, 401);
  // can't lock yourself out
  const bossId = Object.entries(db[TEAM]).find(([, f]) => f.Name === "boss@example.com")[0];
  assert.equal((await call(`users/${bossId}/active`, { method: "POST", body: { active: false } })).status, 409);
});

// ---------- full workflow: one lead from upload to call, mail and text ----------
// Mirrors the Airtable "Dial Status" formula (field fldNgm7mJGl1mjYin), which Airtable computes itself.
function dialStatus(p, o, hourET) {
  if (!["Ready to contact", "Contacted"].includes(p.Status)) return "Not in calling stage";
  if (!o.Phone) return "No phone";
  if (o["Opted Out"]) return "BLOCKED - opted out";
  const dnc = o["DNC Status"] || "";
  if (!dnc || /Not checked|DNC|Litigator/.test(dnc)) return "BLOCKED - DNC not clear";
  if (["Asked not to be called", "Wrong number", "Not interested", "Interested - send to manager"].includes(p["Last Call Outcome"])) return `Done - ${p["Last Call Outcome"]}`;
  if ((p["Call Attempts"] || 0) >= 6) return "Max attempts reached";
  if (hourET < 8 || hourET >= 20) return "Wait - outside 8am-8pm ET";
  return "READY";
}

test("workflow: upload → skip trace → approve → call → mail → text, with every gate holding", async () => {
  const P = "tbl95ljz29pzmCOYU", O = "tblG2XwXNuby6fU8W";
  db = { [P]: {}, [O]: {}, tblWhQs6qC0bMcsUI: {}, tblEKarT8JFwGYO5G: {} };
  const boss = { id: "u2", email: "boss@example.com", roles: ["manager"] };
  const caller = { id: "u1", email: "ana@example.com", name: "Ana", roles: ["caller"] };
  // Airtable fills these lookups and the formula itself; the fake does it here.
  const refresh = (hour) => { for (const p of Object.values(db[P])) {
    const o = db[O][p.Owner?.[0]] || {};
    p["Dial Status"] = dialStatus(p, o, hour);
    p["Owner Phone"] = o.Phone ? [o.Phone] : []; p["Owner Name (lookup)"] = [o["Owner Name"]];
  } };

  // 1. Manager uploads a list: one owner, no phone.
  setUser(boss);
  const { headers, rows } = parseCSV("Owner,Mailing Address,County,State,APN,Acres\nANN LEE,\"1 Elm St, Tampa, FL 33601\",Polk,FL,25-26-36-000000-013010,12");
  let r = await call("import", { method: "POST", body: { rows: buildRows(rows, autoMap(headers)), status: "Ready to contact", fileName: "list.csv" } });
  assert.equal(r.status, 200);
  const [pid] = Object.keys(db[P]); const [oid] = Object.keys(db[O]);
  // Airtable ids are rec + 14 characters; the fake makes shorter ones, so rename them.
  const PID = "recPARCEL00000001", OID = "recOWNER000000001";
  db[P][PID] = { ...db[P][pid], Owner: [OID] }; delete db[P][pid];
  db[O][OID] = db[O][oid]; delete db[O][oid];
  assert.equal(db[O][OID]["DNC Status"], "Not checked");

  // 2. Not callable yet: no phone.
  refresh(12);
  assert.equal(db[P][PID]["Dial Status"], "No phone");
  setUser(caller);
  assert.equal((await (await call("queue")).json()).records.length, 0);

  // 3. Skip trace finds a number; still blocked until the manager approves.
  setUser(boss);
  r = await call("skiptrace/candidates");
  assert.deepEqual(await r.json(), { parcelIds: [], held: 0, checking: 1 }); // not checked for buildings yet
  markChecked();
  r = await call("skiptrace/candidates");
  assert.deepEqual((await r.json()).parcelIds, [PID]);
  r = await call("skiptrace", { method: "POST", body: { parcelIds: [PID] } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).results[0].status, "Clean - needs approval");
  assert.equal(db[O][OID].Phone, "(813) 555-0100");
  refresh(12);
  assert.equal(db[P][PID]["Dial Status"], "BLOCKED - DNC not clear");

  // 4. Manager approves; the lead reaches the caller's queue (but not at 9pm Eastern).
  db[P][PID].Status = "New lead"; // fresh leads start here; approving moves them on
  r = await call("skiptrace/approve", { method: "POST" });
  assert.deepEqual(await r.json(), { approved: 1, moved: 1 });
  assert.equal(db[O][OID]["DNC Status"], "Clear");
  assert.equal(db[P][PID].Status, "Ready to contact");
  refresh(20);
  assert.equal(db[P][PID]["Dial Status"], "Wait - outside 8am-8pm ET");
  refresh(12);
  setUser(caller);
  const q = await (await call("queue")).json();
  assert.equal(q.records.length, 1);
  assert.equal(q.records[0].fields["Owner Phone"][0], "(813) 555-0100");
  assert.ok(!("Target Offer" in q.records[0].fields));

  // 5. Caller logs a no-answer, then an interested owner; the lead leaves the queue.
  r = await call(`call/${PID}`, { method: "POST", body: { outcome: "No answer / voicemail" } });
  assert.equal(r.status, 200);
  refresh(12);
  assert.equal(db[P][PID]["Dial Status"], "READY");
  r = await call(`call/${PID}`, { method: "POST", body: { outcome: "Interested - send to manager", notes: "Call back with a number" } });
  assert.equal(r.status, 200);
  refresh(12);
  assert.equal(db[P][PID]["Dial Status"], "Done - Interested - send to manager");
  assert.equal(db[P][PID]["Call Attempts"], 2);
  assert.equal(db[O][OID]["Contact Status"], "Interested");
});

test("workflow: mail goes out (even to opted-out owners), No Mail stops it, texts wait and skip opted-out owners", async () => {
  const P = "tbl95ljz29pzmCOYU", O = "tblG2XwXNuby6fU8W";
  const PID = "recPARCEL00000001", OID = "recOWNER000000001", OID2 = "recOWNER000000002", PID2 = "recPARCEL00000002";
  db = {
    [P]: { [PID]: { ...activeLead, Owner: [OID], "Parcel Label": "Polk 12 ac" }, [PID2]: { ...activeLead, Owner: [OID2] }, recPARCEL00000003: { ...activeLead, Owner: ["recOWNER000000003"] } },
    [O]: { [OID]: { ...mailOwner, Phone: "(813) 555-0100", "DNC Status": "Clear" },
           [OID2]: { ...mailOwner, "Owner Name": "Opted Out Owner", Phone: "(813) 555-0199", "DNC Status": "Clear", "Opted Out": true },
           recOWNER000000003: { ...mailOwner, "Owner Name": "No Mail Owner", "No Mail": true } },
    tblEKarT8JFwGYO5G: {},
  };
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === "api.lob.com") { sent.push({ via: "lob", body: JSON.parse(init.body) }); return new Response(JSON.stringify({ id: "ltr_1" }), { status: 200 }); }
    if (u.hostname === "api.twilio.com") { sent.push({ via: "twilio", body: Object.fromEntries(new URLSearchParams(init.body)) }); return new Response(JSON.stringify({ sid: "SM1" }), { status: 201 }); }
    return realFetch(url, init);
  };
  Object.assign(process.env, { NODE_ENV: "test", LOB_API_KEY: "test_x", MAIL_FROM_ADDRESS: "9 Main St, Tampa, FL 33602",
    TEXTING_ENABLED: "true", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "tok", TWILIO_MESSAGING_SERVICE_SID: "MG1" });
  try {
    setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
    process.env.TEST_NOW = "2026-12-14T17:00:00Z"; // noon Eastern
    let r = await call("mail/run", { method: "POST" });
    const m = await r.json();
    assert.equal(m.sent.length, 2, JSON.stringify(m));
    assert.deepEqual(sent.filter((s) => s.via === "lob").map((s) => s.body.to.name).sort(), ["Ann Lee", "Opted Out Owner"]);
    assert.equal(db[O][OID]["Mail Step"], 1);
    assert.equal(db[O][OID2]["Mail Step"], 1); // opted out of calls, still mailed
    assert.equal(db[O].recOWNER000000003["Mail Step"], undefined); // No Mail

    // Same day: too soon to text.
    r = await call(`texts/send/${OID}`, { method: "POST", body: { parcelId: PID } });
    assert.equal(r.status, 409);

    // A week later at noon: text 1 goes out, with STOP wording.
    process.env.TEST_NOW = "2026-12-21T17:00:00Z";
    r = await call(`texts/send/${OID}`, { method: "POST", body: { parcelId: PID } });
    assert.equal(r.status, 200, await r.clone().text());
    const t = sent.find((s) => s.via === "twilio");
    assert.equal(t.body.To, "+18135550100");
    assert.match(t.body.Body, /Reply STOP to opt out/);
    assert.equal(db[O][OID]["Texts Sent"], 1);

    // 9pm Eastern: refused. Opted-out owner: refused.
    process.env.TEST_NOW = "2026-12-29T02:00:00Z";
    assert.equal((await call(`texts/send/${OID}`, { method: "POST", body: { parcelId: PID } })).status, 409);
    process.env.TEST_NOW = "2026-12-21T17:00:00Z";
    assert.equal((await call(`texts/send/${OID2}`, { method: "POST", body: { parcelId: PID2 } })).status, 409);
    assert.equal(sent.filter((s) => s.via === "twilio").length, 1);
  } finally {
    globalThis.fetch = realFetch;
    for (const k of ["LOB_API_KEY", "MAIL_FROM_ADDRESS", "TEXTING_ENABLED", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_MESSAGING_SERVICE_SID"]) delete process.env[k];
    process.env.TEST_NOW = NOON_ET;
  }
});

test("Tracerfy out of credits gives a clear message and changes nothing", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => new URL(url).hostname === "tracerfy.com" ? new Response("{}", { status: 402 }) : realFetch(url, init);
  db.tbl95ljz29pzmCOYU.recAAAAAAAAAAAAAA = { ...db.tbl95ljz29pzmCOYU.recA, State: "FL", Owner: ["recO1AAAAAAAAAAAA"] };
  db.tblG2XwXNuby6fU8W.recO1AAAAAAAAAAAA = { "Owner Name": "Jane Doe" };
  try {
    const r = await call("skiptrace", { method: "POST", body: { parcelIds: ["recAAAAAAAAAAAAAA"] } });
    assert.equal(r.status, 402);
    assert.match((await r.json()).error, /enough credits/);
    assert.equal(db.tblG2XwXNuby6fU8W.recO1AAAAAAAAAAAA["Skip Trace Status"], undefined);
  } finally { globalThis.fetch = realFetch; }
});

test("upload with phones: only a Do Not Call check runs, flagged numbers are blocked, clean ones wait for approval", async () => {
  const P = "tbl95ljz29pzmCOYU", O = "tblG2XwXNuby6fU8W";
  db = { [P]: {}, [O]: {}, tblWhQs6qC0bMcsUI: {} };
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  const { headers, rows } = parseCSV("Owner,County,State,APN,Acres,Phone\nAnn Lee,Polk,FL,1-1,10,8135550100\nBo Ray,Polk,FL,1-2,20,8135550111");
  const imp = await (await call("import", { method: "POST", body: { rows: buildRows(rows, autoMap(headers)), status: "New lead" } })).json();
  assert.equal(imp.parcelIds.length, 2);
  // the fake numbers owners/parcels with short ids; the import response carries the ids the browser uses
  tracerfyCalls = [];
  markChecked();
  const r = await call("skiptrace", { method: "POST", body: { parcelIds: imp.parcelIds } });
  assert.equal(r.status, 200, await r.clone().text());
  const out = await r.json();
  assert.equal(tracerfyCalls.filter((c) => c.path.includes("/trace/")).length, 0); // no full lookups
  const byPhone = Object.fromEntries(out.results.map((x) => [x.phone, x.status]));
  assert.equal(byPhone["(813) 555-0100"], "Clean - needs approval");
  assert.equal(byPhone["(813) 555-0111"], "DNC flagged");
  const owners = Object.values(db[O]);
  assert.equal(owners.find((o) => o["Owner Name"] === "Bo Ray")["DNC Status"], "On DNC list");
  assert.equal(owners.find((o) => o["Owner Name"] === "Ann Lee")["DNC Status"], "Not checked"); // still needs your tap
  // second run doesn't pay again
  tracerfyCalls = [];
  markChecked();
  await call("skiptrace", { method: "POST", body: { parcelIds: imp.parcelIds } });
  assert.equal(tracerfyCalls.length, 0); // Ann waits for approval, Bo is already flagged
});

test("shared team code with a chosen phrase: asks for a first name, notes show that name", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  assert.equal((await call("users", { method: "POST", body: { name: "All callers", role: "caller", shared: true, code: "short" } })).status, 400);
  const r = await call("users", { method: "POST", body: { name: "All callers", role: "caller", shared: true, code: "Forest Path Team" } });
  assert.equal(r.status, 200);
  assert.equal((await call("users", { method: "POST", body: { name: "Dupe", code: "forest-path-team" } })).status, 409);
  const first = await loginWith("forest path team", "10.2.2.2");
  assert.equal(first.status, 200);
  assert.equal(first.cookie, ""); // no login yet: needs a name
  const ok = await loginWith2("FORESTPATHTEAM", "Maria", "10.2.2.2");
  assert.equal(ok.status, 200);
  cookie = ok.cookie;
  const me = await (await call("me")).json();
  assert.deepEqual([me.user.name, me.role], ["Maria", "caller"]);
  // manager changes the shared code: everyone on it is logged out
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  const row = Object.entries(db[TEAM]).find(([, f]) => f.Name === "All callers")[0];
  assert.equal((await call(`users/${row}/code`, { method: "POST", body: { code: "river-stone-team" } })).status, 200);
  cookie = ok.cookie;
  assert.equal((await (await call("me")).json()).user, null);
});
const loginWith2 = async (code, name, ip) => {
  const r = await handler(new Request("https://app.test/api/login", { method: "POST", headers: { "Content-Type": "application/json", origin: "https://app.test", "x-nf-client-connection-ip": ip }, body: JSON.stringify({ code, name }) }), { ip });
  return { status: r.status, cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
};

test("wrong codes are limited: 5 per device per 15 minutes; the setup code still works when everyone is paused", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  const made = await (await call("users", { method: "POST", body: { name: "Lee", role: "caller" } })).json();
  for (let i = 0; i < 5; i++) assert.equal((await loginWith(`nope-nope-${10 + i}`, "10.9.9.9")).status, 401);
  const r = await loginWith(made.code, "10.9.9.9"); // even the right code waits
  assert.equal(r.status, 429);
  assert.equal((await loginWith(made.code, "10.8.8.8")).status, 200); // another device is fine
  // 30 wrong tries across all devices in an hour pause everyone but the setup code
  for (let i = 0; i < 30; i++) await loginWith(`nope-nope-${10 + (i % 80)}`, `10.1.${i}.1`);
  assert.equal((await loginWith(made.code, "10.7.7.7")).status, 429);
  process.env.SETUP_CODE = "moonland-reset-2026";
  assert.equal((await loginWith("moonland-reset-2026", "10.7.7.7")).status, 200);
  delete process.env.SETUP_CODE;
});

// ---------- pricing ----------
import { pickRate, estimate } from "../lib/pricing.mts";
const RATES = [
  { County: "Harnett", State: "NC", "Min Acres": 0, "Max Acres": 20, "Price per Acre": 9000 },
  { County: "Harnett", State: "NC", "Min Acres": 20, "Max Acres": 100, "Price per Acre": 5000 },
  { County: "", State: "NC", "Min Acres": 0, "Max Acres": null, "Price per Acre": 3000 },
];
test("pricing: picks the county and size rate, falls back to statewide, none outside", () => {
  assert.equal(pickRate(RATES, "Harnett County", "NC", 60)["Price per Acre"], 5000);
  assert.equal(pickRate(RATES, "harnett", "nc", 10)["Price per Acre"], 9000);
  assert.equal(pickRate(RATES, "Harnett", "NC", 226)["Price per Acre"], 3000); // no Harnett band covers 226 ac: statewide
  assert.equal(pickRate(RATES, "Johnston", "NC", 40)["Price per Acre"], 3000);
  assert.equal(pickRate(RATES, "Polk", "FL", 40), null);
});
test("pricing: market value, offer percentage, and the buyer cap", () => {
  const p = { County: "Harnett", State: "NC", Acres: 60 };
  const e = estimate(p, RATES, { offerPct: 40, fee: 0 }, []);
  // 60 ac sits between the 0–20 (anchor 10 ac, $9,000) and 20–100 (anchor 44.7 ac, $5,000) rates -> clamps to $5,000 past 44.7 ac
  assert.equal(e["Est. Market Value"], 300000);
  assert.equal(e["Target Offer"], 120000);
  assert.match(e["Price Source"], /Estimate: about \$5,000\/acre \(Harnett County, 20–100 acres rate\) · offer 40%/);
  // smooth between ranges: value always rises with size, no cliff at the 20-acre edge
  const v = (ac) => estimate({ County: "Harnett", State: "NC", Acres: ac }, RATES, { offerPct: 40, fee: 0 }, [])["Est. Market Value"];
  assert.ok(v(19.5) < v(20.5) && v(20.5) < v(30) && v(30) < v(60));
  const buyer = { fields: { "Buyer Name": "B", Active: true, "Target States / Counties": "Harnett", "Min Acres": 20, "Max Acres": 400, "Max Price per Acre": 2000 } };
  const capped = estimate(p, RATES, { offerPct: 40, fee: 20000 }, [buyer]);
  assert.equal(capped["Target Offer"], 100000); // 60 ac x $2,000 - $20,000 fee
  assert.match(capped["Price Source"], /capped by your best buyer/);
  assert.equal(estimate({ County: "Harnett", State: "NC" }, RATES, { offerPct: 40, fee: 0 }, []), null); // no acres
  assert.equal(estimate(p, RATES, { offerPct: 0, fee: 0 }, [])["Target Offer"], undefined); // no offer % set yet
  assert.equal(estimate(p, RATES, { offerPct: 50, fee: 0 }, [], 400000)["Target Offer"], 200000); // value from the file wins
});
test("pricing API: settings, rates, upload prices new leads, manual prices are never overwritten", async () => {
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  assert.equal((await call("pricing")).status, 403);
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  db.tblwJnKjqJ3CaD4x9 = {}; db.tbl1HQtDkJiLXLLzW = {}; db.tbllhqenJ3Flre8mE = {};
  assert.equal((await call("pricing/rates", { method: "POST", body: { County: "Harnett County", State: "nc", "Min Acres": 20, "Max Acres": 100, "Price per Acre": 5000 } })).status, 200);
  assert.equal((await call("pricing/rates", { method: "POST", body: { County: "Harnett", "Price per Acre": 0 } })).status, 400);
  assert.equal((await call("pricing/settings", { method: "POST", body: { offerPct: 40, fee: 15000 } })).status, 200);
  const pr = await (await call("pricing")).json();
  assert.deepEqual(pr.settings, { offerPct: 40, fee: 15000, feeMin: 1000 }); // no smallest fee given: a deal that keeps $1,000 is still worth doing
  assert.equal((await call("pricing/settings", { method: "POST", body: { offerPct: 40, fee: 15000, feeMin: 20000 } })).status, 400);
  assert.equal((await call("pricing/settings", { method: "POST", body: { offerPct: 40, fee: 15000, feeMin: 10000 } })).status, 200);
  assert.equal((await (await call("pricing")).json()).settings.feeMin, 10000);
  assert.equal((await call("pricing/settings", { method: "POST", body: { offerPct: 40, fee: 15000, feeMin: 15000 } })).status, 200);
  assert.equal(pr.rates[0].County, "Harnett"); assert.equal(pr.rates[0].State, "NC");
  // upload: priced automatically
  const { headers, rows } = parseCSV("Owner,County,State,APN,Acres\nAnn Lee,Harnett,NC,9-1,60\nBo Ray,Polk,FL,9-2,10");
  const imp = await (await call("import", { method: "POST", body: { rows: buildRows(rows, autoMap(headers)) } })).json();
  assert.equal(imp.priced, 1);
  const ann = Object.values(db.tbl95ljz29pzmCOYU).find((p) => p["APN / Parcel ID"] === "9-1");
  assert.equal(ann["Est. Market Value"], 300000); assert.equal(ann["Target Offer"], 120000);
  // you set a price by hand; recalculate leaves it alone
  const annId = Object.entries(db.tbl95ljz29pzmCOYU).find(([, p]) => p === ann)[0];
  const ANN = "recANN0000000001A"; db.tbl95ljz29pzmCOYU[ANN] = ann; delete db.tbl95ljz29pzmCOYU[annId];
  await call(`parcels/${ANN}`, { method: "PATCH", body: { "Target Offer": 99000 } });
  assert.equal(db.tbl95ljz29pzmCOYU[ANN]["Price Source"], "Set by you");
  await call("pricing/settings", { method: "POST", body: { offerPct: 50, fee: 0 } });
  const rc = await (await call("pricing/recalc", { method: "POST" })).json();
  assert.equal(db.tbl95ljz29pzmCOYU[ANN]["Target Offer"], 99000);
  assert.ok(rc.setByYou >= 1 && rc.noRate >= 1);
  // a caller never receives prices
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  const q = await (await call("queue")).json();
  for (const r of q.records) assert.ok(!("Target Offer" in r.fields) && !("Est. Market Value" in r.fields));
});

// ---------- buyer types and land facts ----------
import { valueBuyers, bestBuyer, DEFAULT_CONFIG } from "../lib/valuation.mts";
import { osmSummarize, roadSummarize, frontageFeet, samplePoints, coverFromClasses, apnVariants, flCountyNo } from "../lib/landfacts.mts";
const HR = [
  { County: "Harnett", State: "NC", "Min Acres": 0, "Max Acres": 1, "Price per Acre": 50000 },
  { County: "Harnett", State: "NC", "Min Acres": 1, "Max Acres": 5, "Price per Acre": 25000 },
  { County: "Harnett", State: "NC", "Min Acres": 5, "Max Acres": 20, "Price per Acre": 15000 },
  { County: "Harnett", State: "NC", "Min Acres": 20, "Max Acres": 50, "Price per Acre": 9500 },
  { County: "Harnett", State: "NC", "Min Acres": 50, "Max Acres": 100, "Price per Acre": 7500 },
  { County: "Harnett", State: "NC", "Min Acres": 100, "Max Acres": null, "Price per Acre": 5000 },
];
const lead = { County: "Harnett", State: "NC", Acres: 40 };
const lookup = async (pid) => { const a = await (await call(`facts/${pid}`, { method: "POST" })).json(); return a.next === "land" ? (await call(`facts/${pid}?step=land`, { method: "POST" })).json() : a; };
const by = (vals, k) => vals.find((v) => v.key === k);
test("buyer types: a 40-acre tract on a paved road is a subdivider deal", () => {
  const v = valueBuyers(lead, { access: "Paved road", frontage: 600, cover: "Mixed", wetPct: 0 }, HR, DEFAULT_CONFIG);
  const s = by(v, "splitter");
  assert.ok(s.fits); assert.match(s.why, /3 lots of about 13.3 ac/);
  assert.ok(s.value > 300000 && s.value < 420000, String(s.value));
  assert.equal(bestBuyer(v).key, "splitter");
  assert.equal(by(v, "builder").fits, false); // no sewer
  assert.ok(by(v, "timber").value < s.value && by(v, "hunting").value < s.value);
});
test("buyer types: the same land landlocked is a timber or hunting sale, worth far less", () => {
  const v = valueBuyers(lead, { access: "Landlocked", cover: "Mature timber" }, HR, DEFAULT_CONFIG);
  assert.equal(by(v, "splitter").fits, false);
  const b = bestBuyer(v);
  assert.ok(["hunting", "timber", "neighbor"].includes(b.key), b.key);
  assert.ok(b.value < 250000, String(b.value));
});
test("buyer types: sewer unlocks the homebuilder; cleared land near a substation unlocks solar", () => {
  const sewer = valueBuyers(lead, { access: "Paved road", frontage: 800, utilities: "Public sewer" }, HR, DEFAULT_CONFIG);
  const b = by(sewer, "builder"); assert.ok(b.fits && b.value > 800000, String(b.value)); // 90 lots x $9,900
  const solar = valueBuyers(lead, { access: "Dirt road", cover: "Cleared", substationMi: 1.2, wetPct: 5 }, HR, DEFAULT_CONFIG);
  assert.ok(by(solar, "solar").fits); assert.ok(by(solar, "farmer").fits);
  const far = valueBuyers(lead, { cover: "Cleared", substationMi: 4 }, HR, DEFAULT_CONFIG);
  assert.equal(by(far, "solar").fits, false);
});
test("buyer types: tiny lots go to neighbors and flippers; frontage limits the split", () => {
  const v = valueBuyers({ County: "Pasco", State: "FL", Acres: 0.08 }, { access: "Paved road" }, [{ County: "Pasco", State: "FL", "Min Acres": 0, "Max Acres": 1, "Price per Acre": 100000 }], DEFAULT_CONFIG);
  assert.equal(bestBuyer(v).key, "neighbor"); assert.ok(by(v, "flipper").fits);
  const narrow = valueBuyers(lead, { access: "Paved road", frontage: 150 }, HR, DEFAULT_CONFIG);
  assert.equal(by(narrow, "splitter").fits, false); assert.match(by(narrow, "splitter").why, /150 ft/);
});
test("land facts: frontage, access, busy road, substation and cover from map data", () => {
  const ring = [[0, 0], [0.004, 0], [0.004, 0.004], [0, 0.004], [0, 0]].map(([x, y]) => [-78.8 + x, 35.4 + y]);
  const road = [[-78.801, 35.39995], [-78.795, 35.39995]];
  const ft = frontageFeet([ring], [road]);
  assert.ok(ft > 1150 && ft < 1400, String(ft)); // ~363 m side = ~1,190 ft, plus a little at the corners
  // Census road types: a 4WD trail is dirt; a local road is probably paved (a guess) unless OpenStreetMap says otherwise.
  const trail = roadSummarize([ring], [{ mtfcc: "S1500", line: road }]);
  assert.equal(trail.access, "Dirt road"); assert.equal(trail.busyRoad, false); assert.equal(trail.guessed, true);
  const local = roadSummarize([ring], [{ mtfcc: "S1400", line: road }]);
  assert.equal(local.access, "Paved road"); assert.equal(local.guessed, true);
  const gravel = roadSummarize([ring], [{ mtfcc: "S1400", line: road }], { paved: [], unpaved: [road] });
  assert.equal(gravel.access, "Dirt road"); assert.equal(gravel.guessed, false);
  assert.equal(roadSummarize([ring], [{ mtfcc: "S1200", line: road }]).busyRoad, true);
  assert.equal(roadSummarize([ring], [{ mtfcc: "S1820", line: road }]).access, "Landlocked"); // a bike path isn't access
  const none = roadSummarize([ring], []);
  assert.equal(none.access, "Landlocked"); assert.equal(none.frontage, 0);
  const o = osmSummarize([-78.798, 35.402], [{ type: "node", tags: { power: "substation" }, lat: 35.4165, lon: -78.798 }]);
  assert.ok(o.substationMi > 0.9 && o.substationMi < 1.1);
  assert.ok(samplePoints([ring], 9).length >= 9);
  assert.equal(coverFromClasses([42, 42, 41, 43, 42, 42, 90, 42, 41]).cover, "Mature timber");
  assert.equal(coverFromClasses([82, 82, 81, 71, 82, 82, 82, 81, 42]).cover, "Cleared");
  assert.equal(coverFromClasses([90, 95, 90, 95, 42]).wetPct, 80);
  assert.deepEqual(apnVariants("0663-29-5137.000").slice(0, 3), ["0663-29-5137.000", "0663295137000", "0663-29-5137"]);
  assert.equal(flCountyNo("Pasco"), 61); assert.equal(flCountyNo("Polk County"), 63);
});
test("land facts API: looks up a parcel, keeps your edits, and reprices from the best buyer", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  db.tblwJnKjqJ3CaD4x9 = Object.fromEntries(HR.map((r, i) => [`recRATE000000000${i}`, r]));
  db.tbl1HQtDkJiLXLLzW = { recSET00000000001: { Name: "Offer %", Value: 50 }, recSET00000000002: { Name: "Assignment fee", Value: 15000 } };
  db.tbllhqenJ3Flre8mE = {};
  const PID = "recFACTS000000001";
  db.tbl95ljz29pzmCOYU[PID] = { "APN / Parcel ID": "9-1", County: "Harnett", State: "NC", Acres: 40, Status: "New lead" };
  const cand = await (await call("facts/candidates")).json();
  assert.ok(cand.parcelIds.includes(PID));
  mapCalls = [];
  const r = await lookup(PID);
  const f = db.tbl95ljz29pzmCOYU[PID];
  assert.ok(["services.nconemap.gov", "hazards.fema.gov", "www.mrlc.gov", "tigerweb.geo.census.gov", "hydro.nationalmap.gov", "overpass.private.coffee"].every((h) => mapCalls.includes(h)), mapCalls.join(","));
  assert.equal(f.Access, "Paved road"); assert.ok(f["Road Frontage (ft)"] > 1100, String(f["Road Frontage (ft)"]));
  assert.equal(f.Cover, "Mature timber"); assert.ok(f["Wet Ground %"] >= 25 && f["Wet Ground %"] <= 42, String(f["Wet Ground %"]));
  assert.equal(f["Flood Zone"], true); assert.ok(f["Substation Miles"] > 0.8 && f["Substation Miles"] < 1.0, String(f["Substation Miles"]));
  assert.ok(Math.abs(f.Latitude - 35.4018) < 0.001);
  assert.match(f["Facts Source"], /^Auto \d{4}-\d\d-\d\d: NC OneMap parcels, FEMA flood map, USGS land cover, Census roads, USGS streams, USA Structures \(300\+ sq ft\), NC water and sewer map \(2004\), USGS protected areas, OpenStreetMap power/);
  assert.equal(f["Buildings on Map"], 1); assert.match(f["Facts Source"], /building map shows a building on this parcel/);
  assert.equal(f["Sewer & Water"], "Public water only"); assert.equal(f["Utilities Nearby"], true);
  assert.match(f["Facts Source"], /Inside the Harnett County Public Utilities water service area \(no public sewer\) on the state's 2004 map/);
  assert.match(f["Facts Source"], /Power lines run within about 150 m\./);
  assert.equal(f["Forest Type"], "Native conifer"); assert.equal(f["Adjacent to Protected Land"], true);
  assert.match(f["Facts Source"], /Next to protected land: Raven Rock State Park\./);
  assert.equal(f["Water Present"], true); assert.equal(f["Busy Road"], false);
  assert.deepEqual(f["Lead Signals"], ["Out-of-state owner"]); assert.match(f["Facts Source"], /out of state \(9 BAY ST, TAMPA, FL 33602\)/);
  assert.ok(!mapCalls.includes("overpass-api.de"));
  assert.ok(f["Best Buyer"]); assert.ok(f["Max Offer"] > 0 && f["Max Offer"] <= f["Best Buyer Price"]);
  assert.ok(f["Target Offer"] <= f["Max Offer"]);
  assert.ok(r.found.length === 9, JSON.stringify(r));
  // you correct a fact: it's remembered and the next lookup leaves it alone
  await call(`parcels/${PID}`, { method: "PATCH", body: { Access: "Landlocked" } });
  assert.match(db.tbl95ljz29pzmCOYU[PID]["Facts Source"], /Set by you: Access/);
  assert.notEqual(db.tbl95ljz29pzmCOYU[PID]["Best Buyer"], "Subdivider");
  await lookup(PID);
  assert.equal(db.tbl95ljz29pzmCOYU[PID].Access, "Landlocked");
  assert.match(db.tbl95ljz29pzmCOYU[PID]["Facts Source"], /Set by you: Access/);
  assert.ok(!(await (await call("facts/candidates")).json()).parcelIds.includes(PID));
  // Already looked up: a second automatic lookup is skipped; "Look up again" (force) still runs.
  assert.equal((await (await call(`facts/${PID}`, { method: "POST" })).json()).skipped, true);
  assert.equal((await (await call(`facts/${PID}?force=1`, { method: "POST" })).json()).skipped, undefined);
  // Harnett-style number: matched loosely, closest acreage wins, buildings and acreage gaps flagged
  const P3 = "recFACTS000000003";
  db.tbl95ljz29pzmCOYU[P3] = { "APN / Parcel ID": "080654 0142", County: "Harnett", State: "NC", Acres: 60, Status: "New lead" };
  const r3 = await lookup(P3);
  assert.ok(r3.found.includes("NC OneMap parcels"), JSON.stringify(r3));
  assert.match(r3.notes.join(" "), /53.5 acres \(your list says 60\)/);
  assert.match(r3.notes.join(" "), /building on this parcel \(rural home site/);
  assert.match(db.tbl95ljz29pzmCOYU[P3]["Facts Source"], /check that it's vacant land/);
  // a parcel number the state map doesn't know
  const P2 = "recFACTS000000002";
  db.tbl95ljz29pzmCOYU[P2] = { "APN / Parcel ID": "nope", County: "Harnett", State: "NC", Acres: 20, Status: "New lead" };
  const r2 = await lookup(P2);
  assert.match(r2.notes.join(" "), /Couldn't find this parcel/);
  // buyer model settings save and callers can't reach any of it
  assert.equal((await call("pricing/model", { method: "POST", body: { roomForError: 15 } })).status, 200);
  assert.equal((await (await call("pricing")).json()).model.roomForError, 15);
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  assert.equal((await call(`facts/${PID}`, { method: "POST" })).status, 403);
  const q = await (await call("queue")).json();
  for (const rec of q.records) assert.ok(!("Best Buyer" in rec.fields) && !("Max Offer" in rec.fields));
});

import { ownerSignals, pickLeads } from "../lib/statescan.mts";
test("state records scan: spots out-of-state and heir owners on vacant land", () => {
  assert.equal(ownerSignals({ mstate: "GA", mzip: "30301" }).outOfState, true);
  assert.equal(ownerSignals({ mstate: null, mzip: "33101" }).outOfState, true); // Franklin leaves the state blank: go by ZIP
  assert.equal(ownerSignals({ mstate: null, mzip: "27549" }).outOfState, false);
  assert.equal(ownerSignals({ ownname: "BROWN EST OF" }).heirs, true);
  assert.equal(ownerSignals({ saledatetx: "19000101" }).longHeld, false); // placeholder date
  assert.equal(ownerSignals({ saledatetx: "19940217" }, 2026).longHeld, true);
  const seen = new Set();
  const rows = [
    { altparno: "1 2", ownname: "A", mstate: "VA", gisacres: 50, improvval: 0 },
    { altparno: "1 3", ownname: "B", mstate: "VA", gisacres: 40, improvval: 12000 }, // has a building
    { altparno: "1 4", ownname: "C", mstate: "NC", mzip: "27546", gisacres: 30, improvval: 0 }, // local owner
    { altparno: "1 5", ownname: "D", mstate: "SC", gisacres: 20, improvval: 0 } ];
  const { picks, eligible } = pickLeads(rows, { county: "Harnett", state: "NC", targetId: "rechI8ZgUUnO0tJoa" }, seen, 1, "2026-12-24");
  assert.equal(eligible, 2); assert.equal(picks.length, 1);
  assert.equal(picks[0].parcel.Acres, 50); assert.equal(picks[0].parcel.Status, "New lead");
  assert.equal(picks[0].owner["DNC Status"], "Not checked"); assert.ok(!("Phone" in picks[0].owner));
});
test("state records scan API: adds new leads once, priced, never duplicates", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  db.tblwJnKjqJ3CaD4x9 = Object.fromEntries(HR.map((r, i) => [`recRATE000000000${i}`, r]));
  db.tbl1HQtDkJiLXLLzW = { recSET00000000001: { Name: "Offer %", Value: 50 }, recSET00000000002: { Name: "Assignment fee", Value: 15000 } };
  db.tbl95ljz29pzmCOYU = { recHAVE000000001: { County: "Harnett", State: "NC", "APN / Parcel ID": "080654 0142" } };
  db.tblG2XwXNuby6fU8W = {};
  const set = await (await call("statescan", { method: "POST", body: { minAcres: 20, perCounty: 10 } })).json();
  assert.equal(set.perCounty, 10);
  const r = await (await call("statescan", { method: "POST", body: { county: "Harnett" } })).json();
  assert.equal(r.results[0].created, 4, JSON.stringify(r)); // GA owner's two tracts, heirs, Miami ZIP; not the local owner or the one we already have
  const made = Object.values(db.tbl95ljz29pzmCOYU).filter((p) => p["Source URL"]?.includes("nconemap"));
  assert.equal(made.length, 4);
  assert.equal(Object.values(db.tblG2XwXNuby6fU8W).filter((o) => o["Owner Name"] === "SMITH JOHN").length, 1, "one owner record for both of his tracts");
  const smith = made.filter((p) => p.Notes?.includes("owner mails from out of state") && (p.Acres === 88.4 || p.Acres === 22));
  assert.equal(new Set(smith.map((p) => p.Owner[0])).size, 1);
  const ga = made.find((p) => p.Acres === 88.4);
  assert.deepEqual(ga["Lead Signals"], ["Out-of-state owner", "Long-held (20+ yrs)"]);
  assert.ok(ga["Est. Market Value"] > 0 && ga["Target Offer"] > 0);
  assert.deepEqual(ga["Target County"], ["rechI8ZgUUnO0tJoa"]);
  assert.equal(Object.values(db.tblG2XwXNuby6fU8W).find((o) => o["Owner Name"] === "JONES MARY HEIRS")["Owner Type"], "Heirs / estate");
  const capped = await (await call("statescan", { method: "POST", body: { perCounty: 500 } })).json();
  assert.equal(capped.perCounty, 500); // the weekly number isn't capped; each request still saves at most 50
  // The same owner (name + mailing address) is reused, never duplicated.
  const ownersBefore = Object.keys(db.tblG2XwXNuby6fU8W).length;
  const again = await (await call("statescan", { method: "POST", body: { county: "Harnett", batch: 20 } })).json();
  assert.equal(Object.keys(db.tblG2XwXNuby6fU8W).length, ownersBefore);
  assert.equal(again.results[0].created, 0);
  setUser({ id: "u1", email: "c@example.com", roles: ["caller"] });
  assert.equal((await call("statescan", { method: "POST", body: { county: "Harnett" } })).status, 403);
});

import { flToCommon } from "../lib/statescan.mts";
test("state records scan: Polk from the Florida property appraiser roll", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  assert.equal(ownerSignals({ mstate: null, mzip: "33830" }, 2026, "FL").outOfState, false);
  assert.equal(ownerSignals({ mstate: "NC", mzip: "27546" }, 2026, "FL").outOfState, true);
  assert.equal(flToCommon({ DORUSECODE: 50, AREANO: 20 }).improvval, 1); // improved agriculture isn't vacant
  assert.equal(flToCommon({ DORUSECODE: 0, AREANO: 20 }).improvval, 0);
  const before = Object.keys(db.tbl95ljz29pzmCOYU).length;
  const r = await (await call("statescan", { method: "POST", body: { county: "Polk" } })).json();
  assert.equal(r.results[0].created, 1, JSON.stringify(r)); // the Ohio owner; not the local grove or the parcel with barns
  const p = Object.values(db.tbl95ljz29pzmCOYU).find((x) => x["APN / Parcel ID"] === "22-26-01-000000-011000");
  assert.equal(p.State, "FL"); assert.equal(p.Acres, 64.2); assert.deepEqual(p["Target County"], ["recWnaZDjDyGOUZNb"]);
  assert.deepEqual(p["Lead Signals"], ["Out-of-state owner", "Long-held (20+ yrs)"]);
  assert.equal(Object.keys(db.tbl95ljz29pzmCOYU).length, before + 1);
});

import { priceLead as pl } from "../lib/leadprice.mts";
import { DEFAULT_CONFIG as DC } from "../lib/valuation.mts";
test("walk-away protects only your lowest fee; the opening offer leaves room for the fee you aim for", () => {
  const f = { County: "Harnett", State: "NC", Acres: 40, Access: "Paved road", "Road Frontage (ft)": 900, Cover: "Mixed" };
  const a = pl(f, HR.map((r) => ({ ...r })), { offerPct: 50, fee: 15000, feeMin: 15000 }, [], DC);
  const b = pl(f, HR.map((r) => ({ ...r })), { offerPct: 50, fee: 15000, feeMin: 5000 }, [], DC);
  assert.equal(b["Max Offer"] - a["Max Offer"], 10000);
});

import { findParcel, parcelStep, countyBuilding, ringSqft } from "../lib/landfacts.mts";
import { buildingPending } from "../src/buildings.js";
import { needsFacts } from "../lib/factsrun.mts";
test("land facts: Johnston PINs, wrong-parcel guard, and which leads get looked up again", async () => {
  const j = await findParcel({ State: "NC", County: "Johnston", "APN / Parcel ID": "272000-19-1441", Acres: 31 });
  assert.ok(j && j.rings.length, "Johnston's 6-digit PIN is searched as the state parcel number");
  const w = await parcelStep({ State: "NC", County: "Harnett", "APN / Parcel ID": "030507 0043", Acres: 48.54 });
  assert.equal(w.shape, null); assert.match(w.notes.join(" "), /0.62 acres .*may be a different parcel/);
  const base = { State: "NC", "APN / Parcel ID": "1 2", Status: "New lead" };
  assert.equal(needsFacts({ ...base }), true);
  assert.equal(needsFacts({ ...base, "Facts Source": "Auto 2026-12-25: NC OneMap parcels, Census roads, USA Structures, USGS protected areas." }, "2026-12-26"), false);
  assert.equal(needsFacts({ ...base, "Facts Source": "Auto 2026-12-25: NC OneMap parcels. Roads: fetch failed." }, "2026-12-25"), false); // once a day
  assert.equal(needsFacts({ ...base, "Facts Source": "Auto 2026-12-25: NC OneMap parcels. Roads: fetch failed." }, "2026-12-26"), true);
  assert.equal(needsFacts({ ...base, "Facts Source": "Auto 2026-12-24: NC OneMap parcels. No road found along the boundary." }, "2026-12-25"), true);
  assert.equal(needsFacts({ ...base, "Facts Source": "Auto 2026-12-25: NC OneMap parcels. No road found along the boundary." }, "2026-12-26"), false);
  assert.equal(needsFacts({ ...base, "APN / Parcel ID": "272000-19-1441", "Facts Source": "Auto 2026-12-24: nothing found. Couldn't find this parcel number on the state parcel map." }, "2026-12-25"), true);
  assert.equal(needsFacts({ ...base, "Facts Source": "Auto 2026-12-24: nothing found. Couldn't find this parcel number on the state parcel map." }, "2026-12-25"), false);
  assert.equal(needsFacts({ ...base, "Facts Source": "Auto 2026-12-24: NC OneMap parcels. State map shows 0.62 acres (your list says 48.54)." }, "2026-12-25"), true);
  assert.equal(needsFacts({ ...base, "Facts Source": "Auto 2026-12-24: NC OneMap parcels. State map shows 53.5 acres (your list says 60)." }, "2026-12-25"), false);
  assert.equal(needsFacts({ ...base, Status: "Dead / pass" }), false);
  const sub = "Auto 2026-12-27: NC OneMap parcels, USGS land cover, Census roads, USA Structures. Substation distance: This operation was aborted.";
  assert.equal(needsFacts({ ...base, "Facts Source": sub }, "2026-12-27"), false);
  assert.equal(needsFacts({ ...base, "Facts Source": sub }, "2026-12-28"), true);
});

import { planMerges } from "../lib/ownermerge.mts";
test("owner merging: same name and mailing address become one record; conflicts are left for a person", async () => {
  const o = (id, f, t = "2026-12-24T10:00:00Z") => ({ id, createdTime: t, fields: f });
  const { plans, skipped } = planMerges([
    o("recA1", { "Owner Name": "BECKER SAND AND GRAVEL", "Mailing Address": "PO Box 1, Dunn, NC 28334", "Contact Status": "Not contacted" }, "2026-12-24T10:00:00Z"),
    o("recA2", { "Owner Name": "Becker Sand and Gravel", "Mailing Address": "P.O. BOX 1 DUNN NC 28334", Email: "a@b.co" }, "2026-12-24T09:00:00Z"),
    o("recA3", { "Owner Name": "BECKER SAND AND GRAVEL", "Mailing Address": "PO Box 1, Dunn, NC 28334", Phone: "(910) 555-0100", "DNC Status": "Clear" }, "2026-12-24T11:00:00Z"),
    o("recB1", { "Owner Name": "SENTER FAMILY LLC", "Mailing Address": "1 A St" }), o("recB2", { "Owner Name": "SENTER FAMILY LLC", "Mailing Address": "9 Z Ave" }),
    o("recC1", { "Owner Name": "PAT LEE", "Mailing Address": "5 Elm", Phone: "9105550001" }), o("recC2", { "Owner Name": "PAT LEE", "Mailing Address": "5 Elm", Phone: "9105550002" }),
  ]);
  assert.equal(plans.length, 1);
  assert.equal(plans[0].keep.id, "recA3", "the record with a phone and a Do Not Call result is kept");
  assert.deepEqual(plans[0].drop.map((d) => d.id).sort(), ["recA1", "recA2"]);
  assert.equal(plans[0].fill.Email, "a@b.co", "useful details from the repeats are kept");
  assert.equal(skipped.length, 1); assert.match(skipped[0].why, /phone numbers/);
  // Through the API: tracts move to the kept owner and the repeats are deleted.
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  db.tblG2XwXNuby6fU8W = { recA1: { "Owner Name": "X CO", "Mailing Address": "1 Rd" }, recA2: { "Owner Name": "X Co.", "Mailing Address": "1 RD" } };
  db.tbl95ljz29pzmCOYU = { recP1: { Owner: ["recA1"] }, recP2: { Owner: ["recA2"] } };
  const d = await (await call("owners/duplicates")).json(); assert.equal(d.repeats, 1);
  const r = await (await call("owners/merge", { method: "POST" })).json();
  assert.equal(r.removed, 1); assert.equal(Object.keys(db.tblG2XwXNuby6fU8W).length, 1);
  const kept = Object.keys(db.tblG2XwXNuby6fU8W)[0];
  assert.deepEqual(db.tbl95ljz29pzmCOYU.recP1.Owner, [kept]); assert.deepEqual(db.tbl95ljz29pzmCOYU.recP2.Owner, [kept]);
  setUser({ id: "u1", email: "c@example.com", roles: ["caller"] });
  assert.equal((await call("owners/merge", { method: "POST" })).status, 403);
});

// ---------- scaling: batched repricing, light leads list, pricing cache ----------
test("repricing works in batches until every open lead is done", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  db.tblwJnKjqJ3CaD4x9 = { recR1: { County: "Harnett", State: "NC", "Min Acres": 0, "Max Acres": null, "Price per Acre": 4000 } };
  db.tbl1HQtDkJiLXLLzW = {}; db.tbllhqenJ3Flre8mE = {};
  await call("pricing/settings", { method: "POST", body: { offerPct: 50, fee: 0 } });
  db.tbl95ljz29pzmCOYU = {};
  for (let i = 0; i < 450; i++) db.tbl95ljz29pzmCOYU[`recB${String(i).padStart(14, "0")}`] = { County: "Harnett", State: "NC", Acres: 10, Status: "New lead" };
  db.tbl95ljz29pzmCOYU.recCLOSED00000001 = { County: "Harnett", State: "NC", Acres: 10, Status: "Dead / pass" };
  let start = 0, updated = 0, calls = 0;
  do { const r = await (await call(`pricing/recalc?start=${start}`, { method: "POST" })).json(); updated += r.updated; start = r.next; calls++; assert.equal(r.total, 450); } while (start != null);
  assert.equal(calls, 3); assert.equal(updated, 450);
  assert.ok(Object.entries(db.tbl95ljz29pzmCOYU).every(([id, p]) => id === "recCLOSED00000001" ? !p["Target Offer"] : p["Target Offer"] === 20000));
});
test("the leads list leaves out map outlines; the lead page still has them", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  db.tbl95ljz29pzmCOYU = { recSHAPE000000001: { County: "Harnett", State: "NC", Acres: 5, "Parcel Shape": JSON.stringify({ rings: [SQ_RING] }) } };
  const all = await (await call("parcels")).json();
  assert.equal(all.records.length, 1); assert.ok(!("Parcel Shape" in all.records[0].fields));
  const one = await (await call("parcels/recSHAPE000000001")).json();
  assert.ok(one.record.fields["Parcel Shape"]);
});
test("pricing copy: lookups reuse it for a few minutes; a fresh read sees changes", async () => {
  const { loadPricing, forgetPricing } = await import("../lib/pricingload.mts");
  db.tblwJnKjqJ3CaD4x9 = { recR1: { County: "Harnett", State: "NC", "Min Acres": 0, "Max Acres": null, "Price per Acre": 4000 } };
  forgetPricing();
  assert.equal((await loadPricing(60_000)).rates[0]["Price per Acre"], 4000);
  db.tblwJnKjqJ3CaD4x9.recR1["Price per Acre"] = 6000;
  assert.equal((await loadPricing(60_000)).rates[0]["Price per Acre"], 4000); // reused copy
  assert.equal((await loadPricing()).rates[0]["Price per Acre"], 6000);       // fresh read
  assert.equal((await loadPricing(60_000)).rates[0]["Price per Acre"], 6000);
});

test("land-trust check: amber when the maps look right, emerald once you approve, nothing otherwise", async () => {
  const { cltAssess, cltApproved } = await import("../src/clt.js");
  const { forestTypeFromClasses } = await import("../lib/landfacts.mts");
  assert.equal(forestTypeFromClasses([41, 41, 43, 42, 41, 90]), "Mixed native hardwood");
  assert.equal(forestTypeFromClasses([42, 42, 42, 41, 42, 81]), "Native conifer");
  assert.equal(forestTypeFromClasses([81, 82, 81, 71, 81, 41]), "Cleared / field");
  assert.equal(forestTypeFromClasses([41, 81, 82, 21, 52, 52]), null);
  const good = { "Canopy Cover %": 0.9, "Forest Type": "Mixed native hardwood", "Water Present": true, "Adjacent to Protected Land": true, Acres: 140, "Legal Road Access": true, Status: "New lead" };
  const a = cltAssess(good);
  assert.equal(a.score, 100); assert.equal(a.suggested, true);
  assert.deepEqual(a.why, ["90% tree cover", "mixed native hardwood", "water on the land", "next to protected land", "140 acres"]);
  assert.equal(cltAssess({ ...good, "Adjacent to Protected Land": false, "Water Present": false }).suggested, false); // 70
  assert.equal(cltAssess({ ...good, "Canopy Cover %": 0.45 }).suggested, false); // too little forest
  assert.equal(cltAssess({ ...good, Status: "Dead / pass" }).suggested, false);
  assert.equal(cltAssess({ Acres: 300 }), null); // not looked up yet: no marker
  assert.equal(cltApproved({ "Exit Path": "Keep for CLT" }), true);
  assert.equal(cltApproved({ Status: "Acquired for CLT" }), true);
  assert.equal(cltApproved({ "Exit Path": "Undecided" }), false);
});
test("leads looked up before Dec 26 get one more lookup for forest type and protected land", async () => {
  const { needsFacts } = await import("../lib/factsrun.mts");
  const base = { "APN / Parcel ID": "0599-27-1234", State: "NC", Status: "New lead" };
  assert.equal(needsFacts({ ...base, "Facts Source": "Auto 2026-12-24: NC OneMap parcels, FEMA flood map, USGS land cover, Census roads, USGS streams" }, "2026-12-26"), true);
  assert.equal(needsFacts({ ...base, "Facts Source": "Auto 2026-12-26: NC OneMap parcels, USGS land cover, Census roads, USGS streams, USA Structures, USGS protected areas" }, "2026-12-26"), false);
  assert.equal(needsFacts({ ...base, "Facts Source": "Auto 2026-12-26: NC OneMap parcels, USGS land cover, Census roads. Protected areas: too slow." }, "2026-12-27"), true);
});

test("callers' queue closes at 8pm Eastern on the server's clock, even if Airtable still says READY", async () => {
  setUser({ id: "u9", email: "c@example.com", roles: ["caller"], name: "Cal" });
  db.tbl95ljz29pzmCOYU = { recLATE0000000001: { Status: "Ready to contact", "Dial Status": "READY", "Call Priority": 5 },
    recLATE0000000002: { Status: "Ready to contact", "Dial Status": "Wait - outside 8am-8pm ET", "Call Priority": 4 } };
  try {
    process.env.TEST_NOW = "2026-12-15T01:30:00Z"; // 8:30pm Eastern: Airtable's clock hasn't caught up yet
    const late = await (await call("queue")).json();
    assert.equal(late.records.length, 0); assert.equal(late.closed, true);
    assert.equal((await call("call/recLATE0000000001", { method: "POST", body: { outcome: "No answer / voicemail" } })).status, 409);
    process.env.TEST_NOW = "2026-12-14T13:05:00Z"; // 8:05am Eastern: Airtable may still say "Wait"
    assert.equal((await (await call("queue")).json()).records.length, 2);
  } finally { process.env.TEST_NOW = NOON_ET; }
});

test("Florida water and sewer: judged by neighbors within 400 m; buildings hold back the amber tag", async () => {
  const { waterSewer } = await import("../lib/landfacts.mts");
  const u = await waterSewer([SQ_RING], "FL");
  assert.equal(u.sewerWater, "Public sewer"); assert.equal(u.publicNearby, true);
  assert.match(u.note, /Public sewer reaches 1 neighboring parcel within 400 m/);
  assert.equal(await waterSewer([SQ_RING], "GA"), null);
  const { cltAssess } = await import("../src/clt.js");
  const good = { "Canopy Cover %": 0.9, "Forest Type": "Mixed native hardwood", "Water Present": true, "Adjacent to Protected Land": true, Acres: 140, Status: "New lead" };
  assert.equal(cltAssess(good).suggested, true);
  assert.equal(cltAssess({ ...good, "Buildings on Map": 2 }).suggested, false);
  assert.equal(cltAssess({ ...good, "Buildings on Map": 2 }).buildings, 2);
});

// ---- Fieldwork leads
const { parseProfile, findManager, readGoogleUrl } = await import("../src/fwleads.js");
const MAPS_COPY = `\uE8B6
Saved
Recents
Sample Oaks Apartments
3.4
(22)
Apartment complex·
Overview
Reviews
About
Directions
Save
Share
100 N Sample Ave, Tampa, FL 33604, United States
Closes soon · 5:30 PM · Opens 9:30 AM Tue
See more hours
portal.com
sampleoaks.portal.com
+1 813-555-0171
2GH9+G2 Tampa, Florida, USA
From the owner
Tour today
Reviews
Pat Reviewer
Please call Lee Wrong, Property Manager, at 813-555-0199`;

test("Fieldwork: a copied Maps profile gives name, address, website and phone, and ignores booking links and reviews", () => {
  assert.deepEqual(parseProfile(MAPS_COPY), { Address: "100 N Sample Ave, Tampa, FL 33604", Phone: "(813) 555-0171", Website: "https://sampleoaks.portal.com/", Business: "Sample Oaks Apartments" });
});
test("Fieldwork: a copied Search panel works, using the Website button's link", () => {
  const t = "Bay Property Group\nWebsite\nDirections\nSave\nCall\n4.6\n118 Google reviews\nProperty management company in Tampa, Florida\nAddress: 200 W Bay St Suite 4, Tampa, FL 33602\nHours: Open · Closes 5 PM\nPhone: (813) 555-0144";
  const r = parseProfile(t, [{ href: "https://www.google.com/x", text: "Directions" }, { href: "https://baygroup.example.com/?utm_source=gbp", text: "Website" }]);
  assert.deepEqual(r, { Address: "200 W Bay St Suite 4, Tampa, FL 33602", Phone: "(813) 555-0144", Website: "https://baygroup.example.com/", Business: "Bay Property Group" });
});
test("Fieldwork: links and manager names", () => {
  assert.deepEqual(readGoogleUrl("https://www.google.com/maps/place/Sample+Oaks/@28.0,-82.4,17z"), { Business: "Sample Oaks" });
  assert.deepEqual(readGoogleUrl("https://maps.google.com/?q=Sample+Oaks,+100+N+Sample+Ave,+Tampa,+FL+33604&ftid=1"), { Address: "100 N Sample Ave, Tampa, FL 33604", Business: "Sample Oaks" });
  assert.equal(findManager("Meet the team\nMaria Lopez\nProperty Manager\nCall us"), "Maria Lopez");
  assert.equal(findManager("Community Manager: Dana Cole"), "Dana Cole");
  assert.equal(findManager("Contact Us\nProperty Manager\nOffice Hours"), "");
});
test("Fieldwork leads: manager only, saved, no duplicates, only known fields", async () => {
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  assert.equal((await call("fwleads")).status, 403);
  assert.equal((await call("fwleads", { method: "POST", body: { Business: "X" } })).status, 403);
  setUser({ id: "m1", email: "boss@example.com", roles: ["manager"] });
  assert.equal((await call("fwleads", { method: "POST", body: { Phone: "8135550171" } })).status, 400);
  const r = await call("fwleads", { method: "POST", body: { Business: "Sample Oaks", Phone: "(813) 555-0171", Junk: 1 } });
  assert.equal(r.status, 200);
  const { record } = await r.json();
  assert.deepEqual(record.fields, { Status: "New", Business: "Sample Oaks", Phone: "(813) 555-0171" });
  assert.equal((await call("fwleads", { method: "POST", body: { Business: "Other name", Phone: "+1 813 555 0171" } })).status, 409);
  assert.equal((await call("fwleads", { method: "POST", body: { Business: "Z", Website: "javascript:alert(1)" } })).status, 400);
  const p = await call(`fwleads/${record.id}`, { method: "PATCH", body: { Status: "Called" } });
  assert.equal((await p.json()).record.fields.Status, "Called");
});
test("Fieldwork lookup: opens share links, reads the website, refuses private addresses", async () => {
  setUser({ id: "m1", email: "boss@example.com", roles: ["manager"] });
  const real = globalThis.fetch; const seen = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const web = (b) => new Response(b, { status: 200, headers: { "content-type": "text/html" } });
    if (/goo\.gl|example\.com|169\.254|localhost/.test(u)) seen.push(u);
    if (u.startsWith("https://maps.app.goo.gl/")) return new Response(null, { status: 302, headers: { location: "https://www.google.com/maps/place/Sample+Oaks/@28,-82" } });
    if (u === "https://oaks.example.com/") return web('<a href="/contact">Contact</a><a href="tel:+18135550171">Call</a><p>Professionally managed by Bay Group</p>');
    if (u === "https://oaks.example.com/contact") return web("<div>Maria Lopez</div><div>Property Manager</div>");
    if (u === "https://evil.example.com/") return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } });
    return real(url, init);
  };
  try {
    const go = async (body) => (await call("fwleads/lookup", { method: "POST", body })).json();
    assert.deepEqual((await go({ link: "https://maps.app.goo.gl/abc" })).link, { Business: "Sample Oaks" });
    assert.deepEqual((await go({ website: "https://oaks.example.com/" })).site, { "Property Manager": "Maria Lopez", Notes: "Managed by Bay Group", Phone: "(813) 555-0171" });
    for (const w of ["https://evil.example.com/", "http://169.254.169.254/", "http://localhost/", "http://[::1]/"]) assert.deepEqual((await go({ website: w })).site, {});
    assert.ok(!seen.some((u) => /169\.254|localhost/.test(u)));
  } finally { globalThis.fetch = real; }
});

test("Fieldwork: a bare Google link finds the phone on the business's own website, and never a look-alike's", async () => {
  setUser({ id: "m1", email: "boss@example.com", roles: ["manager"] });
  const real = globalThis.fetch;
  const web = (b) => new Response(b, { status: 200, headers: { "content-type": "text/html" } });
  let sites = {};
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.hostname.includes("airtable")) return real(url, init);
    if (u.hostname === "share.google") return new Response(null, { status: 302, headers: { location: "https://www.google.com/share.google?q=Abc123Code" } });
    if (u.pathname === "/share.google") return new Response(null, { status: 302, headers: { location: "https://www.google.com/search?q=Sample+Oaks+Apartments&kgmid=/g/1" } });
    return sites[u.hostname] ? web(sites[u.hostname]) : new Response("", { status: 404 });
  };
  try {
    const go = async (body) => (await call("fwleads/lookup", { method: "POST", body })).json();
    assert.deepEqual((await go({ link: "https://share.google/Abc123Code" })).link, { Business: "Sample Oaks Apartments" });
    sites = { "sampleoaks.com": '<title>Sample Oaks | Tampa, FL</title><a href="tel:+18005550100">x</a><a href="tel:8135550171">Call</a>' };
    assert.deepEqual((await go({ name: "Sample Oaks Apartments" })).found, { Website: "https://sampleoaks.com/", Phone: "(813) 555-0171" });
    assert.equal((await go({ name: "Sample Oaks Apartments", address: "100 N Sample Ave, Tampa, FL 33604" })).found.Phone, "(813) 555-0171");
    assert.deepEqual((await go({ name: "Sample Oaks Apartments", address: "9 Elm St, Ocala, FL 34470" })).found, {});
    sites = { "sampleoaks.com": '<title>Sample Oaks | Austin, TX</title><a href="tel:5125550171">Call</a>' };
    assert.deepEqual((await go({ name: "Sample Oaks Apartments" })).found, {});
    sites = { "hoffman.com": '<title>Hoffman Industries</title>Tampa, FL <a href="tel:8135550171">Call</a>' };
    assert.deepEqual((await go({ name: "Hoffman Realty" })).found, {});
    sites = { "sampleoaks.com": '<title>Oak furniture</title>Tampa, FL <a href="tel:8135550171">Call</a>' };
    assert.deepEqual((await go({ name: "Sample Oaks Apartments" })).found, {});
  } finally { globalThis.fetch = real; }
});

// ---- wrong-parcel fix and building hold
const LOT = [[[-78.83, 35.39], [-78.82, 35.39], [-78.82, 35.40], [-78.83, 35.40], [-78.83, 35.39]]];
const TRACT = [[[-78.85, 35.387], [-78.838, 35.387], [-78.838, 35.393], [-78.85, 35.393], [-78.85, 35.387]]];
const feat = (altparno, gisacres, improvval, coordinates) => ({ type: "Feature", properties: { altparno, gisacres, improvval, struct: improvval ? "Y" : "N" }, geometry: { type: "Polygon", coordinates } });
async function withParcels(rows, fn) {
  const real = globalThis.fetch; const wheres = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.hostname !== "services.nconemap.gov" || !u.pathname.includes("NC1Map_Parcels")) return real(url, init);
    const w = u.searchParams.get("where"); wheres.push(w);
    const m = w.match(/gisacres BETWEEN ([\d.]+) AND ([\d.]+)/);
    const hit = rows.filter((f) => !m || (f.properties.gisacres >= +m[1] && f.properties.gisacres <= +m[2]) || f.properties.altparno === "100549 0323");
    return new Response(JSON.stringify({ type: "FeatureCollection", features: hit.slice(0, Number(u.searchParams.get("resultRecordCount"))) }), { status: 200 });
  };
  try { return await fn(wheres); } finally { globalThis.fetch = real; }
}
const lots = Array.from({ length: 60 }, (_, i) => feat(`100549 0323 ${i + 1}`, 0.25, 200000, LOT));
const FACTS_ID = "recFACTS000000001";
const wrongLead = () => ({ State: "NC", County: "Harnett", "APN / Parcel ID": "100549 0323", Acres: 127.38, Status: "New lead", "Road Frontage (ft)": 1811, Access: "Paved road", "Water Present": true, "Buildings on Map": 5,
  "Parcel Shape": JSON.stringify({ rings: LOT, source: "NC OneMap parcels", notes: [] }), "Facts Source": "Auto 2026-12-28: nothing found. The closest parcel with this number is 42.15 acres (your list says 127.38), so it may be a different parcel: check the parcel number.\nSet by you: Access" });

test("parcel search: the real tract is found behind 60 split-off lots, and the wrong parcel's facts are cleared", async () => {
  setUser({ id: "m1", email: "boss@example.com", roles: ["manager"] });
  assert.equal(needsFacts(wrongLead(), "2026-12-29"), true);
  await withParcels([...lots, feat("100549 0323 02", 42.15, 6886924, LOT), feat("100549 0323", 127.38, 0, TRACT)], async (wheres) => {
    db.tbl95ljz29pzmCOYU[FACTS_ID] = wrongLead();
    const r = await call(`facts/${FACTS_ID}`, { method: "POST" }); assert.equal(r.status, 200);
    const f = db.tbl95ljz29pzmCOYU[FACTS_ID];
    assert.match(wheres[0], /altparno LIKE '100549%0323'/);
    assert.deepEqual(JSON.parse(f["Parcel Shape"]).rings, TRACT);
    assert.equal(f["Road Frontage (ft)"], null); assert.equal(f["Water Present"], null); assert.equal(f["Buildings on Map"], null);
    assert.equal(f.Access, "Paved road", "facts you set stay");
  });
});
test("parcel search: when only a wrong-size parcel exists, its outline and facts come off the lead, once", async () => {
  setUser({ id: "m1", email: "boss@example.com", roles: ["manager"] });
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => new URL(url).pathname.includes("NC1Map_Parcels") ? new Response(JSON.stringify({ features: [feat("100549 0323 02", 42.15, 1, LOT)] }), { status: 200 }) : real(url, init);
  try {
    db.tbl95ljz29pzmCOYU[FACTS_ID] = wrongLead();
    assert.equal((await call(`facts/${FACTS_ID}`, { method: "POST" })).status, 200);
    const f = db.tbl95ljz29pzmCOYU[FACTS_ID];
    assert.equal(f["Parcel Shape"], null); assert.equal(f["Road Frontage (ft)"], null); assert.equal(f.Access, "Paved road");
    assert.equal(needsFacts(f, "2026-12-30"), false);
  } finally { globalThis.fetch = real; }
});
test("buildings: those leads are left out of skip trace automatically, and unchecked land waits", async () => {
  setUser({ id: "m1", email: "boss@example.com", roles: ["manager"] });
  const A = "recPARCEL0000000A", B = "recPARCEL0000000B", OA = "recOWNER00000000A", OB = "recOWNER00000000B";
  const C = "recPARCEL0000000C", OC = "recOWNER00000000C";
  db.tbl95ljz29pzmCOYU = { [A]: { Status: "New lead", "APN / Parcel ID": "1", Owner: [OA], "Buildings on Map": 2, "Facts Source": "Auto 2026-12-27: USA Structures." },
    [B]: { Status: "New lead", "APN / Parcel ID": "2", Owner: [OB], "Facts Source": "Auto 2026-12-27: NC OneMap parcels, USA Structures." },
    [C]: { Status: "New lead", "APN / Parcel ID": "3", Owner: [OC] } }; // not looked up yet
  db.tblG2XwXNuby6fU8W = { [OA]: { "Owner Name": "A" }, [OB]: { "Owner Name": "B" }, [OC]: { "Owner Name": "C" } };
  let c = await (await call("skiptrace/candidates")).json();
  assert.deepEqual(c, { parcelIds: [B], held: 1, checking: 1 });
  const sc = await (await call("skiptrace", { method: "POST", body: { parcelIds: [C] } })).json();
  assert.equal(sc.results[0].status, "Skipped"); assert.match(sc.results[0].note, /Still checking this land for buildings/);
  tracerfyCalls = [];
  const s = await (await call("skiptrace", { method: "POST", body: { parcelIds: [A] } })).json();
  assert.equal(s.results[0].status, "Skipped"); assert.equal(s.credits, 0); assert.equal(tracerfyCalls.length, 0);
  assert.equal((await call(`parcels/${A}`, { method: "PATCH", body: { "Buildings on Map": 2 } })).status, 200);
  const f = db.tbl95ljz29pzmCOYU[A];
  assert.match(f["Facts Source"], /^Auto 2026-12-27.*\nSet by you: Buildings on Map$/); assert.equal(f["Buildings on Map"], 2);
  c = await (await call("skiptrace/candidates")).json();
  assert.deepEqual(c, { parcelIds: [A, B], held: 0, checking: 1 });
});
test("building checks: county records, sheds and the footprint map", () => {
  assert.equal(countyBuilding({ struct: "N", improv: 2500, use: "AGRICULTURAL" }), false); // a well or fence
  assert.equal(countyBuilding({ improv: 85000 }), true);
  assert.equal(countyBuilding({ use: "RURAL HOME SITE - SINGE FAMILY RESIDENTIAL" }), true);
  assert.equal(countyBuilding({ use: "VACANT RESIDENTIAL" }), false);
  assert.equal(countyBuilding({ count: 1 }), true); // Florida's building count
  const d = 0.0001; // about 36 x 30 ft
  assert.ok(Math.abs(ringSqft([[-78.6, 35.5], [-78.6 + d, 35.5], [-78.6 + d, 35.5 + d], [-78.6, 35.5 + d], [-78.6, 35.5]]) - 1062) < 40);
  assert.equal(buildingPending({ "Facts Source": "Auto 2026-12-30: NC OneMap parcels, USA Structures." }), "");
  assert.match(buildingPending({ "Facts Source": "Auto 2026-12-30: NC OneMap parcels. Buildings: too slow." }), /didn't answer/);
  assert.equal(needsFacts({ State: "NC", "APN / Parcel ID": "1", Status: "New lead", "Facts Source": "Auto 2026-12-30: NC OneMap parcels, USA Structures. County records show a building on this parcel." }, "2027-01-01"), true);
  assert.equal(needsFacts({ State: "NC", "APN / Parcel ID": "1", Status: "New lead", "Facts Source": "Auto 2027-01-01: NC OneMap parcels, USA Structures (300+ sq ft). County records show a building on this parcel." }, "2027-01-02"), false);
  assert.match(buildingPending({ "Facts Source": "Auto 2026-12-30: nothing found. Couldn't find this parcel number on the state parcel map." }), /Couldn't find this parcel/);
});

// ---- other numbers on the call page
const { parsePhones, phonesFor, markPhone } = await import("../src/otherphones.js");
test("other numbers: blocked ones never leave the server, unchecked ones need a check, checks expire", () => {
  const t = "(813) 555-0100 (Landline)\n(813) 555-0101 (Mobile, DNC)\n(813) 555-0102 (Mobile, clean 2026-12-29)\n(813) 555-0103 (unknown)\n(813) 555-0104 (Mobile, TCPA litigator)";
  assert.deepEqual(parsePhones(t, "2026-12-29").map((p) => p.state), ["check", "blocked", "ok", "check", "blocked"]);
  assert.equal(parsePhones(t, "2027-01-29")[2].state, "ok"); assert.equal(parsePhones(t, "2027-01-30")[2].state, "check");
  const c = phonesFor(t, "2026-12-29", false);
  assert.deepEqual(c, { ok: [{ phone: "(813) 555-0102", type: "Mobile" }], check: [], unchecked: 2, blocked: 2 });
  assert.ok(!/0101|0104/.test(JSON.stringify(phonesFor(t, "2026-12-29", true))));
  assert.match(markPhone(t, "(813) 555-0100", "clean", "2026-12-29"), /^\(813\) 555-0100 \(Landline, clean 2026-12-29\)\n\(813\) 555-0101 \(Mobile, DNC\)/);
});
test("other numbers: manager checks one; callers can't; flagged ones are refused", async () => {
  const PA = "recPARCEL0000000N", OA = "recOWNER00000000N";
  db.tbl95ljz29pzmCOYU = { [PA]: { Owner: [OA] } };
  const own = db.tblG2XwXNuby6fU8W = { [OA]: { "DNC Status": "Clear", "Other Phones": "(813) 555-0100 (Landline)\n(813) 555-0111 (Mobile)\n(813) 555-0122 (Mobile, DNC)" } };
  const go = (phone) => call("skiptrace/number", { method: "POST", body: { parcelId: PA, phone } });
  setUser({ id: "u1", email: "caller@example.com", roles: ["caller"] });
  assert.equal((await go("(813) 555-0100")).status, 403);
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  tracerfyCalls = [];
  assert.equal((await go("(813) 555-0122")).status, 409); assert.equal((await go("(999) 555-0000")).status, 404); assert.equal(tracerfyCalls.length, 0);
  const a = await (await go("(813) 555-0100")).json(); assert.equal(a.result, "clean"); assert.equal(a.others.ok[0].phone, "(813) 555-0100");
  const b = await (await go("(813) 555-0111")).json(); assert.equal(b.result, "DNC"); assert.equal(b.others.blocked, 2);
  assert.match(own[OA]["Other Phones"], /0100 \(Landline, clean \d{4}-\d\d-\d\d\)\n\(813\) 555-0111 \(Mobile, DNC\)/);
  assert.equal(own[OA]["DNC Status"], "Clear");
  const n = tracerfyCalls.length; await go("(813) 555-0100"); assert.equal(tracerfyCalls.length, n, "a fresh check isn't paid for twice");
});
