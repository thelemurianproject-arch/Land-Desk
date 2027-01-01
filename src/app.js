import { setTour, tourOn, tourAfterRender, stopTour } from "./tour.js";
import { cltAssess, cltApproved, CLT_SUGGEST_AT } from "./clt.js";
import { RULES, TRACKS, VOICEMAIL, DISCOVERY, OBJECTIONS, trackKey, fill } from "./scripts.js";
import { FW_OPENER, fwMain, fwOther, season } from "./fieldwork.js";
import { buildingHold, buildingPending } from "./buildings.js";
import { FW_STATUSES, parseProfile, formatPhone } from "./fwleads.js";
import { parseCSV, TARGETS, autoMap, buildRows } from "./importer.js";

// ---------- tiny DOM helpers (all text goes through textContent: no HTML injection)
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else if (k === "checked") el.checked = !!v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const $app = () => document.getElementById("app");
function mount(...nodes) { const a = $app(); stopTour(); a.replaceChildren(...nodes); window.scrollTo(0, 0); tourAfterRender(); }
// Let builders pass null/false for "nothing here" without it showing up as text.
const _rc = Element.prototype.replaceChildren;
Element.prototype.replaceChildren = function (...n) { return _rc.apply(this, n.flat(Infinity).filter((x) => x != null && x !== false)); };

// ---------- state
const S = { user: null, role: null, company: "[Company]", callback: "[callback number]", missing: [] };

// ---------- API
async function api(path, opts = {}) {
  const res = await fetch(`/api/${path}`, {
    method: opts.method || "GET",
    headers: opts.body ? { "Content-Type": "application/json" } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== "login" && S.user) { S.user = null; loginScreen("You were logged out. Enter your code again."); }
  if (!res.ok) { const e = new Error(data.error || `Error ${res.status}`); e.setup = data.setup; throw e; }
  return data;
}

// ---------- formatting
const fmtMoney = (n) => (n == null || n === "" ? "-" : "$" + Number(n).toLocaleString("en-US", { maximumFractionDigits: 0 }));
const fmtNum = (n, d = 0) => (n == null || n === "" ? "-" : Number(n).toLocaleString("en-US", { maximumFractionDigits: d }));
const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const first = (v) => arr(v)[0] ?? "";
const pct = (v) => (v == null || v === "" ? "-" : Math.round(Number(v) * 100) + "%");
function clockText() {
  const o = { hour: "numeric", minute: "2-digit" };
  const et = new Date().toLocaleTimeString("en-US", { ...o, timeZone: "America/New_York" });
  const mnl = new Date().toLocaleTimeString("en-US", { ...o, timeZone: "Asia/Manila" });
  return `Eastern ${et} · Manila ${mnl}`;
}
function etHour() { return Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: "America/New_York" }).format(new Date())); }

function toast(msg, kind = "ok") {
  const t = h("div", { class: `toast ${kind}` }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}
function errorBox(err) {
  if (err.setup) return setupScreen();
  return h("div", { class: "card error" }, h("strong", {}, "Something went wrong. "), err.message || String(err));
}
const loading = () => h("div", { class: "loading" }, "Loading…");

// ---------- layout
// Four tabs for managers, two for callers. Everything else lives under More.
const TABS = {
  manager: [["#/today", "Today", "☀"], ["#/leads", "Leads", "▦"], ["#/queue", "Calls", "☎"], ["#/more", "More", "☰"]],
  caller: [["#/queue", "Calls", "☎"], ["#/scripts", "Script", "✎"]],
};
const MORE_PATHS = ["more", "fieldwork", "findleads", "owners", "owner", "buyer", "pricing", "buyers", "outreach", "sources", "users", "account", "numbers", "import", "skiptrace", "hot", "new", "scripts"];
function nav() {
  const here = (location.hash.replace(/^#\//, "").split("?")[0].split("/")[0]) || "";
  const tabs = TABS[S.role === "manager" ? "manager" : "caller"];
  const active = (href) => { const p = href.slice(2); return here === p || (S.role === "manager" && p === "more" && MORE_PATHS.includes(here)) || (p === "leads" && (here === "lead" || here === "map")); };
  return h("nav", { class: "tabbar" }, tabs.map(([href, label, icon]) =>
    h("a", { href, class: active(href) ? "active" : "" }, h("span", { class: "ti", "aria-hidden": "true" }, icon), h("span", {}, label))));
}
// Callers work from Manila, so they see both clocks; managers see Eastern only.
function etClock() { return S.role === "manager" ? new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }) + " Eastern" : clockText(); }
function shell(title, ...content) {
  return h("div", { class: "shell" },
    h("header", { class: "top" },
      h("div", { class: "brand" }, h("span", { class: "leaf" }, "❦"), " ", S.company),
      factsPill(),
      h("div", { class: "clock", id: "clock" }, etClock()),
      h("button", { class: "tourbtn" + (tourOn() ? " on" : ""), id: "tourbtn", type: "button", "aria-label": "Tutorial mode", title: "Tutorial mode", onclick: () => setTour(!tourOn()) }, "?"),
      h("a", { class: "me", href: "#/account", "aria-label": "My account" }, (S.user?.name || "?").trim().charAt(0).toUpperCase())),
    nav(),
    h("main", { class: "main" }, title ? h("h1", {}, title) : null, ...content));
}
setInterval(() => { const c = document.getElementById("clock"); if (c) c.textContent = etClock(); }, 30000);

// ---------- auth screens
function loginScreen(msg) {
  const code = h("input", { type: "text", placeholder: "Your code, like bear-river-42", autocomplete: "off", autocapitalize: "none", spellcheck: "false", required: true });
  const err = h("div", { class: "form-error" }, msg || "");
  const btn = h("button", { class: "btn primary", type: "submit" }, "Log in");
  // Shared team codes ask for your first name, so call notes show who called.
  const name = h("input", { type: "text", placeholder: "Your first name", autocomplete: "given-name" });
  const nameBox = h("label", { class: "hidden" }, h("span", {}, "This is a team code. What's your first name?"), name);
  const form = h("form", {
    class: "card auth", onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ""; btn.disabled = true;
      try {
        const r = await api("login", { method: "POST", body: { code: code.value, name: name.value } });
        if (r.needsName) { nameBox.classList.remove("hidden"); name.focus(); btn.textContent = "Continue"; btn.disabled = false; return; }
        await boot();
      } catch (x) { err.textContent = x.message; btn.disabled = false; }
    },
  },
    h("h1", {}, S.company),
    h("p", { class: "muted" }, "Land acquisition team login"),
    code, nameBox, btn, err,
    h("p", { class: "muted small" }, "Enter the access code your manager gave you. Lost it? Ask your manager for a new one."));
  mount(h("div", { class: "center" }, form));
}
function setupScreen() {
  const labels = {
    AIRTABLE_TOKEN: "Airtable access token (secret)", AIRTABLE_BASE_ID: "Airtable base ID",
    MANAGER_EMAIL: "Manager email", COMPANY_NAME: "Company name", CALLBACK_NUMBER: "Callback number",
  };
  return h("div", { class: "card warn" },
    h("h2", {}, "Finish setup"),
    h("p", {}, "The app is running but isn't connected to Airtable yet. In Netlify, open this project → Project configuration → Environment variables, add what's missing, then redeploy:"),
    h("ul", {}, (S.missing.length ? S.missing : ["AIRTABLE_TOKEN"]).map((k) => h("li", {}, h("code", {}, k), " - ", labels[k] || k))));
}

function accountView() {
  mount(shell("My account", h("div", { class: "card" },
    h("h3", {}, S.user?.name || ""),
    h("p", {}, `Role: ${S.role}`),
    h("p", { class: "muted small" }, "You log in with your access code. Keep it private: anyone with your code can log in as you. If you lose it or think someone saw it, ask your manager for a new one. The old code stops working right away.")),
    h("button", { class: "btn wide", type: "button", onclick: async () => { await api("logout", { method: "POST" }).catch(() => null); location.hash = "#/"; location.reload(); } }, "Log out")));
}

// ---------- CALLER: Dial Queue
let queueCache = [];
async function queueView() {
  mount(shell("", loading()));
  let data;
  try { data = await api("queue"); } catch (e) { return mount(shell("Calls", errorBox(e))); }
  queueCache = data.records;
  if (!queueCache.length) {
    const hr = etHour();
    const closed = hr < 8 || hr >= 20;
    return mount(shell("", h("div", { class: "card done" },
      h("div", { class: "big" }, closed ? "☾" : "✓"),
      h("h2", {}, closed ? "Calling hours are over" : "No one to call right now"),
      h("p", { class: "muted" }, closed ? `You can call from 8am to 8pm Eastern. It's ${clockText()}.` : "New leads show up here when your manager sends them, or when a callback is due."),
      h("button", { class: "btn wide", onclick: queueView }, "Check again"))));
  }
  renderLead(0, "before");
}
// Drop-down with the other numbers skip tracing found. dial(phone) runs when one is tapped.
function otherNumbers(r, i, step, dial) {
  const o = r.others; if (!o) return null;
  const total = o.ok.length + o.unchecked + o.blocked; if (!total) return null;
  const err = h("p", { class: "form-error" });
  const row = (n, right) => h("div", { class: "onum" }, h("div", {}, h("b", {}, n.phone), n.type ? h("span", { class: "muted small" }, ` ${n.type}`) : null), right);
  return h("details", { class: "card othernums", open: r.numsOpen ? true : null, ontoggle: (e) => { r.numsOpen = e.currentTarget.open; } },
    h("summary", {}, `Other numbers (${total})`),
    o.ok.map((n) => row(n, h("a", { class: "btn primary", href: `tel:${n.phone.replace(/[^\d+]/g, "")}`, onclick: () => dial(n.phone) }, "Call"))),
    o.check.map((n) => row(n, h("button", { class: "btn", type: "button", onclick: async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = "Checking…"; err.textContent = "";
      try {
        const d = await api("skiptrace/number", { method: "POST", body: { parcelId: r.id, phone: n.phone } });
        r.others = d.others; r.numsOpen = true;
        if (d.result === "TCPA litigator") { toast("Litigator: this owner is blocked now. Don't call.", "bad"); queueCache.splice(i, 1); return queueCache.length ? renderLead(Math.min(i, queueCache.length - 1)) : queueView(); }
        toast(d.result === "clean" ? "Clear to call." : "On a Do Not Call list. Blocked.", d.result === "clean" ? undefined : "bad");
        renderLead(i, step);
      } catch (x) { err.textContent = x.message; b.disabled = false; b.textContent = "Check first"; }
    } }, "Check first"))),
    o.check.length ? h("p", { class: "muted small" }, "Each check looks at the Do Not Call lists and uses up to 5 credits. It's good for 31 days.") : null,
    !o.check.length && o.unchecked ? h("p", { class: "muted small" }, `${o.unchecked} not checked yet. Ask your manager.`) : null,
    o.blocked ? h("p", { class: "muted small" }, `${o.blocked} hidden: on a Do Not Call list.`) : null, err);
}
// One lead, two steps: before the call (who, what to say, call) and after (what happened).
function renderLead(i, step = "before") {
  const r = queueCache[i]; if (!r) return queueView();
  const f = r.fields;
  const k = trackKey(f["Script Track"]); const T = TRACKS[k];
  const owner = niceName(first(f["Owner Name (lookup)"])) || "the owner";
  // Fill in the caller's own first name, and the family name for heirs.
  const me = S.user?.name && !/^(managers|callers|manager \(setup code\))$/i.test(S.user.name) ? S.user.name.split(" ")[0] : "";
  const fam = (first(f["Owner Name (lookup)"]) || "").split(/[ ,]/)[0];
  const ctx = { company: S.company, callback: S.callback, county: f["County"], acres: f["Acres"], owner, me, family: fam ? niceName(fam) : "" };
  const phone = first(f["Owner Phone"]);
  const progress = h("div", { class: "qprog" }, h("span", {}, `Lead ${i + 1} of ${queueCache.length}`),
    h("span", { class: "bar" }, h("span", { style: `width:${((i + 1) / queueCache.length) * 100}%` })));
  const head = h("div", { class: "qhead" },
    h("h1", {}, owner),
    h("p", {}, f["Caller Summary"] || ""),
    h("span", { class: `badge track-${k}` }, `${T.name} script`));
  const earlier = f["Caller Notes"] ? h("details", { class: "notesfold" }, h("summary", {}, `Earlier calls (${f["Call Attempts"] || 0})`), h("pre", { class: "notes" }, f["Caller Notes"])) : null;
  const others = otherNumbers(r, i, step, (n) => { r.dialed = n; setTimeout(() => renderLead(i, "after"), 600); });
  const skip = queueCache.length > 1 ? h("button", { class: "link quiet", type: "button", onclick: () => renderLead((i + 1) % queueCache.length, "before") }, "Skip this one for now") : null;

  if (step === "before") {
    return mount(shell("", progress, head,
      h("div", { class: "card say" },
        h("div", { class: "saylabel" }, "Say this"),
        h("p", { class: "opener" }, fill(T.opener, ctx)),
        h("details", { class: "help" }, h("summary", {}, "More help"),
          h("ul", {}, T.notes.map((n) => h("li", {}, fill(n, ctx)))),
          h("details", {}, h("summary", {}, "If you get voicemail"), h("p", {}, fill(VOICEMAIL, ctx))),
          h("details", {}, h("summary", {}, "Questions to ask if they're open"), h("ol", {}, DISCOVERY.map((d) => h("li", {}, d)))),
          h("details", {}, h("summary", {}, "If they ask…"), h("dl", {}, OBJECTIONS.map(([qq, a]) => [h("dt", {}, qq), h("dd", {}, fill(a, ctx))]))))),
      earlier,
      h("div", { class: "callbar" },
        phone ? h("a", { class: "btn call", href: `tel:${String(phone).replace(/[^\d+]/g, "")}`, onclick: () => { r.dialed = ""; setTimeout(() => renderLead(i, "after"), 600); } }, `📞  Call ${phone}`)
              : h("p", { class: "form-error" }, "No phone on file. Skip this one."),
        others,
        h("div", { class: "callsub" }, h("button", { class: "link", type: "button", onclick: () => renderLead(i, "after") }, "Already called? Log it"), skip))));
  }

  // After the call: one tap for what happened, then save.
  const outs = [
    ["No answer / voicemail", "No answer", "Or you left a voicemail", ""],
    ["Call back later", "Call back", "They gave you a day", ""],
    ["Interested - send to manager", "Interested", "Goes to your manager now", "go"],
    ["Not interested", "Not interested", "Doesn't want to sell", ""],
    ["Wrong number", "Wrong number", "Not the owner", ""],
    ["Asked not to be called", "Do not call", "They said stop", "stop"],
  ];
  let picked = "";
  const date = h("input", { type: "date" });
  const dateBox = h("label", { class: "hidden" }, h("span", {}, "What day did they say?"), date);
  const notes = h("textarea", { rows: 3, placeholder: "What did they say? Names, best time to call, anything about the land." });
  const err = h("p", { class: "form-error" });
  const save = h("button", { class: "btn primary wide", type: "button", disabled: true }, "Pick what happened");
  const wrongTip = h("p", { class: "small warn hidden" }, "There are other numbers to try above. Saving Wrong number takes this owner off your list.");
  const btns = outs.map(([val, label, sub, tone]) => h("button", { type: "button", class: `outbig ${tone}`, onclick: (e) => {
    picked = val; btns.forEach((b) => b.classList.remove("on")); e.currentTarget.classList.add("on");
    dateBox.classList.toggle("hidden", val !== "Call back later");
    wrongTip.classList.toggle("hidden", val !== "Wrong number" || !(r.others?.ok.length || r.others?.check.length));
    save.disabled = false; save.textContent = val === "Asked not to be called" ? "Remove them and go to next" : "Save and go to next";
    err.textContent = "";
  } }, h("b", {}, label), h("span", {}, sub)));
  save.onclick = async () => {
    err.textContent = "";
    if (picked === "Call back later" && !date.value) return (err.textContent = "Pick the day they gave you.");
    save.disabled = true;
    try {
      await api(`call/${r.id}`, { method: "POST", body: { outcome: picked, nextDate: date.value || undefined, notes: [r.dialed ? `Called ${r.dialed}.` : "", notes.value].filter(Boolean).join(" ") } });
      toast(picked === "Asked not to be called" ? "Removed. They won't be called again." : picked.startsWith("Interested") ? "Sent to your manager. Nice work." : "Saved.");
      queueCache.splice(i, 1);
      queueCache.length ? renderLead(Math.min(i, queueCache.length - 1), "before") : queueView();
    } catch (x) { err.textContent = x.message; save.disabled = false; }
  };
  mount(shell("", progress,
    h("div", { class: "qhead small" }, h("h1", {}, owner), phone ? h("p", {}, h("a", { href: `tel:${String(phone).replace(/[^\d+]/g, "")}` }, `Call again: ${phone}`)) : null,
      r.dialed ? h("p", { class: "muted small" }, `Last dialed: ${r.dialed}`) : null),
    others,
    h("h2", { class: "section" }, "How did it go?"),
    h("div", { class: "outgrid" }, btns),
    wrongTip, dateBox, notes, save, err,
    h("p", { class: "mid" }, h("button", { class: "link quiet", type: "button", onclick: () => renderLead(i, "before") }, "‹ Back to the script"))));
}

// ---------- Script: one script at a time, rules on top, help folded
let scriptPick = "A";
function scriptsView() {
  const me = S.user?.name && !/^(managers|callers|manager \(setup code\))$/i.test(S.user.name) ? S.user.name.split(" ")[0] : "";
  const ctx = { company: S.company, callback: S.callback, me };
  const SHORT = { A: "Any owner", B: "Heirs", C: "Foreclosure", D: "Behind on taxes" };
  const body = h("div");
  const chips = h("div", { class: "chiprow" });
  const draw = () => {
    chips.replaceChildren(...Object.keys(TRACKS).map((k) => h("button", { type: "button", class: "chipbtn" + (scriptPick === k ? " on" : ""), onclick: () => { scriptPick = k; draw(); } }, SHORT[k] || TRACKS[k].name)));
    const t = TRACKS[scriptPick];
    body.replaceChildren(h("div", { class: "card say" },
      h("div", { class: "saylabel" }, t.name),
      h("p", { class: "opener" }, fill(t.opener, ctx)),
      h("ul", {}, t.notes.map((n) => h("li", {}, fill(n, ctx))))));
  };
  draw();
  mount(shell("",
    h("div", { class: "pagehead" }, h("h1", {}, "Script")),
    h("p", { class: "muted" }, "The Calls screen picks the right script for each owner. Practice them here."),
    chips, body,
    h("div", { class: "folds" },
      h("details", { class: "fold" }, h("summary", {}, h("b", {}, "If you get voicemail"), h("span", {}, "")), h("div", { class: "foldbody" }, h("p", {}, fill(VOICEMAIL, ctx)))),
      h("details", { class: "fold" }, h("summary", {}, h("b", {}, "Questions to ask"), h("span", {}, `${DISCOVERY.length}`)), h("div", { class: "foldbody" }, h("ol", {}, DISCOVERY.map((d) => h("li", {}, d))))),
      h("details", { class: "fold" }, h("summary", {}, h("b", {}, "If they ask…"), h("span", {}, `${OBJECTIONS.length}`)), h("div", { class: "foldbody" }, h("dl", {}, OBJECTIONS.map(([qq, a]) => [h("dt", {}, qq), h("dd", {}, fill(a, ctx))]))))),
    h("h2", { class: "section" }, "Rules you never break"),
    h("div", { class: "card rules" }, h("ol", {}, RULES.map((r) => h("li", {}, r))))));
}

// ---------- Fieldwork: Yahseh's own call script and leads, kept apart from the land side
let fwPick = "main";
let fwCache = null;
const FW_TABS = [["main", "Script"], ["other", "Other responses"], ["leads", "Leads"]];
const FW_TONE = { New: "gold", Called: "blue", "Card sent": "blue", "Follow up": "gold", "Got a job": "green", "Not interested": "grey", "Do not call": "red" };
const fwOff = (st) => st === "Not interested" || st === "Do not call";
function fieldworkView() {
  const s = season();
  const lines = (ls) => ls.map(([label, words]) => [label ? h("div", { class: "saylabel" }, label) : null, h("p", {}, words)]);
  const folds = (list) => h("div", { class: "folds" }, list.map(([they, ls]) =>
    h("details", { class: "fold" }, h("summary", {}, h("b", {}, they)), h("div", { class: "foldbody fw" }, lines(ls)))));
  const body = h("div");
  const seg = h("div", { class: "seg three" });
  const draw = () => {
    seg.replaceChildren(...FW_TABS.map(([k, label]) =>
      h("button", { type: "button", class: fwPick === k ? "on" : "", "aria-pressed": String(fwPick === k), onclick: () => { fwPick = k; draw(); } }, label)));
    if (fwPick === "leads") return fwLeadList(body);
    body.replaceChildren(...(fwPick === "main"
      ? [h("div", { class: "card say" }, h("div", { class: "saylabel" }, "Opener"), h("p", { class: "opener" }, FW_OPENER)),
         h("h2", { class: "section" }, "If they say…"), folds(fwMain(s))]
      : fwOther(s).flatMap(([title, list]) => [h("h2", { class: "section" }, title), folds(list)])));
  };
  draw();
  mount(shell("", h("a", { class: "back", href: "#/more" }, "‹ More"), h("div", { class: "pagehead" }, h("h1", {}, "Fieldwork"), h("a", { class: "btn primary round", href: "#/fieldwork/new" }, "+ Add lead")), seg, body));
}
async function fwLeadList(body) {
  body.replaceChildren(loading());
  try { fwCache = (await api("fwleads")).records; } catch (e) { if (fwPick === "leads") body.replaceChildren(errorBox(e)); return; }
  if (fwPick !== "leads") return;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const due = (f) => !fwOff(f.Status) && f["Follow-up"] && f["Follow-up"] <= today;
  const rank = (f) => (due(f) ? 0 : fwOff(f.Status) ? 3 : f.Status === "New" || !f.Status ? 1 : 2);
  const recs = [...fwCache].sort((a, b) => rank(a.fields) - rank(b.fields) || String(a.fields.Business).localeCompare(String(b.fields.Business)));
  body.replaceChildren(recs.length ? h("div", { class: "leadlist" }, recs.map((r) => { const f = r.fields; const st = f.Status || "New"; return h("a", { class: "leadcard", href: `#/fieldwork/${r.id}` },
    h("div", { class: "lc1" }, h("b", {}, f.Business || "No name"), h("span", { class: `badge ${due(f) ? "gold" : FW_TONE[st] || "grey"}` }, due(f) ? "Follow up now" : st)),
    h("div", { class: "lc2" }, [f["Property Manager"], f.Phone].filter(Boolean).join(" · ") || "No phone yet"),
    h("div", { class: "lc3" }, f.Address || " ")); }))
    : h("div", { class: "card empty" }, h("p", {}, "No Fieldwork leads yet. Copy a Google profile and paste it in."), h("a", { class: "btn primary", href: "#/fieldwork/new" }, "+ Add your first lead")));
}
const FW_FORM = [["Business", "text"], ["Property Manager", "text"], ["Phone", "tel"], ["Address", "text"], ["Website", "url"], ["Status", "select"], ["Follow-up", "date"], ["Notes", "textarea"]];
function fwForm(f) { return FW_FORM.map(([n, t]) => h("label", { class: t === "textarea" ? "wide" : "" }, h("span", {}, n), input(n, t, f[n] ?? "", n === "Status" ? FW_STATUSES : null))); }
const fwBack = () => h("a", { class: "back", href: "#/fieldwork", onclick: () => { fwPick = "leads"; } }, "‹ Fieldwork leads");

