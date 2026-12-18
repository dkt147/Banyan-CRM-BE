/*
 * Gmail ingest (18 Dec): one function for the background poller and the "Sync Gmail" button.
 *
 * Gmail is connected as info@. Staff also email customers from their own mailboxes and copy or forward
 * to info@, so the contact is not simply the From address:
 *  - internal addresses: the connected Gmail address, any workspace user's email (active or not), the
 *    connected address's domain (not for public mail domains) and settings.internalEmailDomains;
 *  - sender external -> inbound, the customer is the sender;
 *  - sender internal -> outbound, the customer is the first external address in To, then Cc, then Reply-To;
 *  - all internal (a forward to colleagues) -> the first external address in a forwarded header block;
 *  - still none -> the message is stored without a contact. A contact is never created for an internal address.
 * The "Respond to new email enquiry" task is only for a new conversation that starts with an inbound
 * message from an external address.
 */
import { Contact } from "../models/Contact.js";
import { Conversation } from "../models/Conversation.js";
import { Message } from "../models/Message.js";
import { Task } from "../models/Task.js";
import { User } from "../models/User.js";
import { Workspace } from "../models/Workspace.js";

export const PUBLIC_EMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com"]);
export const INBOUND_CONTACT_NOTE = "Contact created automatically from an inbound email.";
export const OUTBOUND_CONTACT_NOTE = "Contact created automatically from an email sent by the team";
const JOIN_WINDOW_MS = 30 * 86400000;
const EMAIL_RE = /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;

const domainOf = (email) => String(email || "").split("@")[1] || "";

/** "A, B" <a@x>, b@y; 'C' <c@z> -> [{ name, email }]. Commas inside quotes or <> don't split. */
export function parseAddressList(value) {
  const out = [];
  const raw = String(value || "");
  let token = "";
  let quoted = false;
  let angle = 0;
  const flush = () => {
    const t = token.trim();
    token = "";
    if (!t) return;
    const bracket = t.match(/<([^<>]*)>/);
    const found = (bracket ? bracket[1] : t).replace(/^mailto:/i, "").match(EMAIL_RE);
    if (!found) return;
    const name = (bracket ? t.slice(0, t.indexOf("<")) : "").trim().replace(/^"(.*)"$/, "$1").replace(/\\"/g, '"').trim();
    out.push({ name, email: found[0].toLowerCase() });
  };
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "\\" && quoted) { token += ch + (raw[i + 1] || ""); i += 1; continue; }
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "<") angle += 1;
    else if (!quoted && ch === ">") angle = Math.max(0, angle - 1);
    if (!quoted && !angle && (ch === "," || ch === ";")) { flush(); continue; }
    token += ch;
  }
  flush();
  return out;
}

/** isInternal(email) for a workspace. */
export async function internalMatcher(workspaceId, connectedEmail) {
  const connected = String(connectedEmail || "").trim().toLowerCase();
  const users = await User.find({ workspaceId }).select("email").lean();
  const ws = await Workspace.findById(workspaceId).select("settings.internalEmailDomains").lean();
  const emails = new Set([connected, ...users.map((u) => String(u.email || "").toLowerCase())].filter(Boolean));
  const domains = new Set((Array.isArray(ws?.settings?.internalEmailDomains) ? ws.settings.internalEmailDomains : []).map((d) => String(d).trim().toLowerCase().replace(/^@/, "")).filter(Boolean));
  const own = domainOf(connected);
  if (own && !PUBLIC_EMAIL_DOMAINS.has(own)) domains.add(own);
  const isInternal = (email) => {
    const e = String(email || "").toLowerCase();
    return Boolean(e) && (emails.has(e) || domains.has(domainOf(e)));
  };
  isInternal.connected = connected;
  return isInternal;
}

/** Addresses named in forwarded header blocks of a plain-text body (Gmail and Outlook styles), in order. */
export function forwardedAddresses(body) {
  const lines = String(body || "").split(/\r?\n/).map((l) => l.replace(/^[\s>]+/, ""));
  const out = [];
  let afterMarker = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^-{2,}\s*Forwarded message\s*-{2,}/i.test(line) || /^-{2,}\s*Original Message\s*-{2,}/i.test(line) || /^Begin forwarded message:/i.test(line)) {
      afterMarker = true;
      continue;
    }
    const m = line.match(/^\*?From:\*?\s*(.+)$/i);
    if (!m) continue;
    const block = lines.slice(i + 1, i + 5).some((l) => /^\*?(Sent|Date):\*?\s/i.test(l));
    if (!afterMarker && !block) continue;
    const parsed = parseAddressList(m[1].replace(/\[mailto:([^\]]+)\]/i, "<$1>"));
    for (const p of parsed) out.push(p);
    afterMarker = false;
  }
  return out;
}

