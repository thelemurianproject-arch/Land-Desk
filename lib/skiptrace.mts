// Skip-trace agent: Tracerfy instant lookups + DNC double-check.
// The API key lives only in Netlify (TRACERFY_API_KEY) and never reaches the browser.

const BASE = "https://tracerfy.com";

export class SkipConfigError extends Error {}
export class SkipApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export const skipConfigured = () => Boolean(process.env.TRACERFY_API_KEY);
export const monthlyLimit = () => Number(process.env.SKIPTRACE_MONTHLY_CREDITS) || 2500;
// Worst case per lead: up to 3 owner searches x 5 (each only charged when it finds someone)
// + up to 2 DNC checks x 5.
export const MAX_CREDITS_PER_LEAD = 25;

async function tf(path: string, payload: unknown): Promise<any> {
  const key = process.env.TRACERFY_API_KEY;
  if (!key) throw new SkipConfigError("Skip tracing is not set up yet. Add TRACERFY_API_KEY in Netlify.");
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${BASE}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.status === 429 && attempt === 0) { await new Promise((r) => setTimeout(r, 2000)); continue; }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = body?.error || body?.detail || res.statusText;
      if (res.status === 401) throw new SkipApiError(502, "Tracerfy rejected the API key. Check TRACERFY_API_KEY in Netlify.");
      if (res.status === 402) throw new SkipApiError(402, `Tracerfy says there aren't enough credits${msg && msg !== res.statusText ? ` ("${String(msg).slice(0, 160)}")` : ""}. Check the balance on the same Tracerfy account as the API key.`);
      throw new SkipApiError(502, `Tracerfy error ${res.status}: ${msg}`);
    }
    return body;
  }
  throw new SkipApiError(429, "Tracerfy is busy. Try again in a minute.");
}

// Array requests (up to 15) may come back as an array or wrapped; normalise to an array in input order.
const asList = (r: any): any[] => (Array.isArray(r) ? r : Array.isArray(r?.results) ? r.results : Array.isArray(r?.data) ? r.data : [r]);

export type Query =
  | { kind: "parcel"; parcel_id: string; county: string; state: string }
  | { kind: "address"; address: string; city: string; state: string; zip?: string; find_owner: boolean; first_name?: string; last_name?: string };

export async function lookup(queries: Query[]): Promise<any[]> {
  const out: any[] = new Array(queries.length).fill(null);
  for (const kind of ["parcel", "address"] as const) {
    const idx = queries.map((q, i) => (q.kind === kind ? i : -1)).filter((i) => i >= 0);
    for (let s = 0; s < idx.length; s += 15) {
      const part = idx.slice(s, s + 15);
      const items = part.map((i) => { const { kind: _k, ...rest } = queries[i] as any; return rest; });
      const res = asList(await tf(kind === "parcel" ? "/v1/api/trace/parcel/lookup/" : "/v1/api/trace/lookup/", items.length === 1 ? items[0] : items));
      part.forEach((qi, j) => { out[qi] = res[j] ?? null; });
    }
  }
  return out;
}

export async function dncCheck(phones: string[]): Promise<Map<string, any>> {
  const map = new Map<string, any>();
  const uniq = [...new Set(phones.map(digits).filter((p) => p.length === 10))];
  for (let s = 0; s < uniq.length; s += 15) {
    const part = uniq.slice(s, s + 15);
    const res = asList(await tf("/v2/api/dnc/lookup/", part.length === 1 ? { phone: part[0] } : part.map((phone) => ({ phone }))));
    part.forEach((p, j) => {
      const r = res.find((x: any) => digits(x?.phone) === p) ?? res[j];
      if (r) map.set(p, r);
    });
  }
  return map;
}

// ---------- pure helpers (unit-tested) ----------

export function digits(v: unknown) {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  return d;
}
export const fmtPhone = (v: unknown) => { const d = digits(v); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : ""; };

