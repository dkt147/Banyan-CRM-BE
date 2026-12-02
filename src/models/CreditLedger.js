import mongoose from "mongoose";

/*
 * Meeting room credit ledger (client meeting 19 Nov, §5). 1 credit = 1 hour, per holder per Hong
 * Kong month. Usage = "use" minus "refund"; "adjust" changes the month's allowance (+/-).
 * Holder (3 Dec): holderType "company" (companyId is the holder) or "contact" (contactId is the holder,
 * companyId null: a person's own allowance). Rows without holderType are company rows (all rows before 3 Dec).
 * contactId on a company row is the person the booking was for.
 * One "use" and at most one "refund" per booking ref (unique), so retries and webhooks are safe.
 */
const schema = new mongoose.Schema(
  {
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: "Workspace", required: true },
    holderType: { type: String, enum: ["company", "contact"], default: "company" },
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Company",
      default: null,
      required: function () { return this.holderType !== "contact"; },
    },
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    type: { type: String, enum: ["use", "refund", "adjust"], required: true },
    hours: { type: Number, required: true },
    bookingRef: { type: String, default: null },
    creditRef: { type: String, default: null },
    room: { type: String, default: null },
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: "Contact", default: null },
    by: { type: String, default: null },
    note: { type: String, maxlength: 500, default: null },
    at: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);
schema.index({ workspaceId: 1, companyId: 1, month: 1 });
schema.index({ workspaceId: 1, month: 1 });
schema.index({ workspaceId: 1, holderType: 1, contactId: 1, month: 1 });
schema.index(
  { workspaceId: 1, bookingRef: 1, type: 1 },
  { unique: true, partialFilterExpression: { bookingRef: { $type: "string" }, type: { $in: ["use", "refund"] } } },
);
export const CreditLedger = mongoose.model("CreditLedger", schema);
