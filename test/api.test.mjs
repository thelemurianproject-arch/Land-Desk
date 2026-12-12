// End-to-end tests of the API function with a fake Airtable and fake logins.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setUser } from "./mock-identity.mjs";
import { buildCallLog, addBusinessDays, todayET } from "../lib/policy.mts";

process.env.AIRTABLE_TOKEN = "test-token";
process.env.AIRTABLE_BASE_ID = "appTEST";
process.env.MANAGER_EMAIL = "boss@example.com";
process.env.COMPANY_NAME = "Test Land Co";
process.env.CALLBACK_NUMBER = "(555) 000-0000";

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
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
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
    const wanted = u.searchParams.getAll("fields[]");
    if (wanted.length) recs = recs.map((r) => ({ id: r.id, fields: Object.fromEntries(Object.entries(r.fields).filter(([k]) => wanted.includes(k))) }));
    return ok({ records: recs });
  }
  const body = JSON.parse(init.body);
  writes.push({ table, method, body });
  if (method === "PATCH") for (const r of body.records) Object.assign(tbl[r.id], r.fields);
  let n = 0;
  return ok({ records: body.records.map((r) => {
    const id = r.id || `recNEW${Object.keys(tbl).length + (++n)}`;
    if (method === "POST") { tbl[id] = { ...r.fields }; db[table] = tbl; }
    return { id, fields: r.fields };
  }) });
};

const call = (path, opts = {}) => handler(new Request(`https://app.test/api/${path}`, {
  method: opts.method || "GET",
  headers: { "Content-Type": "application/json", origin: "https://app.test" },
  body: opts.body ? JSON.stringify(opts.body) : undefined,
}), {});

beforeEach(reset);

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

test("manager email gets manager access even without a role", async () => {
  setUser({ id: "u2", email: "Boss@Example.com", roles: [] });
  const r = await call("parcels");
  assert.equal(r.status, 200);
  const me = await (await call("me")).json();
  assert.equal(me.role, "manager");
  assert.equal(me.company, "Test Land Co");
});

test("manager edits are limited to editable fields", async () => {
  setUser({ id: "u2", email: "boss@example.com", roles: ["manager"] });
  await call("parcels/recA", { method: "PATCH", body: { "Target Offer": 120000, "Dial Status": "READY", "CLT Score (0-100)": 100 } });
  const fields = writes[0].body.records[0].fields;
  assert.deepEqual(Object.keys(fields), ["Target Offer"]);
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
