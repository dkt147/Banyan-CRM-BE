/*
 * Website day-pass purchases (Stripe Payment Links) → CRM purchases.
 *
 * The day-pass pages sell through Stripe Payment Links, outside WordPress. Their checkout events
 * reach the CRM's existing Stripe webhook, which used to ignore them (no CRM invoice). Now a paid
 * checkout whose payment_link is listed in STRIPE_PAYMENT_LINK_PRODUCTS becomes:
 *   - a contact (email, then phone, else created), tagged website_booking (test_booking in test mode);
 *   - a won deal in the transactional pipeline (productType day_pass | day_pass_package), idempotent
 *     by checkout session id; test-mode deals carry metadata.isTest and are left out of reports;
 *   - a timeline entry (live purchases only).
 * A full refund (charge.refunded) marks the deal lost ("Refunded in Stripe"); a partial one adds a note.
 *
 * Follow-up 10 Dec: the WordPress plugin also creates its own Checkout Sessions for day passes (no
 * payment_link; metadata.kind = "day_pass", metadata.product = the product key). Those are recorded the
 * same way, with paymentConfirmationSource "wordpress_checkout" and the WP metadata (list price,
 * referral percent, client reference) kept on the deal.
 */
import { isReturningCustomer } from "./customerHistory.service.js";
import { env } from "../config/env.js";
import { Activity } from "../models/Activity.js";
import { Deal } from "../models/Deal.js";
import { Pipeline } from "../models/Pipeline.js";
import { PipelineStage } from "../models/PipelineStage.js";
import { findOrCreateContact } from "./contactMatching.service.js";
import { discountApplied, markReferralDiscountUsed } from "./referral.service.js";
import { getIntakeContext } from "./publicEnquiry.service.js";

export const DAY_PASS_PRODUCTS = {
  half_day_pass: { label: "Half Day Pass", productType: "day_pass" },
  day_pass: { label: "Day Pass", productType: "day_pass" },
  day_pass_10: { label: "10-Day Package", productType: "day_pass_package" },
};

const linkId = (session) => (typeof session?.payment_link === "string" ? session.payment_link : session?.payment_link?.id) || null;
const intentId = (obj) => (typeof obj?.payment_intent === "string" ? obj.payment_intent : obj?.payment_intent?.id) || null;

/** Product for a Payment Link id, or null when the link isn't a configured day pass. */
export function productForLink(paymentLink, map = env.STRIPE_PAYMENT_LINK_PRODUCTS) {
  const key = paymentLink ? map[paymentLink] : null;
  return key && DAY_PASS_PRODUCTS[key] ? { key, ...DAY_PASS_PRODUCTS[key] } : null;
}

/* metadata.product spellings accepted from the WordPress plugin → CRM product key. */
const WP_PRODUCT_ALIASES = {
  half_day_pass: "half_day_pass", half_day: "half_day_pass", half: "half_day_pass", halfday: "half_day_pass",
  day_pass: "day_pass", day: "day_pass", full_day: "day_pass", full_day_pass: "day_pass", daypass: "day_pass",
  day_pass_10: "day_pass_10", "10_day": "day_pass_10", "10_day_pass": "day_pass_10", "10_day_package": "day_pass_10", ten_day: "day_pass_10",
  ten_day_pass: "day_pass_10", ten_day_package: "day_pass_10", day_pass_package: "day_pass_10", package: "day_pass_10",
};
export const WP_DAY_PASS_PRODUCT_KEYS = Object.keys(WP_PRODUCT_ALIASES);
const slug = (v) => String(v || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
const num = (v) => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);

/** True for a Checkout Session the WordPress plugin created for a day pass. */
export const isWpDayPassSession = (session) => !linkId(session) && slug(session?.metadata?.kind) === "day_pass";

/** Product for a WordPress day-pass session (metadata.product, else metadata.product_name), or null. */
export function productForWpSession(session) {
  const md = session?.metadata || {};
  let key = WP_PRODUCT_ALIASES[slug(md.product)];
  if (!key && md.product_name) {
    const name = slug(md.product_name);
    key = WP_PRODUCT_ALIASES[name] || Object.keys(DAY_PASS_PRODUCTS).find((k) => slug(DAY_PASS_PRODUCTS[k].label) === name);
  }
  return key ? { key, ...DAY_PASS_PRODUCTS[key] } : null;
}

const SOURCES = ["stripe_payment_link", "wordpress_checkout"];

