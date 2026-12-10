import mongoose from "mongoose";
import { REVENUE_TYPE_KEYS } from "../utils/revenueTypes.js";
const schema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: "Contact" },
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company" },
    dealId: { type: mongoose.Schema.Types.ObjectId, ref: "Deal" },
    membershipId: { type: mongoose.Schema.Types.ObjectId, ref: "Membership" },
    invoiceNumber: String,
    // Bearer token for the customer-facing invoice payment page.
    publicPaymentToken: { type: String, select: false },
    provider: { type: String, default: "xero" },
    externalId: String,
    description: String,
    subtotal: { type: Number, default: 0 },
    tax: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
    currency: { type: String, default: "HKD" },
    dueAt: Date,
    paidAt: Date,
    status: {
      type: String,
      enum: ["draft", "awaiting", "overdue", "paid", "cancelled"],
      default: "draft",
      index: true,
    },
    recurring: { type: Boolean, default: false },
    // Xero sales account type (9 Dec, A2). null = worked out at sync from the membership or source.
    revenueType: { type: String, enum: [...REVENUE_TYPE_KEYS, null], default: null },
    source: String,
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true },
);
schema.index({ workspaceId: 1, status: 1, dueAt: 1 });
schema.index({ workspaceId: 1, provider: 1, externalId: 1 }); // Xero pull upsert (26 Nov, E)
schema.index({ publicPaymentToken: 1 }, { unique: true, sparse: true });
export const Invoice = mongoose.model("Invoice", schema);
