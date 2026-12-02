/*
 * Round 2 Dec: stage list filters, clearing the company on a membership.
 * Run with TEST_MONGODB_URI pointing at a disposable database whose name contains "test".
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";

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
  for (const n of ["User", "Workspace", "Contact", "Company", "Membership", "Activity", "Pipeline", "PipelineStage"])
    M[n] = (await import(`../src/models/${n}.js`))[n];
  const wsId = new mongoose.Types.ObjectId();
  const admin = await M.User.create({ workspaceId: wsId, name: "Felicia", email: "felicia@r1202.test", passwordHash: "x", role: "admin" });
  const op = await M.User.create({ workspaceId: wsId, name: "Jojo", email: "jojo@r1202.test", passwordHash: "x", role: "operator" });
  await M.Workspace.create({ _id: wsId, name: "Banyan", slug: "r1202-test", createdBy: admin._id });
  const company = await M.Company.create({ workspaceId: wsId, name: "TEST Team Co", meetingRoomCreditHours: 0, ownerId: admin._id, createdBy: admin._id });
  const contact = await M.Contact.create({ workspaceId: wsId, firstName: "Pia", lastName: "Person", email: "pia@r1202.test", companyId: company._id, ownerId: admin._id });
  Object.assign(ids, { wsId, admin: admin._id, company: company._id, contact: contact._id });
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
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${tokens[as]}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};
const allowance = async (Model, id) => (await M[Model].findById(id).lean()).meetingRoomCreditHours;

test("GET /pipelines/:id/stages honours isActive and sorts by sortOrder", { skip }, async () => {
  const pipeline = await M.Pipeline.create({ workspaceId: ids.wsId, name: "TEST Pipeline", key: "test-stages", isActive: true, ownerId: ids.admin });
  const mk = (name, sortOrder, isActive = true) => M.PipelineStage.create({ workspaceId: ids.wsId, pipelineId: pipeline._id, name, key: name.toLowerCase().replace(/ /g, "-"), sortOrder, isActive });
  // Created out of order on purpose.
  await mk("Third", 2);
  await mk("Old quote", 1, false);
  await mk("First", 0);
  await mk("Second", 1);
  const names = (r) => r.json.data.map((s) => s.name);

  const active = await api(`/pipelines/${pipeline._id}/stages?isActive=true&sort=sortOrder&order=asc`, { as: "op" });
  assert.equal(active.status, 200, JSON.stringify(active.json));
  assert.deepEqual(names(active), ["First", "Second", "Third"]);

  const all = await api(`/pipelines/${pipeline._id}/stages`);
  assert.equal(all.json.data.length, 4, "no isActive: all stages (settings page)");
  assert.deepEqual(all.json.data.map((s) => s.sortOrder), [0, 1, 1, 2]);

  const inactive = await api(`/pipelines/${pipeline._id}/stages?isActive=false`);
  assert.deepEqual(names(inactive), ["Old quote"]);

  const desc = await api(`/pipelines/${pipeline._id}/stages?isActive=true&order=desc`);
  assert.deepEqual(names(desc), ["Third", "Second", "First"]);
});

test("PATCH /memberships/:id with companyId null: person-only, allowance moves from company to contact", { skip }, async () => {
  const created = await api("/memberships", { method: "POST", body: { contactId: String(ids.contact), companyId: String(ids.company), meetingRoomHours: 4, status: "active" } });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(await allowance("Company", ids.company), 4);
  assert.equal(await allowance("Contact", ids.contact), 0);

  const cleared = await api(`/memberships/${created.json.data._id}`, { method: "PATCH", body: { companyId: null } });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.json));
  assert.equal(cleared.json.data.companyId ?? null, null);
  assert.equal((await M.Membership.findById(created.json.data._id).lean()).companyId ?? null, null);
  assert.equal(await allowance("Company", ids.company), 0, "old company drops");
  assert.equal(await allowance("Contact", ids.contact), 4, "contact gains");

  const subjects = (await M.Activity.find({ "metadata.trigger": "membership" }).sort({ _id: 1 }).lean()).map((a) => `${a.type}: ${a.subject}`);
  assert.deepEqual(subjects.slice(-2).sort(), [
    "company_updated: Meeting room allowance: 4 h → 0 h",
    "contact_updated: Meeting room allowance: 0 h → 4 h",
  ]);

  // "" is treated the same as null (no "Invalid identifier").
  await api(`/memberships/${created.json.data._id}`, { method: "PATCH", body: { companyId: String(ids.company) } });
  assert.equal(await allowance("Company", ids.company), 4);
  const empty = await api(`/memberships/${created.json.data._id}`, { method: "PATCH", body: { companyId: "" } });
  assert.equal(empty.status, 200, JSON.stringify(empty.json));
  assert.equal(await allowance("Company", ids.company), 0);
  assert.equal(await allowance("Contact", ids.contact), 4);
});
