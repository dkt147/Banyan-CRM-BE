import { Router } from "express";

import { requireAuth, requirePermission } from "../middleware/auth.middleware.js";
import {
  createContactController,
  getContactsController,
  getContactController,
  updateContactController,
  archiveContactController,
  deleteContactController,
} from "../controllers/contact.controller.js";
import { getContactTagCounts } from "../services/contact.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { MAX_TAGS_PER_CONTACT, TAG_PATTERN } from "../utils/contactTags.js";
import { listContactTags } from "../services/contactTags.service.js";
import { contactBirthdays } from "../services/birthdays.service.js";
import { adjustCredits, contactCredits } from "../services/credits.service.js";
import { ensureReferralCode, getContactReferral } from "../services/referral.service.js";

const router = Router();

router.use(requireAuth);

router.post("/", createContactController);

router.get("/", getContactsController);

// Tag list for filters (distinct tags in use, with counts) and the catalogue of known tags.
// Declared before "/:contactId" so they are not read as contact IDs.
router.get(
  "/tags",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { tags: await getContactTagCounts(req.workspaceId) } });
  }),
);
// The workspace's editable tag list (26 Nov, D), archived ones included (isActive: false) so their
// labels still show on contacts that have them.
router.get(
  "/tag-catalogue",
  asyncHandler(async (req, res) => {
    const tags = await listContactTags(req.workspaceId, { includeInactive: true });
    res.json({ success: true, data: { pattern: TAG_PATTERN.source, maxPerContact: MAX_TAGS_PER_CONTACT, tags } });
  }),
);
// Birthdays today and in the next ?days= days (26 Nov, C).
router.get(
  "/birthdays",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await contactBirthdays(req.workspaceId, { days: req.query.days }) });
  }),
);

router.get("/:contactId", getContactController);

// A person's own meeting room credits (3 Dec): GET ?month=YYYY-MM; adjust { hours, note, month? } (admin).
// Same shapes as /companies/:id/credits. The person's company pool stays on the company routes.
router.get(
  "/:contactId/credits",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await contactCredits(req.workspaceId, req.params.contactId, req.query.month) });
  }),
);
router.post(
  "/:contactId/credits/adjust",
  requirePermission("credits.adjust"),
  asyncHandler(async (req, res) => {
    res.status(201).json({ success: true, data: await adjustCredits(req.workspaceId, { type: "contact", id: req.params.contactId }, req.body || {}, req.user) });
  }),
);

// Referral link (9 Dec, F): GET the card, POST creates the code if missing (idempotent).
router.get(
  "/:contactId/referral",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await getContactReferral(req.workspaceId, req.params.contactId) });
  }),
);
router.post(
  "/:contactId/referral",
  requirePermission("records.write"),
  asyncHandler(async (req, res) => {
    await ensureReferralCode(req.workspaceId, req.params.contactId);
    res.json({ success: true, data: await getContactReferral(req.workspaceId, req.params.contactId) });
  }),
);

router.patch("/:contactId", updateContactController);

router.patch("/:contactId/archive", archiveContactController);

router.delete("/:contactId", deleteContactController);

export default router;
