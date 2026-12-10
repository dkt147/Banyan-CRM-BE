import mongoose from "mongoose";
import { normalizePhone } from "../utils/phone.js";
const schema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    firstName: { type: String, required: true, trim: true, maxlength: 100 },
    lastName: { type: String, trim: true, default: "" },
    email: { type: String, lowercase: true, trim: true, index: true },
    phone: String,
    whatsapp: String,
    // How the customer wants to be contacted (8 Dec, B): suggested messages default to it.
    preferredChannel: { type: String, enum: ["email", "whatsapp", null], default: null },
    // Digits-only copy of phone (or WhatsApp when phone is empty). Used for
    // email-then-phone contact matching on website bookings and for search.
    phoneNormalized: { type: String, default: null },
    jobTitle: String,
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Company",
      index: true,
    },
    tags: [String],
    source: String,
    language: { type: String, default: "en" },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    notes: String,
    // "MM-DD" or "YYYY-MM-DD" (26 Nov, C); birthdayMonthDay is derived for "birthdays this week".
    birthday: { type: String, default: null },
    birthdayMonthDay: { type: String, default: null },
    isArchived: { type: Boolean, default: false, index: true },
    // Monthly meeting-room allowance in hours (0 = no credit tracking).
    meetingRoomCreditHours: { type: Number, default: 0, min: 0 },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    // Consent and engagement (Developer Brief v2.1, section 5 / 6.4 / 6.5).
    marketingConsentAt: { type: Date, default: null },
    consentSource: { type: String, default: null },
    consentText: { type: String, default: null },
    consentIp: { type: String, default: null },
    unsubscribedAt: { type: Date, default: null },
    lastEngagedAt: { type: Date, default: null },
    whatsappOptInAt: { type: Date, default: null },
    // Referral links (9 Dec, F): code is unique per workspace (partial index below).
    referralCode: { type: String, default: undefined },
    referredBy: { type: mongoose.Schema.Types.ObjectId, ref: "Contact", default: null, index: true },
    referredAt: { type: Date, default: null },
    referralDiscountUsedAt: { type: Date, default: null },
  },
  { timestamps: true, toJSON: { virtuals: true } },
);
schema.virtual("fullName").get(function () {
  return `${this.firstName} ${this.lastName}`.trim();
});
schema.pre("validate", function setPhoneNormalized() {
  if (this.isModified("phone") || this.isModified("whatsapp") || this.isNew)
    this.phoneNormalized = normalizePhone(this.phone) || normalizePhone(this.whatsapp);
});
schema.pre("validate", function setBirthdayMonthDay() {
  if (this.isModified("birthday") || this.isNew) this.birthdayMonthDay = this.birthday ? String(this.birthday).slice(-5) : null;
});
function syncBirthdayOnUpdate() {
  const update = this.getUpdate() || {};
  const set = update.$set || update;
  if (!("birthday" in set) || set.birthday === undefined) return;
  const md = set.birthday ? String(set.birthday).slice(-5) : null;
  if (update.$set) update.$set.birthdayMonthDay = md;
  else update.birthdayMonthDay = md;
  this.setUpdate(update);
}
schema.pre("findOneAndUpdate", syncBirthdayOnUpdate);
schema.pre("updateOne", syncBirthdayOnUpdate);
schema.pre("updateMany", syncBirthdayOnUpdate);
// Keep phoneNormalized in sync for findOneAndUpdate/updateOne paths used by services.
function syncPhoneOnUpdate() {
  const update = this.getUpdate() || {};
  const set = update.$set || update;
  if (!("phone" in set) && !("whatsapp" in set)) return;
  const phone = "phone" in set ? set.phone : undefined;
  const whatsapp = "whatsapp" in set ? set.whatsapp : undefined;
  const normalized = normalizePhone(phone) || normalizePhone(whatsapp);
  // Only overwrite when both values are known from this update or a value resolved.
  if (normalized || ("phone" in set && "whatsapp" in set)) {
    if (update.$set) update.$set.phoneNormalized = normalized;
    else update.phoneNormalized = normalized;
    this.setUpdate(update);
  }
}
schema.pre("findOneAndUpdate", syncPhoneOnUpdate);
schema.pre("updateOne", syncPhoneOnUpdate);
schema.index({ workspaceId: 1, email: 1 });
schema.index({ workspaceId: 1, createdAt: -1 });
schema.index({ workspaceId: 1, birthdayMonthDay: 1 });
schema.index({ workspaceId: 1, phoneNormalized: 1 });
schema.index({ workspaceId: 1, lastEngagedAt: 1 });
schema.index(
  { workspaceId: 1, referralCode: 1 },
  { unique: true, partialFilterExpression: { referralCode: { $type: "string" } }, name: "referral_code_unique" },
);
// The contact's own `language` field ("zh", …) must not be read as the text-search
// language: MongoDB rejects unsupported values and the write fails. The migration drops
// the old index (firstName_text_lastName_text_email_text) that had this problem.
schema.index(
  { firstName: "text", lastName: "text", email: "text" },
  { name: "contact_text_search", default_language: "none", language_override: "textSearchLanguage" },
);
export const Contact = mongoose.model("Contact", schema);
