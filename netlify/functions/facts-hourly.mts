// Every 10 minutes, looks up land facts for up to 3 new leads (about 18 an hour), so nobody has to tap "Look up from maps".
import type { Config } from "@netlify/functions";
import { factsCandidates, factsParcel, factsLand } from "../../lib/factsrun.mts";

async function one(id: string) {
  const a = await factsParcel(id);
  if (a.next === "land") await factsLand(id);
}
export default async () => {
  try {
    const ids = (await factsCandidates()).slice(0, 3);
    const r = await Promise.allSettled(ids.map(one));
    console.log(`facts-auto: ${ids.length} looked up, ${r.filter((x) => x.status === "rejected").length} failed`);
  } catch (e: any) {
    console.error("facts-hourly:", e?.message);
  }
  return new Response("ok");
};

export const config: Config = { schedule: "*/10 * * * *" };
