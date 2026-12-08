/*
 * Round 30 Nov: meeting-room hours on plans and memberships (allowance sync), team membership filter,
 * Venue Hire stage merge migration, won stage on a won deal, customer emails on the Emails tab.
 *   TEST_MONGODB_URI=mongodb://127.0.0.1:27017/banyan_r30_test node --test tests/round-2026-11-30.test.js
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";

process.env.JWT_ACCESS_SECRET ||= "r30-access";
process.env.JWT_REFRESH_SECRET ||= "r30-refresh";
process.env.MONGODB_URI ||= process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:1/unused";
process.env.INTEGRATION_TOKEN_ENCRYPTION_KEY = "d".repeat(64);
process.env.BANYAN_BOOKING_SYNC_MINUTES = "0";

const { validateMembership, validateMembershipPlan } = await import("../src/utils/membershipValidation.js");

test("A1 meetingRoomHours: 0 to 500 in half-hour steps", () => {
  const bad = (fn, p) => assert.throws(() => fn(p), (e) => e.statusCode === 422 && e.code === "INVALID_MEMBERSHIP" && e.message === "Meeting room hours must be a number from 0 to 500.", JSON.stringify(p));
  for (const fn of [validateMembership, validateMembershipPlan]) {
    for (const h of [-0.5, 500.5, 2.25, "x", null, ""]) bad(fn, { meetingRoomHours: h });
    for (const h of [0, 0.5, 10, 499.5, 500, "7.5"]) fn({ meetingRoomHours: h });
  }
});

/* ---------- integration ---------- */
const realFetch = globalThis.fetch;
const sentMail = [];
let gmailN = 0;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url || String(input));
  if (url.hostname === "gmail.googleapis.com") {
    sentMail.push(Buffer.from(JSON.parse(init.body).raw, "base64url").toString("utf8"));
    gmailN++;
    return new Response(JSON.stringify({ id: `gm${gmailN}`, threadId: `th${gmailN}` }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return realFetch(input, init);
};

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
  for (const n of ["User", "Workspace", "Contact", "Company", "Membership", "MembershipPlan", "Integration", "Message", "Conversation", "Activity", "Deal", "Pipeline", "PipelineStage", "Task", "DayPassEntry"])
    M[n] = (await import(`../src/models/${n}.js`))[n];
  const wsId = new mongoose.Types.ObjectId();
  const admin = await M.User.create({ workspaceId: wsId, name: "Felicia", email: "felicia@r30.test", passwordHash: "x", role: "admin" });
  const op = await M.User.create({ workspaceId: wsId, name: "Jojo", email: "jojo@r30.test", passwordHash: "x", role: "operator" });
  await M.Workspace.create({ _id: wsId, name: "Banyan", slug: "r30-test", createdBy: admin._id });
  const company = await M.Company.create({ workspaceId: wsId, name: "Acme Team", meetingRoomCreditHours: 4, ownerId: admin._id, createdBy: admin._id });
  const lead = await M.Contact.create({ workspaceId: wsId, firstName: "Lena", lastName: "Lead", email: "lena@r30.test", companyId: company._id, ownerId: admin._id });
  const solo = await M.Contact.create({ workspaceId: wsId, firstName: "Fred", lastName: "Freelance", email: "fred@r30.test", ownerId: admin._id });
  const plan = await M.MembershipPlan.create({ workspaceId: wsId, name: "Private office", meetingRoomHours: 10 });
  await M.Integration.create({ workspaceId: wsId, provider: "gmail", status: "connected", accessTokenEncrypted: encryptIntegrationToken("fake"), config: { email: "info@banyan.test" } });
  Object.assign(ids, { wsId, admin: admin._id, company: company._id, lead: lead._id, solo: solo._id, plan: plan._id });
  tokens.admin = signAccessToken(admin);
  tokens.op = signAccessToken(op);
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});
after(async () => {
  if (skip) return;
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
const allowance = async (Model, id) => (await M[Model].findById(id).lean()).meetingRoomCreditHours;

test("A1 plans and memberships save meetingRoomHours; bad values are 422", { skip }, async () => {
  const p = await api("/membership-plans", { method: "POST", body: { name: "Hot desk", meetingRoomHours: 2.5 } });
  assert.equal(p.status, 201, JSON.stringify(p.json));
  assert.equal(p.json.data.meetingRoomHours, 2.5);
  const badPlan = await api(`/membership-plans/${p.json.data._id}`, { method: "PATCH", body: { meetingRoomHours: 2.25 } });
  assert.equal(badPlan.status, 422);
  assert.equal(badPlan.json.message, "Meeting room hours must be a number from 0 to 500.");
  const badM = await api("/memberships", { method: "POST", body: { contactId: String(ids.solo), meetingRoomHours: 501 } });
  assert.equal(badM.status, 422);
  assert.equal(badM.json.code, "INVALID_MEMBERSHIP");
});

test("A2 allowance follows live memberships; manual allowance kept when no hours; timeline logged", { skip }, async () => {
  const base0 = { contactId: String(ids.lead), companyId: String(ids.company) };
  // No hours anywhere: manual allowance (4) stays.
  const zero = await api("/memberships", { method: "POST", body: { ...base0, meetingRoomHours: 0 } });
  assert.equal(zero.status, 201);
  assert.equal(await allowance("Company", ids.company), 4);

  const a = await api("/memberships", { method: "POST", body: { ...base0, planId: String(ids.plan), seats: 5, meetingRoomHours: 10, status: "active" } });
  assert.equal(a.status, 201, JSON.stringify(a.json));
  assert.equal(await allowance("Company", ids.company), 10, "team membership: company holds the allowance");
  assert.equal(await allowance("Contact", ids.lead), 0, "the main contact is not the holder");
  const act = await M.Activity.findOne({ companyId: ids.company, "metadata.trigger": "membership" }).sort({ _id: -1 }).lean();
  assert.equal(act.subject, "Meeting room allowance: 4 h → 10 h (membership Private office)");
  assert.deepEqual([act.metadata.before, act.metadata.after, act.type], [4, 10, "company_updated"]);

  const b = await api("/memberships", { method: "POST", body: { ...base0, meetingRoomHours: 5.5, status: "trial" } });
  assert.equal(await allowance("Company", ids.company), 15.5);
  await api(`/memberships/${b.json.data._id}`, { method: "PATCH", body: { status: "paused" } });
  assert.equal(await allowance("Company", ids.company), 15.5, "paused still counts");
  await api(`/memberships/${a.json.data._id}`, { method: "PATCH", body: { status: "cancelled" } });
  assert.equal(await allowance("Company", ids.company), 5.5);
  const del = await api(`/memberships/${b.json.data._id}`, { method: "DELETE" });
  assert.equal(del.status, 200);
  assert.equal(await allowance("Company", ids.company), 0, "last live hours removed -> 0");
  const subjects = (await M.Activity.find({ companyId: ids.company, "metadata.trigger": "membership" }).sort({ _id: 1 }).lean()).map((x) => x.subject);
  assert.deepEqual(subjects, [
    "Meeting room allowance: 4 h → 10 h (membership Private office)",
    "Meeting room allowance: 10 h → 15.5 h",
    "Meeting room allowance: 15.5 h → 5.5 h (membership Private office)",
    "Meeting room allowance: 5.5 h → 0 h",
  ]);

  // Freelancer: the contact is the holder.
  const solo = await api("/memberships", { method: "POST", body: { contactId: String(ids.solo), meetingRoomHours: 3 } });
  assert.equal(solo.status, 201);
  assert.equal(await allowance("Contact", ids.solo), 3);
  // Moving it to the company: contact back to 0, company recalculated.
  await api(`/memberships/${solo.json.data._id}`, { method: "PATCH", body: { companyId: String(ids.company) } });
  assert.equal(await allowance("Contact", ids.solo), 0);
  assert.equal(await allowance("Company", ids.company), 3);
});

test("B GET /memberships?companyId= works for an operator and populates the company name", { skip }, async () => {
  const r = await api(`/memberships?companyId=${ids.company}`, { as: "op" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const items = r.json.data.items || r.json.data;
  assert.ok(items.length >= 1);
  assert.ok(items.every((m) => m.companyId?.name === "Acme Team"));
  const none = await api(`/memberships?companyId=${new mongoose.Types.ObjectId()}`, { as: "op" });
  assert.equal((none.json.data.items || none.json.data).length, 0);
});

/* ---------- C: Venue Hire migration and won stage ---------- */
async function venueHire() {
  const pipeline = await M.Pipeline.create({ workspaceId: ids.wsId, name: "Venue Hire Pipeline", key: "venue-hire", isActive: true, ownerId: ids.admin });
  const mk = (name, key, sortOrder, extra = {}) => M.PipelineStage.create({ workspaceId: ids.wsId, pipelineId: pipeline._id, name, key, sortOrder, isActive: true, probability: 0, ...extra });
  const s = {};
  // The production layout: two overlapping sets with duplicate sort orders.
  s.enquiry = await mk("Enquiry", "enquiry", 0);
  s.quote = await mk("Quote", "quote", 1, { probability: 15 });
  s.avail = await mk("Availability Confirmed", "availability-confirmed", 1);
  s.agreement = await mk("Agreement", "agreement", 2, { probability: 30 });
  s.viewing = await mk("Viewing", "viewing", 2);
  s.deposit = await mk("Deposit", "deposit", 3, { isClosedWon: true, probability: 45 });
  s.quoteSent = await mk("Quote Sent", "quote-sent", 3, { followUp: { enabled: true, dueInDays: 3, title: "Quote follow-up: {deal}" } });
  s.signed = await mk("Agreement Signed", "agreement-signed", 4);
  s.invoice = await mk("Deposit Invoice Sent", "deposit-invoice-sent", 5);
  s.received = await mk("Deposit Received", "deposit-received", 6);
  s.event = await mk("Event Confirmed", "event-confirmed", 7, { probability: 100 });
  return { pipeline, s };
}

test("C migration 20261130-venue-hire-stages: agreed order, Deposit Received won, three merges, quiet, idempotent", { skip }, async () => {
  const { pipeline, s } = await venueHire();
  const deal = (n, title, stageId, extra = {}) => ({ workspaceId: ids.wsId, pipelineId: pipeline._id, stageId, title, dealNumber: n, ownerId: ids.admin, contactId: ids.solo, status: "open", createdAt: new Date(), updatedAt: new Date(), ...extra });
  await M.Deal.collection.insertMany([
    deal(9001, "TEST Gala", s.quote._id),
    deal(9002, "TEST Other", s.enquiry._id),
    deal(9003, "TEST Signed", s.agreement._id),
    deal(9004, "TEST Paid", s.deposit._id),
  ]);
  const m = await import("../src/migrations/20261130-venue-hire-stages.js");
  const lines = [];
  const tasksBefore = await M.Task.countDocuments();
  await m.up({ apply: false, log: (l) => lines.push(l) });
  const report = lines.join("\n");
  const has = (text, part) => assert.ok(text.includes(part), `missing: ${part}\n${text}`);
  has(report, 'would move 1 deal(s) from "Quote" to "Quote Sent":');
  has(report, "- #9001: TEST Gala");
  has(report, 'would move 1 deal(s) from "Agreement" to "Agreement Signed":');
  has(report, 'would move 1 deal(s) from "Deposit" to "Deposit Received":');
  has(report, "deals moved in total: 3");
  assert.doesNotMatch(report, /@/, "no emails in the report");
  assert.doesNotMatch(report, /REVIEW/);
  assert.equal(await M.Deal.countDocuments({ stageId: s.quote._id }), 1, "dry run wrote nothing");
  assert.equal((await M.PipelineStage.findById(s.quote._id)).isActive, true);

  await m.up({ apply: true, log: () => {} });
  const stageOf = async (n) => String((await M.Deal.findOne({ dealNumber: n }).lean()).stageId);
  assert.equal(await stageOf(9001), String(s.quoteSent._id));
  assert.equal(await stageOf(9003), String(s.signed._id));
  assert.equal(await stageOf(9004), String(s.received._id));
  assert.equal(await stageOf(9002), String(s.enquiry._id));
  const subjects = (await M.Activity.find({ "metadata.migration": m.id }).lean()).map((a) => a.subject).sort();
  assert.deepEqual(subjects, ["Stage: Agreement → Agreement Signed (stages merged)", "Stage: Deposit → Deposit Received (stages merged)", "Stage: Quote → Quote Sent (stages merged)"]);
  assert.equal(await M.Task.countDocuments(), tasksBefore, "no follow-up task fired");
  const stages = await M.PipelineStage.find({ pipelineId: pipeline._id }).lean();
  const by = Object.fromEntries(stages.map((x) => [x.key, x]));
  assert.deepEqual([by.quote.isActive, by.agreement.isActive, by.deposit.isActive, by.deposit.isClosedWon], [false, false, false, false]);
  assert.deepEqual(
    stages.filter((x) => x.isActive).sort((a, b) => a.sortOrder - b.sortOrder).map((x) => `${x.sortOrder}:${x.name}:${x.probability}`),
    ["0:Enquiry:10", "1:Availability Confirmed:20", "2:Viewing:30", "3:Quote Sent:40", "4:Event Confirmed:60", "5:Agreement Signed:70", "6:Deposit Invoice Sent:80", "7:Deposit Received:100"],
  );
  assert.deepEqual(stages.filter((x) => x.isClosedWon).map((x) => x.key), ["deposit-received"]);
  assert.deepEqual(by["quote-sent"].followUp, { enabled: true, dueInDays: 3, title: "Quote follow-up: {deal}" }, "follow-up setting kept");

  const again = [];
  await m.up({ apply: true, log: (l) => again.push(l) });
  has(again.join("\n"), "deals moved in total: 0");
  has(again.join("\n"), "already inactive");
  assert.equal(await M.Activity.countDocuments({ "metadata.migration": m.id }), 3);

  // C6: PATCH stageId to the won stage on an already-won deal is accepted.
  await M.Deal.collection.updateOne({ dealNumber: 9002 }, { $set: { status: "won", metadata: { paymentReceivedConfirmed: true } } });
  const won = await M.Deal.findOne({ dealNumber: 9002 }).lean();
  const r = await api(`/deals/${won._id}`, { method: "PATCH", body: { stageId: String(by["deposit-received"]._id) } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const after = await M.Deal.findById(won._id).lean();
  assert.deepEqual([String(after.stageId), after.status], [String(by["deposit-received"]._id), "won"]);
});

/* ---------- E: customer emails on the Emails tab ---------- */
test("E day pass and renewal emails create a Conversation + Message with the Gmail id", { skip }, async () => {
  const r = await api(`/contacts/${ids.solo}/day-passes/email-balance`, { method: "POST" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const msg = await M.Message.findOne({ "metadata.trigger": "day_pass_balance" }).lean();
  assert.ok(msg, "message saved");
  assert.match(msg.metadata.gmailMessageId, /^gm\d+$/);
  assert.equal(msg.direction, "outbound");
  const conv = await M.Conversation.findById(msg.conversationId).lean();
  assert.deepEqual([String(conv.contactId), conv.channel, conv.externalThreadId], [String(ids.solo), "email", msg.metadata.gmailThreadId]);
  const act = await M.Activity.findOne({ contactId: ids.solo, "metadata.trigger": "day_pass_balance" }).lean();
  assert.equal(act.metadata.gmailMessageId, msg.metadata.gmailMessageId);
  const related = await api(`/contacts/${ids.solo}/related`);
  if (related.status === 200) assert.ok((related.json.data.sections.emails.items || related.json.data.sections.emails).length >= 1, "on the Emails tab");

  // Renewal reminder (Virtual Office plan, 30 days out). Since 8 Dec automatic renewal emails are off
  // unless the workspace turns them on.
  await M.Workspace.updateOne({ _id: ids.wsId }, { $set: { "settings.automaticRenewalEmails": true } });
  const vo =await M.MembershipPlan.create({ workspaceId: ids.wsId, name: "Virtual Office" });
  const { hkParts } = await import("../src/utils/hkTime.js");
  const p = hkParts(new Date());
  const endAt = new Date(Date.UTC(p.year, p.month - 1, p.day + 30));
  await M.Membership.collection.insertOne({ workspaceId: ids.wsId, contactId: ids.lead, planId: vo._id, status: "active", endAt, meetingRoomHours: 0, metadata: {} });
  const { runMembershipRenewalJobs } = await import("../src/services/membershipRenewalJobs.service.js");
  await runMembershipRenewalJobs();
  const ren = await M.Message.findOne({ "metadata.trigger": "membership_renewal_reminder" }).lean();
  assert.ok(ren, "renewal reminder saved");
  assert.equal(String((await M.Conversation.findById(ren.conversationId).lean()).contactId), String(ids.lead));
});

test("Plans migration 20261202-membership-plans: creates Banyan's plans, skips existing names, idempotent", { skip }, async () => {
  await M.MembershipPlan.create({ workspaceId: ids.wsId, name: "TEST QA plan", isActive: false });
  await M.MembershipPlan.create({ workspaceId: ids.wsId, name: "Dedicated Desk", price: 1 }); // existing: kept as is
  await M.MembershipPlan.create({ workspaceId: ids.wsId, name: "Hot Desk - Part time", price: 2 }); // "-" counts as "–"
  const m = await import("../src/migrations/20261202-membership-plans.js");
  const dry = [];
  await m.up({ apply: false, log: (l) => dry.push(l) });
  assert.equal(await M.MembershipPlan.countDocuments({ name: "Hot Desk – Full time" }), 0, "dry run wrote nothing");
  await m.up({ apply: true, log: () => {} });
  await m.up({ apply: true, log: () => {} });
  const plans = await M.MembershipPlan.find({ workspaceId: ids.wsId }).lean();
  const by = Object.fromEntries(plans.map((p) => [p.name, p]));
  assert.equal(by["Dedicated Desk"].price, 1, "existing plan untouched");
  assert.equal(by["TEST QA plan"].isActive, false);
  assert.ok(!by["Hot Desk – Part time"], "dash variant counted as existing");
  const vp = by["Virtual Office – Presence"];
  assert.deepEqual([vp.type, vp.price, vp.meetingRoomHours, vp.currency, vp.billingInterval, vp.isActive], ["virtual_office", 1588, 4, "HKD", "monthly", true]);
  assert.equal(plans.filter((p) => p.name === "Hot Desk – Full time").length, 1, "idempotent");
  assert.ok(!by["Private Office"], "case-insensitive: the fixture's \"Private office\" counts as existing");
});
