import { Contact } from "../models/Contact.js";
import { normalizePhone } from "../utils/phone.js";
import { applyContactPreference } from "../utils/contactPreference.js";
import { attributeReferral } from "./referral.service.js";

/**
 * Find an existing workspace contact by email first, then by phone (digits only).
 * Returns { contact, matchedBy } where matchedBy is "email" | "phone" | null.
 * Archived contacts are still matched so a returning client is not duplicated.
 */
export async function findContactByEmailOrPhone(workspaceId, { email, phone } = {}) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (cleanEmail) {
    const contact = await Contact.findOne({ workspaceId, email: cleanEmail }).sort({ isArchived: 1, createdAt: 1 });
    if (contact) return { contact, matchedBy: "email" };
  }
  const digits = normalizePhone(phone);
  if (digits) {
    // With an email given, a phone match only counts for a contact with no email (or the same one):
    // two people can share a phone (office line, test number), but a different email is a different person.
    const contact = await Contact.findOne({
      workspaceId,
      phoneNormalized: digits,
      ...(cleanEmail ? { $or: [{ email: null }, { email: "" }, { email: { $exists: false } }] } : {}),
    }).sort({ isArchived: 1, createdAt: 1 });
    if (contact) return { contact, matchedBy: "phone" };
  }
  return { contact: null, matchedBy: null };
}

/*
 * Intake paths can run at the same moment for the same person (a WordPress webhook and the
 * 2-minute sync both seeing a new booking). Calls for the same workspace + email/phone are run one
 * after another in this process, and a create that still lost a race (another server instance)
 * is undone in favour of the oldest matching contact.
 */
const intakeChains = new Map();
function serialByKey(key, fn) {
  const prev = intakeChains.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  intakeChains.set(key, next);
  next.finally(() => { if (intakeChains.get(key) === next) intakeChains.delete(key); }).catch(() => {});
  return next;
}

/**
 * Website intake: find a contact (email first, then phone) or create one.
 * Never overwrites an existing contact's name/email; only fills blanks.
 */
export async function findOrCreateContact(workspaceId, ownerId, details = {}, options = {}) {
  const email = String(details.email || "").trim().toLowerCase() || undefined;
  const phone = String(details.phone || "").trim() || undefined;
  if (!email && !normalizePhone(phone)) {
    const error = new Error("An email address or phone number is required to identify the contact.");
    error.code = "CONTACT_IDENTIFIER_REQUIRED";
    throw error;
  }
  const key = `${workspaceId}|${email || `tel:${normalizePhone(phone)}`}`;
  return serialByKey(key, () => findOrCreateContactNow(workspaceId, ownerId, details, options, { email, phone }));
}

async function findOrCreateContactNow(workspaceId, ownerId, details, { source = "website", tags = [] }, { email, phone }) {

  const { contact, matchedBy } = await findContactByEmailOrPhone(workspaceId, { email, phone });
  if (contact) {
    let changed = false;
    if (!contact.email && email) { contact.email = email; changed = true; }
    if (!contact.phone && phone) { contact.phone = phone; changed = true; }
    const nextTags = [...new Set([...(contact.tags || []), ...tags])];
    if (nextTags.length !== (contact.tags || []).length) { contact.tags = nextTags; changed = true; }
    if (applyContactPreference(contact, details)) changed = true; // 8 Dec, B
    if (changed) await contact.save();
    return { contact, created: false, matchedBy };
  }

  const created = await Contact.create({
    workspaceId,
    ownerId,
    firstName: String(details.firstName || "").trim() || (email ? email.split("@")[0] : "Guest"),
    lastName: String(details.lastName || "").trim(),
    email,
    phone,
    source,
    tags,
    language: "en",
    ...preferenceFields(details),
  });

  // Lost a race with another process? Keep the oldest contact and drop the one just made.
  const again = await findContactByEmailOrPhone(workspaceId, { email, phone });
  if (again.contact && String(again.contact._id) !== String(created._id)) {
    await Contact.deleteOne({ _id: created._id });
    return findOrCreateContactNow(workspaceId, ownerId, details, { source, tags }, { email, phone });
  }
  // Referral links (9 Dec, F): details.ref is attributed only to a contact this intake created.
  if (details.ref) {
    const referrer = await attributeReferral(workspaceId, created, details.ref, { source });
    if (referrer) {
      created.referredBy = referrer._id;
      created.referredAt = new Date();
    }
  }
  return { contact: created, created: true, matchedBy: null };
}

/** whatsapp / preferredChannel / opt-in fields for a new contact (8 Dec, B). */
function preferenceFields(details) {
  const out = {};
  applyContactPreference(out, details);
  return out;
}
