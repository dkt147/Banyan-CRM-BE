/*
 * Send email through the workspace's connected Gmail account (server-side jobs: renewal reminders,
 * day pass emails, form notifications). Returns false when Gmail is not connected instead of throwing.
 *
 * sendCustomerEmail (round 30 Nov, E) also saves the email on the contact's Emails tab: the same
 * Conversation + outbound Message (with the Gmail id) that the email composer creates. Used for
 * customer emails (day pass balance, low balance, membership renewal reminders); staff form
 * notifications keep using sendWorkspaceEmail only.
 */
import { Conversation } from "../models/Conversation.js";
import { Integration } from "../models/Integration.js";
import { Message } from "../models/Message.js";
import { Workspace } from "../models/Workspace.js";
import { AppError } from "../utils/AppError.js";
import { buildMime, htmlToText, toGmailRaw } from "../utils/mail.js";
import { getProviderAccessToken, providerJson } from "./providerApi.service.js";

/** Sends; returns { id, threadId, from } from Gmail, or false when Gmail isn't connected. */
export async function sendWorkspaceEmail(workspaceId, { to, cc, bcc, subject, text, html, attachments, label = "Gmail send" }) {
  const integration = await Integration.findOne({ workspaceId, provider: "gmail", status: "connected" }).lean();
  if (!integration) return false;
  const token = await getProviderAccessToken(workspaceId, "gmail");
  const from = integration.config?.email || integration.accountName || undefined;
  const result = await providerJson(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ raw: toGmailRaw(buildMime({ to, from, cc, bcc, subject, text, html, attachments })) }),
    },
    label,
  );
  return { id: result?.id || null, threadId: result?.threadId || result?.id || null, from: from || null };
}

const personName = (c) => `${c?.firstName || ""} ${c?.lastName || ""}`.trim();

/** Saves a sent email as the composer does. Never throws; returns the Message or null. */
export async function recordOutboundEmail(workspaceId, { sent, contact, to, subject, text, html, trigger, automatic = true, senderName = "Banyan Workspace", copiedTo = null, copyMode = null, attachmentNames = null }) {
  try {
    const sentAt = new Date();
    const threadId = sent?.threadId || sent?.id;
    const recipient = String(to || "").trim();
    const fields = {
      workspaceId, channel: "email",
      contactId: contact?._id || undefined,
      companyId: contact?.companyId?._id || contact?.companyId || undefined,
      participantName: personName(contact) || recipient,
      participantAddress: recipient,
      status: "open",
    };
    const conversation = threadId
      ? await Conversation.findOneAndUpdate(
          { workspaceId, channel: "email", externalThreadId: threadId },
          { $setOnInsert: { ...fields, externalThreadId: threadId }, $set: { subject, lastMessageAt: sentAt } },
          { new: true, upsert: true, setDefaultsOnInsert: true },
        )
      : await Conversation.create({ ...fields, subject, lastMessageAt: sentAt });
    return await Message.create({
      workspaceId,
      conversationId: conversation._id,
      direction: "outbound",
      senderName,
      senderAddress: sent?.from || "",
      body: text || htmlToText(html || "") || subject || "(no text)",
      sentAt,
      status: "sent",
      metadata: {
        provider: "gmail",
        gmailMessageId: sent?.id || "",
        gmailThreadId: threadId || "",
        to: recipient,
        subject,
        automatic,
        trigger,
        // Copy of customer emails (9 Dec, B).
        copiedTo,
        copyMode,
        ...(attachmentNames?.length ? { attachments: attachmentNames } : {}),
      },
    });
  } catch (error) {
    console.error("[mail] saving the sent email failed:", error.message);
    return null;
  }
}

/** Customer email: send, then save it on the contact's Emails tab. Same return as sendWorkspaceEmail. */
// automatic: false for emails staff chose to send (suggested messages, 8 Dec).
export async function sendCustomerEmail(workspaceId, { contact, to, subject, text, html, attachments, label, trigger, automatic = true, senderName }) {
  const copy = await emailCopyFor(workspaceId, { to, automatic });
  const sent = await sendWorkspaceEmail(workspaceId, { to, subject, text, html, attachments, label, ...(copy ? { [copy.mode]: copy.addresses.join(", ") } : {}) });
  if (sent)
    sent.message = await recordOutboundEmail(workspaceId, {
      sent, contact, to, subject, text, html, trigger, automatic, ...(senderName ? { senderName } : {}),
      // copiedTo: a comma-separated list since 16 Dec (one address before).
      copiedTo: copy ? copy.addresses.join(", ") : null, copyMode: copy?.mode || null,
      attachmentNames: (attachments || []).map((a) => a.filename),
    });
  return sent;
}

