/*
 * Person meeting room credits (3 Dec): holder on the ledger, contact credit routes, pool choice on
 * credit bookings, WordPress "company" never empty, timeline, refunds, overview, calendar week.
 * WordPress is faked (host wp.test): no real bookings, never the Library, nothing sent to the website.
 *   TEST_MONGODB_URI=mongodb://127.0.0.1:27017/banyan_r1203_test node --test tests/round-2026-12-03.test.js
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";

process.env.JWT_ACCESS_SECRET ||= "r1203-access";
process.env.JWT_REFRESH_SECRET ||= "r1203-refresh";
process.env.MONGODB_URI ||= process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:1/unused";
process.env.BANYAN_CRM_TOKEN = "r1203-wp-token";
process.env.BANYAN_WP_API_URL = "https://wp.test/wp-json/banyan/v1/";
process.env.BANYAN_BOOKING_SYNC_MINUTES = "0";
process.env.PUBLIC_ENQUIRY_WORKSPACE_ID = "";
process.env.PUBLIC_ENQUIRY_WORKSPACE_SLUG = "r1203-test";

const { defaultHolderType } = await import("../src/services/credits.service.js");

test("default pool: own hours if the person has an allowance or no company, otherwise the company", () => {
  assert.equal(defaultHolderType({ companyId: "c1", meetingRoomCreditHours: 0 }), "company");
  assert.equal(defaultHolderType({ companyId: "c1", meetingRoomCreditHours: 2 }), "contact");
  assert.equal(defaultHolderType({ companyId: null, meetingRoomCreditHours: 0 }), "contact");
  assert.equal(defaultHolderType({ meetingRoomCreditHours: 1.5 }), "contact");
});

/* ---------- fake WordPress ---------- */
const realFetch = globalThis.fetch;
const wp = { bookings: new Map(), creditRequests: [], reject: null };
const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
const hh = (n) => `${String(n).padStart(2, "0")}:00`;
function wpBooking(ref, b) {
  const start = Number(String(b.start).split(":")[0]);
  return {
    booking: {
      ref, status: "paid", channel: "admin", room_key: b.room, room_name: "Meeting Room", date: b.date,
      start_time: hh(start), end_time: hh(start + b.hours), hours: b.hours,
      start_iso: `${b.date}T${hh(start)}:00+08:00`, end_iso: `${b.date}T${hh(start + b.hours)}:00+08:00`,
      created_at: new Date().toISOString(),
    },
    customer: { first_name: b.first_name, last_name: b.last_name, email: b.email, phone: b.phone, notes: b.notes },
    payment: { method: "credits", amount: 0, currency: "HKD", mode: "test", status: "paid", credit_ref: b.credit_ref, paid_at: new Date().toISOString() },
  };
}
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url || String(input));
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  if (url.hostname !== "wp.test") throw new Error(`test blocked a call to ${url.hostname}`);
  const method = (init.method || "GET").toUpperCase();
  const body = init.body ? JSON.parse(init.body) : null;
  const p = url.pathname.replace("/wp-json/banyan/v1/", "");
  if (p === "bookings/credit" && method === "POST") {
    assert.notEqual(body.room, "library", "tests never book the Library");
    wp.creditRequests.push(body);
    if (wp.reject) return json(400, { message: wp.reject });
    const ref = `BNY-PC${String(wp.creditRequests.length).padStart(4, "0")}`;
    wp.bookings.set(ref, wpBooking(ref, body));
    return json(201, wp.bookings.get(ref));
  }
  const cancel = p.match(/^bookings\/(BNY-[A-Z0-9]+)\/cancel$/);
  if (cancel && method === "POST") {
    const row = wp.bookings.get(cancel[1]);
    if (!row) return json(404, { message: "Not found" });
    Object.assign(row.booking, { status: "cancelled", cancelled_by: body.by, cancelled_at: new Date().toISOString() });
    return json(200, { ref: cancel[1], status: "cancelled", refund: null });
  }
  if (p === "bookings" && method === "GET") return json(200, { bookings: [wp.bookings.get(url.searchParams.get("ref"))].filter(Boolean) });
  return json(404, { code: "rest_no_route", message: "No route" });
};

/* ---------- integration ---------- */
const TEST_URI = process.env.TEST_MONGODB_URI;
const skip = !TEST_URI ? "TEST_MONGODB_URI not set" : !/test/i.test(new URL(TEST_URI).pathname) ? "database name must contain 'test'" : false;
let mongoose, server, base, M = {}, tokens = {}, ids = {};

