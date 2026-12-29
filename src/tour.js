// Tutorial mode: a guided pop-up sequence for whichever page you're on.
// Turn it on with the ? button at the top. While it's on, each page you open walks you through its parts once.
// Each step points at one part of the page; steps whose part isn't on screen (an empty list, a hidden button) are skipped.

const STEPS = {
  today: [
    { title: "Welcome to Today", text: "This is your home base. Each morning it shows what needs you, most urgent first." },
    { sel: ".todos", title: "Do next", text: "Your to-do list. Tap a card to go straight to that work. When this list is empty, you're caught up." },
    { sel: ".stats", title: "Your pipeline", text: "Total leads, how many are ready for callers, and total acres. Tap a number to see those leads." },
    { sel: ".factspill", title: "Background lookups", text: "When this shows, land facts are being looked up from public maps. Keep working; it fills in on its own." },
    { sel: ".tabbar", title: "The tabs", text: "Today, Leads (every property), Calls (the calling screen) and More (Fieldwork, buyers, pricing, mail, numbers and your team)." },
    { sel: ".top .me", title: "Your account", text: "Your login and the Log out button." },
    { sel: "#tourbtn", title: "Tutorial mode", text: "Tutorial mode is on, so every page you open will walk you through itself once. Tap here any time to turn it off or on." },
  ],
  leads: [
    { sel: ".pagehead .btn", title: "Find leads", text: "Bring in new properties: the county records scan, the notice scan, uploads, adding one by hand, and the hand-pull list." },
    { sel: ".searchrow input", title: "Search", text: "Find a lead by owner name, county or parcel number." },
    { sel: ".searchrow select", title: "Sort", text: "Best first puts the leads most likely to sell on top. You can also sort by size or by newest." },
    { sel: ".ownernudge", title: "Owner steps", text: "When owners need a phone number, a Do Not Call check or your OK, it shows here. Tap the button to go straight to it." },
    { sel: ".chipbtn", has: "Ready to call", title: "Ready to call", text: "Leads your callers can call now: a cleared number and the right stage." },
    { sel: ".chipbtn.owner", has: "Waiting", title: "Waiting for your OK", text: "Owners whose numbers passed the Do Not Call checks. Approve them here to send their leads to your callers." },
    { sel: ".chipbtn.owner", has: "To check", title: "To check", text: "Owners who still need a phone number or a Do Not Call check. Tap it, then Find numbers and check: one button runs the skip trace and the Do Not Call check." },
    { sel: ".leadcard", title: "A lead", text: "One property: acres, county, owner and why it's a lead. The right-hand tag is its stage. 🌲 emerald = CLT approved, 🌲 amber = CLT suggested, 🏠 red = a building on the map. Tap to open it." },
  ],
  lead: [
    { sel: ".leadhead", title: "The property", text: "Acres, county and where this lead is in your pipeline. The pin line is the land's own street address, when the county has one. It's not the owner's mailing address." },
    { sel: ".gmrow", title: "Maps and records", text: "Google Maps drops a pin on this land; switch to satellite there. The record button opens the county's page for this parcel. In NC counties it copies the parcel number first: paste it into their search." },
    { sel: ".ownerbox", title: "The owner", text: "Who owns it, their phone and whether they're cleared to call. The button at the bottom is the one next step for this lead." },
    { sel: ".notecard", title: "Notes", text: "Where this lead came from and anything worth knowing." },
    { sel: ".cltcard", title: "Land trust check", text: "What public maps say about this land for the land trust. Visit it, then tap Approve for CLT to turn its tag emerald." },
    { sel: ".buyercard .bestline", title: "Who pays most", text: "The kind of buyer who'd pay the most for this land, and roughly what they'd pay. Open \"Every buyer type\" to compare." },
    { sel: ".offerline", title: "Your offer", text: "Open at: your first offer. Walk away above: the most you'd pay and still keep your smallest fee." },
    { sel: ".factrow", title: "Land facts", text: "Looked up from maps: road access, water and sewer, trees, wet ground. Tap a chip to correct it; your corrections are never overwritten." },
    { sel: ".buyercard .row2 .btn", has: "GIS", title: "See it on the map", text: "The parcel's boundary on satellite. Look for buildings and road access before you make an offer." },
    { sel: ".folds", title: "Details", text: "Everything else about the lead, folded away. Tap a section to open and edit it." },
    { sel: ".center-link .link", title: "Not a fit?", text: "Pass on a lead here. It leaves your lists but isn't deleted." },
  ],
  findleads: [
    { sel: ".card", has: "Every morning", title: "County records scan", text: "Every morning the app adds vacant tracts whose owners live out of state or are heirs, straight from county tax records. Set the smallest tract and how many new leads per county a day." },
    { sel: ".card .row2", has: "Johnston", title: "Add a county's matches now", text: "Tap a county to add all of its matching tracts right away instead of waiting for tomorrow's run." },
    { sel: ".row2", has: "Upload", title: "Add your own", text: "Upload a spreadsheet of leads, or add one property by hand." },
    { sel: ".countycards", title: "Notice scan", text: "Twice a week Claude reads county sites and newspapers for foreclosures, estates and tax sales. Tap a county to see what it found." },
    { sel: ".tasks .task", title: "To pull by hand", text: "Sites that block automatic searches, one card each. Follow a card's steps, tick it, and send what you find to Claude in the project chat." },
    { sel: ".main > .folds", title: "History", text: "Past scans and the full list of sources checked." },
  ],
  queue: [
    { sel: ".qprog", title: "Your progress", text: "Where you are in today's list of calls." },
    { sel: ".qhead", title: "Who you're calling", text: "The owner, their land, and which script fits them." },
    { sel: ".card.say", title: "Say this", text: "Read the opening as written. \"More help\" has answers to the questions owners usually ask." },
    { sel: ".main > .notesfold", title: "Earlier calls", text: "Notes from past calls to this owner. Read them before you dial." },
    { sel: ".othernums", title: "Other numbers", text: "Open this for more numbers that were found. Only ones that passed the Do Not Call check can be called." },
    { sel: ".callbar", title: "Call and log it", text: "Tap Call to dial. When you hang up, pick what happened. The next owner comes up on its own." },
    { sel: ".tabbar", title: "The tabs", text: "Move between screens here. Calls always brings you back to this calling screen." },
    { sel: "#tourbtn", title: "Tutorial mode", text: "Tap here any time to turn the tutorial off or on." },
  ],
  pricing: [
    { sel: ".card", has: "Your offer", title: "Your offer", text: "Open at a percent of market value. Set the fee you aim for and the smallest fee that still makes a deal worth doing." },
    { sel: ".receipt", title: "Worked example", text: "Shows what you'd make at each offer. It updates as you change the boxes." },
    { sel: ".chiprow.areas", title: "Price per acre", text: "What land sells for, by county and size. Tap a county, tap a price to change it, or tap + County to add one." },
    { sel: ".buyerrows", title: "What each buyer can pay", text: "How each kind of buyer values land. Tap one to adjust its numbers." },
    { sel: ".main > p.mid", title: "Saving", text: "Every save here reprices all your open leads right away." },
  ],
  outreach: [
    { sel: ".seg", title: "Mail or texts", text: "Switch between the mail sequence and texting." },
    { sel: ".hero", title: "On or off", text: "Whether it's running, and exactly what's needed to turn it on." },
    { sel: ".mailsteps", title: "The mail sequence", text: "A letter, then two postcards a few weeks apart, sent on their own to owners at Ready to contact or Contacted." },
  ],
  buyers: [
    { sel: ".pagehead .btn", title: "Add a buyer", text: "Add an investor and what they buy: size, counties, price per acre." },
    { sel: ".chiprow", title: "Filters", text: "Active buyers, new sign-ups waiting for your review, or everyone." },
    { sel: ".leadcard", title: "A buyer", text: "What they buy. Tap to see your leads that fit them, deals under contract first." },
    { sel: ".actioncard", title: "Sign-up link", text: "Send this link to investors so they can add themselves. New sign-ups wait for your OK." },
  ],
  numbers: [
    { sel: ".filters", title: "Filters", text: "Narrow everything on this page to one county or one stage." },
    { sel: ".tiles", title: "Totals", text: "Your pipeline at a glance." },
    { sel: ".grid2", title: "Charts", text: "Leads by dial status, stage, county and lead signal." },
    { sel: ".tablewrap", title: "Top leads", text: "Your best leads by call priority." },
  ],
  more: [
    { sel: ".morelist", title: "Business tools", text: "Fieldwork, buyers, pricing, mail and texts, and your numbers." },
    { sel: ".morelist:nth-of-type(2)", title: "Team and account", text: "Logins for your callers, the call scripts, and your own account." },
  ],
  users: [
    { sel: ".pagehead .btn", title: "Add a login", text: "Makes an access code for a caller or manager right away. No email needed." },
    { sel: ".card.login", title: "Logins", text: "Tap a group or person to change their role, give them a new code, or turn them off." },
  ],
  scripts: [
    { sel: ".chiprow", title: "Owner type", text: "Pick the kind of owner to see the script for heirs, foreclosures or back taxes." },
    { sel: ".card.say", title: "Opening lines", text: "What to say first, and how to answer." },
    { sel: ".folds", title: "More help", text: "Voicemail, questions to ask, and answers to common questions." },
    { sel: ".rules", title: "Rules you never break", text: "Calling hours, Do Not Call requests, honesty. Every caller follows these." },
  ],
  fieldwork: [
    { sel: ".pagehead .btn", title: "Add a lead", text: "Paste a Google profile and the app fills in the name, address, phone and website." },
    { sel: ".seg", title: "Three parts", text: "Script has the answers you'll hear most. Other responses has everything else, plus voicemail and follow-ups. Leads is who you're calling." },
    { sel: ".card.say", title: "Opener", text: "Say this first, then stop and let them answer." },
    { sel: ".folds", title: "What they say", text: "Tap what they said to see what to say back." },
  ],
  account: [
    { sel: ".main .card", title: "Your login", text: "Your name and role. Keep your access code private." },
    { sel: ".main > .btn", title: "Log out", text: "Log out on shared phones." },
  ],
  map: [
    { sel: ".gismap", title: "Satellite map", text: "Yellow is this parcel, white lines are neighbors, blue is flood zone. Pinch to zoom; look for buildings and roads." },
    { sel: ".main > .row2", title: "County map", text: "Opens the county's official map with the parcel number copied, or Google Maps." },
  ],
  owner: [{ title: "Owner", text: "Everything about one owner: phone, mailing address, Do Not Call status and every tract they own. Edits here apply to all their leads." }],
  owners: [{ sel: ".chiprow", title: "All owners", text: "Every owner record, including cleared and blocked ones. Day-to-day owner work happens on Leads." }],
  buyer: [{ title: "Buyer", text: "One buyer: what they buy, and your leads that fit them, deals under contract first." }],
  new: [{ title: "Add one lead", text: "Fill in what you know. The app looks up the rest from public maps within a few minutes." }],
  import: [{ title: "Upload a list", text: "Choose a spreadsheet of leads. The app matches columns, skips leads you already have, and looks up land facts for the new ones." }],
};

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};
let seen = new Set(); // pages already toured since tutorial mode was turned on
let active = null; // the running tour

