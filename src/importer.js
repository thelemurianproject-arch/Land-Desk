// Pure helpers for the "Upload list" page: CSV parsing, column matching, row building.

// RFC 4180 CSV parser. Handles quotes, escaped quotes, newlines in quotes, BOM.
// Detects comma, tab or semicolon from the header line.
export function parseCSV(text) {
  text = String(text || "").replace(/^﻿/, "");
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const counts = { ",": 0, "\t": 0, ";": 0 };
  let inQ = false;
  for (const ch of firstLine) { if (ch === '"') inQ = !inQ; else if (!inQ && ch in counts) counts[ch]++; }
  const delim = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][1] ? Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0] : ",";
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v.trim() !== "")) rows.push(row);
  if (!rows.length) return { headers: [], rows: [] };
  const headers = rows[0].map((h, i) => h.trim() || `Column ${i + 1}`);
  const body = rows.slice(1).map((r) => headers.map((_, i) => (r[i] ?? "").trim()));
  return { headers, rows: body };
}

// What a column can be matched to. key -> label shown in the dropdown.
export const TARGETS = [
  ["", "— Ignore this column —"],
  ["county", "Property: County"],
  ["state", "Property: State"],
  ["apn", "Property: APN / Parcel ID"],
  ["address", "Property: Street address"],
  ["pcity", "Property: City"],
  ["pzip", "Property: Zip"],
  ["acres", "Property: Acres"],
  ["value", "Property: Market value"],
  ["signals", "Property: Lead signal(s)"],
  ["url", "Property: Source link"],
  ["zoning", "Property: Zoning"],
  ["label", "Property: Label / name"],
  ["notes", "Property: Notes"],
  ["owner", "Owner: Full name"],
  ["first", "Owner: First name"],
  ["last", "Owner: Last name"],
  ["otype", "Owner: Type"],
  ["mail", "Owner: Mailing street"],
  ["mcity", "Owner: Mailing city"],
  ["mstate", "Owner: Mailing state"],
  ["mzip", "Owner: Mailing zip"],
  ["phone", "Owner: Phone"],
  ["phone2", "Owner: Phone 2"],
  ["phone3", "Owner: Phone 3"],
  ["email", "Owner: Email"],
];

const SYN = {
  county: ["county", "propertycounty", "situscounty", "countyname"],
  state: ["state", "propertystate", "situsstate", "st", "propstate"],
  apn: ["apn", "parcelid", "parcel", "parcelnumber", "parcelno", "pin", "folio", "folionumber", "accountnumber", "apnparcelid", "taxid"],
  address: ["propertyaddress", "situsaddress", "address", "siteaddress", "location", "propertystreet", "streetaddress", "locationaddress", "propaddress"],
  pcity: ["propertycity", "situscity", "city", "propcity"],
  pzip: ["propertyzip", "situszip", "zip", "zipcode", "propertyzipcode", "propzip"],
  acres: ["acres", "acreage", "lotacres", "lotsizeacres", "calcacres", "calculatedacres", "totalacres", "lotacreage", "deededacres"],
  value: ["marketvalue", "estmarketvalue", "justvalue", "assessedvalue", "totalvalue", "appraisedvalue", "value", "estimatedvalue", "totalassessedvalue", "landvalue", "estvalue"],
  signals: ["leadsignals", "leadsignal", "signals", "leadtype", "list", "listname", "tags", "motivation", "distress", "listtype"],
  url: ["url", "link", "sourceurl", "sourcelink"],
  zoning: ["zoning", "zone", "zoningcode"],
  label: ["parcellabel", "label", "propertyname"],
  notes: ["notes", "note", "comments"],
  owner: ["owner", "ownername", "owner1", "owner1name", "ownerfullname", "name", "fullname", "owner1fullname", "ownernames"],
  first: ["ownerfirstname", "firstname", "owner1firstname", "first", "fname"],
  last: ["ownerlastname", "lastname", "owner1lastname", "last", "lname"],
  otype: ["ownertype", "type", "entitytype"],
  mail: ["mailingaddress", "mailaddress", "ownermailingaddress", "mailingstreet", "owneraddress", "mailingaddress1"],
  mcity: ["mailingcity", "mailcity", "ownercity"],
  mstate: ["mailingstate", "mailstate", "ownerstate"],
  mzip: ["mailingzip", "mailzip", "ownerzip", "mailingzipcode"],
  phone: ["phone", "phone1", "phonenumber", "mobile", "cell", "wireless1", "phone1number", "bestphone", "ownerphone", "mobile1", "cellphone"],
  phone2: ["phone2", "landline1", "wireless2", "mobile2", "phone2number"],
  phone3: ["phone3", "landline2", "wireless3", "mobile3", "phone3number"],
  email: ["email", "email1", "emailaddress", "owneremail"],
};
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");

// Guess a target for each header. Each target is used once (first matching column wins).
export function autoMap(headers) {
  const used = new Set();
  return headers.map((h) => {
    const n = norm(h);
    for (const [key, list] of Object.entries(SYN)) {
      if (!used.has(key) && list.includes(n)) { used.add(key); return key; }
    }
    return "";
  });
}

const join = (...parts) => parts.map((p) => String(p || "").trim()).filter(Boolean).join(", ");

// Turn CSV rows + column mapping into {parcel, owner, line} objects for the server.
export function buildRows(rows, mapping) {
  return rows.map((r, i) => {
    const v = {};
    mapping.forEach((key, col) => { if (key && r[col] !== "" && v[key] == null) v[key] = r[col]; });
    const ownerName = v.owner || [v.first, v.last].filter(Boolean).join(" ");
    const cityZip = [v.pcity, v.pzip].filter(Boolean).join(" ");
    const mailTail = [v.mstate, v.mzip].filter(Boolean).join(" ");
    return {
      line: i + 2, // spreadsheet row number (header is row 1)
      parcel: {
        "Parcel Label": v.label || "",
        County: v.county || "",
        State: v.state || "",
        "APN / Parcel ID": v.apn || "",
        "Location / Address": join(v.address, cityZip),
        Acres: v.acres || "",
        "Est. Market Value": v.value || "",
        "Lead Signals": v.signals || "",
        "Source URL": v.url || "",
        Zoning: v.zoning || "",
        Notes: v.notes || "",
      },
      owner: {
        "Owner Name": ownerName,
        "Owner Type": v.otype || "",
        "Mailing Address": join(v.mail, v.mcity, mailTail),
        Phone: v.phone || "",
        Phone2: v.phone2 || "",
        Phone3: v.phone3 || "",
        Email: v.email || "",
      },
    };
  });
}
