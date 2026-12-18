/*
 * Round 18 Dec: Gmail sync links staff emails to the customer, stores info@'s own sent mail as outbound,
 * and a one-time repair. Gmail is faked (an in-memory mailbox); any other outside call fails. TEST records only.
 *   TEST_MONGODB_URI=mongodb://127.0.0.1:27017/banyan_r1218_test node --test tests/round-2026-12-18.test.js
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";

process.env.JWT_ACCESS_SECRET ||= "r1218-access";
process.env.JWT_REFRESH_SECRET ||= "r1218-refresh";
process.env.MONGODB_URI ||= process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:1/unused";
process.env.INTEGRATION_TOKEN_ENCRYPTION_KEY = "e".repeat(64);
process.env.BANYAN_BOOKING_SYNC_MINUTES = "0";

const { parseAddressList, forwardedAddresses, chooseParty, normaliseSubject } = await import("../src/services/gmailIngest.service.js");

test("unit: address lists, forwarded blocks, choosing the customer, subjects", () => {
  assert.deepEqual(parseAddressList('"Leung, Jojo" <Jojo@Banyanworkspace.com>, b@y.test; <c@z.test>, undisclosed-recipients:;'), [
    { name: "Leung, Jojo", email: "jojo@banyanworkspace.com" }, { name: "", email: "b@y.test" }, { name: "", email: "c@z.test" },
  ]);
  assert.deepEqual(parseAddressList("ICL Partners <assist@iclpartners.co>"), [{ name: "ICL Partners", email: "assist@iclpartners.co" }]);
  assert.deepEqual(parseAddressList(""), []);

  const gmailFwd = "FYI\n\n---------- Forwarded message ---------\nFrom: Anna Smith <anna@client.test>\nDate: Mon, 14 Dec 2026 at 10:00\nSubject: Event\nTo: <jojo@banyanworkspace.com>\n";
  assert.deepEqual(forwardedAddresses(gmailFwd).map((a) => a.email), ["anna@client.test"]);
  const outlook = "See below\n\n________________________________\nFrom: Anna Smith [mailto:anna@client.test]\nSent: Monday, 14 December 2026 10:00\nTo: Jojo\n";
  assert.deepEqual(forwardedAddresses(outlook).map((a) => a.email), ["anna@client.test"]);
  assert.deepEqual(forwardedAddresses("From: someone@x.test said hello"), [], "a From: line outside a header block is ignored");

  const isInternal = (e) => /@banyanworkspace\.com$/.test(e);
  assert.deepEqual(chooseParty({ from: "assist@iclpartners.co", to: "info@banyanworkspace.com" }, isInternal).direction, "inbound");
  const reply = chooseParty({ from: "Jojo <jojo@banyanworkspace.com>", to: "assist@iclpartners.co", cc: "info@banyanworkspace.com" }, isInternal);
  assert.deepEqual([reply.direction, reply.party.email], ["outbound", "assist@iclpartners.co"]);
  assert.equal(chooseParty({ from: "jojo@banyanworkspace.com", to: "info@banyanworkspace.com", cc: "x@client.test" }, isInternal).party.email, "x@client.test", "Cc when To is internal");
  assert.equal(chooseParty({ from: "jojo@banyanworkspace.com", to: "info@banyanworkspace.com", body: gmailFwd }, isInternal).party.email, "anna@client.test");
  assert.equal(chooseParty({ from: "jojo@banyanworkspace.com", to: "felicia@banyanworkspace.com" }, isInternal).party, null);

  assert.equal(normaliseSubject("RE: Fwd: FW:  Event  booking"), "event booking");
});

/* ---------- fake Gmail ---------- */
const realFetch = globalThis.fetch;
const mailbox = new Map(); // id -> Gmail message (format=full)
let seq = 0;
const b64 = (s) => Buffer.from(s, "utf8").toString("base64url");
function gm({ id = `m${++seq}`, threadId, from, to, cc, replyTo, subject, body = "Hello", labels = ["INBOX", "UNREAD"], at = Date.now() }) {
  const headers = [["From", from], ["To", to], ["Cc", cc], ["Reply-To", replyTo], ["Subject", subject]].filter(([, v]) => v).map(([name, value]) => ({ name, value }));
  const msg = { id, threadId: threadId || id, labelIds: labels, internalDate: String(at), payload: { mimeType: "text/plain", headers, body: { data: b64(body) } } };
  mailbox.set(id, msg);
  return msg;
}
const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url || String(input));
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  if (url.hostname === "gmail.googleapis.com") {
    const path = url.pathname.replace("/gmail/v1/users/me/", "");
    if (path === "messages") return json(200, { messages: [...mailbox.keys()].reverse().map((id) => ({ id, threadId: mailbox.get(id).threadId })) });
    if (path === "messages/send") {
      // The CRM sends from info@; Gmail then has the message in its Sent folder, which the sync lists.
      const sent = JSON.parse(init.body);
      const raw = Buffer.from(sent.raw, "base64url").toString("utf8");
      const head = (n) => raw.match(new RegExp(`^${n}: (.*)$`, "mi"))?.[1];
      const msg = gm({ threadId: sent.threadId, from: head("From"), to: head("To"), subject: head("Subject"), labels: ["SENT"] });
      return json(200, { id: msg.id, threadId: msg.threadId, labelIds: ["SENT"] });
    }
    const m = path.match(/^messages\/([^/]+)$/);
    if (m && mailbox.has(decodeURIComponent(m[1]))) return json(200, mailbox.get(decodeURIComponent(m[1])));
    return json(404, { error: "not faked" });
  }
  throw new Error(`test blocked a call to ${url.hostname}`);
};

