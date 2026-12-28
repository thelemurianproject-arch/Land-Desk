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

export async function readWebsite(raw: string): Promise<Record<string, string>> {
  const u = publicUrl(raw); if (!u || isGoogle(u.toString())) return {};
  const home = await page(u, 3000); if (!home) return {};
  const more: URL[] = [];
  for (const m of home.html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    if (!/contact|about|team|staff|management/i.test(m[1] + " " + m[2].replace(/<[^>]+>/g, ""))) continue;
    let x: URL | null = null; try { x = publicUrl(new URL(m[1], home.url).toString()); } catch { /* skip */ }
    if (x && x.hostname === home.url.hostname && x.pathname !== home.url.pathname && !more.some((y) => y.pathname === x!.pathname)) more.push(x);
    if (more.length === 2) break;
  }
  const pages = [home, ...(await Promise.all(more.map((x) => page(x, 2500))))].filter(Boolean) as { html: string }[];
  const out: Record<string, string> = {};
  for (const p of pages) {
    const text = htmlText(p.html);
    out["Property Manager"] ||= findManager(text);
    if (!out.Notes) { const co = findCompany(text); if (co) out.Notes = `Managed by ${co}`; }
    out.Phone ||= formatPhone(decodeURIComponent(p.html.match(/href=["']tel:([^"']+)/i)?.[1]?.replace(/%(?![0-9a-f]{2})/gi, "") || ""));
    if (!out.Address) {
      const g = (k: string) => p.html.match(new RegExp(`"${k}"\\s*:\\s*"([^"]{2,80})"`))?.[1];
      const [s, c, st, z] = ["streetAddress", "addressLocality", "addressRegion", "postalCode"].map(g);
      if (s && c && st) out.Address = `${s}, ${c}, ${st}${z ? " " + z : ""}`;
    }
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v));
}

export const leadKey = (f: Record<string, any>) => ({ phone: formatPhone(f.Phone), place: `${f.Business || ""}|${f.Address || ""}`.toLowerCase().replace(/[^a-z0-9|]/g, "") });
