/*
 * Round 9 Dec: Xero account codes per sale type, copy of customer emails, member import, tours,
 * Virtual Office applications with private documents, referral links, new manual prompt kinds.
 * Xero and Gmail are faked (api.xero.com never reached); any other outside call fails. TEST records only.
 *   TEST_MONGODB_URI=mongodb://127.0.0.1:27017/banyan_r1209_test node --test tests/round-2026-12-09.test.js
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

process.env.JWT_ACCESS_SECRET ||= "r1209-access";
process.env.JWT_REFRESH_SECRET ||= "r1209-refresh";
process.env.MONGODB_URI ||= process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:1/unused";
process.env.INTEGRATION_TOKEN_ENCRYPTION_KEY = "e".repeat(64);
process.env.BANYAN_CRM_TOKEN = "r1209-wp-token";
process.env.BANYAN_WP_API_URL = "https://wp.test/wp-json/banyan/v1/";
process.env.BANYAN_BOOKING_SYNC_MINUTES = "0";
process.env.PUBLIC_ENQUIRY_WORKSPACE_ID = "";
process.env.PUBLIC_ENQUIRY_WORKSPACE_SLUG = "r1209-test";
process.env.PUBLIC_WEBSITE_URL = "https://site.test";
process.env.XERO_SALES_ACCOUNT_CODE = "";
process.env.XERO_DEFAULT_TAX_TYPE = "";
process.env.XERO_TENANT_ID = "";

const { sniffFileType, signFileLink, verifyFileLink } = await import("../src/services/privateFiles.service.js");
const { generateReferralCode, normaliseCode, REFERRAL_ALPHABET } = await import("../src/services/referral.service.js");
const { phoneVariants } = await import("../src/services/memberImport.service.js");
const { tourStatusFor, validateTourRequest } = await import("../src/services/tours.service.js");
const { resolveAccountCode } = await import("../src/services/xeroSettings.service.js");
const { hkToday } = await import("../src/utils/hkTime.js");

const DAY = 86400000;
const today = hkToday();
const ymd = (offsetDays) => hkToday(new Date(Date.now() + offsetDays * DAY));
const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n% TEST document\n"), Buffer.alloc(200, 32)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 2)]);

test("unit: file sniffing, signed links, referral codes, phone variants, tour statuses and requests, account codes", () => {
  assert.equal(sniffFileType(PDF).contentType, "application/pdf");
  assert.equal(sniffFileType(JPG).contentType, "image/jpeg");
  assert.equal(sniffFileType(PNG).contentType, "image/png");
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(40)]);
  assert.equal(sniffFileType(heic).contentType, "image/heic");
  assert.equal(sniffFileType(Buffer.from("just text pretending to be a pdf")), null);

  const link = signFileLink("abc", "u1", 1_000_000);
  assert.equal(verifyFileLink("abc", link, 1_000_000 + 60_000), true);
  assert.equal(verifyFileLink("abc", link, 1_000_000 + 11 * 60_000), false, "expires after 10 minutes");
  assert.equal(verifyFileLink("abd", link, 1_000_000), false, "another document");
  assert.equal(verifyFileLink("abc", { ...link, uid: "u2" }, 1_000_000), false, "another user");

  for (let i = 0; i < 200; i += 1) {
    const code = generateReferralCode();
    assert.match(code, /^[A-Z2-9]{7}$/);
    assert.ok(![...code].some((ch) => "OIL01".includes(ch)), code);
    assert.equal(normaliseCode(code.toLowerCase()), code);
  }
  assert.ok(!/[OIL01]/.test(REFERRAL_ALPHABET));
  assert.equal(normaliseCode("ABC0EFG"), null);

  assert.deepEqual(phoneVariants("9123 4567"), ["85291234567", "91234567"]);
  assert.deepEqual(phoneVariants("+852 9123-4567"), ["85291234567", "91234567"]);

  const past = new Date(Date.now() - DAY);
  const future = new Date(Date.now() + DAY);
  assert.equal(tourStatusFor("completed", past), "done");
  assert.equal(tourStatusFor("scheduled", future), "confirmed");
  assert.equal(tourStatusFor("scheduled", past), "done");
  assert.equal(tourStatusFor("no_show", past), "no_show");

  const r = validateTourRequest({ name: "TEST Visitor", email: "v@r1209.test", interest: "hot_desk", preferred_date: ymd(2), preferred_time: "morning", consent: true });
  assert.equal(r.startAt.toISOString(), new Date(`${ymd(2)}T10:00:00+08:00`).toISOString());
  assert.match(r.requestedNote, /, morning$/);
  assert.equal(validateTourRequest({ name: "T", email: "v@r1209.test", interest: "other", preferred_date: ymd(1), preferred_time: "14:30", consent: "yes" }).startAt.toISOString(), new Date(`${ymd(1)}T14:30:00+08:00`).toISOString());
  assert.throws(
    () => validateTourRequest({ name: "", email: "bad", interest: "x", preferred_date: ymd(-1), preferred_time: "night" }),
    (e) => e.statusCode === 422 && ["name", "email", "interest", "preferred_date", "preferred_time", "consent"].every((k) => e.details.fields[k]),
  );

  assert.equal(resolveAccountCode("day_pass", { accountCodes: { day_pass: "40054" }, defaultAccountCode: "40001" }), "40054");
  assert.equal(resolveAccountCode("events", { accountCodes: {}, defaultAccountCode: "40001" }), "40001");
  assert.throws(() => resolveAccountCode("events", { accountCodes: {}, defaultAccountCode: null }), (e) => e.statusCode === 409 && e.code === "XERO_ACCOUNT_CODE_MISSING" && /Events/.test(e.message));
});

/* ---------- fakes ---------- */
const realFetch = globalThis.fetch;
const mail = [];
const xero = { requests: [], accounts: [] };
const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url || String(input));
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  const body = init.body ? JSON.parse(init.body) : null;
  if (url.hostname === "gmail.googleapis.com") {
    mail.push(Buffer.from(body.raw, "base64url").toString("utf8"));
    return json(200, { id: `gm${mail.length}`, threadId: `th${mail.length}` });
  }
  if (url.hostname === "api.xero.com") {
    // Fake Xero: nothing here reaches the real organisation.
    const method = init.method || "GET";
    xero.requests.push({ method, path: url.pathname, query: url.search, body });
    if (url.pathname.endsWith("/Accounts")) return json(200, { Accounts: xero.accounts });
    if (url.pathname.endsWith("/Contacts") && method === "GET") return json(200, { Contacts: [{ ContactID: "xero-contact-1", EmailAddress: decodeURIComponent(url.search).match(/EmailAddress="([^"]+)"/)?.[1] }] });
    if (url.pathname.endsWith("/Invoices") && method === "POST") return json(200, { Invoices: [{ InvoiceID: `xero-inv-${xero.requests.length}`, InvoiceNumber: "INV-T", Status: "DRAFT" }] });
    return json(404, { Message: "not faked" });
  }
  throw new Error(`test blocked a call to ${url.hostname}`);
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
  const app = (await import("../src/app.js")).default;
  const { signAccessToken } = await import("../src/utils/tokens.js");
  const { encryptIntegrationToken } = await import("../src/utils/integrationTokens.js");
  for (const n of ["User", "Workspace", "Contact", "Company", "Membership", "MembershipPlan", "Integration", "Message", "Conversation", "Activity", "Invoice", "CalendarEvent", "Prompt", "Template", "AuditLog", "Notification", "Document", "Application", "Booking", "Deal"])
    M[n] = (await import(`../src/models/${n}.js`))[n];
  for (const n of ["Prompt", "Contact", "Application", "Template", "MembershipPlan"]) await M[n].createIndexes();
  const wsId = new mongoose.Types.ObjectId();
  const admin = await M.User.create({ workspaceId: wsId, name: "Felicia", email: "felicia@r1209.test", passwordHash: "x", role: "admin" });
  const op = await M.User.create({ workspaceId: wsId, name: "Jojo", email: "jojo@r1209.test", passwordHash: "x", role: "operator" });
  const ro = await M.User.create({ workspaceId: wsId, name: "Reader", email: "ro@r1209.test", passwordHash: "x", role: "read_only" });
  await M.Workspace.create({ _id: wsId, name: "Banyan", slug: "r1209-test", createdBy: admin._id });
  await M.Integration.create({ workspaceId: wsId, provider: "gmail", status: "connected", accessTokenEncrypted: encryptIntegrationToken("fake"), config: { email: "info@banyan.test" } });
  ids.enc = encryptIntegrationToken;
  Object.assign(ids, { wsId, admin: admin._id, op: op._id });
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
const sign = (raw, token = process.env.BANYAN_CRM_TOKEN) => crypto.createHmac("sha256", token).update(raw).digest("hex");
const wpPost = async (path, payload, { signature } = {}) => {
  const raw = Buffer.from(JSON.stringify(payload));
  const res = await realFetch(`${base}/webhooks/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Banyan-Token": process.env.BANYAN_CRM_TOKEN, "X-Banyan-Signature": signature ?? sign(raw) },
    body: raw,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};
const ACCOUNTS = [
  ["40001", "Other sales"], ["40002", "Meeting rooms"], ["40003", "Venue hire"], ["40052", "Individual memberships"],
  ["40053", "Private offices"], ["40054", "Day passes"], ["40055", "Additional services"], ["40076", "Events"],
].map(([Code, Name]) => ({ Code, Name, Type: "REVENUE", Status: "ACTIVE", Class: "REVENUE" }));
const BANYAN_CODES = { meeting_room: "40002", venue_hire: "40003", individual_membership: "40052", private_office: "40053", day_pass: "40054", additional_services: "40055", events: "40076", other: "40001" };

test("A Xero: settings, account check, revenue type on invoices, code per sale type, NoTax, missing code", { skip }, async () => {
  let s = await api("/integrations/xero/settings", { as: "ro" });
  assert.equal(s.status, 200);
  assert.deepEqual([s.json.data.connected, s.json.data.defaultAccountCode, s.json.data.taxType], [false, null, null]);
  assert.equal((await api("/integrations/xero/settings", { method: "PATCH", as: "op", body: { accountCodes: {} } })).status, 403);
  const unknown = await api("/integrations/xero/settings", { method: "PATCH", body: { accountCodes: { coffee: "1" } } });
  assert.deepEqual([unknown.status, unknown.json.code], [400, "INVALID_SETTINGS"]);
  assert.equal((await api("/integrations/xero/settings", { method: "PATCH", body: { accountCodes: { day_pass: "40-54" } } })).json.code, "INVALID_SETTINGS");
  assert.equal((await api("/integrations/xero/accounts")).json.code, "XERO_NOT_CONNECTED");
  // Not connected: saved without checking.
  s = await api("/integrations/xero/settings", { method: "PATCH", body: { accountCodes: { day_pass: "40099" } } });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  assert.equal(xero.requests.length, 0, "no Xero call while not connected");

  await M.Integration.create({ workspaceId: ids.wsId, provider: "xero", status: "connected", accessTokenEncrypted: ids.enc("fake-xero"), accountName: "TEST Banyan Ltd", config: { tenantId: "tenant-test", tenantName: "TEST Banyan Ltd" } });
  xero.accounts = [...ACCOUNTS, { Code: "40099", Name: "Old", Type: "REVENUE", Status: "ARCHIVED" }];
  const accounts = await api("/integrations/xero/accounts", { as: "ro" });
  assert.equal(accounts.status, 200);
  assert.equal(accounts.json.data.items.length, 9);
  assert.match(xero.requests[0].query, /where=Class/);
  await api("/integrations/xero/accounts");
  assert.equal(xero.requests.filter((r) => r.path.endsWith("/Accounts")).length, 1, "cached for 10 minutes");

  // The saved set is checked: the 40099 saved while disconnected is archived in Xero.
  const bad = await api("/integrations/xero/settings", { method: "PATCH", body: { accountCodes: { meeting_room: "40002" } } });
  assert.deepEqual([bad.status, bad.json.code], [422, "INVALID_ACCOUNT_CODE"]);
  assert.match(bad.json.message, /40099 isn't an active sales account in Xero/);
  const ok = await api("/integrations/xero/settings", { method: "PATCH", body: { accountCodes: BANYAN_CODES } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.deepEqual([ok.json.data.connected, ok.json.data.organisationName, ok.json.data.defaultAccountCode], [true, "TEST Banyan Ltd", "40001"]);
  const synced = await api("/integrations/xero/settings", { method: "PATCH", body: { defaultAccountCode: "40002" } });
  assert.deepEqual([synced.json.data.accountCodes.other, synced.json.data.defaultAccountCode], ["40002", "40002"], "other and the default stay the same");
  await api("/integrations/xero/settings", { method: "PATCH", body: { accountCodes: { other: "40001" } } });
  assert.equal((await api("/integrations/xero/settings")).json.data.defaultAccountCode, "40001");
  assert.ok(await M.AuditLog.exists({ action: "xero_settings.update" }));

  // Invoices: revenueType accepted, checked and returned.
  const contact = await M.Contact.create({ workspaceId: ids.wsId, firstName: "TEST", lastName: "Xero", email: "xero@r1209.test", ownerId: ids.admin });
  assert.equal((await api("/invoices", { method: "POST", body: { contactId: String(contact._id), subtotal: 100, total: 100, revenueType: "coffee" } })).status, 400);
  const created = await api("/invoices", { method: "POST", body: { contactId: String(contact._id), description: "TEST day pass", subtotal: 100, total: 100, revenueType: "day_pass" } });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.data.revenueType, "day_pass");
  const cleared = await api(`/invoices/${created.json.data._id}`, { method: "PATCH", body: { revenueType: "" } });
  assert.equal(cleared.json.data.revenueType, null, '"" means automatic');
  await api(`/invoices/${created.json.data._id}`, { method: "PATCH", body: { revenueType: "day_pass" } });

  const planOf = async (name, type) => M.MembershipPlan.create({ workspaceId: ids.wsId, name, type, price: 1000 });
  const office = await planOf("TEST Private office", "private_office");
  const vo = await planOf("TEST VO Presence", "virtual_office");
  const desk = await planOf("TEST Hot desk", "membership");
  const mOf = (plan) => M.Membership.create({ workspaceId: ids.wsId, contactId: contact._id, planId: plan._id, status: "active" });
  const inv = (extra) => M.Invoice.create({ workspaceId: ids.wsId, contactId: contact._id, createdBy: ids.admin, description: "TEST", subtotal: 500, total: 500, tax: 0, ...extra });
  const cases = [
    [created.json.data._id, "day_pass", "40054"],
    [(await inv({ membershipId: (await mOf(office))._id }))._id, "private_office", "40053"],
    [(await inv({ membershipId: (await mOf(vo))._id }))._id, "additional_services", "40055"],
    [(await inv({ membershipId: (await mOf(desk))._id }))._id, "individual_membership", "40052"],
    [(await inv({ metadata: { bookingId: String(new mongoose.Types.ObjectId()), roomName: "The Library" } }))._id, "venue_hire", "40003"],
    [(await inv({ metadata: { bookingId: String(new mongoose.Types.ObjectId()), roomName: "Small meeting room" } }))._id, "meeting_room", "40002"],
    [(await inv({ metadata: { eventId: "TEST-EVENT" } }))._id, "events", "40076"],
    [(await inv({}))._id, "other", "40001"],
  ];
  for (const [id, type, code] of cases) {
    const before = xero.requests.length;
    const r = await api(`/integrations/xero/invoices/${id}/sync`, { method: "POST" });
    assert.equal(r.status, 200, `${type}: ${JSON.stringify(r.json)}`);
    assert.deepEqual([r.json.data.revenueType, r.json.data.accountCode], [type, code]);
    const push = xero.requests.slice(before).find((q) => q.method === "POST" && q.path.endsWith("/Invoices"));
    const x = push.body.Invoices[0];
    assert.deepEqual([x.Status, x.LineAmountTypes, x.LineItems[0].AccountCode], ["DRAFT", "NoTax", code]);
    assert.ok(!("TaxAmount" in x.LineItems[0]) && !("TaxType" in x.LineItems[0]), "no tax fields with NoTax");
    const saved = await M.Invoice.findById(id).lean();
    assert.deepEqual([saved.metadata.xeroAccountCode, saved.metadata.xeroRevenueType], [code, type]);
  }
  // With tax on the invoice, the old behaviour stays.
  const taxed = await inv({ tax: 50, total: 550, revenueType: "events" });
  await api(`/integrations/xero/invoices/${taxed._id}/sync`, { method: "POST" });
  const taxedPush = xero.requests.filter((q) => q.method === "POST" && q.path.endsWith("/Invoices")).at(-1).body.Invoices[0];
  assert.deepEqual([taxedPush.LineAmountTypes, taxedPush.LineItems[0].TaxAmount], ["Exclusive", 50]);

  // No code at all: 409 before anything is sent to Xero.
  const none = Object.fromEntries(Object.keys(BANYAN_CODES).map((k) => [k, null]));
  assert.equal((await api("/integrations/xero/settings", { method: "PATCH", body: { accountCodes: none, defaultAccountCode: null } })).status, 200);
  const before = xero.requests.length;
  const missing = await api(`/integrations/xero/invoices/${(await inv({ revenueType: "events" }))._id}/sync`, { method: "POST" });
  assert.deepEqual([missing.status, missing.json.code], [409, "XERO_ACCOUNT_CODE_MISSING"]);
  assert.equal(missing.json.message, "Set the Xero account code for Events under Settings → Integrations.");
  assert.equal(xero.requests.length, before, "nothing sent to Xero");
  await api("/integrations/xero/settings", { method: "PATCH", body: { accountCodes: BANYAN_CODES } });
});

test("B copy of customer emails: settings, CC/BCC on automatic emails, manual only when asked, never staff", { skip }, async () => {
  const g = await api("/workspace/email-copy", { as: "ro" });
  assert.deepEqual(g.json.data, { enabled: false, addresses: [], address: null, mode: "cc", includeManual: false });
  assert.equal((await api("/workspace/email-copy", { method: "PATCH", as: "op", body: { enabled: true } })).status, 403);
  for (const body of [{ enabled: true }, { enabled: true, address: "not-an-email" }, { mode: "to" }, { enabled: "yes" }]) {
    const r = await api("/workspace/email-copy", { method: "PATCH", body });
    assert.deepEqual([r.status, r.json.code], [400, "INVALID_SETTINGS"], JSON.stringify(body));
  }
  const on = await api("/workspace/email-copy", { method: "PATCH", body: { enabled: true, address: "Copy@R1209.test", mode: "cc", includeManual: false } });
  assert.equal(on.status, 200, JSON.stringify(on.json));
  assert.equal(on.json.data.address, "copy@r1209.test");
  assert.ok(await M.AuditLog.exists({ action: "email_copy.update" }));

  const { sendCustomerEmail, sendWorkspaceEmail } = await import("../src/services/mail.service.js");
  const contact = await M.Contact.create({ workspaceId: ids.wsId, firstName: "TEST", lastName: "Copy", email: "customer@r1209.test", ownerId: ids.admin });
  const send = (extra = {}) => sendCustomerEmail(ids.wsId, { contact, to: contact.email, subject: "TEST", text: "Hello", trigger: "test", ...extra });
  const header = (raw, name) => raw.split("\r\n").find((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`)) || null;

  let sent = await send();
  assert.equal(header(mail.at(-1), "Cc"), "Cc: copy@r1209.test");
  assert.deepEqual([sent.message.metadata.copiedTo, sent.message.metadata.copyMode], ["copy@r1209.test", "cc"]);
  sent = await send({ automatic: false });
  assert.equal(header(mail.at(-1), "Cc"), null, "staff-sent suggestion: no copy unless includeManual");
  assert.equal(sent.message.metadata.copiedTo, null);
  await send({ to: "copy@r1209.test" });
  assert.equal(header(mail.at(-1), "Cc"), null, "never a copy to the recipient themselves");
  await sendWorkspaceEmail(ids.wsId, { to: "team@r1209.test", subject: "Staff", text: "x" });
  assert.equal(header(mail.at(-1), "Cc"), null, "staff notifications get no copy");

  await api("/workspace/email-copy", { method: "PATCH", body: { mode: "bcc", includeManual: true } });
  sent = await send({ automatic: false });
  assert.equal(header(mail.at(-1), "Bcc"), "Bcc: copy@r1209.test");
  assert.equal(sent.message.metadata.copyMode, "bcc");
  await api("/workspace/email-copy", { method: "PATCH", body: { enabled: false } });
  await send();
  assert.equal(header(mail.at(-1), "Bcc"), null);
});

test("C member import: matching, duplicates in the file, unknown plan, dry run equals real run, re-run is idempotent, no side effects", { skip }, async () => {
  await M.MembershipPlan.create({ workspaceId: ids.wsId, name: "Hot desk", type: "membership", price: 2500, meetingRoomHours: 2 });
  await M.MembershipPlan.create({ workspaceId: ids.wsId, name: "Private office", type: "private_office", price: 0 });
  const byEmail = await M.Contact.create({ workspaceId: ids.wsId, firstName: "Emma", lastName: "", email: "emma@r1209.test", ownerId: ids.admin });
  const byPhone = await M.Contact.create({ workspaceId: ids.wsId, firstName: "Phil", lastName: "Test", phone: "+852 9123 4567", ownerId: ids.admin });
  const otherCo = await M.Company.create({ workspaceId: ids.wsId, name: "TEST Elsewhere Ltd", ownerId: ids.admin });
  const movedNot = await M.Contact.create({ workspaceId: ids.wsId, firstName: "Mo", lastName: "Test", email: "mo@r1209.test", companyId: otherCo._id, ownerId: ids.admin });
  const promptsBefore = await M.Prompt.countDocuments();
  const mailBefore = mail.length;
  const rows = [
    { row: 2, firstName: "Emma", lastName: "Test", email: "EMMA@r1209.test", phone: "", company: "", plan: "hot desk", startDate: "2026-01-01", endDate: "", price: 2200, notes: "TEST note" },
    { row: 3, firstName: "Phil", lastName: "Test", email: "", phone: "91234567", company: "TEST Import Co", plan: "Private office", startDate: "2026-02-01", endDate: "", seats: 3 },
    { row: 4, firstName: "Nina", lastName: "New", email: "nina@r1209.test", phone: "", company: "test import co", plan: "Hot desk", startDate: "2025-01-01", endDate: "2025-06-30" },
    { row: 5, firstName: "Nina", lastName: "New", email: "Nina@R1209.test", phone: "", company: "", plan: "", startDate: "", endDate: "" },
    { row: 6, firstName: "Uma", lastName: "Unknown", email: "uma@r1209.test", phone: "", company: "", plan: "Hotdesk", startDate: "", endDate: "" },
    { row: 7, firstName: "Mo", lastName: "Test", email: "mo@r1209.test", phone: "", company: "TEST Import Co", plan: "Hot desk", startDate: "2026-03-01", endDate: "" },
  ];
  assert.equal((await api("/imports/members", { method: "POST", as: "ro", body: { dryRun: true, rows } })).status, 403);
  const tooMany = await api("/imports/members", { method: "POST", body: { dryRun: true, rows: Array.from({ length: 1001 }, (_, i) => ({ row: i + 2, firstName: "X", email: `x${i}@r1209.test` })) } });
  assert.deepEqual([tooMany.status, tooMany.json.code], [422, "IMPORT_TOO_LARGE"]);

  const counts = async () => Promise.all(["Contact", "Company", "Membership", "Activity"].map((n) => M[n].countDocuments({ workspaceId: ids.wsId })));
  const beforeCounts = await counts();
  const dry = await api("/imports/members", { method: "POST", as: "op", body: { dryRun: true, rows } });
  assert.equal(dry.status, 200, JSON.stringify(dry.json));
  assert.deepEqual(await counts(), beforeCounts, "a dry run writes nothing");
  const real = await api("/imports/members", { method: "POST", as: "op", body: { dryRun: false, rows } });
  assert.deepEqual(real.json.data.summary, dry.json.data.summary, "dry run counts equal the real run");
  assert.deepEqual(real.json.data.results.map((r) => r.status), dry.json.data.results.map((r) => r.status));
  assert.deepEqual(real.json.data.summary, { rows: 6, contactsCreated: 1, contactsMatched: 3, companiesCreated: 1, companiesMatched: 0, membershipsCreated: 4, skipped: 1, errors: 1 });
  const res = Object.fromEntries(real.json.data.results.map((r) => [r.row, r]));
  assert.equal(res[2].status, "update");
  assert.equal(res[2].contactId, String(byEmail._id), "matched by email, any case");
  assert.equal(res[3].contactId, String(byPhone._id), "an 8-digit number matches +852");
  assert.equal(res[4].status, "create");
  assert.deepEqual([res[5].status, res[5].contactId, res[5].message], ["skip", res[4].contactId, "Already in the CRM; nothing to add."], "same person twice in the file is one contact");
  assert.equal(res[6].status, "error");
  assert.match(res[6].message, /^Plan "Hotdesk" not found\. Plans: Hot desk, Private office/);
  assert.equal(res[7].message, "Already at TEST Elsewhere Ltd; membership added to TEST Import Co.");

  const emma = await M.Contact.findById(byEmail._id).lean();
  assert.equal(emma.lastName, "Test", "empty fields filled");
  const emmaM = await M.Membership.findOne({ contactId: byEmail._id }).lean();
  assert.deepEqual([emmaM.monthlyValue, emmaM.seats, emmaM.meetingRoomHours, emmaM.status, String(emmaM.companyId)], [2200, 1, 2, "active", "null"]);
  const office = await M.Membership.findOne({ contactId: byPhone._id }).lean();
  assert.deepEqual([office.seats, office.meetingRoomHours, String(office.companyId)], [3, 6, res[3].companyId], "private office: 2 hours per desk, company membership");
  const nina = await M.Membership.findOne({ contactId: res[4].contactId }).lean();
  assert.equal(nina.status, "expired", "ended before today");
  const co = await M.Company.findById(res[3].companyId).lean();
  assert.equal(co.meetingRoomCreditHours, 8, "the allowance follows the live memberships: office 6 h + Mo's hot desk 2 h");
  assert.equal(String((await M.Contact.findById(movedNot._id).lean()).companyId), String(otherCo._id), "never moved to another company");
  assert.equal((await M.Contact.findById(res[4].contactId).lean()).source, "Import");
  assert.equal(await M.Activity.countDocuments({ workspaceId: ids.wsId, type: "import", subject: "Imported from the members list" }), 4);
  assert.equal(await M.Activity.countDocuments({ workspaceId: ids.wsId, type: "note", body: "TEST note" }), 1);
  assert.ok(await M.AuditLog.exists({ action: "import.members" }));

  const again = await api("/imports/members", { method: "POST", body: { dryRun: false, rows } });
  assert.equal(again.json.data.summary.membershipsCreated, 0);
  assert.equal(again.json.data.summary.contactsCreated, 0);
  assert.deepEqual(again.json.data.results.map((r) => r.status), ["skip", "skip", "skip", "skip", "error", "skip"], "re-running the same file is safe");
  assert.equal(again.json.data.results[0].message, "Already has this membership");
  assert.equal(await M.Activity.countDocuments({ workspaceId: ids.wsId, type: "note", body: "TEST note" }), 1, "notes aren't added twice");

  assert.equal(await M.Prompt.countDocuments(), promptsBefore, "no suggested messages");
  assert.equal(mail.length, mailBefore, "no emails");
});

test("D tours: log a tour, website request (signed), confirm with a suggestion, busy slot, done follow-up once", { skip }, async () => {
  const visitor = await M.Contact.create({ workspaceId: ids.wsId, firstName: "TEST", lastName: "Tourist", email: "tourist@r1209.test", ownerId: ids.admin });
  const logged = await api("/calendar-events", {
    method: "POST", as: "op",
    body: { type: "tour", title: "Tour: TEST", status: "completed", startAt: new Date(Date.now() - 3 * 3600000).toISOString(), endAt: new Date(Date.now() - 2.5 * 3600000).toISOString(), contactId: String(visitor._id), metadata: { interest: "private_office" } },
  });
  assert.equal(logged.status, 201, JSON.stringify(logged.json));
  assert.deepEqual([logged.json.data.status, logged.json.data.source, logged.json.data.interest], ["done", "crm", "private_office"]);

  assert.equal((await wpPost("banyan-tours", { name: "X" }, { signature: "0".repeat(64) })).status, 401);
  const bad = await wpPost("banyan-tours", { name: "TEST", email: "x@r1209.test", interest: "hot_desk", preferred_date: ymd(-1), preferred_time: "morning", consent: true });
  assert.deepEqual([bad.status, bad.json.code], [422, "VALIDATION_ERROR"]);
  assert.ok(bad.json.details.fields.preferred_date);
  const mailBefore = mail.length;
  const req = { name: "TEST Walker", email: "walker@r1209.test", phone: "+852 5555 0101", whatsapp: "+852 5555 0101", preferred_channel: "whatsapp", interest: "dedicated_desk", team_size: 3, preferred_date: ymd(3), preferred_time: "afternoon", message: "TEST visit", consent: true };
  const w = await wpPost("banyan-tours", req);
  assert.equal(w.status, 201, JSON.stringify(w.json));
  assert.equal((await wpPost("banyan-tours", req)).json.data.id, w.json.data.id, "a retried request is the same tour");
  const tour = await M.CalendarEvent.findById(w.json.data.id).lean();
  assert.deepEqual([tour.status, tour.source, tour.interest, tour.teamSize, tour.notes], ["requested", "website", "dedicated_desk", 3, "TEST visit"]);
  assert.match(tour.requestedNote, /, afternoon$/);
  assert.equal(tour.startAt.toISOString(), new Date(`${ymd(3)}T15:00:00+08:00`).toISOString());
  const walker = await M.Contact.findById(w.json.data.contactId).lean();
  assert.equal(walker.preferredChannel, "whatsapp");
  assert.ok(await M.Notification.exists({ type: "tour_request", title: "New tour request from TEST Walker" }));
  assert.equal(mail.length, mailBefore, "nothing is sent to the visitor");

  const requests = await api("/tours?view=requests", { as: "ro" });
  assert.equal(requests.json.data.items.length, 1);
  assert.equal(requests.json.data.items[0].contactId.email, "walker@r1209.test");
  assert.equal((await api("/tours?view=past")).json.data.items.length, 1, "the logged tour is past");

  assert.equal((await api(`/tours/${tour._id}`, { method: "PATCH", as: "ro", body: { status: "confirmed" } })).status, 403);
  assert.equal((await api(`/tours/${tour._id}`, { method: "PATCH", body: { status: "confirmed" } })).status, 400, "confirming needs the time");
  const at = new Date(`${ymd(4)}T11:00:00+08:00`);
  const confirmed = await api(`/tours/${tour._id}`, { method: "PATCH", as: "op", body: { status: "confirmed", startAt: at.toISOString(), endAt: new Date(at.getTime() + 30 * 60000).toISOString() } });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.json));
  assert.ok(confirmed.json.data.promptId);
  const conf = await M.Prompt.findById(confirmed.json.data.promptId).lean();
  assert.deepEqual([conf.kind, conf.status, conf.channel], ["tour_confirmation", "open", "whatsapp"]);
  assert.match(conf.body, /11:00/);
  assert.equal((await api("/tours?view=upcoming")).json.data.items[0]._id, String(tour._id));

  const second = await M.CalendarEvent.create({ workspaceId: ids.wsId, type: "tour", title: "Tour request: TEST 2", status: "requested", source: "website", contactId: visitor._id, startAt: at, endAt: new Date(at.getTime() + 30 * 60000) });
  const busy = await api(`/tours/${second._id}`, { method: "PATCH", body: { status: "confirmed", startAt: new Date(at.getTime() + 15 * 60000).toISOString() } });
  assert.deepEqual([busy.status, busy.json.code], [409, "SLOT_BUSY"]);

  const done = await api(`/tours/${tour._id}`, { method: "PATCH", body: { status: "done", outcome: "TEST liked the desks" } });
  assert.equal(done.status, 200);
  const fu = await M.Prompt.findById(done.json.data.promptId).lean();
  assert.equal(fu.kind, "tour_followup");
  const { runPromptRules } = await import("../src/services/prompts.service.js");
  const later = new Date(at.getTime() + 2 * DAY);
  await runPromptRules(ids.wsId, { now: later, kinds: ["tour_followup"] });
  assert.equal(await M.Prompt.countDocuments({ kind: "tour_followup", calendarEventId: tour._id }), 1, "the daily job doesn't make a second one");
  const again = await api(`/tours/${tour._id}`, { method: "PATCH", body: { status: "done", notes: "TEST" } });
  assert.equal(again.json.data.promptId, null, "no change of status, no new suggestion");
  const noShow = await api(`/tours/${second._id}`, { method: "PATCH", body: { status: "no_show" } });
  assert.equal(noShow.json.data.status, "no_show");
  assert.equal(mail.length, mailBefore, "still nothing sent");
});

