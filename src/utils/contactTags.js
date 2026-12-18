/*
 * Contact tag catalogue (feedback 17 Nov, #3). Mirrors Banyan-CRM-Admin src/utils/contactTags.js.
 * Tags are lowercase snake_case keys; staff may add custom ones that match TAG_PATTERN.
 * Add any new automatic (system) tag here so GET /contacts/tag-catalogue lists it.
 */
export const TAG_PATTERN = /^[a-z0-9_]{1,50}$/;
export const MAX_TAGS_PER_CONTACT = 30;

export const TAG_CATALOGUE = [
  { key: "prospect", group: "segment", label: "Prospect", description: "Interested, not yet a customer." },
  { key: "active_member", group: "segment", label: "Active member", description: "Has a current membership or office." },
  { key: "past_member", group: "segment", label: "Past member", description: "Membership has ended." },
  { key: "event_client", group: "segment", label: "Event client", description: "Has hired the venue or event space." },
  { key: "broker_agent", group: "segment", label: "Broker / agent", description: "Refers clients to Banyan." },
  { key: "ngo", group: "segment", label: "NGO", description: "Non-profit organisation." },
  { key: "vip", group: "segment", label: "VIP", description: "Priority contact." },
  { key: "website_enquiry", group: "source", label: "Website enquiry", description: "Sent the website enquiry form.", automatic: true },
  { key: "website_booking", group: "source", label: "Website booking", description: "Booked through the website.", automatic: true },
  { key: "room_booking", group: "source", label: "Room booking", description: "Booked a meeting room through WordPress.", automatic: true },
  { key: "test_booking", group: "source", label: "Test booking", description: "Created by a Stripe test-mode booking; safe to ignore.", automatic: true },
  { key: "email_lead", group: "source", label: "Email lead", description: "First contact came by email.", automatic: true },
  { key: "whatsapp_lead", group: "source", label: "WhatsApp lead", description: "First contact came by WhatsApp.", automatic: true },
  { key: "form_submission", group: "source", label: "Form submission", description: "Sent a CRM form.", automatic: true },
  { key: "newsletter", group: "source", label: "Newsletter", description: "Signed up for the newsletter (also added to Flodesk).", automatic: true },
  { key: "walk_in", group: "source", label: "Walk-in", description: "Filled in the walk-in form at reception.", automatic: true },
  { key: "eventbrite", group: "source", label: "Eventbrite", description: "Signed up for a Banyan event on Eventbrite.", automatic: true },
  // 16 Dec (b): one source list ("How they found us"); these match the remaining values.
  { key: "phone_call", group: "source", label: "Phone call", description: "First contact was a phone call.", automatic: true },
  { key: "referral", group: "source", label: "Referral", description: "Referred by someone.", automatic: true },
  { key: "instagram", group: "source", label: "Instagram", description: "Found us on Instagram.", automatic: true },
  { key: "facebook", group: "source", label: "Facebook", description: "Found us on Facebook.", automatic: true },
  { key: "linkedin", group: "source", label: "LinkedIn", description: "Found us on LinkedIn.", automatic: true },
  { key: "broker", group: "source", label: "Broker / agent", description: "Came through a broker or agent.", automatic: true },
  { key: "event", group: "source", label: "Event", description: "Met us at an event.", automatic: true },
];

/** 16 Dec (b): the one source list (contact "How they found us" and deal "Lead source"). */
export const SOURCE_VALUES = ["walk_in", "phone", "referral", "website", "email", "whatsapp", "instagram", "facebook", "linkedin", "broker", "event", "other"];
/** Source value -> the Sources tag it adds. "other", free text and anything else add none. */
export const SOURCE_TAGS = {
  walk_in: "walk_in", phone: "phone_call", referral: "referral", website: "website_enquiry", email: "email_lead",
  whatsapp: "whatsapp_lead", instagram: "instagram", facebook: "facebook", linkedin: "linkedin", broker: "broker", event: "event",
};

/** tags plus the source's tag (never removes one, no duplicate, not past MAX_TAGS_PER_CONTACT). */
export function withSourceTag(tags, source) {
  const list = Array.isArray(tags) ? [...tags] : [];
  const tag = SOURCE_TAGS[String(source ?? "").trim()];
  if (!tag || list.includes(tag) || list.length >= MAX_TAGS_PER_CONTACT) return list;
  return [...list, tag];
}

/** "Active Member" / "active-member" / " ACTIVE member " -> "active_member". */
export function normalizeTag(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 50);
}

/** Normalise and de-duplicate a tag list, dropping values that end up empty. */
export function normalizeTags(values = []) {
  return [...new Set((Array.isArray(values) ? values : [values]).map(normalizeTag).filter(Boolean))];
}
