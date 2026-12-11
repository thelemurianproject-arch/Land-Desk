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
      recA: { "Parcel Label": "A", "Dial Status": "READY", Status: "Ready to contact", "Call Priority": 90, "Caller Summary": "10 acres in Polk County, FL",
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
  return ok({ records: body.records.map((r) => ({ id: r.id || "recNEW", fields: r.fields })) });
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
