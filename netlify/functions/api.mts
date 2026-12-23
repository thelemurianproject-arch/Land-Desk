import type { Config, Context } from "@netlify/functions";
import { getUser, admin } from "@netlify/identity";
import { timingSafeEqual } from "node:crypto";
import { T, list, get, update, create, createMany, updateMany, q, ConfigError } from "../../lib/airtable.mts";
import {
  SkipConfigError, SkipApiError, skipConfigured, monthlyLimit, MAX_CREDITS_PER_LEAD,
  lookup, dncCheck, buildQuery, pickPerson, candidates, decide, otherPhonesText, type Query,
} from "../../lib/skiptrace.mts";
import {
  OutreachError, mailConfigured, mailMonthlyLimit, textingEnabled, textingConfigured, textHoursOK,
  textDue, textBody, sendText, toE164, todayET as todayET2, ACTIVE_STAGES,
} from "../../lib/outreach.mts";
import { runMail, findDueMail, mailMonthUsed } from "../../lib/mailrun.mts";
import { cleanRow, dupKey, type CleanRow } from "../../lib/importlead.mts";
import {
  CALLER_READ, PARCEL_EDITABLE, OWNER_EDITABLE, BUYER_EDITABLE,
  pick, roleOf, buildCallLog,
} from "../../lib/policy.mts";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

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