function fwNewView() {
  let extra = {}, run = 0, links = [];
  const say = h("p", { class: "muted", role: "status" }), err = h("div", { class: "form-error" });
  const box = h("textarea", { rows: 5, "aria-label": "Paste the Google profile", placeholder: "Paste the Google profile or its share link here" });
  const form = h("form", { class: "card" }), find = h("div");
  const el = (n) => form.querySelector(`[name="${CSS.escape(n)}"]`);
  // Fill only what's empty or what we filled ourselves, so nothing you typed is ever replaced.
  const auto = {};
  const put = (got) => { for (const [k, v] of Object.entries(got || {})) { const e = el(k); if (!v) continue; if (!e) { extra[k] = v; continue; } if (!e.value || e.value === auto[k]) { e.value = v; auto[k] = v; } } };
  const report = (note) => {
    const miss = ["Business", "Property Manager", "Phone", "Address", "Website"].filter((n) => !el(n).value);
    say.textContent = [note, miss.length ? `Still missing: ${miss.map((m) => m.toLowerCase()).join(", ")}.` : "Got everything. Check it, then save."].filter(Boolean).join(" ");
  };
  const read = async () => {
    const text = box.value.trim(); if (!text) return (say.textContent = "Paste a Google profile first.");
    const mine = ++run;
    for (const k of Object.keys(auto)) { if (el(k).value === auto[k]) el(k).value = ""; delete auto[k]; }
    extra = {};
    put(parseProfile(text, links));
    const link = extra["Google Link"];
    if (link && !el("Business").value) {
      say.textContent = "Opening the link…";
      const r = await api("fwleads/lookup", { method: "POST", body: { link } }).catch(() => null);
      if (mine !== run) return; put(r?.link);
    }
    let note = "";
    const site = el("Website").value;
    if (site && (!el("Property Manager").value || !el("Phone").value || !el("Address").value)) {
      say.textContent = "Checking their website for a manager's name…";
      const r = await api("fwleads/lookup", { method: "POST", body: { website: site } }).catch(() => null);
      if (mine !== run) return; put(r?.site);
      if (r?.site?.["Property Manager"]) note = `Found ${r.site["Property Manager"]} on their website. Double-check the name.`;
    } else if (!site && !el("Phone").value && el("Business").value) {
      say.textContent = "Google links leave out the phone number. Looking for their website…";
      const r = await api("fwleads/lookup", { method: "POST", body: { name: el("Business").value, address: el("Address").value } }).catch(() => null);
      if (mine !== run) return; put(r?.found);
      if (r?.found?.Phone) note = `Phone found on ${new URL(r.found.Website).hostname.replace(/^www\./, "")}. Check it's the right business before you call.`;
      else if (r?.found?.Website) note = "Found their website, but no phone number on it.";
    }
    find.replaceChildren(...(el("Business").value && !el("Phone").value ? [h("a", { class: "btn wide", target: "_blank", rel: "noopener noreferrer", href: `https://www.google.com/search?q=${encodeURIComponent([el("Business").value, el("Address").value || "Florida", "phone number"].join(" "))}` }, "Look up the number on Google"), h("p", { class: "muted" }, "Copy the number there, then paste it into Phone below.")] : []));
    report(note);
  };
  box.addEventListener("paste", (e) => {
    const html = e.clipboardData?.getData("text/html") || "";
    links = html ? [...new DOMParser().parseFromString(html, "text/html").querySelectorAll("a[href]")].map((a) => ({ href: a.getAttribute("href"), text: `${a.textContent} ${a.getAttribute("aria-label") || ""} ${a.getAttribute("data-tooltip") || ""}` })) : [];
    setTimeout(read, 0);
  });
  form.append(h("div", { class: "formgrid" }, fwForm({ Status: "New" })), h("button", { class: "btn primary wide", type: "submit" }, "Save lead"), err);
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); err.textContent = "";
    const f = { ...extra, ...readForm(form, FW_FORM) };
    if (!f.Business) return (err.textContent = "Add the business name.");
    if (f.Phone) f.Phone = formatPhone(f.Phone) || f.Phone;
    const btn = form.querySelector("button[type=submit]"); btn.disabled = true;
    try { await api("fwleads", { method: "POST", body: Object.fromEntries(Object.entries(f).filter(([, v]) => v)) }); toast("Lead saved."); fwPick = "leads"; location.hash = "#/fieldwork"; }
    catch (x) { err.textContent = x.message; btn.disabled = false; }
  });
  mount(shell("", fwBack(), h("div", { class: "pagehead" }, h("h1", {}, "Add a lead")),
    h("div", { class: "card pastebox" }, h("h3", {}, "Paste the Google profile"),
      h("p", { class: "muted" }, "Paste the share link, or copy the business's details from its name down to its phone number. The copied details are the surest way to get the phone."),
      box, h("button", { class: "btn wide", type: "button", onclick: read }, "Fill in the details"), say, find),
    form));
}

async function fwLeadView(id) {
  let r = fwCache?.find((x) => x.id === id);
  if (!r) {
    mount(shell("", loading()));
    try { fwCache = (await api("fwleads")).records; } catch (e) { return mount(shell("", fwBack(), errorBox(e))); }
    if (!(r = fwCache.find((x) => x.id === id))) return mount(shell("", fwBack(), h("div", { class: "card empty" }, "That lead isn't here anymore.")));
  }
  const f = r.fields, err = h("div", { class: "form-error" });
  const name = String(f["Property Manager"] || "").split(" ")[0];
  const form = h("form", { class: "card", onsubmit: async (e) => {
    e.preventDefault(); err.textContent = "";
    try { const d = await api(`fwleads/${id}`, { method: "PATCH", body: readForm(form, FW_FORM) }); fwCache = fwCache.map((x) => (x.id === id ? d.record : x)); toast("Saved."); fwLeadView(id); }
    catch (x) { err.textContent = x.message; }
  } }, h("div", { class: "formgrid" }, fwForm(f)), h("button", { class: "btn primary wide", type: "submit" }, "Save"), err);
  const site = /^https?:\/\//i.test(f.Website || "") ? f.Website : "";
  mount(shell("", fwBack(), h("div", { class: "pagehead" }, h("h1", {}, f.Business || "Lead")),
    f.Status === "Do not call" ? h("div", { class: "card warn" }, "They asked you not to call.")
      : f.Phone ? h("a", { class: "btn call", href: `tel:${String(f.Phone).replace(/[^\d+]/g, "")}` }, `Call ${f.Phone}`) : null,
    h("div", { class: "row2 fwlinks" },
      site ? h("a", { class: "btn", href: site, target: "_blank", rel: "noopener noreferrer" }, "Website") : null,
      f.Address ? h("a", { class: "btn", href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${f.Business || ""} ${f.Address}`)}`, target: "_blank", rel: "noopener noreferrer" }, "Map") : null),
    f.Status === "Do not call" ? null : h("div", { class: "card say" }, h("div", { class: "saylabel" }, "Opener"), h("p", { class: "opener" }, name ? FW_OPENER.replace("[Name]", name) : FW_OPENER)),
    form));
}

// ---------- MANAGER
let parcelsCache = null;
async function loadParcels(force) {
  if (!parcelsCache || force) parcelsCache = (await api("parcels")).records;
  return parcelsCache;
}
function bars(title, counts) {
  const max = Math.max(1, ...Object.values(counts));
  return h("div", { class: "card" }, h("h3", {}, title),
    Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) =>
      h("div", { class: "bar" }, h("span", { class: "bl" }, k || "(blank)"),
        h("span", { class: "bt" }, h("span", { class: "bf", style: `width:${(v / max) * 100}%` })), h("span", { class: "bv" }, v))));
}
function countBy(recs, fn) { const c = {}; for (const r of recs) for (const k of arr(fn(r))) c[k] = (c[k] || 0) + 1; return c; }

async function dashboardView() {
  mount(shell("Numbers", loading()));
  let recs; try { recs = await loadParcels(true); } catch (e) { return mount(shell("Numbers", errorBox(e))); }
  const county = h("select", {}, h("option", { value: "" }, "All counties"), [...new Set(recs.map((r) => r.fields.County).filter(Boolean))].sort().map((c) => h("option", { value: c }, c)));
  const status = h("select", {}, h("option", { value: "" }, "All stages"), [...new Set(recs.map((r) => r.fields.Status).filter(Boolean))].map((c) => h("option", { value: c }, c)));
  const body = h("div");
  const draw = () => {
    const R = recs.filter((r) => (!county.value || r.fields.County === county.value) && (!status.value || r.fields.Status === status.value));
    const F = (r) => r.fields;
    const tiles = [
      ["Total leads", R.length],
      ["Ready to call now", R.filter((r) => F(r)["Dial Status"] === "READY").length],
      ["Hot leads", R.filter((r) => needsCallback(F(r))).length],
      ["CLT suggested", R.filter((r) => !cltApproved(F(r)) && cltAssess(F(r))?.suggested).length],
      ["CLT approved", R.filter((r) => cltApproved(F(r))).length],
      ["Blocked by DNC", R.filter((r) => String(F(r)["Dial Status"] || "").includes("BLOCKED")).length],
      ["Total acres", fmtNum(R.reduce((s, r) => s + (Number(F(r).Acres) || 0), 0), 1)],
    ];
    body.replaceChildren(
      h("div", { class: "tiles" }, tiles.map(([l, v]) => h("div", { class: "tile" }, h("div", { class: "tv" }, v), h("div", { class: "tl" }, l)))),
      h("div", { class: "grid2" },
        bars("By dial status", countBy(R, (r) => F(r)["Dial Status"])),
        bars("By stage", countBy(R, (r) => F(r).Status)),
        bars("By county", countBy(R, (r) => F(r).County)),
        bars("Lead signals", countBy(R, (r) => F(r)["Lead Signals"]))),
      h("div", { class: "card" }, h("h3", {}, "Top leads by priority"), leadTable(R.slice(0, 15))));
  };
  county.onchange = status.onchange = draw; draw();
  mount(shell("Numbers", h("div", { class: "filters" }, county, status, h("button", { class: "btn", onclick: dashboardView }, "Refresh")), body));
}

// ---------- Today: the one screen that says what to do next
function greeting() { const hr = new Date().getHours(); return hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : "Good evening"; }
function todo({ tone = "", count, title, sub, href, action }) {
  const inner = [h("div", { class: "tdn" }, count), h("div", { class: "tdt" }, h("div", { class: "tdh" }, title), sub ? h("div", { class: "tds" }, sub) : null), h("div", { class: "tdgo", "aria-hidden": "true" }, "›")];
  return href ? h("a", { class: `todo ${tone}`, href }, inner) : h("button", { class: `todo ${tone}`, type: "button", onclick: action }, inner);
}
async function todayView() {
  mount(shell("", loading()));
  const safe = (p) => p.catch(() => null);
  const [recs, st, cand, log, mail, pricing, facts] = await Promise.all([
    safe(loadParcels(true)), safe(api("skiptrace/status")), safe(api("skiptrace/candidates")), safe(api("scanlog")), safe(api("mail/status")), safe(api("pricing")), safe(api("facts/candidates"))]);
  if (!recs) return mount(shell("Today", errorBox(new Error("Couldn't load your leads. Pull down to refresh, or try again in a minute."))));
  const F = (r) => r.fields;
  const hot = recs.filter((r) => needsCallback(F(r))).length;
  const ready = recs.filter((r) => F(r)["Dial Status"] === "READY").length;
  const acres = recs.reduce((t, r) => t + (Number(F(r).Acres) || 0), 0);
  const scan = log?.records?.[0]; const pullsLeft = scan && !scan.fields["Manual Pulls Done"] ? Number(scan.fields["Sources Needing Manual Pull"]) || 0 : 0;
  const findPhones = cand?.parcelIds?.length || 0;
  const items = [];
  if (hot) items.push(todo({ tone: "gold", count: hot, title: hot === 1 ? "Interested owner to call back" : "Interested owners to call back", sub: "Call within one business day", href: "#/leads?f=interested" }));
  // Approving happens in one place, Owners: this just points there.
  if (st?.waiting) items.push(todo({ tone: "green", count: st.waiting, title: st.waiting === 1 ? "Clean number waiting for your OK" : "Clean numbers waiting for your OK", sub: "Passed every Do Not Call check. Review and approve on Leads.", href: "#/leads?f=waiting" }));
  if (findPhones) items.push(todo({ count: findPhones, title: findPhones === 1 ? "Owner needs a phone number" : "Owners need a phone number", sub: st?.configured ? "Run the skip trace" : "Add your Tracerfy key first", href: "#/leads?f=check" }));
  if (pullsLeft) items.push(todo({ count: pullsLeft, title: pullsLeft === 1 ? "County record to pull by hand" : "County records to pull by hand", sub: "This week's to-do from the county scan", href: "#/findleads" }));
  if (pricing?.rates && (!pricing.rates.length || !pricing.settings?.offerPct)) items.push(todo({ count: "$", title: "Set your prices", sub: "So every lead gets a market value and an offer", href: "#/pricing" }));
  const needFacts = facts?.parcelIds?.length || 0;
  if (needFacts) {
    const card = todo({ count: needFacts, title: needFacts === 1 ? "Lead needs land facts" : "Leads need land facts", sub: FJ.running ? `Looking up now: ${FJ.done} of ${FJ.total}` : "Filling in on their own (about 60 an hour). Tap to go faster", action: async () => {
      card.disabled = true; const out = h("div", { class: "tds" }); card.querySelector(".tds").replaceWith(out);
      await runFacts(facts.parcelIds, out); setTimeout(todayView, 2500);
    } });
    items.push(card);
  }
  if (mail?.configured && mail.due) items.push(todo({ count: mail.due, title: mail.due === 1 ? "Letter ready to send" : "Letters ready to send", sub: "Mail & texts", href: "#/outreach" }));
  mount(shell("",
    h("div", { class: "hello" }, h("h1", {}, `${greeting()}${S.user?.name ? ", " + S.user.name.split(" ")[0] : ""}`),
      h("p", { class: "muted" }, new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }))),
    h("h2", { class: "section" }, "Do next"),
    items.length ? h("div", { class: "todos" }, items) : h("div", { class: "card done" }, h("div", { class: "big" }, "✓"), h("p", {}, "You're all caught up."), h("a", { class: "btn", href: "#/import" }, "Upload a new list")),
    h("h2", { class: "section" }, "Your pipeline"),
    h("div", { class: "stats" },
      h("a", { href: "#/leads?f=all" }, h("b", {}, fmtNum(recs.length)), h("span", {}, "leads")),
      h("a", { href: "#/leads?f=ready" }, h("b", {}, fmtNum(ready)), h("span", {}, "ready to call")),
      h("a", { href: "#/leads?f=all" }, h("b", {}, fmtNum(acres)), h("span", {}, "acres"))),
    h("p", { class: "center-link" }, h("a", { href: "#/numbers" }, "See all numbers"))));
}

// ---------- More: everything that isn't daily, in plain words
function moreView() {
  const row = (href, icon, title, sub) => h("a", { class: "morerow", href }, h("span", { class: "mi", "aria-hidden": "true" }, icon), h("span", { class: "mt" }, h("b", {}, title), h("span", {}, sub)), h("span", { class: "tdgo", "aria-hidden": "true" }, "›"));
  mount(shell("More",
    h("div", { class: "morelist" },
      row("#/fieldwork", "⚒", "Fieldwork", "Your cleanup script and leads"),
      row("#/buyers", "🤝", "Buyers", "Who buys what, and matches"),
      row("#/pricing", "$", "Pricing", "Price per acre and your offer"),
      row("#/outreach", "✉", "Mail & texts", "Letters, postcards and texts"),
      row("#/numbers", "📊", "Numbers", "Charts and the full lead table")),
    h("div", { class: "morelist" },
      row("#/users", "🔑", "Team logins", "Codes for you and your callers"),
      row("#/scripts", "✎", "Call scripts", "What callers say"),
      row("#/account", "⚙", "My account", S.user?.name || ""))));
}


function leadTable(R) {
  return h("div", { class: "tablewrap" }, h("table", {},
    h("thead", {}, h("tr", {}, ["Parcel", "Dial status", "Priority", "CLT", "Stage", "Acres", "Discount", "Owner"].map((c) => h("th", {}, c)))),
    h("tbody", {}, R.map((r) => { const f = r.fields; return h("tr", { onclick: () => (location.hash = `#/lead/${r.id}`) },
      h("td", {}, f["Parcel Label"] || "(no label)"), h("td", {}, h("span", { class: "pill " + pillClass(f["Dial Status"]) }, f["Dial Status"] || "")),
      h("td", {}, f["Call Priority"] ?? ""), h("td", {}, f["CLT Score (0-100)"] ?? ""), h("td", {}, f.Status || ""),
      h("td", {}, fmtNum(f.Acres, 1)), h("td", {}, f["Discount % vs Market"] != null ? f["Discount % vs Market"] + "%" : "-"),
      h("td", {}, first(f["Owner Name (lookup)"]))); }))));
}
function pillClass(s) { s = String(s || ""); return s === "READY" ? "green" : s.includes("BLOCKED") ? "red" : s.startsWith("Done - Interested") ? "gold" : "grey"; }

