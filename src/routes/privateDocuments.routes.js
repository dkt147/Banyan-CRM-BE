import { Router } from "express";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { requireAuth, requirePermission } from "../middleware/auth.middleware.js";
import { Document } from "../models/Document.js";
import { openPrivateFile, signFileLink, verifyFileLink } from "../services/privateFiles.service.js";
import { AppError } from "../utils/AppError.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { writeAudit } from "../utils/audit.js";

/*
 * Private documents (9 Dec, E2), mounted before the generic /documents routes.
 *   GET /documents/:id/download -> { url, expiresAt }: a signed link valid for 10 minutes (records.write).
 *   GET /documents/:id/file?exp&uid&sig -> the file, inline, never cached. No session needed: the
 *     signature is the permission. Both are audit-logged.
 */
const r = Router();

async function privateDoc(id, workspaceId = null) {
  if (!mongoose.isValidObjectId(id)) return null;
  return Document.findOne({ _id: id, private: true, storage: "gridfs", ...(workspaceId ? { workspaceId } : {}) }).lean();
}

r.get(
  "/:id/download",
  requireAuth,
  requirePermission("records.write"),
  asyncHandler(async (req, res) => {
    const doc = await privateDoc(req.params.id, req.workspaceId);
    if (!doc) throw new AppError("Document not found.", 404, "NOT_FOUND");
    const { exp, uid, sig } = signFileLink(doc._id, req.user._id);
    const base = env.PUBLIC_API_URL || `${req.protocol}://${req.get("host")}`;
    const url = `${base}/api/v1/documents/${doc._id}/file?${new URLSearchParams({ exp: String(exp), uid, sig })}`;
    await writeAudit(req, {
      action: "document.link", entityType: "document", entityId: doc._id,
      after: { applicationId: doc.applicationId, kind: doc.kind, expiresAt: new Date(exp) },
    });
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data: { url, expiresAt: new Date(exp).toISOString() } });
  }),
);

r.get(
  "/:id/file",
  asyncHandler(async (req, res) => {
    const doc = await privateDoc(req.params.id);
    if (!doc || !verifyFileLink(doc._id, req.query))
      return res.status(403).type("text/plain").send("This link has expired or isn't valid. Open the document again from the CRM.");
    await writeAudit(
      { workspaceId: doc.workspaceId, user: mongoose.isValidObjectId(req.query.uid) ? { _id: req.query.uid } : null, ip: req.ip, headers: req.headers },
      { action: "document.open", entityType: "document", entityId: doc._id, after: { applicationId: doc.applicationId, kind: doc.kind } },
    );
    const safeName = String(doc.name || "document").replace(/[^\w.\- ()]+/g, "_");
    res.set({
      "Content-Type": doc.contentType || "application/octet-stream",
      "Content-Disposition": `inline; filename="${safeName}"`,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    if (doc.size) res.set("Content-Length", String(doc.size));
    const stream = openPrivateFile(doc.storageKey);
    stream.once("error", (error) => {
      console.error("[documents] stream failed:", error.message);
      if (!res.headersSent) res.status(404).type("text/plain").send("The file is no longer available.");
      else res.destroy();
    });
    stream.pipe(res);
  }),
);

export default r;
