/*
 * Round 21 Dec: GET /invoices?search= matches the customer (contact, company, stored Xero
 * contact name), searches are regex-safe for every resource, and GET /search has an
 * invoices group. Every outside call fails (and is counted), so nothing can reach Xero.
 *   TEST_MONGODB_URI=mongodb://127.0.0.1:27017/banyan_r1221_test node --test tests/round-2026-12-21.test.js
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";

process.env.JWT_ACCESS_SECRET ||= "r1221-access";
process.env.JWT_REFRESH_SECRET ||= "r1221-refresh";
process.env.MONGODB_URI ||= process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:1/unused";
process.env.INTEGRATION_TOKEN_ENCRYPTION_KEY = "e".repeat(64);
process.env.BANYAN_BOOKING_SYNC_MINUTES = "0";

const realFetch = globalThis.fetch;
const outside = [];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url || String(input));
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  outside.push(url.hostname);
  throw new Error(`test blocked a call to ${url.hostname}`);
};

const TEST_URI = process.env.TEST_MONGODB_URI;
const skip = !TEST_URI ? "TEST_MONGODB_URI not set" : !/test/i.test(new URL(TEST_URI).pathname) ? "database name must contain 'test'" : false;
let mongoose, server, base, M = {}, token, ids = {};

before(async () => {
  if (skip) return;
  process.env.MONGODB_URI = TEST_URI;
  mongoose = (await import("mongoose")).default;
  await mongoose.connect(TEST_URI);
  await mongoose.connection.dropDatabase();
  const app = (await import("../src/app.js")).default;
  const { signAccessToken } = await import("../src/utils/tokens.js");
  for (const n of ["User", "Workspace", "Contact", "Company", "Invoice"])
    M[n] = (await import(`../src/models/${n}.js`))[n];
  const wsId = new mongoose.Types.ObjectId();
  const admin = await M.User.create({ workspaceId: wsId, name: "Jojo", email: "jojo@r1221.test", passwordHash: "x", role: "admin" });
  await M.Workspace.create({ _id: wsId, name: "Banyan", slug: "r1221-test", createdBy: admin._id });
  token = signAccessToken(admin);

  const company = await M.Company.create({ workspaceId: wsId, ownerId: admin._id, name: "TEST Kowloon Ventures" });
  const alice = await M.Contact.create({ workspaceId: wsId, ownerId: admin._id, firstName: "TEST", lastName: "Aliceberg", email: "alice.berg@r1221.test" });
  const bob = await M.Contact.create({ workspaceId: wsId, ownerId: admin._id, firstName: "TEST", lastName: "Bobson", email: "bob@r1221.test" });
  const inv = (n, extra) => M.Invoice.create({ workspaceId: wsId, createdBy: admin._id, invoiceNumber: n, total: 1000, currency: "HKD", status: "awaiting", dueAt: new Date(Date.UTC(2026, 11, Number(n.slice(-2)))), ...extra });
  ids.a = (await inv("INV-0600", { contactId: alice._id, description: "Hot desk" }))._id;
  ids.b = (await inv("INV-0611", { companyId: company._id, description: "Private office" }))._id;
  ids.c = (await inv("INV-0602", { provider: "xero", metadata: { xeroContactName: "TEST Lantau Trading (HK)" } }))._id;
  ids.d = (await inv("INV-0703", { contactId: bob._id, description: "Day pass" }))._id;
  // Another workspace's invoice must never show.
  await M.Invoice.create({ workspaceId: new mongoose.Types.ObjectId(), createdBy: admin._id, invoiceNumber: "INV-0600", metadata: { xeroContactName: "TEST Aliceberg" } });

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
const api = async (path) => {
  const res = await realFetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};
const numbers = async (search, extra = "") => {
  const r = await api(`/invoices?search=${encodeURIComponent(search)}${extra}`);
  assert.equal(r.status, 200, `${search}: ${JSON.stringify(r.json)}`);
  return r.json.data.items.map((i) => i.invoiceNumber).sort();
};

test("1 GET /invoices?search= matches number, contact name, contact email and company name", { skip }, async () => {
  assert.deepEqual(await numbers("INV-0600"), ["INV-0600"], "number");
  assert.deepEqual(await numbers("inv-06"), ["INV-0600", "INV-0602", "INV-0611"], "number, any case");
  assert.deepEqual(await numbers("aliceberg"), ["INV-0600"], "contact last name");
  assert.deepEqual(await numbers("TEST Bobson"), ["INV-0703"], "contact full name");
  assert.deepEqual(await numbers("alice.berg@r1221"), ["INV-0600"], "contact email");
  assert.deepEqual(await numbers("kowloon"), ["INV-0611"], "company name");
  assert.deepEqual(await numbers("private office"), ["INV-0611"], "description still matches");
});

test("1 other filters and paging still apply with a search", { skip }, async () => {
  assert.deepEqual(await numbers("inv-06", "&status=paid"), [], "status filter");
  const r = await api("/invoices?search=inv&limit=1&sort=dueAt&order=desc");
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.data.items.length, r.json.data.pagination.total], [1, 4]);
  assert.equal(r.json.data.items[0].invoiceNumber, "INV-0611", "newest due date first");
});

test("2 Xero invoices without a CRM contact match on metadata.xeroContactName", { skip }, async () => {
  assert.deepEqual(await numbers("lantau"), ["INV-0602"]);
  assert.deepEqual(await numbers("Trading (HK)"), ["INV-0602"], "brackets are plain text");
});

test("1 regex characters give 200 on invoices and other resources", { skip }, async () => {
  for (const term of ["(", "+", "a+(b", "[", "*", "\\", "?", ".*"]) {
    for (const path of ["/invoices", "/companies", "/payments", "/agreements"]) {
      const r = await api(`${path}?search=${encodeURIComponent(term)}`);
      assert.equal(r.status, 200, `${path} "${term}": ${JSON.stringify(r.json)}`);
    }
  }
  assert.deepEqual(await numbers(".*"), [], "'.*' is literal, not match-all");
});

test("3 GET /search returns an invoices group: number prefix first, then customer matches, max 5", { skip }, async () => {
  const r = await api(`/search?q=${encodeURIComponent("INV-0600")}`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.data.invoices.length, 1, "other workspace not included");
  const hit = r.json.data.invoices[0];
  assert.deepEqual(Object.keys(hit).sort(), ["_id", "companyName", "contactName", "currency", "dueAt", "invoiceNumber", "status", "total"]);
  assert.deepEqual([hit._id, hit.invoiceNumber, hit.total, hit.currency, hit.status, hit.contactName, hit.companyName],
    [String(ids.a), "INV-0600", 1000, "HKD", "awaiting", "TEST Aliceberg", ""]);

  assert.deepEqual((await api("/search?q=0600")).json.data.invoices.map((i) => i.invoiceNumber), ["INV-0600"], "number contains the term");
  // Starts-with first: "INV-06" on a number that only contains it comes after the prefix matches.
  const wsId = (await M.Invoice.findById(ids.a)).workspaceId;
  await M.Invoice.create({ workspaceId: wsId, createdBy: new mongoose.Types.ObjectId(), invoiceNumber: "CN-INV-0699", dueAt: new Date(Date.UTC(2027, 0, 31)) });
  const order = (await api("/search?q=inv-06")).json.data.invoices.map((i) => i.invoiceNumber);
  assert.deepEqual(order, ["INV-0611", "INV-0602", "INV-0600", "CN-INV-0699"], "prefix matches (newest due first), then contains, despite the later due date");

  const name = await api("/search?q=aliceberg");
  assert.deepEqual(name.json.data.invoices.map((i) => i.invoiceNumber), ["INV-0600"], "contact name");
  const company = (await api("/search?q=kowloon")).json.data.invoices;
  assert.deepEqual(company.map((i) => [i.invoiceNumber, i.companyName]), [["INV-0611", "TEST Kowloon Ventures"]]);
  const xero = (await api("/search?q=lantau")).json.data.invoices;
  assert.deepEqual(xero.map((i) => [i.invoiceNumber, i.contactName]), [["INV-0602", "TEST Lantau Trading (HK)"]], "Xero name as contactName");

  // "TEST" matches every contact and company: number matches (none) then customers, capped at 5.
  for (let i = 0; i < 6; i++)
    await M.Invoice.create({ workspaceId: (await M.Invoice.findById(ids.a)).workspaceId, createdBy: new mongoose.Types.ObjectId(), invoiceNumber: `TEST-${i}`, contactId: (await M.Invoice.findById(ids.d)).contactId });
  const capped = (await api("/search?q=test")).json.data.invoices;
  assert.equal(capped.length, 5);
  assert.ok(capped.every((i) => i.invoiceNumber.startsWith("TEST-")), "number prefix matches come first");
  const mixed = (await api("/search?q=inv-07")).json.data.invoices;
  assert.deepEqual(mixed.map((i) => i.invoiceNumber), ["INV-0703"]);

  const special = await api(`/search?q=${encodeURIComponent("((+")}`);
  assert.deepEqual([special.status, special.json.data.invoices], [200, []]);
  assert.deepEqual(outside, [], "no outside calls");
});
