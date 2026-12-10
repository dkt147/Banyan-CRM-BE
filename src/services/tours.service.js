/*
 * Tours (9 Dec, D). A tour is a CalendarEvent with type "tour"; it is never pushed to Google Calendar.
 *
 *   status: requested | confirmed | done | no_show | cancelled
 *   source: website | crm; interest, teamSize, requestedNote (what the visitor asked for), outcome.
 *
 *  - Website requests (POST /webhooks/banyan-tours, signed like the booking webhook) create a
 *    "requested" tour at the preferred date and time, and notify the team. Nothing is sent to the visitor.
 *  - Confirming adds a "Tour confirmation" suggested message; marking done adds the tour follow-up
 *    (the same dedupeKey the daily rule uses, so it is never created twice). Nothing is sent.
 */
import mongoose from "mongoose";
import { CalendarEvent } from "../models/CalendarEvent.js";
import { Contact } from "../models/Contact.js";
import { Prompt } from "../models/Prompt.js";
import { AppError } from "../utils/AppError.js";
import { HK_TZ, hkInstant, hkToday, parseHkDate } from "../utils/hkTime.js";
import { normalizePhone } from "../utils/phone.js";
import { findOrCreateContact } from "./contactMatching.service.js";
import { createPrompt } from "./prompts.service.js";
import { getIntakeContext } from "./publicEnquiry.service.js";
import { notifyTeam } from "./staffNotify.service.js";

export const TOUR_STATUSES = ["requested", "confirmed", "done", "no_show", "cancelled"];
export const TOUR_INTERESTS = ["hot_desk", "dedicated_desk", "private_office", "virtual_office", "meeting_room", "events", "other"];
const INTEREST_LABEL = { hot_desk: "hot desk", dedicated_desk: "dedicated desk", private_office: "private office", virtual_office: "Virtual Office", meeting_room: "meeting rooms", events: "events", other: "other" };
const HOUR = 3600000;
const DEFAULT_MINUTES = 30;
const CONTACT_POPULATE = { path: "contactId", select: "firstName lastName email phone whatsapp preferredChannel companyId", populate: { path: "companyId", select: "name" } };

/** Old calendar statuses -> tour statuses (tours logged before 9 Dec, and the contact page's "Log a tour"). */
export function tourStatusFor(status, startAt, now = new Date()) {
  if (TOUR_STATUSES.includes(status)) return status;
  if (status === "completed") return "done";
  if (status === "scheduled") return startAt && new Date(startAt) < now ? "done" : "confirmed";
  return startAt && new Date(startAt) < now ? "done" : "confirmed";
}

/** POST /calendar-events with type "tour" (8 Dec "Log a tour"): normalise the tour fields in place. */
export function normaliseNewTour(body) {
  if (!body || body.type !== "tour") return body;
  body.status = tourStatusFor(body.status, body.startAt);
  body.source = "crm";
  const interest = body.interest ?? body.metadata?.interest;
  if (interest && TOUR_INTERESTS.includes(interest)) body.interest = interest;
  else delete body.interest;
  return body;
}

/** GET /tours?view=requests|upcoming|past&limit= */
export async function listTours(workspaceId, { view = "upcoming", limit, now = new Date() } = {}) {
  const max = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const cutoff = new Date(now.getTime() - 2 * HOUR);
  const base = { workspaceId, type: "tour" };
  let filter;
  let sort;
  if (view === "requests") {
    filter = { ...base, status: "requested" };
    sort = { createdAt: 1 };
  } else if (view === "past") {
    filter = { ...base, $or: [{ status: { $in: ["done", "no_show", "cancelled"] } }, { status: { $in: ["confirmed", "scheduled", "completed"] }, startAt: { $lt: cutoff } }] };
    sort = { startAt: -1 };
  } else if (view === "upcoming") {
    filter = { ...base, status: { $in: ["confirmed", "scheduled"] }, startAt: { $gte: cutoff } };
    sort = { startAt: 1 };
  } else throw new AppError('view must be "requests", "upcoming" or "past".', 400, "VALIDATION_ERROR");
  const items = await CalendarEvent.find(filter).sort(sort).limit(max).populate(CONTACT_POPULATE).lean();
  return { items: items.map((t) => ({ ...t, status: tourStatusFor(t.status, t.startAt, now), source: t.source || "crm" })) };
}

const hkDateLabel = (d) => new Date(d).toLocaleDateString("en-GB", { timeZone: HK_TZ, weekday: "short", day: "numeric", month: "short", year: "numeric" });
const hkTimeLabel = (d) => new Date(d).toLocaleTimeString("en-GB", { timeZone: HK_TZ, hour: "2-digit", minute: "2-digit", hour12: false });

async function assertSlotFree(workspaceId, id, startAt, endAt) {
  const clash = await CalendarEvent.findOne({
    workspaceId, type: "tour", status: "confirmed", _id: { $ne: id },
    startAt: { $lt: endAt }, endAt: { $gt: startAt },
  }).select("startAt").lean();
  if (clash)
    throw new AppError(`Another tour is booked at ${hkTimeLabel(clash.startAt)} on ${hkDateLabel(clash.startAt)}. Choose another time.`, 409, "SLOT_BUSY");
}