function splitName(name, email) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: email ? email.split("@")[0] : "Guest", lastName: "" };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

async function wonStage(workspaceId, pipelineId) {
  const stages = await PipelineStage.find({ workspaceId, pipelineId, isActive: { $ne: false } }).sort({ sortOrder: 1 }).lean();
  return stages.find((s) => s.isClosedWon) || stages.find((s) => s.key === "confirmed") || stages.find((s) => s.key === "completed") || stages.at(-1) || null;
}

const money = (amount) => `HK$${Number(amount || 0).toLocaleString("en-HK", { maximumFractionDigits: 2 })}`;

/** Paid Checkout Session (configured Payment Link, or WordPress day-pass checkout) → { deal, created }. */
async function recordPurchase(session, product, paidAt, { via = "stripe_payment_link" } = {}) {
  const { workspace, owner } = await getIntakeContext();
  const workspaceId = workspace._id;
  const existing = await Deal.findOne({ workspaceId, "metadata.stripeCheckoutSessionId": session.id });
  if (existing) return { deal: existing, created: false };

  const pipeline = await Pipeline.findOne({ workspaceId, key: "transactional", isActive: { $ne: false } });
  if (!pipeline) throw new Error('The "transactional" pipeline is missing. Run the website-enquiry setup script.');
  const stage = await wonStage(workspaceId, pipeline._id);
  if (!stage) throw new Error("The transactional pipeline has no stages.");

  const details = session.customer_details || {};
  const md = session.metadata || {};
  const email = String(details.email || session.customer_email || "").trim().toLowerCase() || undefined;
  // The names typed on the WordPress form win over the card holder's name.
  const typed = String(md.first_name || "").trim() ? { firstName: String(md.first_name).trim(), lastName: String(md.last_name || "").trim() } : null;
  const { firstName, lastName } = typed || splitName(details.name, email);
  const wp = via === "wordpress_checkout";
  const live = session.livemode === true;
  const { contact } = await findOrCreateContact(
    workspaceId,
    owner._id,
    {
      firstName, lastName, email, phone: details.phone || md.phone || undefined,
      // 8 Dec, B: optional, when the checkout passes them as session metadata.
      whatsapp: session.metadata?.whatsapp, preferredChannel: session.metadata?.preferred_channel,
      // 9 Dec, F: referral code, when the checkout passes it as session metadata.
      ref: session.metadata?.ref || session.metadata?.referral_code || undefined,
    },
    { source: "website", tags: [live ? "website_booking" : "test_booking"] },
  );

  if (discountApplied(session.metadata?.referral_discount_applied)) await markReferralDiscountUsed(workspaceId, contact._id, paidAt);
  const value = Number(session.amount_total || 0) / 100;
  const currency = String(session.currency || "hkd").toUpperCase();
  let deal;
  try {
    deal = await Deal.create({
      workspaceId,
      title: `${product.label} – ${[contact.firstName, contact.lastName].filter(Boolean).join(" ") || email || "website"}`.slice(0, 200),
      contactId: contact._id,
      companyId: contact.companyId,
      pipelineId: pipeline._id,
      stageId: stage._id,
      ownerId: contact.ownerId || owner._id,
      value,
      currency,
      productType: product.productType,
      source: "website",
      status: "won",
      closedAt: paidAt,
      stageChangedAt: paidAt,
      lastActivityAt: paidAt,
      description: `${product.label} bought on the website (${wp ? "website checkout" : "Stripe Payment Link"}).`,
      metadata: {
        stripeCheckoutSessionId: session.id,
        stripePaymentIntentId: intentId(session),
        ...(wp
          ? {
              source: "wordpress_checkout",
              clientReferenceId: session.client_reference_id || undefined,
              wpProduct: md.product || undefined,
              listAmount: num(md.list_amount),
              referralCode: md.ref || md.referral_code || undefined,
              referralDiscountApplied: discountApplied(md.referral_discount_applied),
              referralPercent: num(md.referral_percent),
            }
          : { paymentLink: linkId(session) }),
        productKey: product.key,
        livemode: live,
        ...(live ? {} : { isTest: true }),
        paymentReceivedConfirmed: true,
        paymentConfirmationSource: via,
        paymentConfirmedAt: paidAt,
        // 8 Dec, G: first purchase or returning customer.
        isReturning: await isReturningCustomer(workspaceId, contact._id, { before: paidAt }),
      },
    });
  } catch (error) {
    // Two deliveries raced past the findOne: the unique index kept one deal.
    if (error?.code === 11000) return { deal: await Deal.findOne({ workspaceId, "metadata.stripeCheckoutSessionId": session.id }), created: false };
    throw error;
  }

  if (live)
    await Activity.create({
      workspaceId,
      userId: owner._id,
      type: "purchase",
      contactId: contact._id,
      dealId: deal._id,
      subject: `Bought a ${product.label} (${money(value)}) on the website`,
      occurredAt: paidAt,
      metadata: { stripeCheckoutSessionId: session.id, productKey: product.key },
    }).catch((error) => console.error("[day-pass] activity failed:", error.message));
  return { deal, created: true };
}

