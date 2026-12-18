/*
 * Referral links (9 Dec, F).
 *
 *  - Contact.referralCode: 7 characters from A–Z and 2–9 without O, I, L, 0 or 1; unique per workspace.
 *  - A website intake may carry ref=<code>. Only a contact *created by that intake* is attributed
 *    (referredBy, referredAt, a timeline entry on both). Existing contacts and self-referrals are ignored.
 *  - WordPress asks GET /webhooks/banyan-referral-check?code=&email= before applying the discount, and
 *    sends referral_discount_applied: true with the purchase (then referralDiscountUsedAt is set).
 *  - Settings: Workspace.settings.referral = { discountPercent } (0 = no discount offered).
 */
import crypto from "node:crypto";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { Activity } from "../models/Activity.js";
import { Booking } from "../models/Booking.js";
import { Contact } from "../models/Contact.js";
import { DayPassEntry } from "../models/DayPassEntry.js";
import { Deal } from "../models/Deal.js";
import { User } from "../models/User.js";
import { Workspace } from "../models/Workspace.js";
import { AppError } from "../utils/AppError.js";
import { DAY_PASS_PRODUCT_TYPES } from "../utils/productTypes.js";

export const REFERRAL_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_RX = /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{7}$/;
const name = (c) => [c?.firstName, c?.lastName].filter(Boolean).join(" ").trim() || c?.email || "a contact";

export function generateReferralCode() {
  const bytes = crypto.randomBytes(7);
  return [...bytes].map((b) => REFERRAL_ALPHABET[b % REFERRAL_ALPHABET.length]).join("");
}
export const normaliseCode = (code) => {
  const c = String(code || "").trim().toUpperCase();
  return CODE_RX.test(c) ? c : null;
};

/* ---------- settings ---------- */
export function referralSettings(settings) {
  const n = Number(settings?.referral?.discountPercent);
  return { discountPercent: Number.isInteger(n) && n >= 0 && n <= 100 ? n : 0 };
}
export async function getReferralSettings(workspaceId) {
  const ws = await Workspace.findById(workspaceId).select("settings.referral").lean();
  return referralSettings(ws?.settings);
}
export async function updateReferralSettings(workspaceId, body = {}) {
  const n = body.discountPercent;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 100)
    throw new AppError("The referral discount must be a whole number from 0 to 100.", 400, "INVALID_SETTINGS");
  const ws = await Workspace.findById(workspaceId).select("settings");
  if (!ws) throw new AppError("Workspace not found.", 404, "NOT_FOUND");
  const before = referralSettings(ws.settings);
  ws.settings = { ...(ws.settings || {}), referral: { ...(ws.settings?.referral || {}), discountPercent: n } };
  ws.markModified("settings");
  await ws.save();
  return { before, after: referralSettings(ws.settings) };
}

/* ---------- contact referral card ---------- */
export const referralLink = (code) => (code ? `${env.PUBLIC_WEBSITE_URL.replace(/\/+$/, "")}/?ref=${code}` : null);

async function loadContact(workspaceId, id) {
  if (!mongoose.isValidObjectId(id)) throw new AppError("Contact not found.", 404, "NOT_FOUND");
  const c = await Contact.findOne({ _id: id, workspaceId }).select("referralCode referredBy referredAt firstName lastName").lean();
  if (!c) throw new AppError("Contact not found.", 404, "NOT_FOUND");
  return c;
}

/** First paid room booking or day pass of each contact -> Map(id -> Date). */
async function firstPurchases(workspaceId, contactIds) {
  const out = new Map();
  if (!contactIds.length) return out;
  const keep = (id, at) => {
    if (!at) return;
    const k = String(id);
    const d = new Date(at);
    if (!out.has(k) || d < out.get(k)) out.set(k, d);
  };
  const [bookings, deals, entries] = await Promise.all([
    Booking.find({ workspaceId, contactId: { $in: contactIds }, $or: [{ paymentStatus: "paid" }, { "metadata.wp.status": "paid" }] }).select("contactId createdAt").lean(),
    Deal.find({ workspaceId, contactId: { $in: contactIds }, status: "won", productType: { $in: DAY_PASS_PRODUCT_TYPES } }).select("contactId closedAt createdAt").lean(),
    DayPassEntry.find({ workspaceId, contactId: { $in: contactIds }, type: "purchase" }).select("contactId at").lean(),
  ]);
  for (const b of bookings) keep(b.contactId, b.createdAt);
  for (const d of deals) keep(d.contactId, d.closedAt || d.createdAt);
  for (const e of entries) keep(e.contactId, e.at);
  return out;
}

