/*
 * Round 8 Dec: suggested messages (prompts), preferred contact method, waitlist, tours, KPIs, room holds,
 * new/returning customers, automatic renewal emails off by default.
 * Gmail, WhatsApp and WordPress are faked; any other outside call fails. TEST records only; the Library
 * is only used to check that a hold is refused before WordPress is called.
 *   TEST_MONGODB_URI=mongodb://127.0.0.1:27017/banyan_r1208_test node --test tests/round-2026-12-08.test.js
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";

process.env.JWT_ACCESS_SECRET ||= "r1208-access";
process.env.JWT_REFRESH_SECRET ||= "r1208-refresh";
process.env.MONGODB_URI ||= process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:1/unused";
process.env.INTEGRATION_TOKEN_ENCRYPTION_KEY = "e".repeat(64);
process.env.BANYAN_CRM_TOKEN = "r1208-wp-token";
process.env.BANYAN_WP_API_URL = "https://wp.test/wp-json/banyan/v1/";
process.env.BANYAN_BOOKING_SYNC_MINUTES = "0";
process.env.PUBLIC_ENQUIRY_WORKSPACE_ID = "";
process.env.PUBLIC_ENQUIRY_WORKSPACE_SLUG = "r1208-test";
process.env.WHATSAPP_ACCESS_TOKEN = "wa-test-token";
process.env.WHATSAPP_PHONE_NUMBER_ID = "100200300";
process.env.WHATSAPP_BUSINESS_ACCOUNT_ID = "400500600";
process.env.WHATSAPP_VERIFY_TOKEN = "wa-verify";

const { applyContactPreference, normalizeChannel } = await import("../src/utils/contactPreference.js");
const { channelFor, addDays, PROMPT_RULES } = await import("../src/services/prompts.service.js");
const { kpiRange } = await import("../src/services/kpis.service.js");
const { mapWpPayload } = await import("../src/services/wpRoomBooking.service.js");
const { hkToday } = await import("../src/utils/hkTime.js");

test("unit: preference helpers, channel choice, dates, KPI range, WordPress fields", () => {
  assert.equal(normalizeChannel("WhatsApp"), "whatsapp");
  assert.equal(normalizeChannel("sms"), null);
  const c = { whatsapp: "+852 5555 0000" };
  assert.equal(applyContactPreference(c, { whatsapp: "", preferredChannel: "email" }), true);
  assert.equal(c.whatsapp, "+852 5555 0000", "an empty number never overwrites a saved one");
  assert.equal(c.preferredChannel, "email");
  assert.equal(c.whatsappOptInAt, undefined);
  applyContactPreference(c, { preferredChannel: "whatsapp" });
  assert.ok(c.whatsappOptInAt instanceof Date);
  assert.equal(c.consentSource, "website");

  assert.equal(channelFor({ preferredChannel: "whatsapp", email: "a@b.test" }), "whatsapp");
  assert.equal(channelFor({ email: "a@b.test", whatsapp: "1" }), "email");
  assert.equal(channelFor({ phone: "+85255550000" }), "whatsapp");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.throws(() => kpiRange("2026-13", "2026-12"), /months like/);
  assert.throws(() => kpiRange("2026-12", "2026-11"), /not be after/);
  assert.equal(kpiRange("2026-11", "2026-12").start.toISOString(), "2026-10-31T16:00:00.000Z");

  const mapped = mapWpPayload({
    booking: { ref: "BNY-TEST01", status: "held", room_key: "small", date: "2026-12-10", start_time: "10:00", end_time: "12:00", hold_expires_at: "2026-12-09T10:00:00+08:00" },
    customer: { first_name: "TEST", email: "t@r1208.test", whatsapp: "+85255551234", preferred_channel: "whatsapp" },
  });
  assert.deepEqual([mapped.fields.status, mapped.fields.paymentStatus], ["held", "not_required"]);
  assert.equal(mapped.fields.holdExpiresAt.toISOString(), "2026-12-09T02:00:00.000Z");
  assert.deepEqual([mapped.contactDetails.whatsapp, mapped.contactDetails.preferredChannel], ["+85255551234", "whatsapp"]);
  const plain = mapWpPayload({ booking: { ref: "BNY-TEST02", status: "paid", room_key: "small", date: "2026-12-10", start_time: "10:00", end_time: "11:00" }, customer: {}, payment: {} });
  assert.ok(!("holdExpiresAt" in plain.wp) && !("isReturning" in plain.wp), "no new keys on older payloads (no calendar re-push)");
  for (const kind of Object.keys(PROMPT_RULES)) assert.ok(PROMPT_RULES[kind].builtin.body.length > 20, kind);
});

/* ---------- fakes ---------- */
const realFetch = globalThis.fetch;
const mail = [];
const wa = { sent: [], windowClosed: false };
const wp = { bookings: new Map(), requests: [], noHold: false, seq: 0 };
const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
const hh = (n) => `${String(n).padStart(2, "0")}:00`;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url || String(input));
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  const body = init.body ? JSON.parse(init.body) : null;
  if (url.hostname === "gmail.googleapis.com") {
    mail.push(Buffer.from(body.raw, "base64url").toString("utf8"));
    return json(200, { id: `gm${mail.length}`, threadId: `th${mail.length}` });
  }
  if (url.hostname === "graph.facebook.com") {
    if (wa.windowClosed) return json(400, { error: { code: 131047, message: "Re-engagement message" } });
    wa.sent.push(body);
    return json(200, { messages: [{ id: `wamid.${wa.sent.length}` }] });
  }
  if (url.hostname !== "wp.test") throw new Error(`test blocked a call to ${url.hostname}`);
  const p = url.pathname.replace("/wp-json/banyan/v1/", "");
  wp.requests.push({ p, body });
  if (p === "crm/hold") {
    assert.notEqual(body.room, "library", "WordPress is never asked to hold the Library");
    if (wp.noHold) return json(404, { code: "rest_no_route", message: "No route" });
    const ref = `BNY-HLD${String(++wp.seq).padStart(3, "0")}`;
    const expires = new Date(Date.now() + body.hold_hours * 3600000).toISOString();
    const start = Number(body.start.split(":")[0]);
    const row = {
      booking: {
        ref, status: "held", channel: "admin", room_key: body.room, room_name: "Meeting Room (5 to 6 people)", date: body.date,
        start_time: hh(start), end_time: hh(start + body.hours), hours: body.hours, hold_expires_at: expires,
        start_iso: `${body.date}T${hh(start)}:00+08:00`, end_iso: `${body.date}T${hh(start + body.hours)}:00+08:00`, created_at: new Date().toISOString(),
      },
      customer: { first_name: "", last_name: "", email: "", notes: body.notes },
      payment: null,
    };
    wp.bookings.set(ref, row);
    return json(201, { ref, hold_expires_at: expires, booking: row });
  }
  const rel = p.match(/^crm\/release\/(BNY-[A-Z0-9]+)$/);
  if (rel) {
    const row = wp.bookings.get(rel[1]);
    if (!row || row.booking.status !== "held") return json(409, { message: "This booking isn't held." });
    row.booking.status = "expired";
    row.booking.cancel_reason = "Released by CRM";
    return json(200, { ref: rel[1], status: "expired" });
  }
  if (p === "bookings") return json(200, { bookings: [wp.bookings.get(url.searchParams.get("ref"))].filter(Boolean) });
  return json(404, { code: "rest_no_route", message: "No route" });
};

