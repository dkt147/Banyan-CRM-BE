/*
 * Preferred contact method (8 Dec, B). Contact.preferredChannel is "email" | "whatsapp" | null.
 * Website intake (bookings, day pass purchases, forms, enquiries) can send whatsapp and preferredChannel;
 * applyContactPreference copies them onto the contact without ever blanking a saved WhatsApp number.
 */
export const CHANNELS = ["email", "whatsapp"];

/** "WhatsApp" / "whatsapp" / "email" -> the stored value; anything else -> null. */
export function normalizeChannel(value) {
  const v = String(value ?? "").trim().toLowerCase();
  return CHANNELS.includes(v) ? v : null;
}

/**
 * Mutates a contact document (or plain object) with the website's choices. Returns true when it changed.
 * - whatsapp: saved when non-empty (an empty value never overwrites a saved number);
 * - preferredChannel: saved when valid;
 * - choosing WhatsApp also sets whatsappOptInAt (if empty) and consentSource "website" with it.
 */
export function applyContactPreference(contact, { whatsapp, preferredChannel } = {}, { now = new Date() } = {}) {
  let changed = false;
  const number = String(whatsapp ?? "").trim().slice(0, 50);
  if (number && contact.whatsapp !== number) { contact.whatsapp = number; changed = true; }
  const channel = normalizeChannel(preferredChannel);
  if (channel && contact.preferredChannel !== channel) { contact.preferredChannel = channel; changed = true; }
  if (channel === "whatsapp" && !contact.whatsappOptInAt) {
    contact.whatsappOptInAt = now;
    contact.consentSource = "website";
    changed = true;
  }
  return changed;
}
