// Mailers (Lob) and manual cold texting (Twilio).
// Keys live only in Netlify. Every send is re-checked on the server right before it goes out.
import { createHmac, timingSafeEqual } from "node:crypto";
import { splitAddress } from "./skiptrace.mts";

export class OutreachError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

// ---------- shared rules ----------
export const STOP_OUTCOMES = ["Asked not to be called", "Not interested", "Interested - send to manager"];
export const ACTIVE_STAGES = ["Ready to contact", "Contacted"];
const DONE_CONTACT = ["Do not contact", "Not interested", "Interested"];

export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
// Tests can pin the clock; production never reads TEST_NOW.
const now = () => (process.env.NODE_ENV === "test" && process.env.TEST_NOW ? new Date(process.env.TEST_NOW) : new Date());
export const todayET = (d = now()) => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
export const hourET = (d = now()) => Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: "America/New_York" }).format(d));

function leadIsActive(p: Record<string, any>) {
  return ACTIVE_STAGES.includes(p.Status) && !STOP_OUTCOMES.includes(p["Last Call Outcome"]);
}
function ownerIsReachable(o: Record<string, any>) {
  return !o["Opted Out"] && !DONE_CONTACT.includes(o["Contact Status"]);
}

// ---------- mail ----------
// Step 1 letter right away, step 2 postcard after 21 days, step 3 postcard 24 days after that.
export const MAIL_STEPS = [
  { kind: "letter", waitDays: 0 },
  { kind: "postcard", waitDays: 21 },
  { kind: "postcard", waitDays: 24 },
] as const;

export const mailConfigured = () => Boolean(process.env.LOB_API_KEY && process.env.MAIL_FROM_ADDRESS);
export const mailMonthlyLimit = () => Number(process.env.MAIL_MONTHLY_PIECES) || 100;

// Mail follows its own rule: owners on Do Not Call or who asked not to be called still get mail.
// Only the "No Mail" box (owner asked us to stop mailing) or a finished conversation stops it.
const MAIL_STOP_OUTCOMES = ["Not interested", "Interested - send to manager"];
function mailAllowed(o: Record<string, any>, p: Record<string, any>) {
  if (o["No Mail"] || ["Not interested", "Interested"].includes(o["Contact Status"])) return false;
  return ACTIVE_STAGES.includes(p.Status) && !MAIL_STOP_OUTCOMES.includes(p["Last Call Outcome"]);
}

