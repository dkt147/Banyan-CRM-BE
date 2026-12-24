import { Router } from "express";
import { requireAuth, requirePermission } from "../middleware/auth.middleware.js";
import * as c from "../controllers/workspace.controller.js";
import { Workspace } from "../models/Workspace.js";
import { emailCopySettings, updateEmailCopySettings } from "../services/mail.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { writeAudit } from "../utils/audit.js";
import { getCapacity, updateCapacity } from "../services/capacity.service.js";
import { businessDetails } from "../services/invoicePdf.service.js";
import { AppError } from "../utils/AppError.js";
const r = Router();
r.use(requireAuth);
// Copy of customer emails (9 Dec, B).
r.get(
  "/email-copy",
  asyncHandler(async (req, res) => {
    const ws = await Workspace.findById(req.workspaceId).select("settings.emailCopy").lean();
    res.json({ success: true, data: emailCopySettings(ws?.settings) });
  }),
);
r.patch(
  "/email-copy",
  requirePermission("workspace.manage"),
  asyncHandler(async (req, res) => {
    const { before, after } = await updateEmailCopySettings(req.workspaceId, req.body || {});
    await writeAudit(req, { action: "email_copy.update", entityType: "workspace", entityId: req.workspaceId, before, after });
    res.json({ success: true, data: after });
  }),
);
// Desk and office capacity for the dashboard occupancy card (25 Dec, item 1).
r.get(
  "/capacity",
  asyncHandler(async (req, res) => res.json({ success: true, data: await getCapacity(req.workspaceId) })),
);
r.patch(
  "/capacity",
  requirePermission("workspace.manage"),
  asyncHandler(async (req, res) => {
    const { before, after } = await updateCapacity(req.workspaceId, req.body || {});
    await writeAudit(req, { action: "capacity.update", entityType: "workspace", entityId: req.workspaceId, before, after });
    res.json({ success: true, data: after });
  }),
);
// Name and address printed on receipt / invoice PDFs (25 Dec, item 2).
r.get(
  "/business-details",
  asyncHandler(async (req, res) => {
    const ws = await Workspace.findById(req.workspaceId).select("name settings.business").lean();
    res.json({ success: true, data: businessDetails(ws) });
  }),
);
r.patch(
  "/business-details",
  requirePermission("workspace.manage"),
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const ws = await Workspace.findById(req.workspaceId).select("name settings");
    if (!ws) throw new AppError("Workspace not found.", 404, "NOT_FOUND");
    const before = { ...(ws.settings?.business || {}) };
    const next = { ...before };
    for (const [k, max] of [["name", 150], ["address", 500]]) {
      if (!(k in body)) continue;
      const v = body[k] == null ? "" : String(body[k]).trim();
      if (v.length > max) throw new AppError(`${k} must be ${max} characters or fewer.`, 400, "VALIDATION_ERROR");
      if (v) next[k] = v;
      else delete next[k];
    }
    ws.settings = { ...(ws.settings || {}), business: next };
    ws.markModified("settings");
    await ws.save();
    await writeAudit(req, { action: "business_details.update", entityType: "workspace", entityId: req.workspaceId, before, after: next });
    res.json({ success: true, data: businessDetails(ws) });
  }),
);
r.get("/", c.get);
r.patch("/", c.update);
export default r;