before(async () => {
  if (skip) return;
  process.env.MONGODB_URI = TEST_URI;
  mongoose = (await import("mongoose")).default;
  await mongoose.connect(TEST_URI);
  await mongoose.connection.dropDatabase();
  const { env } = await import("../src/config/env.js");
  assert.equal(new URL(env.BANYAN_WP_API_URL).hostname, "wp.test", "never the real website");
  const app = (await import("../src/app.js")).default;
  const { signAccessToken } = await import("../src/utils/tokens.js");
  for (const n of ["User", "Workspace", "Contact", "Company", "Booking", "CreditLedger", "Activity", "AuditLog", "Membership"])
    M[n] = (await import(`../src/models/${n}.js`))[n];
  for (const n of ["CreditLedger", "Booking"]) await M[n].createIndexes();
  const wsId = new mongoose.Types.ObjectId();
  const admin = await M.User.create({ workspaceId: wsId, name: "Felicia", email: "felicia@r1203.test", passwordHash: "x", role: "admin" });
  const op = await M.User.create({ workspaceId: wsId, name: "Op", email: "op@r1203.test", passwordHash: "x", role: "operator" });
  await M.Workspace.create({ _id: wsId, name: "Banyan", slug: "r1203-test", createdBy: admin._id });
  const company = await M.Company.create({ workspaceId: wsId, name: "TEST Acme", ownerId: admin._id, meetingRoomCreditHours: 4 });
  const mk = (firstName, lastName, extra = {}) =>
    M.Contact.create({ workspaceId: wsId, firstName, lastName, email: `${firstName.toLowerCase()}@r1203.test`, ownerId: admin._id, ...extra });
  const staffer = await mk("Ann", "Acme", { companyId: company._id }); // company pool only
  const person = await mk("Pia", "Person", { companyId: company._id }); // person-only membership, in a company
  const free = await mk("Fred", "Free"); // freelancer, no company
  Object.assign(ids, { wsId, admin: admin._id, company: company._id, staffer: staffer._id, person: person._id, free: free._id });
  tokens.admin = signAccessToken(admin);
  tokens.op = signAccessToken(op);
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});
after(async () => {
  if (skip) return;
  globalThis.fetch = realFetch;
  server?.close();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const api = async (path, { method = "GET", body, as = "admin" } = {}) => {
  const res = await realFetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${tokens[as]}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};
const day = (() => {
  const d = new Date(Date.now() + 14 * 86400000);
  while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
})();
const month = day.slice(0, 7);
const book = (body, as = "admin") =>
  api("/room-bookings/credit-booking", { method: "POST", as, body: { room: "small", date: day, start: "10:00", hours: 1, notes: "TEST person credits", ...body } });

test("person-only memberships give the person an allowance; credit bookings pick the right pool", { skip }, async () => {
  // Allowances come from "This person only" memberships (holder rule, 30 Nov).
  for (const [contactId, hours] of [[ids.person, 2], [ids.free, 3]]) {
    const m = await api("/memberships", { method: "POST", body: { contactId: String(contactId), meetingRoomHours: hours, status: "active" } });
    assert.equal(m.status, 201, JSON.stringify(m.json));
  }
  assert.equal((await M.Contact.findById(ids.person).lean()).meetingRoomCreditHours, 2);

  // Company member without own hours: company pool (as before).
  const a = await book({ contactId: String(ids.staffer) });
  assert.equal(a.status, 201, JSON.stringify(a.json));
  assert.deepEqual(a.json.data.holder, { type: "company", id: String(ids.company), name: "TEST Acme" });
  assert.equal(a.json.data.credits.holder.type, "company");
  assert.equal(a.json.data.credits.remaining, 3);
  assert.equal(wp.creditRequests.at(-1).company, "TEST Acme");

  // Person-only member in a company: own pool by default; WordPress still gets the company name.
  const p = await book({ contactId: String(ids.person), start: "11:00", room: "medium" }, "op");
  assert.equal(p.status, 201, JSON.stringify(p.json));
  assert.deepEqual(p.json.data.holder, { type: "contact", id: String(ids.person), name: "Pia Person" });
  assert.deepEqual([p.json.data.credits.allowance, p.json.data.credits.used, p.json.data.credits.remaining, p.json.data.credits.month], [2, 1, 1, month]);
  assert.equal(wp.creditRequests.at(-1).company, "TEST Acme");
  const row = await M.CreditLedger.findOne({ bookingRef: p.json.data.booking.ref }).lean();
  assert.deepEqual([row.holderType, row.companyId, String(row.contactId)], ["contact", null, String(ids.person)]);
  assert.equal((await api(`/companies/${ids.company}/credits?month=${month}`)).json.data.used, 1, "company pool untouched by the person's booking");

  // Staff can choose the company pool explicitly.
  const pc = await book({ contactId: String(ids.person), start: "13:00", holder: "company" });
  assert.equal(pc.status, 201, JSON.stringify(pc.json));
  assert.equal(pc.json.data.holder.type, "company");
  assert.equal(pc.json.data.credits.remaining, 2);

  // Freelancer: own pool; WordPress "company" is their full name (never empty).
  const f = await book({ contactId: String(ids.free), hours: 2 });
  assert.equal(f.status, 201, JSON.stringify(f.json));
  assert.equal(f.json.data.holder.type, "contact");
  assert.equal(f.json.data.credits.remaining, 1);
  assert.equal(wp.creditRequests.at(-1).company, "Fred Free");
  assert.ok(wp.creditRequests.every((r) => r.company), "company is never empty");

  // Not enough in the person's pool: 409 names the person and the pool.
  const short = await book({ contactId: String(ids.free), start: "14:00", hours: 2 });
  assert.equal(short.status, 409);
  assert.equal(short.json.code, "INSUFFICIENT_CREDITS");
  assert.match(short.json.message, /^Fred Free has 1 meeting room credit left/);
  assert.deepEqual(short.json.details.holder, { type: "contact", id: String(ids.free), name: "Fred Free" });
  // Choosing the person's own pool for someone with no allowance: 409; company for a freelancer: 400.
  assert.equal((await book({ contactId: String(ids.staffer), holder: "contact" })).json.code, "INSUFFICIENT_CREDITS");
  assert.equal((await book({ contactId: String(ids.free), holder: "company" })).json.code, "CONTACT_HAS_NO_COMPANY");
  assert.equal((await book({ contactId: String(ids.free), holder: "team" })).status, 400);

  // Timeline: the person's use is on the person, not the company.
  const use = await M.Activity.findOne({ type: "meeting_room_credits", contactId: ids.person, "metadata.action": "use" }).lean();
  assert.ok(use, "use logged on the contact");
  assert.equal(use.subject, `Meeting room credits: 1 h used (Meeting Room (14 people), ${day} 11:00, ${p.json.data.booking.ref})`);
  assert.equal(use.companyId, undefined);
  const companyUses = await M.Activity.countDocuments({ type: "meeting_room_credits", companyId: ids.company, "metadata.action": "use" });
  assert.equal(companyUses, 2, "the two company-pool bookings are on the company");
  ids.personRef = p.json.data.booking.ref;
});

test("contact credits routes: shape, adjust (admin, note), refund on cancel, timeline", { skip }, async () => {
  const c = await api(`/contacts/${ids.person}/credits?month=${month}`, { as: "op" });
  assert.equal(c.status, 200, JSON.stringify(c.json));
  const d = c.json.data;
  assert.deepEqual(d.holder, { type: "contact", id: String(ids.person), name: "Pia Person" });
  assert.deepEqual(d.contact, { id: String(ids.person), name: "Pia Person" });
  assert.deepEqual([d.month, d.allowance, d.adjustments, d.used, d.remaining, d.nextBookingMonth], [month, 2, 0, 1, 1, month]);
  assert.deepEqual(d.entries.map((e) => [e.type, e.hours, e.bookingRef, e.room]), [["use", 1, ids.personRef, "medium"]]);
  assert.equal((await api(`/contacts/${new mongoose.Types.ObjectId()}/credits`)).status, 404);

  assert.equal((await api(`/contacts/${ids.person}/credits/adjust`, { method: "POST", as: "op", body: { hours: 1, note: "x" } })).status, 403);
  assert.equal((await api(`/contacts/${ids.person}/credits/adjust`, { method: "POST", body: { hours: 1 } })).json.code, "NOTE_REQUIRED");
  assert.equal((await api(`/contacts/${ids.person}/credits/adjust`, { method: "POST", body: { hours: 0.25, note: "x" } })).json.code, "INVALID_HOURS");
  const adj = await api(`/contacts/${ids.person}/credits/adjust`, { method: "POST", body: { hours: 1.5, note: "TEST goodwill", month } });
  assert.equal(adj.status, 201, JSON.stringify(adj.json));
  assert.deepEqual([adj.json.data.adjustments, adj.json.data.remaining], [1.5, 2.5]);
  const adjAct = await M.Activity.findOne({ type: "meeting_room_credits", contactId: ids.person, "metadata.action": "adjust" }).lean();
  assert.equal(adjAct.subject, `Meeting room credits: +1.5 h adjustment for ${month}`);
  assert.equal(adjAct.body, "TEST goodwill");

  // Cancel in the CRM (fake WordPress): hours go back to the person, once.
  const cancel = await api(`/room-bookings/${ids.personRef}/cancel`, { method: "POST", body: { reason: "TEST" } });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.json));
  await api(`/room-bookings/${ids.personRef}/cancel`, { method: "POST", body: { reason: "TEST again" } });
  const afterCancel = (await api(`/contacts/${ids.person}/credits?month=${month}`)).json.data;
  assert.deepEqual([afterCancel.used, afterCancel.remaining, afterCancel.nextBookingMonth], [0, 3.5, null]);
  const refund = await M.CreditLedger.findOne({ bookingRef: ids.personRef, type: "refund" }).lean();
  assert.deepEqual([refund.holderType, refund.companyId], ["contact", null]);
  const refunds = await M.Activity.find({ type: "meeting_room_credits", contactId: ids.person, "metadata.action": "refund" }).lean();
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].subject, `Meeting room credits: 1 h returned (booking ${ids.personRef} cancelled)`);
});

