import type { Config, Context } from "@netlify/functions";
import { createHash } from "node:crypto";
import { loginBlocked, loginFailed } from "../../lib/throttle.mts";
import { newCode, codeId, codeIdsFor, hashCode, checkCode, makeSession, readSession, cookieFrom, setCookie, clearCookie, isSetupCode, normalizeCode } from "../../lib/session.mts";
import { T, list, get, update, create, createMany, updateMany, remove, q, ConfigError } from "../../lib/airtable.mts";
import { estimate, needsPricing, SET_BY_YOU, DEFAULTS, type Rate, type Settings, FEE_FLOOR_DEFAULT } from "../../lib/pricing.mts";
import { priceLead } from "../../lib/leadprice.mts";
import { loadPricing, forgetPricing } from "../../lib/pricingload.mts";
import { runStateScan, scanSettings } from "../../lib/scanrun.mts";
import { SCAN_COUNTIES } from "../../lib/statescan.mts";
import { factsParcel, factsLand, factsCandidates } from "../../lib/factsrun.mts";
import { mergeOwners, planMerges } from "../../lib/ownermerge.mts";
import { mergeConfig, valueBuyers, factsFrom } from "../../lib/valuation.mts";
import { parcelStep, landStep, FACT_FIELDS, setByYou, sourceText } from "../../lib/landfacts.mts";
import {
  SkipConfigError, SkipApiError, skipConfigured, monthlyLimit, MAX_CREDITS_PER_LEAD,
  lookup, dncCheck, digits as digitsOf, buildQueries, pickPerson, candidates, decide, otherPhonesText, type Query,
} from "../../lib/skiptrace.mts";
import {
  OutreachError, mailConfigured, mailMonthlyLimit, textingEnabled, textingConfigured, textHoursOK,
  textDue, textBody, sendText, toE164, todayET as todayET2, ACTIVE_STAGES, callHoursOK } from "../../lib/outreach.mts";
import { runMail, findDueMail, mailMonthUsed } from "../../lib/mailrun.mts";
import { parsePhones, phonesFor, markPhone } from "../../src/otherphones.js";
import { buildingHold, buildingPending } from "../../src/buildings.js";
import { FW_FIELDS, readLink, readWebsite, findBusiness, leadKey } from "../../lib/fieldwork.mts";
import { cleanRow, dupKey, type CleanRow } from "../../lib/importlead.mts";
import {
  CALLER_READ, PARCEL_EDITABLE, OWNER_EDITABLE, BUYER_EDITABLE,
  pick, buildCallLog,
} from "../../lib/policy.mts";

const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });

type User = { id: string; name: string; role: "manager" | "caller" };
const RECALC_BATCH = 200; // leads repriced per call
const CLOSED_STAGES = ["Assigned to buyer", "Acquired for CLT", "Dead / pass"];
// Write only what changed.
function changed(cur: Record<string, any>, next: Record<string, any>) {
  const d: Record<string, any> = {};
  for (const [k, v] of Object.entries(next)) if ((cur[k] ?? null) !== (v ?? null) && !(v === "" && cur[k] == null)) d[k] = v;
  return d;
}
const setupPrint = () => createHash("sha256").update(normalizeCode(process.env.SETUP_CODE || "")).digest("hex").slice(0, 12);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Who is calling: a valid signed cookie whose Team row is still active with the same code.
// Turning someone off or giving them a new code ends their old sessions within a minute.
const teamCache = new Map<string, { at: number; rec: any }>();
async function currentUser(req: Request): Promise<User | null> {
  const s = readSession(cookieFrom(req));
  if (!s) return null;
  if (s.uid === "setup") {
    return (process.env.SETUP_CODE || "").length >= 12 && s.cid === setupPrint() ? { id: "setup", name: "Manager (setup code)", role: "manager" } : null;
  }
  let hit = teamCache.get(s.uid);
  if (!hit || Date.now() - hit.at > 60_000 || process.env.NODE_ENV === "test") {
    const rec = await get(T.team, s.uid).catch(() => null);
    hit = { at: Date.now(), rec };
    teamCache.set(s.uid, hit);
  }
  const f = hit.rec?.fields;
  if (!f || !f.Active || f["Code ID"] !== s.cid) return null;
  const name = f.Shared ? String(s.name || f.Name || "Team member") : String(f.Name || "Team member");
  return { id: s.uid, name, role: f.Role === "manager" ? "manager" : "caller" };
}

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function missingEnv() {
  const need = ["AIRTABLE_TOKEN", "AIRTABLE_BASE_ID", "MANAGER_EMAIL", "COMPANY_NAME", "CALLBACK_NUMBER"];
  return need.filter((k) => !process.env[k]);
}

async function body(req: Request) {
  try { return await req.json(); } catch { return {}; }
}

