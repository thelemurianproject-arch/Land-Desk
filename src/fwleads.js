// Reads a pasted Google business profile (copied text, or a share link) into a Fieldwork lead.
// Works on plain text, so it never needs a Google key and nothing leaves the app.

export const FW_STATUSES = ["New", "Called", "Card sent", "Follow up", "Got a job", "Not interested", "Do not call"];

const GOOGLE_HOST = /(^|\.)(google\.[a-z.]+|goo\.gl|share\.google|g\.co|g\.page|gstatic\.com|googleusercontent\.com)$/i;
const host = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ""; } };
export const isGoogle = (u) => GOOGLE_HOST.test(host(u));

const PHONE_RE = /(?:^|[^\d])(?:\+?1[\s.\-]*)?\(?([2-9]\d{2})\)?[\s.\-]*([2-9]\d{2})[\s.\-]*(\d{4})\b/;
const ADDRESS_RE = /\d+[\w\-]*\s[^\n]*?,\s*[A-Za-z .'\-]+,\s*[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?(?=$|[,\s])/;
const DOMAIN_RE = /^(?:website:?\s*)?((?:https?:\/\/)?(?:[a-z0-9\-]+\.)+[a-z]{2,}(?:\/\S*)?)$/i;
const RATING_RE = /^[1-5]\.\d(?:\s|\(|★|$)/;
const CUT_RE = /^(reviews?|review summary|from the owner|photos?|photos (&|and) videos|questions (&|and) answers|people also search for|popular times|from .{2,60} apartments?|reviews from the web)$/i;
const UI_RE = /^(website|directions|save|saved|share|call|nearby|send to phone|overview|about|reviews?|photos?|see photos|see outside|menu|recents|get app|search|close|order online|book online|claimed|own this business\?|sign in|all|images|maps|videos|news|shopping|collapse side panel|[^a-z0-9]*|\(?\d[\d,]*\)?( google)? ?(reviews?)?)$/i;

export function formatPhone(s) {
  const m = String(s || "").match(PHONE_RE);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : "";
}
export function cleanUrl(u) {
  let s = String(u || "").trim(); if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  try {
    const x = new URL(s);
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|gclid|y_source|mcb-)/i.test(k)) x.searchParams.delete(k);
    return x.toString().replace(/\?$/, "");
  } catch { return ""; }
}