export default async (req: Request, _context: Context) => {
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

    const user = await getUser();
    const role = roleOf(user, process.env.MANAGER_EMAIL);

    // --- Public-ish: who am I + setup status
    if (resource === "me") {
      return json({
        user: user ? { id: user.id, email: user.email, name: user.name || user.email } : null,
        role,
        company: process.env.COMPANY_NAME || "[Company]",
        callback: process.env.CALLBACK_NUMBER || "[callback number]",
        missing: missingEnv(),
        setupAvailable: (process.env.SETUP_CODE || "").length >= 12 && !!process.env.MANAGER_EMAIL,
      });
    }

    // --- One-time manager setup without email (needs SETUP_CODE set in Netlify)
    if (resource === "setup" && method === "POST") {
      const code = process.env.SETUP_CODE || "";
      const email = (process.env.MANAGER_EMAIL || "").trim().toLowerCase();
      if (code.length < 12 || !email) throw new HttpError(403, "Setup is turned off. Add a SETUP_CODE (12+ characters) in Netlify first.");
      const b = await body(req);
      const given = String(b.code || "");
      const ok = given.length === code.length && timingSafeEqual(Buffer.from(given), Buffer.from(code));
      if (!ok) { await new Promise((r) => setTimeout(r, 1500)); throw new HttpError(403, "That setup code is not right."); }
      const password = String(b.password || "");
      if (password.length < 10) throw new HttpError(400, "Use a password of at least 10 characters.");
      let existing: any = null;
      for (let page = 1; page <= 10 && !existing; page++) {
        const batch = await admin.listUsers({ page, perPage: 100 });
        existing = batch.find((u) => String(u.email || "").toLowerCase() === email);
        if (batch.length < 100) break;
      }
      if (existing) await admin.updateUser(existing.id, { password, confirm: true, app_metadata: { roles: ["manager"] } });
      else await admin.createUser({ email, password, data: { app_metadata: { roles: ["manager"] } } });
      return json({ ok: true, email });
    }

    if (!user || !role) throw new HttpError(401, "Please log in");
    const isManager = role === "manager";
    const needManager = () => { if (!isManager) throw new HttpError(403, "Manager only"); };

    // --- Dial Queue (callers and manager)
    if (resource === "queue" && method === "GET") {
      const recs = await list(T.parcels, {
        formula: `{Dial Status}='READY'`,
        fields: [...CALLER_READ, "Call Priority"],
        sort: [{ field: "Call Priority", direction: "desc" }],
        max: 300,
      });
      return json({
        records: recs.map((r) => ({ id: r.id, fields: pick(r.fields, CALLER_READ) })),
      });
    }

    // --- Log a call (callers and manager)
    if (resource === "call" && id && method === "POST") {
      const input = await body(req);
      const rec = await get(T.parcels, id);
      const f = rec.fields;
      // Callers may only log calls on leads that are callable right now.
      if (!isManager && f["Dial Status"] !== "READY") {
        throw new HttpError(409, "This lead is no longer in the Dial Queue. Refresh and take the next one.");
      }
      const fields = buildCallLog(f, { ...input, caller: user.name || user.email }, new Date());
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

    // ===== Everything below is manager-only =====
    needManager();

    if (resource === "parcels" && !id && method === "GET") {
      const recs = await list(T.parcels, { sort: [{ field: "Call Priority", direction: "desc" }] });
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
        return json(await runMail(8, user.email || "manager"));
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
        await create(T.outreach, { Entry: `Text ${d.number}/2 · ${o.fields["Owner Name"] || ""}`.slice(0, 100), Date: today, Channel: "Text", Owner: [o.id], Parcel: [p.id], Notes: `Sent by ${user.email}: ${text}` });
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
        await create(T.outreach, { Entry: `Text reply sent · ${o.fields["Owner Name"] || ""}`.slice(0, 100), Date: today, Channel: "Text", Owner: [o.id], Notes: `Sent by ${user.email}: ${text}` });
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
          formula: `AND({Phone}='', OR({Skip Trace Status}='', {Skip Trace Status}='Not traced'), NOT({Opted Out}))`,
          fields: ["Owner Name"],
        });
        const want = new Set(owners.map((o) => o.id));
        const parcels = await list(T.parcels, { fields: ["Owner", "APN / Parcel ID", "Status"] });
        const byOwner = new Map<string, any>();
        for (const p of parcels) {
          if (p.fields.Status === "Dead / pass") continue;
          const oid = (p.fields.Owner || [])[0];
          if (!oid || !want.has(oid)) continue;
          const cur = byOwner.get(oid);
          if (!cur || (!cur.fields["APN / Parcel ID"] && p.fields["APN / Parcel ID"])) byOwner.set(oid, p);
        }
        return json({ parcelIds: [...byOwner.values()].map((p) => p.id) });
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
        const jobs: { parcel: any; owner: any; query: Query }[] = [];
        const seenOwner = new Set<string>();
        for (const p of parcels) {
          const o = ownerById.get((p.fields.Owner || [])[0]);
          const label = p.fields["Parcel Label"] || p.id;
          if (!o) { results.push({ parcelId: p.id, label, status: "Skipped", note: "No owner on this lead" }); continue; }
          if (o.fields["Opted Out"]) { results.push({ parcelId: p.id, label, status: "Skipped", note: "Owner opted out" }); continue; }
          if (seenOwner.has(o.id)) { results.push({ parcelId: p.id, label, status: "Skipped", note: "Same owner as another lead in this batch" }); continue; }
          const query = buildQuery(p.fields, o.fields);
          if (!query) { results.push({ parcelId: p.id, label, status: "Skipped", note: "Needs a parcel ID with county and state, or a full mailing address" }); continue; }
          seenOwner.add(o.id);
          jobs.push({ parcel: p, owner: o, query });
        }
        let credits = 0, hits = 0;
        const resps = jobs.length ? await lookup(jobs.map((j) => j.query)) : [];
        const picks = resps.map((r) => { credits += Number(r?.credits_deducted) || 0; return pickPerson(r); });
        const checks = await dncCheck(picks.flatMap((pk) => candidates(pk)));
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
          if (pk?.others?.length) notes.push(`Skip trace also found: ${pk.others.join(", ")}.`);
          if (notes.length) f["Motivation Notes"] = [of["Motivation Notes"], `${etToday}: ${notes.join(" ")}`].filter(Boolean).join("\n");
          ownerUpdates.push({ id: j.owner.id, fields: f });
          if (pk?.person?.deceased) {
            const sig = new Set<string>(j.parcel.fields["Lead Signals"] || []);
            if (!sig.has("Probate / heirs")) { sig.add("Probate / heirs"); parcelUpdates.push({ id: j.parcel.id, fields: { "Lead Signals": [...sig] } }); }
          }
          results.push({ parcelId: j.parcel.id, label: j.parcel.fields["Parcel Label"] || j.parcel.id, status: v.status, phone: v.phone || "", deceased: !!pk?.person?.deceased });
        });
        await updateMany(T.owners, ownerUpdates);
        await updateMany(T.parcels, parcelUpdates);
        if (jobs.length) {
          await create(T.skiplog, { Run: `${etToday} · ${jobs.length} leads`, Date: etToday, "Leads Sent": jobs.length, Hits: hits, "Credits Used": credits, "Run By": user.email || "" });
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
      const made = parcels.length ? await createMany(T.parcels, parcels) : [];
      return json({ created: made.length, owners: madeOwners.length, skipped });
    }
    if (resource === "parcels" && id && method === "GET") {
      const rec = await get(T.parcels, id);
      const ownerIds: string[] = rec.fields["Owner"] || [];
      const owners = await Promise.all(ownerIds.map((o) => get(T.owners, o)));
      return json({ record: rec, owners });
    }
    if (resource === "parcels" && id && method === "PATCH") {
      const fields = pick(await body(req), PARCEL_EDITABLE);
      const rec = await update(T.parcels, id, fields);
      return json({ record: rec });
    }

    if (resource === "owners" && !id && method === "GET") {
      return json({ records: await list(T.owners, { sort: [{ field: "Owner Name" }] }) });
    }
    if (resource === "owners" && id && method === "PATCH") {
      const rec = await update(T.owners, id, pick(await body(req), OWNER_EDITABLE));
      return json({ record: rec });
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

    // --- Users and roles (Netlify Identity admin API)
    if (resource === "users" && !id && method === "GET") {
      const users = await admin.listUsers();
      return json({
        users: users.map((u) => ({
          id: u.id, email: u.email, name: u.name, roles: u.roles || [],
          lastSignInAt: u.lastSignInAt, invitedAt: u.invitedAt, confirmedAt: u.confirmedAt,
        })),
      });
    }
    if (resource === "users" && !id && method === "POST") {
      const b = await body(req);
      const email = String(b.email || "").trim().toLowerCase();
      const password = String(b.password || "");
      const newRole = b.role === "manager" ? "manager" : "caller";
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, "Enter a valid email address");
      if (password.length < 10) throw new HttpError(400, "Temporary password must be at least 10 characters");
      try {
        await admin.createUser({ email, password, data: { app_metadata: { roles: [newRole] } } });
      } catch (e: any) {
        throw new HttpError(409, /exist|already/i.test(String(e?.message)) ? "Someone with that email already has an account." : `Could not create the account: ${e?.message || "unknown error"}`);
      }
      return json({ ok: true });
    }
    if (resource === "users" && id && sub === "role" && method === "POST") {
      const b = await body(req);
      if (!["manager", "caller"].includes(b.role)) throw new HttpError(400, "Role must be manager or caller");
      await admin.updateUser(id, { app_metadata: { roles: [b.role] } });
      return json({ ok: true, note: "Takes effect the next time this person logs in." });
    }

    throw new HttpError(404, "Not found");
  } catch (err: any) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    if (err instanceof ConfigError) return json({ error: err.message, setup: true }, 503);
    if (err instanceof SkipConfigError) return json({ error: err.message, skipSetup: true }, 503);
    if (err instanceof SkipApiError) return json({ error: err.message }, err.status);
    if (err instanceof OutreachError) return json({ error: err.message }, err.status);
    console.error(err);
    return json({ error: err?.message || "Something went wrong" }, 500);
  }
};

export const config: Config = { path: "/api/*" };
