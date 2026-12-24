import { Router } from "express";
import { requireAuth } from "../middleware/auth.middleware.js";
import { resourceRouter } from "./resource.routes.js";
import { resourceRegistry } from "../utils/resourceRegistry.js";
import * as c from "../controllers/invoice.controller.js";
import { createInvoicePaymentLink } from "../controllers/publicInvoicePayment.controller.js";
import { Invoice } from "../models/Invoice.js";
import { Payment } from "../models/Payment.js";
import { AppError } from "../utils/AppError.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { REVENUE_TYPE_KEYS } from "../utils/revenueTypes.js";
import { invoicePdf } from "../services/invoicePdf.service.js";
import mongoose from "mongoose";

const r = Router();
r.use(requireAuth);

// Specialized actions must be declared before generic /:id CRUD routes.
r.post("/:id/payment-link", createInvoicePaymentLink);
r.patch("/:id/pay", c.markPaid);
r.post("/mark-overdue", c.overdue);
// Invoice / receipt PDF, shown inline (25 Dec, item 2).
r.get(
  "/:id/pdf",
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError("Invoice not found.", 404, "NOT_FOUND");
    const pdf = await invoicePdf(req.workspaceId, req.params.id);
    if (!pdf) throw new AppError("Invoice not found.", 404, "NOT_FOUND");
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${pdf.fileName}"`,
      "Content-Length": String(pdf.buffer.length),
      "Cache-Control": "private, no-store",
    });
    res.end(pdf.buffer);
  }),
);

// Xero sale type (9 Dec, A2): one of the 8 types, or null / "" for "Automatic".
function checkRevenueType(req, _res, next) {
  if (req.body && "revenueType" in req.body) {
    const v = req.body.revenueType;
    if (v === "" || v === null) req.body.revenueType = null;
    else if (!REVENUE_TYPE_KEYS.includes(v))
      return next(new AppError(`Xero account type must be one of: ${REVENUE_TYPE_KEYS.join(", ")}, or empty for automatic.`, 400, "VALIDATION_ERROR"));
  }
  next();
}
r.post("/", checkRevenueType);
r.patch("/:id", checkRevenueType);

// Only the verified payment webhook may transition an unpaid invoice to paid.
r.post(
  "/",
  asyncHandler(async (req, _res, next) => {
    if (req.body?.status === "paid") {
      throw new AppError(
        "Create the invoice as unpaid; payment status is confirmed by the payment workflow.",
        409,
        "INVOICE_PAYMENT_WEBHOOK_MANAGED",
      );
    }
    next();
  }),
);
r.patch(
  "/:id",
  asyncHandler(async (req, _res, next) => {
    const invoice = await Invoice.findOne({
      _id: req.params.id,
      workspaceId: req.workspaceId,
    }).select("status");
    if (!invoice) return next();

    const stripePaymentPending = await Payment.exists({
      workspaceId: req.workspaceId,
      invoiceId: invoice._id,
      provider: "stripe",
      status: "pending",
    });
    if (stripePaymentPending) {
      throw new AppError(
        "This invoice cannot be edited while a Stripe payment is pending. Complete or let the Checkout Session expire first.",
        409,
        "INVOICE_STRIPE_PAYMENT_PENDING",
      );
    }

    if (req.body?.status === undefined) return next();
    if (req.body.status === "paid" && invoice.status !== "paid") {
      throw new AppError(
        "Invoice payment status is managed by the verified payment workflow.",
        409,
        "INVOICE_PAYMENT_WEBHOOK_MANAGED",
      );
    }
    if (invoice.status === "paid" && req.body.status !== "paid") {
      throw new AppError(
        "A paid invoice cannot be reopened by editing its status.",
        409,
        "PAID_INVOICE_STATUS_LOCKED",
      );
    }
    next();
  }),
);

r.delete(
  "/:id",
  asyncHandler(async (req, _res, next) => {
    const stripePaymentPending = await Payment.exists({
      workspaceId: req.workspaceId,
      invoiceId: req.params.id,
      provider: "stripe",
      status: "pending",
    });
    if (stripePaymentPending) {
      throw new AppError(
        "This invoice cannot be deleted while a Stripe payment is pending. Complete or let the Checkout Session expire first.",
        409,
        "INVOICE_STRIPE_PAYMENT_PENDING",
      );
    }
    next();
  }),
);

r.use(resourceRouter(resourceRegistry.invoices.service));

export default r;
