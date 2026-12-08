/* /api/v1/waitlist (8 Dec, C). Reads: any signed-in user; writes: records.write; hard delete: admin. */
import { Router } from "express";
import { requireAuth, requirePermission } from "../middleware/auth.middleware.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { createWaitlistEntry, deleteWaitlistEntry, listWaitlist, notifyWaitlist, updateWaitlistEntry } from "../services/waitlist.service.js";

const r = Router();
r.use(requireAuth);
const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });

r.get("/", asyncHandler(async (req, res) => ok(res, await listWaitlist(req.workspaceId, req.query))));
r.post("/notify", requirePermission("records.write"), asyncHandler(async (req, res) => ok(res, await notifyWaitlist(req.workspaceId, req.user, req.body || {}))));
r.post("/", requirePermission("records.write"), asyncHandler(async (req, res) => ok(res, await createWaitlistEntry(req.workspaceId, req.user, req.body || {}), 201)));
r.patch("/:id", requirePermission("records.write"), asyncHandler(async (req, res) => ok(res, await updateWaitlistEntry(req.workspaceId, req.params.id, req.user, req.body || {}))));
r.delete("/:id", requirePermission("workspace.manage"), asyncHandler(async (req, res) => ok(res, await deleteWaitlistEntry(req.workspaceId, req.params.id))));

export default r;
