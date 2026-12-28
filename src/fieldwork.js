// Fieldwork call script (Yahseh's services company, separate from land calls). Manager only.
// Each response: [what they say, [[label, words], ...]]. A blank label is the line to say first.

const PHONE = "813-760-8767";

// The New Year lines only make sense in season; the rest of the year they drop out on their own.
export function season(now = new Date()) {
  const m = now.getMonth();
  if (m === 11) return { lead: "Well, the new year's coming up, and we've", bye: "Happy New Year!", talked: "We talked a little while back." };
  if (m === 0) return { lead: "Well, it's a new year, and we've", bye: "Happy New Year!", talked: "We talked around New Year's." };
  return { lead: "We've", bye: "Have a good one!", talked: m < 4 ? "We talked around New Year's." : "We talked a little while back." };
}

export const FW_OPENER =
  "Hey [Name], it's Yahseh with Fieldwork. We help property managers with things like cleanups, move-outs and turnovers, even in the most unexpected moments. Do you have anything like that coming up?";

export const fwMain = (s) => [
  ["“No” or “Not at the moment”", [
    ["", `No worries. ${s.lead} been getting a lot of requests for things like garage cleanouts. Would you mind if I send my card over, in case one of your residents is looking for personal service? Better they get to it before you have to deal with it, right?`],
    ["Yes to the card", "Awesome, I appreciate that. Should I text it or email it?"],
    ["Read it back, then", `Got it, sending it now. Feel free to pass it along to your residents, and keep it for yourself too. Thanks, [Name]. ${s.bye}`],
    ["No to the card", `All good, I appreciate your time. ${s.bye}`],
  ]],
  ["“Yes, I have something”", [
    ["", "Perfect, tell me what's going on with it."],
    ["Ask what they didn't cover", "Where's the property? When do you need it done by? Can you text me a few photos?"],
    ["Close", `Got it. Send those photos to ${PHONE} and I'll get you a price by [time]. If it looks good, we'll get you on the schedule.`],
    ["No photos", "No problem, I can come take a look. Is [day] or [day] better?"],
  ]],
  ["“We already have someone”", [["", "Glad you've got somebody. Mind if I send my card as a backup for when they're booked?"]]],
  ["“How much do you charge?”", [["", "It depends on the size and how much there is to haul. Text me photos and I'll get you a price."]]],
];

export const fwOther = (s) => [
  ["Getting to the right person", [
    ["“I'm busy right now.”", [["", "No problem, I'll be quick another time. Is later today or tomorrow better?"]]],
    ["“I'm not the one who handles that.”", [["", "Got it, who would be the best person to talk to? Is there a good number or email for them?"]]],
    ["“Just email me something.”", [["", "Sure, what's the best email? And what comes up most for you, so I send the right thing?"]]],
    ["“How'd you get my number?”", [["Tell them the truth, like", "I found it on your website."]]],
    ["“Don't call again.”", [["", "Got it, I'll take you off my list."], ["Then", "Take them off right away."]]],
  ]],
  ["About the work", [
    ["“What's included in a turnover?”", [["", "We handle the cleanout and haul-off, and get the place cleared for your next crew. What does your turnover usually need?"]]],
    ["“Do you do painting or repairs?”", [["", "That's not our main thing, but we can get it cleared out and ready for them."]]],
    ["“What areas do you cover?”", [["", "South Central and North Florida. Where are your properties?"]]],
    ["“How soon can you come out?”", [["", "When do you need it done?"], ["Then", "Give a day you know you can make."]]],
    ["“Can you give me a price right now?”", [["", "I want to give you a real number, so let me see it first."]]],
    ["“Who's been calling you?”", [["", "Mostly private contractors with prep work they don't want to deal with, or residents getting a head start on spring cleaning."]]],
  ]],
  ["About the business", [
    ["“Are you licensed and insured?”", [["Only say what's true today. If insured", "Yes, I can send you the certificate."], ["If you're in the process", "Not yet, I'm working on that now."]]],
    ["“Can you get on our vendor list?”", [["", "Yes, what do you need from me?"], ["Expect", "A W-9 and proof of insurance."]]],
    ["“Who else have you worked with?”", [["Then", "Name one or two real jobs and offer photos."]]],
  ]],
  ["Voicemail, text and follow-up", [
    ["Voicemail", [["", `Hey [Name], it's Yahseh with Fieldwork. We help property managers with things like cleanups, move-outs and turnovers, even in the most unexpected moments. If something comes up, text me photos at ${PHONE} and I'll get you a price. Again, ${PHONE}.`]]],
    ["Text to send with your card", [["", "Hey [Name], it's Yahseh with Fieldwork. Here's my card like I mentioned. Anyone who needs a cleanup or garage cleanout can text me photos and I'll get them a price. Thanks for passing it along!"]]],
    ["2 to 3 weeks after the card", [["", "Hey [Name], it's Yahseh with Fieldwork. Just making sure you got my card. Anything come up on your end?"]]],
    ["A couple of months after a no", [["", `Hey [Name], it's Yahseh with Fieldwork. ${s.talked} Just checking in, anything come up that you need a hand with?`]]],
  ]],
];
