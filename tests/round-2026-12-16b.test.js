/*
 * Round 16 Dec (b): one source field with Sources tags, walk-in products, desk payments, three new
 * suggested-message kinds, dayPassDays in the member import.
 * Every outside call fails (and is counted), so nothing can reach Xero. TEST records only.
 *   TEST_MONGODB_URI=mongodb://127.0.0.1:27017/banyan_r1216b_test node --test tests/round-2026-12-16b.test.js
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";

process.env.JWT_ACCESS_SECRET ||= "r1216b-access";
process.env.JWT_REFRESH_SECRET ||= "r1216b-refresh";
process.env.MONGODB_URI ||= process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:1/unused";
process.env.INTEGRATION_TOKEN_ENCRYPTION_KEY = "e".repeat(64);
process.env.BANYAN_BOOKING_SYNC_MINUTES = "0";

const { withSourceTag, TAG_CATALOGUE } = await import("../src/utils/contactTags.js");
const { rowDayPassDays } = await import("../src/services/memberImport.service.js");
const { manualExtras } = await import("../src/services/prompts.service.js");
const { hkToday } = await import("../src/utils/hkTime.js");
const DAY = 86400000;

test("unit: source tags, dayPassDays values, receipt values", () => {
  assert.deepEqual(withSourceTag(["vip"], "phone"), ["vip", "phone_call"]);
  assert.deepEqual(withSourceTag(["vip", "phone_call"], "phone"), ["vip", "phone_call"], "no duplicate");
  assert.deepEqual(withSourceTag(["vip"], "other"), ["vip"]);
  assert.deepEqual(withSourceTag(["vip"], "Met at Jojo's party"), ["vip"], "free text: no tag");
  assert.deepEqual(withSourceTag(undefined, "website"), ["website_enquiry"]);
  for (const key of ["phone_call", "referral", "instagram", "facebook", "linkedin", "broker", "event"]) {
    const t = TAG_CATALOGUE.find((x) => x.key === key);
    assert.deepEqual([t?.group, t?.automatic], ["source", true], key);
  }

  for (const v of [undefined, null, ""]) assert.equal(rowDayPassDays(v), null);
  for (const [v, n] of [[0, 0], [7, 7], [9.5, 9.5], ["3", 3], [100, 100]]) assert.equal(rowDayPassDays(v), n);
  for (const v of [2.3, -1, 100.5, "x", true])
    assert.throws(() => rowDayPassDays(v), (e) => e.message === "Day pass days left must be a number from 0 to 100 (whole or .5).", String(v));

  assert.deepEqual(manualExtras("payment_receipt", { amount: 1200, method: "fps", description: "Half day pass", paidAt: "2026-12-15T04:00:00Z" }),
    { amount: "1,200", method: "FPS", description: "Half day pass", paidAt: "15 Dec 2026", invoiceLine: "", invoiceShort: "" });
});

/* ---------- no outside calls ---------- */
const realFetch = globalThis.fetch;
const outside = [];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url || String(input));
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  outside.push(url.hostname);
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
  for (const n of ["User", "Workspace", "Contact", "Deal", "Pipeline", "PipelineStage", "Invoice", "Payment", "Prompt", "DayPassEntry", "DayPassAccount", "Activity"])
    M[n] = (await import(`../src/models/${n}.js`))[n];
  await M.Prompt.createIndexes();
  const wsId = new mongoose.Types.ObjectId();
  const admin = await M.User.create({ workspaceId: wsId, name: "Felicia", email: "felicia@r1216b.test", passwordHash: "x", role: "admin" });
  await M.Workspace.create({ _id: wsId, name: "Banyan", slug: "r1216b-test", createdBy: admin._id });
  const p = await M.Pipeline.create({ workspaceId: wsId, name: "Transactional", key: "transactional", ownerId: admin._id });
  const stage = await M.PipelineStage.create({ workspaceId: wsId, pipelineId: p._id, name: "Enquiry", key: "enquiry", sortOrder: 0 });
  Object.assign(ids, { wsId, admin: admin._id, pipeline: String(p._id), stage: String(stage._id) });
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
const newDeal = (body) => api("/deals", { method: "POST", body: { pipelineId: ids.pipeline, stageId: ids.stage, ...body } });