/* ---------- integration ---------- */
const TEST_URI = process.env.TEST_MONGODB_URI;
const skip = !TEST_URI ? "TEST_MONGODB_URI not set" : !/test/i.test(new URL(TEST_URI).pathname) ? "database name must contain 'test'" : false;
let mongoose, server, base, poll, M = {}, tokens = {}, ids = {};

before(async () => {
  if (skip) return;
  process.env.MONGODB_URI = TEST_URI;
  mongoose = (await import("mongoose")).default;
  await mongoose.connect(TEST_URI);
  await mongoose.connection.dropDatabase();
  const app = (await import("../src/app.js")).default;
  poll = (await import("../src/services/gmailPoller.service.js")).pollGmailInboxes;
  const { signAccessToken } = await import("../src/utils/tokens.js");
  const { encryptIntegrationToken } = await import("../src/utils/integrationTokens.js");
  for (const n of ["User", "Workspace", "Contact", "Integration", "Message", "Conversation", "Task", "Deal", "Activity"])
    M[n] = (await import(`../src/models/${n}.js`))[n];
  const wsId = new mongoose.Types.ObjectId();
  const admin = await M.User.create({ workspaceId: wsId, name: "Felicia", email: "felicia@banyanworkspace.com", passwordHash: "x", role: "admin" });
  await M.User.create({ workspaceId: wsId, name: "Jojo Leung", email: "jojo@banyanworkspace.com", passwordHash: "x", role: "operator" });
  await M.User.create({ workspaceId: wsId, name: "Former", email: "former.staff@gmail.com", passwordHash: "x", role: "operator", isActive: false });
  await M.Workspace.create({ _id: wsId, name: "Banyan", slug: "r1218-test", createdBy: admin._id });
  await M.Integration.create({ workspaceId: wsId, provider: "gmail", status: "connected", accessTokenEncrypted: encryptIntegrationToken("fake"), config: { email: "info@banyanworkspace.com" } });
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
const syncButton = async () => {
  const r = await api("/integrations/google/gmail/sync", { method: "POST", body: { maxResults: 100 } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.data;
};
const byGmailId = (id) => M.Message.findOne({ "metadata.gmailMessageId": id }).lean();
const conv = async (gmailId) => M.Conversation.findById((await byGmailId(gmailId)).conversationId).lean();
const enquiryTasks = () => M.Task.countDocuments({ "metadata.trigger": "new_inbound_email" });
const staffContacts = () => M.Contact.countDocuments({ email: /@banyanworkspace\.com$/ });

test("customer email to info@ (poller): inbound, contact created, task, unread", { skip }, async () => {
  const m = gm({ threadId: "t-icl", from: "ICL Partners <assist@iclpartners.co>", to: "info@banyanworkspace.com", subject: "Event booking", at: Date.now() - 3600000 });
  await poll();
  const msg = await byGmailId(m.id);
  const c = await conv(m.id);
  const contact = await M.Contact.findOne({ email: "assist@iclpartners.co" }).lean();
  assert.deepEqual([msg.direction, msg.status, c.participantAddress, String(c.contactId), c.unreadCount], ["inbound", "received", "assist@iclpartners.co", String(contact._id), 1]);
  assert.equal(contact.notes, "Contact created automatically from an inbound email.");
  assert.equal(await enquiryTasks(), 1);
  ids.icl = { conversationId: String(c._id), contactId: String(contact._id) };
});

test("staff reply from her own mailbox with info@ in Cc (Sync Gmail): outbound on the customer's conversation", { skip }, async () => {
  const m = gm({ threadId: "t-jojo-own", from: '"Leung, Jojo" <jojo@banyanworkspace.com>', to: "ICL Partners <assist@iclpartners.co>", cc: "info@banyanworkspace.com", subject: "RE: Event booking", body: "Thanks, confirmed." });
  const r = await syncButton();
  assert.equal(r.synced, 1);
  const msg = await byGmailId(m.id);
  const c = await conv(m.id);
  assert.deepEqual([msg.direction, msg.status, msg.senderName, msg.senderAddress], ["outbound", "sent", "Leung, Jojo", "jojo@banyanworkspace.com"]);
  assert.equal(String(c._id), ids.icl.conversationId, "joined to the ICL conversation (same customer, same subject)");
  assert.equal(String(c.contactId), ids.icl.contactId);
  assert.ok(c.metadata.gmailThreadIds.includes("t-jojo-own"));
  assert.equal(c.unreadCount, 1, "outbound does not add to unread");
  assert.equal(await staffContacts(), 0, "no contact for Jojo");
  assert.equal(await enquiryTasks(), 1, "no task for a staff email");

  const next = gm({ threadId: "t-jojo-own", from: "assist@iclpartners.co", to: "jojo@banyanworkspace.com", cc: "info@banyanworkspace.com", subject: "RE: Event booking" });
  await poll();
  assert.equal(String((await conv(next.id))._id), ids.icl.conversationId, "later messages in that Gmail thread follow");
});

test("a message sent from info@ in Gmail is stored as outbound on the customer's thread", { skip }, async () => {
  const m = gm({ threadId: "t-icl", from: "Banyan Workspace <info@banyanworkspace.com>", to: "assist@iclpartners.co", subject: "Re: Event booking", labels: ["SENT"] });
  await poll();
  const msg = await byGmailId(m.id);
  assert.deepEqual([msg.direction, msg.status, String(msg.conversationId)], ["outbound", "sent", ids.icl.conversationId]);
});

test("staff forward to info@: the original sender's contact, outbound, no task", { skip }, async () => {
  const body = "Please book this one.\n\n---------- Forwarded message ---------\nFrom: \"Smith, Anna\" <anna@client.test>\nDate: Mon, 14 Dec 2026 at 10:00\nSubject: Event at Banyan Workspace on Wednesday, 13th January 2027\nTo: jojo@banyanworkspace.com\n\nHi, can we book?";
  const m = gm({ threadId: "t-fwd", from: "Jojo Leung <jojo@banyanworkspace.com>", to: "info@banyanworkspace.com", subject: "Fwd: Event at Banyan Workspace on Wednesday, 13th January 2027", body });
  await syncButton();
  const c = await conv(m.id);
  const anna = await M.Contact.findOne({ email: "anna@client.test" }).lean();
  assert.deepEqual([c.participantAddress, c.participantName, String(c.contactId)], ["anna@client.test", "Smith, Anna", String(anna._id)]);
  assert.equal(anna.notes, "Contact created automatically from an email sent by the team");
  assert.equal((await byGmailId(m.id)).direction, "outbound");
  assert.equal(await enquiryTasks(), 1);
  assert.equal(await staffContacts(), 0);
});

test("a message only between staff: no contact and no task", { skip }, async () => {
  const m = gm({ threadId: "t-staff", from: "jojo@banyanworkspace.com", to: "Felicia <felicia@banyanworkspace.com>", cc: "info@banyanworkspace.com, former.staff@gmail.com", subject: "Lunch rota" });
  await poll();
  const c = await conv(m.id);
  assert.equal(c.contactId, undefined);
  assert.equal(c.participantAddress, "jojo@banyanworkspace.com");
  assert.equal(await M.Contact.countDocuments({ email: "former.staff@gmail.com" }), 0, "an inactive user's address is internal too");
  assert.equal(await staffContacts(), 0);
  assert.equal(await enquiryTasks(), 1);
});

test("a CRM-sent message is not stored twice", { skip }, async () => {
  const r = await api("/integrations/google/gmail/send", { method: "POST", body: { to: "assist@iclpartners.co", subject: "Re: Event booking", text: "TEST from the CRM", conversationId: ids.icl.conversationId } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  await poll();
  await syncButton();
  assert.equal(await M.Message.countDocuments({ "metadata.gmailMessageId": r.json.data.id }), 1);
  const again = await syncButton();
  assert.equal(again.synced, 0, "everything already stored");
});

test("one-time repair: relinks staff emails, marks them outbound, cancels tasks, deletes unused staff contacts", { skip }, async () => {
  const W = ids.wsId;
  const auto = (email, firstName) => M.Contact.create({ workspaceId: W, ownerId: ids.admin, firstName, email, source: "email", tags: ["email_lead"], notes: "Contact created automatically from an inbound email." });
  const jojo = await auto("jojo@banyanworkspace.com", "Jojo Leung");
  const fel = await auto("felicia@banyanworkspace.com", "Felicia");
  await M.Deal.create({ workspaceId: W, title: "TEST deal on a staff contact", contactId: fel._id, ownerId: ids.admin, pipelineId: new mongoose.Types.ObjectId(), stageId: new mongoose.Types.ObjectId() }).catch(async () => {
    await M.Deal.collection.insertOne({ workspaceId: W, title: "TEST deal on a staff contact", contactId: fel._id });
  });
  // The old sync's result: Jojo's reply to a new customer, linked to Jojo.
  const bad = await M.Conversation.create({ workspaceId: W, channel: "email", externalThreadId: "t-old", contactId: jojo._id, participantName: "Jojo Leung", participantAddress: "jojo@banyanworkspace.com", subject: "Re: Office tour", status: "open", unreadCount: 1, lastMessageAt: new Date() });
  const badMsg = await M.Message.create({ workspaceId: W, conversationId: bad._id, direction: "inbound", senderName: "Jojo Leung", senderAddress: "jojo@banyanworkspace.com", body: "See you tomorrow", status: "received", metadata: { provider: "gmail", gmailMessageId: "old-1", to: "Ken Wong <ken@newclient.test>, info@banyanworkspace.com" } });
  const staffOnly = await M.Conversation.create({ workspaceId: W, channel: "email", externalThreadId: "t-old2", contactId: fel._id, participantName: "Felicia", participantAddress: "felicia@banyanworkspace.com", subject: "Rota", status: "open", lastMessageAt: new Date() });
  await M.Message.create({ workspaceId: W, conversationId: staffOnly._id, direction: "inbound", senderAddress: "felicia@banyanworkspace.com", body: "Rota attached", status: "received", metadata: { gmailMessageId: "old-2", to: "jojo@banyanworkspace.com" } });
  const task = await M.Task.create({ workspaceId: W, title: "Respond to new email enquiry — Jojo Leung", contactId: jojo._id, assignedTo: ids.admin, createdBy: ids.admin, dueAt: new Date(), source: "system", metadata: { trigger: "new_inbound_email", conversationId: String(bad._id) } });
  await M.Activity.create({ workspaceId: W, type: "email", userId: ids.admin, contactId: jojo._id, subject: "auto" });

  const migration = await import("../src/migrations/20261218-gmail-internal-repair.js");
  const dryLog = [];
  const dry = await migration.up({ apply: false, log: (l) => dryLog.push(l) });
  assert.equal(String((await M.Conversation.findById(bad._id).lean()).contactId), String(jojo._id), "a dry run writes nothing");
  assert.ok(await M.Contact.exists({ _id: jojo._id }));
  const real = await migration.up({ apply: true, log: () => {} });
  assert.deepEqual(real, dry, "dry run counts equal the real run");
  assert.deepEqual([real.relinked, real.contactsCreated, real.messagesOutbound, real.tasksCancelled, real.contactsDeleted, real.contactsKept], [1, 1, 2, 1, 1, 1]);
  assert.match(dryLog.join("\n"), /kept 1: felicia@banyanworkspace\.com \(Deal\)/);

  const fixed = await M.Conversation.findById(bad._id).lean();
  const ken = await M.Contact.findOne({ email: "ken@newclient.test" }).lean();
  assert.deepEqual([fixed.participantAddress, fixed.participantName, String(fixed.contactId), fixed.unreadCount], ["ken@newclient.test", "Ken Wong", String(ken._id), 0]);
  assert.equal(ken.notes, "Contact created automatically from an email sent by the team");
  assert.deepEqual([(await M.Message.findById(badMsg._id).lean()).direction], ["outbound"]);
  assert.equal((await M.Conversation.findById(staffOnly._id).lean()).contactId, undefined, "no external party: contact cleared");
  const t = await M.Task.findById(task._id).lean();
  assert.equal(t.status, "cancelled");
  assert.match(t.description, /created for an email from the team/);
  assert.equal(await M.Contact.exists({ _id: jojo._id }), null, "unused staff contact deleted");
  assert.equal(await M.Activity.countDocuments({ contactId: jojo._id }), 0);
  assert.ok(await M.Contact.exists({ _id: fel._id }), "a staff contact with a deal is kept");
  assert.equal(String((await M.Conversation.findById(ids.icl.conversationId).lean()).contactId), ids.icl.contactId, "correct conversations untouched");

  const rerun = await migration.up({ apply: true, log: () => {} });
  assert.deepEqual([rerun.relinked, rerun.contactsCreated, rerun.messagesOutbound, rerun.tasksCancelled, rerun.contactsDeleted], [0, 0, 0, 0, 0], "re-running changes nothing");
});