// ---------- Leads: simple cards, one row of filters
const LEAD_FILTERS = [
  ["all", "All", (f) => !buildingHold(f) || CLOSED.includes(f.Status)],
  ["ready", "Ready to call", (f) => f["Dial Status"] === "READY"],
  ["interested", "Interested", (f) => f["Last Call Outcome"] === "Interested - send to manager" || ["Negotiating", "Under contract"].includes(f.Status)],
  ["new", "New", (f) => ["New lead", "Researching"].includes(f.Status)],
  ["building", "Has a building", (f) => !CLOSED.includes(f.Status) && !!buildingHold(f)],
  ["closed", "Closed", (f) => CLOSED.includes(f.Status)],
];
const CLOSED = ["Assigned to buyer", "Acquired for CLT", "Dead / pass"];
// Interested on the last call and you haven't started on the deal yet (not negotiating, under contract or closed).
const needsCallback = (f) => f["Last Call Outcome"] === "Interested - send to manager" && !["Negotiating", "Under contract", ...CLOSED].includes(f.Status);
// Owner steps shown as filters on Leads: they list owners (a person can hold several tracts) with the one action for each step.
const LEAD_OWNER_FILTERS = [["waiting", "Waiting for your OK"], ["check", "To check"]];
let leadsState = { f: "all", q: "", sort: "best", shown: 40 };
// One plain-words label per lead, with a colour.
function leadBadge(f) {
  const d = String(f["Dial Status"] || "");
  if (CLOSED.includes(f.Status)) return [f.Status, "grey"];
  if (f["Last Call Outcome"] === "Interested - send to manager" || ["Negotiating", "Under contract"].includes(f.Status)) return [f.Status === "Under contract" ? "Under contract" : f.Status === "Negotiating" ? "Negotiating" : "Interested", "gold"];
  if (d === "READY") return ["Ready to call", "green"];
  if (d.startsWith("Wait")) return ["Ready at 8am", "green"];
  if (d === "Callback scheduled") return [`Call back ${f["Next Call Date"] ? new Date(f["Next Call Date"] + "T12:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "later"}`, "blue"];
  if (d.includes("opted out")) return ["Do not call", "red"];
  if (d.startsWith("Done - ")) return [d.replace("Done - ", ""), "grey"];
  if (d === "Max attempts reached") return ["Tried 6 times", "grey"];
  if (!first(f["Owner Phone"])) return ["Needs a phone", "plain"];
  if (d.includes("DNC not clear")) return ["Not cleared yet", "plain"];
  return [f.Status || "New lead", "plain"];
}
// County records shout in capitals; show names the way people write them.
function niceName(n) {
  n = String(n || "");
  if (n !== n.toUpperCase()) return n;
  return n.toLowerCase().replace(/\b([a-z])([a-z']*)/g, (m, a, b) => a.toUpperCase() + b)
    .replace(/\b(Llc|Inc|Lp|Llp|Ii|Iii|Iv|Jr|Sr)\b/g, (m) => (["Jr", "Sr"].includes(m) ? m : m.toUpperCase()));
}
// Land-trust marker: emerald when you approved it, amber when the map check suggests it, nothing otherwise.
function cltMarker(f) {
  if (buildingHold(f)) return h("span", { class: "badge red" }, "🏠 Building");
  if (cltApproved(f)) return h("span", { class: "badge clt" }, "🌲 CLT approved");
  return cltAssess(f)?.suggested ? h("span", { class: "badge cltsug" }, "🌲 CLT suggested") : null;
}
function leadCard(r) {
  const f = r.fields;
  const [badge, tone] = leadBadge(f);
  const place = [f.County ? `${f.County} County` : "", f.State].filter(Boolean).join(", ");
  const acres = f.Acres ? `${fmtNum(f.Acres, f.Acres < 10 ? 2 : 0)} acres` : "Acres unknown";
  const extra = arr(f["Lead Signals"]).slice(0, 2).join(" · ");
  return h("a", { class: "leadcard", href: `#/lead/${r.id}` },
    h("div", { class: "lc1" }, h("span", { class: "lcleft" }, h("b", {}, acres), cltMarker(f)), h("span", { class: `badge ${tone}` }, badge)),
    h("div", { class: "lc2" }, place || "Location unknown"),
    h("div", { class: "lc3" }, niceName(first(f["Owner Name (lookup)"])) || "Owner unknown", extra ? h("span", {}, " · ", extra) : null));
}
async function leadsView() {
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  const want = params.get("f") === "phone" ? "check" : params.get("f");
  if (want && (LEAD_FILTERS.some(([k]) => k === want) || LEAD_OWNER_FILTERS.some(([k]) => k === want))) leadsState.f = want;
  const wantQ = params.get("q");
  if (wantQ != null) { leadsState.q = wantQ; leadsState.f = "all"; }
  mount(shell("Leads", loading()));
  const ownerStep = () => LEAD_OWNER_FILTERS.some(([k]) => k === leadsState.f);
  // Owner data loads beside the leads; the owner filters fill in their counts when it arrives.
  const work = loadOwnerWork(true).catch(() => null);
  let recs, w = null, workFailed = false;
  try { [recs, w] = await Promise.all([loadParcels(true), ownerStep() ? work : null]); } catch (e) { return mount(shell("Leads", errorBox(e))); }
  const search = h("input", { type: "search", placeholder: "Search owner, county or parcel ID", value: leadsState.q });
  const sort = h("select", { "aria-label": "Sort" },
    [["best", "Best first"], ["big", "Biggest first"], ["new", "Newest first"]].map(([v, l]) => h("option", { value: v, selected: leadsState.sort === v ? true : null }, l)));
  const chips = h("div", { class: "chiprow", role: "tablist" });
  const list = h("div");
  const dup = h("div");
  const go = (k) => { leadsState.f = k; leadsState.shown = 40; leadsView(); };
  const draw = () => {
    const q = leadsState.q.toLowerCase();
    const match = (r) => !q || [r.fields["Parcel Label"], r.fields.County, r.fields.State, r.fields["APN / Parcel ID"], first(r.fields["Owner Name (lookup)"])].join(" ").toLowerCase().includes(q);
    const base = recs.filter(match);
    const pick = (k) => () => { leadsState.f = k; leadsState.shown = 40; draw(); };
    const ownerQ = (r) => !q || [r.fields["Owner Name"], r.fields.Phone, r.fields["Mailing Address"]].join(" ").toLowerCase().includes(q);
    chips.replaceChildren(
      ...LEAD_FILTERS.slice(0, 2).map(([k, label, test]) => h("button", { type: "button", class: "chipbtn" + (leadsState.f === k ? " on" : ""), role: "tab", onclick: pick(k) }, label, h("span", {}, base.filter((r) => test(r.fields)).length))),
      ...LEAD_OWNER_FILTERS.map(([k, label]) => h("button", { type: "button", class: "chipbtn owner" + (leadsState.f === k ? " on" : ""), role: "tab", onclick: pick(k) }, label, h("span", {}, w ? ownerCount({ recs: w.recs.filter(ownerQ) }, k) : "…"))),
      ...LEAD_FILTERS.slice(2).map(([k, label, test]) => h("button", { type: "button", class: "chipbtn" + (leadsState.f === k ? " on" : ""), role: "tab", onclick: pick(k) }, label, h("span", {}, base.filter((r) => test(r.fields)).length))));
    sort.hidden = ownerStep();
    dup.hidden = !ownerStep();
    if (ownerStep()) {
      if (!w) { list.replaceChildren(workFailed ? h("div", { class: "card empty" }, "Couldn't load owners. Try again in a moment.") : loading()); return; }
      list.replaceChildren(...ownerPane(w, leadsState.f, q, leadsState.shown, () => { leadsState.shown += 40; draw(); }, (k) => go(LEAD_OWNER_FILTERS.some(([x]) => x === k) ? k : "ready")),
        h("p", { class: "center-link" }, h("a", { href: "#/owners?f=cleared" }, "All owners, including cleared and blocked")));
      return;
    }
    // Owner work waiting? Say so above the list, one tap from the filter that has the button.
    const nCheck = w ? ownerCount(w, "check") : 0, nWait = w ? ownerCount(w, "waiting") : 0;
    const ownerNudge = nCheck || nWait ? h("div", { class: "card ownernudge" },
      nCheck ? h("div", { class: "onrow" }, h("span", {}, `${fmtNum(nCheck)} ${nCheck === 1 ? "owner needs" : "owners need"} a phone number or Do Not Call check`), h("button", { class: "btn primary", type: "button", onclick: pick("check") }, "Find numbers")) : null,
      nWait ? h("div", { class: "onrow" }, h("span", {}, `${fmtNum(nWait)} clean ${nWait === 1 ? "number is" : "numbers are"} waiting for your OK`), h("button", { class: "btn", type: "button", onclick: pick("waiting") }, "Review")) : null) : null;
    const test = LEAD_FILTERS.find(([k]) => k === leadsState.f)[2];
    let R = base.filter((r) => test(r.fields));
    if (leadsState.sort === "big") R = [...R].sort((a, b) => (Number(b.fields.Acres) || 0) - (Number(a.fields.Acres) || 0));
    if (leadsState.sort === "new") R = [...R].sort((a, b) => String(b.fields["Date Found"] || "").localeCompare(String(a.fields["Date Found"] || "")));
    const empty = { ready: "Nobody is ready to call right now.", interested: "No interested owners yet.", new: "No new leads.", building: "No buildings to check.", closed: "Nothing closed yet." }[leadsState.f] || "No leads yet. Tap Find leads to bring some in.";
    list.replaceChildren(leadsState.f === "all" ? ownerNudge : null, h("div", { class: "leadlist" },
      ...(R.length ? R.slice(0, leadsState.shown).map(leadCard) : [h("div", { class: "card empty" }, q ? "No leads match your search." : empty)]),
      R.length > leadsState.shown ? h("button", { class: "btn wide", type: "button", onclick: () => { leadsState.shown += 40; draw(); } }, `Show more (${R.length - leadsState.shown} left)`) : null));
  };
  search.oninput = () => { leadsState.q = search.value; leadsState.shown = 40; draw(); };
  sort.onchange = () => { leadsState.sort = sort.value; draw(); };
  if (!w) work.then((x) => { if (x) w = x; else workFailed = true; draw(); });
  draw();
  dup.append(duplicatesCard(() => go(leadsState.f)));
  mount(shell("",
    backLink(),
    h("div", { class: "pagehead" }, h("h1", {}, "Leads"), h("a", { class: "btn primary round", href: "#/findleads" }, "+ Find leads")),
    h("div", { class: "searchrow" }, search, sort),
    chips, dup, list));
}

// Field editor definitions for the lead detail page
const OPTS = {
  Status: ["New lead", "Researching", "Ready to contact", "Contacted", "Negotiating", "Under contract", "Assigned to buyer", "Acquired for CLT", "Dead / pass"],
  "Exit Path": ["Undecided", "Keep for CLT", "Assign contract"],
  "Forest Type": ["Old growth / mature native", "Mixed native hardwood", "Native conifer", "Second growth recovering", "Plantation / monoculture", "Cleared / field", "Unknown"],
  Terrain: ["Flat", "Gentle slope", "Steep", "Mixed"],
  "Last Call Outcome": ["No answer / voicemail", "Wrong number", "Not interested", "Call back later", "Interested - send to manager", "Asked not to be called"],
  "Lead Signals": ["Pre-foreclosure", "Pre-probate", "Probate / heirs", "Tax delinquent", "Tax lien / deed sale", "Absentee owner", "Out-of-state owner", "Long-held (20+ yrs)", "Code violation", "Expired listing", "Landlocked / hard access", "For sale by owner"],
  "Owner Type": ["Individual", "Heirs / estate", "LLC / company", "Trust", "Unknown"],
  "Contact Status": ["Not contacted", "Letter sent", "Called", "Responded", "Interested", "Not interested", "Do not contact"],
  "DNC Status": ["Not checked", "Clear", "On DNC list", "Litigator flag"],
  "Phone Source": ["Paid skip trace", "Public record", "Owner provided"],
};
const GROUPS = [
  ["Overview", [["Parcel Label", "text"], ["Status", "select"], ["Exit Path", "select"], ["State", "text"], ["County", "text"], ["APN / Parcel ID", "text"], ["Location / Address", "text"], ["Acres", "number"], ["Est. Market Value", "number"], ["Target Offer", "number"], ["Source URL", "url"], ["Date Found", "date"], ["Notes", "textarea"]]],
  ["Lead signals", [["Lead Signals", "multi"]]],
  ["Land trust (forest) fit", [["Forest Type", "select"], ["Canopy Cover %", "percent"], ["Water Present", "check"], ["Adjacent to Protected Land", "check"], ["Gathering Site Potential", "rating"], ["CLT Forest Quality (1-5)", "rating"], ["Legal Road Access", "check"]]],
  ["Developer fit", [["Zoning", "text"], ["Utilities Nearby", "check"], ["Flood Zone", "check"], ["Subdividable", "check"], ["Buildable / Perc OK", "check"], ["Terrain", "select"]]],
  ["Contract", [["Contract Price", "number"], ["Assignment Fee Target", "number"], ["Contract Assignable", "check"], ["Contract Expiration", "date"]]],
  ["Calling", [["Assigned Caller", "text"], ["Call Attempts", "number"], ["Last Call Date", "date"], ["Last Call Outcome", "select"], ["Next Call Date", "date"], ["Caller Notes", "textarea"]]],
];
function input(name, type, value, opts) {
  const o = opts || OPTS[name] || [];
  switch (type) {
    case "select": return h("select", { name }, h("option", { value: "" }, "-"), o.map((x) => h("option", { value: x, selected: x === value ? true : null }, x)));
    case "multi": return h("div", { class: "chips", "data-name": name }, o.map((x) => h("label", { class: "chip" }, h("input", { type: "checkbox", value: x, checked: arr(value).includes(x) }), x)));
    case "check": return h("input", { type: "checkbox", name, checked: !!value });
    case "textarea": return h("textarea", { name, rows: 3, value: value ?? "" });
    case "rating": return h("select", { name }, h("option", { value: "" }, "-"), [1, 2, 3, 4, 5].map((n) => h("option", { value: n, selected: Number(value) === n ? true : null }, "★".repeat(n))));
    case "percent": return h("input", { type: "number", name, min: 0, max: 100, step: 1, value: value == null ? "" : Math.round(value * 100), "data-percent": "1" });
    default: return h("input", { type: type === "url" ? "url" : type, name, value: value ?? "", step: type === "number" ? "any" : null });
  }
}
function readForm(form, fields) {
  const out = {};
  for (const [name, type] of fields) {
    if (type === "multi") { out[name] = [...form.querySelectorAll(`[data-name="${CSS.escape(name)}"] input:checked`)].map((c) => c.value); continue; }
    const el = form.querySelector(`[name="${CSS.escape(name)}"]`); if (!el) continue;
    if (type === "check") out[name] = el.checked;
    else if (type === "number" || type === "rating") out[name] = el.value === "" ? null : Number(el.value);
    else if (type === "percent") out[name] = el.value === "" ? null : Number(el.value) / 100;
    else out[name] = el.value === "" ? null : el.value;
  }
  return out;
}

// ---------- One lead: summary, one next step, details folded away
const LEAD_SECTIONS = [
  ["Stage and plan", (f) => [f.Status, f["Exit Path"]].filter(Boolean).join(" · "), [["Status", "select"], ["Exit Path", "select"]]],
  ["Land and location", (f) => [f["APN / Parcel ID"] && `Parcel ${f["APN / Parcel ID"]}`, f["Location / Address"]].filter(Boolean).join(" · "),
    [["Parcel Label", "text"], ["State", "text"], ["County", "text"], ["APN / Parcel ID", "text"], ["Location / Address", "text"], ["Acres", "number"], ["Source URL", "url"], ["Date Found", "date"], ["Notes", "textarea"]]],
  ["Why it's a lead", (f) => arr(f["Lead Signals"]).join(", "), [["Lead Signals", "multi"]]],
  ["Price", (f) => (f["Target Offer"] ? `Offer ${fmtMoney(f["Target Offer"])}` : f["Est. Market Value"] ? `Worth about ${fmtMoney(f["Est. Market Value"])}` : "") + (f["Price Source"] && f["Target Offer"] ? (f["Price Source"] === "Set by you" ? " · set by you" : " · estimate") : ""), [["Est. Market Value", "number"], ["Target Offer", "number"]]],
  ["Land trust fit", (f) => f["CLT Score (0-100)"] != null ? `Score ${f["CLT Score (0-100)"]} of 100` : "",
    [["Forest Type", "select"], ["Canopy Cover %", "percent"], ["Water Present", "check"], ["Adjacent to Protected Land", "check"], ["Gathering Site Potential", "rating"], ["CLT Forest Quality (1-5)", "rating"], ["Legal Road Access", "check"]]],
  ["For buyers", (f) => [f.Zoning, f.Terrain].filter(Boolean).join(" · "),
    [["Zoning", "text"], ["Utilities Nearby", "check"], ["Flood Zone", "check"], ["Subdividable", "check"], ["Buildable / Perc OK", "check"], ["Terrain", "select"]]],
  ["Contract", (f) => f["Contract Price"] ? `${fmtMoney(f["Contract Price"])}${f["Contract Expiration"] ? " · ends " + f["Contract Expiration"] : ""}` : "",
    [["Contract Price", "number"], ["Assignment Fee Target", "number"], ["Contract Assignable", "check"], ["Contract Expiration", "date"]]],
  ["Calling details", (f) => f["Call Attempts"] ? `${f["Call Attempts"]} calls` : "", [["Assigned Caller", "text"], ["Call Attempts", "number"], ["Last Call Date", "date"], ["Last Call Outcome", "select"], ["Next Call Date", "date"], ["Caller Notes", "textarea"]]],
];
// ---------- GIS map: parcel boundary on satellite, with parcel lines and flood zones
const COUNTY_GIS = {
  "harnett|NC": ["Harnett County GIS", "https://gis.harnett.org/gisviewer/"],
  "johnston|NC": ["Johnston County MapClick", "https://www.johnstonnc.gov/gis2/content.cfm?PD=mc4"],
  "franklin|NC": ["Franklin County GIS", "http://maps2.roktech.net/Franklin_GM4/"],
  "pasco|FL": ["Pasco Property Appraiser", "https://search.pascopa.com/"],
  "polk|FL": ["Polk Property Appraiser map", "https://map.polkpa.org/"],
};
const countyGis = (f) => COUNTY_GIS[`${String(f.County || "").toLowerCase().replace(/\s+county$/, "").trim()}|${String(f.State || "").toUpperCase()}`] || null;
async function mapView(id) {
  mount(shell("", loading()));
  let data; try { data = await api(`parcels/${id}`); } catch (e) { return mount(shell("Map", errorBox(e))); }
  const f = data.record.fields;
  let shape = null; try { shape = JSON.parse(f["Parcel Shape"] || "null"); } catch { shape = null; }
  const gis = countyGis(f);
  const copyAndOpen = async () => {
    try { await navigator.clipboard.writeText(String(f["APN / Parcel ID"] || "")); toast(`Parcel number copied. Paste it into the search on ${gis[0]}.`); } catch {}
    window.open(gis[1], "_blank", "noopener");
  };
  const box = h("div", { class: "gismap" });
  const place = [f.County ? `${f.County} County` : "", f.State].filter(Boolean).join(", ");
  mount(shell("",
    h("a", { class: "back", href: `#/lead/${id}` }, "‹ Lead"),
    h("div", { class: "pagehead" }, h("h1", {}, f.Acres ? `${fmtNum(f.Acres, f.Acres < 10 ? 2 : 0)} acres` : "Map"), h("p", { class: "muted" }, [place, f["APN / Parcel ID"] && `Parcel ${f["APN / Parcel ID"]}`].filter(Boolean).join(" · "))),
    shape || (f.Latitude && f.Longitude) ? box : h("div", { class: "card" }, h("p", {}, "This parcel hasn't been found on the state map yet. Tap Look up from maps on the lead first, or open the county GIS below.")),
    h("p", { class: "muted small" }, shape ? "Yellow: this parcel. White lines: neighboring parcels. Blue: FEMA flood zones. Tap the layers button to switch." : ""),
    h("div", { class: "row2" },
      gis ? h("button", { class: "btn primary", type: "button", onclick: copyAndOpen }, `Open ${gis[0]}`) : null,
      f.Latitude && f.Longitude ? h("a", { class: "btn", href: `https://www.google.com/maps/@${f.Latitude},${f.Longitude},600m/data=!3m1!1e3`, target: "_blank", rel: "noopener" }, "Google Maps") : null),
    gis ? h("p", { class: "muted small mid" }, "The county's official map. The parcel number is copied for you: paste it into their search.") : null));
  if (!(shape || (f.Latitude && f.Longitude))) return;
  // The map code loads only when a map opens, so the rest of the app starts faster.
  try { (await import("./map.js")).drawMap(box, f, shape); }
  catch { box.replaceChildren(h("div", { class: "card" }, h("p", {}, "The map didn't load. Check your connection and try again."))); }
}

// ---------- Who pays most: land facts and buyer types
const FACT_CHIPS = [
  ["Access", "Access", ["Paved road", "Dirt road", "Easement", "Landlocked"]],
  ["Sewer & Water", "Sewer & water", ["Public sewer", "Public water only", "Well & septic"]],
  ["Cover", "Cover", ["Cleared", "Mixed", "Mature timber", "Young timber"]],
];
const wetWord = (n) => n == null ? null : n < 10 ? "None" : n < 50 ? "Some" : "Mostly";
function landCard(id, f) {
  let vals = []; try { vals = JSON.parse(f["Buyer Values"] || "[]"); } catch { vals = []; }
  const labels = { splitter: "Subdivider", builder: "Homebuilder", rv: "RV park", mh: "Mobile-home park", commercial: "Commercial", timber: "Timber investor", hunting: "Hunting buyer", solar: "Solar developer", farmer: "Farmer", neighbor: "Neighbor", flipper: "Land flipper", conservation: "Conservation / CLT" };
  const fits = vals.filter((v) => v.fits).sort((a, b) => (b.value || 0) - (a.value || 0));
  const nofit = vals.filter((v) => !v.fits);
  const save = async (body, msg = "Saved.") => { try { await api(`parcels/${id}`, { method: "PATCH", body }); parcelsCache = null; toast(msg); leadView(id); } catch (x) { toast(x.message, "bad"); } };
  const chipRow = (field, label, opts, cur, map = (o) => o) => h("div", { class: "factrow" }, h("span", { class: "flabel" }, label),
    h("div", { class: "chips" }, opts.map((o) => h("button", { class: `chip${cur === o ? " on" : ""}`, type: "button", onclick: () => save({ [field]: map(o) }) }, o))));
  const mine = (String(f["Facts Source"] || "").match(/^Set by you: (.*)$/m)?.[1] || "").split(",").map((x) => x.trim());
  const auto = String(f["Facts Source"] || "").split("\n").find((l) => l.startsWith("Auto "));
  const num = (field, label, unit, step) => {
    const inp = h("input", { type: "number", min: 0, step, value: f[field] ?? "", placeholder: "?" });
    inp.onchange = () => save({ [field]: inp.value === "" ? null : Number(inp.value) });
    return h("label", { class: "factnum" }, h("span", { class: "flabel" }, label), h("span", { class: "numwrap" }, inp, h("span", { class: "muted small" }, unit)));
  };
  const toggle = (field, label) => h("button", { class: `chip${f[field] ? " on" : ""}`, type: "button", onclick: () => save({ [field]: !f[field] }) }, (f[field] ? "✓ " : "") + label);
  const look = h("button", { class: "btn", type: "button", onclick: async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = "Looking up…";
    try { const r = await lookupLand(id, true); parcelsCache = null; toast(r.found?.length ? "Land facts updated." : (r.notes?.[0] || "Not found on the state map.")); leadView(id); }
    catch (x) { toast(x.message, "bad"); b.disabled = false; b.textContent = "Look up from maps"; }
  } }, auto ? "Look up again" : "Look up from maps");
  const mapLink = h("a", { class: "btn", href: `#/map/${id}` }, "See it on GIS map");

  const best = fits[0];
  return h("div", { class: "card buyercard" },
    h("h3", {}, "Who pays most"),
    best ? [
      h("div", { class: "bestline" }, h("div", {}, h("div", { class: "muted small" }, "Best buyer"), h("b", { class: "bestname" }, labels[best.key] || best.key)),
        best.value ? h("div", { class: "bestprice" }, h("b", {}, fmtMoney(best.value)), h("span", {}, "what they'd pay")) : null),
      h("p", { class: "small" }, best.why),
      f["Max Offer"] ? h("div", { class: "offerline" },
        h("div", {}, h("span", { class: "muted small" }, "Open at"), h("b", {}, fmtMoney(Math.min(f["Target Offer"] || f["Max Offer"], f["Max Offer"])))),
        h("div", {}, h("span", { class: "muted small" }, "Walk away above"), h("b", {}, fmtMoney(f["Max Offer"])))) : null,
      f["Max Offer"] ? feeRange(f) : null,
      h("details", { class: "notesfold" }, h("summary", {}, `Every buyer type (${fits.length} fit)`),
        h("div", { class: "bvlist" }, fits.slice(1).map((v) => h("div", { class: "bv" }, h("div", {}, h("b", {}, labels[v.key]), h("div", { class: "muted small" }, v.why)), h("b", {}, v.value ? fmtMoney(v.value) : "Ask"))),
          nofit.map((v) => h("div", { class: "bv off" }, h("div", {}, h("b", {}, labels[v.key]), h("div", { class: "muted small" }, v.why)), h("span", { class: "muted small" }, "No")))))
    ] : h("p", { class: "muted" }, "Add a few land facts below (or look them up) to see which buyer pays most."),
    h("h4", {}, "Land facts"),
    FACT_CHIPS.map(([field, label, opts]) => chipRow(field, label, opts, f[field])),
    chipRow("Wet Ground %", "Wet ground", ["None", "Some", "Mostly"], wetWord(f["Wet Ground %"]), (o) => ({ None: 0, Some: 30, Mostly: 70 })[o]),
    h("div", { class: "factrow" }, h("span", { class: "flabel" }, "Also"), h("div", { class: "chips" }, toggle("Busy Road", "Busy road"), toggle("Water Present", "Creek or pond"))),
    h("div", { class: "factnums" }, num("Road Frontage (ft)", "Road frontage", "ft", 10), num("Substation Miles", "Substation", "mi", 0.1)),
    h("p", { class: "muted small" }, auto ? auto.replace(/^Auto (\d{4}-\d\d-\d\d):/, "From public maps ($1):").replace(/([^.])$/, "$1.") : "Not looked up yet.",
      mine.filter(Boolean).length ? ` You set: ${mine.filter(Boolean).join(", ")}.` : "", " Maps can be wrong: tap to correct anything."),
    h("div", { class: "row2" }, look, mapLink));
}

// What you'd make on this lead: from your opening offer down to the walk-away price, which keeps your smallest fee.
let feeSettings = null;
function feeRange(f) {
  const line = h("p", { class: "small feerange" });
  const draw = (st) => {
    const floor = Number(st?.feeMin ?? 1000) || 0;
    const open = Math.min(f["Target Offer"] || f["Max Offer"], f["Max Offer"]);
    const top = Math.max(floor, Math.round((Number(f["Max Offer"]) + floor - open) / 100) * 100);
    line.replaceChildren("Your fee: about ", h("b", {}, fmtMoney(top)), " at the opening offer, and at least ", h("b", {}, fmtMoney(floor)), " up to the walk-away price.");
  };
  if (feeSettings) draw(feeSettings); else api("pricing").then((d) => { feeSettings = d.settings; draw(feeSettings); }).catch(() => line.remove());
  return line;
}
// The land-trust check on a lead: what the maps say, and your approval.
function cltCard(id, f, setStatus) {
  const a = cltAssess(f);
  const approved = cltApproved(f);
  const setExit = async (v, msg) => { await api(`parcels/${id}`, { method: "PATCH", body: { "Exit Path": v } }); parcelsCache = null; toast(msg); leadView(id); };
  if (!approved && !a) return null; // facts not looked up yet: nothing to say
  const line = a ? `Map check ${a.score}/100${a.why.length ? ": " + a.why.join(", ") : ""}.` : "";
  if (approved) return h("div", { class: "card cltcard ok" },
    h("div", { class: "cltrow" }, h("span", { class: "badge clt" }, "🌲 CLT approved"), f.Status !== "Acquired for CLT" ? h("button", { class: "link quiet", type: "button", onclick: () => setExit("Undecided", "Approval removed.") }, "Undo") : null),
    line ? h("p", { class: "muted small" }, line) : null);
  return h("div", { class: "card cltcard" + (a.suggested ? " sug" : "") },
    h("div", { class: "cltrow" }, a.suggested ? h("span", { class: "badge cltsug" }, "🌲 CLT suggested") : h("b", {}, "Land trust fit")),
    h("p", { class: "small" }, line),
    a.buildings ? h("p", { class: "small warn" }, `The building map shows ${a.buildings === 1 ? "a building" : `${a.buildings} buildings`} on this parcel, so it isn't suggested. Check the satellite view (See it on GIS map); if it's really empty land you can still approve it.`) : null,
    h("p", { class: "muted small" }, a.suggested ? "From public maps only. Visit the land before you approve: forest quality and gathering sites can't be seen from a map." : `Suggested at ${CLT_SUGGEST_AT}+. From public maps only.`),
    h("button", { class: a.suggested ? "btn primary" : "btn", type: "button", onclick: () => setExit("Keep for CLT", "Approved for the land trust.") }, "Approve for CLT"));
}
function foldSection(id, title, summary, fields, values, open) {
  const err = h("p", { class: "form-error" });
  const form = h("form", { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = "";
    try { await api(`parcels/${id}`, { method: "PATCH", body: readForm(form, fields) }); parcelsCache = null; toast("Saved."); leadView(id); }
    catch (x) { err.textContent = x.message; }
  } },
    h("div", { class: "formgrid" }, fields.map(([name, type]) => h("label", { class: type === "multi" || type === "textarea" ? "wide" : "" }, h("span", {}, name), input(name, type, values[name])))),
    h("button", { class: "btn primary", type: "submit" }, "Save"), err);
  return h("details", { class: "fold", open: open ? true : null }, h("summary", {}, h("b", {}, title), h("span", {}, summary || "Add")), form);
}
// Google Maps for the land: a pin on the parcel's center when it's been found on the state map,
// otherwise a search for the land's street address. The owner's mailing address is never used here.
// The land's street address from county records, tidied. County records often hold "0" or an acreage
// description ("60.00 ACS, Cotton") instead of an address: those return null.
// exact: true when there's a house number; false for a road name only.
function landAddress(f) {
  const raw = String(f["Location / Address"] || "").replace(/\s+/g, " ").trim();
  if (!raw) return null;
  let [street, ...rest] = raw.split(",").map((x) => x.trim());
  let city = rest.filter(Boolean).join(", ");
  street = street.replace(/^0+\s+/, "").replace(/^0+$/, "");
  if (!street || /\bACS?\b|\bACRES?\b|\bAC\./i.test(street)) return null;
  if (city && street.toUpperCase().endsWith(" " + city.toUpperCase())) street = street.slice(0, -city.length).trim(); // "475 MAYNARD LAKE RD ERWIN, ERWIN"
  const tc = (x) => x.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(Nc|Fl|Us|Sr|Cr|Hwy)\b/g, (m) => m.toUpperCase());
  const exact = /^\d+[A-Za-z]?\s+\S/.test(street);
  return { text: [tc(street), city && tc(city)].filter(Boolean).join(", "), exact };
}
// The county's own record for this parcel. Pasco and Polk open the parcel's page directly;
// the NC counties have no direct link, so the parcel number is copied and their search opens.
function countyRecord(f) {
  const co = String(f.County || "").toLowerCase().replace(/\s+county$/, "").trim(), st = String(f.State || "").toUpperCase();
  const apn = String(f["APN / Parcel ID"] || "").trim();
  if (!apn) return null;
  if (co === "pasco" && st === "FL") {
    const p = apn.split(/[^0-9A-Za-z]+/).filter(Boolean);
    if (p.length === 6) return { label: "Property appraiser record", url: `https://search.pascopa.com/parcel.aspx?sec=${p[0]}&twn=${p[1]}&rng=${p[2]}&sbb=${p[3]}&blk=${p[4]}&lot=${p[5]}` };
  }
  if (co === "polk" && st === "FL") {
    const d = apn.replace(/[^0-9]/g, "");
    if (d.length >= 15) return { label: "Property appraiser record", url: `https://www.polkflpa.gov/CamaDisplay.aspx?OutputMode=Display&SearchType=RealEstate&ParcelID=${d}` };
  }
  const search = { "johnston|NC": ["Johnston County tax card search", "https://johnstonnc.gov/taxcards"], "harnett|NC": ["Harnett County GIS (tax cards)", "https://gis.harnett.org/gisviewer/"], "franklin|NC": ["Franklin County GIS", "http://maps2.roktech.net/Franklin_GM4/"] }[`${co}|${st}`];
  return search ? { label: "County tax record", url: search[1], copy: apn, where: search[0] } : null;
}
function googleMapsUrl(f) {
  if (f.Latitude && f.Longitude) return `https://www.google.com/maps/search/?api=1&query=${f.Latitude},${f.Longitude}`;
  const la = landAddress(f);
  if (!la) return null;
  const a = la.text;
  const tail = /,\s*(NC|FL|North Carolina|Florida)\b/i.test(a) ? "" : [f.County ? `${f.County} County` : "", f.State].filter(Boolean).join(", ");
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([a, tail].filter(Boolean).join(", "))}`;
}
async function leadView(id) {
  mount(shell("", loading()));
  let data; try { data = await api(`parcels/${id}`); } catch (e) { return mount(shell("Lead", errorBox(e))); }
  const f = data.record.fields; const owner = data.owners[0]; const o = owner?.fields || {};
  const [badge, tone] = leadBadge({ ...f, "Owner Phone": o.Phone ? [o.Phone] : f["Owner Phone"] });
  const setStatus = async (Status, msg) => { await api(`parcels/${id}`, { method: "PATCH", body: { Status } }); parcelsCache = null; toast(msg || `Moved to ${Status}.`); leadView(id); };
  const stepOut = h("div");
  // The one thing to do next, in plain words.
  const step = (() => {
    const btn = (label, run, sub) => [h("button", { class: "btn primary wide", type: "button", onclick: async (e) => { e.currentTarget.disabled = true; try { await run(); } catch (x) { toast(x.message, "bad"); e.currentTarget.disabled = false; } } }, label), sub ? h("p", { class: "muted small mid" }, sub) : null];
    if (CLOSED.includes(f.Status)) return [h("p", { class: "muted mid" }, `Closed: ${f.Status}.`)];
    if (!owner) return [h("p", { class: "muted mid" }, "No owner on this lead yet. Add one from Owners.")];
    if (o["Opted Out"]) return [h("p", { class: "muted mid" }, "This owner asked not to be called. Mail can still go out unless No Mail is ticked.")];
    if (f.Status === "Under contract") return [h("div", { class: "row2" },
      h("button", { class: "btn primary", type: "button", onclick: () => setStatus("Acquired for CLT", "Kept for the land trust.") }, "Keep for land trust"),
      h("button", { class: "btn", type: "button", onclick: () => setStatus("Assigned to buyer", "Assigned to a buyer.") }, "Assigned to buyer"))];
    if (f.Status === "Negotiating") return btn("Mark under contract", () => setStatus("Under contract"), "When the purchase agreement is signed");
    if (f["Last Call Outcome"] === "Interested - send to manager") return btn("Start negotiating", () => setStatus("Negotiating"), "Call them within one business day");
    const held = buildingHold(f);
    if (held && (!o.Phone || !o["DNC Status"] || o["DNC Status"] === "Not checked")) return [h("p", { class: "small warn mid" }, `Left out automatically: ${held} It won't be skip traced. If that's wrong (only a shed, or the building is gone), you can keep it.`),
      h("div", { class: "row2" }, h("a", { class: "btn", href: `#/map/${id}` }, "See the map"),
        h("button", { class: "btn primary", type: "button", onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await api(`parcels/${id}`, { method: "PATCH", body: { "Buildings on Map": Number(f["Buildings on Map"]) || 0 } }); parcelsCache = null; ownerWork = null; toast("Kept. This lead can be skip traced now."); leadView(id); } catch (x) { toast(x.message, "bad"); b.disabled = false; } } }, "No building: keep this lead"))];
    const pend = buildingPending(f);
    if (pend && !o.Phone) return [h("p", { class: "muted mid" }, `${pend} It's skip traced once the land is confirmed empty.`)];
    if (!o.Phone) return btn("Find their phone number", async () => { const n = await runSkipTrace([id], stepOut); if (n) leadView(id); }, "Skip trace, then a Do Not Call check");
    if (o["Skip Trace Status"] === "Clean - needs approval" && o["DNC Status"] !== "Clear") return btn("Approve this number", async () => {
      await api(`owners/${owner.id}`, { method: "PATCH", body: { "DNC Status": "Clear" } });
      if (["New lead", "Researching", ""].includes(f.Status || "")) await api(`parcels/${id}`, { method: "PATCH", body: { Status: "Ready to contact" } });
      parcelsCache = null; toast("Approved. Callers can reach them now."); leadView(id);
    }, "It passed every Do Not Call check. Check the land is empty first.");
    if (!o["DNC Status"] || o["DNC Status"] === "Not checked") return btn("Check Do Not Call", async () => { const n = await runSkipTrace([id], stepOut); if (n) leadView(id); }, "Needed before anyone calls");
    if (o["DNC Status"] !== "Clear") return [h("p", { class: "muted mid" }, `Blocked: ${o["DNC Status"]}. Callers can't reach this number. Mail can still go out.`)];
    if (["New lead", "Researching", ""].includes(f.Status || "")) return btn("Send to callers", () => setStatus("Ready to contact", "Sent to callers."), "Moves it to Ready to contact");
    return [h("p", { class: "muted mid" }, f["Dial Status"] === "READY" ? "In the callers' queue now." : `In the callers' queue: ${badge.toLowerCase()}.`)];
  })();
  let passArmed = false;
  const pass = !CLOSED.includes(f.Status) ? h("button", { class: "link quiet", type: "button", onclick: (e) => {
    if (!passArmed) { passArmed = true; e.currentTarget.textContent = "Tap again to pass on this lead"; return; }
    setStatus("Dead / pass", "Passed on this lead.");
  } }, "Not a fit? Pass on this lead") : null;
  const place = [f.County ? `${f.County} County` : "", f.State].filter(Boolean).join(", ");
  const phone = o.Phone ? h("a", { class: "phone", href: `tel:${String(o.Phone).replace(/[^\d+]/g, "")}` }, o.Phone) : h("span", { class: "muted" }, "No phone yet");
  const dncWords = { Clear: "Cleared to call", "On DNC list": "On a Do Not Call list", "Litigator flag": "Litigator: never call", "Not checked": "Not checked yet" }[o["DNC Status"] || "Not checked"] || o["DNC Status"];
  const lastCall = f["Last Call Outcome"] ? `${String(f["Last Call Outcome"]).replace(" - send to manager", "").replace(" / voicemail", " or voicemail")}${f["Last Call Date"] ? " · " + new Date(f["Last Call Date"] + "T12:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : ""}` : "";
  mount(shell("",
    h("a", { class: "back", href: "#/leads" }, "‹ Leads"),
    h("div", { class: "leadhead" },
      h("h1", {}, f.Acres ? `${fmtNum(f.Acres, f.Acres < 10 ? 2 : 0)} acres` : (f["Parcel Label"] || "Lead")),
      h("p", {}, place || "Location unknown", " ", h("span", { class: `badge ${tone}` }, badge)),
      (() => { const la = landAddress(f); return h("p", { class: "landaddr" }, la ? ["📍 ", la.exact ? la.text : `On ${la.text}`, la.exact ? null : h("span", { class: "muted small" }, " (no house number)")] : h("span", { class: "muted small" }, "No street address on record for the land")); })(),
      (() => {
        const g = googleMapsUrl(f), rec = countyRecord(f);
        if (!g && !rec) return null;
        const recBtn = !rec ? null : rec.copy
          ? h("button", { class: "btn", type: "button", onclick: async () => { try { await navigator.clipboard.writeText(rec.copy); toast(`Parcel number copied. Paste it into the search on ${rec.where}.`); } catch {} window.open(rec.url, "_blank", "noopener"); } }, "📄 County tax record")
          : h("a", { class: "btn", href: rec.url, target: "_blank", rel: "noopener" }, "📄 Property appraiser record");
        return h("div", { class: "gmrow" }, g ? h("a", { class: "btn", href: g, target: "_blank", rel: "noopener" }, "📍 Google Maps") : null, recBtn);
      })()),
    h("div", { class: "card ownerbox" },
      h("div", { class: "obname" }, owner ? h("a", { href: `#/owner/${owner.id}` }, niceName(o["Owner Name"]) || "Owner") : "Owner unknown",
        owner && arr(o.Parcels).length > 1 ? h("span", { class: "muted small" }, ` · owns ${arr(o.Parcels).length} tracts`) : null),
      h("div", { class: "obline" }, phone, o.Phone ? h("span", { class: "muted small" }, " · ", dncWords) : null),
      o["Mailing Address"] ? h("div", { class: "muted small" }, o["Mailing Address"]) : null,
      lastCall ? h("div", { class: "small" }, h("b", {}, "Last call: "), lastCall) : null,
      f["Caller Notes"] ? h("details", { class: "notesfold" }, h("summary", {}, "Caller notes"), h("pre", { class: "notes" }, f["Caller Notes"])) : null,
      h("div", { class: "nextstep" }, step, stepOut)),
    f.Notes ? h("div", { class: "card notecard" }, h("b", {}, "Notes"), h("p", {}, f.Notes)) : null,
    cltCard(id, f, setStatus),
    landCard(id, f),
    h("h2", { class: "section" }, "Details"),
    h("div", { class: "folds" },
      LEAD_SECTIONS.map(([title, sum, fields]) => foldSection(id, title, sum(f), fields, f)),
      owner ? h("details", { class: "fold" }, h("summary", {}, h("b", {}, "Owner details"), h("span", {}, [o["Owner Type"], o["Contact Status"]].filter(Boolean).join(" · ") || "Edit")), ownerCard(owner, () => leadView(id), id)) : null),
    h("p", { class: "center-link" }, pass)));
}

