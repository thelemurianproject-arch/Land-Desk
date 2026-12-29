// What each role may see and change. Enforced on the server.

// Fields a caller may READ for a parcel in the Dial Queue. No prices, scores,
// CLT data, exit path, buyer info, owner mailing address or manager notes.
export const CALLER_READ = [
  "Caller Summary",
  "County",
  "State",
  "Acres",
  "Owner Name (lookup)",
  "Owner Phone",
  "Script Track",
  "Call Attempts",
  "Last Call Date",
  "Last Call Outcome",
  "Next Call Date",
  "Caller Notes",
  "Assigned Caller",
] as const;

// Fields a caller may WRITE (only through the call-log action).
export const CALLER_WRITE = [
  "Call Attempts",
  "Last Call Date",
  "Last Call Outcome",
  "Next Call Date",
  "Caller Notes",
] as const;

export const OUTCOMES = [
  "No answer / voicemail",
  "Wrong number",
  "Not interested",
  "Call back later",
  "Interested - send to manager",
  "Asked not to be called",
] as const;

// Parcel fields the manager may edit. Computed fields (formulas, lookups,
// rollups) are excluded because Airtable rejects writes to them.
export const PARCEL_EDITABLE = [
  "Buildings on Map", // saving it marks the building as checked by you
  "Parcel Label", "State", "County", "APN / Parcel ID", "Location / Address", "Acres",
  "Est. Market Value", "Target Offer", "Lead Signals", "Source URL", "Date Found",
  "Status", "Exit Path", "Forest Type", "Canopy Cover %", "Water Present",
  "Adjacent to Protected Land", "Gathering Site Potential", "CLT Forest Quality (1-5)",
  "Legal Road Access", "Zoning", "Utilities Nearby", "Road Frontage (ft)", "Flood Zone",
  "Subdividable", "Buildable / Perc OK", "Terrain", "Contract Price", "Assignment Fee Target",
  "Contract Assignable", "Contract Expiration", "Notes", "Owner", "Target County",
  "Assigned Caller", "Call Attempts", "Last Call Date", "Next Call Date", "Last Call Outcome",
  "Caller Notes", "Access", "Sewer & Water", "Wet Ground %", "Cover", "Busy Road", "Substation Miles", "Latitude", "Longitude",
];

export const OWNER_EDITABLE = [
  "Owner Name", "Owner Type", "Mailing Address", "Phone", "Email", "Contact Status",
  "Motivation Notes", "DNC Status", "Opted Out", "No Mail", "Phone Source",
];

export const BUYER_EDITABLE = [
  "Buyer Name", "Buyer Type", "Email", "Phone", "Target States / Counties", "Min Acres",
  "Max Acres", "Max Price per Acre", "Requires Legal Road Access", "Requires Utilities Nearby",
  "Requires Subdividable", "Requires Buildable / Perc OK", "Excludes Flood Zone",
  "Preferred Zoning", "Wants Forest / Timber", "Active", "Buy Box Notes",
];

export function pick(fields: Record<string, any>, allowed: readonly string[]) {
  const out: Record<string, any> = {};
  for (const k of allowed) if (k in fields) out[k] = fields[k];
  return out;
}

export function roleOf(user: { email?: string; roles?: string[] } | null, managerEmail?: string) {
  if (!user) return null;
  const email = (user.email || "").toLowerCase();
  if (managerEmail && email === managerEmail.toLowerCase()) return "manager";
  if (user.roles?.includes("manager")) return "manager";
  if (user.roles?.includes("caller")) return "caller";
  // Logged in but no role yet: treat as caller (least access).
  return "caller";
}

// Today's date in the owners' time zone (all Wave 1 counties are Eastern).
export function todayET(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
}

export function addBusinessDays(isoDate: string, days: number) {
  const d = new Date(isoDate + "T12:00:00Z");
  let added = 0;
  while (added < days) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) added++;
  }
  return d.toISOString().slice(0, 10);
}

// Validate and build the Airtable update for a logged call.
export function buildCallLog(
  current: Record<string, any>,
  input: { outcome?: string; nextDate?: string; notes?: string; caller?: string },
  now = new Date(),
) {
  const outcome = input.outcome as (typeof OUTCOMES)[number];
  if (!OUTCOMES.includes(outcome)) throw new Error("Pick a call outcome");
  const today = todayET(now);
  let next = input.nextDate || "";
  if (next && !/^\d{4}-\d{2}-\d{2}$/.test(next)) throw new Error("Next call date is not a valid date");
  if (outcome === "Call back later" && !next) throw new Error("Set the callback date the owner gave you");
  if (outcome === "No answer / voicemail" && !next) next = addBusinessDays(today, 2);
  if (next && next < today) throw new Error("Next call date can't be in the past");

  const stamp = `${today}${input.caller ? " " + input.caller : ""} - ${outcome}`;
  const note = (input.notes || "").trim().slice(0, 2000);
  const prior = (current["Caller Notes"] || "").trim();
  const line = note ? `${stamp}: ${note}` : stamp;

  const fields: Record<string, any> = {
    "Call Attempts": (Number(current["Call Attempts"]) || 0) + 1,
    "Last Call Date": today,
    "Last Call Outcome": outcome,
    "Next Call Date": next || null,
    "Caller Notes": prior ? `${line}\n${prior}` : line,
  };
  return fields;
}