const toDate = (v, label) => {
  const d = new Date(v);
  if (v === null || v === undefined || v === "" || Number.isNaN(d.getTime())) throw new AppError(`${label} isn't a valid date and time.`, 400, "VALIDATION_ERROR");
  return d;
};
const text = (v, max, label) => {
  if (v === null || v === "") return null;
  if (typeof v !== "string") throw new AppError(`${label} must be text.`, 400, "VALIDATION_ERROR");
  if (v.length > max) throw new AppError(`${label} is too long (max ${max} characters).`, 400, "VALIDATION_ERROR");
  return v.trim() || null;
};

/** PATCH /tours/:id { status?, startAt?, endAt?, notes?, outcome? } -> { ...tour, promptId } */
export async function updateTour(workspaceId, id, user, body = {}) {
  if (!mongoose.isValidObjectId(id)) throw new AppError("Tour not found.", 404, "NOT_FOUND");
  const tour = await CalendarEvent.findOne({ _id: id, workspaceId, type: "tour" });
  if (!tour) throw new AppError("Tour not found.", 404, "NOT_FOUND");
  const before = tourStatusFor(tour.status, tour.startAt);
  const status = body.status === undefined ? before : body.status;
  if (!TOUR_STATUSES.includes(status)) throw new AppError(`status must be one of: ${TOUR_STATUSES.join(", ")}.`, 400, "VALIDATION_ERROR");

  let startAt = tour.startAt;
  let endAt = tour.endAt;
  const minutes = tour.startAt && tour.endAt ? Math.max(15, Math.round((tour.endAt - tour.startAt) / 60000)) : DEFAULT_MINUTES;
  if (body.startAt !== undefined) {
    startAt = toDate(body.startAt, "The start");
    endAt = body.endAt !== undefined ? toDate(body.endAt, "The end") : new Date(startAt.getTime() + minutes * 60000);
  } else if (body.endAt !== undefined) endAt = toDate(body.endAt, "The end");
  if (endAt <= startAt) throw new AppError("The end must be after the start.", 400, "VALIDATION_ERROR");
  if (status === "confirmed" && before !== "confirmed" && body.startAt === undefined)
    throw new AppError("Choose the date and time of the tour to confirm it.", 400, "VALIDATION_ERROR");
  const timeChanged = body.startAt !== undefined || body.endAt !== undefined;
  if (status === "confirmed" && (before !== "confirmed" || timeChanged)) await assertSlotFree(workspaceId, tour._id, startAt, endAt);

  if (body.notes !== undefined) tour.notes = text(body.notes, 5000, "Notes");
  if (body.outcome !== undefined) tour.outcome = text(body.outcome, 2000, "Outcome");
  tour.startAt = startAt;
  tour.endAt = endAt;
  tour.status = status;
  if (!tour.source) tour.source = "crm";
  await tour.save();

  let promptId = null;
  if (tour.contactId && status !== before && (status === "confirmed" || status === "done")) {
    const contact = await Contact.findOne({ _id: tour.contactId, workspaceId }).select("firstName lastName email phone whatsapp preferredChannel companyId").lean();
    if (contact) {
      const tourDate = hkDateLabel(startAt);
      if (status === "confirmed") {
        const p = await createPrompt(workspaceId, {
          kind: "tour_confirmation", contact, refs: { calendarEventId: tour._id },
          title: `Confirm the tour on ${tourDate} at ${hkTimeLabel(startAt)}`,
          dedupeKey: `tour_conf:${tour._id}:${startAt.toISOString()}`,
          extras: { tourDate, tourTime: hkTimeLabel(startAt) }, data: { tourDate, tourTime: hkTimeLabel(startAt) },
          source: "manual", createdBy: user?._id || null,
        });
        promptId = p?._id || null;
      } else {
        // Same dedupeKey as the daily tour_followup rule, so the job never makes a second one.
        const dedupeKey = `tour_fu:${tour._id}`;
        const existing = await Prompt.findOne({ workspaceId, dedupeKey }).select("status").lean();
        if (existing) promptId = existing.status === "open" ? existing._id : null;
        else {
          const p = await createPrompt(workspaceId, {
            kind: "tour_followup", contact, refs: { calendarEventId: tour._id },
            title: `Tour on ${tourDate}: follow up`, dedupeKey, data: { tourDate },
            source: "manual", createdBy: user?._id || null,
          });
          promptId = p?._id || null;
        }
      }
    }
  }
  const saved = await CalendarEvent.findById(tour._id).populate(CONTACT_POPULATE).lean();
  return { ...saved, promptId: promptId ? String(promptId) : null };
}

/* ---------- website intake (D3) ---------- */
const TIME_SLOTS = { morning: [10, 0], lunchtime: [12, 30], afternoon: [15, 0] };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const truthy = (v) => v === true || v === 1 || ["true", "1", "yes", "on"].includes(String(v).toLowerCase());

function splitName(full) {
  const parts = String(full || "").trim().split(/\s+/).filter(Boolean);
  return { firstName: parts[0] || "", lastName: parts.slice(1).join(" ") };
}

