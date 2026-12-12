import type { Config, Context } from "@netlify/functions";
import { getUser, admin } from "@netlify/identity";
import { T, list, get, update, create, createMany, q, ConfigError } from "../../lib/airtable.mts";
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
      });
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
    console.error(err);
    return json({ error: err?.message || "Something went wrong" }, 500);
  }
};

export const config: Config = { path: "/api/*" };
