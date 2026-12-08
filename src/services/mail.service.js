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
import { buildMime, htmlToText, toGmailRaw } from "../utils/mail.js";
import { getProviderAccessToken, providerJson } from "./providerApi.service.js";

/** Sends; returns { id, threadId, from } from Gmail, or false when Gmail isn't connected. */
export async function sendWorkspaceEmail(workspaceId, { to, subject, text, html, label = "Gmail send" }) {
  const integration = await Integration.findOne({ workspaceId, provider: "gmail", status: "connected" }).lean();
  if (!integration) return false;
  const token = await getProviderAccessToken(workspaceId, "gmail");
  const from = integration.config?.email || integration.accountName || undefined;
  const result = await providerJson(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ raw: toGmailRaw(buildMime({ to, from, subject, text, html })) }),
    },
    label,
  );
  return { id: result?.id || null, threadId: result?.threadId || result?.id || null, from: from || null };
}

const personName = (c) => `${c?.firstName || ""} ${c?.lastName || ""}`.trim();

/** Saves a sent email as the composer does. Never throws; returns the Message or null. */
export async function recordOutboundEmail(workspaceId, { sent, contact, to, subject, text, html, trigger, automatic = true, senderName = "Banyan Workspace" }) {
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
  const sent = await sendWorkspaceEmail(workspaceId, { to, subject, text, html, label });
  if (sent) sent.message = await recordOutboundEmail(workspaceId, { sent, contact, to, subject, text, html, trigger, automatic, ...(senderName ? { senderName } : {}) });
  return sent;
}
