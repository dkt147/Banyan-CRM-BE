/*
 * /api/v1/prompts: suggested messages (8 Dec, A). Reading is open to every signed-in user;
 * writes need records.write; rules and settings are admin only (workspace.manage).
 */
import { Router } from "express";
import { requireAuth, requirePermission } from "../middleware/auth.middleware.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import {
  createBulkPrompts, createManualPrompt, ignorePrompt, listPrompts, listRules, promptSummary, reopenPrompt,
  runPromptRules, sendPrompt, updatePrompt, updatePromptSettings, updateRule,
} from "../services/prompts.service.js";

const r = Router();
r.use(requireAuth);
const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });

r.get("/", asyncHandler(async (req, res) => ok(res, await listPrompts(req.workspaceId, req.query))));
r.get("/summary", asyncHandler(async (req, res) => ok(res, await promptSummary(req.workspaceId))));
r.get("/rules", asyncHandler(async (req, res) => ok(res, await listRules(req.workspaceId))));
r.post("/rules/run", requirePermission("workspace.manage"), asyncHandler(async (req, res) =>
  ok(res, await runPromptRules(req.workspaceId, { dryRun: String(req.query.dryRun || req.body?.dryRun || "") === "true" || req.body?.dryRun === true }))));
r.patch("/rules/:kind", requirePermission("workspace.manage"), asyncHandler(async (req, res) => ok(res, await updateRule(req.workspaceId, req.params.kind, req.body || {}))));
r.patch("/settings", requirePermission("workspace.manage"), asyncHandler(async (req, res) => ok(res, await updatePromptSettings(req.workspaceId, req.body || {}))));
r.post("/", requirePermission("records.write"), asyncHandler(async (req, res) => ok(res, await createManualPrompt(req.workspaceId, req.user, req.body || {}), 201)));
r.post("/bulk", requirePermission("records.write"), asyncHandler(async (req, res) => ok(res, await createBulkPrompts(req.workspaceId, req.user, req.body || {}), 201)));
r.patch("/:id", requirePermission("records.write"), asyncHandler(async (req, res) => ok(res, await updatePrompt(req.workspaceId, req.params.id, req.user, req.body || {}))));
r.post("/:id/send", requirePermission("records.write"), asyncHandler(async (req, res) => ok(res, await sendPrompt(req.workspaceId, req.params.id, req.user, req.body || {}))));
r.post("/:id/ignore", requirePermission("records.write"), asyncHandler(async (req, res) => ok(res, await ignorePrompt(req.workspaceId, req.params.id, req.user, req.body || {}))));
r.post("/:id/reopen", requirePermission("records.write"), asyncHandler(async (req, res) => ok(res, await reopenPrompt(req.workspaceId, req.params.id))));

export default r;
