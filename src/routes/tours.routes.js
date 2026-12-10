import { Router } from "express";
import { requireAuth, requirePermission } from "../middleware/auth.middleware.js";
import { listTours, updateTour } from "../services/tours.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";

// Tours (9 Dec, D2).
const r = Router();
r.use(requireAuth);
r.get(
  "/",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await listTours(req.workspaceId, { view: req.query.view || "upcoming", limit: req.query.limit }) });
  }),
);
r.patch(
  "/:id",
  requirePermission("records.write"),
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await updateTour(req.workspaceId, req.params.id, req.user, req.body || {}) });
  }),
);
export default r;
