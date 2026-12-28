// Thin Airtable REST client. Runs only inside Netlify Functions.
// The token never leaves the server.

export const T = {
  parcels: "tbl95ljz29pzmCOYU",
  owners: "tblG2XwXNuby6fU8W",
  buyers: "tbllhqenJ3Flre8mE",
  matches: "tbln9LL0Fe0iKDLQu",
  outreach: "tblEKarT8JFwGYO5G",
  sources: "tblzpEHQgHBlzSlpO",
  counties: "tblaH6TliweNqHd9x",
  scanlog: "tblYeq0eM468QV6Mc",
  skiplog: "tblWhQs6qC0bMcsUI",
  team: "tblxMlUGPvbiKhDNw",
  rates: "tblwJnKjqJ3CaD4x9",
  settings: "tbl1HQtDkJiLXLLzW",
  fieldwork: "tbl1hJPqv7vAAo0mD",
} as const;

export class ConfigError extends Error {}

function env() {
  const token = process.env.AIRTABLE_TOKEN;
  const base = process.env.AIRTABLE_BASE_ID;
  if (!token || !base) throw new ConfigError("Airtable is not connected yet");
  return { token, base };
}

export type Rec = { id: string; createdTime?: string; fields: Record<string, any> };

let lastCall = 0;
async function throttle() {
  // Airtable allows 5 requests/sec per base. Keep a small gap.
  const wait = lastCall + 220 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
}

async function call(path: string, init: RequestInit = {}): Promise<any> {
  const { token, base } = env();
  for (let attempt = 0; attempt < 3; attempt++) {
    await throttle();
    // Never wait more than 8 seconds on Airtable: a stuck request would hold the whole page.
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 8000);
    const res = await fetch(`https://api.airtable.com/v0/${base}/${path}`, {
      ...init, signal: ctl.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
    });
    if (res.status === 429) {
      clearTimeout(timer);
      if (attempt === 2) throw new Error("Airtable is busy right now; try again in a minute");
      await new Promise((r) => setTimeout(r, 1100 * (attempt + 1)));
      continue;
    }
    const body = await res.json().catch(() => ({})).finally(() => clearTimeout(timer));
    if (!res.ok) {
      const msg = body?.error?.message || body?.error?.type || res.statusText;
      throw new Error(`Airtable ${res.status}: ${msg}`);
    }
    return body;
  }
  throw new Error("Airtable is busy, try again in a moment");
}

export async function list(
  table: string,
  opts: { formula?: string; fields?: string[]; sort?: { field: string; direction?: "asc" | "desc" }[]; max?: number } = {},
): Promise<Rec[]> {
  const out: Rec[] = [];
  let offset: string | undefined;
  const max = opts.max ?? 50000; // no silent cut-off as the lists grow
  do {
    const p = new URLSearchParams();
    if (opts.formula) p.set("filterByFormula", opts.formula);
    opts.fields?.forEach((f) => p.append("fields[]", f));
    opts.sort?.forEach((s, i) => {
      p.set(`sort[${i}][field]`, s.field);
      p.set(`sort[${i}][direction]`, s.direction || "asc");
    });
    p.set("pageSize", "100");
    if (offset) p.set("offset", offset);
    const body = await call(`${table}?${p.toString()}`);
    out.push(...(body.records || []));
    offset = body.offset;
  } while (offset && out.length < max);
  return out;
}

export async function get(table: string, id: string): Promise<Rec> {
  return call(`${table}/${encodeURIComponent(id)}`);
}

export async function update(table: string, id: string, fields: Record<string, any>): Promise<Rec> {
  const body = await call(table, {
    method: "PATCH",
    body: JSON.stringify({ records: [{ id, fields }], typecast: true }),
  });
  return body.records[0];
}

export async function create(table: string, fields: Record<string, any>): Promise<Rec> {
  const body = await call(table, {
    method: "POST",
    body: JSON.stringify({ records: [{ fields }], typecast: true }),
  });
  return body.records[0];
}

// Create many records, 10 per request (Airtable's limit). Returns them in input order.
export async function createMany(table: string, rows: Record<string, any>[]): Promise<Rec[]> {
  const out: Rec[] = [];
  for (let i = 0; i < rows.length; i += 10) {
    const body = await call(table, {
      method: "POST",
      body: JSON.stringify({ records: rows.slice(i, i + 10).map((fields) => ({ fields })), typecast: true }),
    });
    out.push(...body.records);
  }
  return out;
}

// Update many records, 10 per request.
export async function updateMany(table: string, rows: { id: string; fields: Record<string, any> }[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 10) {
    await call(table, { method: "PATCH", body: JSON.stringify({ records: rows.slice(i, i + 10), typecast: true }) });
  }
}

// Delete many records, 10 per request (Airtable's limit).
export async function removeMany(table: string, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 10) await call(`${table}?${ids.slice(i, i + 10).map((id) => `records[]=${encodeURIComponent(id)}`).join("&")}`, { method: "DELETE" });
}

export async function remove(table: string, id: string): Promise<void> {
  await call(`${table}?records[]=${encodeURIComponent(id)}`, { method: "DELETE" });
}

// Escape a string for use inside an Airtable formula string literal.
export function q(s: string) {
  return `'${String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}
