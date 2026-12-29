// The extra numbers a skip trace found, saved on the owner one per line: "(804) 555-0100 (Mobile, DNC)".
// A number can be dialed only after its own Do Not Call check, which is written into its line: "(Mobile, clean 2026-12-29)".
// Checks expire after 31 days, because people keep joining the Do Not Call lists.
export const DNC_DAYS = 31;
export function parsePhones(text, today) {
  return String(text || "").split("\n").map((line) => {
    const m = line.trim().match(/^(\(\d{3}\) \d{3}-\d{4})(?:\s*\((.*)\))?$/);
    if (!m) return null;
    const tags = (m[2] || "").split(",").map((t) => t.trim()).filter(Boolean);
    const clean = tags.map((t) => t.match(/^clean (\d{4}-\d\d-\d\d)$/)?.[1]).find(Boolean) || "";
    const type = tags.find((t) => !/^(DNC|TCPA litigator|unknown|clean .*)$/i.test(t)) || "";
    const blocked = tags.some((t) => /^(DNC|TCPA litigator)$/i.test(t));
    const age = clean ? (Date.parse(today) - Date.parse(clean)) / 86400000 : Infinity;
    return { phone: m[1], type, state: blocked ? "blocked" : age >= 0 && age <= DNC_DAYS ? "ok" : "check" };
  }).filter(Boolean);
}
// What the call page gets. Blocked numbers are only counted, never sent. Callers don't get unchecked ones either.
export function phonesFor(text, today, isManager) {
  const all = parsePhones(text, today);
  const slim = (s) => all.filter((p) => p.state === s).map(({ phone, type }) => ({ phone, type }));
  const check = slim("check");
  return { ok: slim("ok"), check: isManager ? check : [], unchecked: check.length, blocked: all.filter((p) => p.state === "blocked").length };
}
// Writes one number's check result into its line. result: "clean" | "DNC" | "TCPA litigator"
export function markPhone(text, phone, result, today) {
  return String(text || "").split("\n").map((line) => {
    if (!line.trim().startsWith(phone)) return line;
    const { type } = parsePhones(line, today)[0] || {};
    return `${phone} (${[type, result === "clean" ? `clean ${today}` : result].filter(Boolean).join(", ")})`;
  }).join("\n");
}