function ownerCard(o, after, parcelId) {
  const f = o.fields;
  const skipInfo = (f["Skip Trace Status"] || f["Other Phones"]) ? h("div", { class: "note" },
    f["Skip Trace Status"] ? h("div", {}, h("b", {}, "Skip trace: "), f["Skip Trace Status"], f["Skip Trace Date"] ? ` (${f["Skip Trace Date"]})` : "") : null,
    f["Other Phones"] ? h("details", {}, h("summary", {}, "Other phones found"), h("pre", { class: "notes" }, f["Other Phones"])) : null) : null;
  const skipOut = h("div");
  const skipBtn = parcelId && !f["Opted Out"] ? h("button", { class: "btn", type: "button", onclick: async (e) => {
    const btn = e.currentTarget; btn.disabled = true;
    const n = await runSkipTrace([parcelId], skipOut);
    if (n) { after && after(); } else { btn.disabled = false; }
  } }, f["Skip Trace Status"] ? "🔎 Skip trace again" : "🔎 Skip trace this owner") : null;
  const fields = [["Owner Name", "text"], ["Owner Type", "select"], ["Phone", "tel"], ["Email", "email"], ["Mailing Address", "text"], ["Phone Source", "select"], ["DNC Status", "select"], ["Opted Out", "check"], ["No Mail", "check"], ["Contact Status", "select"], ["Motivation Notes", "textarea"]];
  const err = h("div", { class: "form-error" });
  const form = h("form", {
    class: "card", onsubmit: async (e) => {
      e.preventDefault();
      try { await api(`owners/${o.id}`, { method: "PATCH", body: readForm(form, fields) }); parcelsCache = null; toast("Owner saved."); after && after(); }
      catch (x) { err.textContent = x.message; }
    },
  }, h("h3", {}, "Owner"),
    h("p", { class: "note" }, "Only owners with DNC Status = Clear can reach the Dial Queue. Set Clear only after checking the number against the Do Not Call Registry. Opted Out stops calls and texts on every lead. Mail still goes out unless you tick No Mail (when the owner asks us to stop mailing)."),
    h("div", { class: "formgrid" }, fields.map(([name, type]) => h("label", { class: type === "textarea" ? "wide" : "" }, h("span", {}, name), input(name, type, f[name])))),
    skipInfo,
    h("div", { class: "row wrap" }, h("button", { class: "btn", type: "submit" }, "Save owner"), skipBtn), err, skipOut);
  return form;
}

function newLeadView() {
  const pFields = [["Parcel Label", "text"], ["State", "text"], ["County", "text"], ["APN / Parcel ID", "text"], ["Location / Address", "text"], ["Acres", "number"], ["Est. Market Value", "number"], ["Target Offer", "number"], ["Source URL", "url"], ["Lead Signals", "multi"], ["Notes", "textarea"]];
  const oFields = [["Owner Name", "text"], ["Owner Type", "select"], ["Mailing Address", "text"], ["Phone", "tel"], ["Phone Source", "select"]];
  const err = h("div", { class: "form-error" });
  const form = h("form", {
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = "";
      const parcel = readForm(form, pFields); const owner = readForm(form, oFields);
      if (!parcel["Parcel Label"]) return (err.textContent = "Give the parcel a label.");
      try { const r = await api("parcels", { method: "POST", body: { parcel, owner: owner["Owner Name"] ? owner : null } }); parcelsCache = null; toast("Lead added."); location.hash = `#/lead/${r.record.id}`; }
      catch (x) { err.textContent = x.message; }
    },
  },
    h("fieldset", { class: "card" }, h("legend", {}, "Parcel"), pFields.map(([n, t]) => h("label", { class: t === "multi" || t === "textarea" ? "wide" : "" }, h("span", {}, n), input(n, t, n === "State" ? "NC" : null)))),
    h("fieldset", { class: "card" }, h("legend", {}, "Owner (optional)"), h("p", { class: "note" }, "New owners start as DNC \"Not checked\" and can't be called until you mark them Clear."),
      oFields.map(([n, t]) => h("label", {}, h("span", {}, n), input(n, t, null)))),
    h("div", { class: "sticky" }, h("button", { class: "btn primary", type: "submit" }, "Add lead"), err));
  mount(shell("New lead", form));
}