/** -> { direction, party: { email, name } | null, from: { email, name } } */
export function chooseParty({ from, to, cc, replyTo, body }, isInternal) {
  const sender = parseAddressList(from)[0] || { email: "", name: "" };
  if (sender.email && !isInternal(sender.email)) return { direction: "inbound", party: sender, from: sender };
  const firstExternal = (list) => list.find((a) => !isInternal(a.email)) || null;
  const party =
    firstExternal(parseAddressList(to)) ||
    firstExternal(parseAddressList(cc)) ||
    firstExternal(parseAddressList(replyTo)) ||
    firstExternal(forwardedAddresses(body)) ||
    null;
  return { direction: "outbound", party, from: sender };
}

export const normaliseSubject = (s) => {
  let v = String(s || "").trim();
  for (;;) {
    const next = v.replace(/^\s*(re|fwd?|aw|wg)\s*(\[\d+\])?\s*:\s*/i, "");
    if (next === v) break;
    v = next;
  }
  return v.replace(/\s+/g, " ").toLowerCase();
};

export async function inboxOwner(workspaceId) {
  return (await User.findOne({ workspaceId, role: "admin", isActive: true }).sort({ createdAt: 1 })) ||
    (await User.findOne({ workspaceId, isActive: true }).sort({ createdAt: 1 }));
}

