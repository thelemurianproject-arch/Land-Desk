// Limits wrong login codes: 5 per device/network every 15 minutes, 30 for everyone per hour.
// Counts live in Netlify Blobs so every server copy sees them; falls back to memory if Blobs is unavailable.
import { getStore } from "@netlify/blobs";
import { createHash } from "node:crypto";

export const PER_IP = 5, PER_IP_MINUTES = 15, GLOBAL_PER_HOUR = 30;
const mem = new Map<string, number>();
let store: any = undefined;
function blobStore() {
  if (store !== undefined) return store;
  try { store = process.env.NODE_ENV === "test" ? null : getStore("login-throttle"); } catch { store = null; }
  return store;
}
async function read(key: string) {
  const s = blobStore();
  if (s) { try { return Number(await s.get(key)) || 0; } catch { /* fall back */ } }
  return mem.get(key) || 0;
}
async function bump(key: string) {
  const n = (await read(key)) + 1;
  const s = blobStore();
  if (s) { try { await s.set(key, String(n)); return; } catch { /* fall back */ } }
  mem.set(key, n);
}
const ipKey = (ip: string, now: number) => `ip-${createHash("sha256").update(ip).digest("hex").slice(0, 16)}-${Math.floor(now / (PER_IP_MINUTES * 60_000))}`;
const allKey = (now: number) => `all-${Math.floor(now / 3_600_000)}`;

export async function loginBlocked(ip: string, now = Date.now()) {
  const [mine, all] = await Promise.all([read(ipKey(ip, now)), read(allKey(now))]);
  return { ip: mine >= PER_IP, all: all >= GLOBAL_PER_HOUR };
}
export async function loginFailed(ip: string, now = Date.now()) {
  await Promise.all([bump(ipKey(ip, now)), bump(allKey(now))]);
}
export const resetThrottleForTests = () => mem.clear();