// ---------- Mail & Texts (manager only)
// ---------- Mail & texts: where things stand, and one button
let outreachTab = "mail";
function statusHero(tone, title, line, ...rest) {
  return h("div", { class: `card hero ${tone}` }, h("div", { class: "herohead" }, h("span", { class: "dot", "aria-hidden": "true" }), h("h2", {}, title)), line ? h("p", {}, line) : null, ...rest);
}
async function outreachView() {
  mount(shell("", loading()));
  let mail, texts, replies;
  try { [mail, texts, replies] = await Promise.all([api("mail/status"), api("texts/queue"), api("texts/replies").catch(() => ({ items: [] }))]); }
  catch (e) { return mount(shell("Mail & texts", errorBox(e))); }
  const NETLIFY_ENV = "https://app.netlify.com/projects/aboriginallandmanagement/configuration/env";
  const body = h("div");
  const tabs = h("div", { class: "seg" });
  const drawTabs = () => tabs.replaceChildren(
    h("button", { type: "button", class: outreachTab === "mail" ? "on" : "", onclick: () => { outreachTab = "mail"; draw(); } }, "Mail"),
    h("button", { type: "button", class: outreachTab === "texts" ? "on" : "", onclick: () => { outreachTab = "texts"; draw(); } }, "Texts", replies.items.length ? h("span", { class: "count" }, replies.items.length) : null));
  const how = h("div", { class: "card" }, h("h3", {}, "How mail works"),
    h("ol", { class: "mailsteps" },
      h("li", {}, h("b", {}, "Letter"), h("span", {}, "Right away")),
      h("li", {}, h("b", {}, "Postcard reminder"), h("span", {}, "3 weeks later")),
      h("li", {}, h("b", {}, "Last postcard"), h("span", {}, "3½ weeks after that"))),
    h("p", { class: "muted small" }, "Goes to owners whose lead is Ready to contact or Contacted and who have a mailing address. Owners on Do Not Call still get mail. It stops when they're interested or not interested, or when you tick No Mail on the owner."));
  const drawMail = () => {
    const out = h("div");
    if (!mail.configured) return [
      statusHero("off", "Mail is off", "Letters and postcards go out on their own once Lob (the mailing service) is connected."),
      h("details", { class: "notesfold card" }, h("summary", {}, "How to turn mail on"),
        h("ol", {},
          h("li", {}, "Make an account at ", h("a", { href: "https://www.lob.com", target: "_blank", rel: "noopener" }, "lob.com"), ", then open ", h("a", { href: "https://dashboard.lob.com/settings/api-keys", target: "_blank", rel: "noopener" }, "API Keys"), " and copy the secret Test key (starts with test_)."),
          h("li", {}, "In ", h("a", { href: NETLIFY_ENV, target: "_blank", rel: "noopener" }, "Netlify environment variables"), ", add LOB_API_KEY with that key."),
          h("li", {}, "Add MAIL_FROM_ADDRESS, your return address, written like: 123 Main St, Tampa, FL 33601."),
          h("li", {}, "Ask Claude to redeploy. Test mode builds the letters without printing or charging."))),
      how];
    const send = mail.due ? h("button", { class: "btn primary wide big", type: "button", onclick: async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = "Sending…";
      let sent = 0; const failed = [];
      for (let i = 0; i < 20; i++) {
        try { const r = await api("mail/run", { method: "POST" }); sent += r.sent.length; failed.push(...r.failed); b.textContent = `Sent ${sent}…`; if (!r.sent.length || !r.remaining) break; }
        catch (x) { failed.push({ owner: "", error: x.message }); break; }
      }
      b.remove();
      out.replaceChildren(h("div", { class: "card done" }, h("div", { class: "big" }, "✓"), h("p", {}, `Sent ${sent} ${sent === 1 ? "piece" : "pieces"}.`),
        failed.length ? h("ul", { class: "small" }, failed.map((f) => h("li", { class: "form-error" }, `${f.owner ? f.owner + ": " : ""}${f.error}`))) : null));
    } }, `Send ${mail.due} now`) : null;
    return [
      statusHero(mail.testMode ? "test" : "on", mail.testMode ? "Mail is in test mode" : "Mail is on",
        mail.testMode ? "Letters are built in your Lob dashboard but not printed or mailed. Switch to your live key when they look right." : null,
        h("div", { class: "bignum" }, h("b", {}, mail.due), h("span", {}, mail.due === 1 ? "piece ready to send" : "pieces ready to send")),
        send, out,
        h("p", { class: "muted small" }, `This month: ${mail.used} of ${mail.limit}. Automatic sending is ${mail.autosend ? "on (every morning around 9am Eastern)" : "off"}.`)),
      how];
  };
  const drawTexts = () => {
    const list = [];
    if (!texts.enabled) list.push(
      statusHero("off", "Texting is off", "Cold texts stay off until your attorney approves them and the phone carriers approve your number."),
      h("details", { class: "notesfold card" }, h("summary", {}, "How to turn texting on"),
        h("ol", {},
          h("li", {}, "Get your attorney's OK for texting offers to buy land in NC and FL."),
          h("li", {}, "Make a Twilio account, buy a local number, and finish the carrier registration (A2P 10DLC, needs your EIN)."),
          h("li", {}, "In ", h("a", { href: NETLIFY_ENV, target: "_blank", rel: "noopener" }, "Netlify environment variables"), ", add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_MESSAGING_SERVICE_SID and TEXT_SENDER_NAME."),
          h("li", {}, "In Twilio, point incoming messages to https://aboriginallandmanagement.netlify.app/hooks/sms."),
          h("li", {}, "Add TEXTING_ENABLED with the value true, then ask Claude to redeploy."))));
    else {
      const ready = texts.configured && texts.hoursOK;
      list.push(statusHero(ready ? "on" : "test", `${texts.items.length} ${texts.items.length === 1 ? "text" : "texts"} ready`,
        !texts.configured ? "Twilio settings are missing in Netlify." : !texts.hoursOK ? "Texts go out from 11am to 8pm Eastern. Come back then." : "Each one is a person tapping Send. Two texts at most, a week apart, and every text says how to stop."));
      list.push(...texts.items.map((it) => {
        const res = h("span", { class: "muted small" });
        const btn = h("button", { class: "btn primary", type: "button", disabled: ready ? null : true, onclick: async () => {
          btn.disabled = true;
          try { await api(`texts/send/${it.ownerId}`, { method: "POST", body: { parcelId: it.parcelId } }); card.classList.add("sent"); res.textContent = "Sent ✓"; btn.remove(); }
          catch (x) { res.replaceChildren(h("span", { class: "form-error" }, x.message)); btn.disabled = false; }
        } }, it.n === 1 ? "Send" : "Send follow-up");
        const card = h("div", { class: "card textitem" },
          h("div", { class: "lc1" }, h("b", {}, niceName(it.owner) || "Owner"), h("span", { class: "muted small" }, it.phone)),
          h("p", { class: "bubble" }, it.body), h("div", { class: "row" }, btn, res));
        return card;
      }));
    }
    list.push(h("h2", { class: "section" }, `Replies (${replies.items.length})`));
    list.push(replies.items.length ? replies.items.map((r) => {
      const box = h("textarea", { rows: 2, placeholder: "Write back…" });
      const res = h("span", { class: "muted small" });
      return h("div", { class: "card textitem" },
        h("div", { class: "lc1" }, h("b", {}, niceName(r.owner) || "Owner"), h("span", { class: "muted small" }, r.phone)),
        h("p", { class: "bubble in" }, r.reply), box,
        h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true;
          try { await api(`texts/reply/${r.ownerId}`, { method: "POST", body: { text: box.value } }); res.textContent = "Sent ✓"; box.value = ""; }
          catch (x) { res.replaceChildren(h("span", { class: "form-error" }, x.message)); }
          b.disabled = false;
        } }, "Send reply"), res));
    }) : h("p", { class: "muted" }, "No replies yet. Anyone who texts STOP is opted out for you and doesn't show here."));
    return list;
  };
  const draw = () => { drawTabs(); body.replaceChildren(...(outreachTab === "mail" ? drawMail() : drawTexts())); };
  draw();
  mount(shell("", h("a", { class: "back", href: "#/more" }, "‹ More"), h("div", { class: "pagehead" }, h("h1", {}, "Mail & texts")), tabs, body));
}

// ---------- Skip-trace agent (manager only)
// Find the parcel, then check flood, cover, roads and power (two calls).
async function lookupLand(id, force = false) {
  const a = await api(`facts/${id}${force ? "?force=1" : ""}`, { method: "POST" });
  if (a.skipped) return a;
  return a.next === "land" ? api(`facts/${id}?step=land`, { method: "POST" }) : a;
}
// Land facts from public maps, three leads at a time (each takes a few seconds).
// Land facts run as one background job for the whole app: it keeps going while you use other pages,
// and a pill in the header shows its progress everywhere. The server also looks up 3 leads every 10 minutes.
const FJ = { running: false, done: 0, total: 0, found: 0, missed: 0, failed: 0, queue: [], listeners: new Set() };
function factsPill() {
  const el = h("a", { class: "factspill", href: "#/today", id: "factspill" });
  const paint = () => {
    el.hidden = !FJ.running;
    el.textContent = `Land facts ${FJ.done}/${FJ.total}`;
    el.style.setProperty("--p", `${FJ.total ? (FJ.done / FJ.total) * 100 : 0}%`);
  };
  paint(); FJ.listeners.add(paint);
  return el;
}
const fjPaint = () => FJ.listeners.forEach((f) => { try { f(); } catch {} });
async function runFacts(parcelIds, out) {
  const fresh = parcelIds.filter((id) => !FJ.queue.includes(id));
  if (!FJ.running) Object.assign(FJ, { done: 0, total: 0, found: 0, missed: 0, failed: 0 });
  FJ.queue.push(...fresh); FJ.total += fresh.length;
  const bar = h("div", { class: "bt" }, h("span", { class: "bf", style: "width:0%" }));
  const label = h("p", { class: "muted small" }, "Looking up land facts from public maps… You can leave this page: it keeps going.");
  out?.replaceChildren(bar, label);
  const paint = () => { bar.firstChild.style.width = `${FJ.total ? (FJ.done / FJ.total) * 100 : 0}%`; label.textContent = `Land facts: ${FJ.done} of ${FJ.total} leads… You can leave this page: it keeps going.`; };
  FJ.listeners.add(paint);
  if (FJ.running) { await new Promise((res) => { const t = setInterval(() => { if (!FJ.running) { clearInterval(t); res(); } }, 1000); }); }
  else {
    FJ.running = true; fjPaint();
    const worker = async () => {
      while (FJ.queue.length) {
        const id = FJ.queue.shift();
        try { const r = await lookupLand(id); if (!r.skipped) r.found?.length ? FJ.found++ : FJ.missed++; }
        catch { FJ.failed++; }
        FJ.done++; fjPaint();
      }
    };
    await Promise.all([worker(), worker()]); // two at a time, so the map servers and the scheduled lookups aren't swamped
    FJ.running = false; parcelsCache = null; fjPaint();
    toast(`Land facts found for ${FJ.found} ${FJ.found === 1 ? "lead" : "leads"}.`);
  }
  FJ.listeners.delete(paint);
  out?.replaceChildren(h("p", { class: "small" }, `Land facts found for ${FJ.found} ${FJ.found === 1 ? "lead" : "leads"}.`,
    FJ.missed ? ` ${FJ.missed} weren't on the parcel map; add their facts on the lead page.` : "", FJ.failed ? ` ${FJ.failed} didn't finish; the app retries them on its own.` : ""));
  return FJ.found;
}

async function runSkipTrace(parcelIds, out) {
  const bar = h("div", { class: "bt" }, h("span", { class: "bf", style: "width:0%" }));
  const label = h("p", { class: "muted small" }, "Skip tracing…");
  const err = h("div", { class: "form-error" });
  out.replaceChildren(bar, label, err);
  const all = []; let credits = 0, used = 0, limit = 0;
  for (let i = 0; i < parcelIds.length; i += 10) {
    try {
      const r = await api("skiptrace", { method: "POST", body: { parcelIds: parcelIds.slice(i, i + 10) } });
      all.push(...r.results); credits += r.credits; used = r.used; limit = r.limit;
    } catch (x) { err.textContent = x.message; break; }
    const done = Math.min(i + 10, parcelIds.length);
    bar.firstChild.style.width = `${(done / parcelIds.length) * 100}%`;
    label.textContent = `${done} of ${parcelIds.length} leads done…`;
  }
  parcelsCache = null;
  if (!all.length && err.textContent) {
    out.replaceChildren(h("div", { class: "card" }, h("h3", {}, "Skip trace didn't run"), err,
      h("p", { class: "muted small" }, "Nothing was changed and no credits were used on your side. Fix the problem above, then tap the button again.")));
    return 0;
  }
  const count = (st) => all.filter((r) => r.status === st).length;
  out.replaceChildren(h("div", { class: "card" },
    h("h3", {}, `Skip trace finished: ${all.length} leads`),
    h("ul", {},
      h("li", {}, `${count("Clean - needs approval")} clean numbers waiting for your approval`),
      h("li", {}, `${count("DNC flagged")} on a Do Not Call list (blocked)`),
      h("li", {}, `${count("Litigator")} litigator flags (blocked)`),
      h("li", {}, `${count("No phone found") + count("No match")} with no number found`),
      all.some((r) => r.deceased) ? h("li", {}, `${all.filter((r) => r.deceased).length} owners may be deceased (switched to the heirs script)`) : null,
      count("Skipped") ? h("li", {}, `${count("Skipped")} skipped`) : null),
    h("p", { class: "muted small" }, `Used ${credits} Tracerfy credits. This month: ${used} of ${limit}.`),
    all.some((r) => r.status === "Skipped") ? h("details", {}, h("summary", {}, "Why some were skipped"),
      h("ul", {}, all.filter((r) => r.status === "Skipped").map((r) => h("li", {}, `${r.label}: ${r.note}`)))) : null,
    err.textContent ? err : null,
    count("Clean - needs approval") ? h("a", { class: "btn primary", href: "#/leads?f=waiting" }, "Review and approve") : null));
  return all.length;
}

function approveBanner(after) {
  const box = h("div");
  api("skiptrace/status").then((st) => {
    if (!st.waiting) return;
    let armed = false;
    const btn = h("button", { class: "btn primary", type: "button", onclick: async () => {
      if (!armed) { armed = true; btn.textContent = `Tap again to mark ${st.waiting} numbers Clear`; return; }
      btn.disabled = true;
      try { const r = await api("skiptrace/approve", { method: "POST" }); toast(`${r.approved} owners cleared. ${r.moved} leads moved to Ready to contact.`); after && after(); }
      catch (x) { toast(x.message, "bad"); btn.disabled = false; }
    } }, `Approve ${st.waiting} clean numbers`);
    box.replaceChildren(h("div", { class: "card" },
      h("h3", {}, `${st.waiting} skip-traced numbers passed every check`),
      h("p", {}, "Each one was checked against the national and state Do Not Call lists and the litigator list, and none of them matched. Approving marks them DNC Clear and moves their new leads to Ready to contact, so they show up for callers right away."),
      h("p", { class: "muted small" }, "You can also open any owner below and approve them one at a time by setting DNC Status to Clear."),
      btn));
  }).catch(() => {});
  return box;
}

async function skipTraceView() {
  mount(shell("Skip trace", loading()));
  let st, cand;
  try { [st, cand] = await Promise.all([api("skiptrace/status"), api("skiptrace/candidates")]); }
  catch (e) { return mount(shell("Skip trace", errorBox(e))); }
  if (!st.configured) {
    return mount(shell("Skip trace", h("div", { class: "card warn" },
      h("h2", {}, "Connect Tracerfy first"),
      h("ol", {},
        h("li", {}, "Make an account at tracerfy.com and add some credits."),
        h("li", {}, "In Tracerfy, find your API key (dashboard or settings) and copy it."),
        h("li", {}, "In Netlify: your project → Environment variables → Add a variable. Key: TRACERFY_API_KEY. Paste the key as the value and tick Contains secret values."),
        h("li", {}, "Redeploy (Deploys → Trigger deploy), then come back here.")))));
  }
  const n = cand.parcelIds.length;
  const left = Math.max(0, st.limit - st.used);
  const canDo = Math.min(n, Math.floor(left / st.perLead));
  const out = h("div");
  const go = h("button", { class: "btn primary", type: "button", disabled: canDo ? null : true, onclick: () => { go.disabled = true; runSkipTrace(cand.parcelIds.slice(0, canDo), out); } },
    canDo ? `Skip trace ${canDo} owners` : "Nothing to skip trace");
  mount(shell("Skip trace",
    approveBanner(skipTraceView),
    h("div", { class: "card" },
      h("h3", {}, `${n} owners have no phone number yet`),
      h("p", {}, "The agent looks up each owner (by parcel ID first, then mailing address), saves the best number, and checks it against the national Do Not Call list, the state lists and the litigator list. Flagged numbers are blocked. Clean numbers wait for your approval."),
      h("p", { class: "muted small" }, `Cost: up to ${st.perLead} Tracerfy credits per owner found, nothing when no one is found. This month: ${st.used} of ${st.limit} credits used.`),
      n > canDo ? h("p", { class: "note" }, `Your monthly limit covers ${canDo} more owners. To do more, raise SKIPTRACE_MONTHLY_CREDITS in Netlify.`) : null,
      go, out)));
}

// ---------- Upload a list of leads (manager only)
// ---------- Upload a list: choose a file, check what we found, add the leads
function importView() {
  const file = h("input", { type: "file", accept: ".csv,.txt,text/csv", class: "fileinput", id: "csvfile" });
  const err = h("p", { class: "form-error" });
  const stage = h("div");
  const pick = h("label", { class: "dropzone", for: "csvfile" },
    h("div", { class: "dzicon", "aria-hidden": "true" }, "⇪"),
    h("b", {}, "Choose a file"),
    h("span", {}, "A CSV from your county list or skip-trace service"), file);
  file.onchange = async () => {
    err.textContent = ""; stage.replaceChildren();
    const f = file.files[0]; if (!f) return;
    if (/\.(xlsx|xls|numbers)$/i.test(f.name)) { err.textContent = "That's an Excel or Numbers file. Open it, choose File → Save As (or Download) → CSV, then choose the CSV here."; return; }
    if (f.size > 8 * 1024 * 1024) { err.textContent = "That file is over 8 MB. Split it into smaller files."; return; }
    const { headers, rows } = parseCSV(await f.text());
    if (!headers.length || !rows.length) { err.textContent = "We couldn't find any rows. The first row of the file should be the column names."; return; }
    if (rows.length > 5000) { err.textContent = `That file has ${rows.length.toLocaleString()} rows. Upload up to 5,000 at a time.`; return; }
    pick.classList.add("picked"); pick.querySelector("b").textContent = f.name; pick.querySelector("span").textContent = "Tap to choose a different file";
    stage.replaceChildren(checkStep(f.name, headers, rows));
  };
  mount(shell("",
    backLink() || h("a", { class: "back", href: "#/findleads" }, "‹ Find leads"),
    h("div", { class: "pagehead" }, h("h1", {}, "Upload a list")),
    h("ol", { class: "mailsteps" }, h("li", { class: "on" }, "Choose a file"), h("li", {}, "Check"), h("li", {}, "Add")),
    pick, err, stage,
    h("details", { class: "notesfold tips" }, h("summary", {}, "How do I get a CSV?"),
      h("p", {}, "In Excel or Google Sheets, open your list and choose File → Save As (or Download) → CSV. Keep the first row as the column names. Leads already in your list (same county and parcel ID) are skipped, so uploading the same file twice is safe."))));
}
function checkStep(fileName, headers, rows) {
  const mapping = autoMap(headers);
  const status = h("select", {}, ["New lead", "Researching", "Ready to contact"].map((s) => h("option", { value: s }, s)));
  const phoneSource = h("select", {}, ["Paid skip trace", "Public record", "Owner provided"].map((s) => h("option", { value: s }, s)));
  const found = h("div"); const preview = h("div", { class: "leadlist" });
  const go = h("button", { class: "btn primary wide big", type: "button" });
  const err = h("p", { class: "form-error" });
  const prog = h("div");
  const colName = (keys) => { const i = mapping.findIndex((k) => keys.includes(k)); return i >= 0 ? headers[i] : ""; };
  function draw() {
    document.querySelectorAll(".steps li")[1]?.classList.add("on");
    const has = (...k) => k.some((x) => mapping.includes(x));
    const rowsOf = [
      ["Owner name", has("owner", "first", "last"), colName(["owner", "first", "last"]), "Needed to know who to contact"],
      ["Where the land is", has("county", "apn", "address"), colName(["county", "apn", "address"]), "Needed: county, parcel ID or address"],
      ["Acres", has("acres"), colName(["acres"]), "Optional"],
      ["Mailing address", has("mail"), colName(["mail"]), "Needed for letters"],
      ["Phone", has("phone"), colName(["phone"]), "Optional. We'll find numbers for you"],
    ];
    found.replaceChildren(h("div", { class: "card foundcard" },
      h("h2", {}, `${rows.length.toLocaleString()} ${rows.length === 1 ? "lead" : "leads"} in this file`),
      h("ul", { class: "found" }, rowsOf.map(([label, ok, col, why]) => h("li", { class: ok ? "ok" : "no" },
        h("span", { class: "fi", "aria-hidden": "true" }, ok ? "✓" : "–"),
        h("span", {}, h("b", {}, label), h("small", {}, ok ? `from “${col}”` : why))))),
      h("details", { class: "notesfold" }, h("summary", {}, "Something matched wrong? Fix the columns"), mapTable())));
    const sample = buildRows(rows.slice(0, 3), mapping);
    preview.replaceChildren(h("h2", { class: "section" }, "First few leads"), ...sample.map((x) => {
      const pl = [x.parcel.County ? `${x.parcel.County} County` : "", x.parcel.State].filter(Boolean).join(", ");
      return h("div", { class: "leadcard" },
        h("div", { class: "lc1" }, h("b", {}, x.parcel.Acres ? `${x.parcel.Acres} acres` : "Acres unknown")),
        h("div", { class: "lc2" }, pl || x.parcel["Location / Address"] || x.parcel["APN / Parcel ID"] || "Location unknown"),
        h("div", { class: "lc3" }, niceName(x.owner["Owner Name"]) || "Owner unknown"));
    }));
    const ok = has("county", "apn", "address");
    go.disabled = !ok;
    go.textContent = ok ? `Add ${rows.length.toLocaleString()} ${rows.length === 1 ? "lead" : "leads"}` : "Match a column to County, Parcel ID or Address first";
  }
  function mapTable() {
    return h("div", { class: "tablewrap" }, h("table", { class: "maptable" },
      h("thead", {}, h("tr", {}, h("th", {}, "Your column"), h("th", {}, "Example"), h("th", {}, "Use it as"))),
      h("tbody", {}, headers.map((hd, i) => h("tr", {}, h("td", {}, hd), h("td", { class: "muted small" }, rows.find((r) => r[i])?.[i]?.slice(0, 30) || ""),
        h("td", {}, h("select", { onchange: (e) => { mapping[i] = e.target.value; draw(); } },
          TARGETS.map(([k, label]) => h("option", { value: k, selected: mapping[i] === k ? true : null }, label)))))))));
  }
  draw();
  const checkBox = h("div"); const factsBox = h("div");
  go.onclick = async () => {
    err.textContent = ""; go.disabled = true;
    document.querySelectorAll(".steps li")[2]?.classList.add("on");
    const all = buildRows(rows, mapping);
    let created = 0; const skipped = [], newIds = [];
    const bar = h("div", { class: "bt" }, h("span", { class: "bf", style: "width:0%" }));
    const label = h("p", { class: "muted small mid" }, "Adding leads…");
    prog.replaceChildren(bar, label);
    for (let i = 0; i < all.length; i += 40) {
      try {
        const r = await api("import", { method: "POST", body: { rows: all.slice(i, i + 40), status: status.value, phoneSource: phoneSource.value, fileName } });
        created += r.created; skipped.push(...r.skipped); newIds.push(...(r.parcelIds || []));
      } catch (x) { err.textContent = `Stopped at row ${all[i].line}: ${x.message}. ${created} leads were added before this.`; break; }
      const done = Math.min(i + 40, all.length);
      bar.firstChild.style.width = `${(done / all.length) * 100}%`;
      label.textContent = `${done.toLocaleString()} of ${all.length.toLocaleString()}…`;
    }
    parcelsCache = null;
    found.replaceChildren(); preview.replaceChildren(); go.remove();
    prog.replaceChildren(h("div", { class: "card done" },
      h("div", { class: "big" }, "✓"),
      h("h2", {}, `Added ${created.toLocaleString()} ${created === 1 ? "lead" : "leads"}`),
      skipped.length ? h("details", { class: "notesfold" }, h("summary", {}, `${skipped.length} skipped (already in your list or missing a location)`),
        h("ul", {}, skipped.slice(0, 50).map((x) => h("li", {}, `Row ${x.line}: ${x.reason}`)))) : null,
      checkBox, factsBox,
      h("a", { class: "btn wide", href: "#/leads?f=new" }, "See the new leads")));
    if (!newIds.length) return;
    runFacts(newIds, factsBox);
    const st = await api("skiptrace/status").catch(() => null);
    if (!st?.configured) { checkBox.replaceChildren(h("p", { class: "note" }, "Next: add your Tracerfy key so new owners get phone numbers and Do Not Call checks automatically. Until then, nobody on this list can be called.")); return; }
    checkBox.replaceChildren(h("p", { class: "muted" }, "Now finding phone numbers and checking Do Not Call lists…"));
    const out = h("div"); checkBox.append(out);
    await runSkipTrace(newIds, out);
    checkBox.append(approveBanner(() => { parcelsCache = null; }));
  };
  return h("div", {},
    found, preview,
    h("details", { class: "notesfold" }, h("summary", {}, "Options"),
      h("div", { class: "formgrid" }, h("label", {}, h("span", {}, "Stage for these leads"), status), h("label", {}, h("span", {}, "Where the phone numbers came from"), phoneSource))),
    go, err, prog);
}

