// Fieldwork leads: opens a Google share link to get the business name, and checks the
// business's own website for a manager's name, phone and address. Nothing is saved from here.
import { findManager, findCompany, formatPhone, isGoogle, readGoogleUrl } from "../src/fwleads.js";

export const FW_FIELDS = ["Business", "Property Manager", "Phone", "Address", "Website", "Status", "Follow-up", "Notes", "Google Link"];

// Only ordinary public websites: no IP addresses, internal names, logins or odd ports.
export function publicUrl(raw: string): URL | null {
  let u: URL; try { u = new URL(raw); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.port) return null;
  const h = u.hostname.toLowerCase();
  if (!h.includes(".") || /^[\d.]+$/.test(h) || h.includes(":") || /\.(local|localhost|internal|lan|home|corp|arpa|test)$/.test(h)) return null;
  return u;
}

async function open(u: URL, ms: number): Promise<Response> {
  return fetch(u.toString(), { redirect: "manual", signal: AbortSignal.timeout(ms), headers: { "User-Agent": "LandDesk/1.0 (contact lookup)", Accept: "text/html" } });
}

export async function readLink(raw: string): Promise<Record<string, string>> {
  let u = publicUrl(raw), out: Record<string, string> = {};
  for (let i = 0; i < 5 && u && isGoogle(u.toString()); i++) {
    out = { ...out, ...readGoogleUrl(u.toString()) };
    if (out.Business) break;
    const r = await open(u, 3000).catch(() => null);
    const loc = r?.headers.get("location"); await r?.body?.cancel().catch(() => {});
    if (!loc) break;
    u = publicUrl(new URL(loc, u).toString());
  }
  return out;
}

async function page(start: URL, ms: number): Promise<{ html: string; url: URL } | null> {
  let u: URL | null = start;
  for (let i = 0; i < 4 && u; i++) {
    const r = await open(u, ms).catch(() => null);
    if (!r) return null;
    const loc = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && loc) { await r.body?.cancel().catch(() => {}); u = publicUrl(new URL(loc, u).toString()); continue; }
    if (!r.ok || !/html/i.test(r.headers.get("content-type") || "") || !r.body) { await r.body?.cancel().catch(() => {}); return null; }
    const rd = r.body.getReader(), dec = new TextDecoder(); let html = "";
    try { while (html.length < 600_000) { const { done, value } = await rd.read(); if (done) break; html += dec.decode(value, { stream: true }); } } catch { /* keep what arrived */ }
    await rd.cancel().catch(() => {});
    return { html, url: u };
  }
  return null;
}

const ENT: Record<string, string> = { amp: "&", nbsp: " ", quot: '"', apos: "'", "#39": "'", rsquo: "’", ndash: "–", mdash: "—" };
export function htmlText(html: string) {
  return html.replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ").replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr|\/td|\/section|\/span)\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&(#?\w+);/g, (m, k) => ENT[k] ?? m).split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
}