test("1 source: tags follow the source, deals copy the contact's source, null clears", { skip }, async () => {
  const c = await api("/contacts", { method: "POST", body: { firstName: "TEST", lastName: "Source", email: "source@r1216b.test", tags: ["vip"], source: "whatsapp" } });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  assert.deepEqual(c.json.data.tags, ["vip", "whatsapp_lead"]);
  const id = c.json.data._id;
  const patched = await api(`/contacts/${id}`, { method: "PATCH", body: { source: "phone" } });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  assert.deepEqual(patched.json.data.tags, ["vip", "whatsapp_lead", "phone_call"], "existing tags stay");
  const again = await api(`/contacts/${id}`, { method: "PATCH", body: { source: "phone", tags: ["vip"] } });
  assert.deepEqual(again.json.data.tags, ["vip", "phone_call"], "tags sent with the source: the source tag is added to them");
  const free = await api(`/contacts/${id}`, { method: "PATCH", body: { source: "Met at a party" } });
  assert.deepEqual([free.status, free.json.data.tags], [200, ["vip", "phone_call"]], "free text: no tag, no error");
  const cat = await api("/contacts/tag-catalogue");
  assert.equal(cat.status, 200);
  assert.ok(JSON.stringify(cat.json).includes("phone_call"));

  const ref = await api("/contacts", { method: "POST", body: { firstName: "TEST", lastName: "Referred", email: "ref@r1216b.test", source: "referral" } });
  assert.deepEqual(ref.json.data.tags, ["referral"]);
  const d = await newDeal({ title: "TEST referral deal", contactId: ref.json.data._id });
  assert.equal(d.status, 201, JSON.stringify(d.json));
  assert.equal(d.json.data.source, "referral", "copied from the contact");
  const own = await newDeal({ title: "TEST own source", contactId: ref.json.data._id, source: "instagram" });
  assert.equal(own.json.data.source, "instagram", "a given source wins");
  const cleared = await api(`/deals/${d.json.data._id}`, { method: "PATCH", body: { source: null } });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.json));
  assert.equal((await M.Deal.findById(d.json.data._id).lean()).source, null);
});

test("2-3 walk-in products and a desk payment: related purchases, paid by FPS, deal won, no Xero", { skip }, async () => {
  const contact = await M.Contact.create({ workspaceId: ids.wsId, ownerId: ids.admin, firstName: "TEST", lastName: "Walkin", email: "walkin@r1216b.test" });
  ids.walkin = contact;
  const d = await newDeal({ title: "TEST half day", contactId: String(contact._id), productType: "half_day_pass", value: 120 });
  assert.equal(d.status, 201, JSON.stringify(d.json));
  const hour = await newDeal({ title: "TEST hour", contactId: String(contact._id), productType: "hour_pass", value: 50 });
  assert.equal(hour.status, 201);
  const rel = await api(`/related/contact/${contact._id}`);
  const items = rel.json.data.sections.bookings.items;
  assert.ok(items.some((i) => i.dealId === d.json.data._id && /^Half day pass/.test(i.subtitle)), JSON.stringify(items));
  assert.ok(items.some((i) => i.dealId === hour.json.data._id && /^Hour pass/.test(i.subtitle)));

  const before = outside.length;
  const inv = await api("/invoices", {
    method: "POST",
    body: { contactId: String(contact._id), dealId: d.json.data._id, description: "Half day pass", revenueType: "day_pass", subtotal: 120, tax: 0, total: 120, currency: "HKD", dueAt: new Date().toISOString(), status: "awaiting", provider: "manual", source: "desk_payment", metadata: { paymentMethod: "fps" } },
  });
  assert.equal(inv.status, 201, JSON.stringify(inv.json));
  const paid = await api(`/invoices/${inv.json.data._id}/pay`, { method: "PATCH", body: { provider: "fps", amount: 120 } });
  assert.equal(paid.status, 200, JSON.stringify(paid.json));
  assert.equal(paid.json.data.invoice.status, "paid");
  assert.deepEqual([paid.json.data.payment.provider, paid.json.data.payment.amount], ["fps", 120]);
  const deal = await M.Deal.findById(d.json.data._id).lean();
  assert.deepEqual([deal.status, deal.metadata.paymentReceivedConfirmed, deal.metadata.paymentMethod, Boolean(deal.closedAt)], ["won", true, "fps", true]);
  const list = await api(`/invoices?dealId=${d.json.data._id}`);
  assert.equal(list.json.data.items[0].paymentMethod, "fps");
  for (const provider of ["cash", "payme", "card", "bank_transfer"]) {
    const i = await M.Invoice.create({ workspaceId: ids.wsId, createdBy: ids.admin, contactId: contact._id, total: 10, currency: "HKD", status: "awaiting", provider: "manual", source: "desk_payment" });
    const r = await api(`/invoices/${i._id}/pay`, { method: "PATCH", body: { provider } });
    assert.equal(r.status, 200, provider);
  }
  const stripeTry = await M.Invoice.create({ workspaceId: ids.wsId, createdBy: ids.admin, contactId: contact._id, total: 10, currency: "HKD", status: "awaiting", provider: "manual" });
  assert.equal((await api(`/invoices/${stripeTry._id}/pay`, { method: "PATCH", body: { provider: "stripe" } })).status, 409);
  assert.equal(outside.length, before, "nothing sent to Xero or anywhere else");
  assert.equal((await M.Invoice.findById(inv.json.data._id).lean()).externalId, undefined);

  const { resolveRevenueType } = await import("../src/services/xeroSettings.service.js");
  for (const productType of ["half_day_pass", "hour_pass", "day_pass", "day_pass_package"]) {
    const deal2 = await M.Deal.create({ workspaceId: ids.wsId, title: "TEST", contactId: contact._id, pipelineId: ids.pipeline, stageId: ids.stage, ownerId: ids.admin, productType });
    assert.equal((await resolveRevenueType({ workspaceId: ids.wsId, dealId: deal2._id })).type, "day_pass", productType);
  }
});