async function recordRefund(charge) {
  const pi = intentId(charge);
  if (!pi) return null;
  const deal = await Deal.findOne({ "metadata.stripePaymentIntentId": pi, "metadata.paymentConfirmationSource": { $in: SOURCES } });
  if (!deal) return null;
  const full = charge.refunded === true || (Number(charge.amount) > 0 && Number(charge.amount_refunded) >= Number(charge.amount));
  const refunded = money(Number(charge.amount_refunded || 0) / 100);
  if (full && deal.status !== "lost") {
    deal.status = "lost";
    deal.lostReason = "Refunded in Stripe";
  }
  deal.metadata = { ...(deal.metadata || {}), stripeRefundedAmountMinor: charge.amount_refunded, refundedAt: new Date() };
  deal.markModified("metadata");
  await deal.save();
  if (!deal.metadata.isTest)
    await Activity.create({
      workspaceId: deal.workspaceId,
      userId: deal.ownerId,
      type: "purchase_refunded",
      contactId: deal.contactId,
      dealId: deal._id,
      subject: full ? `Day pass refunded in Stripe (${refunded})` : `Partial refund in Stripe (${refunded})`,
      occurredAt: new Date(),
    }).catch(() => {});
  return { deal, full };
}

/**
 * Called by the Stripe webhook when no CRM invoice payment matches the event.
 * Returns a result object when the event was a day-pass event, else null (caller ignores it).
 */
export async function handleDayPassStripeEvent(event, eventRecord) {
  const object = event.data?.object || {};
  const done = async (result, note) => {
    eventRecord.status = result.ignored ? "ignored" : "processed";
    eventRecord.processedAt = new Date();
    eventRecord.error = note;
    await eventRecord.save();
    return { handled: !result.ignored, ...result };
  };

  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const link = linkId(object);
    const wp = !link && isWpDayPassSession(object);
    if (!link && !wp) return null;
    const product = wp ? productForWpSession(object) : productForLink(link);
    if (!product && wp)
      return done(
        { ignored: true, reason: "unknown_day_pass_product" },
        `Day pass product "${object.metadata?.product || object.metadata?.product_name || ""}" isn't known (expected half_day_pass, day_pass or day_pass_10).`,
      );
    if (!product) return done({ ignored: true, reason: "unknown_payment_link" }, `Payment Link ${link} is not a configured day pass.`);
    if (event.type === "checkout.session.completed" && object.payment_status !== "paid")
      return done({ pending: true, reason: "day_pass_payment_pending" }, "Checkout completed; waiting for the payment to settle.");
    const paidAt = event.created ? new Date(event.created * 1000) : new Date();
    const { deal, created } = await recordPurchase(object, product, paidAt, { via: wp ? "wordpress_checkout" : "stripe_payment_link" });
    if (deal?.workspaceId) eventRecord.workspaceId = deal.workspaceId;
    return done({ dayPass: product.key, dealId: String(deal._id), created }, created ? undefined : "Day pass already recorded.");
  }
  if (event.type === "charge.refunded") {
    const r = await recordRefund(object);
    if (!r) return null;
    eventRecord.workspaceId = r.deal.workspaceId;
    return done({ dayPassRefund: true, dealId: String(r.deal._id), full: r.full });
  }
  if (event.type === "payment_intent.succeeded") {
    // The checkout.session event creates the deal; this one only confirms it if already there.
    const deal = await Deal.findOne({ "metadata.stripePaymentIntentId": object.id, "metadata.paymentConfirmationSource": { $in: SOURCES } }).select("_id workspaceId");
    if (!deal) return null;
    eventRecord.workspaceId = deal.workspaceId;
    return done({ dayPass: true, dealId: String(deal._id), created: false }, "Day pass already recorded.");
  }
  return null;
}