/* ---------- integration ---------- */
const TEST_URI = process.env.TEST_MONGODB_URI;
const skip = !TEST_URI ? "TEST_MONGODB_URI not set" : !/test/i.test(new URL(TEST_URI).pathname) ? "database name must contain 'test'" : false;
let mongoose, server, base, M = {}, tokens = {}, ids = {};
const DAY = 86400000;
const today = hkToday();
const hkMidnight = (ymd) => new Date(`${ymd}T00:00:00+08:00`);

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
  const { encryptIntegrationToken } = await import("../src/utils/integrationTokens.js");
  for (const n of ["User", "Workspace", "Contact", "Company", "Membership", "MembershipPlan", "Integration", "Message", "Conversation", "Activity", "Deal", "Pipeline", "PipelineStage", "Booking", "DayPassEntry", "CalendarEvent", "Prompt", "WaitlistEntry", "Template", "AuditLog"])
    M[n] = (await import(`../src/models/${n}.js`))[n];
  for (const n of ["Prompt", "WaitlistEntry", "Booking"]) await M[n].createIndexes();
  const wsId = new mongoose.Types.ObjectId();
  const admin = await M.User.create({ workspaceId: wsId, name: "Felicia", email: "felicia@r1208.test", passwordHash: "x", role: "admin" });
  const op = await M.User.create({ workspaceId: wsId, name: "Jojo", email: "jojo@r1208.test", passwordHash: "x", role: "operator" });
  const ro = await M.User.create({ workspaceId: wsId, name: "Reader", email: "ro@r1208.test", passwordHash: "x", role: "read_only" });
  await M.Workspace.create({ _id: wsId, name: "Banyan", slug: "r1208-test", createdBy: admin._id });
  await M.Integration.create({ workspaceId: wsId, provider: "gmail", status: "connected", accessTokenEncrypted: encryptIntegrationToken("fake"), config: { email: "info@banyan.test" } });
  const company = await M.Company.create({ workspaceId: wsId, name: "TEST Co", ownerId: admin._id });
  const mk = (firstName, extra = {}) => M.Contact.create({ workspaceId: wsId, firstName, lastName: "Test", ownerId: admin._id, ...extra });
  Object.assign(ids, {
    wsId, admin: admin._id, company: company._id,
    ann: (await mk("Ann", { email: "ann@r1208.test" }))._id,
    wai: (await mk("Wai", { whatsapp: "+852 5555 1234", preferredChannel: "whatsapp" }))._id,
  });
  tokens.admin = signAccessToken(admin);
  tokens.op = signAccessToken(op);
  tokens.ro = signAccessToken(ro);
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