test("4 prompts: general message and payment receipt (manual), rules list the new kinds", { skip }, async () => {
  const contact = ids.walkin;
  const deal = await M.Deal.findOne({ title: "TEST half day" }).lean();
  const g = await api("/prompts", { method: "POST", body: { kind: "general_message", contactId: String(contact._id), data: { dealId: String(deal._id) } } });
  assert.equal(g.status, 201, JSON.stringify(g.json));
  assert.equal(g.json.data.subject, "");
  assert.equal(g.json.data.body, "Hi TEST,\n\n\n\nBest regards,\nFelicia\nBanyan Workspace");
  assert.equal(g.json.data.whatsapp.text, "Hi TEST, ");
  assert.deepEqual([String(g.json.data.dealId), g.json.data.data.dealId], [String(deal._id), String(deal._id)]);

  const inv = await M.Invoice.findOne({ dealId: deal._id }).lean();
  const data = { amount: 1200, method: "fps", description: "Half day pass", invoiceId: String(inv._id), invoiceNumber: "INV-T1", paidAt: "2026-12-15T04:00:00.000Z", dealId: String(deal._id) };
  const r = await api("/prompts", { method: "POST", body: { kind: "payment_receipt", contactId: String(contact._id), data } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.data.subject, "Your receipt from Banyan Workspace");
  assert.match(r.json.data.body, /Half day pass: HK\$1,200 paid by FPS on 15 Dec 2026\nInvoice number: INV-T1/);
  assert.match(r.json.data.whatsapp.text, /HK\$1,200 paid by FPS on 15 Dec 2026 \(invoice INV-T1\)/);
  assert.equal(r.json.data.data.invoiceNumber, "INV-T1");

  const rules = await api("/prompts/rules");
  const kinds = Object.fromEntries((rules.json.data.rules || rules.json.data).map((x) => [x.kind, x]));
  assert.deepEqual([kinds.general_message?.automatic, kinds.payment_receipt?.automatic, kinds.daypass_feedback?.automatic, kinds.daypass_feedback?.enabled], [false, false, true, true]);
});

test("4 daypass_feedback: the day after the first ever visit, once per contact, not for a second visit", { skip }, async () => {
  const { runPromptRules } = await import("../src/services/prompts.service.js");
  const W = ids.wsId;
  const yesterday = hkToday(new Date(Date.now() - DAY));
  const mk = (firstName) => M.Contact.create({ workspaceId: W, ownerId: ids.admin, firstName, lastName: "Visitor", email: `${firstName.toLowerCase()}@r1216b.test` });
  const first = await mk("Newbie");
  const regular = await mk("Regular");
  const walkin = await mk("Halfday");
  await M.DayPassEntry.create({ workspaceId: W, contactId: first._id, type: "redeem", days: -1, date: yesterday });
  await M.DayPassEntry.create({ workspaceId: W, contactId: regular._id, type: "redeem", days: -1, date: hkToday(new Date(Date.now() - 40 * DAY)) });
  await M.DayPassEntry.create({ workspaceId: W, contactId: regular._id, type: "redeem", days: -1, date: yesterday });
  await M.Deal.create({ workspaceId: W, title: "TEST half day walk-in", contactId: walkin._id, pipelineId: ids.pipeline, stageId: ids.stage, ownerId: ids.admin, productType: "half_day_pass", status: "won", closedAt: new Date(Date.now() - DAY) });

  await runPromptRules(W, { kinds: ["daypass_feedback"] });
  const made = await M.Prompt.find({ kind: "daypass_feedback" }).lean();
  assert.deepEqual(made.map((p) => String(p.contactId)).sort(), [String(first._id), String(walkin._id)].sort(), "not for a second visit");
  const p = made.find((x) => String(x.contactId) === String(first._id));
  assert.equal(p.dueDate, hkToday());
  assert.equal(p.subject, "How was your day at Banyan?");
  assert.match(p.body, /10-day package/);
  assert.doesNotMatch(p.body, /discount|% off/i);

  await M.DayPassEntry.create({ workspaceId: W, contactId: first._id, type: "redeem", days: -1, date: hkToday() });
  await runPromptRules(W, { kinds: ["daypass_feedback"], now: new Date(Date.now() + DAY) });
  assert.equal(await M.Prompt.countDocuments({ kind: "daypass_feedback", contactId: first._id }), 1, "once per contact");

  await M.Workspace.updateOne({ _id: W }, { $set: { "settings.prompts.daypass_feedback.enabled": false } });
  const off = await mk("Offrule");
  await M.DayPassEntry.create({ workspaceId: W, contactId: off._id, type: "redeem", days: -1, date: yesterday });
  await runPromptRules(W, { kinds: ["daypass_feedback"] });
  assert.equal(await M.Prompt.countDocuments({ kind: "daypass_feedback", contactId: off._id }), 0, "off in rule settings");
});

test("5 import dayPassDays: one balance entry, already set -> update, invalid -> error, dry run equals the real run", { skip }, async () => {
  const W = ids.wsId;
  const has = await M.Contact.create({ workspaceId: W, ownerId: ids.admin, firstName: "TEST", lastName: "HasPass", email: "haspass@r1216b.test" });
  await M.DayPassEntry.create({ workspaceId: W, contactId: has._id, type: "purchase", days: 10, amount: 2188 });
  const rows = [
    { row: 2, firstName: "TEST", lastName: "Flex", email: "flex@r1216b.test", dayPassDays: 7 },
    { row: 3, firstName: "TEST", lastName: "HasPass", email: "haspass@r1216b.test", dayPassDays: 4 },
    { row: 4, firstName: "TEST", lastName: "Bad", email: "badflex@r1216b.test", dayPassDays: 2.3 },
  ];
  const counts = () => Promise.all(["Contact", "DayPassEntry", "Activity"].map((n) => M[n].countDocuments({ workspaceId: W })));
  const beforeCounts = await counts();
  const dry = await api("/imports/members", { method: "POST", body: { dryRun: true, rows } });
  assert.equal(dry.status, 200, JSON.stringify(dry.json));
  assert.deepEqual(await counts(), beforeCounts, "a dry run writes nothing");
  const real = await api("/imports/members", { method: "POST", body: { dryRun: false, rows } });
  const pick = (r) => r.json.data.results.map((x) => [x.row, x.status, x.message]);
  assert.deepEqual(pick(real), pick(dry));
  assert.deepEqual(real.json.data.summary, dry.json.data.summary);
  assert.deepEqual(pick(real), [
    [2, "create", "Day pass balance: 7 days."],
    [3, "update", "Day pass balance already set; not changed."],
    [4, "error", "Day pass days left must be a number from 0 to 100 (whole or .5)."],
  ]);
  const flex = await M.Contact.findOne({ email: "flex@r1216b.test" }).lean();
  const entries = await M.DayPassEntry.find({ contactId: flex._id }).lean();
  assert.deepEqual(entries.map((e) => [e.type, e.days, e.note, e.amount]), [["adjust", 7, "Imported from the members list", null]]);
  assert.equal((await M.DayPassAccount.findOne({ contactId: flex._id }).lean()).balance, 7);
  assert.equal(await M.DayPassEntry.countDocuments({ contactId: has._id }), 1, "an existing balance is not changed");

  const activitiesBefore = await M.Activity.countDocuments({ workspaceId: W });
  const again = await api("/imports/members", { method: "POST", body: { dryRun: false, rows: rows.slice(0, 1) } });
  assert.deepEqual(pick(again), [[2, "update", "Day pass balance already set; not changed."]]);
  assert.equal((await M.DayPassAccount.findOne({ contactId: flex._id }).lean()).balance, 7, "running it again doesn't change it");
  assert.equal(await M.DayPassEntry.countDocuments({ contactId: flex._id }), 1);
  assert.equal(await M.Activity.countDocuments({ workspaceId: W }), activitiesBefore, "no new timeline entry when nothing changed");
});
