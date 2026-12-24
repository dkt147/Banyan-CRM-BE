/*
 * CSV reading and column mapping for the member import script (25 Dec, item 4).
 * A copy of the Member Import screen's logic (Banyan-CRM-Admin src/imports/csv.js and MemberImport.jsx),
 * so a file imported here gives the same rows as the screen. Keep the two in step.
 */

/** Auto-detects , ; or tab from the header line; quoted fields; blank lines dropped. -> { headers, rows } */
export function parseCsv(text) {
  const src = String(text || "").replace(/^\uFEFF/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] || "";
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let inQ = false;
  for (const ch of firstLine) {
    if (ch === '"') inQ = !inQ;
    else if (!inQ && ch in counts) counts[ch] += 1;
  }
  const [best, bestCount] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  const sep = bestCount ? best : ",";
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  const clean = rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
  const [headers = [], ...data] = clean;
  return { headers, rows: data };
}

/** 14/03/2026, 14-03-2026, 2026-03-14 or 14 Mar 2026 -> "2026-03-14". Day first (Hong Kong). */
export function parseDate(value) {
  const v = String(value || "").trim();
  if (!v) return { ok: true, value: "" };
  let y, m, d;
  let x = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  if (x) [, y, m, d] = x;
  else if ((x = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(v))) [, d, m, y] = x;
  else if ((x = /^(\d{1,2})[\s-]([A-Za-z]{3,9})[\s-,]+(\d{4})$/.exec(v))) {
    const idx = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(x[2].slice(0, 3).toLowerCase());
    if (idx < 0) return { ok: false, value: v };
    [d, m, y] = [x[1], String(idx + 1), x[3]];
  } else return { ok: false, value: v };
  if (String(y).length === 2) y = `20${y}`;
  const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (dt.getUTCMonth() !== Number(m) - 1 || dt.getUTCDate() !== Number(d)) return { ok: false, value: v };
  return { ok: true, value: dt.toISOString().slice(0, 10) };
}

export const IMPORT_FIELDS = [
  ["firstName", ["first name", "firstname", "first", "given name"]],
  ["lastName", ["last name", "lastname", "surname", "family name"]],
  ["name", ["name", "full name", "member", "member name", "contact"]],
  ["email", ["email", "e-mail", "email address", "mail"]],
  ["phone", ["phone", "mobile", "phone number", "tel", "telephone", "whatsapp"]],
  ["company", ["company", "company name", "organisation", "organization", "business"]],
  ["plan", ["plan", "membership", "plan name", "product", "membership plan"]],
  ["startDate", ["start date", "start", "from", "joined", "start of contract"]],
  ["endDate", ["end date", "end", "to", "until", "expiry", "end of contract"]],
  ["price", ["price", "monthly price", "fee", "monthly fee", "rate", "amount"]],
  ["seats", ["seats", "desks", "people", "pax"]],
  ["meetingRoomHours", ["meeting room hours", "meeting room credit", "meetng room credit", "meeting room credits", "credits", "hours"]],
  ["dayPassDays", ["day pass days left", "days left", "day pass balance", "balance", "days remaining"]],
  ["notes", ["notes", "note", "comments", "remarks"]],
];
const norm = (h) => String(h || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The screen's automatic column match: field -> column index. */
export function autoMap(headers) {
  const map = {};
  for (const [key, aliases] of IMPORT_FIELDS) {
    const i = headers.findIndex((h) => aliases.includes(norm(h)));
    if (i >= 0) map[key] = i;
  }
  return map;
}

/** Rows as the screen sends them, with the problems the screen holds back. -> { map, rows: [{ row, problems, data }] } */
export function mapImportRows(headers, dataRows) {
  const map = autoMap(headers);
  const get = (r, k) => (map[k] !== undefined ? r[map[k]] || "" : "");
  const rows = dataRows.map((r, i) => {
    const problems = [];
    let firstName = get(r, "firstName"), lastName = get(r, "lastName");
    if (!firstName && get(r, "name")) {
      const parts = get(r, "name").split(/\s+/);
      firstName = parts.shift() || ""; lastName = lastName || parts.join(" ");
    }
    const start = parseDate(get(r, "startDate")), end = parseDate(get(r, "endDate"));
    const price = get(r, "price").replace(/[^0-9.]/g, "");
    const seats = get(r, "seats");
    const hours = get(r, "meetingRoomHours").trim();
    const days = get(r, "dayPassDays").trim();
    if (!firstName) problems.push("No name");
    if (days && !/^[0-9]+([.]5)?$/.test(days)) problems.push("Day pass days left isn't a number (whole or .5)");
    if (hours && !/^\d+(\.5)?$/.test(hours)) problems.push("Meeting room hours isn't a number (whole or .5)");
    if (!get(r, "email") && !get(r, "phone")) problems.push("No email or phone");
    if (!start.ok) problems.push("Start date not understood");
    if (!end.ok) problems.push("End date not understood");
    if (seats && !/^\d+$/.test(seats)) problems.push("Seats isn't a whole number");
    return {
      row: i + 2, problems,
      data: {
        firstName, lastName, email: get(r, "email").toLowerCase(), phone: get(r, "phone"), company: get(r, "company"),
        plan: get(r, "plan"), startDate: start.ok ? start.value : "", endDate: end.ok ? end.value : "",
        price: price ? Number(price) : undefined, seats: seats && /^\d+$/.test(seats) ? Number(seats) : undefined,
        dayPassDays: days && /^[0-9]+([.]5)?$/.test(days) ? Number(days) : undefined,
        meetingRoomHours: hours && /^\d+(\.5)?$/.test(hours) ? Number(hours) : undefined, notes: get(r, "notes"),
      },
    };
  });
  return { map, rows };
}
