import { Router } from "express";
import { requireAuth, requirePermission } from "../middleware/auth.middleware.js";
import { getReferralSettings, updateReferralSettings } from "../services/referral.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { writeAudit } from "../utils/audit.js";

// Referral links settings (9 Dec, F).
const r = Router();
r.use(requireAuth);
r.get("/settings", asyncHandler(async (req, res) => res.json({ success: true, data: await getReferralSettings(req.workspaceId) })));
r.patch(
  "/settings",
  requirePermission("workspace.manage"),
  asyncHandler(async (req, res) => {
    const { before, after } = await updateReferralSettings(req.workspaceId, req.body || {});
    await writeAudit(req, { action: "referral_settings.update", entityType: "workspace", entityId: req.workspaceId, before, after });
    res.json({ success: true, data: after });
  }),
);
export default r;