async function hotView() {
  mount(shell("Hot Leads", loading()));
  let recs; try { recs = await loadParcels(true); } catch (e) { return mount(shell("Hot Leads", errorBox(e))); }
  const hot = recs.filter((r) => r.fields["Last Call Outcome"] === "Interested - send to manager")
    .sort((a, b) => String(b.fields["Last Call Date"] || "").localeCompare(String(a.fields["Last Call Date"] || "")));
  mount(shell("Hot Leads",
    h("p", { class: "muted" }, "Owners your callers marked interested. Call them within one business day."),
    hot.length ? hot.map((r) => { const f = r.fields; return h("div", { class: "card hot" },
      h("h2", {}, h("a", { href: `#/lead/${r.id}` }, f["Parcel Label"] || "Lead")),
      h("p", {}, h("b", {}, first(f["Owner Name (lookup)"]) || "Owner"), " · ", first(f["Owner Phone"]) || "no phone", " · ", f["Caller Summary"] || ""),
      h("p", {}, "Market ", fmtMoney(f["Est. Market Value"]), " · Target offer ", fmtMoney(f["Target Offer"]), " · Discount ", f["Discount % vs Market"] != null ? f["Discount % vs Market"] + "%" : "-", " · CLT score ", f["CLT Score (0-100)"] ?? "-", " · Exit ", f["Exit Path"] || "-"),
      f["Caller Notes"] ? h("pre", { class: "notes" }, f["Caller Notes"]) : null,
      h("div", { class: "row" },
        h("button", { class: "btn primary", onclick: async () => { await api(`parcels/${r.id}`, { method: "PATCH", body: { Status: "Negotiating" } }); toast("Moved to Negotiating."); hotView(); } }, "Start negotiating"),
        h("a", { class: "btn", href: `#/lead/${r.id}` }, "Open lead"))); })
      : h("div", { class: "card empty" }, "No hot leads yet.")));
}

// ---------- Owners: one page for phone numbers, Do Not Call and approvals
const OWNER_FILTERS = [
  ["waiting", "Waiting for your OK", (f) => f["Skip Trace Status"] === "Clean - needs approval" && f["DNC Status"] !== "Clear" && !f["Opted Out"]],
  ["check", "To check", (f) => !f["Opted Out"] && !["Clean - needs approval", "No match", "No phone found"].includes(f["Skip Trace Status"]) && (!f.Phone || !f["DNC Status"] || f["DNC Status"] === "Not checked")],
  ["cleared", "Cleared", (f) => f["DNC Status"] === "Clear" && !f["Opted Out"]],
  ["blocked", "Blocked", (f) => !!f["Opted Out"] || ["On DNC list", "Litigator flag"].includes(f["DNC Status"])],
  ["all", "All", () => true],
];
let ownersState = { f: "", q: "", shown: 40 };
function ownerBadge(f) {
  if (f["Opted Out"]) return ["Do not call", "red"];
  if (f["DNC Status"] === "Litigator flag") return ["Litigator", "red"];
  if (f["DNC Status"] === "On DNC list") return ["On Do Not Call", "red"];
  if (f["DNC Status"] === "Clear") return ["Cleared", "green"];
  if (f["Skip Trace Status"] === "Clean - needs approval") return ["Waiting for your OK", "gold"];
  if (["No match", "No phone found"].includes(f["Skip Trace Status"])) return ["No number found", "grey"];
  if (!f.Phone) return ["Needs a phone", "plain"];
  return ["Not checked yet", "plain"];
}
// Owner work (approving clean numbers, finding numbers) as one panel, used on Leads and on the full Owners list.
let ownerWork = null; // { recs, st, cand }, loaded once per visit
async function loadOwnerWork(fresh) {
  if (!fresh && ownerWork) return ownerWork;
  const [recs, st, cand] = await Promise.all([api("owners").then((d) => d.records), api("skiptrace/status").catch(() => null), api("skiptrace/candidates").catch(() => null)]);
  return (ownerWork = { recs, st, cand });
}
const ownerCount = (w, key) => w.recs.filter((r) => OWNER_FILTERS.find(([k]) => k === key)[2](r.fields)).length;
// go(key) switches the page to another filter after an action; reload() redraws with fresh data.
function ownerPane(w, key, q, shown, more, go) {
  const { recs, st, cand } = w;
  const base = recs.filter((r) => !q || [r.fields["Owner Name"], r.fields.Phone, r.fields["Mailing Address"]].join(" ").toLowerCase().includes(q));
  const R = base.filter((r) => OWNER_FILTERS.find(([k]) => k === key)[2](r.fields));
  const action = h("div");
  if (key === "waiting" && R.length) {
    let armed = false;
    const b = h("button", { class: "btn primary wide big", type: "button", onclick: async () => {
      if (!armed) { armed = true; b.textContent = `Tap again to approve all ${R.length}`; return; }
      b.disabled = true;
      try { const r = await api("skiptrace/approve", { method: "POST" }); toast(`${r.approved} approved. ${r.moved} leads sent to callers.`); parcelsCache = null; ownerWork = null; go("cleared"); }
      catch (x) { toast(x.message, "bad"); b.disabled = false; }
    } }, `Approve all ${R.length}`);
    action.append(h("div", { class: "card actioncard" }, h("p", {}, "These numbers passed the national and state Do Not Call lists and the litigator list. Approving sends their leads to your callers. Check the land is empty first."), b));
  }
  if (key === "check") {
    const ids = cand?.parcelIds || [];
    if (cand?.held) action.append(h("div", { class: "card actioncard" }, h("p", {}, `${fmtNum(cand.held)} ${cand.held === 1 ? "owner was" : "owners were"} left out automatically because there's a building on their land.`), h("a", { class: "btn wide", href: "#/leads?f=building", onclick: () => { leadsState.f = "building"; if (location.hash === "#/leads?f=building") leadsView(); } }, "See them")));
    if (cand?.checking) action.append(h("p", { class: "muted small" }, `${fmtNum(cand.checking)} more ${cand.checking === 1 ? "is" : "are"} still being checked for buildings and will show up here when the land is confirmed empty.`));
    if (!st?.configured) action.append(h("div", { class: "card actioncard" }, h("p", {}, "To find phone numbers and check Do Not Call lists, add your Tracerfy key in Netlify (TRACERFY_API_KEY).")));
    else if (ids.length) {
      const out = h("div");
      const b = h("button", { class: "btn primary wide big", type: "button", onclick: async () => {
        b.disabled = true; b.textContent = "Working…";
        await runSkipTrace(ids, out); b.remove(); ownerWork = null; parcelsCache = null;
        out.append(h("button", { class: "btn wide", type: "button", onclick: () => go("waiting") }, "See who's waiting for your OK"));
      } }, `Find numbers and check ${ids.length} ${ids.length === 1 ? "owner" : "owners"}`);
      action.append(h("div", { class: "card actioncard" },
        h("p", {}, "Finds a phone number for owners who don't have one, and checks every number against the Do Not Call lists. Flagged numbers are blocked for you."),
        h("p", { class: "muted small" }, `Up to ${st.perLead} credits per owner. This month: ${st.used} of ${st.limit} used.`), b, out));
    }
  }
  const empty = { waiting: "Nobody is waiting for your OK.", check: "Everyone has been checked.", cleared: "No cleared owners yet.", blocked: "Nobody is blocked." }[key] || "No owners match.";
  const list = h("div", { class: "leadlist" }, ...(R.length ? R.slice(0, shown).map((r) => {
    const f = r.fields; const [badge, tone] = ownerBadge(f); const n = arr(f.Parcels).length;
    return h("a", { class: "leadcard", href: `#/owner/${r.id}` },
      h("div", { class: "lc1" }, h("b", {}, niceName(f["Owner Name"]) || "No name"), h("span", { class: `badge ${tone}` }, badge)),
      h("div", { class: "lc2" }, f.Phone || h("span", { class: "muted" }, "No phone")),
      h("div", { class: "lc3" }, `${n} ${n === 1 ? "lead" : "leads"}`, f["No Mail"] ? " · No mail" : "", f["Mailing Address"] ? ` · ${f["Mailing Address"]}` : ""));
  }) : [h("div", { class: "card empty" }, q ? "No owners match your search." : empty)]),
  R.length > shown ? h("button", { class: "btn wide", type: "button", onclick: more }, `Show more (${R.length - shown} left)`) : null);
  return [action, list];
}
// Repeat owner records (same name and mailing address): merged every night on their own, or now with one tap.
function duplicatesCard(after) {
  const box = h("div");
  api("owners/duplicates").then((d) => {
    if (!d.repeats && !d.skipped?.length) return;
    const out = h("div");
    const btn = d.repeats ? h("button", { class: "btn primary", type: "button", onclick: async () => {
      btn.disabled = true; btn.textContent = "Merging…";
      try { const r = await api("owners/merge", { method: "POST" }); toast(`Merged ${r.merged} ${r.merged === 1 ? "owner" : "owners"}: ${r.removed} repeat ${r.removed === 1 ? "record" : "records"} removed.`); parcelsCache = null; ownerWork = null; after(); }
      catch (x) { out.replaceChildren(h("p", { class: "form-error" }, x.message)); btn.disabled = false; btn.textContent = "Merge them now"; }
    } }, "Merge them now") : null;
    box.replaceChildren(h("div", { class: "card actioncard" },
      d.repeats ? h("p", {}, `${d.groups} ${d.groups === 1 ? "owner has" : "owners have"} repeat records (${d.repeats} extra). Merging puts all their tracts on one record, so they're skip-traced and called once. This also happens on its own every night.`) : null,
      d.skipped?.length ? h("details", { class: "notesfold" }, h("summary", {}, `${d.skipped.length} left for you to check`),
        h("ul", { class: "small" }, d.skipped.map((x) => h("li", {}, `${niceName(x.name) || x.name}: ${x.why}`)))) : null,
      btn, out));
  }).catch(() => {});
  return box;
}
// Every owner record, for edits and the cleared and blocked lists. Day-to-day owner work happens on Leads.
async function ownersView() {
  const want = new URLSearchParams(location.hash.split("?")[1] || "").get("f");
  if (want && OWNER_FILTERS.some(([k]) => k === want)) ownersState.f = want;
  mount(shell("", loading()));
  let w; try { w = await loadOwnerWork(true); } catch (e) { return mount(shell("Owners", errorBox(e))); }
  if (!ownersState.f) ownersState.f = ownerCount(w, "waiting") ? "waiting" : "check";
  const search = h("input", { type: "search", placeholder: "Search owner name or phone", value: ownersState.q });
  const chips = h("div", { class: "chiprow" });
  const pane = h("div");
  const go = (k) => { ownersState.f = k; ownersView(); };
  const draw = () => {
    const q = ownersState.q.toLowerCase();
    chips.replaceChildren(...OWNER_FILTERS.map(([k, label]) => h("button", { type: "button", class: "chipbtn" + (ownersState.f === k ? " on" : ""), onclick: () => { ownersState.f = k; ownersState.shown = 40; draw(); } },
      label, h("span", {}, ownerCount({ recs: w.recs.filter((r) => !q || [r.fields["Owner Name"], r.fields.Phone, r.fields["Mailing Address"]].join(" ").toLowerCase().includes(q)) }, k)))));
    pane.replaceChildren(...ownerPane(w, ownersState.f, q, ownersState.shown, () => { ownersState.shown += 40; draw(); }, go));
  };
  search.oninput = () => { ownersState.q = search.value; draw(); };
  draw();
  mount(shell("",
    backLink() || h("a", { class: "back", href: "#/leads" }, "‹ Leads"),
    h("div", { class: "pagehead" }, h("h1", {}, "All owners")),
    duplicatesCard(ownersView),
    h("div", { class: "searchrow one" }, search), chips, pane));
}
// One owner: who they are, one next step, details folded.
async function ownerView(id) {
  mount(shell("", loading()));
  let recs; try { recs = (await api("owners")).records; } catch (e) { return mount(shell("Owner", errorBox(e))); }
  const o = recs.find((r) => r.id === id); if (!o) return mount(shell("Owner", h("div", { class: "card empty" }, "Owner not found.")));
  const f = o.fields; const [badge, tone] = ownerBadge(f);
  const parcels = await loadParcels().catch(() => []);
  const theirs = parcels.filter((p) => arr(f.Parcels).includes(p.id) || arr(p.fields.Owner).includes(id));
  const out = h("div");
  const firstLead = theirs[0]?.id;
  let step = null;
  if (!f["Opted Out"]) {
    if (f["Skip Trace Status"] === "Clean - needs approval" && f["DNC Status"] !== "Clear") step = h("button", { class: "btn primary wide big", type: "button", onclick: async (e) => {
      e.currentTarget.disabled = true;
      await api(`owners/${id}`, { method: "PATCH", body: { "DNC Status": "Clear" } });
      for (const p of theirs) if (["New lead", "Researching", ""].includes(p.fields.Status || "")) await api(`parcels/${p.id}`, { method: "PATCH", body: { Status: "Ready to contact" } });
      parcelsCache = null; toast("Approved. Their leads went to callers."); ownerView(id);
    } }, "Approve this number");
    else if (firstLead && (!f.Phone || !f["DNC Status"] || f["DNC Status"] === "Not checked")) step = h("button", { class: "btn primary wide big", type: "button", onclick: async (e) => {
      e.currentTarget.disabled = true; const n = await runSkipTrace([firstLead], out); if (n) ownerView(id); else e.currentTarget.disabled = false;
    } }, f.Phone ? "Check Do Not Call" : "Find their phone number");
  }
  mount(shell("",
    backLink() || h("a", { class: "back", href: "#/leads?f=waiting" }, "‹ Leads"),
    h("div", { class: "leadhead" }, h("h1", {}, niceName(f["Owner Name"]) || "Owner"), h("p", {}, h("span", { class: `badge ${tone}` }, badge))),
    h("div", { class: "card ownerbox" },
      f.Phone ? h("a", { class: "phone", href: `tel:${String(f.Phone).replace(/[^\d+]/g, "")}` }, f.Phone) : h("span", { class: "muted" }, "No phone yet"),
      f["Mailing Address"] ? h("div", { class: "muted small" }, f["Mailing Address"]) : null,
      f["Other Phones"] ? h("details", { class: "notesfold" }, h("summary", {}, "Other numbers found"), h("pre", { class: "notes" }, f["Other Phones"])) : null,
      f["Opted Out"] ? h("p", { class: "small" }, "Asked not to be called. Never call or text them. Mail still goes out unless No Mail is ticked.") : null,
      step ? h("div", { class: "nextstep" }, step, out) : null),
    h("h2", { class: "section" }, theirs.length === 1 ? "Their lead" : "Their leads"),
    h("div", { class: "leadlist" }, theirs.length ? theirs.map(leadCard) : h("div", { class: "card empty" }, "No leads linked.")),
    h("h2", { class: "section" }, "Details"),
    h("div", { class: "folds" }, h("details", { class: "fold" }, h("summary", {}, h("b", {}, "Edit owner"), h("span", {}, [f["Owner Type"], f["Contact Status"]].filter(Boolean).join(" · ") || "Edit")), ownerCard(o, () => ownerView(id), firstLead)))));
}

// ---------- Buyers: who buys what, and which leads fit them
const BUYER_FORM = "https://airtable.com/apptT4OjXUHnRmbNy/pagoocwLbDGlWYhGd/form";
const isTemplate = (b) => /^TEMPLATE/i.test(b.fields["Buyer Name"] || "");
function buyBox(f) {
  const acres = f["Min Acres"] || f["Max Acres"] ? `${fmtNum(f["Min Acres"] || 0)}–${f["Max Acres"] ? fmtNum(f["Max Acres"]) : "any"} acres` : "Any size";
  const where = String(f["Target States / Counties"] || "").split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 3).join(", ");
  const price = f["Max Price per Acre"] ? `up to ${fmtMoney(f["Max Price per Acre"])} an acre` : "";
  return [acres, where, price].filter(Boolean).join(" · ");
}
function mustHaves(f) {
  return [f["Requires Legal Road Access"] && "Road access", f["Requires Utilities Nearby"] && "Utilities", f["Requires Buildable / Perc OK"] && "Buildable",
    f["Requires Subdividable"] && "Subdividable", f["Excludes Flood Zone"] && "No flood zone", f["Wants Forest / Timber"] && "Forest"].filter(Boolean);
}
// Does this lead fit this buyer? Missing facts don't rule a lead out.
function fits(b, p) {
  const B = b.fields, P = p.fields;
  if (CLOSED.includes(P.Status)) return false;
  const ac = Number(P.Acres) || 0;
  if (ac && B["Min Acres"] && ac < B["Min Acres"]) return false;
  if (ac && B["Max Acres"] && ac > B["Max Acres"]) return false;
  if (B["Max Price per Acre"] && P["Offer Price per Acre"] && P["Offer Price per Acre"] > B["Max Price per Acre"]) return false;
  const where = String(B["Target States / Counties"] || "").toLowerCase();
  if (where && !(P.County && where.includes(String(P.County).toLowerCase())) && !(P.State && new RegExp(`\\b${String(P.State).toLowerCase()}\\b`).test(where))) return false;
  if (B["Excludes Flood Zone"] && P["Flood Zone"]) return false;
  return true;
}
let buyersState = { f: "active" };
async function buyersView() {
  mount(shell("", loading()));
  let buyers, parcels;
  try { [buyers, parcels] = await Promise.all([api("buyers").then((d) => d.records), loadParcels()]); }
  catch (e) { return mount(shell("Buyers", errorBox(e))); }
  const real = buyers.filter((b) => !isTemplate(b));
  const FILTERS = [["active", "Active", (b) => b.fields.Active], ["new", "New sign-ups", (b) => !b.fields.Active], ["all", "All", () => true]];
  if (!real.some((b) => b.fields.Active) && real.length) buyersState.f = "new";
  const chips = h("div", { class: "chiprow" }); const list = h("div", { class: "leadlist" });
  const draw = () => {
    chips.replaceChildren(...FILTERS.map(([k, label, t]) => h("button", { type: "button", class: "chipbtn" + (buyersState.f === k ? " on" : ""), onclick: () => { buyersState.f = k; draw(); } }, label, h("span", {}, real.filter(t).length))));
    const R = real.filter(FILTERS.find(([k]) => k === buyersState.f)[2]);
    list.replaceChildren(...(R.length ? R.map((b) => {
      const f = b.fields; const n = parcels.filter((p) => fits(b, p)).length;
      return h("a", { class: "leadcard", href: `#/buyer/${b.id}` },
        h("div", { class: "lc1" }, h("b", {}, f["Buyer Name"] || "Buyer"), h("span", { class: `badge ${f.Active ? "green" : "gold"}` }, f.Active ? (n ? `${n} ${n === 1 ? "lead fits" : "leads fit"}` : "Active") : "New: check and turn on")),
        h("div", { class: "lc2" }, buyBox(f)),
        h("div", { class: "lc3" }, [f["Buyer Type"], ...mustHaves(f)].filter(Boolean).join(" · ") || " "));
    }) : [h("div", { class: "card empty" }, buyersState.f === "new" ? "No new sign-ups." : real.length ? "No active buyers yet. Turn on a new sign-up." : "No buyers yet. Share your sign-up form with investors.")]));
  };
  draw();
  const share = h("button", { class: "btn wide", type: "button", onclick: async () => {
    try { await navigator.clipboard.writeText(BUYER_FORM); toast("Sign-up link copied. Paste it to investors."); } catch { window.open(BUYER_FORM, "_blank"); }
  } }, "Copy buyer sign-up link");
  mount(shell("",
    h("a", { class: "back", href: "#/more" }, "‹ More"),
    h("div", { class: "pagehead" }, h("h1", {}, "Buyers"), h("a", { class: "btn primary round", href: "#/buyer/new" }, "+ Add")),
    chips, list,
    h("div", { class: "card actioncard" }, h("p", {}, "Investors can add themselves. Send them your sign-up link; new sign-ups show up here, off until you turn them on."), share)));
}
const BUYER_FIELDS = [["Buyer Name", "text"], ["Buyer Type", "select"], ["Email", "email"], ["Phone", "tel"], ["Target States / Counties", "textarea"], ["Min Acres", "number"], ["Max Acres", "number"], ["Max Price per Acre", "number"],
  ["Requires Legal Road Access", "check"], ["Requires Utilities Nearby", "check"], ["Requires Buildable / Perc OK", "check"], ["Requires Subdividable", "check"], ["Excludes Flood Zone", "check"], ["Wants Forest / Timber", "check"], ["Preferred Zoning", "text"], ["Buy Box Notes", "textarea"], ["Active", "check"]];