export async function getContactReferral(workspaceId, contactId) {
  const c = await loadContact(workspaceId, contactId);
  const [referredBy, referred] = await Promise.all([
    c.referredBy ? Contact.findOne({ _id: c.referredBy, workspaceId }).select("firstName lastName email phone companyId").lean() : null,
    Contact.find({ workspaceId, referredBy: c._id }).select("firstName lastName email phone referredAt referralDiscountUsedAt").sort({ referredAt: -1 }).lean(),
  ]);
  const purchases = await firstPurchases(workspaceId, referred.map((r) => r._id));
  return {
    code: c.referralCode || null,
    link: referralLink(c.referralCode),
    referredBy: referredBy || null,
    referred: referred.map((r) => ({
      contact: { _id: r._id, firstName: r.firstName, lastName: r.lastName, email: r.email, phone: r.phone },
      at: r.referredAt,
      firstPurchaseAt: purchases.get(String(r._id)) || null,
      discountUsedAt: r.referralDiscountUsedAt || null,
    })),
  };
}

/** Creates the contact's code when missing (idempotent). */
export async function ensureReferralCode(workspaceId, contactId) {
  const c = await loadContact(workspaceId, contactId);
  if (c.referralCode) return c.referralCode;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = generateReferralCode();
    try {
      const updated = await Contact.findOneAndUpdate(
        { _id: c._id, workspaceId, $or: [{ referralCode: null }, { referralCode: { $exists: false } }] },
        { $set: { referralCode: code } },
        { new: true },
      ).select("referralCode").lean();
      if (updated) return updated.referralCode;
      return (await Contact.findById(c._id).select("referralCode").lean())?.referralCode; // set meanwhile
    } catch (error) {
      if (error?.code !== 11000) throw error; // code taken: try another
    }
  }
  throw new AppError("Could not create a referral code. Please try again.", 503, "REFERRAL_CODE_FAILED");
}

/* ---------- attribution (website intake) ---------- */
async function intakeUserId(workspaceId) {
  const ws = await Workspace.findById(workspaceId).select("createdBy").lean();
  if (ws?.createdBy) return ws.createdBy;
  return (await User.findOne({ workspaceId, role: "admin", isActive: true }).select("_id").lean())?._id || null;
}

/**
 * contact: a contact this intake has just created. Returns the referrer or null. Never throws.
 */
export async function attributeReferral(workspaceId, contact, ref, { source = "website" } = {}) {
  try {
    const code = normaliseCode(ref);
    if (!code || !contact?._id) return null;
    const referrer = await Contact.findOne({ workspaceId, referralCode: code }).select("firstName lastName email").lean();
    if (!referrer || String(referrer._id) === String(contact._id)) return null; // unknown code or self-referral
    if (referrer.email && contact.email && referrer.email.toLowerCase() === String(contact.email).toLowerCase()) return null;
    const at = new Date();
    const res = await Contact.updateOne({ _id: contact._id, workspaceId, referredBy: null }, { $set: { referredBy: referrer._id, referredAt: at } });
    if (!res.modifiedCount) return null;
    const userId = await intakeUserId(workspaceId);
    if (userId)
      await Activity.insertMany([
        { workspaceId, userId, type: "referral", contactId: contact._id, subject: `Referred by ${name(referrer)}`, occurredAt: at, metadata: { referrerId: referrer._id, code, source } },
        { workspaceId, userId, type: "referral", contactId: referrer._id, subject: `Referred ${name(contact)}`, occurredAt: at, metadata: { referredId: contact._id, code, source } },
      ]);
    return referrer;
  } catch (error) {
    console.error("[referral] attribution failed:", error.message);
    return null;
  }
}

/** WordPress discount check: { valid, discountPercent }. */
export async function checkReferral(workspaceId, { code, email } = {}) {
  const none = { valid: false, discountPercent: 0 };
  const c = normaliseCode(code);
  const mail = String(email || "").trim().toLowerCase();
  if (!c || !mail) return none;
  const { discountPercent } = await getReferralSettings(workspaceId);
  if (!discountPercent) return none;
  const referrer = await Contact.findOne({ workspaceId, referralCode: c }).select("email").lean();
  if (!referrer) return none;
  if (referrer.email && referrer.email.toLowerCase() === mail) return none; // own code
  const buyer = await Contact.findOne({ workspaceId, email: mail }).select("referralDiscountUsedAt").lean();
  if (buyer) {
    if (buyer.referralDiscountUsedAt) return none;
    if ((await firstPurchases(workspaceId, [buyer._id])).size) return none; // already a customer
  }
  return { valid: true, discountPercent };
}

/** A purchase arrived with referral_discount_applied: true. */
export async function markReferralDiscountUsed(workspaceId, contactId, at = new Date()) {
  if (!contactId) return;
  await Contact.updateOne({ _id: contactId, workspaceId, referralDiscountUsedAt: null }, { $set: { referralDiscountUsedAt: at } }).catch((error) =>
    console.error("[referral] marking the discount used failed:", error.message),
  );
}
export const discountApplied = (v) => v === true || v === 1 || ["true", "1", "yes"].includes(String(v ?? "").toLowerCase());