const NAME = "[A-Z][a-zA-Z'’\\-]+(?:\\s[A-Z]\\.)?(?:\\s[A-Z][a-zA-Z'’\\-]+){1,2}";
const ROLE = "(?:[Pp]roperty|[Cc]ommunity|[Ll]easing|[Rr]egional|[Aa]partment|[Rr]esident|[Oo]n-?[Ss]ite)\\s+[Mm]anager";
const NOT_NAME = /\b(Property|Community|Leasing|Regional|Manager|Management|Apartments?|Contact|Us|Our|Team|Meet|The|Your|Office|Hours|Phone|Email|Call|Map|Home|Floor|Plans|Resident|Residents|Apply|Now|Schedule|Tour|About|Learn|More|Services?|Assistant|Group|Realty|LLC|Inc|Tampa|Florida|Orlando)\b/;
// Finds a person's name next to a manager title: "Property Manager: Jane Doe", "Jane Doe, Community Manager", or on neighboring lines.
export function findManager(text) {
  const t = String(text || "");
  for (const re of [new RegExp(`${ROLE}\\s*(?:[:,|–—-]|\\bis\\b)?\\s*\\n?\\s*(${NAME})`, "g"), new RegExp(`(${NAME})\\s*[,|–—(-]?\\s*\\n?\\s*${ROLE}`, "g")]) {
    for (const m of t.matchAll(re)) {
      const n = m[1].replace(/\s+/g, " ").trim();
      if (!NOT_NAME.test(n)) return n;
    }
  }
  return "";
}
export function findCompany(text) {
  const m = String(text || "").match(/(?:professionally\s+)?managed by:?\s+([A-Z][\w&'’.,\- ]{2,50}?)(?=\s*(?:\n|$|[.;|]))/i);
  return m ? m[1].trim() : "";
}

// Business name (and sometimes address) carried inside a full Google link.
export function readGoogleUrl(u) {
  const out = {};
  let x; try { x = new URL(u); } catch { return out; }
  if (!isGoogle(u)) return out;
  // Google sometimes parks the real link inside another one, and share.google puts a code where the name should be.
  const inner = x.searchParams.get("continue"); if (inner) return readGoogleUrl(inner);
  if (/^\/share\.google/.test(x.pathname)) return out;
  const place = x.pathname.match(/\/maps\/place\/([^/@]+)/);
  let s = "";
  if (place) { try { s = decodeURIComponent(place[1].replace(/\+/g, " ")); } catch { s = ""; } }
  else s = x.searchParams.get("q") || x.searchParams.get("query") || "";
  s = s.trim();
  if (!s || /^https?:/i.test(s) || /^-?\d+\.\d+,/.test(s)) return out;
  const a = s.match(ADDRESS_RE);
  if (a) { out["Address"] = a[0]; s = s.slice(0, a.index).replace(/[,\s]+$/, ""); }
  if (s) out["Business"] = s.split(/,\s/)[0];
  return out;
}

// text: what was pasted. links: [{href, text}] from the rich copy, when the phone or browser included them.
export function parseProfile(text, links = []) {
  const out = {};
  const lines = String(text || "").replace(/[\uE000-\uF8FF\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, "").replace(/\u00A0|\u202F/g, " ")
    .split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const urls = [...String(text || "").matchAll(/https?:\/\/[^\s<>"]+/g)].map((m) => m[0]);
  const gl = urls.find(isGoogle);
  if (gl) out["Google Link"] = gl;

  // Everything after the contact details is reviews, where other people's names and numbers live. Leave it out.
  const addrAt = lines.findIndex((l) => ADDRESS_RE.test(l) && !/^https?:/i.test(l));
  const anchor = addrAt >= 0 ? addrAt : lines.findIndex((l) => PHONE_RE.test(l) && !/^https?:/i.test(l));
  let end = lines.length;
  if (anchor >= 0) { const c = lines.findIndex((l, i) => i > anchor && CUT_RE.test(l)); if (c > 0) end = c; }
  const top = lines.slice(0, end);

  if (addrAt >= 0) out["Address"] = lines[addrAt].match(ADDRESS_RE)[0].replace(/^address:?\s*/i, "");
  const phoneAt = top.findIndex((l) => PHONE_RE.test(l) && !/^https?:/i.test(l));
  if (phoneAt >= 0) out["Phone"] = formatPhone(top[phoneAt]);
  else { const tel = links.find((l) => /^tel:/i.test(l.href)); if (tel) out["Phone"] = formatPhone(tel.href.slice(4)); }

  // Google lists booking links above the website, so take the last site before the phone number.
  const marked = links.find((l) => /website/i.test(l.text || "") && /^https?:/i.test(l.href) && !isGoogle(l.href));
  const sites = top.slice(0, phoneAt > addrAt ? phoneAt : top.length).map((l) => l.match(DOMAIN_RE)?.[1]).filter((u) => u && !isGoogle(cleanUrl(u)));
  const typed = sites.at(-1) || top.map((l) => l.match(DOMAIN_RE)?.[1]).filter((u) => u && !isGoogle(cleanUrl(u))).at(-1);
  if (marked) out["Website"] = cleanUrl(marked.href);
  else if (typed) out["Website"] = cleanUrl(typed);

  // The name sits just above the star rating.
  const okName = (l) => l && !UI_RE.test(l) && !PHONE_RE.test(l) && !ADDRESS_RE.test(l) && !DOMAIN_RE.test(l) && !RATING_RE.test(l) && !/https?:/i.test(l) && l.length < 90;
  const lim = anchor >= 0 ? anchor : top.length;
  let star = -1; for (let i = 0; i < lim; i++) if (RATING_RE.test(top[i])) star = i;
  if (star > 0) for (let i = star - 1; i >= 0; i--) if (okName(top[i])) { out["Business"] = top[i]; break; }
  if (!out["Business"]) { const n = top.slice(0, lim || top.length).find(okName) || top.find(okName); if (n) out["Business"] = n; }

  if (gl) { const g = readGoogleUrl(gl); for (const k of Object.keys(g)) if (!out[k]) out[k] = g[k]; }
  const mgr = findManager(top.join("\n")); if (mgr) out["Property Manager"] = mgr;
  const co = findCompany(top.join("\n")); if (co) out["Notes"] = `Managed by ${co}`;
  return out;
}