test("B preferred channel: contacts API, website intake fills whatsapp and the opt-in", { skip }, async () => {
  const c = await api("/contacts", { method: "POST", body: { firstName: "Pref", lastName: "Test", email: "pref@r1208.test", preferredChannel: "whatsapp", whatsapp: "+85255559999" } });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  assert.equal(c.json.data.preferredChannel, "whatsapp");
  assert.equal((await api("/contacts", { method: "POST", body: { firstName: "Bad", preferredChannel: "sms" } })).status, 400);
  const p = await api(`/contacts/${c.json.data._id}`, { method: "PATCH", body: { preferredChannel: null } });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  assert.equal(p.json.data.preferredChannel, null);

  const { findOrCreateContact } = await import("../src/services/contactMatching.service.js");
  const fresh = await findOrCreateContact(ids.wsId, ids.admin, { firstName: "Web", email: "web@r1208.test", whatsapp: "+85255550001", preferredChannel: "WhatsApp" });
  assert.deepEqual([fresh.contact.whatsapp, fresh.contact.preferredChannel, fresh.contact.consentSource], ["+85255550001", "whatsapp", "website"]);
  assert.ok(fresh.contact.whatsappOptInAt);
  const again = await findOrCreateContact(ids.wsId, ids.admin, { email: "web@r1208.test", whatsapp: "", preferredChannel: "email" });
  assert.equal(String(again.contact._id), String(fresh.contact._id));
  const saved = await M.Contact.findById(fresh.contact._id).lean();
  assert.deepEqual([saved.whatsapp, saved.preferredChannel], ["+85255550001", "email"], "empty WhatsApp never overwrites");
});