async function multipart(fields, files) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const x of [].concat(v)) form.append(k, String(x));
  for (const f of files) form.append(f.field, new Blob([f.buffer], { type: f.type || "application/octet-stream" }), f.name);
  const res = new Response(form);
  return { raw: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get("content-type") };
}
async function postApplication(fields, files, { signature } = {}) {
  const { raw, contentType } = await multipart(fields, files);
  const res = await realFetch(`${base}/webhooks/banyan-applications`, {
    method: "POST",
    headers: { "Content-Type": contentType, "X-Banyan-Token": process.env.BANYAN_CRM_TOKEN, "X-Banyan-Signature": signature ?? sign(raw) },
    body: raw,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
const VO_FIELDS = {
  name: "TEST Applicant", email: "applicant@r1209.test", phone: "+852 5555 0202", preferred_channel: "email",
  company_name: "TEST VO Ltd", br_number: "TEST-12345678", business_nature: "TEST consulting", directors: ["TEST Director One", "TEST Director Two"],
  plan_name: "TEST VO Presence", start_date: ymd(10), mail_handling: "forward", forward_address: "TEST address", message: "TEST", consent: "true",
};
const VO_FILES = [
  { field: "id_document", name: "id-1.pdf", buffer: PDF, type: "application/pdf" },
  { field: "id_document", name: "id-2.jpg", buffer: JPG, type: "image/jpeg" },
  { field: "address_proof", name: "address.png", buffer: PNG, type: "image/png" },
  { field: "br_certificate", name: "br.pdf", buffer: PDF, type: "application/pdf" },
];
const bytesFor = (contentType) => (contentType === "image/jpeg" ? JPG : contentType === "image/png" ? PNG : PDF);

test("E VO applications: signed multipart intake, private documents, signed links, review, approve, request info, retention", { skip }, async () => {
  assert.equal((await postApplication(VO_FIELDS, VO_FILES, { signature: "f".repeat(64) })).status, 401);
  const fake = await postApplication(VO_FIELDS, [...VO_FILES.slice(0, 3), { field: "br_certificate", name: "br.pdf", buffer: Buffer.from("plain text, not a PDF at all"), type: "application/pdf" }]);
  assert.deepEqual([fake.status, fake.json.code], [422, "VALIDATION_ERROR"]);
  assert.match(fake.json.details.fields.br_certificate, /isn't a PDF, JPG, PNG or HEIC/, "type checked from the content");
  const missing = await postApplication({ ...VO_FIELDS, consent: "" }, VO_FILES.slice(0, 1));
  assert.ok(missing.json.details.fields.address_proof && missing.json.details.fields.br_certificate && missing.json.details.fields.consent);
  const big = await postApplication(VO_FIELDS, [...VO_FILES, { field: "ci_certificate", name: "ci.pdf", buffer: Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]) }]);
  assert.match(big.json.details.fields.ci_certificate, /larger than 10 MB/);
  assert.equal(await M.Document.countDocuments({ private: true }), 0, "nothing saved from failed uploads");

  const mailBefore = mail.length;
  const ok = await postApplication(VO_FIELDS, VO_FILES);
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  assert.equal(mail.length, mailBefore, "no email to the applicant");
  const appId = ok.json.data.id;
  const stored = await M.Application.findById(appId).lean();
  assert.deepEqual([stored.status, stored.directors.length, stored.documents.length, stored.mailHandling], ["submitted", 2, 4, "forward"]);
  const docs = await M.Document.find({ applicationId: appId }).lean();
  assert.ok(docs.every((d) => d.private && d.storage === "gridfs" && !d.url && d.storageKey));
  assert.deepEqual(docs.map((d) => d.kind).sort(), ["address_proof", "br_certificate", "id_document", "id_document"]);
  assert.equal(await mongoose.connection.db.collection("privateFiles.files").countDocuments(), 4);
  assert.ok(await M.Notification.exists({ type: "vo_application" }));

  assert.equal((await api("/applications", { as: "ro" })).status, 403, "personal data: records.write only");
  const list = await api("/applications?type=virtual_office&status=open", { as: "op" });
  assert.equal(list.json.data.items.length, 1);
  assert.deepEqual([list.json.data.items[0].documentCount, list.json.data.items[0].companyName, list.json.data.items[0].contactId.email], [4, "TEST VO Ltd", "applicant@r1209.test"]);
  assert.ok(!("documents" in list.json.data.items[0]));

  const opened = await api(`/applications/${appId}`, { as: "op" });
  assert.deepEqual([opened.json.data.status, opened.json.data.reviewedBy.name], ["in_review", "Jojo"]);
  assert.deepEqual(Object.keys(opened.json.data.documents[0]).sort(), ["_id", "contentType", "createdAt", "kind", "name", "size"]);

  // Private documents never show in the generic document routes.
  assert.equal((await api("/documents")).json.data.items.length, 0);
  assert.equal((await api(`/documents/${docs[0]._id}`)).status, 404);
  assert.equal((await api(`/documents/${docs[0]._id}/download`, { as: "ro" })).status, 403);
  const link = await api(`/documents/${docs[0]._id}/download`, { as: "op" });
  assert.equal(link.status, 200, JSON.stringify(link.json));
  assert.ok(new Date(link.json.data.expiresAt) - Date.now() <= 10 * 60000);
  const url = new URL(link.json.data.url);
  const file = await realFetch(`${base}/documents/${docs[0]._id}/file${url.search}`);
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-disposition"), /^inline;/);
  assert.match(file.headers.get("cache-control"), /no-store/);
  assert.ok(Buffer.from(await file.arrayBuffer()).equals(bytesFor(docs[0].contentType)));
  const tampered = new URLSearchParams(url.search);
  tampered.set("exp", String(Number(tampered.get("exp")) + 1000));
  assert.equal((await realFetch(`${base}/documents/${docs[0]._id}/file?${tampered}`)).status, 403);
  assert.equal((await realFetch(`${base}/documents/${docs[1]._id}/file${url.search}`)).status, 403, "a link is for one document");
  assert.equal(await M.AuditLog.countDocuments({ action: "document.link", entityId: docs[0]._id }), 1);
  const openLog = await M.AuditLog.findOne({ action: "document.open", entityId: docs[0]._id }).lean();
  assert.equal(String(openLog.actorId), String(ids.op), "every open is logged with who opened it");

  const info = await api(`/applications/${appId}/request-info`, { method: "POST", as: "op", body: { message: "Please send a clearer copy of the TEST passport." } });
  assert.equal(info.status, 200, JSON.stringify(info.json));
  const infoPrompt = await M.Prompt.findById(info.json.data.promptId).lean();
  assert.deepEqual([infoPrompt.kind, infoPrompt.body, infoPrompt.channel, infoPrompt.status], ["vo_documents_needed", "Please send a clearer copy of the TEST passport.", "email", "open"]);
  assert.equal((await M.Application.findById(appId).lean()).status, "needs_info");

  const plan = await M.MembershipPlan.findOneAndUpdate(
    { workspaceId: ids.wsId, name: "TEST VO Presence" },
    { $setOnInsert: { type: "virtual_office", price: 1000 } },
    { upsert: true, new: true },
  ).lean();
  assert.equal((await api(`/applications/${appId}/approve`, { method: "POST", body: { startDate: ymd(10), planId: "nope" } })).status, 400, "the plan is checked");
  const approved = await api(`/applications/${appId}/approve`, { method: "POST", as: "op", body: { planId: String(plan._id), startDate: ymd(10) } });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  const m = await M.Membership.findById(approved.json.data.membershipId).lean();
  assert.deepEqual([String(m.planId), String(m.contactId), String(m.companyId), m.status], [String(plan._id), approved.json.data.contactId, approved.json.data.companyId, "active"]);
  assert.equal((await M.Company.findById(approved.json.data.companyId).lean()).name, "TEST VO Ltd");
  const welcome = await M.Prompt.findById(approved.json.data.promptId).lean();
  assert.equal(welcome.kind, "vo_welcome");
  assert.match(welcome.body, /TEST VO Ltd/);
  assert.match(welcome.body, /forward/);
  const closed = await api(`/applications/${appId}`, { method: "PATCH", body: { status: "rejected" } });
  assert.deepEqual([closed.status, closed.json.code], [409, "APPLICATION_CLOSED"]);
  assert.equal((await api(`/applications/${appId}/approve`, { method: "POST", body: { planId: String(plan._id), startDate: ymd(10) } })).json.code, "APPLICATION_CLOSED");
  assert.equal(mail.length, mailBefore, "approving sends nothing");

  // Rejected: notes, nothing sent; documents deleted 90 days after rejection.
  const second = await postApplication({ ...VO_FIELDS, email: "second@r1209.test", br_number: "", company_name: "TEST Two Ltd" }, VO_FILES.slice(0, 3));
  assert.equal(second.status, 201, JSON.stringify(second.json));
  const rej = await api(`/applications/${second.json.data.id}`, { method: "PATCH", body: { status: "rejected", notes: "TEST reason" } });
  assert.deepEqual([rej.json.data.status, rej.json.data.notes], ["rejected", "TEST reason"]);
  const { runApplicationRetention } = await import("../src/services/applications.service.js");
  assert.deepEqual(await runApplicationRetention(new Date(Date.now() + 89 * DAY)), { applications: 0, documents: 0 });
  assert.deepEqual(await runApplicationRetention(new Date(Date.now() + 91 * DAY)), { applications: 1, documents: 3 });
  assert.equal(await M.Document.countDocuments({ applicationId: second.json.data.id }), 0);
  assert.equal(await mongoose.connection.db.collection("privateFiles.files").countDocuments(), 4, "only the approved application's files are left");
  assert.ok((await M.Application.findById(second.json.data.id).lean()).documentsDeletedAt);
  assert.deepEqual(await runApplicationRetention(new Date(Date.now() + 365 * DAY)), { applications: 0, documents: 0 }, "approved and live: kept");
  assert.equal(mail.length, mailBefore);
});

test("F referrals: code and link, settings, attribution of new contacts only, self-referral, discount check and use, KPI", { skip }, async () => {
  const referrer = await M.Contact.create({ workspaceId: ids.wsId, firstName: "TEST", lastName: "Referrer", email: "referrer@r1209.test", ownerId: ids.admin });
  let card = await api(`/contacts/${referrer._id}/referral`, { as: "ro" });
  assert.deepEqual([card.json.data.code, card.json.data.link, card.json.data.referred], [null, null, []]);
  assert.equal((await api(`/contacts/${referrer._id}/referral`, { method: "POST", as: "ro" })).status, 403);
  card = await api(`/contacts/${referrer._id}/referral`, { method: "POST", as: "op" });
  const code = card.json.data.code;
  assert.match(code, /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{7}$/);
  assert.equal(card.json.data.link, `https://site.test/?ref=${code}`);
  assert.equal((await api(`/contacts/${referrer._id}/referral`, { method: "POST" })).json.data.code, code, "idempotent");

  assert.deepEqual((await api("/referrals/settings", { as: "ro" })).json.data, { discountPercent: 0 });
  for (const v of [150, 5.5, "10"]) assert.equal((await api("/referrals/settings", { method: "PATCH", body: { discountPercent: v } })).status, 400);
  assert.equal((await api("/referrals/settings", { method: "PATCH", as: "op", body: { discountPercent: 10 } })).status, 403);

  const check = async (c, email) => {
    const q = new URLSearchParams({ code: c, email }).toString();
    const res = await realFetch(`${base}/webhooks/banyan-referral-check?${q}`, { headers: { "X-Banyan-Token": process.env.BANYAN_CRM_TOKEN, "X-Banyan-Signature": sign(Buffer.from(q)) } });
    return { status: res.status, json: await res.json() };
  };
  assert.deepEqual((await check(code, "friend@r1209.test")).json.data, { valid: false, discountPercent: 0 }, "no discount while the setting is 0");
  assert.equal((await api("/referrals/settings", { method: "PATCH", body: { discountPercent: 10 } })).json.data.discountPercent, 10);

  // A new contact from a tour request with ?ref= is attributed; an existing one isn't.
  const tour = await wpPost("banyan-tours", { name: "TEST Friend", email: "friend@r1209.test", interest: "hot_desk", preferred_date: ymd(5), preferred_time: "morning", consent: true, ref: code.toLowerCase() });
  assert.equal(tour.status, 201, JSON.stringify(tour.json));
  const friend = await M.Contact.findById(tour.json.data.contactId).lean();
  assert.equal(String(friend.referredBy), String(referrer._id));
  assert.ok(friend.referredAt);
  assert.equal(await M.Activity.countDocuments({ type: "referral", $or: [{ contactId: friend._id }, { contactId: referrer._id }] }), 2, "a timeline entry on both");
  const existing = await M.Contact.findOne({ email: "walker@r1209.test" }).lean();
  await wpPost("banyan-tours", { name: "TEST Walker", email: "walker@r1209.test", interest: "hot_desk", preferred_date: ymd(6), preferred_time: "morning", consent: true, ref: code });
  assert.equal((await M.Contact.findById(existing._id).lean()).referredBy, null, "existing contacts aren't referred");
  const { attributeReferral } = await import("../src/services/referral.service.js");
  assert.equal(await attributeReferral(ids.wsId, referrer, code), null, "self-referral is ignored");
  await wpPost("banyan-tours", { name: "TEST Stranger", email: "stranger@r1209.test", interest: "other", preferred_date: ymd(5), preferred_time: "morning", consent: true, ref: "ZZZZZZZ" });
  assert.equal((await M.Contact.findOne({ email: "stranger@r1209.test" }).lean()).referredBy, null, "unknown code ignored");

  card = await api(`/contacts/${referrer._id}/referral`);
  assert.equal(card.json.data.referred.length, 1);
  assert.deepEqual([card.json.data.referred[0].contact.email, card.json.data.referred[0].firstPurchaseAt, card.json.data.referred[0].discountUsedAt], ["friend@r1209.test", null, null]);
  assert.equal((await api(`/contacts/${friend._id}/referral`)).json.data.referredBy.email, "referrer@r1209.test");

  // Discount check for WordPress.
  assert.equal((await realFetch(`${base}/webhooks/banyan-referral-check?code=${code}&email=x@y.test`, { headers: { "X-Banyan-Token": "wrong" } })).status, 401);
  assert.deepEqual((await check(code, "friend@r1209.test")).json.data, { valid: true, discountPercent: 10 });
  assert.deepEqual((await check(code, "brand-new@r1209.test")).json.data, { valid: true, discountPercent: 10 });
  assert.equal((await check(code, "referrer@r1209.test")).json.data.valid, false, "not on your own code");
  assert.equal((await check("ABCDEFG", "brand-new@r1209.test")).json.data.valid, false);
  const { markReferralDiscountUsed } = await import("../src/services/referral.service.js");
  await markReferralDiscountUsed(ids.wsId, friend._id);
  assert.equal((await check(code, "friend@r1209.test")).json.data.valid, false, "used once");
  const buyer = await M.Contact.create({ workspaceId: ids.wsId, firstName: "TEST", lastName: "Buyer", email: "buyer@r1209.test", ownerId: ids.admin });
  await M.Deal.create({ workspaceId: ids.wsId, title: "TEST day pass", contactId: buyer._id, pipelineId: new mongoose.Types.ObjectId(), stageId: new mongoose.Types.ObjectId(), ownerId: ids.admin, value: 100, productType: "day_pass", status: "won", closedAt: new Date() });
  assert.equal((await check(code, "buyer@r1209.test")).json.data.valid, false, "already a customer");

  // WordPress booking payload: top-level ref and the discount flag, kept out of the booking's WordPress copy.
  const { mapWpPayload } = await import("../src/services/wpRoomBooking.service.js");
  const mapped = mapWpPayload({ ref: code, referral_discount_applied: true, booking: { ref: "BNY-TESTREF", status: "paid", room_key: "small", date: ymd(2), start_time: "10:00", end_time: "11:00" }, customer: { first_name: "TEST", email: "new@r1209.test" }, payment: {} });
  assert.deepEqual([mapped.contactDetails.ref, mapped.referralDiscountApplied], [code, true]);
  assert.equal(mapped.wp.ref, "BNY-TESTREF", "wp.ref stays the booking reference");
  assert.ok(!Object.keys(mapped.wp).some((k) => /referral/i.test(k)), "no new keys on the booking's WordPress copy");

  // KPI referral table counts referredBy.
  const plan = await M.MembershipPlan.findOne({ name: "Hot desk" }).lean();
  await M.Membership.create({ workspaceId: ids.wsId, contactId: friend._id, planId: plan._id, status: "active", startAt: new Date() });
  const month = today.slice(0, 7);
  const kpis = await api(`/reports/kpis?from=${month}&to=${month}`);
  assert.equal(kpis.status, 200, JSON.stringify(kpis.json));
  assert.ok(kpis.json.data.referralRate.some((r) => r.referred > 0), JSON.stringify(kpis.json.data.referralRate));
});

test("G rules list the three manual kinds; migration: tour statuses, templates linked, dry run writes nothing", { skip }, async () => {
  const rules = (await api("/prompts/rules")).json.data.rules;
  for (const kind of ["tour_confirmation", "vo_welcome", "vo_documents_needed"]) {
    const r = rules.find((x) => x.kind === kind);
    assert.ok(r, kind);
    assert.equal(r.automatic, false);
  }
  const legacyPast = await M.CalendarEvent.collection.insertOne({ workspaceId: ids.wsId, type: "tour", title: "TEST old tour", status: "scheduled", startAt: new Date(Date.now() - 5 * DAY), endAt: new Date(Date.now() - 5 * DAY + 1800000), metadata: { interest: "hot_desk" } });
  const legacyFuture = await M.CalendarEvent.collection.insertOne({ workspaceId: ids.wsId, type: "tour", title: "TEST future tour", status: "scheduled", startAt: new Date(Date.now() + 5 * DAY), endAt: new Date(Date.now() + 5 * DAY + 1800000), metadata: {} });
  const meeting = await M.CalendarEvent.create({ workspaceId: ids.wsId, type: "meeting", title: "TEST meeting", status: "scheduled", startAt: new Date(), endAt: new Date(Date.now() + 3600000) });
  const migration = await import("../src/migrations/20261209-round.js");
  const lines = [];
  const templatesBefore = await M.Template.countDocuments();
  await migration.up({ apply: false, log: (l) => lines.push(l) });
  assert.equal(await M.Template.countDocuments(), templatesBefore, "dry run writes nothing");
  assert.equal((await M.CalendarEvent.findById(legacyPast.insertedId).lean()).status, "scheduled");
  assert.ok(lines.some((l) => /would set 1 to done, 1 to confirmed/.test(l)), lines.join("\n"));
  await migration.up({ apply: true, log: () => {} });
  const past = await M.CalendarEvent.findById(legacyPast.insertedId).lean();
  assert.deepEqual([past.status, past.source, past.interest], ["done", "crm", "hot_desk"]);
  assert.equal((await M.CalendarEvent.findById(legacyFuture.insertedId).lean()).status, "confirmed");
  assert.equal((await M.CalendarEvent.findById(meeting._id).lean()).status, "scheduled", "other events untouched");
  const ws = await M.Workspace.findById(ids.wsId).lean();
  for (const [kind, name, category] of [["tour_confirmation", "Tour confirmation", "follow_up"], ["vo_welcome", "Virtual Office welcome", "virtual_office"], ["vo_documents_needed", "Virtual Office: documents needed", "virtual_office"]]) {
    const t = await M.Template.findOne({ workspaceId: ids.wsId, name }).lean();
    assert.equal(t.category, category);
    assert.equal(ws.settings.prompts[kind].templateId, String(t._id));
  }
  await migration.up({ apply: true, log: () => {} });
  assert.equal(await M.Template.countDocuments(), templatesBefore + 3, "re-running adds nothing");
  // The two VO kinds share a category but each uses its own template.
  const { buildDraft } = await import("../src/services/prompts.service.js");
  const c = { firstName: "TEST" };
  assert.equal((await buildDraft(ids.wsId, "vo_welcome", c)).subject, "Welcome to Banyan Workspace");
  assert.equal((await buildDraft(ids.wsId, "vo_documents_needed", c)).subject, "Your Virtual Office application");
});