export default async (req: Request, context: Context) => {
  try {
    const url = new URL(req.url);
    const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
    const [resource, id, sub] = parts;
    const method = req.method.toUpperCase();

    // Same-origin check for any state-changing request.
    if (method !== "GET") {
      const origin = req.headers.get("origin");
      if (origin && origin !== url.origin) throw new HttpError(403, "Bad origin");
    }

    // --- Log in with an access code (public)
    if (resource === "login" && method === "POST") {
      const b = await body(req);
      const given = normalizeCode(b.code);
      const ip = String((context as any)?.ip || req.headers.get("x-nf-client-connection-ip") || "unknown");
      const blocked = await loginBlocked(ip);
      if (blocked.ip) throw new HttpError(429, "Too many wrong codes from this device. Wait 15 minutes and try again.");
      // The setup code still works when everyone's limit is hit, so the owner can always get in.
      if (blocked.all && !isSetupCode(given)) throw new HttpError(429, "Too many wrong codes were tried. Logins are paused for up to an hour. Ask your manager.");
      if (isSetupCode(given)) {
        return json({ ok: true }, 200, { "Set-Cookie": setCookie(makeSession({ uid: "setup", role: "manager", name: "Manager (setup code)", cid: setupPrint() })) });
      }
      const ids = codeIdsFor(given);
      const rows = given.length >= 6 ? await list(T.team, { formula: `AND(OR(${ids.map((x) => `{Code ID}='${x}'`).join(",")}), {Active})` }) : [];
      const row = rows.find((r) => r.fields.Active && ids.includes(r.fields["Code ID"]) && checkCode(given, r.fields["Code Hash"]));
      if (!row) { await loginFailed(ip); await pause(1200); throw new HttpError(401, "That code isn't right. Check it with your manager."); }
      const cid = String(row.fields["Code ID"]);
      let who = String(row.fields.Name || "");
      if (row.fields.Shared) {
        const first = String(b.name || "").trim().replace(/\s+/g, " ").slice(0, 40);
        if (!first) return json({ ok: false, needsName: true });
        who = first;
      }
      await update(T.team, row.id, { "Last Login": new Date().toISOString() });
      const role = row.fields.Role === "manager" ? "manager" : "caller";
      return json({ ok: true }, 200, { "Set-Cookie": setCookie(makeSession({ uid: row.id, role, name: who, cid })) });
    }
    if (resource === "logout" && method === "POST") return json({ ok: true }, 200, { "Set-Cookie": clearCookie() });

    const user = await currentUser(req);
    const role = user?.role || null;

    // --- Who am I (public)
    if (resource === "me") {
      return json({
        user: user ? { id: user.id, name: user.name } : null,
        role,
        company: process.env.COMPANY_NAME || "[Company]",
        callback: process.env.CALLBACK_NUMBER || "[callback number]",
        missing: missingEnv(),
      });
    }

    if (!user || !role) throw new HttpError(401, "Please log in");
    const isManager = role === "manager";
    const needManager = () => { if (!isManager) throw new HttpError(403, "Manager only"); };

    // --- Dial Queue (callers and manager)
    if (resource === "queue" && method === "GET") {
      // Outside 8am-8pm Eastern nobody is callable, whatever Airtable's (slow-to-refresh) clock says. Inside the hours,
      // a lead Airtable still marks "Wait - outside" (its clock hasn't caught up yet) is callable too.
      if (!callHoursOK()) return json({ records: [], closed: true });
      const recs = await list(T.parcels, {
        formula: `OR({Dial Status}='READY',{Dial Status}='Wait - outside 8am-8pm ET')`,
        fields: [...CALLER_READ, "Call Priority", "Owner"],
        sort: [{ field: "Call Priority", direction: "desc" }],
        max: 300,
      });
      // Extra numbers from skip tracing, for the drop-down. The call page still works if this read fails.
      const extra = new Map<string, string>();
      if (recs.length) for (const o of await list(T.owners, { formula: `AND({Other Phones}!='', NOT({Opted Out}), {DNC Status}='Clear')`, fields: ["Other Phones"] }).catch(() => [])) extra.set(o.id, o.fields["Other Phones"]);
      const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
      return json({
        records: recs.map((r) => { const t = extra.get((r.fields.Owner || [])[0]); return { id: r.id, fields: pick(r.fields, CALLER_READ), ...(t ? { others: phonesFor(t, day, isManager) } : {}) }; }),
      });
    }

    // --- Log a call (callers and manager)
    if (resource === "call" && id && method === "POST") {
      const input = await body(req);
      const rec = await get(T.parcels, id);
      const f = rec.fields;
      // Callers may only log calls on leads that are callable right now.
      const callable = callHoursOK() && ["READY", "Wait - outside 8am-8pm ET"].includes(f["Dial Status"]);
      if (!isManager && !callable) {
        throw new HttpError(409, "This lead is no longer in the Dial Queue. Refresh and take the next one.");
      }
      const fields = buildCallLog(f, { ...input, caller: user.name }, new Date());
      if (f["Status"] === "Ready to contact") fields["Status"] = "Contacted";
      await update(T.parcels, id, fields);

      const ownerIds: string[] = f["Owner"] || [];
      if (input.outcome === "Asked not to be called") {
        for (const oid of ownerIds) {
          await update(T.owners, oid, { "Opted Out": true, "Contact Status": "Do not contact" });
        }
      } else if (input.outcome === "Interested - send to manager") {
        for (const oid of ownerIds) await update(T.owners, oid, { "Contact Status": "Interested" });
      } else if (input.outcome === "Not interested") {
        for (const oid of ownerIds) await update(T.owners, oid, { "Contact Status": "Not interested" });
      } else {
        for (const oid of ownerIds) await update(T.owners, oid, { "Contact Status": "Called" });
      }
      return json({ ok: true });
    }

    // Saving anything can change prices, so this server copy re-reads them (land-facts lookups excepted).
    if (method !== "GET" && resource !== "facts") forgetPricing();

    // ===== Everything below is manager-only =====
    needManager();

    if (resource === "parcels" && !id && method === "GET") {
      // The list leaves out each lead's map outline (by far its biggest field); the lead and map pages load it.
      const recs = await list(T.parcels, { sort: [{ field: "Call Priority", direction: "desc" }], max: 50000 });
      for (const r of recs) delete r.fields["Parcel Shape"];
      return json({ records: recs });
    }
    if (resource === "parcels" && !id && method === "POST") {
      const input = await body(req);
      let ownerId: string | undefined;
      if (input.owner && input.owner["Owner Name"]) {
        const o = await create(T.owners, {
          ...pick(input.owner, OWNER_EDITABLE),
          "DNC Status": input.owner["DNC Status"] || "Not checked",
          "Contact Status": input.owner["Contact Status"] || "Not contacted",
        });
        ownerId = o.id;
      }
      const fields = pick(input.parcel || {}, PARCEL_EDITABLE);
      if (ownerId) fields["Owner"] = [ownerId];
      if (!fields["Status"]) fields["Status"] = "New lead";
      if (!fields["Date Found"]) fields["Date Found"] = new Date().toISOString().slice(0, 10);
      const rec = await create(T.parcels, fields);
      return json({ record: rec });
    }


    // ===== Mail (manager only) =====
    if (resource === "mail") {
      if (id === "status" && method === "GET") {
        const configured = mailConfigured();
        const [used, due] = configured ? await Promise.all([mailMonthUsed(), findDueMail()]) : [0, []];
        return json({ configured, autosend: process.env.MAIL_AUTOSEND === "on", used, limit: mailMonthlyLimit(), due: due.length,
          testMode: String(process.env.LOB_API_KEY || "").startsWith("test_") });
      }
      if (id === "run" && method === "POST") {
        return json(await runMail(8, user.name));
      }
    }

    // ===== Texting (manager only, one tap per text) =====
    if (resource === "texts") {
      const sender = String(process.env.TEXT_SENDER_NAME || (user.name || "").split(" ")[0] || "the team").slice(0, 30);
      const today = todayET2();
      if (id === "queue" && method === "GET") {
        const state = { enabled: textingEnabled(), configured: textingConfigured(), hoursOK: textHoursOK() };
        if (!state.enabled) return json({ ...state, items: [] });
        const owners = await list(T.owners, { formula: `AND({DNC Status}='Clear', NOT({Opted Out}), {Phone}!='', OR({Texts Sent}=BLANK(), {Texts Sent}<2), {Last Text Reply}='')` });
        const parcels = await list(T.parcels, { fields: ["Owner", "Status", "Last Call Outcome", "County", "State", "Acres", "Parcel Label"] });
        const lead = new Map<string, any>();
        for (const p of parcels) { const oid = (p.fields.Owner || [])[0]; if (oid && ACTIVE_STAGES.includes(p.fields.Status) && !lead.has(oid)) lead.set(oid, p); }
        const items = owners.flatMap((o) => {
          const p = lead.get(o.id); if (!p) return [];
          const d = textDue(o.fields, p.fields, today); if (!d) return [];
          return [{ ownerId: o.id, parcelId: p.id, owner: o.fields["Owner Name"], phone: o.fields.Phone, label: p.fields["Parcel Label"], n: d.number, body: textBody(d.number, o.fields, p.fields, sender) }];
        });
        return json({ ...state, items });
      }
      if (id === "send" && sub && method === "POST") {
        if (!textingEnabled()) throw new HttpError(403, "Texting is switched off. Set TEXTING_ENABLED=true in Netlify when you're ready.");
        if (!textHoursOK()) throw new HttpError(409, "Texts only go out 11am to 8pm Eastern, so every owner gets them between 8am and 8pm their time.");
        const b = await body(req);
        const o = await get(T.owners, sub);
        const p = await get(T.parcels, String(b.parcelId || ""));
        if (!(p.fields.Owner || []).includes(o.id)) throw new HttpError(400, "That lead doesn't belong to this owner");
        const d = textDue(o.fields, p.fields, today);
        if (!d) throw new HttpError(409, "This owner can't be texted right now (opted out, not DNC-cleared, already texted, or the lead moved on). Refresh the list.");
        const to = toE164(o.fields.Phone);
        if (!to) throw new HttpError(400, "Phone number isn't a valid US number");
        const text = textBody(d.number, o.fields, p.fields, sender);
        try {
          await sendText(to, text);
        } catch (e: any) {
          if (e?.code === 21610) {
            await update(T.owners, o.id, { "Opted Out": true, "Contact Status": "Do not contact" });
            throw new HttpError(409, "This number had already replied STOP to us. The owner is now opted out of calls and texts.");
          }
          throw e;
        }
        await update(T.owners, o.id, { "Texts Sent": d.number, "Last Text Date": today, "Contact Status": o.fields["Contact Status"] === "Not contacted" || !o.fields["Contact Status"] ? "Called" : o.fields["Contact Status"] });
        await create(T.outreach, { Entry: `Text ${d.number}/2 · ${o.fields["Owner Name"] || ""}`.slice(0, 100), Date: today, Channel: "Text", Owner: [o.id], Parcel: [p.id], Notes: `Sent by ${user.name}: ${text}` });
        return json({ ok: true });
      }
      if (id === "replies" && method === "GET") {
        const owners = await list(T.owners, { formula: `AND({Last Text Reply}!='', NOT({Opted Out}))`, sort: [{ field: "Last Text Date", direction: "desc" }] });
        return json({ items: owners.map((o) => ({ ownerId: o.id, owner: o.fields["Owner Name"], phone: o.fields.Phone, reply: o.fields["Last Text Reply"], status: o.fields["Contact Status"] })) });
      }
      if (id === "reply" && sub && method === "POST") {
        if (!textingConfigured()) throw new HttpError(503, "Texting is not set up yet.");
        const b = await body(req);
        const text = String(b.text || "").trim().slice(0, 640);
        if (!text) throw new HttpError(400, "Type a message");
        const o = await get(T.owners, sub);
        if (o.fields["Opted Out"]) throw new HttpError(409, "This owner opted out. Don't contact them.");
        if (!o.fields["Last Text Reply"]) throw new HttpError(409, "You can only reply to owners who texted you back.");
        const to = toE164(o.fields.Phone);
        if (!to) throw new HttpError(400, "Phone number isn't a valid US number");
        await sendText(to, text);
        await update(T.owners, o.id, { "Last Text Date": today });
        await create(T.outreach, { Entry: `Text reply sent · ${o.fields["Owner Name"] || ""}`.slice(0, 100), Date: today, Channel: "Text", Owner: [o.id], Notes: `Sent by ${user.name}: ${text}` });
        return json({ ok: true });
      }
    }

    // ===== Skip-trace agent (manager only) =====
    if (resource === "skiptrace") {
      const etToday = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
      const monthUsed = async () => {
        const logs = await list(T.skiplog, { formula: `DATETIME_FORMAT({Date},'YYYY-MM')='${etToday.slice(0, 7)}'`, fields: ["Credits Used"] });
        return logs.reduce((s, r) => s + (Number(r.fields["Credits Used"]) || 0), 0);
      };
      const ownerIdsWaiting = async () => (await list(T.owners, {
        formula: `AND({Skip Trace Status}='Clean - needs approval', OR({DNC Status}='Not checked', {DNC Status}=''), NOT({Opted Out}), {Phone}!='')`,
        fields: ["Owner Name"],
      })).map((r) => r.id);

      if (id === "status" && method === "GET") {
        return json({ configured: skipConfigured(), used: await monthUsed(), limit: monthlyLimit(), waiting: (await ownerIdsWaiting()).length, perLead: MAX_CREDITS_PER_LEAD });
      }
      if (id === "candidates" && method === "GET") {
        const owners = await list(T.owners, {
          formula: `AND(NOT({Opted Out}), OR(AND({Phone}='', OR({Skip Trace Status}='', {Skip Trace Status}='Not traced')), AND({Phone}!='', OR({DNC Status}='Not checked', {DNC Status}=''), {Skip Trace Status}='')))`,
          fields: ["Owner Name"],
        });
        const want = new Set(owners.map((o) => o.id));
        const parcels = await list(T.parcels, { fields: ["Owner", "APN / Parcel ID", "Status", "Buildings on Map", "Facts Source", "Exit Path"] });
        const byOwner = new Map<string, any>();
        const heldOwners = new Set<string>(); // every tract has a building: left out automatically
        const checkingOwners = new Set<string>(); // building checks not finished yet
        for (const p of parcels) {
          if (p.fields.Status === "Dead / pass") continue;
          const oid = (p.fields.Owner || [])[0];
          if (!oid || !want.has(oid)) continue;
          if (buildingHold(p.fields)) { heldOwners.add(oid); continue; }
          if (buildingPending(p.fields)) { checkingOwners.add(oid); continue; }
          const cur = byOwner.get(oid);
          if (!cur || (!cur.fields["APN / Parcel ID"] && p.fields["APN / Parcel ID"])) byOwner.set(oid, p);
        }
        return json({ parcelIds: [...byOwner.values()].map((p) => p.id), held: [...heldOwners].filter((o) => !byOwner.has(o)).length, checking: [...checkingOwners].filter((o) => !byOwner.has(o) && !heldOwners.has(o)).length });
      }
      // Check one extra number so it can be dialed from the call page.
      if (id === "number" && method === "POST") {
        const b = await body(req);
        if (!/^rec[A-Za-z0-9]{14}$/.test(String(b.parcelId))) throw new HttpError(400, "Pick a lead first");
        const oid = ((await get(T.parcels, b.parcelId)).fields.Owner || [])[0];
        if (!oid) throw new HttpError(400, "No owner on this lead");
        const o = (await get(T.owners, oid)).fields;
        const text = o["Other Phones"] || "";
        const n = parsePhones(text, etToday).find((x) => x.phone === b.phone);
        if (!n) throw new HttpError(404, "That number isn't on this owner");
        if (o["Opted Out"] || o["DNC Status"] === "Litigator flag" || n.state === "blocked") throw new HttpError(409, "This number can't be called");
        if (n.state === "ok") return json({ result: "clean", credits: 0, others: phonesFor(text, etToday, true) });
        if (!skipConfigured()) throw new SkipConfigError("Skip tracing is not set up yet. Add TRACERFY_API_KEY in Netlify.");
        const used = await monthUsed();
        if (used + 5 > monthlyLimit()) throw new HttpError(402, `Monthly skip-trace limit reached (${used} of ${monthlyLimit()} credits used).`);
        const c = (await dncCheck([n.phone])).get(digitsOf(n.phone));
        if (!c) throw new HttpError(502, "The Do Not Call check didn't answer. Try again later.");
        const result = c.litigator ? "TCPA litigator" : c.is_clean === true && !c.national_dnc && !c.state_dnc ? "clean" : "DNC";
        const next = markPhone(text, n.phone, result, etToday);
        const credits = Number(c.credits_deducted) || 0;
        // A litigator flag on any number blocks the whole owner, same as in a skip trace.
        await update(T.owners, oid, { "Other Phones": next, ...(result === "TCPA litigator" ? { "DNC Status": "Litigator flag" } : {}) });
        await create(T.skiplog, { Run: `${etToday} · extra number check`, Date: etToday, "Leads Sent": 1, Hits: result === "clean" ? 1 : 0, "Credits Used": credits, "Run By": user.name });
        return json({ result, credits, others: phonesFor(next, etToday, true) });
      }
      if (id === "approve" && method === "POST") {
        const ids = await ownerIdsWaiting();
        await updateMany(T.owners, ids.map((oid) => ({ id: oid, fields: { "DNC Status": "Clear" } })));
        // Their new leads move straight to the callers (and into the mail sequence).
        const set = new Set(ids);
        const ready = ids.length ? (await list(T.parcels, { formula: `{Status}='New lead'`, fields: ["Owner", "Status"] }))
          .filter((p) => p.fields.Status === "New lead" && set.has((p.fields.Owner || [])[0])) : [];
        await updateMany(T.parcels, ready.map((p) => ({ id: p.id, fields: { Status: "Ready to contact" } })));
        return json({ approved: ids.length, moved: ready.length });
      }
      if (!id && method === "POST") {
        const b = await body(req);
        const ids: string[] = Array.isArray(b.parcelIds) ? b.parcelIds.filter((x: any) => /^rec[A-Za-z0-9]{14}$/.test(String(x))) : [];
        if (!ids.length) throw new HttpError(400, "No leads to skip trace");
        if (ids.length > 10) throw new HttpError(400, "Send at most 10 leads at a time");
        if (!skipConfigured()) throw new SkipConfigError("Skip tracing is not set up yet. Add TRACERFY_API_KEY in Netlify.");
        const used = await monthUsed();
        if (used + ids.length * MAX_CREDITS_PER_LEAD > monthlyLimit()) {
          throw new HttpError(402, `Monthly skip-trace limit reached (${used} of ${monthlyLimit()} credits used). Raise SKIPTRACE_MONTHLY_CREDITS in Netlify to continue.`);
        }
        const idFormula = (xs: string[]) => `OR(${xs.map((x) => `RECORD_ID()='${x}'`).join(",")})`;
        const parcels = await list(T.parcels, { formula: idFormula(ids) });
        const ownerIds = [...new Set(parcels.map((p) => (p.fields.Owner || [])[0]).filter(Boolean))] as string[];
        const owners = ownerIds.length ? await list(T.owners, { formula: idFormula(ownerIds) }) : [];
        const ownerById = new Map(owners.map((o) => [o.id, o]));
        const results: any[] = [];
        const jobs: { parcel: any; owner: any; queries: Query[] }[] = [];
        // Owners who already have a phone (from an uploaded list) only need the Do Not Call check.
        const dncJobs: { parcel: any; owner: any; phone: string }[] = [];
        const seenOwner = new Set<string>();
        for (const p of parcels) {
          const o = ownerById.get((p.fields.Owner || [])[0]);
          const label = p.fields["Parcel Label"] || p.id;
          if (!o) { results.push({ parcelId: p.id, label, status: "Skipped", note: "No owner on this lead" }); continue; }
          if (buildingHold(p.fields)) { results.push({ parcelId: p.id, label, status: "Skipped", note: `Left out automatically: ${buildingHold(p.fields)}` }); continue; }
          if (buildingPending(p.fields)) { results.push({ parcelId: p.id, label, status: "Skipped", note: buildingPending(p.fields) }); continue; }
          if (o.fields["Opted Out"]) { results.push({ parcelId: p.id, label, status: "Skipped", note: "Owner opted out" }); continue; }
          if (seenOwner.has(o.id)) { results.push({ parcelId: p.id, label, status: "Skipped", note: "Same owner as another lead in this batch" }); continue; }
          if (o.fields["Skip Trace Status"] === "Clean - needs approval") { results.push({ parcelId: p.id, label, status: "Skipped", note: "Already checked, waiting for your approval" }); continue; }
          const dncNow = o.fields["DNC Status"] || "";
          if (o.fields.Phone && dncNow && dncNow !== "Not checked") { results.push({ parcelId: p.id, label, status: "Skipped", note: "Number already checked" }); continue; }
          if (o.fields.Phone) { seenOwner.add(o.id); dncJobs.push({ parcel: p, owner: o, phone: o.fields.Phone }); continue; }
          const queries = buildQueries(p.fields, o.fields);
          if (!queries.length) { results.push({ parcelId: p.id, label, status: "Skipped", note: "Needs a parcel ID with county and state, or a full mailing address" }); continue; }
          seenOwner.add(o.id);
          jobs.push({ parcel: p, owner: o, queries });
        }
        let credits = 0, hits = 0;
        // Search in rounds: every lead's first search together, then a deeper search only for the
        // leads that still have no one with a phone number.
        const picks: any[] = new Array(jobs.length).fill(null);
        const how: string[] = new Array(jobs.length).fill("");
        const HOW = (q: Query) => q.kind === "parcel" ? "parcel number" : q.find_owner ? `owner of ${q.address}, ${q.city}` : "owner's name and mailing address";
        for (let round = 0; round < 3; round++) {
          const todo = jobs.map((j, i) => i).filter((i) => !picks[i]?.phones?.length && jobs[i].queries[round]);
          if (!todo.length) break;
          const resps = await lookup(todo.map((i) => jobs[i].queries[round]));
          todo.forEach((i, k) => {
            credits += Number(resps[k]?.credits_deducted) || 0;
            const pk = pickPerson(resps[k]);
            if (pk && (pk.phones.length || !picks[i])) { picks[i] = pk; how[i] = HOW(jobs[i].queries[round]); }
          });
        }
        const checks = await dncCheck([...picks.flatMap((pk) => candidates(pk)), ...dncJobs.map((j) => j.phone)]);
        for (const c of checks.values()) credits += Number(c?.credits_deducted) || 0;
        const ownerUpdates: { id: string; fields: Record<string, any> }[] = [];
        const parcelUpdates: { id: string; fields: Record<string, any> }[] = [];
        jobs.forEach((j, i) => {
          const pk = picks[i];
          const v = decide(pk, checks);
          if (pk) hits++;
          const of = j.owner.fields;
          const f: Record<string, any> = { "Skip Trace Status": v.status, "Skip Trace Date": etToday };
          if (v.phone) {
            f.Phone = v.phone;
            f["Phone Source"] = "Paid skip trace";
            if (v.dnc) f["DNC Status"] = v.dnc;
            else if (v.phone !== of.Phone) f["DNC Status"] = "Not checked";
          }
          const others = otherPhonesText(pk, v.phone);
          if (others) f["Other Phones"] = others;
          if (pk?.emails?.[0]?.email && !of.Email) f.Email = pk.emails[0].email;
          const m = pk?.person?.mailing_address;
          if (m?.street && !of["Mailing Address"]) f["Mailing Address"] = [m.street, m.city, [m.state, m.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
          const notes: string[] = [];
          if (pk?.person?.deceased) notes.push("Skip trace: owner may be deceased.");
          if (pk?.person && how[i] && how[i] !== "parcel number") notes.push(`Skip trace found ${pk.person.full_name || [pk.person.first_name, pk.person.last_name].filter(Boolean).join(" ") || "a contact"} by searching the ${how[i]}${pk.person.property_owner ? "" : " (not listed as the owner: confirm who they are on the call)"}.`);
          if (pk?.others?.length) notes.push(`Skip trace also found: ${pk.others.join(", ")}.`);
          if (notes.length) f["Motivation Notes"] = [of["Motivation Notes"], `${etToday}: ${notes.join(" ")}`].filter(Boolean).join("\n");
          ownerUpdates.push({ id: j.owner.id, fields: f });
          if (pk?.person?.deceased) {
            const sig = new Set<string>(j.parcel.fields["Lead Signals"] || []);
            if (!sig.has("Probate / heirs")) { sig.add("Probate / heirs"); parcelUpdates.push({ id: j.parcel.id, fields: { "Lead Signals": [...sig] } }); }
          }
          results.push({ parcelId: j.parcel.id, label: j.parcel.fields["Parcel Label"] || j.parcel.id, status: v.status, phone: v.phone || "", deceased: !!pk?.person?.deceased });
        });
        for (const j of dncJobs) {
          const c = checks.get(digitsOf(j.phone));
          const label = j.parcel.fields["Parcel Label"] || j.parcel.id;
          if (!c) { results.push({ parcelId: j.parcel.id, label, status: "Skipped", note: "Do Not Call check didn't answer. Try again later." }); continue; }
          const status = c.litigator ? "Litigator" : c.is_clean === true && !c.national_dnc && !c.state_dnc ? "Clean - needs approval" : "DNC flagged";
          const f: Record<string, any> = { "Skip Trace Status": status, "Skip Trace Date": etToday };
          if (status === "Litigator") f["DNC Status"] = "Litigator flag";
          if (status === "DNC flagged") f["DNC Status"] = "On DNC list";
          ownerUpdates.push({ id: j.owner.id, fields: f });
          results.push({ parcelId: j.parcel.id, label, status, phone: j.phone, dncOnly: true });
        }
        await updateMany(T.owners, ownerUpdates);
        await updateMany(T.parcels, parcelUpdates);
        const sent = jobs.length + dncJobs.length;
        if (sent) {
          await create(T.skiplog, { Run: `${etToday} · ${sent} leads`, Date: etToday, "Leads Sent": sent, Hits: hits + dncJobs.length, "Credits Used": credits, "Run By": user.name });
        }
        return json({ results, credits, used: used + credits, limit: monthlyLimit() });
      }
    }

    // Bulk import: up to 100 rows per request (the browser sends a big file in chunks).
    if (resource === "import" && method === "POST") {
      const input = await body(req);
      const rows = Array.isArray(input.rows) ? input.rows : [];
      if (!rows.length) throw new HttpError(400, "No rows to import");
      if (rows.length > 100) throw new HttpError(400, "Send at most 100 rows at a time");
      const opts = {
        status: String(input.status || "New lead"),
        phoneSource: String(input.phoneSource || "Paid skip trace"),
        today: new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }),
        fileName: String(input.fileName || ""),
      };
      // Skip parcels already in Airtable (same county + parcel ID).
      const existing = await list(T.parcels, { fields: ["County", "APN / Parcel ID"], max: 20000 });
      const seen = new Set(existing.map((r) => dupKey(String(r.fields.County || ""), String(r.fields["APN / Parcel ID"] || ""))).filter(Boolean));
      const skipped: { line: number; reason: string }[] = [];
      const good: (CleanRow & { line: number })[] = [];
      for (const raw of rows) {
        const line = Number(raw?.line) || 0;
        const c = cleanRow(raw, opts);
        if (typeof c === "string") { skipped.push({ line, reason: c }); continue; }
        if (c.key && seen.has(c.key)) { skipped.push({ line, reason: "Already in your leads (same county and parcel ID)" }); continue; }
        if (c.key) seen.add(c.key);
        good.push({ ...c, line });
      }
      // One owner record per distinct owner name + mailing address in this batch.
      const ownerIdx = new Map<string, number>();
      const owners: Record<string, any>[] = [];
      for (const g of good) {
        if (!g.owner) continue;
        const k = `${g.owner["Owner Name"]}|${g.owner["Mailing Address"] || ""}`.toLowerCase();
        if (!ownerIdx.has(k)) { ownerIdx.set(k, owners.length); owners.push(g.owner); }
      }
      const madeOwners = owners.length ? await createMany(T.owners, owners) : [];
      const parcels = good.map((g) => {
        const f = { ...g.parcel };
        if (g.owner) {
          const k = `${g.owner["Owner Name"]}|${g.owner["Mailing Address"] || ""}`.toLowerCase();
          f.Owner = [madeOwners[ownerIdx.get(k)!].id];
        }
        return f;
      });
      // Price every new lead from your rates (a market value in the file is kept; the offer comes from your formula).
      const pc = parcels.length ? await loadPricing().catch(() => null) : null;
      let priced = 0;
      if (pc) for (const f of parcels) {
        const fromFile = Number(f["Est. Market Value"]) || undefined;
        if (f["Target Offer"]) continue;
        const est = priceLead(f, pc.rates, pc.settings, pc.buyers, pc.cfg, fromFile);
        if (est["Est. Market Value"]) { Object.assign(f, est); priced++; }
      }
      const made = parcels.length ? await createMany(T.parcels, parcels) : [];
      return json({ created: made.length, owners: madeOwners.length, skipped, priced, parcelIds: made.map((r: any) => r.id) });
    }
    if (resource === "parcels" && id && method === "GET") {
      const rec = await get(T.parcels, id);
      const ownerIds: string[] = rec.fields["Owner"] || [];
      const owners = await Promise.all(ownerIds.map((o) => get(T.owners, o)));
      return json({ record: rec, owners });
    }
    if (resource === "parcels" && id && method === "PATCH") {
      const fields = pick(await body(req), PARCEL_EDITABLE);
      if ("Est. Market Value" in fields || "Target Offer" in fields) fields["Price Source"] = SET_BY_YOU;
      const factKeys = Object.keys(fields).filter((k) => FACT_FIELDS.includes(k));
      const touchesPrice = factKeys.length || ["Acres", "County", "State"].some((k) => k in fields);
      let rec = await update(T.parcels, id, fields);
      if (factKeys.length) {
        const auto = String(rec.fields["Facts Source"] || "").split("\n").find((l: string) => !l.startsWith("Set by you:")) || null;
        rec = await update(T.parcels, id, { "Facts Source": sourceText(auto, [...setByYou(rec.fields["Facts Source"]), ...factKeys]) });
      }
      if (touchesPrice && !CLOSED_STAGES.includes(rec.fields.Status)) {
        const pc = await loadPricing();
        const d = changed(rec.fields, priceLead(rec.fields, pc.rates, pc.settings, pc.buyers, pc.cfg));
        if (Object.keys(d).length) rec = await update(T.parcels, id, d);
      }
      return json({ record: rec });
    }

    if (resource === "owners" && !id && method === "GET") {
      return json({ records: await list(T.owners, { sort: [{ field: "Owner Name" }] }) });
    }
    if (resource === "owners" && id && method === "PATCH") {
      const rec = await update(T.owners, id, pick(await body(req), OWNER_EDITABLE));
      return json({ record: rec });
    }

    // ===== Pricing: rates, settings, recalculate =====
    if (resource === "pricing") {
      if (!id && method === "GET") {
        const pc = await loadPricing();
        return json({ rates: pc.rates, settings: pc.settings, model: pc.cfg });
      }
      if (id === "settings" && method === "POST") {
        const b = await body(req);
        const pct = Number(b.offerPct), fee = Number(b.fee) || 0, feeMin = b.feeMin == null || b.feeMin === "" ? Math.min(FEE_FLOOR_DEFAULT, fee) : Number(b.feeMin) || 0;
        if (!(pct >= 0 && pct <= 100)) throw new HttpError(400, "Offer percentage must be between 0 and 100");
        if (fee < 0 || feeMin < 0) throw new HttpError(400, "Assignment fee can't be negative");
        if (feeMin > fee) throw new HttpError(400, "Your lowest fee can't be more than the fee you aim for");
        const { setRecs } = await loadPricing();
        for (const [name, value] of [["Offer %", pct], ["Assignment fee", fee], ["Lowest assignment fee", feeMin]] as const) {
          const row = setRecs.find((r) => r.fields.Name === name);
          row ? await update(T.settings, row.id, { Value: value }) : await create(T.settings, { Name: name, Value: value });
        }
        return json({ ok: true });
      }
      if (id === "rates" && method === "POST" && !sub) {
        const b = await body(req);
        const f = { County: String(b.County || "").trim().replace(/\s+county$/i, ""), State: String(b.State || "").trim().toUpperCase().slice(0, 2),
          "Min Acres": Number(b["Min Acres"]) || 0, "Max Acres": b["Max Acres"] === "" || b["Max Acres"] == null ? null : Number(b["Max Acres"]), "Price per Acre": Number(b["Price per Acre"]) };
        if (!(f["Price per Acre"] > 0)) throw new HttpError(400, "Enter a price per acre");
        if (!f.County && !f.State) throw new HttpError(400, "Enter a county or a state");
        if (f["Max Acres"] != null && f["Max Acres"] < f["Min Acres"]) throw new HttpError(400, "The 'to' acres must be bigger than the 'from' acres");
        const rec = await create(T.rates, { ...f, Rate: `${f.County ? f.County + " " : ""}${f.State} ${f["Min Acres"]}-${f["Max Acres"] ?? "+"} ac` });
        return json({ record: rec });
      }
      if (id === "model" && method === "POST") {
        const b = await body(req);
        const cfg = mergeConfig(b);
        for (const k of ["profitPct", "sellCostPct", "roomForError", "solarCap"] as const) if (!(cfg[k] >= 0 && cfg[k] <= 90)) throw new HttpError(400, "Percentages must be between 0 and 90");
        const { modelRow } = await loadPricing();
        const Config = JSON.stringify(cfg);
        modelRow ? await update(T.settings, modelRow.id, { Config }) : await create(T.settings, { Name: "Buyer model", Config });
        return json({ ok: true, model: cfg });
      }
      if (id === "rates" && sub && method === "DELETE") { await remove(T.rates, sub); return json({ ok: true }); }
      if (id === "rates" && sub && method === "PATCH") {
        const b = await body(req); const price = Number(b["Price per Acre"]);
        if (!(price > 0)) throw new HttpError(400, "Enter a price per acre");
        return json(await update(T.rates, sub, { "Price per Acre": price }));
      }
      // Reprices open leads a batch at a time, so it never runs into the time limit.
      // The app calls again with ?start=<next> until next is null, and adds up the counts.
      if (id === "recalc" && method === "POST") {
        const start = Math.max(0, Number(new URL(req.url).searchParams.get("start")) || 0);
        const [pc, recs] = await Promise.all([loadPricing(), list(T.parcels, { max: 50000 })]);
        const open = recs.filter((r) => !CLOSED_STAGES.includes(r.fields.Status)).sort((a, b) => a.id.localeCompare(b.id));
        const batch = open.slice(start, start + RECALC_BATCH);
        const ups: { id: string; fields: Record<string, any> }[] = []; let noRate = 0, mine = 0;
        for (const r of batch) {
          if (r.fields["Price Source"] === SET_BY_YOU) mine++;
          const out = priceLead(r.fields, pc.rates, pc.settings, pc.buyers, pc.cfg);
          if (needsPricing(r.fields) && !out["Est. Market Value"]) noRate++;
          const d = changed(r.fields, out);
          if (Object.keys(d).length) ups.push({ id: r.id, fields: d });
        }
        await updateMany(T.parcels, ups);
        const next = start + RECALC_BATCH < open.length ? start + RECALC_BATCH : null;
        return json({ updated: ups.length, noRate, setByYou: mine, next, total: open.length });
      }
    }

    // ===== Land facts: automatic lookups from public maps =====
    if (resource === "facts" && id === "candidates" && method === "GET") {
      return json({ parcelIds: await factsCandidates() });
    }
    // Two steps, each its own call to stay inside the 10-second limit: ?step=parcel (default), then ?step=land.
    if (resource === "facts" && id && id !== "candidates" && method === "POST") {
      const step = new URL(req.url).searchParams.get("step") || "parcel";
      const force = new URL(req.url).searchParams.get("force") === "1";
      const r = step === "parcel" ? await factsParcel(id, force) : await factsLand(id);
      return json(r);
    }

    // ===== Owner merging: one record per owner (same name and mailing address)
    if (resource === "owners" && id === "duplicates" && method === "GET") {
      const { plans, skipped } = planMerges(await list(T.owners, { fields: ["Owner Name", "Mailing Address", "Phone", "Email", "Contact Status", "DNC Status", "Skip Trace Status", "Opted Out", "Motivation Notes"], max: 20000 }));
      return json({ groups: plans.length, repeats: plans.reduce((n, p) => n + p.drop.length, 0), skipped });
    }
    if (resource === "owners" && id === "merge" && method === "POST") return json(await mergeOwners());

    // ===== State records scan: vacant acreage with out-of-state or heir owners, from NC's statewide parcel map =====
    if (resource === "statescan" && method === "GET") {
      const pc = await loadPricing();
      return json({ ...scanSettings(pc.setRecs), counties: SCAN_COUNTIES.map((c) => c.county) });
    }
    if (resource === "statescan" && method === "POST") {
      const input = await body(req);
      const pc = await loadPricing();
      const cur = scanSettings(pc.setRecs);
      if (input.minAcres != null || input.perCounty != null) {
        const next = scanSettings([{ fields: { Name: "State scan min acres", Value: input.minAcres ?? cur.minAcres } }, { fields: { Name: "State scan leads per county", Value: input.perCounty ?? cur.perCounty } }]);
        for (const [name, value] of [["State scan min acres", next.minAcres], ["State scan leads per county", next.perCounty]] as const) {
          const row = pc.setRecs.find((r) => r.fields.Name === name);
          if (row) await update(T.settings, row.id, { Value: value }); else await create(T.settings, { Name: name, Value: value });
        }
        if (!input.run) return json(next);
      }
      const county = String(input.county || "");
      if (!SCAN_COUNTIES.some((c) => c.county === county)) throw new HttpError(400, "Pick a county");
      return json(await runStateScan(county, input.batch != null ? Number(input.batch) : undefined));
    }

    // ===== Fieldwork leads: Yahseh's cleanup customers, separate from land leads (manager only) =====
    if (resource === "fwleads") {
      if (!id && method === "GET") return json({ records: await list(T.fieldwork, { sort: [{ field: "Business" }] }) });
      if (id === "lookup" && method === "POST") {
        const b = await body(req);
        const [link, site, found] = await Promise.all([b.link ? readLink(String(b.link)) : {}, b.website ? readWebsite(String(b.website)) : {}, b.name ? findBusiness(String(b.name), String(b.address || "")) : {}]);
        return json({ link, site, found });
      }
      const fwInput = async () => {
        const f = pick(await body(req), FW_FIELDS);
        for (const k of ["Website", "Google Link"]) if (f[k] && !/^https?:\/\//i.test(String(f[k]))) throw new HttpError(400, `${k} should start with https://`);
        return f;
      };
      if (!id && method === "POST") {
        const f = await fwInput();
        if (!String(f.Business || "").trim()) throw new HttpError(400, "Add the business name");
        const k = leadKey(f);
        const dup = (await list(T.fieldwork, { fields: ["Business", "Address", "Phone"] })).find((r) => { const o = leadKey(r.fields); return (k.phone && o.phone === k.phone) || o.place === k.place; });
        if (dup) throw new HttpError(409, `You already have this one: ${dup.fields.Business}`);
        return json({ record: await create(T.fieldwork, { Status: "New", ...f }) });
      }
      if (/^rec[A-Za-z0-9]{14}$/.test(id || "") && method === "PATCH") {
        const f = await fwInput();
        if ("Business" in f && !String(f.Business || "").trim()) throw new HttpError(400, "Add the business name");
        return json({ record: await update(T.fieldwork, id, f) });
      }
    }

    if (resource === "buyers" && !id && method === "GET") {
      return json({ records: await list(T.buyers, { sort: [{ field: "Buyer Type" }] }) });
    }
    if (resource === "buyers" && !id && method === "POST") {
      return json({ record: await create(T.buyers, pick(await body(req), BUYER_EDITABLE)) });
    }
    if (resource === "buyers" && id && method === "PATCH") {
      return json({ record: await update(T.buyers, id, pick(await body(req), BUYER_EDITABLE)) });
    }

    if (resource === "matches" && !id && method === "GET") {
      return json({ records: await list(T.matches, {}) });
    }
    if (resource === "matches" && !id && method === "POST") {
      const b = await body(req);
      if (!b.parcelId || !b.buyerId) throw new HttpError(400, "Pick a parcel and a buyer");
      const [p, bu] = await Promise.all([get(T.parcels, b.parcelId), get(T.buyers, b.buyerId)]);
      const rec = await create(T.matches, {
        "Match": `${p.fields["Parcel Label"] || "Parcel"} -> ${bu.fields["Buyer Name"] || "Buyer"}`,
        "Match Status": "Candidate",
        "Parcel": [b.parcelId],
        "Buyer": [b.buyerId],
      });
      return json({ record: rec });
    }
    if (resource === "matches" && id && method === "PATCH") {
      const b = await body(req);
      return json({ record: await update(T.matches, id, pick(b, ["Match Status", "Date Sent", "Buyer Feedback"])) });
    }

    if (resource === "sources" && method === "GET") {
      return json({ records: await list(T.sources, {}) });
    }
    if (resource === "scanlog" && !id && method === "GET") {
      return json({ records: await list(T.scanlog, { sort: [{ field: "Run Date", direction: "desc" }], max: 50 }) });
    }
    if (resource === "scanlog" && id && method === "PATCH") {
      const b = await body(req);
      return json({ record: await update(T.scanlog, id, { "Manual Pulls Done": !!b.done }) });
    }
    if (resource === "counties" && method === "GET") {
      return json({ records: await list(T.counties, {}) });
    }
    if (resource === "outreach" && method === "POST") {
      const b = await body(req);
      return json({
        record: await create(T.outreach, pick(b, ["Entry", "Date", "Channel", "Outcome", "Next Follow-up", "Notes", "Owner", "Parcel"])),
      });
    }

    // --- Team: access codes (manager only; enforced above)
    if (resource === "users") {
      const freshCode = async () => {
        for (let i = 0; i < 8; i++) {
          const code = newCode();
          const same = await list(T.team, { formula: `{Code ID}='${codeId(code)}'`, fields: ["Code ID", "Code Hash"] });
          if (!same.some((r) => r.fields["Code ID"] === codeId(code) && checkCode(code, r.fields["Code Hash"]))) return code;
        }
        throw new HttpError(500, "Could not make a unique code. Try again.");
      };
      // A code you choose: at least 10 letters/numbers, not the setup code, not already in use.
      const ownCode = async (raw: unknown, exceptId?: string) => {
        const code = normalizeCode(raw);
        if (code.length < 10) throw new HttpError(400, "Make the code at least 10 letters or numbers long.");
        if (isSetupCode(code)) throw new HttpError(400, "That's the setup code. Pick a different one.");
        const same = await list(T.team, { formula: `{Code ID}='${codeId(code)}'`, fields: ["Code ID", "Code Hash"] });
        if (same.some((r) => r.id !== exceptId && r.fields["Code ID"] === codeId(code) && checkCode(code, r.fields["Code Hash"]))) {
          throw new HttpError(409, "Another login already uses that code. Pick a different one.");
        }
        return code;
      };
      if (!id && method === "GET") {
        const rows = await list(T.team, { fields: ["Name", "Role", "Active", "Last Login", "Shared"], sort: [{ field: "Name" }] });
        return json({ me: user!.id, users: rows.map((r) => ({ id: r.id, name: r.fields.Name || "", role: r.fields.Role || "caller", active: !!r.fields.Active, shared: !!r.fields.Shared, lastLogin: r.fields["Last Login"] || null })) });
      }
      if (!id && method === "POST") {
        const b = await body(req);
        const name = String(b.name || "").trim().slice(0, 60);
        if (!name) throw new HttpError(400, "Type the person's name");
        const code = b.code ? await ownCode(b.code) : await freshCode();
        await create(T.team, { Name: name, Role: b.role === "manager" ? "manager" : "caller", Active: true, Shared: !!b.shared, "Code ID": codeId(code), "Code Hash": hashCode(code) });
        return json({ ok: true, name, code: b.code ? String(b.code).trim() : code });
      }
      if (id && /^rec[A-Za-z0-9]{14}$/.test(id) && method === "POST") {
        const b = await body(req);
        const row = await get(T.team, id);
        if (sub === "code") {
          const code = b.code ? await ownCode(b.code, id) : await freshCode();
          await update(T.team, id, { "Code ID": codeId(code), "Code Hash": hashCode(code), Active: true });
          return json({ ok: true, name: row.fields.Name, code: b.code ? String(b.code).trim() : code });
        }
        if (sub === "role") {
          if (!["manager", "caller"].includes(b.role)) throw new HttpError(400, "Role must be manager or caller");
          if (id === user!.id && b.role !== "manager") throw new HttpError(409, "You can't remove your own manager access.");
          await update(T.team, id, { Role: b.role });
          return json({ ok: true, note: "Takes effect within a minute." });
        }
        if (sub === "active") {
          if (id === user!.id && !b.active) throw new HttpError(409, "You can't turn off your own access.");
          await update(T.team, id, { Active: !!b.active });
          return json({ ok: true });
        }
      }
    }

    throw new HttpError(404, "Not found");
  } catch (err: any) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    if (err?.status === 400) return json({ error: err.message }, 400);
    if (err instanceof ConfigError) return json({ error: err.message, setup: true }, 503);
    if (err instanceof SkipConfigError) return json({ error: err.message, skipSetup: true }, 503);
    if (err instanceof SkipApiError) return json({ error: err.message }, err.status);
    if (err instanceof OutreachError) return json({ error: err.message }, err.status);
    console.error(err);
    return json({ error: err?.message || "Something went wrong" }, 500);
  }
};

export const config: Config = { path: "/api/*" };