/* ---------- Copy of customer emails (9 Dec, B; up to 3 addresses since 16 Dec) ---------- */
export const MAX_COPY_ADDRESSES = 3;
export const EMAIL_COPY_DEFAULTS = { enabled: false, addresses: [], address: null, mode: "cc", includeManual: false };
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const normEmail = (v) => String(v ?? "").trim().toLowerCase();
const uniq = (list) => [...new Set(list)];

/** Stored settings -> API shape. The old single `address` is read as a one-item list. */
export function emailCopySettings(settings) {
  const s = settings?.emailCopy || {};
  const stored = Array.isArray(s.addresses) ? s.addresses : s.address ? [s.address] : [];
  const addresses = uniq(stored.map(normEmail).filter(Boolean)).slice(0, MAX_COPY_ADDRESSES);
  return {
    enabled: s.enabled === true,
    addresses,
    address: addresses[0] || null, // kept for older clients
    mode: s.mode === "bcc" ? "bcc" : "cc",
    includeManual: s.includeManual === true,
  };
}

/** { addresses, mode } when this customer email gets a copy, else null. Recipients are never copied. */
export async function emailCopyFor(workspaceId, { to, automatic = true }) {
  const ws = await Workspace.findById(workspaceId).select("settings.emailCopy").lean();
  const s = emailCopySettings(ws?.settings);
  if (!s.enabled || !s.addresses.length) return null;
  if (!automatic && !s.includeManual) return null;
  const recipients = new Set(String(to || "").toLowerCase().split(/[,;]/).map((x) => x.replace(/^.*<([^>]+)>.*$/, "$1").trim()));
  const addresses = s.addresses.filter((a) => !recipients.has(a));
  return addresses.length ? { addresses, mode: s.mode } : null;
}

/** PATCH /workspace/email-copy -> { before, after }; 400 INVALID_SETTINGS. */
export async function updateEmailCopySettings(workspaceId, body = {}) {
  const ws = await Workspace.findById(workspaceId).select("settings");
  if (!ws) throw new AppError("Workspace not found.", 404, "NOT_FOUND");
  const before = emailCopySettings(ws.settings);
  const next = { ...before, addresses: [...before.addresses] };
  const bad = (message) => new AppError(message, 400, "INVALID_SETTINGS");
  if ("enabled" in body) {
    if (typeof body.enabled !== "boolean") throw bad("enabled must be true or false.");
    next.enabled = body.enabled;
  }
  if ("includeManual" in body) {
    if (typeof body.includeManual !== "boolean") throw bad("includeManual must be true or false.");
    next.includeManual = body.includeManual;
  }
  if ("mode" in body) {
    if (!["cc", "bcc"].includes(body.mode)) throw bad('How must be "cc" or "bcc".');
    next.mode = body.mode;
  }
  let list = null;
  if ("addresses" in body) {
    if (body.addresses === null) list = [];
    else if (!Array.isArray(body.addresses)) throw bad("addresses must be a list of email addresses.");
    else list = body.addresses;
  } else if ("address" in body) {
    // Older clients: one address, or null/"" to clear.
    list = body.address === null || normEmail(body.address) === "" ? [] : [body.address];
  }
  if (list) {
    if (list.some((a) => typeof a !== "string")) throw bad("addresses must be a list of email addresses.");
    const cleaned = uniq(list.map(normEmail).filter(Boolean));
    if (cleaned.length > MAX_COPY_ADDRESSES) throw bad(`Up to ${MAX_COPY_ADDRESSES} copy addresses.`);
    const invalid = cleaned.find((a) => a.length > 254 || !EMAIL.test(a));
    if (invalid) throw bad(`${invalid} isn't a valid email address.`);
    next.addresses = cleaned;
  }
  next.address = next.addresses[0] || null;
  if (next.enabled && !next.addresses.length) throw bad("Enter at least one email address that gets the copy.");
  const stored = { enabled: next.enabled, addresses: next.addresses, mode: next.mode, includeManual: next.includeManual };
  ws.settings = { ...(ws.settings || {}), emailCopy: stored };
  ws.markModified("settings");
  await ws.save();
  return { before, after: next };
}
