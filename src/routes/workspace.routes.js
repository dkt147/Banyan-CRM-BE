import { Router } from "express";
import { requireAuth, requirePermission } from "../middleware/auth.middleware.js";
import * as c from "../controllers/workspace.controller.js";
import { Workspace } from "../models/Workspace.js";
import { emailCopySettings, updateEmailCopySettings } from "../services/mail.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { writeAudit } from "../utils/audit.js";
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
r.get("/", c.get);
r.patch("/", c.update);
export default r;
