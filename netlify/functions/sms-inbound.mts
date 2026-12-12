// Twilio calls this when an owner texts back. STOP opts them out of texts AND calls immediately.
import type { Config } from "@netlify/functions";
import { T, list, update, create } from "../../lib/airtable.mts";
import { twilioSignatureOK, STOP_WORDS, todayET } from "../../lib/outreach.mts";

const twiml = (status = 200) => new Response("<Response></Response>", { status, headers: { "Content-Type": "text/xml" } });

export default async (req: Request) => {
  if (req.method !== "POST") return twiml(405);
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return twiml(503);
  const raw = await req.text();
  const params = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>;
  const url = process.env.SMS_WEBHOOK_URL || req.url;
  if (!twilioSignatureOK(token, req.headers.get("x-twilio-signature") || "", url, params)) return twiml(403);

  const from = String(params.From || "").replace(/\D/g, "").slice(-10);
  const text = String(params.Body || "").slice(0, 1000);
  if (from.length !== 10) return twiml();
  const pretty = `(${from.slice(0, 3)}) ${from.slice(3, 6)}-${from.slice(6)}`;
  const owners = await list(T.owners, { formula: `RIGHT(REGEX_REPLACE({Phone}&'','[^0-9]',''),10)='${from}'` });
  const today = todayET();
  const stop = STOP_WORDS.test(text);
  for (const o of owners) {
    await update(T.owners, o.id, stop
      ? { "Opted Out": true, "Contact Status": "Do not contact", "Last Text Reply": `${today}: ${text}` }
      : { "Contact Status": "Responded", "Last Text Reply": `${today}: ${text}` });
    await create(T.outreach, {
      Entry: `Text reply · ${o.fields["Owner Name"] || pretty}`.slice(0, 100), Date: today, Channel: "Text",
      Owner: [o.id], Notes: `${stop ? "OPT-OUT. " : ""}Owner wrote: ${text}`,
    });
  }
  if (!owners.length) console.log("sms-inbound: reply from a number not in Owners");
  return twiml();
};

export const config: Config = { path: "/hooks/sms" };
