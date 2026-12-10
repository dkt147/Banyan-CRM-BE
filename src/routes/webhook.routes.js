import { Router } from "express";
import { receive } from "../controllers/webhook.controller.js";
import { receiveStripeWebhook } from "../controllers/providerWebhook.controller.js";
import {
  receiveWhatsAppWebhookAndSync,
  verifyWhatsAppWebhookAndRespond,
} from "../controllers/whatsappIntegration.controller.js";
import { receiveWpBookingWebhook } from "../controllers/wpRoomBookingWebhook.controller.js";
import { receiveReferralCheck, receiveTourRequest, receiveVoApplication } from "../controllers/wpIntake.controller.js";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { asyncHandler } from "../utils/asyncHandler.js";
import { acceptEventbriteWebhook, webhookSecretMatches } from "../services/eventbriteSync.service.js";

// Eventbrite webhooks aren't signed: the secret in the URL is checked (timing-safe; 404 when wrong).
const eventbriteWebhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  keyGenerator: (req) => `eb:${ipKeyGenerator(req.ip)}`,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ success: false, code: "RATE_LIMITED", message: "Too many requests." }),
});

// WordPress intake (9 Dec): requests come from the WordPress server, so limits are per visitor email
// (tours) and generous per IP; signatures are checked first in the controllers.
const intakeLimit = (name, windowMinutes, limit, keyGenerator) =>
  rateLimit({
    windowMs: windowMinutes * 60 * 1000,
    limit,
    keyGenerator,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ success: false, code: "INTAKE_RATE_LIMITED", message: "Too many requests were sent. Please try again later." }),
  });
const tourIpLimiter = intakeLimit("tour-ip", 15, 120, (req) => `tour:${ipKeyGenerator(req.ip)}`);
const tourEmailLimiter = intakeLimit("tour-email", 15, 10, (req) => `tour:${ipKeyGenerator(req.ip)}:${String(req.body?.email || "").trim().toLowerCase()}`);
const applicationLimiter = intakeLimit("vo-application", 15, 30, (req) => `vo:${ipKeyGenerator(req.ip)}`);
const referralCheckLimiter = intakeLimit("referral-check", 1, 120, (req) => `ref:${ipKeyGenerator(req.ip)}`);

const r = Router();

// Provider-specific routes must come before the generic webhook ingestion route.
r.post("/stripe", receiveStripeWebhook);
r.get("/whatsapp", verifyWhatsAppWebhookAndRespond);
r.post("/whatsapp", receiveWhatsAppWebhookAndSync);
// WordPress room bookings (booking.paid / booking.cancelled), HMAC-signed with BANYAN_CRM_TOKEN.
r.post("/banyan-bookings", receiveWpBookingWebhook);
r.post("/banyan-tours", tourIpLimiter, tourEmailLimiter, asyncHandler(receiveTourRequest));
r.post("/banyan-applications", applicationLimiter, asyncHandler(receiveVoApplication));
r.get("/banyan-referral-check", referralCheckLimiter, asyncHandler(receiveReferralCheck));
// Eventbrite (27 Nov b, A): answers 200 straight away; the work runs after the response.
r.post(
  "/eventbrite/:secret",
  eventbriteWebhookLimiter,
  asyncHandler(async (req, res) => {
    if (!webhookSecretMatches(req.params.secret)) return res.status(404).json({ success: false, code: "NOT_FOUND", message: "Not found." });
    const { accepted, reason } = await acceptEventbriteWebhook(req.body || {});
    res.status(200).json({ success: true, data: { received: true, ...(accepted ? {} : { ignored: reason }) } });
  }),
);

// Preserve existing generic provider webhook behavior for other providers.
r.post("/:provider", receive);

export default r;