test("GET /credits lists companies then people; GET /calendar/week uses the same counting", { skip }, async () => {
  const o = await api(`/credits?month=${month}`);
  assert.equal(o.status, 200, JSON.stringify(o.json));
  assert.deepEqual(
    o.json.data.items.map((i) => [i.holder.type, i.holder.name, i.allowance, i.adjustments, i.used, i.remaining]),
    [
      ["company", "TEST Acme", 4, 0, 2, 2],
      ["contact", "Fred Free", 3, 0, 2, 1],
      ["contact", "Pia Person", 2, 1.5, 0, 3.5],
    ],
  );
  assert.equal(o.json.data.items[0].company.name, "TEST Acme", "company items keep the company field");
  assert.equal(o.json.data.items[1].contact.id, String(ids.free));

  const w = await api(`/calendar/week?from=${day}T02:00:00.000Z&days=1`);
  assert.equal(w.status, 200, JSON.stringify(w.json));
  const byName = Object.fromEntries(w.json.data.credits.map((c) => [c.name, c]));
  assert.deepEqual(
    ["TEST Acme", "Fred Free", "Pia Person"].map((n) => [byName[n].type, byName[n].limitHours, byName[n].usedHours, byName[n].remainingHours, byName[n].month]),
    [["company", 4, 2, 2, month], ["contact", 3, 2, 1, month], ["contact", 3.5, 0, 3.5, month]],
  );
});

test("WordPress refusing a credit booking: 400 passed on, room_booking.failed audited without customer details, nothing used", { skip }, async () => {
  const usesBefore = await M.CreditLedger.countDocuments({ type: "use" });
  wp.reject = "Rooms are closed on that day. Contact fred@r1203.test or +852 9123 4567.";
  const r = await book({ contactId: String(ids.free), start: "15:00" });
  wp.reject = null;
  assert.equal(r.status, 400);
  assert.equal(r.json.code, "WP_CREDIT_BOOKING_FAILED");
  assert.equal(await M.CreditLedger.countDocuments({ type: "use" }), usesBefore);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const audit = await M.AuditLog.findOne({ action: "room_booking.failed" }).sort({ _id: -1 }).lean();
  assert.ok(audit, "failure recorded");
  assert.equal(audit.after.endpoint, "credit-booking");
  assert.equal(audit.after.code, "WP_CREDIT_BOOKING_FAILED");
  const text = JSON.stringify(audit.after);
  for (const bit of ["fred@", "9123", "Fred", "Free"]) assert.ok(!text.includes(bit), `no customer details: ${bit}`);
});
