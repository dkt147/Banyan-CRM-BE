import mongoose from "mongoose";

/*
 * Virtual Office applications from the website (9 Dec, E). Identity and company documents are
 * personal data (PDPO): the files live in GridFS (privateFiles), are opened only through short-lived
 * signed links, every open is audit-logged, and they are deleted by the retention job.
 */
export const APPLICATION_STATUSES = ["submitted", "in_review", "needs_info", "approved", "rejected"];
export const OPEN_APPLICATION_STATUSES = ["submitted", "in_review", "needs_info"];

const schema = new mongoose.Schema(
  {
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    type: { type: String, enum: ["virtual_office"], default: "virtual_office" },
    status: { type: String, enum: APPLICATION_STATUSES, default: "submitted" },
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: "Contact", required: true, index: true },
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company", default: null },
    applicantName: { type: String, maxlength: 200 },
    companyName: { type: String, maxlength: 200 },
    brNumber: { type: String, maxlength: 40, default: null },
    businessNature: { type: String, maxlength: 500 },
    directors: { type: [String], default: [] },
    planId: { type: mongoose.Schema.Types.ObjectId, ref: "MembershipPlan", default: null },
    planName: { type: String, maxlength: 200 },
    startDate: { type: String, default: null }, // "YYYY-MM-DD"
    mailHandling: { type: String, enum: ["hold", "forward", "scan"], default: "hold" },
    forwardAddress: { type: String, maxlength: 500, default: null },
    message: { type: String, maxlength: 2000, default: null },
    documents: [{ type: mongoose.Schema.Types.ObjectId, ref: "Document" }],
    consentAt: { type: Date, required: true },
    source: { type: String, default: "website" },
    notes: { type: String, maxlength: 1000, default: null },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    reviewedAt: { type: Date, default: null },
    membershipId: { type: mongoose.Schema.Types.ObjectId, ref: "Membership", default: null },
    rejectedAt: { type: Date, default: null },
    documentsDeletedAt: { type: Date, default: null },
    statusChangedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);
schema.index({ workspaceId: 1, type: 1, status: 1, createdAt: -1 });
export const Application = mongoose.model("Application", schema);
