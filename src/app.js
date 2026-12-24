import express from "express";
import { env } from "./config/env.js";
import cookieParser from "cookie-parser";
import morgan from "morgan";
import { securityMiddleware } from "./middleware/security.middleware.js";
import { apiLimiter } from "./middleware/rateLimit.middleware.js";
import {
  errorHandler,
  notFoundHandler,
} from "./middleware/error.middleware.js";
import authRoutes from "./routes/auth.routes.js";
import healthRoutes from "./routes/health.routes.js";
import workspaceRoutes from "./routes/workspace.routes.js";
import memberRoutes from "./routes/member.routes.js";
import companyRoutes from "./routes/company.routes.js";
import creditRoutes from "./routes/credits.routes.js";
import promptRoutes from "./routes/prompts.routes.js";
import waitlistRoutes from "./routes/waitlist.routes.js";
import contactRoutes from "./routes/contact.routes.js";
import { contactDayPassRoutes, dayPassListRoutes } from "./routes/dayPasses.routes.js";
import notesRoutes from "./routes/notes.routes.js";
import contactTagRoutes from "./routes/contactTags.routes.js";
import { eventRegistrationRoutes, eventRoutes } from "./routes/events.routes.js";
import pipelineRoutes from "./routes/pipeline.routes.js";
import dealRoutes from "./routes/deal.routes.js";
import activityRoutes from "./routes/activities.routes.js";
import taskRoutes from "./routes/tasks.routes.js";
import inboxRoutes from "./routes/inbox.routes.js";
import templateRoutes from "./routes/template.routes.js";
import calendarRoutes from "./routes/calendar.routes.js";
import calendarEventRoutes from "./routes/calendarEvents.routes.js";
import bookingRoutes from "./routes/bookings.routes.js";
import roomBookingRoutes from "./routes/roomBookings.routes.js";
import reportRoutes from "./routes/reports.routes.js";
import agreementRoutes from "./routes/agreements.routes.js";
import invoiceRoutes from "./routes/invoice.routes.js";
import paymentRoutes from "./routes/payments.routes.js";
import membershipPlanRoutes from "./routes/membershipPlans.routes.js";
import membershipRoutes from "./routes/memberships.routes.js";
import checkInRoutes from "./routes/checkIns.routes.js";
import loyaltyRoutes from "./routes/loyalty.routes.js";
import loyaltyTierRoutes from "./routes/loyaltyTiers.routes.js";
import loyaltyAccountRoutes from "./routes/loyaltyAccounts.routes.js";
import loyaltyLedgerRoutes from "./routes/loyaltyLedger.routes.js";
import loyaltyRedemptionRoutes from "./routes/loyaltyRedemptions.routes.js";
import automationRoutes from "./routes/automation.routes.js";
import integrationRoutes from "./routes/integrations.routes.js";
import notificationRoutes from "./routes/notification.routes.js";
import documentRoutes from "./routes/documents.routes.js";
import auditLogRoutes from "./routes/auditLogs.routes.js";
import dashboardRoutes from "./routes/dashboard.routes.js";
import assistantRoutes from "./routes/assistant.routes.js";
import webhookRoutes from "./routes/webhook.routes.js";
import publicEnquiryRoutes from "./routes/publicEnquiries.routes.js";
import publicInvoicePaymentRoutes from "./routes/publicInvoicePayment.routes.js";
import publicFormRoutes from "./routes/publicForms.routes.js";
import resourcesRoutes from "./routes/resources.routes.js";
import relatedRoutes from "./routes/related.routes.js";
import searchRoutes from "./routes/search.routes.js";
import formsRoutes from "./routes/forms.routes.js";
import importRoutes from "./routes/imports.routes.js";
import tourRoutes from "./routes/tours.routes.js";
import applicationRoutes from "./routes/applications.routes.js";
import privateDocumentRoutes from "./routes/privateDocuments.routes.js";
import referralRoutes from "./routes/referrals.routes.js";