type Page = { html: string; url: URL };
const FL_CODES = /^\((239|305|321|324|352|386|407|448|561|645|656|689|727|728|754|772|786|813|850|863|904|941|954)\)/;
// A number the site means people to call: a tap-to-call link first, then its business data, then the page text.
export function sitePhone(html: string): string {
  const uni = (a: string[]) => [...new Set(a.map(formatPhone).filter(Boolean))];
  const safe = (x: string) => { try { return decodeURIComponent(x); } catch { return x; } };
  const sets = [
    uni([...html.matchAll(/href=["']tel:([^"']+)/gi)].map((m) => safe(m[1]))),
    uni([...html.matchAll(/"telephone"\s*:\s*"([^"]{7,30})"/gi)].map((m) => m[1])),
    uni(htmlText(html).split("\n").filter((l) => /\(?\b[2-9]\d{2}\)?[\s.\-]{1,2}[2-9]\d{2}[\s.\-]\d{4}\b/.test(l))),
  ];
  for (const x of sets) if (x.length) return x.find((n) => FL_CODES.test(n)) || x[0];
  return "";
}

async function readPages(home: Page): Promise<Record<string, string>> {
  const more: URL[] = [];
  for (const m of home.html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    if (!/contact|about|team|staff|management/i.test(m[1] + " " + m[2].replace(/<[^>]+>/g, ""))) continue;
    let x: URL | null = null; try { x = publicUrl(new URL(m[1], home.url).toString()); } catch { /* skip */ }
    if (x && x.hostname === home.url.hostname && x.pathname !== home.url.pathname && !more.some((y) => y.pathname === x!.pathname)) more.push(x);
    if (more.length === 2) break;
  }
  const pages = [home, ...(await Promise.all(more.map((x) => page(x, 2500))))].filter(Boolean) as Page[];
  const out: Record<string, string> = {};
  for (const p of pages) {
    const text = htmlText(p.html);
    out["Property Manager"] ||= findManager(text);
    if (!out.Notes) { const co = findCompany(text); if (co) out.Notes = `Managed by ${co}`; }
    out.Phone ||= sitePhone(p.html);
    if (!out.Address) {
      const g = (k: string) => p.html.match(new RegExp(`"${k}"\\s*:\\s*"([^"]{2,80})"`))?.[1];
      const [s, c, st, z] = ["streetAddress", "addressLocality", "addressRegion", "postalCode"].map(g);
      if (s && c && st) out.Address = `${s}, ${c}, ${st}${z ? " " + z : ""}`;
    }
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v));
}

export async function readWebsite(raw: string): Promise<Record<string, string>> {
  const u = publicUrl(raw); if (!u || isGoogle(u.toString())) return {};
  const home = await page(u, 3000);
  return home ? readPages(home) : {};
}

// ---- A Google link has no phone number in it, only the name. Find the business's own website from the name.
const GENERIC = new Set("apartment apartments apts homes home property properties management mgmt manager managers realty realtors realtor real estate group company co services service rentals rental residences residential community communities living townhomes condominiums condos the and of at by in llc inc corp pa".split(" "));
const words = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f'’.]/g, "").toLowerCase().replace(/&/g, " and ").split(/[^a-z0-9]+/).filter(Boolean);
export function siteGuesses(name: string): string[] {
  const w = words(name.split(/\s[|–—-]\s/)[0]).filter((x) => !/^(llc|inc|corp|pa)$/.test(x)); if (!w.length) return [];
  const core = [...w]; while (core.length > 1 && GENERIC.has(core.at(-1)!)) core.pop();
  if (core.length > 1 && core[0] === "the") core.shift();
  const c = core.join(""), out = [w.join(""), w.join("-"), w.filter((x) => x !== "and" && x !== "the").join("")];
  if (c.length >= 5) out.push(c);
  if (w.some((x) => /^(apartments?|apts|homes|residences|living|townhomes|community)$/.test(x))) out.push(c + "apts", c + "apartments", "live" + c);
  else if (w.some((x) => /^(management|mgmt|property|properties)$/.test(x))) out.push(c + "pm", c + "propertymanagement", c + "management");
  else out.push(c + "apts", c + "apartments", c + "realty", c + "propertymanagement");
  return [...new Set(out)].filter((x) => x.length >= 5 && x.length <= 63).slice(0, 7).map((x) => `https://${x}.com/`);
}
// Same business? The site's title must carry the name, and the page must be about the same place.
export function siteMatches(html: string, name: string, address = ""): boolean {
  const title = [html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1], ...[...html.matchAll(/<meta\b[^>]*og:(?:site_name|title)[^>]*>/gi)].map((m) => m[0].match(/content=["']([^"']*)/i)?.[1])].join(" ");
  const all = words(name.split(/\s[|–—-]\s/)[0]), own = all.filter((x) => !GENERIC.has(x)), need = own.length ? own : all, have = words(htmlText(title)), run = have.join("");
  if (!need.length || !need.every((x) => have.includes(x) || (x.length > 4 && run.includes(x)))) return false;
  // One telling word ("Hoffman") isn't enough by itself: "Realty" or "Management" has to be there too.
  if (own.length === 1 && all.length > 1 && !all.some((x) => GENERIC.has(x) && x.length > 3 && run.includes(x))) return false;
  const text = htmlText(html);
  if (/domain (name )?(is|may be) for sale|buy this domain|domain parking/i.test(text)) return false;
  const city = address.match(/,\s*([A-Za-z .'\-]+),\s*[A-Z]{2}\b/)?.[1]?.trim();
  if (city) return text.toLowerCase().includes(city.toLowerCase());
  return /\bFlorida\b|,\s*FL\b/.test(text) || FL_CODES.test(sitePhone(html));
}
export async function findBusiness(name: string, address = ""): Promise<Record<string, string>> {
  const tries = siteGuesses(name.slice(0, 120)).map((g) => publicUrl(g)).filter(Boolean) as URL[];
  const homes = await Promise.all(tries.map((u) => page(u, 3000)));
  const hit = homes.find((p) => p && siteMatches(p.html, name, address));
  if (!hit) return {};
  return { Website: `${hit.url.origin}/`, ...(await readPages(hit)) };
}

export const leadKey = (f: Record<string, any>) => ({ phone: formatPhone(f.Phone), place: `${f.Business || ""}|${f.Address || ""}`.toLowerCase().replace(/[^a-z0-9|]/g, "") });