/** Field errors -> 422 { code: "VALIDATION_ERROR", details: { fields } }. Returns the cleaned request. */
export function validateTourRequest(body = {}, now = new Date()) {
  const fields = {};
  const name = String(body.name || "").trim();
  const email = String(body.email || "").trim().toLowerCase();
  const phone = String(body.phone || "").trim();
  if (!name) fields.name = "Enter your name.";
  else if (name.length > 200) fields.name = "The name is too long.";
  if (email && (email.length > 254 || !EMAIL.test(email))) fields.email = "Enter a valid email address.";
  if (!email && !normalizePhone(phone)) fields.email = "Enter your email address or phone number.";
  const interest = String(body.interest || "").trim();
  if (!TOUR_INTERESTS.includes(interest)) fields.interest = `Choose what you're interested in (${TOUR_INTERESTS.join(", ")}).`;
  let teamSize = null;
  if (body.team_size !== undefined && body.team_size !== null && body.team_size !== "") {
    teamSize = Number(body.team_size);
    if (!Number.isInteger(teamSize) || teamSize < 1 || teamSize > 10000) fields.team_size = "Team size must be a whole number.";
  }
  const date = String(body.preferred_date || "").trim();
  const parsed = parseHkDate(date);
  if (!parsed) fields.preferred_date = "Choose a date.";
  else if (date < hkToday(now)) fields.preferred_date = "Choose today or a later date.";
  const time = String(body.preferred_time || "").trim().toLowerCase();
  let hm = TIME_SLOTS[time] || null;
  if (!hm) {
    const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time);
    if (m) hm = [Number(m[1]), Number(m[2])];
    else fields.preferred_time = "Choose morning, lunchtime, afternoon or a time (HH:MM).";
  }
  const message = String(body.message || "").trim();
  if (message.length > 2000) fields.message = "The message is too long (max 2000 characters).";
  if (!truthy(body.consent)) fields.consent = "Please agree to the privacy policy.";
  const channel = body.preferred_channel ?? body.preferredChannel;
  if (channel && !["email", "whatsapp"].includes(channel)) fields.preferred_channel = 'Choose "email" or "whatsapp".';
  if (Object.keys(fields).length) throw new AppError("Please check the highlighted fields.", 422, "VALIDATION_ERROR", { fields });
  const startAt = hkInstant(parsed.year, parsed.month, parsed.day, hm[0], hm[1]);
  const dayLabel = startAt.toLocaleDateString("en-GB", { timeZone: HK_TZ, weekday: "short", day: "numeric", month: "short" });
  return {
    ...splitName(name), email: email || undefined, phone: phone || undefined,
    whatsapp: String(body.whatsapp || "").trim() || undefined, preferredChannel: channel || undefined,
    interest, teamSize, message: message || null, startAt,
    endAt: new Date(startAt.getTime() + DEFAULT_MINUTES * 60000),
    requestedNote: `${dayLabel}, ${TIME_SLOTS[time] ? time : String(body.preferred_time).trim()}`,
    ref: String(body.ref || "").trim() || undefined,
  };
}

/** Website "Book a tour" -> { id, contactId, created }. No email to the visitor. */
export async function createTourRequest(body = {}, { now = new Date() } = {}) {
  const req = validateTourRequest(body, now);
  const { workspace, owner } = await getIntakeContext();
  const workspaceId = workspace._id;
  const { contact } = await findOrCreateContact(
    workspaceId, owner._id,
    { firstName: req.firstName, lastName: req.lastName, email: req.email, phone: req.phone, whatsapp: req.whatsapp, preferredChannel: req.preferredChannel, ref: req.ref },
    { source: "website", tags: ["tour_request"] },
  );
  // A retried request (same person, same time, still waiting) returns the same tour.
  const same = await CalendarEvent.findOne({ workspaceId, type: "tour", status: "requested", contactId: contact._id, startAt: req.startAt }).select("_id").lean();
  if (same) return { id: String(same._id), contactId: String(contact._id), created: false };
  const who = [contact.firstName, contact.lastName].filter(Boolean).join(" ") || req.email || req.phone;
  const tour = await CalendarEvent.create({
    workspaceId, type: "tour", title: `Tour request: ${who}`.slice(0, 200),
    startAt: req.startAt, endAt: req.endAt, timezone: HK_TZ,
    contactId: contact._id, companyId: contact.companyId || undefined,
    status: "requested", source: "website", interest: req.interest, teamSize: req.teamSize || undefined,
    requestedNote: req.requestedNote, notes: req.message || undefined,
    metadata: { consentAt: now, intake: "website_tour" },
  });
  await notifyTeam(workspaceId, {
    type: "tour_request", title: `New tour request from ${who}`,
    body: `${req.requestedNote}${req.interest ? ` · ${INTEREST_LABEL[req.interest]}` : ""}${req.teamSize ? ` · team of ${req.teamSize}` : ""}`,
    entityType: "calendar_event", entityId: tour._id,
  });
  return { id: String(tour._id), contactId: String(contact._id), created: true };
}