/** Finds the customer's contact by email, or creates one (never for an internal address). */
export async function contactForParty(workspaceId, party, direction, { isInternal, create = true } = {}) {
  if (!party?.email || isInternal?.(party.email)) return null;
  const existing = await Contact.findOne({ workspaceId, email: party.email });
  if (existing || !create) return existing;
  const owner = await inboxOwner(workspaceId);
  if (!owner) return null;
  const name = (party.name || party.email).slice(0, 100);
  return Contact.findOneAndUpdate(
    { workspaceId, email: party.email },
    {
      $setOnInsert: {
        workspaceId, ownerId: owner._id, firstName: name, lastName: "", email: party.email, source: "email",
        tags: ["email_lead"], notes: direction === "inbound" ? INBOUND_CONTACT_NOTE : OUTBOUND_CONTACT_NOTE,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
}

const header = (message, name) => (message.payload?.headers || []).find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || "";
const decode = (data) => {
  try { return Buffer.from(String(data || "").replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"); } catch { return ""; }
};
function collectBodies(payload, bodies = { plain: "", html: "" }) {
  if (!payload) return bodies;
  const d = payload.body?.data ? decode(payload.body.data) : "";
  if (payload.mimeType === "text/plain" && d && !bodies.plain) bodies.plain = d;
  if (payload.mimeType === "text/html" && d && !bodies.html) bodies.html = d;
  for (const part of payload.parts || []) collectBodies(part, bodies);
  return bodies;
}
export function htmlToPlain(html) {
  return String(html || "")
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<script[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?\s*>/gi, "\n").replace(/<\/(p|div|tr)>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&amp;/gi, "&")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
}
const hkEndOfToday = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date()).filter((x) => x.type !== "literal").map((x) => [x.type, Number(x.value)]));
  return new Date(Date.UTC(p.year, p.month - 1, p.day, 15, 59, 59, 999));
};

/** The conversation for this message's thread, or one to join (same customer, same subject, active in 30 days). */
async function findConversation(workspaceId, threadId, party, subject, sentAt) {
  const byThread = await Conversation.findOne({ workspaceId, channel: "email", $or: [{ externalThreadId: threadId }, { "metadata.gmailThreadIds": threadId }] });
  if (byThread) return byThread;
  if (!party?.email) return null;
  const want = normaliseSubject(subject);
  const since = new Date((sentAt?.getTime?.() || Date.now()) - JOIN_WINDOW_MS);
  const candidates = await Conversation.find({ workspaceId, channel: "email", status: "open", participantAddress: party.email, lastMessageAt: { $gte: since } })
    .sort({ lastMessageAt: -1 }).limit(20);
  return candidates.find((c) => normaliseSubject(c.subject) === want) || null;
}

/**
 * Stores one Gmail message (format=full). -> "synced" | "skipped".
 * ctx: { workspaceId, isInternal, unreadFromLabel } (unreadFromLabel: count as unread only with Gmail's UNREAD label).
 */
export async function ingestGmailMessage(ctx, message) {
  const { workspaceId, isInternal } = ctx;
  if (!message?.id) return "skipped";
  if (await Message.exists({ workspaceId, "metadata.gmailMessageId": message.id })) return "skipped";
  const fromHeader = header(message, "From");
  const toHeader = header(message, "To");
  const ccHeader = header(message, "Cc");
  const replyToHeader = header(message, "Reply-To");
  const subject = header(message, "Subject") || "(no subject)";
  const bodies = collectBodies(message.payload);
  const body = bodies.plain || htmlToPlain(bodies.html);
  const { direction, party, from } = chooseParty({ from: fromHeader, to: toHeader, cc: ccHeader, replyTo: replyToHeader, body }, isInternal);
  if (!from.email && !party) return "skipped";
  const threadId = message.threadId || message.id;
  const sentAt = message.internalDate ? new Date(Number(message.internalDate)) : new Date();

  let conversation = await findConversation(workspaceId, threadId, party, subject, sentAt);
  const isNew = !conversation;
  let contact = null;
  if (conversation?.contactId) {
    // An existing conversation keeps its contact.
  } else if (party) {
    contact = await contactForParty(workspaceId, party, direction, { isInternal });
  }
  const unread = direction === "inbound" && (!ctx.unreadFromLabel || (message.labelIds || []).includes("UNREAD"));

  if (isNew) {
    conversation = await Conversation.create({
      workspaceId, channel: "email", externalThreadId: threadId,
      contactId: contact?._id, companyId: contact?.companyId || undefined,
      participantName: party ? (party.name || contact?.firstName && `${contact.firstName} ${contact.lastName || ""}`.trim() || party.email) : (from.name || from.email),
      participantAddress: party ? party.email : from.email,
      subject, status: "open", lastMessageAt: sentAt, unreadCount: unread ? 1 : 0,
    });
  } else {
    const set = {};
    if (!conversation.lastMessageAt || sentAt > conversation.lastMessageAt) Object.assign(set, { lastMessageAt: sentAt, subject });
    // A thread that had no customer yet (staff-only so far) takes the first one found.
    if (!conversation.contactId && contact) {
      Object.assign(set, { contactId: contact._id, participantAddress: party.email, participantName: party.name || party.email });
      if (contact.companyId) set.companyId = contact.companyId;
    }
    const update = { ...(Object.keys(set).length ? { $set: set } : {}), ...(unread ? { $inc: { unreadCount: 1 } } : {}) };
    if (conversation.externalThreadId !== threadId) update.$addToSet = { "metadata.gmailThreadIds": threadId };
    if (Object.keys(update).length) await Conversation.updateOne({ _id: conversation._id }, update);
  }

  // A CRM-sent email may have been saved meanwhile (it stores its Gmail id when sent).
  if (await Message.exists({ workspaceId, "metadata.gmailMessageId": message.id })) return "skipped";
  await Message.create({
    workspaceId, conversationId: conversation._id, direction,
    senderName: from.name || from.email, senderAddress: from.email,
    body: String(body || "[Email message has no readable text body]").slice(0, 10000),
    sentAt, status: direction === "inbound" ? "received" : "sent",
    metadata: {
      provider: "gmail", gmailMessageId: message.id, gmailThreadId: threadId, labelIds: message.labelIds || [],
      subject, to: toHeader, ...(ccHeader ? { cc: ccHeader } : {}), ...(replyToHeader ? { replyTo: replyToHeader } : {}),
    },
  });

  if (isNew && direction === "inbound" && party) {
    const owner = await inboxOwner(workspaceId);
    const name = party.name || party.email;
    if (owner)
      await Task.create({
        workspaceId, title: `Respond to new email enquiry — ${name}`.slice(0, 200),
        description: `Review the new inbound email: ${subject}. Reply today and create a deal once the requested service is clear.`,
        contactId: contact?._id, assignedTo: owner._id, createdBy: owner._id, dueAt: hkEndOfToday(), priority: "high", source: "system",
        metadata: { trigger: "new_inbound_email", conversationId: String(conversation._id) },
      });
  }
  return "synced";
}
