// Sends the day's due mail at about 9am Eastern, only when MAIL_AUTOSEND=on.
import type { Config } from "@netlify/functions";
import { runMail } from "../../lib/mailrun.mts";

export default async () => {
  if (process.env.MAIL_AUTOSEND !== "on") return new Response("autosend off");
  try {
    const r = await runMail(20, "daily schedule");
    console.log(`mail-daily: sent ${r.sent.length}, failed ${r.failed.length}, still due ${r.remaining}`);
  } catch (e: any) {
    console.error("mail-daily:", e?.message);
  }
  return new Response("ok");
};

export const config: Config = { schedule: "0 14 * * *" };