const app = express();
app.disable("x-powered-by");
if (env.TRUST_PROXY_HOPS > 0) app.set("trust proxy", env.TRUST_PROXY_HOPS);
app.use(...securityMiddleware);
app.use(
  express.json({
    limit: "2mb",
    // Preserve the original payload for provider webhook signature verification.
    // Existing controllers continue to receive the same parsed req.body.
    verify: (req, _res, buffer) => {
      req.rawBody = Buffer.from(buffer);
    },
  }),
);
app.use(express.urlencoded({ extended: true, limit: "2mb" }));
app.use(cookieParser());
app.use(apiLimiter);
app.use(morgan("dev"));
// 25 Dec, item 5: a "[slow]" line for requests over 3 s (method, path without the query, status, time),
// so slow pages can be found in the Render logs.
app.use((req, res, next) => {
  const started = process.hrtime.bigint();
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    if (ms > 3000) console.warn(`[slow] ${req.method} ${req.originalUrl.split("?")[0]} ${res.statusCode} ${Math.round(ms)}ms`);
  });
  next();
});
app.get("/", (_req, res) =>
  res.json({
    success: true, 
    service: "Banyan CRM API",
    version: "v1",
    message: "API is running.",
  }),
);
app.use("/api/v1/health", healthRoutes);
app.use("/api/v1/public/enquiries", publicEnquiryRoutes);
app.use("/api/v1/public/invoices", publicInvoicePaymentRoutes);
app.use("/api/v1/public/forms", publicFormRoutes);
app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/workspace", workspaceRoutes);
app.use("/api/v1/members", memberRoutes);
app.use("/api/v1/companies", companyRoutes);
app.use("/api/v1/credits", creditRoutes);
app.use("/api/v1/prompts", promptRoutes);
app.use("/api/v1/waitlist", waitlistRoutes);
// Round 9 Dec: member import, tours, VO applications, referral settings.
app.use("/api/v1/imports", importRoutes);
app.use("/api/v1/tours", tourRoutes);
app.use("/api/v1/applications", applicationRoutes);
app.use("/api/v1/referrals", referralRoutes);
app.use("/api/v1/contacts/:id/day-passes", contactDayPassRoutes);
app.use("/api/v1/day-passes", dayPassListRoutes);
app.use("/api/v1/notes", notesRoutes);
app.use("/api/v1/contact-tags", contactTagRoutes);
app.use("/api/v1/events", eventRoutes);
app.use("/api/v1/event-registrations", eventRegistrationRoutes);
app.use("/api/v1/contacts", contactRoutes);
app.use("/api/v1/pipelines", pipelineRoutes);
app.use("/api/v1/deals", dealRoutes);
app.use("/api/v1/activities", activityRoutes);
app.use("/api/v1/tasks", taskRoutes);
app.use("/api/v1/inbox", inboxRoutes);
app.use("/api/v1/templates", templateRoutes);
app.use("/api/v1/calendar", calendarRoutes);
app.use("/api/v1/calendar-events", calendarEventRoutes);
app.use("/api/v1/bookings", bookingRoutes);
app.use("/api/v1/room-bookings", roomBookingRoutes);
app.use("/api/v1/reports", reportRoutes);
app.use("/api/v1/resources", resourcesRoutes);
app.use("/api/v1/related", relatedRoutes);
app.use("/api/v1/search", searchRoutes);
app.use("/api/v1/forms", formsRoutes);
app.use("/api/v1/agreements", agreementRoutes);
app.use("/api/v1/invoices", invoiceRoutes);
app.use("/api/v1/payments", paymentRoutes);
app.use("/api/v1/membership-plans", membershipPlanRoutes);
app.use("/api/v1/memberships", membershipRoutes);
app.use("/api/v1/check-ins", checkInRoutes);
app.use("/api/v1/loyalty", loyaltyRoutes);
app.use("/api/v1/loyalty-tiers", loyaltyTierRoutes);
app.use("/api/v1/loyalty-accounts", loyaltyAccountRoutes);
app.use("/api/v1/loyalty-ledger", loyaltyLedgerRoutes);
app.use("/api/v1/loyalty-redemptions", loyaltyRedemptionRoutes);
app.use("/api/v1/automations", automationRoutes);
app.use("/api/v1/integrations", integrationRoutes);
app.use("/api/v1/notifications", notificationRoutes);

// Private VO documents (signed links) before the generic document routes (9 Dec, E).
app.use("/api/v1/documents", privateDocumentRoutes);
app.use("/api/v1/documents", documentRoutes);
app.use("/api/v1/audit-logs", auditLogRoutes);
app.use("/api/v1/dashboard", dashboardRoutes);
app.use("/api/v1/assistant", assistantRoutes);
app.use("/api/v1/webhooks", webhookRoutes);
app.use(notFoundHandler);
app.use(errorHandler);
export default app;
