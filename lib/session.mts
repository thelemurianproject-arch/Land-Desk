// Access-code login. Each person has a code like bear-river-42 (two words and a number).
// The first letters find their Team row; the full code is checked against a scrypt hash.
// Wrong tries are limited (see throttle.mts), so short codes stay safe.
// After login the browser holds a signed, HttpOnly session cookie (no passwords, no emails).
import { createHmac, createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { WORDS } from "./words.mts";

export const COOKIE = "ld_session";
const MAX_AGE = 14 * 24 * 3600; // 14 days

export function newCode() {
  const a = WORDS[randomInt(WORDS.length)];
  let b = WORDS[randomInt(WORDS.length)];
  while (b === a) b = WORDS[randomInt(WORDS.length)];
  return `${a}-${b}-${randomInt(10, 100)}`;
}
// Case, spaces and dashes never matter: "Bear River 42" = "bear-river-42".
export const normalizeCode = (s: unknown) => String(s ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
export const codeId = (code: string) => normalizeCode(code).slice(0, 3);
// Rows to look at for a typed code (new codes use 3 letters; the first codes made used 4).
export const codeIdsFor = (given: string) => [...new Set([normalizeCode(given).slice(0, 3), normalizeCode(given).slice(0, 4)])];

export function hashCode(code: string) {
  const salt = randomBytes(16);
  const h = scryptSync(normalizeCode(code), salt, 32);
  return `s1$${salt.toString("base64")}$${h.toString("base64")}`;
}
export function checkCode(code: string, stored: string) {
  const [v, salt, h] = String(stored || "").split("$");
  if (v !== "s1" || !salt || !h) return false;
  const want = Buffer.from(h, "base64");
  const got = scryptSync(normalizeCode(code), Buffer.from(salt, "base64"), want.length);
  return timingSafeEqual(got, want);
}

// Signing key: SESSION_SECRET if set, otherwise derived from the Airtable token (already secret).
function key() {
  const s = process.env.SESSION_SECRET || process.env.AIRTABLE_TOKEN || "";
  if (!s) throw new Error("No secret available to sign sessions");
  return createHash("sha256").update(`land-desk-session:${s}`).digest();
}
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const sign = (data: string) => createHmac("sha256", key()).update(data).digest("base64url");

export type Session = { uid: string; role: "manager" | "caller"; name: string; cid: string; exp: number };

export function makeSession(s: Omit<Session, "exp">, now = Date.now()) {
  const data = b64(JSON.stringify({ ...s, exp: Math.floor(now / 1000) + MAX_AGE }));
  return `${data}.${sign(data)}`;
}
export function readSession(token: string | null | undefined, now = Date.now()): Session | null {
  if (!token) return null;
  const [data, sig] = token.split(".");
  if (!data || !sig) return null;
  const want = sign(data);
  if (sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try {
    const s = JSON.parse(Buffer.from(data, "base64url").toString());
    if (!s.exp || s.exp * 1000 < now) return null;
    return s;
  } catch { return null; }
}
export function cookieFrom(req: Request) {
  const m = (req.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}
export const setCookie = (token: string) => `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${MAX_AGE}`;
export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

// The SETUP_CODE from Netlify also logs in as manager, so the owner can never be locked out.
export function isSetupCode(given: string) {
  const code = normalizeCode(process.env.SETUP_CODE || "");
  const g = normalizeCode(given);
  if (code.length < 12 || g.length !== code.length) return false;
  return timingSafeEqual(Buffer.from(g), Buffer.from(code));
}