test("A manual prompts: drafts, edit, send by email and WhatsApp, errors, ignore and reopen", { skip }, async () => {
  assert.equal((await api("/prompts", { method: "POST", body: { contactId: String(ids.ann), kind: "nope" } })).json.code, "INVALID_PROMPT_KIND");
  assert.equal((await api("/prompts", { method: "POST", as: "ro", body: { contactId: String(ids.ann), kind: "vo_mail" } })).status, 403);
  const a = await api("/prompts", { method: "POST", as: "op", body: { contactId: String(ids.ann), kind: "vo_mail" } });
  assert.equal(a.status, 201, JSON.stringify(a.json));
  const pa = a.json.data;
  assert.deepEqual([pa.channel, pa.status, pa.source, pa.dueDate, pa.subject, pa.kindLabel], ["email", "open", "manual", today, "You have mail at Banyan", "Mail received"]);
  assert.match(pa.body, /^Hi Ann,/);
  assert.match(pa.body, /The Banyan team$/);
  assert.equal(pa.contactId.firstName, "Ann", "contact populated");

  // A template in the kind's category replaces the built-in draft, with {{firstName}} filled.
  await M.Template.create({ workspaceId: ids.wsId, name: "TEST parcel", category: "vo_parcel", subject: "Parcel for {{firstName}}", body: "Dear {{fullName}}, a parcel is here.", createdBy: ids.admin });
  const parcel = (await api("/prompts", { method: "POST", body: { contactId: String(ids.ann), kind: "vo_parcel" } })).json.data;
  assert.deepEqual([parcel.subject, parcel.body], ["Parcel for Ann", "Dear Ann Test, a parcel is here."]);

  const edited = await api(`/prompts/${pa._id}`, { method: "PATCH", as: "op", body: { subject: "TEST: you have mail" } });
  assert.equal(edited.json.data.subject, "TEST: you have mail");
  assert.ok(edited.json.data.editedAt);

  const sent = await api(`/prompts/${pa._id}/send`, { method: "POST", as: "op" });
  assert.equal(sent.status, 200, JSON.stringify(sent.json));
  assert.deepEqual([sent.json.data.status, sent.json.data.sentChannel], ["sent", "email"]);
  assert.ok(sent.json.data.messageId);
  assert.equal(mail.length, 1);
  assert.match(mail[0], /Subject: TEST: you have mail/);
  const msg = await M.Message.findById(sent.json.data.messageId).lean();
  assert.deepEqual([msg.metadata.automatic, msg.metadata.trigger, msg.senderName], [false, "prompt_vo_mail", "Jojo"]);
  const act = await M.Activity.findOne({ type: "prompt_sent", contactId: ids.ann }).lean();
  assert.equal(act.subject, "Sent suggested message: Mail received");
  const again = await api(`/prompts/${pa._id}/send`, { method: "POST" });
  assert.deepEqual([again.status, again.json.code], [409, "PROMPT_CLOSED"]);
  assert.equal((await api(`/prompts/${pa._id}`, { method: "PATCH", body: { subject: "x" } })).json.code, "PROMPT_CLOSED");

  // WhatsApp: the preferred channel; plain text from the email draft.
  const w = (await api("/prompts", { method: "POST", body: { contactId: String(ids.wai), kind: "vo_parcel" } })).json.data;
  assert.equal(w.channel, "whatsapp");
  assert.equal(w.whatsapp.text, "Dear Wai Test, a parcel is here.");
  wa.windowClosed = true;
  const closed = await api(`/prompts/${w._id}/send`, { method: "POST" });
  assert.deepEqual([closed.status, closed.json.code], [409, "WHATSAPP_WINDOW_CLOSED"]);
  assert.equal((await M.Prompt.findById(w._id).lean()).status, "open", "still open after a failed send");
  wa.windowClosed = false;
  const ws = await api(`/prompts/${w._id}/send`, { method: "POST", body: { whatsapp: { text: "TEST: a parcel is here" } } });
  assert.equal(ws.status, 200, JSON.stringify(ws.json));
  assert.deepEqual([wa.sent.at(-1).to, wa.sent.at(-1).text.body], ["85255551234", "TEST: a parcel is here"]);
  assert.equal((await M.Message.findById(ws.json.data.messageId).lean()).metadata.provider, "whatsapp");

  // No address for the channel.
  const noEmail = (await api("/prompts", { method: "POST", body: { contactId: String(ids.wai), kind: "vo_mail", channel: "email" } })).json.data;
  assert.deepEqual(Object.values(await api(`/prompts/${noEmail._id}/send`, { method: "POST" }).then((r) => ({ s: r.status, c: r.json.code }))), [422, "NO_EMAIL"]);
  const noWa = (await api("/prompts", { method: "POST", body: { contactId: String(ids.ann), kind: "vo_mail", channel: "whatsapp" } })).json.data;
  assert.equal((await api(`/prompts/${noWa._id}/send`, { method: "POST" })).json.code, "NO_WHATSAPP");

  // Ignore and reopen.
  assert.equal((await api(`/prompts/${noWa._id}/ignore`, { method: "POST", body: { reason: "x".repeat(301) } })).json.code, "REASON_TOO_LONG");
  const ig = await api(`/prompts/${noWa._id}/ignore`, { method: "POST", body: { reason: "TEST not needed" } });
  assert.deepEqual([ig.json.data.status, ig.json.data.ignoreReason], ["ignored", "TEST not needed"]);
  assert.equal((await api(`/prompts/${noWa._id}/reopen`, { method: "POST" })).json.data.status, "open");
  assert.equal((await api(`/prompts/${noWa._id}/reopen`, { method: "POST" })).json.code, "PROMPT_NOT_IGNORED");

  const list = await api("/prompts?due=today", { as: "ro" });
  assert.equal(list.status, 200);
  assert.equal(list.json.data.total, 3, "open and due today: parcel for Ann, mail for Wai (no email), mail for Ann (reopened)");
  assert.deepEqual(list.json.data.counts.byKind, { vo_mail: 2, vo_parcel: 1 });
  assert.equal(list.json.data.counts.today, 3);
  const summary = (await api("/prompts/summary")).json.data;
  assert.deepEqual([summary.open, summary.today, summary.overdue], [3, 3, 0]);
});