OPTS["Buyer Type"] = ["RV park / campground", "Residential subdivider", "Recreational / hunting", "Timber / forestry", "Builder", "Land investor", "Conservation", "Other"];
async function buyerView(id) {
  mount(shell("", loading()));
  const isNew = id === "new";
  let buyers = [], matches = [], parcels = [];
  try { [buyers, matches, parcels] = await Promise.all([isNew ? [] : api("buyers").then((d) => d.records), isNew ? [] : api("matches").then((d) => d.records), loadParcels()]); }
  catch (e) { return mount(shell("Buyer", errorBox(e))); }
  const b = isNew ? { id: "", fields: { Active: true } } : buyers.find((x) => x.id === id);
  if (!b) return mount(shell("Buyer", h("div", { class: "card empty" }, "Buyer not found.")));
  const f = b.fields;
  const err = h("p", { class: "form-error" });
  const form = h("form", { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = "";
    const body = readForm(form, BUYER_FIELDS);
    if (!body["Buyer Name"]) return (err.textContent = "Type the buyer's name.");
    try {
      const r = isNew ? await api("buyers", { method: "POST", body }) : await api(`buyers/${id}`, { method: "PATCH", body });
      toast("Saved."); location.hash = `#/buyer/${isNew ? r.record.id : id}`; if (!isNew) buyerView(id);
    } catch (x) { err.textContent = x.message; }
  } }, h("div", { class: "formgrid" }, BUYER_FIELDS.map(([name, type]) => h("label", { class: type === "textarea" ? "wide" : "" }, h("span", {}, name), input(name, type, f[name])))),
    h("button", { class: "btn primary", type: "submit" }, isNew ? "Add buyer" : "Save"), err);
  if (isNew) return mount(shell("", h("a", { class: "back", href: "#/buyers" }, "‹ Buyers"), h("div", { class: "pagehead" }, h("h1", {}, "Add a buyer")), h("div", { class: "card" }, form)));
  const mine = matches.filter((m) => arr(m.fields.Buyer).includes(id));
  const sentIds = new Set(mine.flatMap((m) => arr(m.fields.Parcel)));
  // Deals you can actually assign come first: under contract, then negotiating, then interested.
  const rank = (p) => ({ "Under contract": 0, Negotiating: 1 }[p.fields.Status] ?? (p.fields["Last Call Outcome"] === "Interested - send to manager" ? 2 : 3));
  // Leads whose best buyer is this buyer's type come first within each stage.
  const BEST_TYPES = { Subdivider: ["Residential subdivider", "Land investor"], "Lot splitter": ["Residential subdivider", "Land investor"], Homebuilder: ["Builder", "Residential subdivider"], "RV park": ["RV park / campground"], "Mobile-home park": ["Land investor", "Builder"], "Timber investor": ["Timber / forestry"], "Hunting buyer": ["Recreational / hunting"], "Conservation / CLT": ["Conservation"], "Land flipper": ["Land investor"], "Solar developer": ["Other", "Land investor"], Farmer: ["Other"] };
  const typeFit = (p) => (BEST_TYPES[p.fields["Best Buyer"]] || []).includes(f["Buyer Type"]);
  const fitting = parcels.filter((p) => fits(b, p) && !sentIds.has(p.id)).sort((x, y) => rank(x) - rank(y) || Number(typeFit(y)) - Number(typeFit(x)) || (Number(y.fields.Acres) || 0) - (Number(x.fields.Acres) || 0));
  const byId = Object.fromEntries(parcels.map((p) => [p.id, p]));
  const sendBtn = (p) => h("button", { class: "btn small", type: "button", onclick: async (e) => {
    e.preventDefault(); e.stopPropagation(); e.currentTarget.disabled = true;
    try { const r = await api("matches", { method: "POST", body: { parcelId: p.id, buyerId: id } }); await api(`matches/${r.record.id}`, { method: "PATCH", body: { "Match Status": "Sent to buyer", "Date Sent": new Date().toISOString().slice(0, 10) } }); toast("Marked as sent."); buyerView(id); }
    catch (x) { toast(x.message, "bad"); e.currentTarget.disabled = false; }
  } }, "Mark sent");
  mount(shell("",
    h("a", { class: "back", href: "#/buyers" }, "‹ Buyers"),
    h("div", { class: "leadhead" }, h("h1", {}, f["Buyer Name"] || "Buyer"), h("p", {}, buyBox(f), " ", h("span", { class: `badge ${f.Active ? "green" : "gold"}` }, f.Active ? "Active" : "Off"))),
    h("div", { class: "card ownerbox" },
      mustHaves(f).length ? h("div", { class: "small" }, h("b", {}, "Must have: "), mustHaves(f).join(", ")) : null,
      f["Buy Box Notes"] ? h("div", { class: "small muted" }, f["Buy Box Notes"]) : null,
      h("div", { class: "row2" },
        f.Phone ? h("a", { class: "btn", href: `tel:${String(f.Phone).replace(/[^\d+]/g, "")}` }, "Call") : null,
        f.Email ? h("a", { class: "btn", href: `mailto:${f.Email}` }, "Email") : null),
      !f.Active ? h("button", { class: "btn primary wide big", type: "button", onclick: async () => { await api(`buyers/${id}`, { method: "PATCH", body: { Active: true } }); toast("Turned on."); buyerView(id); } }, "Looks real: turn on") : null),
    h("h2", { class: "section" }, `Leads that fit (${fitting.length})`),
    h("div", { class: "leadlist" }, fitting.length ? fitting.slice(0, 30).map((p) => h("div", { class: "fitrow" }, leadCard(p), typeFit(p) ? h("span", { class: "badge green" }, "Best fit") : null, sendBtn(p))) : h("div", { class: "card empty" }, "No leads fit this buy box right now.")),
    mine.length ? [h("h2", { class: "section" }, "Already sent"),
      h("div", { class: "leadlist" }, mine.map((m) => { const p = byId[arr(m.fields.Parcel)[0]]; return h("div", { class: "fitrow" }, p ? leadCard(p) : h("div", { class: "leadcard" }, m.fields.Match || "Lead"),
        h("select", { class: "small", onchange: async (e) => { await api(`matches/${m.id}`, { method: "PATCH", body: { "Match Status": e.target.value } }); toast("Updated."); } },
          ["Candidate", "Sent to buyer", "Interested", "Passed", "Assigned"].map((st) => h("option", { value: st, selected: m.fields["Match Status"] === st ? true : null }, st === "Candidate" ? "Not sent yet" : st)))); }))] : null,
    h("h2", { class: "section" }, "Details"),
    h("div", { class: "folds" }, h("details", { class: "fold" }, h("summary", {}, h("b", {}, "Edit buy box"), h("span", {}, f["Buyer Type"] || "Edit")), form))));
}

// ---------- Pricing: three questions, one card each.
// 1. What do you offer?  2. What is land worth per acre, by county and size?  3. What can each kind of buyer pay?
let pricingCounty = null;
// Every pricing change reprices your open leads right away (leads you priced yourself are never changed).
async function repriceAfter(msg) {
  feeSettings = null;
  toast(`${msg} Repricing your leads…`);
  try {
    // The server reprices a batch at a time; keep asking until it's through every open lead.
    let start = 0, updated = 0;
    do {
      const r = await api(`pricing/recalc?start=${start}`, { method: "POST" });
      updated += r.updated || 0; start = r.next;
      if (start != null) toast(`${msg} Repricing your leads… ${fmtNum(start)} of ${fmtNum(r.total)}`);
    } while (start != null);
    parcelsCache = null;
    toast(`${msg} ${fmtNum(updated)} ${updated === 1 ? "lead" : "leads"} repriced.`);
  } catch (x) { toast(`${msg} Repricing didn't finish (${x.message}). Save again to retry.`, "bad"); }
  pricingView();
}
const BUYER_ROWS = [
  { key: "margins", icon: "%", name: "Investor margins", how: "Profit and resale costs that subdividers, builders and flippers build in.",
    fields: [["profitPct", "Investor profit", "%", 1], ["sellCostPct", "Resale costs (commissions, closing, holding)", "%", 1]] },
  { key: "splitter", icon: "🏘", name: "Subdivider", how: "Splits a big tract into lots and sells each one. Pays what the lots will sell for, less costs and profit.",
    fields: [["splitCostPerLot", "Cost to make each new lot (survey, perc, driveway)", "$", 500]] },
  { key: "builder", icon: "🏠", name: "Homebuilder", how: "Builds new houses. Pays about 3% of a new home's price per lot. Needs public sewer.",
    county: ["homePrice", "New home price", "$", 5000] },
  { key: "rv", icon: "🚐", name: "RV park builder", how: "Pays per campsite the land can hold. Wants paved road access and a busy road or water.",
    fields: [["rvLandPerSite", "Land value per RV site", "$", 100]] },
  { key: "mh", icon: "🏡", name: "Mobile-home park", how: "Pays per home site. Needs public water and sewer.",
    fields: [["mhLandPerSite", "Land value per home site", "$", 100]] },
  { key: "timber", icon: "🌲", name: "Timber buyer", how: "Pays for bare land plus the standing timber on it. 20+ acres.",
    fields: [["timber.Mature timber", "Mature timber", "$/acre", 100], ["timber.Mixed", "Mixed woods", "$/acre", 100], ["timber.Young timber", "Young timber", "$/acre", 100]] },
  { key: "hunting", icon: "🦌", name: "Hunting buyer", how: "Pays per acre for recreation land; more for good cover and water. 10+ acres.",
    county: ["rec", "Hunting land", "$/acre", 100] },
  { key: "solar", icon: "☀", name: "Solar developer", how: "Leases open land near power lines and substations.",
    fields: [["solarLease", "Yearly lease", "$/acre", 10]] },
  { key: "others", icon: "•", name: "Farmers, neighbors, flippers, conservation", how: "Valued from your price per acre and the land facts. Nothing to set here.", fields: [] },
  { key: "safety", icon: "🛡", name: "Your safety margin", how: "Knocked off the best buyer's price before your fee, to get the walk-away number.",
    fields: [["roomForError", "Room for error", "%", 1]] },
];
function buyerMathCard(m) {
  const inputs = []; const err = h("p", { class: "form-error" });
  const get = (path) => path.split(".").reduce((o, k) => o?.[k], m);
  const field = (path, label, unit, step) => {
    const inp = h("input", { type: "number", min: 0, step, value: get(path) ?? "", inputmode: "decimal" });
    inputs.push([path, inp]);
    return h("label", { class: "unitfield" }, h("span", {}, label), h("span", { class: "unitbox" }, unit.startsWith("$") ? h("i", {}, "$") : null, inp, unit !== "$" ? h("i", {}, unit.replace(/^\$/, "")) : null));
  };
  const counties = Object.keys(m.counties || {});
  const rows = BUYER_ROWS.map((r) => {
    const body = [h("p", { class: "muted small" }, r.how)];
    (r.fields || []).forEach(([p, l, u, st]) => body.push(field(p, l, u, st)));
    if (r.county) { const [k, l, u, st] = r.county; counties.forEach((c) => body.push(field(`counties.${c}.${k}`, `${l} · ${c}`, u, st))); }
    const hasFields = (r.fields || []).length || r.county;
    // The number that matters most, shown on the row so you can scan without opening it.
    const fmtU = (v, u) => v == null ? "" : u === "%" ? `${v}%` : u === "$" ? fmtMoney(v) : `${fmtMoney(v)}${u.replace(/^\$/, "")}`;
    const hint = r.key === "timber" ? `${fmtMoney(get("timber.Young timber"))}–${fmtMoney(get("timber.Mature timber"))}/acre` : r.fields?.length ? fmtU(get(r.fields[0][0]), r.fields[0][2]) + (r.key === "splitter" ? " a lot" : r.key === "rv" || r.key === "mh" ? " a site" : r.key === "solar" ? " a year" : "")
      : r.county ? `${counties.length} counties` : "";
    return h("details", { class: "buyerrow" + (hasFields ? "" : " static"), open: hasFields ? null : true },
      h("summary", {}, h("span", { class: "bi", "aria-hidden": "true" }, r.icon), h("span", { class: "bn" }, r.name), hint ? h("span", { class: "bh" }, hint) : null, hasFields ? h("span", { class: "tdgo", "aria-hidden": "true" }, "›") : null),
      h("div", { class: "bb" }, ...body));
  });
  return h("div", { class: "card" },
    h("h3", {}, "What each buyer can pay"),
    h("p", { class: "muted small" }, "Every lead is valued for each kind of buyer below. The one who pays most sets your walk-away number. Tap a buyer to change how they're figured."),
    h("div", { class: "buyerrows" }, rows),
    h("button", { class: "btn primary", type: "button", onclick: async () => {
      err.textContent = ""; const out = JSON.parse(JSON.stringify(m));
      for (const [path, inp] of inputs) { if (inp.value === "") continue; const ks = path.split("."); let o = out; ks.slice(0, -1).forEach((k) => { o[k] = o[k] || {}; o = o[k]; }); o[ks[ks.length - 1]] = Number(inp.value); }
      try { await api("pricing/model", { method: "POST", body: out }); repriceAfter("Buyer settings saved."); } catch (x) { err.textContent = x.message; }
    } }, "Save buyer settings"), err);
}

const bandName = (lo, hi) => { lo = Number(lo) || 0; return hi == null || hi === "" ? `${fmtNum(lo)}+ acres` : lo === 0 ? `Under ${fmtNum(hi)} ${Number(hi) === 1 ? "acre" : "acres"}` : `${fmtNum(lo)}–${fmtNum(hi)} acres`; };
function rateLadder(list, county, state) {
  const rows = list.slice().sort((a, b) => (Number(a["Min Acres"]) || 0) - (Number(b["Min Acres"]) || 0)).map((r) => {
    const price = h("button", { class: "ratebtn", type: "button" }, h("b", {}, fmtMoney(r["Price per Acre"])), h("span", {}, "/acre"));
    const row = h("div", { class: "ladderrow" }, h("span", { class: "band" }, bandName(r["Min Acres"], r["Max Acres"])), price);
    price.onclick = () => {
      const inp = h("input", { type: "number", min: 1, step: 100, value: r["Price per Acre"], inputmode: "numeric" });
      let armed = false;
      const save = h("button", { class: "btn primary", type: "button", onclick: async () => { try { await api(`pricing/rates/${r.id}`, { method: "PATCH", body: { "Price per Acre": Number(inp.value) } }); repriceAfter("Price saved."); } catch (x) { toast(x.message); } } }, "Save");
      const del = h("button", { class: "link quiet", type: "button", onclick: async (e) => { if (!armed) { armed = true; e.currentTarget.textContent = "Tap again to delete"; return; } await api(`pricing/rates/${r.id}`, { method: "DELETE" }); repriceAfter("Size range deleted."); } }, "Delete");
      row.replaceChildren(h("span", { class: "band" }, bandName(r["Min Acres"], r["Max Acres"])), h("span", { class: "editprice" }, h("span", { class: "unitbox" }, h("i", {}, "$"), inp), save, del));
      inp.focus(); inp.select();
    };
    return row;
  });
  const f = { min: h("input", { type: "number", min: 0, placeholder: "0", inputmode: "numeric" }), max: h("input", { type: "number", min: 0, placeholder: "No limit", inputmode: "numeric" }), price: h("input", { type: "number", min: 0, placeholder: "8000", inputmode: "numeric" }) };
  const err = h("p", { class: "form-error" });
  const add = h("details", { class: "notesfold addrate" }, h("summary", {}, "+ Add a size range"),
    h("div", { class: "formgrid three" }, h("label", {}, h("span", {}, "From (acres)"), f.min), h("label", {}, h("span", {}, "To (acres)"), f.max), h("label", {}, h("span", {}, "$ per acre"), f.price)),
    h("button", { class: "btn primary", type: "button", onclick: async () => {
      err.textContent = "";
      try { await api("pricing/rates", { method: "POST", body: { County: county || "", State: state, "Min Acres": f.min.value, "Max Acres": f.max.value, "Price per Acre": f.price.value } }); repriceAfter("Size range added."); }
      catch (x) { err.textContent = x.message; }
    } }, "Add"), err);
  return [h("div", { class: "ladder" }, rows.length ? rows : h("p", { class: "muted" }, "No prices yet for this area.")), add];
}

async function pricingView(note) {
  mount(shell("", loading()));
  let data; try { data = await api("pricing"); } catch (e) { return mount(shell("Pricing", errorBox(e))); }
  const { rates, settings, model } = data;

  // 1. Your offer
  const pct = h("input", { type: "number", min: 0, max: 100, step: 1, value: settings.offerPct || "", placeholder: "50", inputmode: "numeric" });
  const fee = h("input", { type: "number", min: 0, step: 500, value: settings.fee || "", placeholder: "15000", inputmode: "numeric" });
  const feeMin = h("input", { type: "number", min: 0, step: 500, value: settings.feeMin ?? 1000, placeholder: "1000", inputmode: "numeric" });
  const receipt = h("div", { class: "receipt" });
  // A worked example that reads top to bottom: what the buyer pays, what you can count on, then your offers and what you'd make.
  const paint = () => {
    const r100 = (n) => Math.round(n / 100) * 100;
    const market = 200000, buyer = 180000, room = model?.roomForError ?? 10;
    const cushion = r100(buyer * room / 100), count = buyer - cushion;
    const aim = Number(fee.value) || 0, floor = Number(feeMin.value) || 0;
    const walk = r100(count - floor), open = Math.min(r100(market * (Number(pct.value) || 0) / 100), walk), aimAt = r100(count - aim);
    const row = (label, value, sub, cls) => h("div", { class: "rline" + (cls ? " " + cls : "") }, h("span", {}, label, sub ? h("small", { class: "rsub" }, sub) : null), h("b", {}, value));
    receipt.replaceChildren(
      h("p", { class: "muted small" }, "Example: 40 acres worth $200,000, where the best buyer would pay $180,000."),
      row("Best buyer pays", fmtMoney(buyer)),
      row(`Cushion for surprises (${room}%)`, "−" + fmtMoney(cushion)),
      row("What you can count on", fmtMoney(count), null, "strong"),
      h("div", { class: "rgap" }),
      row(`You open at (${Number(pct.value) || 0}% of market value)`, fmtMoney(open), `You'd make ${fmtMoney(count - open)}`),
      aim > floor && aimAt > open ? row("Offer up to this and you keep your full fee", fmtMoney(aimAt), `You'd make ${fmtMoney(aim)}`) : null,
      row("Walk away above", fmtMoney(walk), `You'd make ${fmtMoney(floor)}, your smallest fee`, "strong"));
  };
  [pct, fee, feeMin].forEach((i) => (i.oninput = paint)); paint();
  const saveErr = h("p", { class: "form-error" });
  const unit = (inp, pre, post) => h("span", { class: "unitbox" }, pre ? h("i", {}, pre) : null, inp, post ? h("i", {}, post) : null);
  const offerCard = h("div", { class: "card" }, h("h3", {}, "Your offer"),
    h("label", { class: "unitfield" }, h("span", {}, "Open at"), unit(pct, null, "% of market value")),
    h("div", { class: "formgrid" },
      h("label", { class: "unitfield" }, h("span", {}, "Fee you aim for"), unit(fee, "$")),
      h("label", { class: "unitfield" }, h("span", {}, "Smallest fee worth doing"), unit(feeMin, "$"))),
    h("p", { class: "muted small" }, "Always aim for the biggest fee you can get: opening offers leave room for it. A deal is still worth doing down to your smallest fee, so the walk-away number keeps at least that much for you when the buyer's numbers are tight."),
    receipt,
    h("button", { class: "btn primary", type: "button", onclick: async () => {
      saveErr.textContent = "";
      try { await api("pricing/settings", { method: "POST", body: { offerPct: Number(pct.value) || 0, fee: Number(fee.value) || 0, feeMin: feeMin.value === "" ? null : Number(feeMin.value) } }); repriceAfter("Offer saved."); }
      catch (x) { saveErr.textContent = x.message; }
    } }, "Save"), saveErr);

  // 2. Price per acre, one area at a time
  const areaKey = (r) => `${r.County || ""}|${r.State || ""}`;
  const areas = [...new Set(rates.map(areaKey))].sort((a, b) => Number(!a.split("|")[0]) - Number(!b.split("|")[0]) || a.localeCompare(b));
  if (!pricingCounty || !areas.includes(pricingCounty)) pricingCounty = areas[0] || null;
  const areaName = (k) => { const [c, st] = k.split("|"); return c ? `${c}, ${st}` : `Rest of ${st || "the state"}`; };
  const ladderBox = h("div");
  const chips = h("div", { class: "chiprow areas", role: "tablist" });
  const newArea = { County: h("input", { placeholder: "Wake" }), State: h("input", { placeholder: "NC", maxlength: 2 }) };
  const drawArea = () => {
    chips.replaceChildren(...areas.map((k) => h("button", { type: "button", role: "tab", class: "chip" + (k === pricingCounty ? " on" : ""), onclick: () => { pricingCounty = k; drawArea(); } }, areaName(k))),
      h("button", { type: "button", class: "chip add" + (pricingCounty === "+" ? " on" : ""), onclick: () => { pricingCounty = "+"; drawArea(); } }, "+ County"));
    if (pricingCounty === "+") {
      ladderBox.replaceChildren(h("div", { class: "formgrid" }, h("label", {}, h("span", {}, "County (blank for the rest of the state)"), newArea.County), h("label", {}, h("span", {}, "State"), newArea.State)),
        h("button", { class: "btn", type: "button", onclick: () => { const k = `${newArea.County.value.trim().replace(/\s+county$/i, "")}|${newArea.State.value.trim().toUpperCase()}`; if (!k.split("|")[1]) return toast("Add the state."); if (!areas.includes(k)) areas.push(k); pricingCounty = k; drawArea(); } }, "Next"));
      return;
    }
    if (!pricingCounty) { ladderBox.replaceChildren(h("p", { class: "muted" }, "No prices yet. Tap + County to add the first one.")); return; }
    const [c, st] = pricingCounty.split("|");
    ladderBox.replaceChildren(...rateLadder(rates.filter((r) => areaKey(r) === pricingCounty), c, st));
  };
  drawArea();
  const rateCard = h("div", { class: "card" }, h("h3", {}, "Price per acre"),
    h("p", { class: "muted small" }, "What land actually sells for, by county and size. Bigger tracts sell for less per acre. Tap a price to change it."),
    chips, ladderBox);

  mount(shell("",
    backLink() || h("a", { class: "back", href: "#/more" }, "‹ More"),
    h("div", { class: "pagehead" }, h("h1", {}, "Pricing")),
    h("p", { class: "muted" }, "Every lead gets a market value, an opening offer and a walk-away number from these settings. Callers never see prices."),
    note || null,
    offerCard, rateCard,
    model ? buyerMathCard(model) : null,
    h("p", { class: "muted small mid" }, "Every change here reprices your open leads right away. New leads use these settings automatically. Leads you priced yourself are never changed.")));
}

