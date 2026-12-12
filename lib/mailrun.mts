// One mail run: find owners whose next mail piece is due and send up to `limit` of them.
// Used by the manager's "Send due mail" button and by the daily scheduled function.
import { T, list, update, create } from "./airtable.mts";
import { mailConfigured, mailMonthlyLimit, mailDue, sendMail, todayET, OutreachError, ACTIVE_STAGES } from "./outreach.mts";

export async function mailMonthUsed(today = todayET()) {
  const rows = await list(T.outreach, { formula: `AND({Channel}='Direct mail', DATETIME_FORMAT({Date},'YYYY-MM')='${today.slice(0, 7)}')`, fields: ["Entry"] });
  return rows.length;
}

export async function findDueMail(today = todayET()) {
  const owners = await list(T.owners, { formula: `AND(NOT({Opted Out}), {Mailing Address}!='', OR({Mail Step}=BLANK(), {Mail Step}<3))` });
  const parcels = await list(T.parcels, { fields: ["Owner", "Status", "Last Call Outcome", "County", "State", "Acres", "APN / Parcel ID", "Parcel Label"] });
  const lead = new Map<string, any>();
  for (const p of parcels) {
    if (!ACTIVE_STAGES.includes(p.fields.Status)) continue;
    const oid = (p.fields.Owner || [])[0];
    if (oid && !lead.has(oid)) lead.set(oid, p);
  }
  const due: { owner: any; parcel: any; due: NonNullable<ReturnType<typeof mailDue>> }[] = [];
  for (const o of owners) {
    const p = lead.get(o.id);
    if (!p) continue;
    const d = mailDue(o.fields, p.fields, today);
    if (d) due.push({ owner: o, parcel: p, due: d });
  }
  return due;
}

export async function runMail(limit: number, runBy: string) {
  if (!mailConfigured()) throw new OutreachError(503, "Mail is not set up yet. Add LOB_API_KEY and MAIL_FROM_ADDRESS in Netlify.");
  const today = todayET();
  const used = await mailMonthUsed(today);
  const room = Math.max(0, Math.min(limit, mailMonthlyLimit() - used));
  const due = await findDueMail(today);
  const sent: any[] = [], failed: any[] = [];
  for (const job of due.slice(0, room)) {
    try {
      const r = await sendMail(job.owner, job.parcel, job.due);
      await update(T.owners, job.owner.id, { "Mail Step": job.due.step, "Last Mail Date": today });
      await create(T.outreach, {
        Entry: `${job.due.kind === "letter" ? "Letter" : "Postcard"} ${job.due.step}/3 · ${job.owner.fields["Owner Name"] || ""}`.slice(0, 100),
        Date: today, Channel: "Direct mail", Owner: [job.owner.id], Parcel: [job.parcel.id],
        Notes: `Lob ${r?.id || ""}${r?.expected_delivery_date ? ` · expected ${r.expected_delivery_date}` : ""} · sent by ${runBy}`,
      });
      sent.push({ owner: job.owner.fields["Owner Name"], step: job.due.step, kind: job.due.kind });
    } catch (e: any) {
      failed.push({ owner: job.owner.fields["Owner Name"], error: e.message });
      if (e instanceof OutreachError && (e.status === 503 || e.status === 502)) break; // setup problem: stop the run
    }
  }
  return { sent, failed, dueTotal: due.length, remaining: Math.max(0, due.length - sent.length), used: used + sent.length, limit: mailMonthlyLimit() };
}