// "12 Oak Rd, Smithfield, NC 27577" -> parts. Returns null when it can't be split safely.
export function splitAddress(s: unknown): { address: string; city: string; state: string; zip?: string } | null {
  let parts = String(s ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  // "3316 Trenton St, Florence SC 29501-7340": city, state and ZIP in the last part
  if (parts.length === 2) {
    const m2 = parts[1].match(/^(.*\S)\s+([A-Za-z]{2})\s*(\d{5})?(?:-\d{4})?$/);
    if (m2) parts = [parts[0], m2[1], `${m2[2]} ${m2[3] || ""}`.trim()];
  }
  if (parts.length < 3) return null;
  const m = parts[parts.length - 1].match(/^([A-Za-z]{2})\s*(\d{5})?/);
  if (!m) return null;
  return { address: parts.slice(0, -2).join(", "), city: parts[parts.length - 2], state: m[1].toUpperCase(), zip: m[2] };
}

export function splitName(name: string): { first_name: string; last_name: string } | null {
  const n = name.replace(/\s+/g, " ").trim();
  if (!n || /\b(LLC|INC|CORP|TRUST|ESTATE|HEIRS|COMPANY|LP|LTD|BANK|CHURCH)\b/i.test(n)) return null;
  if (n.includes(",")) { const [last, rest] = n.split(",").map((x) => x.trim()); const first = (rest || "").split(" ")[0]; return first && last ? { first_name: first, last_name: last } : null; }
  const w = n.split(" ").filter((x) => !/^(JR|SR|II|III|IV)\.?$/i.test(x));
  return w.length >= 2 ? { first_name: w[0], last_name: w[w.length - 1] } : null;
}

// Owners that aren't a person: skip tracing by name finds nothing for these, so search for whoever
// owns or uses their mailing address instead (often the pastor, an officer or a family member).
export const isOrg = (name: string, type?: string) =>
  /LLC|company|trust|estate|church|government/i.test(String(type || "")) ||
  /\b(LLC|L\.L\.C|INC|CORP|CORPORATION|CO|COMPANY|TRUST|TRUSTEES?|ESTATE|HEIRS|LP|LLP|LTD|BANK|CHURCH|MINISTRIES|MINISTRY|TEMPLE|CHAPEL|FELLOWSHIP|ASSOCIATION|ASSN|PARTNERS|PARTNERSHIP|HOLDINGS|PROPERTIES|INVESTMENTS|FARMS?|ENTERPRISES|FOUNDATION|COUNTY|CITY OF|STATE OF|BOARD)\b/i.test(String(name || ""));

// Every way to search for this owner, best first. The lookup stops at the first one that finds
// someone with a phone number, so a deeper search only runs (and only costs) when the first misses.
// 1. a person owner: by name at their mailing address
// 2. whoever owns their mailing address (for churches, companies and trusts this finds a real person)
// 3. the land's parcel number (finds people tied to the land itself)
// 4. whoever owns the land's own street address
export function buildQueries(p: Record<string, any>, o: Record<string, any>): Query[] {
  const out: Query[] = [];
  const apn = String(p["APN / Parcel ID"] || "").trim();
  const county = String(p.County || "").trim();
  const state = String(p.State || "").trim().toUpperCase();
  const mail = splitAddress(o["Mailing Address"]);
  const org = isOrg(String(o["Owner Name"] || ""), o["Owner Type"]);
  const name = org ? null : splitName(String(o["Owner Name"] || ""));
  if (mail && name) out.push({ kind: "address", ...mail, find_owner: false, ...name });
  if (mail) out.push({ kind: "address", ...mail, find_owner: true });
  if (apn && county && /^[A-Z]{2}$/.test(state)) out.push({ kind: "parcel", parcel_id: apn, county, state });
  const locRaw = String(p["Location / Address"] || "");
  if (/^\d+[A-Za-z]?\s+\S/.test(locRaw.trim()) && !/\bACS?\b|\bACRES?\b/i.test(locRaw)) {
    const loc = splitAddress(`${locRaw}${state && !/,\s*[A-Z]{2}\b/.test(locRaw) ? ", " + state : ""}`);
    if (loc && !(mail && loc.address.toUpperCase() === mail.address.toUpperCase())) out.push({ kind: "address", ...loc, find_owner: true });
  }
  return out.slice(0, 3);
}

// Pick the best way to search: parcel ID first (best for land), then the owner by name at their
// mailing address, then whoever owns the property address.
export function buildQuery(p: Record<string, any>, o: Record<string, any>): Query | null {
  const apn = String(p["APN / Parcel ID"] || "").trim();
  const county = String(p.County || "").trim();
  const state = String(p.State || "").trim().toUpperCase();
  if (apn && county && /^[A-Z]{2}$/.test(state)) return { kind: "parcel", parcel_id: apn, county, state };
  const mail = splitAddress(o["Mailing Address"]);
  const name = splitName(String(o["Owner Name"] || ""));
  if (mail && name) return { kind: "address", ...mail, find_owner: false, ...name };
  if (mail) return { kind: "address", ...mail, find_owner: true };
  const loc = splitAddress(`${p["Location / Address"] || ""}${state && !/,\s*[A-Z]{2}\b/.test(String(p["Location / Address"] || "")) ? ", " + state : ""}`);
  if (loc) return { kind: "address", ...loc, find_owner: true };
  return null;
}

const isMobile = (t: unknown) => /mobile|wireless|cell/i.test(String(t || ""));

// From one lookup response: the owner person and their phones, best first.
export function pickPerson(resp: any) {
  const persons: any[] = Array.isArray(resp?.persons) ? resp.persons : [];
  if (!resp?.hit || !persons.length) return null;
  const callable = (x: any) => (Array.isArray(x?.phones) ? x.phones : []).filter((ph: any) => !ph.dnc && !ph.tcpa).length;
  const withPhones = persons.filter((x) => Array.isArray(x?.phones) && x.phones.length && !x.deceased);
  const person = persons.find((x) => x?.property_owner && Array.isArray(x.phones) && x.phones.length)
    || [...withPhones].sort((a, b) => callable(b) - callable(a))[0]
    || persons.find((x) => x?.property_owner) || persons[0];
  const phones = (Array.isArray(person.phones) ? person.phones : [])
    .map((ph: any) => ({ ...ph, number: fmtPhone(ph.number) }))
    .filter((ph: any) => ph.number)
    .sort((a: any, b: any) =>
      Number(!!(a.dnc || a.tcpa)) - Number(!!(b.dnc || b.tcpa)) ||
      Number(!isMobile(a.type)) - Number(!isMobile(b.type)) ||
      (Number(a.rank) || 99) - (Number(b.rank) || 99));
  const emails = (Array.isArray(person.emails) ? person.emails : []).sort((a: any, b: any) => (Number(a.rank) || 99) - (Number(b.rank) || 99));
  const others = persons.filter((x) => x !== person).map((x) => x.full_name || [x.first_name, x.last_name].filter(Boolean).join(" ")).filter(Boolean);
  return { person, phones, emails, others };
}

export type Verdict = {
  status: "Clean - needs approval" | "DNC flagged" | "Litigator" | "No phone found" | "No match";
  phone?: string;
  dnc?: "On DNC list" | "Litigator flag";
  checkPhones: string[];
};

// First pass: which numbers still need the federal + state DNC check (at most 2, unflagged only).
export function candidates(pick: ReturnType<typeof pickPerson>): string[] {
  if (!pick || pick.person?.litigator) return [];
  return pick.phones.filter((p: any) => !p.dnc && !p.tcpa).slice(0, 2).map((p: any) => p.number);
}

// Final decision for one owner. Never returns Clear: the manager approves.
export function decide(pick: ReturnType<typeof pickPerson>, checks: Map<string, any>): Verdict {
  if (!pick) return { status: "No match", checkPhones: [] };
  if (!pick.phones.length) return { status: "No phone found", checkPhones: [] };
  const first = pick.phones[0].number;
  if (pick.person?.litigator) return { status: "Litigator", phone: first, dnc: "Litigator flag", checkPhones: [] };
  for (const num of candidates(pick)) {
    const c = checks.get(digits(num));
    if (c?.litigator) return { status: "Litigator", phone: num, dnc: "Litigator flag", checkPhones: [] };
    if (c && c.is_clean === true && !c.national_dnc && !c.state_dnc) return { status: "Clean - needs approval", phone: num, checkPhones: [] };
  }
  if (pick.phones.some((p: any) => p.tcpa)) return { status: "Litigator", phone: first, dnc: "Litigator flag", checkPhones: [] };
  return { status: "DNC flagged", phone: first, dnc: "On DNC list", checkPhones: [] };
}

export function otherPhonesText(pick: ReturnType<typeof pickPerson>, chosen?: string) {
  if (!pick) return "";
  return pick.phones.filter((p: any) => p.number !== chosen)
    .map((p: any) => `${p.number} (${[p.type, p.dnc && "DNC", p.tcpa && "TCPA litigator"].filter(Boolean).join(", ") || "unknown"})`)
    .join("\n");
}