export const tourOn = () => store.get("tourMode") === "on";
// Callers see the Calls screen at every address, so go by what's on screen first.
const pageKey = () => document.querySelector(".main .callbar, .main .qprog") ? "queue"
  : (location.hash.replace(/^#\/?/, "").split(/[/?]/)[0] || "today").replace("dashboard", "today");

export function setTour(on) {
  store.set("tourMode", on ? "on" : null);
  seen = new Set();
  document.getElementById("tourbtn")?.classList.toggle("on", on);
  if (on) startTour(true); else stopTour();
}

// Called after every page render; waits until the page has finished loading.
let pending = null;
export function tourAfterRender() {
  clearTimeout(pending);
  if (!tourOn()) return;
  pending = setTimeout(() => {
    if (document.querySelector(".main .loading")) return tourAfterRender();
    const key = pageKey();
    if (!seen.has(key) && (!active || active.key !== key)) startTour(false);
  }, 600);
}

const visible = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
function findTarget(step) {
  if (!step.sel) return null;
  for (const el of document.querySelectorAll(step.sel)) if (visible(el) && (!step.has || el.textContent.includes(step.has))) return el;
  return undefined; // wanted a target but it isn't on this page right now: skip the step
}

export function startTour(fromButton) {
  stopTour();
  const key = pageKey();
  const steps = (STEPS[key] || []).filter((s) => findTarget(s) !== undefined);
  seen.add(key);
  if (!steps.length) { if (fromButton) bubbleOnly("Tutorial mode is on", "This page has nothing to explain. Every page you open will walk you through itself once."); return; }
  active = { key, steps, i: 0 };
  const shade = Object.assign(document.createElement("div"), { className: "tour-shade" });
  const spot = Object.assign(document.createElement("div"), { className: "tour-spot" });
  const tip = Object.assign(document.createElement("div"), { className: "tour-tip", role: "dialog" });
  tip.setAttribute("aria-live", "polite");
  shade.onclick = (e) => e.stopPropagation(); // the page waits while the tour runs
  document.body.append(shade, spot, tip);
  Object.assign(active, { shade, spot, tip });
  active.onMove = () => place();
  window.addEventListener("resize", active.onMove);
  window.addEventListener("scroll", active.onMove, { passive: true });
  show();
}

export function stopTour() {
  if (!active) return;
  window.removeEventListener("resize", active.onMove);
  window.removeEventListener("scroll", active.onMove);
  active.shade?.remove(); active.spot?.remove(); active.tip?.remove();
  active = null;
}

function bubbleOnly(title, text) {
  active = { key: pageKey(), steps: [{ title, text }], i: 0 };
  const shade = Object.assign(document.createElement("div"), { className: "tour-shade" });
  const tip = Object.assign(document.createElement("div"), { className: "tour-tip", role: "dialog" });
  document.body.append(shade, tip);
  Object.assign(active, { shade, tip, spot: null, onMove: () => {} });
  show();
}

function show() {
  const { steps, i, tip } = active;
  const s = steps[i];
  const target = findTarget(s);
  if (target) target.scrollIntoView({ block: "center", behavior: "smooth" });
  const btn = (label, cls, fn) => { const b = document.createElement("button"); b.type = "button"; b.className = cls; b.textContent = label; b.onclick = fn; return b; };
  tip.replaceChildren(
    Object.assign(document.createElement("div"), { className: "tour-count", textContent: steps.length > 1 ? `${i + 1} of ${steps.length}` : "Tutorial" }),
    Object.assign(document.createElement("h3"), { textContent: s.title }),
    Object.assign(document.createElement("p"), { textContent: s.text }),
    (() => {
      const row = document.createElement("div"); row.className = "tour-btns";
      row.append(btn(i === steps.length - 1 ? "Close" : "Skip", "link quiet", stopTour));
      const right = document.createElement("div");
      if (i > 0) right.append(btn("Back", "btn", () => { active.i--; show(); }));
      right.append(btn(i === steps.length - 1 ? "Done" : "Next", "btn primary", () => { if (active.i >= steps.length - 1) return stopTour(); active.i++; show(); }));
      row.append(right);
      return row;
    })());
  place();
  setTimeout(() => active && place(), 350); // after the smooth scroll settles
  tip.querySelector(".btn.primary")?.focus({ preventScroll: true });
}

function place() {
  if (!active) return;
  const { steps, i, spot, tip } = active;
  const target = findTarget(steps[i]);
  const vw = window.innerWidth, vh = window.innerHeight, pad = 6, gap = 12;
  const w = Math.min(340, vw - 24);
  tip.style.width = `${w}px`;
  if (!target || !spot) {
    if (spot) spot.style.display = "none";
    active.shade.classList.add("dim");
    tip.style.left = `${(vw - w) / 2}px`; tip.style.top = `${Math.max(24, (vh - tip.offsetHeight) / 2)}px`;
    return;
  }
  active.shade.classList.remove("dim");
  const r = target.getBoundingClientRect();
  const top = Math.max(4, r.top - pad), bottom = Math.min(vh - 4, r.bottom + pad);
  Object.assign(spot.style, { display: "block", left: `${Math.max(4, r.left - pad)}px`, top: `${top}px`, width: `${Math.min(vw - 8, r.width + pad * 2)}px`, height: `${Math.max(0, bottom - top)}px` });
  const th = tip.offsetHeight;
  let y = bottom + gap;
  if (y + th > vh - 8) y = top - gap - th; // no room below: go above
  if (y < 8) y = Math.max(8, vh - th - 8); // tall target: pin to the bottom of the screen
  const x = Math.min(Math.max(12, r.left + r.width / 2 - w / 2), vw - w - 12);
  tip.style.left = `${x}px`; tip.style.top = `${y}px`;
}