test("A rules: dry run, run, idempotent, expiry, settings; renewal emails off by default", { skip }, async () => {
  const W = ids.wsId;
  const C = async (firstName) => (await M.Contact.create({ workspaceId: W, firstName, lastName: "Rule", email: `${firstName.toLowerCase()}@r1208.test`, ownerId: ids.admin }))._id;
  const [renew, dp, desk, inactive, room, tour, nr, ended, presence] = await Promise.all(["Renew", "Daypass", "Desk", "Inactive", "Room", "Tour", "Noreply", "Ended", "Presence"].map(C));
  const plan = (name, type, hours = 0) => M.MembershipPlan.create({ workspaceId: W, name, type, meetingRoomHours: hours });
  const [part, dedicated, voPresence] = [await plan("TEST Hot Desk – Part time", "membership"), await plan("TEST Dedicated Desk", "membership"), await plan("TEST Virtual Office – Presence", "virtual_office", 4)];
  const m = (contactId, planId, extra) => M.Membership.collection.insertOne({ workspaceId: W, contactId, planId, status: "active", meetingRoomHours: 0, metadata: {}, createdAt: new Date(), updatedAt: new Date(), ...extra });
  await m(renew, part._id, { endAt: hkMidnight(addDays(today, 45)), startAt: new Date() });
  await m(desk, part._id, { startAt: new Date(Date.now() - 150 * DAY) });
  await m(ended, dedicated._id, { status: "cancelled", endAt: hkMidnight(addDays(today, -1)), startAt: new Date(Date.now() - 200 * DAY) });
  await M.Contact.updateOne({ _id: presence }, { $set: { meetingRoomCreditHours: 4 } });
  await m(presence, voPresence._id, { startAt: new Date(Date.now() - 40 * DAY) });
  for (let i = 0; i < 4; i++) await M.DayPassEntry.create({ workspaceId: W, contactId: dp, type: "redeem", days: -1, date: today, at: new Date(Date.now() - i * 3600000) });
  await M.DayPassEntry.create({ workspaceId: W, contactId: inactive, type: "purchase", days: 1, amount: 150, at: new Date(Date.now() - 31 * DAY) });
  const yesterday = addDays(today, -1);
  await M.Booking.create({
    workspaceId: W, createdBy: ids.admin, contactId: room, externalRef: "BNY-TESTR1", title: "TEST", startAt: new Date(hkMidnight(yesterday).getTime() + 10 * 3600000),
    endAt: new Date(hkMidnight(yesterday).getTime() + 12 * 3600000), bookingType: "meeting_room", status: "confirmed", paymentStatus: "paid",
    metadata: { wp: { status: "paid", roomKey: "small", roomName: "Meeting Room (5 to 6 people)", payment: { method: "stripe", mode: "live", amount: 500 } } },
  });
  // D: tours are calendar events with type "tour", logged from the contact page.
  const t = await api("/calendar-events", { method: "POST", as: "op", body: { type: "tour", title: "Tour: Tour Rule", contactId: String(tour), startAt: new Date(hkMidnight(yesterday).getTime() + 15 * 3600000), endAt: new Date(hkMidnight(yesterday).getTime() + 16 * 3600000) } });
  assert.equal(t.status, 201, JSON.stringify(t.json));
  assert.equal((await api("/calendar-events?type=tour")).json.data.items.length, 1, "list filter by type");
  await M.Prompt.create({ workspaceId: W, contactId: nr, kind: "tour_followup", title: "TEST", dueDate: addDays(today, -5), channel: "email", status: "sent", sentAt: new Date(Date.now() - 5 * DAY), dedupeKey: `tour_fu:test:${nr}` });
  await M.Prompt.create({ workspaceId: W, contactId: renew, kind: "vo_mail", title: "TEST old", dueDate: addDays(today, -20), channel: "email", dedupeKey: `vo_mail:old:${renew}` });

  // The Presence balance runs from the 15th; move it to the 1st so the test runs any day.
  assert.equal((await api("/prompts/rules/vo_presence_balance", { method: "PATCH", as: "op", body: { settings: { dayOfMonth: 1 } } })).status, 403);
  assert.equal((await api("/prompts/rules/vo_presence_balance", { method: "PATCH", body: { settings: { dayOfMonth: 29 } } })).json.code, "INVALID_SETTINGS");
  assert.equal((await api("/prompts/rules/vo_presence_balance", { method: "PATCH", body: { settings: { nope: 1 } } })).json.code, "INVALID_SETTINGS");
  const patched = await api("/prompts/rules/vo_presence_balance", { method: "PATCH", body: { settings: { dayOfMonth: 1 } } });
  assert.equal(patched.json.data.settings.dayOfMonth, 1);

  const expected = { renewal: 1, daypass_upgrade: 1, membership_offer: 1, desk_upgrade: 1, inactive_30: 1, room_returning: 1, room_review: 1, tour_day_pass: 1, tour_followup: 1, tour_no_reply: 1, membership_ended: 1, vo_presence_balance: 1, daypass_feedback: 0 }; // 16 Dec (b): no first-ever visit in the last week here
  const before = await M.Prompt.countDocuments();
  const dry = await api("/prompts/rules/run?dryRun=true", { method: "POST" });
  assert.equal(dry.status, 200, JSON.stringify(dry.json));
  assert.deepEqual(dry.json.data.created, expected);
  assert.equal(dry.json.data.expired, 1);
  assert.equal(await M.Prompt.countDocuments(), before, "dry run saves nothing");

  const run = await api("/prompts/rules/run", { method: "POST" });
  assert.deepEqual(run.json.data.created, expected);
  assert.equal(run.json.data.expired, 1);
  const byKind = async (kind) => M.Prompt.findOne({ kind, source: "rule" }).lean();
  assert.match((await byKind("renewal")).title, /^TEST Hot Desk – Part time ends on .+ \(45 days\)$/);
  assert.equal((await byKind("renewal")).dedupeKey.startsWith("renewal:"), true);
  assert.equal((await byKind("vo_presence_balance")).title.startsWith("4 of 4 meeting room hours left"), true);
  assert.match((await byKind("vo_presence_balance")).body, /4 of your 4 meeting room hours/);
  assert.equal(String((await byKind("room_returning")).contactId), String(room));
  assert.equal(String((await byKind("tour_no_reply")).contactId), String(nr));
  assert.equal((await M.Prompt.findOne({ dedupeKey: `vo_mail:old:${renew}` }).lean()).status, "expired");

  const second = await api("/prompts/rules/run", { method: "POST" });
  assert.ok(Object.values(second.json.data.created).every((n) => n === 0), JSON.stringify(second.json.data.created));
  // An ignored suggestion is never created again.
  const ren = await byKind("renewal");
  await api(`/prompts/${ren._id}/ignore`, { method: "POST" });
  assert.equal((await api("/prompts/rules/run", { method: "POST" })).json.data.created.renewal, 0);

  const rules = (await api("/prompts/rules")).json.data;
  assert.equal(rules.rules.find((r) => r.kind === "renewal").lastCreated, 0);
  assert.equal(rules.expiryDays, 14);
  assert.equal(rules.automaticRenewalEmails, false, "off by default while the renewal rule is on");
  assert.deepEqual((await api("/prompts/settings", { method: "PATCH", body: { expiryDays: 21 } })).json.data, { expiryDays: 21, automaticRenewalEmails: false });

  // The automatic Virtual Office renewal email is not sent by default.
  const vo = await M.MembershipPlan.create({ workspaceId: W, name: "TEST Virtual Office – Address", type: "virtual_office" });
  await m(renew, vo._id, { endAt: hkMidnight(addDays(today, 30)) });
  const mailsBefore = mail.length;
  const { runMembershipRenewalJobs } = await import("../src/services/membershipRenewalJobs.service.js");
  await runMembershipRenewalJobs();
  assert.equal(mail.length, mailsBefore, "no automatic renewal email");
});

