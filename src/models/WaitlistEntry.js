import mongoose from "mongoose";

/* Waitlist for offices and desks (8 Dec, C). First come, first served (createdAt ascending). */
export const WAITLIST_PRODUCTS = ["private_office", "dedicated_desk", "hot_desk", "other"];
export const WAITLIST_STATUSES = ["waiting", "offered", "joined", "removed"];
const schema = new mongoose.Schema(
  {
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: "Workspace", required: true },
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: "Contact", required: true },
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company", default: null },
    product: { type: String, enum: WAITLIST_PRODUCTS, required: true },
    seats: { type: Number, min: 1, max: 100, default: 1 },
    budget: { type: Number, min: 0, default: null }, // HK$ / month
    moveFrom: { type: String, match: /^\d{4}-\d{2}-\d{2}$/, default: null },
    notes: { type: String, maxlength: 1000, default: "" },
    status: { type: String, enum: WAITLIST_STATUSES, default: "waiting" },
    offeredAt: { type: Date, default: null },
    statusChangedAt: { type: Date, default: () => new Date() },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true },
);
schema.index({ workspaceId: 1, status: 1, product: 1, createdAt: 1 });
schema.index({ workspaceId: 1, contactId: 1 });
export const WaitlistEntry = mongoose.model("WaitlistEntry", schema);