export function mailDue(o: Record<string, any>, p: Record<string, any>, today: string) {
  if (!mailAllowed(o, p)) return null;
  const to = splitAddress(o["Mailing Address"]);
  if (!to) return null;
  const step = Number(o["Mail Step"]) || 0;
  if (step >= MAIL_STEPS.length) return null;
  const next = MAIL_STEPS[step];
  if (step > 0 && (!o["Last Mail Date"] || daysBetween(o["Last Mail Date"], today) < next.waitDays)) return null;
  return { step: step + 1, kind: next.kind, to };
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export function mailVars(o: Record<string, any>, p: Record<string, any>) {
  const acres = p.Acres ? `${p.Acres} acres` : "your land";
  return {
    owner: String(o["Owner Name"] || "Property Owner"),
    county: String(p.County || "your county"),
    state: String(p.State || ""),
    acres,
    apn: String(p["APN / Parcel ID"] || ""),
    company: process.env.COMPANY_NAME || "Our company",
    phone: process.env.CALLBACK_NUMBER || "",
  };
}

const PAGE = "font-family: Georgia, serif; color: #1f2a22;";
export function letterHtml(v: ReturnType<typeof mailVars>) {
  return `<html><body style="${PAGE} font-size: 12pt; line-height: 1.5; margin: 0;">
<div style="padding: 3.6in 0.8in 0.6in 0.8in;">
<p>Dear ${esc(v.owner)},</p>
<p>I am writing from ${esc(v.company)}. We buy land in ${esc(v.county)} County${v.state ? ", " + esc(v.state) : ""}, and I am writing about ${esc(v.acres)}${v.apn ? ` (parcel ${esc(v.apn)})` : ""} that public records show you own.</p>
<p>If you have ever thought about selling, we would like to make you a fair cash offer. There are no agent commissions, we can cover normal closing costs, and you choose the closing date. If now is not the right time, that is completely fine.</p>
<p>Please call or text us at <b>${esc(v.phone)}</b> if you would like to hear a number or just ask questions.</p>
<p>Sincerely,<br>${esc(v.company)}</p>
<p style="font-size: 9pt; color: #555; margin-top: 0.4in;">This is an offer to buy, not a solicitation to sell you anything. If you do not want to receive mail from us, call ${esc(v.phone)} and say "remove me."</p>
</div></body></html>`;
}
export function postcardFront(v: ReturnType<typeof mailVars>) {
  return `<html><body style="${PAGE} margin: 0; width: 6.25in; height: 4.25in; background: #24402f; color: #f4ecdd;">
<div style="padding: 0.5in;"><div style="font-size: 26pt; line-height: 1.15;">We'd like to buy your land in ${esc(v.county)} County.</div>
<div style="font-size: 14pt; margin-top: 0.25in;">Fair cash offer · No commissions · You pick the closing date</div></div></body></html>`;
}
export function postcardBack(v: ReturnType<typeof mailVars>) {
  return `<html><body style="${PAGE} margin: 0; width: 6.25in; height: 4.25in;">
<div style="width: 2.9in; padding: 0.3in 0.25in; font-size: 10.5pt; line-height: 1.4;">
<p>Hello ${esc(v.owner)},</p>
<p>We recently wrote to you about ${esc(v.acres)} in ${esc(v.county)} County. If you would consider selling, call or text <b>${esc(v.phone)}</b> for a no-obligation offer.</p>
<p>${esc(v.company)}</p>
<p style="font-size: 7.5pt; color: #555;">To stop mail from us, call ${esc(v.phone)} and say "remove me."</p>
</div></body></html>`;
}

async function lob(path: string, payload: unknown, idem: string) {
  const key = process.env.LOB_API_KEY;
  if (!key) throw new OutreachError(503, "Mail is not set up yet. Add LOB_API_KEY in Netlify.");
  const res = await fetch(`https://api.lob.com/v1/${path}`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`, "Content-Type": "application/json", "Idempotency-Key": idem },
    body: JSON.stringify(payload),
  });
  const b = await res.json().catch(() => ({}));
  if (!res.ok) throw new OutreachError(res.status === 401 ? 502 : 422, `Lob: ${b?.error?.message || res.statusText}`);
  return b;
}

const lobAddr = (name: string, a: { address: string; city: string; state: string; zip?: string }) => ({
  name: name.slice(0, 40), address_line1: a.address.slice(0, 64), address_city: a.city, address_state: a.state, address_zip: a.zip || "",
});

export async function sendMail(o: { id: string; fields: Record<string, any> }, p: { fields: Record<string, any> }, due: NonNullable<ReturnType<typeof mailDue>>) {
  const from = splitAddress(process.env.MAIL_FROM_ADDRESS);
  if (!from) throw new OutreachError(503, "MAIL_FROM_ADDRESS must look like: 123 Main St, Tampa, FL 33601");
  const v = mailVars(o.fields, p.fields);
  const base = {
    to: lobAddr(v.owner, due.to), from: lobAddr(v.company, from), use_type: "marketing",
    description: `Land Desk step ${due.step}`, metadata: { owner: o.id, step: String(due.step) },
  };
  const idem = `${o.id}-step${due.step}`;
  return due.kind === "letter"
    ? lob("letters", { ...base, file: letterHtml(v), color: false }, idem)
    : lob("postcards", { ...base, front: postcardFront(v), back: postcardBack(v), size: "4x6" }, idem);
}

// ---------- texting ----------
export const textingEnabled = () => process.env.TEXTING_ENABLED === "true";
export const textingConfigured = () => Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_MESSAGING_SERVICE_SID);
const requireMailFirst = () => process.env.TEXT_REQUIRE_MAIL !== "false";
// Calling hours, 8am-8pm Eastern (every Wave 1 county is Eastern), checked on the server's own clock.
// Airtable's Dial Status works the hour out with NOW(), which Airtable only refreshes every 15-60 minutes.
export const callHoursOK = (d = now()) => { const h = hourET(d); return h >= 8 && h < 20; };
// 11am-8pm Eastern = 8am-5pm Pacific: inside 8am-8pm for every continental US time zone.
export const textHoursOK = (d = now()) => { const h = hourET(d); return h >= 11 && h < 20; };

export function textDue(o: Record<string, any>, p: Record<string, any>, today: string) {
  if (!ownerIsReachable(o) || !leadIsActive(p)) return null;
  if (!o.Phone || o["DNC Status"] !== "Clear") return null;
  if (o["Last Text Reply"]) return null; // they replied: a person handles it from Replies
  if (requireMailFirst() && (!(Number(o["Mail Step"]) >= 1) || !o["Last Mail Date"] || daysBetween(o["Last Mail Date"], today) < 5)) return null;
  const sent = Number(o["Texts Sent"]) || 0;
  if (sent >= 2) return null;
  if (sent === 1 && (!o["Last Text Date"] || daysBetween(o["Last Text Date"], today) < 7)) return null;
  return { number: sent + 1 };
}

// County records list owners last name first ("BOOTH JOHN E" or "BOOTH, JOHN E"), so the first word isn't the first name.
// "LAST, FIRST" and hand-typed "First Last" give a first name; ALL-CAPS names without a comma, companies, trusts and estates get "there".
export function greetName(raw: unknown) {
  const n = String(raw || "").trim();
  if (!n || /\b(llc|inc|corp|co|trust|estate|heirs|ltd|lp|church|bank)\b/i.test(n)) return "there";
  const m = n.match(/^[^,]+,\s*([A-Za-z'-]{2,})/);
  // "Ann Lee" typed by hand (mixed case, no comma) is first-name-first; ALL-CAPS tax-roll names without a comma are not.
  const first = m ? m[1] : n !== n.toUpperCase() ? n.split(/\s+/)[0] : "";
  if (!/^[A-Za-z'-]{2,}$/.test(first)) return "there";
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}
export function textBody(n: number, o: Record<string, any>, p: Record<string, any>, sender: string) {
  const name = greetName(o["Owner Name"]);
  const company = process.env.COMPANY_NAME || "our company";
  const county = p.County ? `${p.County} County` : "your county";
  const acres = p.Acres ? `${p.Acres} acres` : "land";
  return n === 1
    ? `Hi ${name}, this is ${sender} with ${company}. We buy land in ${county} and would like to make you an offer on your ${acres}. Would you like to hear a number? Reply STOP to opt out.`
    : `Hi ${name}, ${sender} with ${company} following up about your land in ${county}. If you'd ever consider selling, reply here or call ${process.env.CALLBACK_NUMBER || ""}. Reply STOP to opt out.`;
}

export const toE164 = (phone: unknown) => { let d = String(phone ?? "").replace(/\D/g, ""); if (d.length === 11 && d.startsWith("1")) d = d.slice(1); return d.length === 10 ? `+1${d}` : ""; };

export async function sendText(to: string, bodyText: string) {
  const sid = process.env.TWILIO_ACCOUNT_SID, tok = process.env.TWILIO_AUTH_TOKEN, svc = process.env.TWILIO_MESSAGING_SERVICE_SID;
  if (!sid || !tok || !svc) throw new OutreachError(503, "Texting is not set up yet. Add the Twilio settings in Netlify.");
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${sid}:${tok}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ To: to, MessagingServiceSid: svc, Body: bodyText }).toString(),
  });
  const b = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new OutreachError(422, `Twilio: ${b?.message || res.statusText}`) as OutreachError & { code?: number };
    e.code = b?.code; // 21610 = recipient has replied STOP
    throw e;
  }
  return b;
}

export const STOP_WORDS = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|remove|revoke|optout|opt out|stop texting|do not text|don'?t text)\b/i;

// Twilio webhook signature: base64(HMAC-SHA1(authToken, url + sorted key+value pairs)).
export function twilioSignatureOK(authToken: string, signature: string, url: string, params: Record<string, string>) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  const expected = createHmac("sha1", authToken).update(Buffer.from(data, "utf-8")).digest("base64");
  const a = Buffer.from(expected), b = Buffer.from(signature || "");
  return a.length === b.length && timingSafeEqual(a, b);
}
