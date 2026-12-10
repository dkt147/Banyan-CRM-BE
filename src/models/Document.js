import mongoose from "mongoose";
const schema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    name: { type: String, required: true },
    type: String,
    url: String,
    storageKey: String,
    mimeType: String,
    size: Number,
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: "Contact" },
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company" },
    dealId: { type: mongoose.Schema.Types.ObjectId, ref: "Deal" },
    agreementId: { type: mongoose.Schema.Types.ObjectId, ref: "Agreement" },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    // Private files (9 Dec, E): stored in GridFS (bucket privateFiles), never at a public URL.
    storage: { type: String, enum: ["url", "gridfs"], default: undefined },
    kind: { type: String, enum: ["id_document", "br_certificate", "ci_certificate", "address_proof", "other"], default: undefined },
    contentType: String,
    private: { type: Boolean, default: false },
    applicationId: { type: mongoose.Schema.Types.ObjectId, ref: "Application", default: undefined },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true },
);
schema.index({ workspaceId: 1, applicationId: 1 });
export const Document = mongoose.model("Document", schema);