// ---------- County scans: this week's hand pulls as a to-do list
function linkify(text) {
  return String(text).split(/(https?:\/\/[^\s)>,]+)/g).map((part, i) => i % 2 ? h("a", { href: part, target: "_blank", rel: "noopener" }, part.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")) : part);
}
// The weekly scan writes numbered tasks ("1. Title" then "1) step" lines, under headings like "DO FIRST:").
function parsePulls(text) {
  const tasks = []; let group = "";
  for (const raw of String(text || "").split(/\n/)) {
    const line = raw.trim(); if (!line) continue;
    const t = line.match(/^(\d+)\.\s+(.*)$/);
    const st = line.match(/^(\d+)\)\s+(.*)$/);
    if (t) {
      let title = t[2], body = "";
      const cut = title.match(/^(.*?)(?::\s+|\s+\(([^)]*)\)\s*$)(.*)$/);
      if (cut) { title = cut[1]; body = cut[3] || ""; }
      title = title.replace(/\s*\((Partial|Needs manual pull)[^)]*\)/gi, "").trim();
      const dot = title.indexOf(". ");
      if (dot > 0) { body = (title.slice(dot + 2) + " " + body).trim(); title = title.slice(0, dot); }
      tasks.push({ title, group, steps: [], body: body.trim() });
    } else if (st && tasks.length) tasks[tasks.length - 1].steps.push(st[2]);
    else if (/:$/.test(line) && line.length < 60) group = line.replace(/:$/, "");
    else if (tasks.length) tasks[tasks.length - 1].body += (tasks[tasks.length - 1].body ? " " : "") + line;
    else group = group || "";
  }
  return tasks;
}
function doneKey(scanId) { return `ld-pulls-${scanId}`; }
function readDone(scanId) { try { return JSON.parse(localStorage.getItem(doneKey(scanId)) || "[]"); } catch { return []; } }
function saveDone(scanId, arr) { try { localStorage.setItem(doneKey(scanId), JSON.stringify(arr)); } catch { /* private mode */ } }
// ---------- State records scan (NC statewide parcel map)
function stateScanCard() {
  const box = h("div", { class: "card" }, h("p", { class: "muted" }, "Loading…"));
  api("statescan").then((cfg) => {
    const acres = h("input", { type: "number", min: 2, max: 1000, value: cfg.minAcres, inputmode: "numeric" });
    const per = h("input", { type: "number", min: 0, max: 1000, value: cfg.perCounty, inputmode: "numeric" });
    const out = h("div", { class: "scanout" });
    const save = async () => { const r = await api("statescan", { method: "POST", body: { minAcres: Number(acres.value), perCounty: Number(per.value) } }); acres.value = r.minAcres; per.value = r.perCounty; toast("Saved."); };
    // Each request saves up to 20 (the 10-second limit); keep going until the county has nothing new.
    const run = (county) => async (e) => {
      const b = e.currentTarget; const label = b.textContent;
      if (b.dataset.busy) { b.dataset.stop = "1"; b.textContent = "Stopping…"; return; }
      b.dataset.busy = "1"; delete b.dataset.stop;
      const line = h("p", { class: "small" }, `${county}: searching…`); out.prepend(line);
      let added = 0, total = null;
      try {
        while (!b.dataset.stop) {
          b.textContent = `${county}: added ${added}${total != null ? ` of ${total}` : ""} · tap to stop`;
          const r = await api("statescan", { method: "POST", body: { county, batch: 20 } });
          const x = r.results[0];
          if (x.error) { line.textContent = `${county}: ${x.error} Added ${added} before that.`; break; }
          if (total == null) total = x.eligible;
          added += x.created;
          line.textContent = `${county}: ${fmtNum(x.vacant)} vacant tracts of ${r.minAcres}+ acres. Added ${fmtNum(added)} of ${fmtNum(total)} with out-of-state or heir owners.`;
          if (!x.created || x.eligible <= x.created) break;
        }
        if (b.dataset.stop) line.textContent += " Stopped: tap again to add the rest.";
        if (added) toast(`Added ${added} ${county} leads. Land facts fill in on their own over the next hours.`);
      } catch (err) { line.textContent = `${county}: ${err.message} Added ${added} before that.`; line.className = "form-error"; }
      delete b.dataset.busy; delete b.dataset.stop; b.textContent = label;
    };
    box.replaceChildren(
      h("p", {}, "Every morning the app searches official county tax records (North Carolina's statewide parcel map, and the Pasco and Polk property appraiser rolls) for vacant land whose owner mails from another state or is listed as heirs or an estate. New ones are added as leads, priced, and looked up on the maps automatically."),
      h("div", { class: "row2" },
        h("label", { class: "field" }, h("span", {}, "Smallest tract (ac)"), acres),
        h("label", { class: "field" }, h("span", {}, "New leads per county a day"), per)),
      h("button", { class: "btn", type: "button", onclick: save }, "Save"),
      h("p", { class: "muted small" }, "That's how many the morning run adds for each county, biggest first (0 pauses it). Tap a county to add all of its matches now. It skips leads you already have."),
      h("div", { class: "row2" }, cfg.counties.map((c) => h("button", { class: "btn", type: "button", onclick: run(c) }, c))),
      out);
  }).catch((e) => box.replaceChildren(errorBox(e)));
  return box;
}


// "What the scan found", one card per county: new leads, where they came from, what each source did, and the scan's notes.
const SCAN_AREAS = [["Harnett", "NC"], ["Johnston", "NC"], ["Franklin", "NC"], ["Pasco", "FL"], ["Polk", "FL"]];
const countyOf = (text) => SCAN_AREAS.filter(([c]) => new RegExp(`\\b${c}\\b`, "i").test(String(text || ""))).map(([c]) => c);
function scanByCounty(scan, parcels, src, tasks) {
  const since = scan.fields["Run Date"] || "";
  const sentences = String(scan.fields.Summary || "").split(/(?<=[.!?])\s+(?=[A-Z0-9])/).filter(Boolean);
  const isRecords = (f) => /nconemap|swfwmd/i.test(String(f["Source URL"] || ""));
  return h("div", { class: "countycards" }, SCAN_AREAS.map(([c, st]) => {
    const mine = parcels.filter((r) => String(r.fields.County || "").toLowerCase() === c.toLowerCase() && String(r.fields["Date Found"] || "") >= since);
    const fromRecords = mine.filter((r) => isRecords(r.fields)).length, fromNotices = mine.length - fromRecords;
    const top = mine.slice().sort((a, b) => (Number(b.fields.Acres) || 0) - (Number(a.fields.Acres) || 0)).slice(0, 3);
    const notes = sentences.filter((x) => countyOf(x).includes(c));
    const srcs = src.filter((x) => countyOf(x.fields.County).includes(c));
    const pulls = tasks.filter((t) => countyOf(t.title + " " + t.steps.join(" ")).includes(c)).length;
    const badge = (r) => r === "Pulled automatically" ? ["green", "Done"] : r === "Handled by the app" ? ["green", "App"] : /manual/i.test(r || "") ? ["gold", "By hand"] : r === "Partial" ? ["gold", "Partly"] : ["grey", r === "Not due this week" ? "Not due" : (r || "—")];
    return h("details", { class: "card countycard", open: mine.length || notes.length ? true : null },
      h("summary", {}, h("span", { class: "cc-title" }, h("b", {}, `${c}, ${st}`),
          h("span", { class: "cc-count" + (mine.length ? " has" : "") }, mine.length ? `${fmtNum(mine.length)} new ${mine.length === 1 ? "lead" : "leads"}` : "No new leads")),
        pulls ? h("span", { class: "badge gold", title: "Records to pull by hand for this county: see the checklist below" }, `${pulls} by hand`) : null,
        h("span", { class: "tdgo", "aria-hidden": "true" }, "›")),
      mine.length ? h("p", { class: "small" }, [fromRecords && `${fmtNum(fromRecords)} from county tax records (out-of-state or heir owners)`, fromNotices && `${fmtNum(fromNotices)} from notices and lists`].filter(Boolean).join(" · ") + ".") : null,
      top.length ? h("div", { class: "cc-top" }, top.map((r) => h("a", { class: "cc-lead", href: `#/lead/${r.id}` },
        h("span", {}, r.fields["Parcel Label"] || r.fields["APN / Parcel ID"] || "Lead"), h("b", {}, r.fields.Acres ? `${fmtNum(r.fields.Acres, r.fields.Acres < 10 ? 1 : 0)} ac` : "")))) : null,
      mine.length > 3 ? h("a", { class: "small", href: `#/leads?q=${encodeURIComponent(c)}` }, `See all ${fmtNum(mine.length)} ›`) : null,
      notes.length ? h("ul", { class: "cc-notes small" }, notes.map((x) => h("li", {}, x))) : null,
      srcs.length ? h("div", { class: "cc-srcs" }, srcs.map((x) => { const [cls, label] = badge(x.fields["Last Scan Result"]); return h("div", { class: "cc-src" }, h("span", {}, x.fields["Source Name"]), h("span", { class: `badge ${cls}` }, label)); })) : null);
  }));
}

async function sourcesView() {
  mount(shell("", loading()));
  let src, log, parcels; try { [src, log, parcels] = await Promise.all([api("sources").then((d) => d.records), api("scanlog").then((d) => d.records), loadParcels().catch(() => [])]); }
  catch (e) { return mount(shell("Find leads", errorBox(e))); }
  const scan = log[0];
  const back = backLink() || h("a", { class: "back", href: "#/leads" }, "‹ Leads");
  // Everything about getting leads in one place: the county records scan, adding your own, then the notice scan's results.
  const intro = [
    h("div", { class: "pagehead" }, h("h1", {}, "Find leads")),
    h("h2", { class: "section" }, "From county tax records"),
    stateScanCard(),
    h("div", { class: "row2" }, h("a", { class: "btn", href: "#/import" }, "⇪ Upload a list"), h("a", { class: "btn", href: "#/new" }, "+ Add one lead")),
    h("h2", { class: "section" }, "Notice scan (Mon & Thu)")];
  if (!scan) return mount(shell("", back, ...intro, h("div", { class: "card empty" }, "No scans yet. The notice scan runs Monday and Thursday mornings.")));
  const F = scan.fields;
  const tasks = parsePulls(F["Manual Pulls To Do"]);
  let done = new Set(readDone(scan.id));
  const weekDone = !!F["Manual Pulls Done"];
  const finish = h("div");
  const drawFinish = () => {
    finish.replaceChildren();
    if (weekDone) { finish.append(h("div", { class: "card done" }, h("div", { class: "big" }, "✓"), h("p", {}, "This week's hand pulls are done."))); return; }
    if (tasks.length && done.size >= tasks.length) finish.append(h("button", { class: "btn primary wide big", type: "button", onclick: async (e) => {
      e.currentTarget.disabled = true; await api(`scanlog/${scan.id}`, { method: "PATCH", body: { done: true } }); toast("Week marked done."); sourcesView();
    } }, "All done: mark this week finished"));
  };
  const taskCard = (t, i) => {
    const box = h("input", { type: "checkbox", checked: done.has(i) || weekDone ? true : null, onchange: (e) => {
      e.target.checked ? done.add(i) : done.delete(i); saveDone(scan.id, [...done]);
      card.classList.toggle("ticked", e.target.checked); drawFinish();
    } });
    const urgent = /first|time/i.test(t.group);
    const card = h("div", { class: "card task" + (done.has(i) || weekDone ? " ticked" : "") },
      h("div", { class: "taskhead" }, h("label", { class: "tick" }, box, h("b", {}, t.title)), urgent ? h("span", { class: "badge gold" }, "Do first") : /optional/i.test(t.group) ? h("span", { class: "badge grey" }, "Optional") : null),
      countyOf(t.title + " " + t.steps.join(" ")).length ? h("div", { class: "taskcounties" }, countyOf(t.title + " " + t.steps.join(" ")).map((c) => h("span", { class: "badge grey" }, c))) : null,
      t.steps.length ? h("ol", { class: "tsteps" }, t.steps.map((x) => h("li", {}, linkify(x)))) : null,
      t.body ? h("p", { class: "small" }, linkify(t.body)) : null);
    return card;
  };
  drawFinish();
  const when = F["Run Date"] ? new Date(F["Run Date"] + "T12:00").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }) : "";
  const order = { "Needs manual pull": 0, Partial: 1 };
  src.sort((a, b) => (order[a.fields["Last Scan Result"]] ?? 5) - (order[b.fields["Last Scan Result"]] ?? 5));
  mount(shell("",
    back,
    ...intro,
    h("p", { class: "muted" }, `Scan from ${when}. ${F["New Leads Added"] ?? 0} new ${F["New Leads Added"] === 1 ? "lead" : "leads"} added for you.`),
    h("h3", { class: "subsection" }, "What it found, by county"),
    scanByCounty(scan, parcels, src, tasks),
    h("h2", { class: "section" }, tasks.length ? `To pull by hand (${tasks.length})` : "Nothing to pull by hand"),
    h("p", { class: "muted small" }, tasks.length ? "Some county sites block automatic searches. Follow the steps, then send the screenshots or files to Claude in your Community Land Trust project." : ""),
    h("div", { class: "tasks" }, tasks.map(taskCard)),
    finish,
    h("h2", { class: "section" }, "More"),
    h("div", { class: "folds" },
      h("details", { class: "fold" }, h("summary", {}, h("b", {}, "Past scans"), h("span", {}, `${log.length}`)),
        h("div", { class: "foldbody" }, log.map((l) => h("details", { class: "notesfold" },
          h("summary", {}, `${l.fields.Run || l.fields["Run Date"]} · ${l.fields["New Leads Added"] ?? 0} new · ${l.fields["Manual Pulls Done"] ? "done" : "not done"}`),
          l.fields.Summary ? h("p", { class: "small" }, l.fields.Summary) : null)))),
      h("details", { class: "fold" }, h("summary", {}, h("b", {}, "Sources we check"), h("span", {}, `${src.length}`)),
        h("div", { class: "foldbody" }, src.map((x) => { const f = x.fields; return h("div", { class: "srcrow" },
          h("div", {}, h("b", {}, f["Source Name"]), h("div", { class: "muted small" }, [f.County && `${f.County}, ${f.State || ""}`, f["Scan Cadence"], f["Last Scanned"] && `last ${f["Last Scanned"]}`].filter(Boolean).join(" · "))),
          f["Last Scan Result"] ? h("span", { class: `badge ${f["Last Scan Result"] === "Pulled automatically" ? "green" : /manual/i.test(f["Last Scan Result"]) ? "gold" : "grey"}` }, f["Last Scan Result"] === "Needs manual pull" ? "By hand" : f["Last Scan Result"] === "Pulled automatically" ? "Automatic" : f["Last Scan Result"]) : null); }))))));
}

function codeCard(name, code) {
  return h("div", { class: "note" },
    h("b", {}, `Access code for ${name}:`),
    h("p", { class: "bigcode" }, code),
    h("p", {}, "Send them these two things privately (not in a group chat):"),
    h("ol", {}, h("li", {}, location.origin), h("li", {}, `Code: ${code}`)),
    h("p", { class: "small" }, "This is the only time the code is shown. Copy it now. If it's lost, tap New code on their row."),
    h("button", { class: "btn", type: "button", onclick: () => navigator.clipboard?.writeText(`${location.origin}\nYour access code: ${code}`).then(() => toast("Copied.")) }, "Copy link and code"));
}
function addPersonCard() {
  const name = h("input", { type: "text", placeholder: "A person, or a team like All callers" });
  const role = h("select", {}, h("option", { value: "caller" }, "Caller"), h("option", { value: "manager" }, "Manager"));
  const shared = h("input", { type: "checkbox" });
  const own = h("input", { type: "text", placeholder: "Leave blank for a code like bear-river-42", autocomplete: "off", autocapitalize: "none" });
  const err = h("p", { class: "form-error" });
  return h("form", { class: "card", onsubmit: async (e) => {
    e.preventDefault(); err.textContent = "";
    try {
      const r = await api("users", { method: "POST", body: { name: name.value, role: role.value, shared: shared.checked, code: own.value || undefined } });
      name.value = own.value = ""; shared.checked = false;
      await usersView(codeCard(r.name, r.code));
    } catch (x) { err.textContent = x.message; }
  } }, h("h3", {}, "Add a login"),
    h("p", { class: "muted small" }, "Makes an access code right away. No email needed."),
    h("div", { class: "formgrid" },
      h("label", {}, h("span", {}, "Name"), name),
      h("label", {}, h("span", {}, "Role"), role),
      h("label", { class: "wide" }, h("span", {}, "Choose the code yourself (optional, 10+ letters or numbers)"), own),
      h("label", { class: "check wide" }, shared, h("span", {}, "Shared code: several people use it. Each one types their first name when they log in."))),
    h("button", { class: "btn primary", type: "submit" }, "Create access code"), err);
}
function setCodeForm(u) {
  const own = h("input", { type: "text", placeholder: "New code (10+ letters or numbers)", autocomplete: "off", autocapitalize: "none" });
  const err = h("span", { class: "form-error small" });
  return h("details", { class: "setcode" }, h("summary", {}, "Set code"),
    own, h("button", { class: "btn small", type: "button", onclick: async () => {
      err.textContent = "";
      try { const r = await api(`users/${u.id}/code`, { method: "POST", body: { code: own.value } }); await usersView(codeCard(r.name, r.code)); }
      catch (x) { err.textContent = x.message; }
    } }, "Save"), err);
}

// ---------- Team logins: one card per login, actions one tap away
async function usersView(topNote) {
  mount(shell("", loading()));
  let data; try { data = await api("users"); } catch (e) { return mount(shell("Team logins", errorBox(e))); }
  const twoTap = (label, confirm, run, cls = "btn") => { let armed = false; const b = h("button", { class: cls, type: "button", onclick: async () => {
    if (!armed) { armed = true; b.textContent = confirm; return; }
    b.disabled = true; try { await run(); } catch (x) { toast(x.message, "bad"); b.disabled = false; }
  } }, label); return b; };
  const addBox = h("div", { class: topNote || data.users.length ? "hidden" : "" }, addPersonCard());
  const when = (u) => !u.active ? "Turned off" : u.lastLogin ? `Last in ${new Date(u.lastLogin).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : "Hasn't logged in yet";
  const card = (u) => {
    const roleSeg = h("div", { class: "seg small" }, ["caller", "manager"].map((r) => h("button", { type: "button", class: u.role === r ? "on" : "", onclick: async () => {
      if (u.role === r) return;
      try { await api(`users/${u.id}/role`, { method: "POST", body: { role: r } }); toast(`${u.name} is now a ${r}.`); usersView(); } catch (x) { toast(x.message, "bad"); }
    } }, r === "caller" ? "Caller" : "Manager")));
    return h("details", { class: "card login" + (u.active ? "" : " off") },
      h("summary", {},
        h("div", { class: "lc1" }, h("b", {}, u.name, u.id === data.me ? " (you)" : ""), h("span", { class: `badge ${u.role === "manager" ? "blue" : "plain"}` }, u.role === "manager" ? "Manager" : "Caller")),
        h("div", { class: "lc3" }, [u.shared ? "Shared code" : "", when(u)].filter(Boolean).join(" · "))),
      h("div", { class: "loginactions" },
        h("label", {}, h("span", {}, "Role"), roleSeg),
        h("div", { class: "row2" },
          twoTap("New code", "Tap again", async () => { const r = await api(`users/${u.id}/code`, { method: "POST" }); await usersView(codeCard(r.name, r.code)); }),
          u.active ? twoTap("Turn off", "Tap again", async () => { await api(`users/${u.id}/active`, { method: "POST", body: { active: false } }); toast(`${u.name} can't log in now.`); usersView(); })
                   : h("button", { class: "btn", type: "button", onclick: async () => { try { await api(`users/${u.id}/active`, { method: "POST", body: { active: true } }); usersView(); } catch (x) { toast(x.message, "bad"); } } }, "Turn on")),
        setCodeForm(u),
        h("p", { class: "muted small" }, "A new code stops the old one right away and logs out anyone using it.")));
  };
  mount(shell("",
    h("a", { class: "back", href: "#/more" }, "‹ More"),
    h("div", { class: "pagehead" }, h("h1", {}, "Team logins"), h("button", { class: "btn primary round", type: "button", onclick: () => addBox.classList.toggle("hidden") }, "+ Add")),
    topNote || null,
    addBox,
    data.users.length ? null : h("p", { class: "note" }, "You're in with the setup code. Add a manager login, log in with it, then delete SETUP_CODE in Netlify."),
    h("div", { class: "leadlist" }, data.users.map(card))));
}

// ---------- router

// Remember where you came from, so pages reached from somewhere else can offer "‹ Back".
const NAV = { prev: null, cur: location.hash };
window.addEventListener("hashchange", () => { NAV.prev = NAV.cur; NAV.cur = location.hash; });
const ROUTE_NAMES = { today: "Today", more: "More", findleads: "Find leads", sources: "Find leads", owners: "All owners", buyers: "Buyers", pricing: "Pricing", numbers: "Numbers", lead: "Lead", map: "Map", outreach: "Mail & texts", queue: "Calls", import: "Upload" };
function backLink() {
  const prev = NAV.prev || "";
  const name = ROUTE_NAMES[prev.replace(/^#\//, "").split(/[/?]/)[0]];
  if (!name || prev.split("?")[0] === location.hash.split("?")[0]) return null;
  return h("a", { class: "back", href: prev, onclick: (e) => { e.preventDefault(); history.back(); } }, `‹ ${name}`);
}
async function route() {
  if (!S.user) return loginScreen();
  const [path, id] = location.hash.replace(/^#\//, "").split("?")[0].split("/");
  const manager = S.role === "manager";
  if (S.missing.includes("AIRTABLE_TOKEN") || S.missing.includes("AIRTABLE_BASE_ID")) return mount(shell("Setup", setupScreen()));
  switch (path) {
    case "queue": return queueView();
    case "scripts": return scriptsView();
    case "account": return accountView();
    case "today": case "dashboard": return manager ? todayView() : queueView();
    case "numbers": return manager ? dashboardView() : queueView();
    case "pricing": return manager ? pricingView() : queueView();
    case "findleads": return manager ? sourcesView() : queueView();
    case "map": return manager && id ? mapView(id) : queueView();
    case "fieldwork": return !manager ? queueView() : id === "new" ? fwNewView() : id ? fwLeadView(id) : fieldworkView();
    case "more": return manager ? moreView() : queueView();
    case "leads": return manager ? leadsView() : queueView();
    case "lead": return manager && id ? leadView(id) : queueView();
    case "new": return manager ? newLeadView() : queueView();
    case "import": return manager ? importView() : queueView();
    case "skiptrace": location.hash = "#/leads?f=check"; return;
    case "owner": return manager && id ? ownerView(id) : queueView();
    case "outreach": return manager ? outreachView() : queueView();
    case "hot": location.hash = "#/leads?f=interested"; return;
    case "buyer": return manager && id ? buyerView(id) : queueView();
    case "owners": return manager ? ownersView() : queueView();
    case "buyers": return manager ? buyersView() : queueView();
    case "sources": return manager ? sourcesView() : queueView();
    case "users": return manager ? usersView() : queueView();
    default: location.hash = manager ? "#/today" : "#/queue";
  }
}
window.addEventListener("hashchange", () => route());

async function boot() {
  const me = await api("me").catch(() => null);
  if (me) { S.user = me.user; S.role = me.role; S.company = me.company; S.callback = me.callback; S.missing = me.missing || []; }
  document.title = `${S.company} · Land Desk`;
  route();
}
boot();
