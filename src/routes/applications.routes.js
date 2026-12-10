import { Router } from "express";
import { requireAuth, requirePermission } from "../middleware/auth.middleware.js";
import {
  approveApplication,
  getApplication,
  listApplications,
  requestApplicationInfo,
  updateApplication,
} from "../services/applications.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";

// Virtual Office applications (9 Dec, E2). Personal data: records.write users only, reads included.
const r = Router();
r.use(requireAuth, requirePermission("records.write"));
r.get(
  "/",
  asyncHandler(async (req, res) => {
    const { type = "virtual_office", status = "open", limit } = req.query;
    res.json({ success: true, data: await listApplications(req.workspaceId, { type, status, limit }) });
  }),
);
r.get("/:id", asyncHandler(async (req, res) => res.json({ success: true, data: await getApplication(req.workspaceId, req.params.id, req.user) })));
r.patch("/:id", asyncHandler(async (req, res) => res.json({ success: true, data: await updateApplication(req.workspaceId, req.params.id, req.user, req.body || {}) })));
r.post("/:id/approve", asyncHandler(async (req, res) => res.json({ success: true, data: await approveApplication(req.workspaceId, req.params.id, req.user, req.body || {}) })));
r.post("/:id/request-info", asyncHandler(async (req, res) => res.json({ success: true, data: await requestApplicationInfo(req.workspaceId, req.params.id, req.user, req.body || {}) })));
export default r;
