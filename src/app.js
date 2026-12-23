import {
  login, logout, getUser, handleAuthCallback, acceptInvite,
  requestPasswordRecovery, updateUser, refreshSession,
} from "@netlify/identity";
import { RULES, TRACKS, VOICEMAIL, DISCOVERY, OBJECTIONS, trackKey, fill } from "./scripts.js";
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
function mount(...nodes) { const a = $app(); a.replaceChildren(...nodes); window.scrollTo(0, 0); }

// ---------- state
const S = { user: null, role: null, company: "[Company]", callback: "[callback number]", missing: [], setupAvailable: false };

// ---------- API
async function api(path, opts = {}) {
  const res = await fetch(`/api/${path}`, {
    method: opts.method || "GET",
    headers: opts.body ? { "Content-Type": "application/json" } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { await refreshSession().catch(() => null); }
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
function nav() {
  const items = S.role === "manager"
    ? [["#/dashboard", "Dashboard"], ["#/queue", "Dial Queue"], ["#/hot", "Hot Leads"], ["#/leads", "Leads"],
       ["#/owners", "Owners"], ["#/outreach", "Mail & Texts"], ["#/buyers", "Buyers"], ["#/sources", "Lead Sources"], ["#/scripts", "Scripts"], ["#/users", "Users"]]
    : [["#/queue", "Dial Queue"], ["#/scripts", "Scripts & rules"]];
  const here = location.hash.split("?")[0] || "#/";
  return h("nav", { class: "nav" }, items.map(([href, label]) =>
    h("a", { href, class: here.startsWith(href) ? "active" : "" }, label)));
}
function shell(title, ...content) {
  return h("div", { class: "shell" },
    h("header", { class: "top" },
      h("div", { class: "brand" }, h("span", { class: "leaf" }, "❦"), " ", S.company),
      h("div", { class: "clock", id: "clock" }, clockText()),
      h("div", { class: "who" }, h("a", { href: "#/account", class: "acct" }, S.user?.email || ""), " ",
        h("button", { class: "link", onclick: async () => { await logout().catch(() => null); location.hash = "#/"; location.reload(); } }, "Log out"))),
    nav(),
    h("main", { class: "main" }, h("h1", {}, title), ...content));
}
setInterval(() => { const c = document.getElementById("clock"); if (c) c.textContent = clockText(); }, 30000);

// ---------- auth screens
function loginScreen(msg) {
  const email = h("input", { type: "email", placeholder: "Email", autocomplete: "username", required: true });
  const pass = h("input", { type: "password", placeholder: "Password", autocomplete: "current-password", required: true });
  const err = h("div", { class: "form-error" }, msg || "");
  const form = h("form", {
    class: "card auth", onsubmit: async (e) => {
      e.preventDefault(); err.textContent = "";
      try { await login(email.value.trim(), pass.value); await boot(); }
      catch (x) { err.textContent = x?.message?.includes("Identity") ? "Logins aren't switched on yet. The owner needs to enable Identity in Netlify." : "Email or password is incorrect."; }
    },
  },
    h("h1", {}, S.company),
    h("p", { class: "muted" }, "Land acquisition team login"),
    email, pass, h("button", { class: "btn primary", type: "submit" }, "Log in"), err,
    h("button", {
      class: "link", type: "button", onclick: async () => {
        if (!email.value) { err.textContent = "Type your email first, then tap Forgot password."; return; }
        try { await requestPasswordRecovery(email.value.trim()); err.textContent = "Check your email for a reset link."; }
        catch (x) { err.textContent = x?.status === 429 ? "Too many requests. Wait 15 minutes and check your inbox." : "Couldn't send the reset email."; }
      },
    }, "Forgot password?"),
    h("p", { class: "muted small" }, "Access is invite-only. Ask the manager for an account."),
    S.setupAvailable ? h("button", { class: "link", type: "button", onclick: managerSetupScreen }, "First-time setup (manager)") : null,
    inviteBox());
  mount(h("div", { class: "center" }, form));
}
// Some email apps drop the "#..." part of links. This lets people paste the link instead.
const TOKEN_RE = /(invite_token|recovery_token|confirmation_token)=([A-Za-z0-9_\-.]+)/;
function moveTokenToHash(text) {
  const m = String(text || "").match(TOKEN_RE);
  if (!m) return false;
  history.replaceState(null, "", `/#${m[1]}=${m[2]}`);
  return true;
}
function inviteBox() {
  const link = h("input", { type: "url", placeholder: "Paste the link from your invite or reset email" });
  const msg = h("div", { class: "form-error" });
  return h("details", { class: "invitebox" },
    h("summary", {}, "Have an invite or reset email? Tap here"),
    h("p", { class: "small muted" }, "In the email, press and hold the button, choose Copy Link, then paste it below."),
    link,
    h("button", { class: "btn", type: "button", onclick: () => {
      if (!moveTokenToHash(link.value)) { msg.textContent = "That doesn't look like the link from the email. Copy the link from the button in the email and try again."; return; }
      boot();
    } }, "Continue"),
    msg);
}
function setPasswordScreen(title, onSet) {
  const p1 = h("input", { type: "password", placeholder: "New password (8+ characters)", autocomplete: "new-password" });
  const p2 = h("input", { type: "password", placeholder: "Repeat password", autocomplete: "new-password" });
  const err = h("div", { class: "form-error" });
  mount(h("div", { class: "center" }, h("form", {
    class: "card auth", onsubmit: async (e) => {
      e.preventDefault();
      if (p1.value.length < 8) return (err.textContent = "Use at least 8 characters.");
      if (p1.value !== p2.value) return (err.textContent = "Passwords don't match.");
      try { await onSet(p1.value); history.replaceState(null, "", "/"); await boot(); }
      catch (x) { err.textContent = x?.message || "That link may have expired. Ask the manager for a new one."; }
    },
  }, h("h1", {}, title), p1, p2, h("button", { class: "btn primary", type: "submit" }, "Save password"), err)));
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

// One-time manager setup with the SETUP_CODE from Netlify (no email needed).
function managerSetupScreen() {
  const code = h("input", { type: "password", placeholder: "Setup code from Netlify", autocomplete: "off" });
  const p1 = h("input", { type: "password", placeholder: "Choose a password (10+ characters)", autocomplete: "new-password" });
  const p2 = h("input", { type: "password", placeholder: "Repeat password", autocomplete: "new-password" });
  const err = h("div", { class: "form-error" });
  mount(h("div", { class: "center" }, h("form", {
    class: "card auth", onsubmit: async (e) => {
      e.preventDefault(); err.textContent = "";
      if (p1.value.length < 10) return (err.textContent = "Use at least 10 characters.");
      if (p1.value !== p2.value) return (err.textContent = "Passwords don't match.");
      try {
        const r = await api("setup", { method: "POST", body: { code: code.value, password: p1.value } });
        await login(r.email, p1.value);
        toast("Manager account ready. Now remove SETUP_CODE in Netlify.");
        await boot();
      } catch (x) { err.textContent = x.message; }
    },
  }, h("h1", {}, "Manager setup"),
    h("p", { class: "muted" }, "Type the setup code you saved in Netlify and choose your password. This creates the manager account for the manager email set in Netlify."),
    code, p1, p2, h("button", { class: "btn primary", type: "submit" }, "Create my account"), err,
    h("button", { class: "link", type: "button", onclick: () => loginScreen() }, "Back to login"))));
}

function accountView() {
  const p1 = h("input", { type: "password", placeholder: "New password (10+ characters)", autocomplete: "new-password" });
  const p2 = h("input", { type: "password", placeholder: "Repeat new password", autocomplete: "new-password" });
  const err = h("div", { class: "form-error" });
  mount(shell("My account", h("form", { class: "card", onsubmit: async (e) => {
    e.preventDefault(); err.textContent = "";
    if (p1.value.length < 10) return (err.textContent = "Use at least 10 characters.");
    if (p1.value !== p2.value) return (err.textContent = "Passwords don't match.");
    try { await updateUser({ password: p1.value }); p1.value = p2.value = ""; toast("Password changed."); }
    catch (x) { err.textContent = x?.message || "Could not change the password. Log out and back in, then try again."; }
  } }, h("h3", {}, "Change your password"), h("p", { class: "muted small" }, S.user?.email || ""), p1, p2, h("button", { class: "btn primary", type: "submit" }, "Save new password"), err)));
}

// ---------- CALLER: Dial Queue
let queueCache = [];
async function queueView() {
  mount(shell("Dial Queue", loading()));
  let data;
  try { data = await api("queue"); } catch (e) { return mount(shell("Dial Queue", errorBox(e))); }
  queueCache = data.records;
  if (!queueCache.length) {
    const hr = etHour();
    const why = hr < 8 || hr >= 20
      ? `Calling hours are 8:00am to 8:00pm Eastern (the owner's time). It's ${clockText()}. The queue opens at 8:00am Eastern.`
      : "No leads are ready right now. New leads appear when the manager releases them or when a callback comes due.";
    return mount(shell("Dial Queue", h("div", { class: "card empty" }, h("h2", {}, "Nothing to call"), h("p", {}, why),
      h("button", { class: "btn", onclick: queueView }, "Refresh"))));
  }
  renderLead(0);
}
function renderLead(i) {
  const r = queueCache[i]; if (!r) return queueView();
  const f = r.fields;
  const k = trackKey(f["Script Track"]); const T = TRACKS[k];
  const ctx = { company: S.company, callback: S.callback, county: f["County"], acres: f["Acres"], owner: first(f["Owner Name (lookup)"]) };
  const phone = first(f["Owner Phone"]);
  const outcome = { v: "" };
  const next = h("input", { type: "date", class: "date" });
  const notes = h("textarea", { rows: 3, placeholder: "What did they say? Heir names, best time to call, anything about the land." });
  const err = h("div", { class: "form-error" });
  const outs = [
    ["No answer / voicemail", "No answer"], ["Call back later", "Call back"], ["Interested - send to manager", "Interested ★"],
    ["Not interested", "Not interested"], ["Wrong number", "Wrong number"], ["Asked not to be called", "Do not call"],
  ];
  const btns = outs.map(([val, label]) => h("button", {
    type: "button", class: `out ${val.startsWith("Asked") ? "stop" : val.startsWith("Interested") ? "go" : ""}`,
    onclick: (e) => { outcome.v = val; btns.forEach((b) => b.classList.remove("on")); e.currentTarget.classList.add("on"); },
  }, label));
  const submit = async (e) => {
    e.preventDefault(); err.textContent = "";
    if (!outcome.v) return (err.textContent = "Pick what happened on the call.");
    if (outcome.v === "Call back later" && !next.value) return (err.textContent = "Set the callback date the owner gave you.");
    e.submitter && (e.submitter.disabled = true);
    try {
      await api(`call/${r.id}`, { method: "POST", body: { outcome: outcome.v, nextDate: next.value || undefined, notes: notes.value } });
      toast(outcome.v === "Asked not to be called" ? "Removed from calling for good." : "Call logged.");
      queueCache.splice(i, 1);
      queueCache.length ? renderLead(Math.min(i, queueCache.length - 1)) : queueView();
    } catch (x) { err.textContent = x.message; e.submitter && (e.submitter.disabled = false); }
  };
  mount(shell("Dial Queue",
    h("p", { class: "muted" }, `${queueCache.length} lead${queueCache.length === 1 ? "" : "s"} ready · lead ${i + 1} of ${queueCache.length}`),
    h("div", { class: "card lead" },
      h("div", { class: "badge track-" + k }, `Script ${k}: ${T.name}`),
      h("h2", {}, first(f["Owner Name (lookup)"]) || "Owner"),
      h("p", { class: "summary" }, f["Caller Summary"] || ""),
      phone ? h("a", { class: "btn call", href: `tel:${String(phone).replace(/[^\d+]/g, "")}` }, `📞 Call ${phone}`) : h("p", { class: "form-error" }, "No phone on file"),
      h("div", { class: "meta" },
        h("span", {}, `Attempts: ${f["Call Attempts"] || 0}`),
        f["Last Call Outcome"] ? h("span", {}, `Last: ${f["Last Call Outcome"]} (${f["Last Call Date"] || ""})`) : null),
      f["Caller Notes"] ? h("details", { open: true }, h("summary", {}, "Notes from earlier calls"), h("pre", { class: "notes" }, f["Caller Notes"])) : null),
    h("div", { class: "card script" },
      h("h3", {}, "Say this"),
      h("p", { class: "opener" }, fill(T.opener, ctx)),
      h("ul", {}, T.notes.map((n) => h("li", {}, fill(n, ctx)))),
      h("details", {}, h("summary", {}, "Voicemail"), h("p", {}, fill(VOICEMAIL, ctx))),
      h("details", {}, h("summary", {}, "Discovery questions"), h("ol", {}, DISCOVERY.map((d) => h("li", {}, d)))),
      h("details", {}, h("summary", {}, "If they ask…"), h("dl", {}, OBJECTIONS.map(([qq, a]) => [h("dt", {}, qq), h("dd", {}, fill(a, ctx))])))),
    h("form", { class: "card log", onsubmit: submit },
      h("h3", {}, "Log this call"),
      h("div", { class: "outs" }, btns),
      h("label", {}, "Next call date ", h("span", { class: "muted small" }, "(blank = 2 business days for no answer)"), next),
      notes,
      h("div", { class: "row" },
        h("button", { class: "btn primary", type: "submit" }, "Save & next lead"),
        queueCache.length > 1 ? h("button", { class: "btn", type: "button", onclick: () => renderLead((i + 1) % queueCache.length) }, "Skip for now") : null),
      err),
    h("div", { class: "card" }, h("h3", {}, "Queue"),
      h("ol", { class: "qlist" }, queueCache.map((q, j) => h("li", { class: j === i ? "here" : "" },
        h("button", { class: "link", onclick: () => renderLead(j) }, `${first(q.fields["Owner Name (lookup)"]) || "Owner"} · ${q.fields["Caller Summary"] || ""}`)))))));
}

function scriptsView() {
  const ctx = { company: S.company, callback: S.callback };
  mount(shell("Scripts & rules",
    h("div", { class: "card" }, h("h2", {}, "Rules (every call)"), h("ol", {}, RULES.map((r) => h("li", {}, r)))),
    Object.entries(TRACKS).map(([k, t]) => h("div", { class: "card" },
      h("div", { class: "badge track-" + k }, `Script ${k}`), h("h2", {}, t.name),
      h("p", { class: "opener" }, fill(t.opener, ctx)), h("ul", {}, t.notes.map((n) => h("li", {}, fill(n, ctx)))))),
    h("div", { class: "card" }, h("h2", {}, "Voicemail"), h("p", {}, fill(VOICEMAIL, ctx))),
    h("div", { class: "card" }, h("h2", {}, "Discovery questions"), h("ol", {}, DISCOVERY.map((d) => h("li", {}, d)))),
    h("div", { class: "card" }, h("h2", {}, "Common questions"), h("dl", {}, OBJECTIONS.map(([qq, a]) => [h("dt", {}, qq), h("dd", {}, fill(a, ctx))])))));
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
  mount(shell("Dashboard", loading()));
  let recs; try { recs = await loadParcels(true); } catch (e) { return mount(shell("Dashboard", errorBox(e))); }
  const county = h("select", {}, h("option", { value: "" }, "All counties"), [...new Set(recs.map((r) => r.fields.County).filter(Boolean))].sort().map((c) => h("option", { value: c }, c)));
  const status = h("select", {}, h("option", { value: "" }, "All stages"), [...new Set(recs.map((r) => r.fields.Status).filter(Boolean))].map((c) => h("option", { value: c }, c)));
  const body = h("div");
  const draw = () => {
    const R = recs.filter((r) => (!county.value || r.fields.County === county.value) && (!status.value || r.fields.Status === status.value));
    const F = (r) => r.fields;
    const tiles = [
      ["Total leads", R.length],
      ["Ready to call now", R.filter((r) => F(r)["Dial Status"] === "READY").length],
      ["Hot leads", R.filter((r) => F(r)["Last Call Outcome"] === "Interested - send to manager").length],
      ["CLT candidates (70+)", R.filter((r) => Number(F(r)["CLT Score (0-100)"]) >= 70).length],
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
  mount(shell("Dashboard", h("div", { class: "filters" }, county, status, h("button", { class: "btn", onclick: dashboardView }, "Refresh")), body));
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

async function leadsView() {
  mount(shell("Leads", loading()));
  let recs; try { recs = await loadParcels(true); } catch (e) { return mount(shell("Leads", errorBox(e))); }
  const search = h("input", { type: "search", placeholder: "Search label, county, owner, APN…" });
  const status = h("select", {}, h("option", { value: "" }, "All stages"), [...new Set(recs.map((r) => r.fields.Status).filter(Boolean))].map((c) => h("option", { value: c }, c)));
  const out = h("div");
  const draw = () => {
    const s = search.value.toLowerCase();
    out.replaceChildren(leadTable(recs.filter((r) => {
      const f = r.fields;
      const hay = [f["Parcel Label"], f.County, f.State, f["APN / Parcel ID"], first(f["Owner Name (lookup)"])].join(" ").toLowerCase();
      return (!s || hay.includes(s)) && (!status.value || f.Status === status.value);
    })));
  };
  search.oninput = status.onchange = draw; draw();
  mount(shell("Leads", h("div", { class: "filters" }, search, status, h("a", { class: "btn primary", href: "#/new" }, "+ New lead"), h("a", { class: "btn", href: "#/import" }, "⇪ Upload list"), h("a", { class: "btn", href: "#/skiptrace" }, "🔎 Skip trace")), out));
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
  ["Developer fit", [["Zoning", "text"], ["Utilities Nearby", "check"], ["Road Frontage (ft)", "number"], ["Flood Zone", "check"], ["Subdividable", "check"], ["Buildable / Perc OK", "check"], ["Terrain", "select"]]],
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

async function leadView(id) {
  mount(shell("Lead", loading()));
  let data; try { data = await api(`parcels/${id}`); } catch (e) { return mount(shell("Lead", errorBox(e))); }
  const f = data.record.fields; const owner = data.owners[0];
  const all = GROUPS.flatMap(([, fs]) => fs);
  const err = h("div", { class: "form-error" });
  const form = h("form", {
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = "";
      try { await api(`parcels/${id}`, { method: "PATCH", body: readForm(form, all) }); parcelsCache = null; toast("Saved."); leadView(id); }
      catch (x) { err.textContent = x.message; }
    },
  },
    GROUPS.map(([title, fs]) => h("fieldset", { class: "card" }, h("legend", {}, title),
      fs.map(([name, type]) => h("label", { class: type === "multi" || type === "textarea" ? "wide" : "" }, h("span", {}, name), input(name, type, f[name]))))),
    h("div", { class: "sticky" }, h("button", { class: "btn primary", type: "submit" }, "Save changes"), err));
  const quick = ["Researching", "Ready to contact", "Negotiating", "Under contract", "Assigned to buyer", "Acquired for CLT", "Dead / pass"].map((s) =>
    h("button", { class: "btn small" + (f.Status === s ? " on" : ""), onclick: async () => { await api(`parcels/${id}`, { method: "PATCH", body: { Status: s } }); parcelsCache = null; toast(`Status: ${s}`); leadView(id); } }, s));
  mount(shell(f["Parcel Label"] || "Lead",
    h("div", { class: "card scores" },
      h("div", {}, h("b", {}, "Dial status: "), h("span", { class: "pill " + pillClass(f["Dial Status"]) }, f["Dial Status"] || "")),
      h("div", {}, h("b", {}, "Priority: "), f["Call Priority"] ?? "-", " · ", h("b", {}, "CLT score: "), f["CLT Score (0-100)"] ?? "-", " · ",
        h("b", {}, "Discount: "), f["Discount % vs Market"] != null ? f["Discount % vs Market"] + "%" : "-", " · ", h("b", {}, "Offer $/acre: "), fmtMoney(f["Offer Price per Acre"])),
      h("div", {}, h("b", {}, "Script: "), f["Script Track"] || "-"),
      h("div", { class: "row wrap" }, quick)),
    owner ? ownerCard(owner, () => leadView(id), id) : h("div", { class: "card warn" }, "No owner linked. Add one from the Owners page or when creating a lead."),
    form));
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
async function outreachView() {
  mount(shell("Mail & Texts", loading()));
  let mail, texts, replies;
  try { [mail, texts, replies] = await Promise.all([api("mail/status"), api("texts/queue"), api("texts/replies").catch(() => ({ items: [] }))]); }
  catch (e) { return mount(shell("Mail & Texts", errorBox(e))); }

  // Mail
  const mailOut = h("div");
  const mailCard = !mail.configured
    ? h("div", { class: "card warn" }, h("h2", {}, "Mail: connect Lob"),
        h("ol", {},
          h("li", {}, "Make an account at lob.com. Start with the TEST key (it begins with test_): nothing is printed or charged."),
          h("li", {}, "In Netlify → Environment variables, add LOB_API_KEY (tick Contains secret values)."),
          h("li", {}, "Add MAIL_FROM_ADDRESS, your return address, written like: 123 Main St, Tampa, FL 33601"),
          h("li", {}, "Optional: MAIL_MONTHLY_PIECES (default 100) and MAIL_AUTOSEND=on to send every morning automatically."),
          h("li", {}, "Redeploy, then come back here.")))
    : h("div", { class: "card" }, h("h2", {}, "Mail"),
        mail.testMode ? h("p", { class: "note" }, "TEST MODE: Lob is using a test key. Pieces show up in your Lob dashboard but are not printed or mailed.") : null,
        h("p", {}, `Sequence: letter → postcard 3 weeks later → postcard 3½ weeks after that. Stops when the owner is contacted, opts out, or the lead moves on.`),
        h("p", {}, h("b", {}, `${mail.due} owners`), ` have a piece due now. This month: ${mail.used} of ${mail.limit} pieces.`),
        h("p", { class: "muted small" }, mail.autosend ? "Automatic sending is ON (every morning about 9am Eastern)." : "Automatic sending is OFF. Use the button, or set MAIL_AUTOSEND=on in Netlify."),
        mail.due ? h("button", { class: "btn primary", type: "button", onclick: async (e) => {
          e.currentTarget.disabled = true; mailOut.textContent = "Sending…";
          let sent = 0, failed = [];
          for (let i = 0; i < 20; i++) {
            try { const r = await api("mail/run", { method: "POST" }); sent += r.sent.length; failed.push(...r.failed); mailOut.textContent = `Sent ${sent}…`; if (!r.sent.length || !r.remaining) break; }
            catch (x) { failed.push({ owner: "", error: x.message }); break; }
          }
          mailOut.replaceChildren(h("p", {}, `Sent ${sent} pieces.`), failed.length ? h("ul", {}, failed.map((f) => h("li", { class: "form-error" }, `${f.owner ? f.owner + ": " : ""}${f.error}`))) : null);
        } }, "Send due mail now") : null, mailOut);

  // Texts
  const textCard = !texts.enabled
    ? h("div", { class: "card warn" }, h("h2", {}, "Texts: switched off"),
        h("p", {}, "Texting stays off until you turn it on. Before you do:"),
        h("ol", {},
          h("li", {}, "Get your attorney's OK for texting offers to buy land in NC and FL."),
          h("li", {}, "Make a Twilio account, buy a local number, create a Messaging Service and finish A2P 10DLC registration (needs your EIN)."),
          h("li", {}, "In Netlify add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN (secret), TWILIO_MESSAGING_SERVICE_SID, TEXT_SENDER_NAME (your first name)."),
          h("li", {}, "In Twilio, set the Messaging Service's incoming-message webhook to https://aboriginallandmanagement.netlify.app/hooks/sms"),
          h("li", {}, "Set TEXTING_ENABLED=true and redeploy.")))
    : h("div", { class: "card" }, h("h2", {}, `Texts ready to send: ${texts.items.length}`),
        h("p", { class: "muted small" }, "Only owners whose number you cleared for Do Not Call, who got a letter at least 5 days ago, and who haven't opted out or replied. Two texts at most, 7 days apart. Every text says who we are and how to stop."),
        !texts.configured ? h("p", { class: "form-error" }, "Twilio settings are missing in Netlify.") : null,
        !texts.hoursOK ? h("p", { class: "note" }, "Outside texting hours (11am to 8pm Eastern). Come back then.") : null,
        texts.items.map((it) => {
          const res = h("div");
          const btn = h("button", { class: "btn primary", type: "button", disabled: texts.hoursOK && texts.configured ? null : true, onclick: async () => {
            btn.disabled = true;
            try { await api(`texts/send/${it.ownerId}`, { method: "POST", body: { parcelId: it.parcelId } }); card.classList.add("sent"); res.textContent = "Sent ✓"; btn.remove(); }
            catch (x) { res.replaceChildren(h("span", { class: "form-error" }, x.message)); btn.disabled = false; }
          } }, it.n === 1 ? "Send text" : "Send follow-up");
          const card = h("div", { class: "textitem" },
            h("div", {}, h("b", {}, it.owner || "Owner"), ` · ${it.phone} · ${it.label || ""}`),
            h("p", { class: "bubble" }, it.body), h("div", { class: "row" }, btn, res));
          return card;
        }));

  const replyCard = h("div", { class: "card" }, h("h2", {}, `Replies: ${replies.items.length}`),
    replies.items.length ? null : h("p", { class: "muted" }, "No text replies yet. STOP replies are opted out automatically and don't show here."),
    replies.items.map((r) => {
      const box = h("textarea", { rows: 2, placeholder: "Type your reply…" });
      const res = h("div");
      return h("div", { class: "textitem" },
        h("div", {}, h("b", {}, r.owner || "Owner"), ` · ${r.phone} · ${r.status || ""}`),
        h("p", { class: "bubble in" }, r.reply),
        box,
        h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true;
          try { await api(`texts/reply/${r.ownerId}`, { method: "POST", body: { text: box.value } }); res.textContent = "Sent ✓"; box.value = ""; }
          catch (x) { res.replaceChildren(h("span", { class: "form-error" }, x.message)); }
          b.disabled = false;
        } }, "Send reply"), res));
    }));

  mount(shell("Mail & Texts", mailCard, textCard, replyCard));
}

// ---------- Skip-trace agent (manager only)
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
    count("Clean - needs approval") ? h("a", { class: "btn primary", href: "#/owners" }, "Review and approve on Owners") : null));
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
function importView() {
  const file = h("input", { type: "file", accept: ".csv,.txt,text/csv" });
  const err = h("div", { class: "form-error" });
  const step2 = h("div");
  file.onchange = async () => {
    err.textContent = ""; step2.replaceChildren();
    const f = file.files[0]; if (!f) return;
    if (/\.(xlsx|xls|numbers)$/i.test(f.name)) { err.textContent = "That's a spreadsheet file. Open it and save it as CSV first (File → Save As / Download → CSV), then pick the CSV."; return; }
    if (f.size > 8 * 1024 * 1024) { err.textContent = "That file is over 8 MB. Split it into smaller files."; return; }
    const { headers, rows } = parseCSV(await f.text());
    if (!headers.length || !rows.length) { err.textContent = "No rows found. Make sure the first row has column names."; return; }
    if (rows.length > 5000) { err.textContent = `That file has ${rows.length} rows. Upload at most 5,000 at a time.`; return; }
    step2.replaceChildren(mappingStep(f.name, headers, rows));
  };
  mount(shell("Upload a list of leads",
    h("div", { class: "card" },
      h("h3", {}, "1. Pick your file"),
      h("p", {}, "Use a CSV file from your skip-trace service or county list. The first row must be column names. From Excel or Google Sheets: File → Save As / Download → CSV."),
      h("p", { class: "note" }, "Every imported owner starts as DNC \"Not checked\", so nobody is called until you check and clear them on the Owners page. Rows already in your leads (same county and parcel ID) are skipped."),
      file, err),
    step2));
}
function mappingStep(fileName, headers, rows) {
  const mapping = autoMap(headers);
  const opts = TARGETS.map(([k, label]) => [k, label]);
  const selects = headers.map((hd, i) => {
    const sel = h("select", { onchange: (e) => { mapping[i] = e.target.value; summary(); } },
      opts.map(([k, label]) => h("option", { value: k, selected: mapping[i] === k ? true : null }, label)));
    return sel;
  });
  const status = h("select", {}, ["New lead", "Researching", "Ready to contact"].map((s) => h("option", { value: s }, s)));
  const phoneSource = h("select", {}, ["Paid skip trace", "Public record", "Owner provided"].map((s) => h("option", { value: s }, s)));
  const info = h("p", { class: "muted" });
  const err = h("div", { class: "form-error" });
  const prog = h("div");
  const go = h("button", { class: "btn primary", type: "button" }, "Import");
  function summary() {
    const has = (k) => mapping.includes(k);
    const missing = [];
    if (!has("county") && !has("apn") && !has("address")) missing.push("county, parcel ID or address");
    if (!has("owner") && !has("first") && !has("last")) missing.push("owner name");
    if (!has("phone")) missing.push("phone");
    info.textContent = `${rows.length} ${rows.length === 1 ? "row" : "rows"} in ${fileName}.` + (missing.length ? ` Not matched yet: ${missing.join(", ")}. Rows without a phone still import but can't be called.` : " Looks good.");
    go.textContent = `Import ${rows.length} ${rows.length === 1 ? "lead" : "leads"}`;
  }
  summary();
  go.onclick = async () => {
    err.textContent = "";
    if (!mapping.some((k) => ["county", "apn", "address"].includes(k))) { err.textContent = "Match at least one column to County, Parcel ID or Street address."; return; }
    go.disabled = true;
    const all = buildRows(rows, mapping);
    let created = 0, owners = 0; const skipped = [];
    const bar = h("div", { class: "bt" }, h("span", { class: "bf", style: "width:0%" }));
    const label = h("p", { class: "muted small" }, "Starting…");
    prog.replaceChildren(bar, label);
    for (let i = 0; i < all.length; i += 40) {
      try {
        const r = await api("import", { method: "POST", body: { rows: all.slice(i, i + 40), status: status.value, phoneSource: phoneSource.value, fileName } });
        created += r.created; owners += r.owners; skipped.push(...r.skipped);
      } catch (x) {
        err.textContent = `Stopped at row ${all[i].line}: ${x.message}. ${created} leads were added before this. Fix the problem and upload the rest.`;
        break;
      }
      const done = Math.min(i + 40, all.length);
      bar.firstChild.style.width = `${(done / all.length) * 100}%`;
      label.textContent = `${done} of ${all.length} rows processed…`;
    }
    parcelsCache = null;
    prog.replaceChildren(h("div", { class: "card" },
      h("h3", {}, `Added ${created} leads and ${owners} owners`),
      skipped.length ? [h("p", {}, `${skipped.length} rows were skipped:`),
        h("ul", {}, skipped.slice(0, 50).map((s) => h("li", {}, `Row ${s.line}: ${s.reason}`))),
        skipped.length > 50 ? h("p", { class: "muted small" }, `…and ${skipped.length - 50} more.`) : null] : null,
      h("p", { class: "note" }, "Next: go to Owners, check each new phone number against the Do Not Call lists, and set DNC Status to Clear. Then set the lead's stage to Ready to contact."),
      h("div", { class: "row wrap" }, h("a", { class: "btn primary", href: "#/owners" }, "Go to Owners"), h("a", { class: "btn", href: "#/leads" }, "See leads"))));
  };
  return h("div", {},
    h("div", { class: "card" },
      h("h3", {}, "2. Check the columns"),
      h("p", { class: "muted small" }, "We matched what we could. Change any that are wrong, or set them to Ignore."),
      h("div", { class: "tablewrap" }, h("table", { class: "maptable" },
        h("thead", {}, h("tr", {}, h("th", {}, "Your column"), h("th", {}, "Example"), h("th", {}, "Goes to"))),
        h("tbody", {}, headers.map((hd, i) => h("tr", {}, h("td", {}, hd), h("td", { class: "muted small" }, rows.find((r) => r[i])?.[i]?.slice(0, 40) || ""), h("td", {}, selects[i]))))))),
    h("div", { class: "card" },
      h("h3", {}, "3. Settings for these leads"),
      h("div", { class: "formgrid" },
        h("label", {}, h("span", {}, "Stage for new leads"), status),
        h("label", {}, h("span", {}, "Where the phone numbers came from"), phoneSource)),
      info, go, err, prog));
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

async function ownersView() {
  mount(shell("Owners", loading()));
  let recs; try { recs = (await api("owners")).records; } catch (e) { return mount(shell("Owners", errorBox(e))); }
  const search = h("input", { type: "search", placeholder: "Search owners…" });
  const list = h("div");
  const draw = () => {
    const s = search.value.toLowerCase();
    list.replaceChildren(...recs.filter((r) => !s || JSON.stringify(r.fields).toLowerCase().includes(s)).map((o) =>
      h("details", { class: "card" }, h("summary", {}, `${o.fields["Owner Name"] || "(no name)"} · DNC: ${o.fields["DNC Status"] || "Not checked"}${o.fields["Skip Trace Status"] ? " · " + o.fields["Skip Trace Status"] : ""}${o.fields["Opted Out"] ? " · OPTED OUT" : ""}${o.fields["No Mail"] ? " · NO MAIL" : ""}`),
        ownerCard(o, ownersView))));
  };
  search.oninput = draw; draw();
  mount(shell("Owners", approveBanner(ownersView), h("p", { class: "note" }, "Only DNC Status = Clear can be dialed. Opted-out owners are never called again."), h("div", { class: "filters" }, search), list));
}

async function buyersView() {
  mount(shell("Buyers & matches", loading()));
  let buyers, matches, parcels;
  try { [buyers, matches, parcels] = await Promise.all([api("buyers").then((d) => d.records), api("matches").then((d) => d.records), loadParcels()]); }
  catch (e) { return mount(shell("Buyers & matches", errorBox(e))); }
  const byType = {}; for (const b of buyers) (byType[b.fields["Buyer Type"] || "Other"] ||= []).push(b);
  const pSel = h("select", {}, h("option", { value: "" }, "Pick a parcel"), parcels.map((p) => h("option", { value: p.id }, p.fields["Parcel Label"] || p.id)));
  const bSel = h("select", {}, h("option", { value: "" }, "Pick a buyer"), buyers.map((b) => h("option", { value: b.id }, `${b.fields["Buyer Name"]} (${b.fields["Buyer Type"] || ""})`)));
  const err = h("div", { class: "form-error" });
  mount(shell("Buyers & matches",
    h("div", { class: "card" }, h("h3", {}, "Match a parcel to a buyer"), h("div", { class: "filters" }, pSel, bSel,
      h("button", { class: "btn primary", onclick: async () => { try { await api("matches", { method: "POST", body: { parcelId: pSel.value, buyerId: bSel.value } }); toast("Match created."); buyersView(); } catch (x) { err.textContent = x.message; } } }, "Create match")), err),
    h("div", { class: "card" }, h("h3", {}, "Matches"), matches.length ? h("div", { class: "tablewrap" }, h("table", {},
      h("thead", {}, h("tr", {}, ["Match", "Fit", "Status"].map((c) => h("th", {}, c)))),
      h("tbody", {}, matches.map((m) => h("tr", {}, h("td", {}, m.fields.Match || ""), h("td", {}, m.fields["Size/Price Fit"] || ""),
        h("td", {}, h("select", { onchange: async (e) => { await api(`matches/${m.id}`, { method: "PATCH", body: { "Match Status": e.target.value } }); toast("Updated."); } },
          ["Candidate", "Sent to buyer", "Interested", "Passed", "Assigned"].map((s) => h("option", { value: s, selected: m.fields["Match Status"] === s ? true : null }, s))))))))) : h("p", { class: "muted" }, "No matches yet.")),
    Object.entries(byType).map(([type, list]) => h("div", { class: "card" }, h("h3", {}, type),
      h("ul", {}, list.map((b) => h("li", {}, h("b", {}, b.fields["Buyer Name"]), ` · ${fmtNum(b.fields["Min Acres"])}-${b.fields["Max Acres"] ? fmtNum(b.fields["Max Acres"]) : "any"} acres`,
        b.fields["Max Price per Acre"] ? ` · max ${fmtMoney(b.fields["Max Price per Acre"])}/acre` : "", b.fields["Buy Box Notes"] ? h("div", { class: "muted small" }, b.fields["Buy Box Notes"]) : null)))))));
}

async function sourcesView() {
  mount(shell("Lead Sources", loading()));
  let src, log; try { [src, log] = await Promise.all([api("sources").then((d) => d.records), api("scanlog").then((d) => d.records)]); }
  catch (e) { return mount(shell("Lead Sources", errorBox(e))); }
  const order = { "Needs manual pull": 0, Partial: 1 };
  src.sort((a, b) => (order[a.fields["Last Scan Result"]] ?? 5) - (order[b.fields["Last Scan Result"]] ?? 5));
  mount(shell("Lead Sources",
    h("div", { class: "card" }, h("h3", {}, "Weekly scan log"), log.length ? log.map((l) => h("details", { class: "logrow" },
      h("summary", {}, `${l.fields.Run || l.fields["Run Date"]} · ${l.fields["New Leads Added"] ?? 0} new leads · ${l.fields["Sources Needing Manual Pull"] ?? 0} manual pulls`,
        h("label", { class: "inline", onclick: (e) => e.stopPropagation() }, h("input", { type: "checkbox", checked: !!l.fields["Manual Pulls Done"], onchange: async (e) => { await api(`scanlog/${l.id}`, { method: "PATCH", body: { done: e.target.checked } }); toast("Saved."); } }), " done")),
      l.fields.Summary ? h("p", {}, l.fields.Summary) : null,
      l.fields["Manual Pulls To Do"] ? h("pre", { class: "notes" }, l.fields["Manual Pulls To Do"]) : null)) : h("p", { class: "muted" }, "No scans yet. The weekly scan runs Monday mornings.")),
    src.map((s) => { const f = s.fields; return h("div", { class: "card src " + (f["Last Scan Result"] === "Needs manual pull" ? "warn" : "") },
      h("div", { class: "row space" }, h("h3", {}, f["Source Name"]), f["Last Scan Result"] ? h("span", { class: "pill " + (f["Last Scan Result"] === "Needs manual pull" ? "red" : f["Last Scan Result"] === "Pulled automatically" ? "green" : "grey") }, f["Last Scan Result"]) : null),
      h("p", { class: "muted small" }, `${f.County || ""}, ${f.State || ""} · ${f["Source Type"] || ""} · ${f["Scan Cadence"] || ""} · last scanned ${f["Last Scanned"] || "never"}`),
      f.URL ? h("a", { href: f.URL, target: "_blank", rel: "noopener" }, "Open source ↗") : null,
      f["Manual Pull Steps"] ? h("details", { open: true }, h("summary", {}, "What you need to do"), h("pre", { class: "notes" }, f["Manual Pull Steps"])) : null,
      f["Access Notes"] ? h("p", { class: "small" }, f["Access Notes"]) : null); })));
}

function addPersonCard() {
  const tempPw = () => { const a = new Uint32Array(3); crypto.getRandomValues(a); return "Land-" + Array.from(a, (n) => n.toString(36).slice(0, 4)).join("-"); };
  const email = h("input", { type: "email", placeholder: "Their email" });
  const role = h("select", {}, h("option", { value: "caller" }, "Caller"), h("option", { value: "manager" }, "Manager"));
  const pw = h("input", { type: "text", value: tempPw() });
  const out = h("div");
  return h("form", { class: "card", onsubmit: async (e) => {
    e.preventDefault(); out.replaceChildren();
    try {
      await api("users", { method: "POST", body: { email: email.value, password: pw.value, role: role.value } });
      out.replaceChildren(h("div", { class: "note" },
        h("b", {}, "Account created. Send them these three things privately:"),
        h("ol", {}, h("li", {}, location.origin), h("li", {}, `Email: ${email.value.trim()}`), h("li", {}, `Temporary password: ${pw.value}`)),
        h("p", { class: "small" }, "Ask them to change the password right away: tap their email at the top of the app → Change your password.")));
      email.value = ""; pw.value = tempPw();
      setTimeout(() => usersViewRefresh && usersViewRefresh(), 0);
    } catch (x) { out.replaceChildren(h("p", { class: "form-error" }, x.message)); }
  } }, h("h3", {}, "Add a person"),
    h("p", { class: "muted small" }, "Creates their login right away, with no invite email. You give them the temporary password."),
    h("div", { class: "formgrid" }, h("label", {}, h("span", {}, "Email"), email), h("label", {}, h("span", {}, "Role"), role), h("label", {}, h("span", {}, "Temporary password"), pw)),
    h("button", { class: "btn primary", type: "submit" }, "Create account"), out);
}
let usersViewRefresh = null;

async function usersView() {
  usersViewRefresh = null;
  mount(shell("Users", loading()));
  let users; try { users = (await api("users")).users; } catch (e) { return mount(shell("Users", errorBox(e))); }
  mount(shell("Users",
    addPersonCard(),
    h("p", { class: "note" }, "Role changes take effect the next time that person logs in. To remove someone, delete them in Netlify → Users and sign-in → People."),
    h("div", { class: "tablewrap" }, h("table", {}, h("thead", {}, h("tr", {}, ["Email", "Role", "Last login"].map((c) => h("th", {}, c)))),
      h("tbody", {}, users.map((u) => h("tr", {}, h("td", {}, u.email || ""),
        h("td", {}, h("select", { onchange: async (e) => { try { const r = await api(`users/${u.id}/role`, { method: "POST", body: { role: e.target.value } }); toast(r.note || "Role updated."); } catch (x) { toast(x.message, "bad"); } } },
          ["caller", "manager"].map((r) => h("option", { value: r, selected: (u.roles || []).includes(r) ? true : null }, r)))),
        h("td", {}, u.lastSignInAt ? new Date(u.lastSignInAt).toLocaleString() : u.confirmedAt ? "never" : "invite pending"))))))));
}

// ---------- router
async function route() {
  if (!S.user) return loginScreen();
  const [path, id] = location.hash.replace(/^#\//, "").split("/");
  const manager = S.role === "manager";
  if (S.missing.includes("AIRTABLE_TOKEN") || S.missing.includes("AIRTABLE_BASE_ID")) return mount(shell("Setup", setupScreen()));
  switch (path) {
    case "queue": return queueView();
    case "scripts": return scriptsView();
    case "account": return accountView();
    case "dashboard": return manager ? dashboardView() : queueView();
    case "leads": return manager ? leadsView() : queueView();
    case "lead": return manager && id ? leadView(id) : queueView();
    case "new": return manager ? newLeadView() : queueView();
    case "import": return manager ? importView() : queueView();
    case "skiptrace": return manager ? skipTraceView() : queueView();
    case "outreach": return manager ? outreachView() : queueView();
    case "hot": return manager ? hotView() : queueView();
    case "owners": return manager ? ownersView() : queueView();
    case "buyers": return manager ? buyersView() : queueView();
    case "sources": return manager ? sourcesView() : queueView();
    case "users": return manager ? usersView() : queueView();
    default: location.hash = manager ? "#/dashboard" : "#/queue";
  }
}
window.addEventListener("hashchange", () => route());

async function boot() {
  // Accept tokens that arrive as ?invite_token=... as well as #invite_token=...
  if (!location.hash && TOKEN_RE.test(location.search)) moveTokenToHash(location.search);
  try {
    const cb = await handleAuthCallback();
    if (cb?.type === "invite" && cb.token) return setPasswordScreen("Welcome! Choose your password", (pw) => acceptInvite(cb.token, pw).then(() => null));
    if (cb?.type === "recovery") return setPasswordScreen("Set a new password", (pw) => updateUser({ password: pw }));
  } catch (e) { return loginScreen(e?.message?.includes("Identity") ? "Logins aren't switched on yet." : "That link has expired. Ask for a new one."); }
  S.user = await getUser().catch(() => null);
  const me = await api("me").catch(() => null);
  if (me) { S.role = me.role; S.company = me.company; S.callback = me.callback; S.missing = me.missing || []; S.setupAvailable = !!me.setupAvailable; if (!me.user) S.user = null; }
  document.title = `${S.company} · Land Desk`;
  route();
}
boot();
