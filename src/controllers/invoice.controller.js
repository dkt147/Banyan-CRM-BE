import { asyncHandler } from "../utils/asyncHandler.js";
import { Invoice } from "../models/Invoice.js";
import { Payment } from "../models/Payment.js";
import { AppError } from "../utils/AppError.js";
import { earnFromPayment } from "../services/loyalty.service.js";
import { Deal } from "../models/Deal.js";
export const markPaid = asyncHandler(async (req, res) => {
  const inv = await Invoice.findOne({
    _id: req.params.id,
    workspaceId: req.workspaceId,
  });
  if (!inv) throw new AppError("Invoice not found", 404, "NOT_FOUND");
  const provider = String(req.body.provider || inv.provider || "manual").toLowerCase();
  const stripePaymentInProgress = await Payment.exists({
    workspaceId: req.workspaceId,
    invoiceId: inv._id,
    provider: "stripe",
    status: { $in: ["pending", "succeeded"] },
  });
  if (provider === "stripe" || stripePaymentInProgress) {
    throw new AppError(
      "Stripe payments must be completed through Checkout and confirmed by the Stripe webhook.",
      409,
      "STRIPE_PAYMENT_WEBHOOK_MANAGED",
    );
  }
  if (inv.status === "paid") return res.json({ success: true, data: inv });
  // Desk payments (16 Dec b): cash, payme, fps, card, bank_transfer (any provider but Stripe).
  if (!/^[a-z0-9_]{1,40}$/.test(provider)) throw new AppError("provider must be a payment method such as cash, payme, fps, card or bank_transfer.", 400, "VALIDATION_ERROR");
  const amount = req.body.amount === undefined || req.body.amount === null || req.body.amount === "" ? inv.total : Number(req.body.amount);
  if (!Number.isFinite(amount) || amount < 0) throw new AppError("amount must be 0 or more.", 400, "VALIDATION_ERROR");
  const payment = await Payment.create({
    workspaceId: req.workspaceId,
    invoiceId: inv._id,
    provider,
    externalId: req.body.externalId,
    amount,
    currency: inv.currency,
    status: "succeeded",
    paidAt: new Date(),
  });
  inv.status = "paid";
  inv.paidAt = new Date();
  await inv.save();
  if (inv.dealId) await Deal.updateOne({ _id: inv.dealId, workspaceId: req.workspaceId }, { $set: { status: "won", "metadata.paymentReceivedConfirmed": true, "metadata.paymentConfirmationSource": "manual", "metadata.paymentConfirmedAt": inv.paidAt, "metadata.paymentMethod": provider } });
  // The update skips the deal hook that stamps closedAt; reports count won deals by closedAt.
  if (inv.dealId) await Deal.updateOne({ _id: inv.dealId, workspaceId: req.workspaceId, closedAt: null }, { $set: { closedAt: inv.paidAt } });
  const loyalty = await earnFromPayment(
    req.workspaceId,
    req.user._id,
    inv._id,
    amount,
  );
  res.json({ success: true, data: { invoice: inv, payment, loyalty } });
});
export const overdue = asyncHandler(async (req, res) => {
  const now = new Date();
  const r = await Invoice.updateMany(
    { workspaceId: req.workspaceId, status: "awaiting", dueAt: { $lt: now } },
    { $set: { status: "overdue" } },
  );
  res.json({ success: true, data: { updated: r.modifiedCount } });
});
