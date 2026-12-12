// Server-side cleanup for bulk-imported leads. Never trusts the browser:
// every value is re-checked here, and only known fields are written.

export const SIGNALS = [
  "Pre-foreclosure", "Pre-probate", "Probate / heirs", "Tax delinquent", "Tax lien / deed sale",
  "Absentee owner", "Out-of-state owner", "Long-held (20+ yrs)", "Code violation",
  "Expired listing", "Landlocked / hard access", "For sale by owner",
];
const SIGNAL_WORDS: [RegExp, string][] = [
  [/pre[\s-]?probate/i, "Pre-probate"],
  [/probate|heir|estate|deceased|death/i, "Probate / heirs"],
  [/pre[\s-]?foreclos|foreclos|lis\s*pendens|notice of default|\bnod\b/i, "Pre-foreclosure"],
  [/tax\s*(lien|deed|sale|certificate)/i, "Tax lien / deed sale"],
  [/tax|delinquen/i, "Tax delinquent"],
  [/absentee/i, "Absentee owner"],
  [/out[\s-]?of[\s-]?state/i, "Out-of-state owner"],
  [/long[\s-]?held|20\+|free\s*and\s*clear/i, "Long-held (20+ yrs)"],
  [/code|violation/i, "Code violation"],
  [/expired/i, "Expired listing"],
  [/landlock|no access|hard access/i, "Landlocked / hard access"],
  [/fsbo|for sale by owner/i, "For sale by owner"],
];
export const OWNER_TYPES = ["Individual", "Heirs / estate", "LLC / company", "Trust", "Unknown"];
export const IMPORT_STATUSES = ["New lead", "Researching", "Ready to contact"];
export const PHONE_SOURCES = ["Paid skip trace", "Public record", "Owner provided"];

const STATES: Record<string, string> = {
  "north carolina": "NC", "south carolina": "SC", florida: "FL", "new york": "NY", georgia: "GA",
  virginia: "VA", tennessee: "TN", alabama: "AL",
};

const str = (v: unknown, max = 500) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export function num(v: unknown): number | undefined {
  const s = String(v ?? "").replace(/[$,\s]/g, "").replace(/(ac|acres?)$/i, "");
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export function state(v: unknown): string {
  const s = str(v, 40);
  if (!s) return "";
  if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase();
  return STATES[s.toLowerCase()] || "";
}

export function county(v: unknown): string {
  return str(v, 80).replace(/\s+county$/i, "").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function phone(v: unknown): string {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  if (d.length !== 10) return "";
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

export function signals(v: unknown): string[] {
  const out = new Set<string>();
  for (const part of String(v ?? "").split(/[,;|\/]+/)) {
    const p = part.trim();
    if (!p) continue;
    const exact = SIGNALS.find((s) => s.toLowerCase() === p.toLowerCase());
    if (exact) { out.add(exact); continue; }
    const hit = SIGNAL_WORDS.find(([re]) => re.test(p));
    if (hit) out.add(hit[1]);
  }
  return [...out];
}

export function ownerType(v: unknown, name: string): string {
  const s = str(v, 40).toLowerCase();
  const exact = OWNER_TYPES.find((t) => t.toLowerCase() === s);
  if (exact) return exact;
  const n = name.toUpperCase();
  if (/\b(LLC|INC|CORP|CO|LP|LLP|LTD|COMPANY|HOLDINGS|PROPERTIES)\b/.test(n) || /llc|corp|company/.test(s)) return "LLC / company";
  if (/\bTRUST\b|\bTR\b|\bTRUSTEE/.test(n) || s.includes("trust")) return "Trust";
  if (/\bESTATE\b|\bHEIRS?\b|\bDECEASED\b|\bEST OF\b/.test(n) || /estate|heir/.test(s)) return "Heirs / estate";
  return name ? "Individual" : "Unknown";
}

const url = (v: unknown) => { const s = str(v, 1000); return /^https?:\/\//i.test(s) ? s : ""; };
const email = (v: unknown) => { const s = str(v, 200); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) ? s : ""; };

export const dupKey = (c: string, apn: string) => (apn ? `${c.toLowerCase()}|${apn.toLowerCase().replace(/[^a-z0-9]/g, "")}` : "");

export type CleanRow = { parcel: Record<string, any>; owner: Record<string, any> | null; key: string };

// Returns a cleaned row, or a reason string if the row can't be imported.
export function cleanRow(raw: any, opts: { status: string; phoneSource: string; today: string; fileName: string }): CleanRow | string {
  const p = raw?.parcel || {}, o = raw?.owner || {};
  const c = county(p.County);
  const apn = str(p["APN / Parcel ID"], 80);
  const loc = str(p["Location / Address"], 300);
  if (!c && !apn && !loc) return "No county, parcel ID or address";
  const acres = num(p.Acres);
  const parcel: Record<string, any> = {
    County: c || undefined,
    State: state(p.State) || undefined,
    "APN / Parcel ID": apn || undefined,
    "Location / Address": loc || undefined,
    Acres: acres,
    "Est. Market Value": num(p["Est. Market Value"]),
    "Lead Signals": signals(p["Lead Signals"]),
    "Source URL": url(p["Source URL"]) || undefined,
    Zoning: str(p.Zoning, 80) || undefined,
    Status: IMPORT_STATUSES.includes(opts.status) ? opts.status : "New lead",
    "Date Found": opts.today,
    Notes: [str(p.Notes, 1000), `Imported from ${str(opts.fileName, 120) || "a list"} on ${opts.today}.`].filter(Boolean).join("\n"),
  };
  parcel["Parcel Label"] = str(p["Parcel Label"], 120) ||
    [c && `${c}${parcel.State ? ", " + parcel.State : ""}`, acres != null && `${acres} ac`, apn && `APN ${apn}`].filter(Boolean).join(" · ") ||
    loc.slice(0, 120);
  if (!parcel["Lead Signals"].length) delete parcel["Lead Signals"];
  for (const k of Object.keys(parcel)) if (parcel[k] === undefined) delete parcel[k];

  const name = str(o["Owner Name"], 200);
  const phones = [o.Phone, o.Phone2, o.Phone3].map(phone).filter(Boolean);
  let owner: Record<string, any> | null = null;
  if (name || phones.length) {
    owner = {
      "Owner Name": name || "Unknown owner",
      "Owner Type": ownerType(o["Owner Type"], name),
      "Mailing Address": str(o["Mailing Address"], 300) || undefined,
      Phone: phones[0] || undefined,
      Email: email(o.Email) || undefined,
      "Phone Source": phones.length ? (PHONE_SOURCES.includes(opts.phoneSource) ? opts.phoneSource : "Paid skip trace") : undefined,
      // Imported owners are never callable until the manager checks Do Not Call.
      "DNC Status": "Not checked",
      "Contact Status": "Not contacted",
      "Motivation Notes": phones.length > 1 ? `Other phones: ${phones.slice(1).join(", ")}` : undefined,
    };
    for (const k of Object.keys(owner)) if (owner[k] === undefined) delete owner[k];
  }
  return { parcel, owner, key: dupKey(c, apn) };
}
