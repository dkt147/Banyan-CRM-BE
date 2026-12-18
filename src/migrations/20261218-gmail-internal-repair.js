/*
 * Round 18 Dec, one-time repair: staff emails that the Gmail sync linked to the staff member.
 *  1. Email conversations whose participantAddress or linked contact's email is internal: find the external
 *     party from the stored messages (same rule as the sync: To, Cc, Reply-To, then forwarded header blocks),
 *     set participantAddress / participantName / contactId (the contact is created if needed), mark messages
 *     sent by internal addresses as outbound. No external party: contactId is cleared.
 *  2. Open "Respond to new email enquiry" tasks for those conversations or internal contacts: cancelled, with a note.
 *  3. Contacts auto-created for internal addresses: deleted only when nothing else references them; otherwise
 *     kept and listed (staff addresses only).
 * Reads the database only; Gmail is never called. Cc and Reply-To were not stored before 18 Dec, so old
 * messages are judged on To and the body.
 */
import mongoose from "mongoose";
import { Activity } from "../models/Activity.js";
import { Contact } from "../models/Contact.js";
import { Conversation } from "../models/Conversation.js";
import { Integration } from "../models/Integration.js";
import { Message } from "../models/Message.js";
import { Prompt } from "../models/Prompt.js";
import { Task } from "../models/Task.js";
import { Workspace } from "../models/Workspace.js";
import { chooseParty, contactForParty, INBOUND_CONTACT_NOTE, internalMatcher } from "../services/gmailIngest.service.js";

export const id = "20261218-gmail-internal-repair";
const OPEN_TASK = ["pending", "in_progress", "snoozed"];
const CANCEL_NOTE = "Cancelled automatically (18 Dec 2026): this task was created for an email from the team, not a customer enquiry.";
// Models whose records keep a contact (anything here means the contact is in use and is not deleted).
const BLOCKERS = ["Deal", "Booking", "Invoice", "Membership", "Agreement", "Application", "CalendarEvent", "CheckIn", "CreditLedger",
  "DayPassAccount", "DayPassEntry", "Document", "EventRegistration", "FormSubmission", "LoyaltyAccount", "LoyaltyLedger", "LoyaltyRedemption", "WaitlistEntry"];

async function model(name) {
  return mongoose.models[name] || (await import(`../models/${name}.js`))[name];
}

