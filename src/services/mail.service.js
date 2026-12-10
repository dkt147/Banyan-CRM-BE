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
export async function sendWorkspaceEmail(workspaceId, { to, cc, bcc, subject, text, html, label = "Gmail send" }) {
  const integration = await Integration.findOne({ workspaceId, provider: "gmail", status: "connected" }).lean();
  if (!integration) return false;
  const token = await getProviderAccessToken(workspaceId, "gmail");
  const from = integration.config?.email || integration.accountName || undefined;
  const result = await providerJson(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ raw: toGmailRaw(buildMime({ to, from, cc, bcc, subject, text, html })) }),
    },
    label,
  );
  return { id: result?.id || null, threadId: result?.threadId || result?.id || null, from: from || null };
}

const personName = (c) => `${c?.firstName || ""} ${c?.lastName || ""}`.trim();

/** Saves a sent email as the composer does. Never throws; returns the Message or null. */
export async function recordOutboundEmail(workspaceId, { sent, contact, to, subject, text, html, trigger, automatic = true, senderName = "Banyan Workspace", copiedTo = null, copyMode = null }) {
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
      },
    });
  } catch (error) {
    console.error("[mail] saving the sent email failed:", error.message);
    return null;
  }
}

/** Customer email: send, then save it on the contact's Emails tab. Same return as sendWorkspaceEmail. */
// automatic: false for emails staff chose to send (suggested messages, 8 Dec).
export async function sendCustomerEmail(workspaceId, { contact, to, subject, text, html, label, trigger, automatic = true, senderName }) {
  const copy = await emailCopyFor(workspaceId, { to, automatic });
  const sent = await sendWorkspaceEmail(workspaceId, { to, subject, text, html, label, ...(copy ? { [copy.mode]: copy.address } : {}) });
  if (sent)
    sent.message = await recordOutboundEmail(workspaceId, {
      sent, contact, to, subject, text, html, trigger, automatic, ...(senderName ? { senderName } : {}),
      copiedTo: copy?.address || null, copyMode: copy?.mode || null,
    });
  return sent;
}

/* ---------- Copy of customer emails (9 Dec, B) ---------- */
export const EMAIL_COPY_DEFAULTS = { enabled: false, address: null, mode: "cc", includeManual: false };
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

export function emailCopySettings(settings) {
  const s = settings?.emailCopy || {};
  return {
    enabled: s.enabled === true,
    address: s.address || null,
    mode: s.mode === "bcc" ? "bcc" : "cc",
    includeManual: s.includeManual === true,
  };
}

/** { address, mode } when this customer email gets a copy, else null. */
export async function emailCopyFor(workspaceId, { to, automatic = true }) {
  const ws = await Workspace.findById(workspaceId).select("settings.emailCopy").lean();
  const s = emailCopySettings(ws?.settings);
  if (!s.enabled || !s.address) return null;
  if (!automatic && !s.includeManual) return null;
  const recipients = String(to || "").toLowerCase().split(/[,;]/).map((x) => x.trim());
  if (recipients.includes(s.address.toLowerCase())) return null;
  return { address: s.address, mode: s.mode };
}

/** PATCH /workspace/email-copy -> { before, after }; 400 INVALID_SETTINGS. */
export async function updateEmailCopySettings(workspaceId, body = {}) {
  const ws = await Workspace.findById(workspaceId).select("settings");
  if (!ws) throw new AppError("Workspace not found.", 404, "NOT_FOUND");
  const before = emailCopySettings(ws.settings);
  const next = { ...before };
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
  if ("address" in body) {
    const a = body.address === null ? "" : String(body.address).trim().toLowerCase();
    if (a && (a.length > 254 || !EMAIL.test(a))) throw bad("The copy address isn't a valid email address.");
    next.address = a || null;
  }
  if (next.enabled && !next.address) throw bad("Enter the email address that gets the copy.");
  ws.settings = { ...(ws.settings || {}), emailCopy: next };
  ws.markModified("settings");
  await ws.save();
  return { before, after: next };
}
