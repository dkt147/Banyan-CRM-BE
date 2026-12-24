/*
 * Round 25 Dec: capacity setting, receipt PDF, "transactional" product, paid desk sales to Xero.
 * Gmail, WhatsApp and Xero are faked (nothing reaches them); any other outside call fails. TEST records only.
 *   TEST_MONGODB_URI=mongodb://127.0.0.1:27017/banyan_r1225_test node --test tests/round-2026-12-25.test.js
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";

process.env.JWT_ACCESS_SECRET ||= "r1225-access";
process.env.JWT_REFRESH_SECRET ||= "r1225-refresh";
process.env.MONGODB_URI ||= process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:1/unused";
process.env.INTEGRATION_TOKEN_ENCRYPTION_KEY = "e".repeat(64);
process.env.BANYAN_BOOKING_SYNC_MINUTES = "0";
process.env.DASHBOARD_DESK_CAPACITY = "";
process.env.DASHBOARD_OFFICE_CAPACITY = "";
process.env.WHATSAPP_ACCESS_TOKEN = "fake";
process.env.WHATSAPP_PHONE_NUMBER_ID = "123";
process.env.WHATSAPP_BUSINESS_ACCOUNT_ID = "456";
process.env.WHATSAPP_VERIFY_TOKEN = "verify";

const { buildMime } = await import("../src/utils/mail.js");
const { pdfFileName, renderInvoicePdf } = await import("../src/services/invoicePdf.service.js");

test("unit: MIME with an attachment, PDF file names, PDF bytes", async () => {
  const plain = buildMime({ to: "a@x.test", subject: "Hi", text: "Hello" });
  assert.match(plain, /Content-Type: text\/plain/);
  assert.doesNotMatch(plain, /multipart\/mixed/, "no attachment: unchanged");
  const mixed = buildMime({ to: "a@x.test", subject: "Hi", text: "Hello", attachments: [{ filename: 'INV-1".pdf', contentType: "application/pdf", content: Buffer.from("%PDF-1.3 test") }] });
  assert.match(mixed, /Content-Type: multipart\/mixed; boundary="banyan_mixed_/);
  assert.match(mixed, /Content-Type: text\/plain; charset=UTF-8/);
  assert.match(mixed, /Content-Disposition: attachment; filename="INV-1.pdf"/, "quote removed from the name");
  assert.ok(mixed.includes(Buffer.from("%PDF-1.3 test").toString("base64")));
  assert.equal(mixed.match(/^To: /gm).length, 1, "headers once");
  const html = buildMime({ to: "a@x.test", subject: "Hi", html: "<p>Hello</p>", attachments: [{ filename: "r.pdf", content: Buffer.from("x") }] });
  assert.match(html, /multipart\/mixed[\s\S]*multipart\/alternative[\s\S]*text\/html[\s\S]*application\/octet-stream/);

  assert.equal(pdfFileName({ invoiceNumber: "INV-0600" }), "INV-0600.pdf");
  assert.equal(pdfFileName({ invoiceNumber: "INV 06/00" }), "INV-06-00.pdf");
  assert.equal(pdfFileName({}), "receipt.pdf");
  const buf = await renderInvoicePdf({
    business: { name: "Banyan Workspace", address: "1 Test Road, Hong Kong" }, invoiceNumber: "INV-1", paid: true, paidAt: new Date(), dueAt: null,
    customer: { name: "TEST Person", company: "TEST Ltd", email: "p@x.test" }, description: "Half day pass", total: 120, currency: "HKD", method: "FPS", fileName: "INV-1.pdf",
  });
  assert.equal(buf.subarray(0, 5).toString(), "%PDF-");
});

test("unit: import script reads and maps a CSV like the Member Import screen", async () => {
  const { parseCsv, mapImportRows } = await import("../src/utils/csvImport.js");
  const csv = '\uFEFFFull name;Email;Mobile;Plan;Start;Days left;Meeting room credits\n"Ada ""A"" Chan";ADA@x.test;;Hot desk;14/03/2026;9.5;2\n\nBo;;;;31/02/2026;x;\n';
  const { headers, rows } = parseCsv(csv);
  assert.deepEqual(headers, ["Full name", "Email", "Mobile", "Plan", "Start", "Days left", "Meeting room credits"]);
  const { map, rows: mapped } = mapImportRows(headers, rows);
  assert.deepEqual(Object.keys(map).sort(), ["dayPassDays", "email", "meetingRoomHours", "name", "phone", "plan", "startDate"]);
  assert.deepEqual([mapped[0].row, mapped[0].problems, mapped[0].data.firstName, mapped[0].data.lastName, mapped[0].data.email, mapped[0].data.startDate, mapped[0].data.dayPassDays, mapped[0].data.meetingRoomHours],
    [2, [], "Ada", '"A" Chan', "ada@x.test", "2026-03-14", 9.5, 2]);
  assert.deepEqual(mapped[1].problems, ["Day pass days left isn't a number (whole or .5)", "No email or phone", "Start date not understood"]);
});

/* ---------- fakes ---------- */
const realFetch = globalThis.fetch;
const mail = [], whatsapp = [], outside = [];
const xero = { requests: [], failPayment: false };
const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url || String(input));
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  const body = init.body ? JSON.parse(init.body) : null;
  if (url.hostname === "gmail.googleapis.com") {
    mail.push(Buffer.from(body.raw, "base64url").toString("utf8"));
    return json(200, { id: `gm${mail.length}`, threadId: `th${mail.length}` });
  }
  if (url.hostname === "graph.facebook.com") {
    whatsapp.push(body);
    return json(200, { messages: [{ id: `wamid.${whatsapp.length}` }] });
  }
  if (url.hostname === "api.xero.com") {
    // Fake Xero: nothing here reaches the real organisation.
    const method = init.method || "GET";
    xero.requests.push({ method, path: url.pathname, query: decodeURIComponent(url.search), body });
    if (url.pathname.endsWith("/Accounts")) {
      if (/Type=="BANK"/.test(decodeURIComponent(url.search)))
        return json(200, { Accounts: [{ AccountID: "11111111-2222-3333-4444-555555555555", Code: "090", Name: "TEST HSBC", Type: "BANK", Status: "ACTIVE", CurrencyCode: "HKD" }, { AccountID: "aaaaaaaa-2222-3333-4444-555555555555", Name: "TEST Cash box", Type: "BANK", Status: "ACTIVE" }] });
      return json(200, { Accounts: [{ Code: "40054", Name: "Day pass", Type: "REVENUE", Status: "ACTIVE" }, { Code: "40001", Name: "Other", Type: "REVENUE", Status: "ACTIVE" }] });
    }
    if (url.pathname.endsWith("/Contacts") && method === "GET") return json(200, { Contacts: [{ ContactID: "xero-contact-1", EmailAddress: decodeURIComponent(url.search).match(/EmailAddress="([^"]+)"/)?.[1] }] });
    if (url.pathname.endsWith("/Invoices") && method === "POST") {
      const inv = body.Invoices[0];
      return json(200, { Invoices: [{ InvoiceID: inv.InvoiceID || `xero-inv-${xero.requests.length}`, InvoiceNumber: inv.InvoiceNumber || "INV-X", Status: inv.Status }] });
    }
    if (url.pathname.endsWith("/Payments") && method === "PUT") {
      if (xero.failPayment) return json(400, { Message: "Account must be a bank account" });
      return json(200, { Payments: [{ PaymentID: `xero-pay-${xero.requests.length}`, Status: "AUTHORISED" }] });
    }
    return json(404, { Message: "not faked" });
  }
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
  const { encryptIntegrationToken } = await import("../src/utils/integrationTokens.js");
  for (const n of ["User", "Workspace", "Contact", "Company", "Deal", "Pipeline", "PipelineStage", "Invoice", "Payment", "Prompt", "Membership", "MembershipPlan", "Integration", "AuditLog", "Message"])
    M[n] = (await import(`../src/models/${n}.js`))[n];
  await M.Prompt.createIndexes();
  const wsId = new mongoose.Types.ObjectId();
  const admin = await M.User.create({ workspaceId: wsId, name: "Felicia", email: "felicia@r1225.test", passwordHash: "x", role: "admin" });
  const op = await M.User.create({ workspaceId: wsId, name: "Jojo", email: "jojo@r1225.test", passwordHash: "x", role: "operator" });
  await M.Workspace.create({ _id: wsId, name: "Banyan", slug: "r1225-test", createdBy: admin._id });
  await M.Integration.create({ workspaceId: wsId, provider: "gmail", status: "connected", accessTokenEncrypted: encryptIntegrationToken("fake"), config: { email: "info@banyan.test" } });
  const p = await M.Pipeline.create({ workspaceId: wsId, name: "Transactional", key: "transactional", ownerId: admin._id });
  const stage = await M.PipelineStage.create({ workspaceId: wsId, pipelineId: p._id, name: "Enquiry", key: "enquiry", sortOrder: 0 });
  Object.assign(ids, { wsId, admin: admin._id, pipeline: String(p._id), stage: String(stage._id), enc: encryptIntegrationToken });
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
const api = async (path, { method = "GET", body, as = "admin", raw = false } = {}) => {
  const res = await realFetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${tokens[as]}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) return { status: res.status, headers: res.headers, buffer: Buffer.from(await res.arrayBuffer()) };
  return { status: res.status, json: await res.json().catch(() => ({})) };
};

test("1 capacity: GET and PATCH, validation, 403, audit, dashboard uses the setting", { skip }, async () => {
  assert.deepEqual((await api("/workspace/capacity", { as: "op" })).json.data, { desks: null, offices: null });
  let dash = (await api("/dashboard/complete")).json.data.overview.occupancy;
  assert.equal(dash.configured, false, "nothing set");

  assert.equal((await api("/workspace/capacity", { method: "PATCH", as: "op", body: { desks: 40 } })).status, 403);
  for (const bad of [-1, 10001, 2.5, "x", true]) {
    const r = await api("/workspace/capacity", { method: "PATCH", body: { desks: bad } });
    assert.deepEqual([r.status, r.json.code], [400, "INVALID_CAPACITY"], String(bad));
  }
  assert.equal((await api("/workspace/capacity", { method: "PATCH", body: {} })).status, 400);

  const plan = await M.MembershipPlan.create({ workspaceId: ids.wsId, name: "TEST Hot desk", type: "membership", price: 2500 });
  const office = await M.MembershipPlan.create({ workspaceId: ids.wsId, name: "TEST Private office", type: "private_office", price: 9000 });
  const c = await M.Contact.create({ workspaceId: ids.wsId, ownerId: ids.admin, firstName: "TEST", lastName: "Member", email: "member@r1225.test" });
  await M.Membership.create({ workspaceId: ids.wsId, contactId: c._id, planId: plan._id, status: "active", seats: 10 });
  await M.Membership.create({ workspaceId: ids.wsId, contactId: c._id, planId: office._id, status: "active" });

  // Only desks set: configured, overall percent from desks only.
  let r = await api("/workspace/capacity", { method: "PATCH", body: { desks: 40 } });
  assert.deepEqual([r.status, r.json.data], [200, { desks: 40, offices: null }]);
  assert.ok(await M.AuditLog.exists({ action: "capacity.update" }));
  dash = (await api("/dashboard/complete")).json.data.overview.occupancy;
  assert.deepEqual([dash.configured, dash.percent, dash.desks.capacity, dash.desks.percent, dash.offices.capacity], [true, 25, 40, 25, null]);

  r = await api("/workspace/capacity", { method: "PATCH", body: { offices: "10" } });
  assert.deepEqual(r.json.data, { desks: 40, offices: 10 }, "a number as text is accepted; desks kept");
  dash = (await api("/dashboard/complete")).json.data.overview.occupancy;
  assert.deepEqual([dash.percent, dash.offices.percent], [22, 10], "(10 + 1) / (40 + 10)");
  assert.deepEqual((await api("/workspace/capacity")).json.data, { desks: 40, offices: 10 });

  r = await api("/workspace/capacity", { method: "PATCH", body: { desks: null, offices: 0 } });
  assert.deepEqual(r.json.data, { desks: null, offices: 0 });
  assert.equal((await api("/dashboard/complete")).json.data.overview.occupancy.configured, false, "0 / null: not configured");
});

test("2 receipt PDF: attached with an invoiceId, not without, WhatsApp unchanged, GET /invoices/:id/pdf", { skip }, async () => {
  const company = await M.Company.create({ workspaceId: ids.wsId, ownerId: ids.admin, name: "TEST Receipt Ltd" });
  const contact = await M.Contact.create({ workspaceId: ids.wsId, ownerId: ids.admin, firstName: "TEST", lastName: "Payer", email: "payer@r1225.test", phone: "+85291234567", companyId: company._id, preferredChannel: "email" });
  const inv = await M.Invoice.create({ workspaceId: ids.wsId, createdBy: ids.admin, contactId: contact._id, companyId: company._id, invoiceNumber: "INV-0900", description: "Half day pass", total: 120, status: "paid", paidAt: new Date("2026-12-24T17:30:00Z"), provider: "manual", metadata: { paymentMethod: "fps" } });
  ids.paidInvoice = inv._id;
  assert.equal((await api("/workspace/business-details", { method: "PATCH", as: "op", body: { address: "x" } })).status, 403);
  const bd = await api("/workspace/business-details", { method: "PATCH", body: { name: "Banyan Workspace", address: "TEST 1 Example Road, Hong Kong" } });
  assert.deepEqual(bd.json.data, { name: "Banyan Workspace", address: "TEST 1 Example Road, Hong Kong" });

  const { invoicePdfData } = await import("../src/services/invoicePdf.service.js");
  const d = await invoicePdfData(ids.wsId, inv._id);
  assert.deepEqual([d.business.name, d.business.address, d.invoiceNumber, d.customer.name, d.customer.company, d.customer.email, d.method, d.paid, d.fileName],
    ["Banyan Workspace", "TEST 1 Example Road, Hong Kong", "INV-0900", "TEST Payer", "TEST Receipt Ltd", "payer@r1225.test", "FPS", true, "INV-0900.pdf"]);
  const { hkDate } = await import("../src/services/invoicePdf.service.js");
  assert.equal(hkDate(d.paidAt), "25 Dec 2026", "paid date in HK time");

  const send = async (data, channel = "email") => {
    const p = await api("/prompts", { method: "POST", body: { kind: "payment_receipt", contactId: String(contact._id), data } });
    assert.equal(p.status, 201, JSON.stringify(p.json));
    const s = await api(`/prompts/${p.json.data._id}/send`, { method: "POST", body: { channel } });
    assert.equal(s.status, 200, JSON.stringify(s.json));
    return s.json.data;
  };
  await send({ amount: 120, method: "fps", description: "Half day pass", invoiceNumber: "INV-0900", invoiceId: String(inv._id) });
  let raw = mail.at(-1);
  assert.match(raw, /multipart\/mixed/);
  assert.match(raw, /Content-Type: application\/pdf; name="INV-0900.pdf"/);
  const b64 = raw.split('filename="INV-0900.pdf"')[1].split("\r\n\r\n")[1].split("\r\n--")[0].replace(/\r\n/g, "");
  assert.equal(Buffer.from(b64, "base64").subarray(0, 5).toString(), "%PDF-");
  const saved = await M.Message.findOne({}).sort({ createdAt: -1 }).lean();
  assert.deepEqual(saved.metadata.attachments, ["INV-0900.pdf"]);

  await send({ amount: 50, method: "cash", description: "Hour pass" });
  assert.doesNotMatch(mail.at(-1), /application\/pdf/, "no invoiceId: no attachment");
  await send({ amount: 50, method: "cash", invoiceId: String(new mongoose.Types.ObjectId()) });
  assert.doesNotMatch(mail.at(-1), /application\/pdf/, "invoice not in the workspace: no attachment");

  const waBefore = whatsapp.length;
  await send({ amount: 120, method: "fps", invoiceId: String(inv._id) }, "whatsapp");
  assert.equal(whatsapp.length, waBefore + 1);
  assert.equal(whatsapp.at(-1).type, "text", "WhatsApp: text only");

  const pdf = await api(`/invoices/${inv._id}/pdf`, { raw: true, as: "op" });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.match(pdf.headers.get("content-disposition"), /^inline; filename="INV-0900.pdf"$/);
  assert.equal(pdf.buffer.subarray(0, 5).toString(), "%PDF-");
  assert.equal((await api(`/invoices/${new mongoose.Types.ObjectId()}/pdf`)).status, 404);
  assert.equal((await api("/invoices/not-an-id/pdf")).status, 404);
});

test("2 a PDF failure never blocks the email", { skip }, async () => {
  const { receiptAttachments } = await import("../src/services/prompts.service.js");
  const errors = [];
  const realError = console.error;
  console.error = (...a) => errors.push(a.join(" "));
  try {
    // A broken invoice id type makes the lookup throw inside the PDF step.
    const out = await receiptAttachments("not-a-workspace-id", { kind: "payment_receipt", data: { invoiceId: String(ids.paidInvoice) } });
    assert.deepEqual(out, []);
  } finally {
    console.error = realError;
  }
  assert.ok(errors.some((e) => e.includes("receipt PDF failed")), "logged");
});

test("3 transactional product: migration to day_pass, then rejected with 400", { skip }, async () => {
  const contact = await M.Contact.create({ workspaceId: ids.wsId, ownerId: ids.admin, firstName: "TEST", lastName: "Old", email: "old@r1225.test" });
  const base = { workspaceId: ids.wsId, ownerId: ids.admin, contactId: contact._id, pipelineId: ids.pipeline, stageId: ids.stage };
  const a = await M.Deal.create({ ...base, title: "TEST old 1", productType: "transactional" });
  const b = await M.Deal.create({ ...base, title: "TEST old 2", productType: "transactional" });
  const keep = await M.Deal.create({ ...base, title: "TEST meeting room", productType: "meeting_room" });
  const migration = await import("../src/migrations/20261225-transactional-product.js");
  const logs = [];
  await migration.up({ apply: false, log: (m) => logs.push(m) });
  assert.match(logs[0], new RegExp(`would set 2 deal\\(s\\) to day_pass: #${a.dealNumber}, #${b.dealNumber}`));
  assert.equal(await M.Deal.countDocuments({ productType: "transactional" }), 2, "dry run writes nothing");
  await migration.up({ apply: true, log: (m) => logs.push(m) });
  assert.equal(await M.Deal.countDocuments({ productType: "transactional" }), 0);
  assert.equal((await M.Deal.findById(a._id).lean()).productType, "day_pass");
  assert.equal((await M.Deal.findById(keep._id).lean()).productType, "meeting_room");

  const msg = "Choose the product, e.g. Day pass; the pipeline is Transactional.";
  const created = await api("/deals", { method: "POST", body: { title: "TEST new", contactId: String(contact._id), pipelineId: ids.pipeline, stageId: ids.stage, productType: "transactional" } });
  assert.deepEqual([created.status, created.json.code, created.json.message], [400, "INVALID_PRODUCT_TYPE", msg]);
  const patched = await api(`/deals/${a._id}`, { method: "PATCH", body: { productType: "transactional" } });
  assert.deepEqual([patched.status, patched.json.message], [400, msg]);
  const ok = await api("/deals", { method: "POST", body: { title: "TEST new", contactId: String(contact._id), pipelineId: ids.pipeline, stageId: ids.stage, productType: "day_pass" } });
  assert.equal(ok.status, 201);
  assert.equal((await api(`/deals?search=${encodeURIComponent("TEST (")}`)).status, 200, "deal search is regex-safe");
});

test("6 paid desk sales to Xero: off by default, mapping, invoice AUTHORISED then Payment, retry", { skip }, async () => {
  const s = await api("/integrations/xero/payment-settings", { as: "op" });
  assert.deepEqual(s.json.data, { paidInvoiceSync: false, paymentAccounts: { cash: null, payme: null, fps: null, card: null, bank_transfer: null } });
  assert.equal((await api("/integrations/xero/payment-settings", { method: "PATCH", as: "op", body: { paidInvoiceSync: true } })).status, 403);
  for (const body of [{ paidInvoiceSync: "yes" }, { paymentAccounts: { stripe: "090" } }, { paymentAccounts: { fps: "09-0" } }, { paymentAccounts: [] }])
    assert.equal((await api("/integrations/xero/payment-settings", { method: "PATCH", body })).json.code, "INVALID_SETTINGS", JSON.stringify(body));
  assert.equal((await api("/integrations/xero/bank-accounts")).json.code, "XERO_NOT_CONNECTED");

  await M.Integration.create({ workspaceId: ids.wsId, provider: "xero", status: "connected", accessTokenEncrypted: ids.enc("fake-xero"), config: { tenantId: "tenant-test" } });
  await api("/integrations/xero/settings", { method: "PATCH", body: { accountCodes: { day_pass: "40054", other: "40001" } } });
  const banks = await api("/integrations/xero/bank-accounts", { as: "op" });
  assert.equal(banks.status, 200, JSON.stringify(banks.json));
  assert.deepEqual(banks.json.data.items.map((a) => [a.name, a.code]), [["TEST Cash box", null], ["TEST HSBC", "090"]]);
  assert.ok(xero.requests.every((q) => q.method === "GET"), "only reads so far");

  // Off: a paid invoice is refused, nothing sent.
  const sendPaid = () => api(`/integrations/xero/invoices/${ids.paidInvoice}/sync`, { method: "POST" });
  let before = xero.requests.length;
  let r = await sendPaid();
  assert.deepEqual([r.status, r.json.code], [409, "XERO_PAID_INVOICE_REQUIRES_RECONCILIATION"]);
  assert.equal(xero.requests.length, before);

  // On, but no account for FPS: refused before anything is sent.
  await api("/integrations/xero/payment-settings", { method: "PATCH", body: { paidInvoiceSync: true, paymentAccounts: { cash: "aaaaaaaa-2222-3333-4444-555555555555" } } });
  before = xero.requests.length;
  r = await sendPaid();
  assert.deepEqual([r.status, r.json.code], [409, "XERO_PAYMENT_ACCOUNT_REQUIRED"]);
  assert.match(r.json.message, /payments by fps/);
  assert.equal(xero.requests.length, before);

  // The payment fails: the invoice is saved as AUTHORISED; the retry only sends the payment.
  const set = await api("/integrations/xero/payment-settings", { method: "PATCH", body: { paymentAccounts: { fps: "090" } } });
  assert.equal(set.json.data.paymentAccounts.fps, "090");
  assert.ok(await M.AuditLog.exists({ action: "xero_payment_settings.update" }));
  xero.failPayment = true;
  before = xero.requests.length;
  r = await sendPaid();
  assert.deepEqual([r.status, r.json.code], [502, "XERO_PAYMENT_SYNC_FAILED"]);
  const pushed = xero.requests.slice(before).find((q) => q.path.endsWith("/Invoices") && q.method === "POST").body.Invoices[0];
  assert.deepEqual([pushed.Status, pushed.LineItems[0].AccountCode, pushed.DueDate], ["AUTHORISED", "40001", "2026-12-24"]);
  let saved = await M.Invoice.findById(ids.paidInvoice).lean();
  assert.deepEqual([saved.metadata.xeroStatus, saved.metadata.xeroPaymentId, saved.status], ["AUTHORISED", undefined, "paid"]);

  xero.failPayment = false;
  before = xero.requests.length;
  r = await sendPaid();
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const calls = xero.requests.slice(before).filter((q) => q.method !== "GET");
  assert.deepEqual(calls.map((q) => `${q.method} ${q.path.split("/").pop()}`), ["PUT Payments"], "retry: payment only, no second invoice");
  const pay = calls[0].body.Payments[0];
  assert.deepEqual([pay.Invoice.InvoiceID, pay.Account, pay.Amount, pay.Date], [saved.metadata.xeroInvoiceId, { Code: "090" }, 120, "2026-12-24"]);
  assert.equal(r.json.data.payment.method, "fps");
  saved = await M.Invoice.findById(ids.paidInvoice).lean();
  assert.ok(saved.metadata.xeroPaymentId);
  assert.equal((await sendPaid()).json.code, "XERO_PAYMENT_ALREADY_SYNCED");

  // A cash sale mapped to a bank account without a code goes by AccountID, invoice and payment in one send.
  const contact = await M.Contact.findOne({ email: "payer@r1225.test" }).lean();
  const cashInv = await M.Invoice.create({ workspaceId: ids.wsId, createdBy: ids.admin, contactId: contact._id, invoiceNumber: "INV-0901", description: "Day pass", total: 200, status: "paid", paidAt: new Date("2026-12-20T03:00:00Z"), dueAt: new Date("2026-12-31T00:00:00Z"), provider: "manual" });
  await M.Payment.create({ workspaceId: ids.wsId, invoiceId: cashInv._id, provider: "cash", amount: 200, status: "succeeded", paidAt: cashInv.paidAt });
  before = xero.requests.length;
  r = await api(`/integrations/xero/invoices/${cashInv._id}/sync`, { method: "POST" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const writes = xero.requests.slice(before).filter((q) => q.method !== "GET");
  assert.deepEqual(writes.map((q) => `${q.method} ${q.path.split("/").pop()}`), ["POST Invoices", "PUT Payments"]);
  assert.deepEqual(writes[1].body.Payments[0].Account, { AccountID: "aaaaaaaa-2222-3333-4444-555555555555" });
  assert.equal(writes[0].body.Invoices[0].DueDate, "2026-12-31", "own due date kept");

  // Unpaid invoices are unchanged: DRAFT, no payment.
  const unpaid = await M.Invoice.create({ workspaceId: ids.wsId, createdBy: ids.admin, contactId: contact._id, invoiceNumber: "INV-0902", total: 300, status: "awaiting", provider: "manual" });
  before = xero.requests.length;
  r = await api(`/integrations/xero/invoices/${unpaid._id}/sync`, { method: "POST" });
  assert.equal(r.status, 200);
  const draft = xero.requests.slice(before).filter((q) => q.method !== "GET");
  assert.deepEqual(draft.map((q) => q.body.Invoices?.[0]?.Status || q.path), ["DRAFT"]);
  assert.equal(r.json.data.payment, null);
  assert.deepEqual(outside, [], "no other outside calls");
});

test("5 rate limit: an expired access token counts as its user (401, not 429); health shows uptime", { skip }, async () => {
  const jwt = (await import("jsonwebtoken")).default;
  const expired = jwt.sign({ sub: String(ids.admin), type: "access", workspaceId: String(ids.wsId) }, process.env.JWT_ACCESS_SECRET, { expiresIn: -10 });
  const hit = (token) => realFetch(`${base}/contacts`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.status);
  const expiredStatuses = [];
  for (let i = 0; i < 70; i++) expiredStatuses.push(await hit(expired));
  assert.deepEqual([...new Set(expiredStatuses)], [401], "70 requests with an expired token: all 401, so the client refreshes");
  const forged = [];
  for (let i = 0; i < 65; i++) forged.push(await hit("not-a-token"));
  assert.equal(forged.at(-1), 429, "tokens we didn't sign still use the anonymous limit of 60");
  const health = await (await realFetch(`${base}/health`)).json();
  assert.ok(Number.isInteger(health.uptimeSeconds) && health.memoryMb > 0);
});