export async function up({ apply, log }) {
  const totals = { conversations: 0, relinked: 0, cleared: 0, contactsCreated: 0, messagesOutbound: 0, tasksCancelled: 0, contactsDeleted: 0, contactsKept: 0 };
  const kept = [];
  for (const ws of await Workspace.find({}).select("_id name").lean()) {
    const workspaceId = ws._id;
    const integration = await Integration.findOne({ workspaceId, provider: "gmail" }).select("accountName config").lean();
    const isInternal = await internalMatcher(workspaceId, integration?.config?.email || integration?.accountName);

    const internalContacts = (await Contact.find({ workspaceId, email: { $exists: true, $ne: null } }).select("email firstName lastName notes").lean())
      .filter((c) => isInternal(c.email));
    const internalContactIds = new Set(internalContacts.map((c) => String(c._id)));

    const conversations = await Conversation.find({ workspaceId, channel: "email" }).select("participantAddress participantName contactId unreadCount").lean();
    const candidates = conversations.filter((c) => isInternal(c.participantAddress) || (c.contactId && internalContactIds.has(String(c.contactId))));
    const candidateIds = new Set();
    for (const conv of candidates) {
      totals.conversations += 1;
      candidateIds.add(String(conv._id));
      const messages = await Message.find({ conversationId: conv._id }).sort({ sentAt: 1 }).select("direction status senderAddress senderName body metadata").lean();
      let found = null;
      let inboundLeft = 0;
      for (const m of messages) {
        const r = chooseParty({ from: m.senderAddress, to: m.metadata?.to, cc: m.metadata?.cc, replyTo: m.metadata?.replyTo, body: m.body }, isInternal);
        if (!found && r.party) found = { party: { ...r.party, name: r.party.name || (r.direction === "inbound" ? m.senderName : "") }, direction: r.direction };
        if (isInternal(m.senderAddress) && m.direction !== "outbound") {
          totals.messagesOutbound += 1;
          if (apply) await Message.updateOne({ _id: m._id }, { $set: { direction: "outbound", status: "sent" } });
        } else if (m.direction === "inbound") inboundLeft += 1;
      }
      const set = {};
      const unset = {};
      if (found) {
        let contact = await contactForParty(workspaceId, found.party, found.direction, { isInternal, create: false });
        if (!contact) {
          totals.contactsCreated += 1;
          if (apply) contact = await contactForParty(workspaceId, found.party, found.direction, { isInternal });
        }
        totals.relinked += 1;
        Object.assign(set, { participantAddress: found.party.email, participantName: found.party.name || [contact?.firstName, contact?.lastName].filter(Boolean).join(" ") || found.party.email });
        if (contact) {
          set.contactId = contact._id;
          if (contact.companyId) set.companyId = contact.companyId;
          else unset.companyId = "";
        }
      } else {
        totals.cleared += 1;
        Object.assign(unset, { contactId: "", companyId: "" });
      }
      if (!inboundLeft && conv.unreadCount) set.unreadCount = 0;
      if (apply) await Conversation.updateOne({ _id: conv._id }, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) });
    }

    const tasks = await Task.find({
      workspaceId, status: { $in: OPEN_TASK }, "metadata.trigger": "new_inbound_email",
      $or: [{ "metadata.conversationId": { $in: [...candidateIds] } }, { contactId: { $in: [...internalContactIds].map((x) => new mongoose.Types.ObjectId(x)) } }],
    }).select("_id description").lean();
    const cancelledIds = new Set(tasks.map((t) => String(t._id)));
    totals.tasksCancelled += tasks.length;
    if (apply)
      for (const t of tasks)
        await Task.updateOne({ _id: t._id }, { $set: { status: "cancelled", description: `${t.description ? `${t.description}\n\n` : ""}${CANCEL_NOTE}`, "metadata.cancelledBy": id } });

    for (const c of internalContacts.filter((x) => x.notes === INBOUND_CONTACT_NOTE)) {
      const reasons = [];
      for (const name of BLOCKERS) if (await (await model(name)).exists({ contactId: c._id })) reasons.push(name);
      if (await Activity.exists({ contactId: c._id, type: "note" })) reasons.push("notes");
      const otherTasks = (await Task.find({ contactId: c._id }).select("_id").lean()).filter((t) => !cancelledIds.has(String(t._id)));
      if (otherTasks.length) reasons.push("tasks");
      if (await Prompt.exists({ contactId: c._id, status: { $ne: "open" } })) reasons.push("sent suggested messages");
      // Conversations are relinked above; in a dry run only conversations outside the repair count.
      if (await Conversation.exists({ contactId: c._id, _id: { $nin: [...candidateIds].map((x) => new mongoose.Types.ObjectId(x)) } })) reasons.push("conversations");
      if (reasons.length) {
        totals.contactsKept += 1;
        kept.push(`${c.email} (${reasons.join(", ")})`);
        continue;
      }
      totals.contactsDeleted += 1;
      if (apply) {
        await Activity.deleteMany({ contactId: c._id, type: { $ne: "note" } });
        await Prompt.deleteMany({ contactId: c._id, status: "open" });
        await Task.updateMany({ contactId: c._id, _id: { $in: [...cancelledIds].map((x) => new mongoose.Types.ObjectId(x)) } }, { $unset: { contactId: "" } });
        await Contact.deleteOne({ _id: c._id, workspaceId });
      }
    }
  }
  const w = apply ? "" : "would be ";
  log(`email conversations with an internal participant: ${totals.conversations}; ${w}relinked to the customer: ${totals.relinked} (contacts ${w}created: ${totals.contactsCreated}); ${w}left without a contact: ${totals.cleared}`);
  log(`messages ${w}marked outbound: ${totals.messagesOutbound}; enquiry tasks ${w}cancelled: ${totals.tasksCancelled}`);
  log(`contacts auto-created for internal addresses: ${w}deleted ${totals.contactsDeleted}, kept ${totals.contactsKept}${kept.length ? `: ${kept.join("; ")}` : ""}`);
  return totals;
}

export async function down({ apply, log }) {
  log(`${apply ? "kept" : "would keep"} the repair (it fixes wrong links; the old state is not restored)`);
}