test("A bulk promotion to Virtual Office members, once per contact per day", { skip }, async () => {
  const r = await api("/prompts/bulk", { method: "POST", body: { kind: "promotion", planTypes: ["virtual_office"], title: "TEST VO offer" } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual([r.json.data.created, r.json.data.skipped], [2, 0]);
  const again = (await api("/prompts/bulk", { method: "POST", body: { kind: "promotion", planTypes: ["virtual_office"] } })).json.data;
  assert.deepEqual([again.created, again.skipped], [0, 2]);
  const p = await M.Prompt.findOne({ kind: "promotion" }).lean();
  assert.deepEqual([p.source, p.title], ["bulk", "TEST VO offer"]);
});

test("C waitlist: add, duplicate, order, status change, notify creates suggestions, delete", { skip }, async () => {
  const add = (contactId, body = {}) => api("/waitlist", { method: "POST", as: "op", body: { contactId: String(contactId), product: "private_office", seats: 4, budget: 20000, ...body } });
  const a = await add(ids.ann);
  assert.equal(a.status, 201, JSON.stringify(a.json));
  assert.equal((await add(ids.ann)).json.code, "ALREADY_WAITING");
  assert.equal((await add(ids.ann, { product: "hot_desk", seats: 0 })).json.code, "INVALID_SEATS");
  const b = await add(ids.wai, { seats: 2 });
  const list = (await api("/waitlist?product=private_office", { as: "ro" })).json.data.items;
  assert.deepEqual(list.map((e) => e.contactId.firstName), ["Ann", "Wai"], "first come, first served");
  assert.ok(list[0].contactId.email);
  assert.equal((await api("/waitlist?seatsMin=3")).json.data.items.length, 1);
  const act = await M.Activity.findOne({ type: "waitlist", contactId: ids.ann }).lean();
  assert.equal(act.subject, "Added to the waitlist: private office, 4 seats");

  const n = await api("/waitlist/notify", { method: "POST", as: "op", body: { product: "private_office", seatsMax: 3 } });
  assert.deepEqual(n.json.data, { created: 1, offered: 1, skipped: 0 });
  const prompt = await M.Prompt.findOne({ kind: "waitlist_match" }).lean();
  assert.equal(prompt.title, "Space available: private office, 2 seats");
  assert.match(prompt.whatsapp.text, /a private office for 2 seats/);
  assert.equal((await M.WaitlistEntry.findById(b.json.data._id).lean()).status, "offered");

  const p = await api(`/waitlist/${a.json.data._id}`, { method: "PATCH", as: "op", body: { status: "joined" } });
  assert.equal(p.json.data.status, "joined");
  assert.ok(await M.Activity.exists({ type: "waitlist", subject: "Waitlist (private office, 4 seats): waiting → joined" }));
  assert.equal((await api(`/waitlist/${a.json.data._id}`, { method: "DELETE", as: "op" })).status, 403);
  assert.equal((await api(`/waitlist/${a.json.data._id}`, { method: "DELETE" })).json.data.deleted, true);
});

test("E KPIs: shape, fractions, enquiry response from a staff reply", { skip }, async () => {
  const W = ids.wsId;
  const pipeline = await M.Pipeline.create({ workspaceId: W, name: "Membership", key: "membership", ownerId: ids.admin });
  const stage = await M.PipelineStage.create({ workspaceId: W, pipelineId: pipeline._id, name: "Enquiry", key: "enquiry", sortOrder: 0 });
  const lead = await M.Contact.create({ workspaceId: W, firstName: "Kpi", lastName: "Lead", email: "kpi@r1208.test", ownerId: ids.admin });
  const created = new Date(Date.now() - 5 * 3600000);
  await M.Deal.collection.insertOne({ workspaceId: W, pipelineId: pipeline._id, stageId: stage._id, title: "TEST kpi", contactId: lead._id, ownerId: ids.admin, status: "won", productType: "membership", createdAt: created, updatedAt: created, metadata: {} });
  await M.Activity.create({ workspaceId: W, userId: ids.admin, type: "call", contactId: lead._id, subject: "TEST call", createdAt: new Date(created.getTime() + 2 * 3600000) });
  const month = today.slice(0, 7);
  const r = await api(`/reports/kpis?from=${month}&to=${month}`, { as: "ro" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const d = r.json.data;
  assert.equal(d.enquiryResponse.medianHours, 2);
  assert.ok(d.enquiryResponse.definition);
  assert.ok(d.activeMemberships.total >= 1);
  assert.ok(d.conversion.some((c) => c.type === "membership" && c.won === 1 && c.rate === 1));
  const rates = [d.enquiryResponse.withinOneDayRate, ...d.renewalRate.map((x) => x.rate), ...d.referralRate.map((x) => x.rate), ...d.conversion.map((x) => x.rate), ...d.repeatBooking.map((x) => x.rate)];
  assert.ok(rates.every((x) => x === null || (x >= 0 && x <= 1)), JSON.stringify(rates));
  assert.deepEqual(d.repeatBooking.map((x) => x.product), ["meeting_room", "library", "event_ticket", "day_pass", "day_pass_package"]);
  assert.equal((await api("/reports/kpis?from=2026-1")).status, 400);
});

test("F holds: Library refused before WordPress, hold and release, plugin missing, validation", { skip }, async () => {
  const day = addDays(today, 14);
  const lib = await api("/room-bookings/hold", { method: "POST", body: { room: "library", date: day, start: "10:00", hours: 2, holdHours: 4 } });
  assert.deepEqual([lib.status, lib.json.code], [422, "HOLD_NOT_ALLOWED"]);
  assert.equal(wp.requests.length, 0, "WordPress not called for the Library");
  assert.equal((await api("/room-bookings/hold", { method: "POST", body: { room: "small", date: day, start: "10:00", hours: 2, holdHours: 73 } })).status, 400);

  const h = await api("/room-bookings/hold", { method: "POST", as: "op", body: { room: "small", date: day, start: "10:00", hours: 2, holdHours: 4, contactId: String(ids.ann), notes: "TEST hold" } });
  assert.equal(h.status, 201, JSON.stringify(h.json));
  assert.match(h.json.data.ref, /^BNY-HLD/);
  assert.ok(h.json.data.holdExpiresAt);
  assert.deepEqual([h.json.data.booking.status, h.json.data.booking.statusLabel], ["held", "Held"]);
  assert.ok(h.json.data.booking.holdExpiresAt);
  assert.equal(h.json.data.booking.contact.id, String(ids.ann));
  const sent = wp.requests.find((x) => x.p === "crm/hold").body;
  assert.deepEqual([sent.hold_hours, sent.start, sent.staff, sent.notes], [4, "10:00", "Jojo", "Held by CRM for Jojo – TEST hold"]);
  const detail = await api(`/room-bookings/${h.json.data.ref}`);
  assert.equal(detail.json.data.status, "held");

  const rel = await api(`/room-bookings/${h.json.data.ref}/release`, { method: "POST", as: "op" });
  assert.equal(rel.status, 200, JSON.stringify(rel.json));
  assert.equal((await api(`/room-bookings/${h.json.data.ref}`)).json.data.status, "expired");
  assert.equal((await api(`/room-bookings/${h.json.data.ref}/release`, { method: "POST" })).status, 409);

  wp.noHold = true;
  const missing = await api("/room-bookings/hold", { method: "POST", body: { room: "small", date: day, start: "13:00", hours: 1, holdHours: 2 } });
  wp.noHold = false;
  assert.deepEqual([missing.status, missing.json.code], [501, "WP_HOLD_UNSUPPORTED"]);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(await M.AuditLog.exists({ action: "room_booking.failed", "after.endpoint": "hold" }), "failed hold audited");
});

test("G new vs returning: first paid booking is new, the next is returning; WhatsApp from WordPress saved", { skip }, async () => {
  const { upsertWpBooking } = await import("../src/services/wpRoomBooking.service.js");
  const context = { workspaceId: ids.wsId, ownerId: ids.admin };
  const payload = (ref, date) => ({
    booking: { ref, status: "paid", channel: "web", room_key: "small", room_name: "Meeting Room (5 to 6 people)", date, start_time: "10:00", end_time: "11:00", hours: 1, start_iso: `${date}T10:00:00+08:00`, end_iso: `${date}T11:00:00+08:00`, created_at: new Date().toISOString() },
    customer: { first_name: "TEST", last_name: "Guest", email: "guest@r1208.test", whatsapp: "+85255557777", preferred_channel: "whatsapp" },
    payment: { method: "stripe", amount: 250, currency: "HKD", mode: "test", status: "paid", paid_at: new Date().toISOString() },
  });
  const first = await upsertWpBooking(payload("BNY-TSTG01", addDays(today, 20)), { origin: "snapshot", context });
  assert.equal(first.booking.metadata.isReturning, false);
  const second = await upsertWpBooking(payload("BNY-TSTG02", addDays(today, 21)), { origin: "snapshot", context });
  assert.equal(second.booking.metadata.isReturning, true);
  const guest = await M.Contact.findById(first.booking.contactId).lean();
  assert.deepEqual([guest.whatsapp, guest.preferredChannel], ["+85255557777", "whatsapp"]);
  assert.equal((await api("/room-bookings/BNY-TSTG02")).json.data.isReturning, true);
});
