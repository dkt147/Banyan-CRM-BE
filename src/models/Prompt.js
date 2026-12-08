import mongoose from "mongoose";

/*
 * Suggested messages ("prompts", 8 Dec, A). The CRM suggests; staff edit, send or ignore. Nothing here
 * is sent automatically. dedupeKey is unique per workspace, so the daily job can run every hour and an
 * ignored suggestion is never created again.
 */
const ref = (model) => ({ type: mongoose.Schema.Types.ObjectId, ref: model, default: null });
const schema = new mongoose.Schema(
  {
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: "Workspace", required: true },
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: "Contact", required: true },
    companyId: ref("Company"),
    membershipId: ref("Membership"),
    bookingId: ref("Booking"),
    dealId: ref("Deal"),
    calendarEventId: ref("CalendarEvent"),
    kind: { type: String, required: true, maxlength: 40 },
    title: { type: String, required: true, maxlength: 160 },
    dueDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // HK date
    channel: { type: String, enum: ["email", "whatsapp"], required: true },
    subject: { type: String, maxlength: 998, default: "" },
    body: { type: String, maxlength: 20000, default: "" },
    whatsapp: {
      templateName: { type: String, default: null },
      language: { type: String, default: null },
      params: { type: [String], default: undefined },
      text: { type: String, maxlength: 4096, default: null },
    },
    status: { type: String, enum: ["open", "sent", "ignored", "expired"], default: "open" },
    sentAt: { type: Date, default: null },
    sentBy: ref("User"),
    sentChannel: { type: String, enum: ["email", "whatsapp", null], default: null },
    messageId: ref("Message"),
    ignoredAt: { type: Date, default: null },
    ignoredBy: ref("User"),
    ignoreReason: { type: String, maxlength: 300, default: null },
    editedAt: { type: Date, default: null },
    editedBy: ref("User"),
    expiredAt: { type: Date, default: null },
    dedupeKey: { type: String, required: true, maxlength: 300 },
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
    createdBy: ref("User"),
    source: { type: String, enum: ["rule", "manual", "bulk"], default: "rule" },
  },
  { timestamps: true },
);
schema.index({ workspaceId: 1, status: 1, dueDate: 1 });
schema.index({ workspaceId: 1, contactId: 1, createdAt: -1 });
schema.index({ workspaceId: 1, dedupeKey: 1 }, { unique: true });
export const Prompt = mongoose.model("Prompt", schema);
