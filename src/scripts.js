// Caller scripts and rules. [Company] and [callback number] are filled from settings.

export const RULES = [
  "Only call leads in the Dial Queue. Never dial a number from anywhere else.",
  "Calling hours are 8:00am to 8:00pm in the owner's time (Eastern). The queue already enforces this.",
  "Say your real first name and the company name in the first sentences. Never say you are local, a neighbor, or from the county.",
  "If the owner says stop or \"take me off your list\": apologize, confirm, end the call, and log \"Asked not to be called\" right away.",
  "No texting unless the manager confirms the owner gave written consent.",
  "Never pressure. No deadlines, no threats about foreclosure or taxes, no \"today only\". Heirs and owners in foreclosure may be grieving or stressed.",
  "Be truthful: we buy land, and sometimes we partner with or pass the opportunity to other buyers.",
  "Never name a price or make an offer. The manager prices every property.",
];

export const TRACKS = {
  A: {
    name: "General landowner",
    opener:
      "Hi, is this [owner name]? My name is [first name], I'm calling with [Company]. We buy land in [County] County, and I'm calling about your property, the roughly [acres] acres there. Have you ever thought about selling it?",
    notes: [
      "If yes or maybe: \"Thanks. Can I ask a few quick questions so our manager can look at it properly?\" Then use the discovery questions.",
      "If no: \"No problem at all, thanks for your time. Would it be okay if we checked back in a year or so?\"",
    ],
  },
  B: {
    name: "Heirs / estate (gentle)",
    opener:
      "Hi, is this [owner name]? My name is [first name], with [Company]. I'm calling about the land in [County] County that I believe is connected to the [family name] family. First, I'm sorry if there's been a loss in the family. I'm not calling to rush anyone. We buy land, and sometimes families find it helpful to know there's an option if no one plans to use the property. Is this something you're involved with, or is there someone else I should speak with?",
    notes: [
      "Ask who else has a say. Heirs often need to agree together; write down every name.",
      "Not ready: \"Completely understand. Would it be alright to check back in a few months?\"",
      "Never mention court filings or how you found them unless asked. If asked: \"Estate and property records are public, and that's how we find landowners.\"",
    ],
  },
  C: {
    name: "Foreclosure (gentle)",
    opener:
      "Hi, is this [owner name]? My name is [first name], with [Company]. We buy land in [County] County and I'm calling about your property there. I'm not calling to pressure you. If selling the land is something that could help your situation, we'd be glad to look at it. Would that be worth a short conversation?",
    notes: [
      "Do not say \"foreclosure\" first. If the owner raises it, listen and stay neutral.",
      "If asked for loan or legal advice: \"I'm not able to advise on that. A housing counselor or attorney is the right person.\"",
    ],
  },
  D: {
    name: "Tax delinquent",
    opener:
      "Hi, is this [owner name]? My name is [first name], with [Company]. We buy land in [County] County, and I'm calling about your property there, around [acres] acres. Have you ever considered selling it?",
    notes: [
      "Do not mention taxes unless the owner does. If they do: \"If selling would help with that, our manager can walk you through how it would work at closing.\"",
    ],
  },
};

export const VOICEMAIL =
  "Hi, this is [first name] with [Company]. I'm calling about your land in [County] County. If you'd ever consider selling, please call us back at [callback number]. Thanks, and have a good day.";

export const DISCOVERY = [
  "Are you the owner, or is anyone else on the title?",
  "How long have you owned it? How do you use it now?",
  "Is there road access? Any buildings, wells or septic?",
  "Any trees cut recently, or timber contracts?",
  "Any water: creek, pond, wet areas?",
  "Any loans, liens or back taxes you know about?",
  "If you sold, what timing would work for you?",
  "Do you have a number in mind? (Write it down. Don't react or counter.)",
  "Best number and time for our manager to call you?",
];

export const OBJECTIONS = [
  ["How did you get my number?", "We use public property records and a data service to find landowners. If you'd rather not hear from us, I'll take you off our list right now."],
  ["Who is the buyer?", "We buy land ourselves, and sometimes we partner with other buyers or pass along the opportunity. Our manager can explain how it would work for your property."],
  ["What will you pay?", "I'm not the one who prices it. Our manager reviews each property and calls back with a real number."],
  ["Are you a realtor?", "No, we're buyers, not agents."],
  ["Is this a scam?", "That's a fair question. You can look us up as [Company], and nothing happens without a written contract you review. You're never under any obligation."],
];

export function trackKey(scriptTrack) {
  const k = String(scriptTrack || "A").trim().charAt(0).toUpperCase();
  return TRACKS[k] ? k : "A";
}

export function fill(text, ctx) {
  return text
    .replaceAll("[Company]", ctx.company || "[Company]")
    .replaceAll("[callback number]", ctx.callback || "[callback number]")
    .replaceAll("[County]", ctx.county || "[County]")
    .replaceAll("[acres]", ctx.acres != null && ctx.acres !== "" ? String(ctx.acres) : "[acres]")
    .replaceAll("[owner name]", ctx.owner || "[owner name]")
    .replaceAll("[first name]", ctx.me || "[first name]")
    .replaceAll("[family name]", ctx.family || "[family name]");
}
