import { Router } from "express";
import { requireAuth, requirePermission } from "../middleware/auth.middleware.js";
import { importMembers } from "../services/memberImport.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { writeAudit } from "../utils/audit.js";

// Member import (9 Dec, C). Side effects are off; see memberImport.service.js.
const r = Router();
r.use(requireAuth);
r.post(
  "/members",
  requirePermission("records.write"),
  asyncHandler(async (req, res) => {
    const data = await importMembers(req.workspaceId, req.user, req.body || {});
    if (!data.dryRun)
      await writeAudit(req, { action: "import.members", entityType: "import", after: data.summary });
    res.json({ success: true, data });
  }),
);
export default r;
