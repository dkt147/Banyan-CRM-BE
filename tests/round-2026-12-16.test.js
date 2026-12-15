/*
 * Round 16 Dec: meetingRoomHours per row in the member import; copy of customer emails to up to 3 addresses.
 * Gmail is faked; any other outside call fails. TEST records only.
 *   TEST_MONGODB_URI=mongodb://127.0.0.1:27017/banyan_r1216_test node --test tests/round-2026-12-16.test.js
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";

process.env.JWT_ACCESS_SECRET ||= "r1216-access";
process.env.JWT_REFRESH_SECRET ||= "r1216-refresh";
process.env.MONGODB_URI ||= process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:1/unused";
process.env.INTEGRATION_TOKEN_ENCRYPTION_KEY = "e".repeat(64);
process.env.BANYAN_BOOKING_SYNC_MINUTES = "0";

const { rowMeetingRoomHours } = await import("../src/services/memberImport.service.js");
const { emailCopySettings } = await import("../src/services/mail.service.js");

test("unit: row meeting room hours and reading the old single copy address", () => {
  for (const v of [undefined, null, "", "  "]) assert.equal(rowMeetingRoomHours(v), null);
  for (const [v, n] of [[0, 0], [24, 24], [0.5, 0.5], ["7.5", 7.5], [1000, 1000]]) assert.equal(rowMeetingRoomHours(v), n);
  for (const v of [2.3, -0.5, 1000.5, "x", true, {}, [], NaN])
    assert.throws(() => rowMeetingRoomHours(v), (e) => e.message === "Meeting room hours must be a number from 0 to 1000 (whole or .5).", String(v));

  assert.deepEqual(emailCopySettings({ emailCopy: { enabled: true, address: "Old@R1216.test", mode: "bcc" } }),
    { enabled: true, addresses: ["old@r1216.test"], address: "old@r1216.test", mode: "bcc", includeManual: false });
  assert.deepEqual(emailCopySettings({}), { enabled: false, addresses: [], address: null, mode: "cc", includeManual: false });
});

/* ---------- fakes ---------- */
const realFetch = globalThis.fetch;
const mail = [];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url || String(input));
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  if (url.hostname === "gmail.googleapis.com") {
    mail.push(Buffer.from(JSON.parse(init.body).raw, "base64url").toString("utf8"));
    return new Response(JSON.stringify({ id: `gm${mail.length}`, threadId: `th${mail.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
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
  for (const n of ["User", "Workspace", "Contact", "Company", "Membership", "MembershipPlan", "Integration", "Activity", "AuditLog"])
    M[n] = (await import(`../src/models/${n}.js`))[n];
  const wsId = new mongoose.Types.ObjectId();
  const admin = await M.User.create({ workspaceId: wsId, name: "Felicia", email: "felicia@r1216.test", passwordHash: "x", role: "admin" });
  await M.Workspace.create({ _id: wsId, name: "Banyan", slug: "r1216-test", createdBy: admin._id });
  await M.Integration.create({ workspaceId: wsId, provider: "gmail", status: "connected", accessTokenEncrypted: encryptIntegrationToken("fake"), config: { email: "info@banyan.test" } });
  Object.assign(ids, { wsId, admin: admin._id });
  tokens.admin = signAccessToken(admin);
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
const api = async (path, { method = "GET", body } = {}) => {
  const res = await realFetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${tokens.admin}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};

test("1 import: meetingRoomHours replaces the 2-per-desk rule; invalid is an error; dry run equals the real run", { skip }, async () => {
  await M.MembershipPlan.create({ workspaceId: ids.wsId, name: "Private Office", type: "private_office", price: 0 });
  await M.MembershipPlan.create({ workspaceId: ids.wsId, name: "Hot desk", type: "membership", price: 2500, meetingRoomHours: 2 });
  const rows = [
    { row: 2, firstName: "TEST", lastName: "Given", email: "given@r1216.test", company: "TEST Given Ltd", plan: "Private Office", startDate: "2026-01-01", seats: 6, meetingRoomHours: 24 },
    { row: 3, firstName: "TEST", lastName: "Rule", email: "rule@r1216.test", company: "TEST Rule Ltd", plan: "Private Office", startDate: "2026-01-01", seats: 6 },
    { row: 4, firstName: "TEST", lastName: "Bad", email: "bad@r1216.test", plan: "Private Office", startDate: "2026-01-01", seats: 6, meetingRoomHours: 2.3 },
    { row: 5, firstName: "TEST", lastName: "Null", email: "null@r1216.test", plan: "Hot desk", startDate: "2026-01-01", meetingRoomHours: null },
    { row: 6, firstName: "TEST", lastName: "Zero", email: "zero@r1216.test", plan: "Hot desk", startDate: "2026-01-01", meetingRoomHours: "0" },
  ];
  const counts = () => Promise.all(["Contact", "Company", "Membership", "Activity"].map((n) => M[n].countDocuments({ workspaceId: ids.wsId })));
  const beforeCounts = await counts();
  const dry = await api("/imports/members", { method: "POST", body: { dryRun: true, rows } });
  assert.equal(dry.status, 200, JSON.stringify(dry.json));
  assert.deepEqual(await counts(), beforeCounts, "a dry run writes nothing");
  const real = await api("/imports/members", { method: "POST", body: { dryRun: false, rows } });
  assert.deepEqual(real.json.data.summary, dry.json.data.summary);
  assert.deepEqual(real.json.data.results.map((r) => [r.status, r.message]), dry.json.data.results.map((r) => [r.status, r.message]));
  assert.deepEqual(real.json.data.summary, { rows: 5, contactsCreated: 4, contactsMatched: 0, companiesCreated: 2, companiesMatched: 0, membershipsCreated: 4, skipped: 0, errors: 1 });
  const bad = real.json.data.results.find((r) => r.row === 4);
  assert.deepEqual([bad.status, bad.message], ["error", "Meeting room hours must be a number from 0 to 1000 (whole or .5)."]);
  assert.equal(await M.Contact.countDocuments({ email: "bad@r1216.test" }), 0, "an invalid row writes nothing");

  const hours = async (email) => {
    const c = await M.Contact.findOne({ email }).lean();
    return (await M.Membership.findOne({ contactId: c._id }).lean()).meetingRoomHours;
  };
  assert.equal(await hours("given@r1216.test"), 24, "given hours replace 6 desks x 2");
  assert.equal(await hours("rule@r1216.test"), 12, "without it, 2 per desk");
  assert.equal(await hours("null@r1216.test"), 2, "null keeps the plan's hours");
  assert.equal(await hours("zero@r1216.test"), 0, "0 is a valid value");

  const again = await api("/imports/members", { method: "POST", body: { dryRun: false, rows: [{ ...rows[0], meetingRoomHours: 30 }] } });
  assert.deepEqual([again.json.data.results[0].status, again.json.data.results[0].message], ["skip", "Already has this membership"], "skip rule unchanged");
});

test("2 email copy: up to 3 addresses, old address field, recipients never copied, audit before and after", { skip }, async () => {
  // Stored the old way (before this round): read as a one-item list.
  await M.Workspace.updateOne({ _id: ids.wsId }, { $set: { "settings.emailCopy": { enabled: true, address: "jojo@r1216.test", mode: "cc" } } });
  let g = await api("/workspace/email-copy");
  assert.deepEqual(g.json.data, { enabled: true, addresses: ["jojo@r1216.test"], address: "jojo@r1216.test", mode: "cc", includeManual: false });

  for (const [body, message] of [
    [{ addresses: [] }, "Enter at least one email address that gets the copy."],
    [{ addresses: ["a@r1216.test", "b@r1216.test", "c@r1216.test", "d@r1216.test"] }, "Up to 3 copy addresses."],
    [{ addresses: ["a@r1216.test", "nope"] }, "nope isn't a valid email address."],
    [{ addresses: "a@r1216.test" }, "addresses must be a list of email addresses."],
    [{ address: null }, "Enter at least one email address that gets the copy."],
  ]) {
    const r = await api("/workspace/email-copy", { method: "PATCH", body });
    assert.deepEqual([r.status, r.json.code, r.json.message], [400, "INVALID_SETTINGS", message], JSON.stringify(body));
  }

  const two = await api("/workspace/email-copy", { method: "PATCH", body: { addresses: [" Jojo@R1216.test ", "info@r1216.test", "JOJO@r1216.test"] } });
  assert.equal(two.status, 200, JSON.stringify(two.json));
  assert.deepEqual([two.json.data.addresses, two.json.data.address], [["jojo@r1216.test", "info@r1216.test"], "jojo@r1216.test"], "trimmed, lowercased, duplicates removed");
  const stored = (await M.Workspace.findById(ids.wsId).lean()).settings.emailCopy;
  assert.deepEqual([stored.addresses, "address" in stored], [["jojo@r1216.test", "info@r1216.test"], false], "the old field is moved into the list");
  const audit = await M.AuditLog.findOne({ action: "email_copy.update" }).sort({ createdAt: -1 }).lean();
  assert.deepEqual([audit.before.addresses, audit.after.addresses], [["jojo@r1216.test"], ["jojo@r1216.test", "info@r1216.test"]]);

  const { sendCustomerEmail } = await import("../src/services/mail.service.js");
  const header = (raw, name) => raw.split("\r\n").find((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`)) || null;
  const contact = await M.Contact.create({ workspaceId: ids.wsId, firstName: "TEST", lastName: "Copy", email: "customer@r1216.test", ownerId: ids.admin });
  let sent = await sendCustomerEmail(ids.wsId, { contact, to: contact.email, subject: "TEST", text: "Hello", trigger: "test" });
  assert.equal(header(mail.at(-1), "Cc"), "Cc: jojo@r1216.test, info@r1216.test");
  assert.equal(sent.message.metadata.copiedTo, "jojo@r1216.test, info@r1216.test");
  sent = await sendCustomerEmail(ids.wsId, { contact, to: "jojo@r1216.test", subject: "TEST", text: "Hello", trigger: "test" });
  assert.equal(header(mail.at(-1), "Cc"), "Cc: info@r1216.test", "a copy address that is the recipient is left out");
  assert.equal(sent.message.metadata.copiedTo, "info@r1216.test");

  await api("/workspace/email-copy", { method: "PATCH", body: { mode: "bcc" } });
  await sendCustomerEmail(ids.wsId, { contact, to: contact.email, subject: "TEST", text: "Hello", trigger: "test" });
  assert.equal(header(mail.at(-1), "Bcc"), "Bcc: jojo@r1216.test, info@r1216.test");

  const old = await api("/workspace/email-copy", { method: "PATCH", body: { address: "Front@R1216.test" } });
  assert.deepEqual([old.status, old.json.data.addresses, old.json.data.address], [200, ["front@r1216.test"], "front@r1216.test"], "old { address } PATCH still works");
  const off = await api("/workspace/email-copy", { method: "PATCH", body: { enabled: false, addresses: [] } });
  assert.deepEqual([off.status, off.json.data.addresses, off.json.data.address], [200, [], null], "an empty list clears it");
});

test("migration: the single address becomes a list", { skip }, async () => {
  const migration = await import("../src/migrations/20261216-email-copy-addresses.js");
  await M.Workspace.updateOne({ _id: ids.wsId }, { $set: { "settings.emailCopy": { enabled: true, address: "Old@R1216.test", mode: "cc" } } });
  const lines = [];
  await migration.up({ apply: false, log: (l) => lines.push(l) });
  assert.match(lines.join("\n"), /would move the single address into a list in 1 workspace/);
  assert.equal((await M.Workspace.findById(ids.wsId).lean()).settings.emailCopy.address, "Old@R1216.test", "dry run writes nothing");
  await migration.up({ apply: true, log: () => {} });
  const s = (await M.Workspace.findById(ids.wsId).lean()).settings.emailCopy;
  assert.deepEqual([s.addresses, "address" in s, s.enabled], [["old@r1216.test"], false, true]);
});
