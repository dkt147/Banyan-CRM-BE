/*
 * Meeting room credits per holder per month (client meeting 19 Nov, §5; person credits 3 Dec).
 *  - Holder: a company (Company.meetingRoomCreditHours) or a person's own allowance
 *    (Contact.meetingRoomCreditHours, from a "This person only" membership or set by hand).
 *    Hours per Hong Kong month; 1 credit = 1 hour.
 *  - Ledger (models/CreditLedger.js): "use" when staff book with credits, "refund" when that booking
 *    is cancelled (CRM or WP Admin), "adjust" for one-off top-ups or corrections (+/-).
 *    holderType says whose row it is; rows without it are company rows.
 *  - Month = the month of the booking date (Hong Kong). No roll-over: each month starts again.
 *  - Each use, refund and adjustment is logged on the holder's timeline (Activity "meeting_room_credits").
 * Credit bookings are created in WordPress as confirmed, no-payment bookings (WP handoff §3).
 */
import crypto from "node:crypto";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { Activity } from "../models/Activity.js";
import { Booking } from "../models/Booking.js";
import { Company } from "../models/Company.js";
import { Contact } from "../models/Contact.js";
import { CreditLedger } from "../models/CreditLedger.js";
import { Workspace } from "../models/Workspace.js";
import { AppError } from "../utils/AppError.js";
import { hkInstant, hkParts } from "../utils/hkTime.js";
import {
  CRM_NOTES_PREFIX,
  WP_ROOMS,
  WP_SYNC_NOT_CONFIGURED_MESSAGE,
  getWpBookingContext,
  roomLabel,
  syncWpRef,
  toRoomBookingRow,
  upsertWpBooking,
} from "./wpRoomBooking.service.js";

export const MONTH_RX = /^\d{4}-(0[1-9]|1[0-2])$/;
export const HOLDER_TYPES = ["company", "contact"];
export function currentMonth(now = new Date()) {
  const { year, month } = hkParts(now);
  return `${year}-${String(month).padStart(2, "0")}`;
}
function parseMonth(value) {
  if (value == null || value === "") return currentMonth();
  if (!MONTH_RX.test(String(value))) throw new AppError("month must be YYYY-MM.", 400, "INVALID_MONTH");
  return String(value);
}
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const round = (n) => Math.round(n * 100) / 100;
export const personName = (c) =>
  [c?.firstName, c?.lastName].map((s) => String(s || "").trim()).filter(Boolean).join(" ");
const rowHolderType = (row) => (row.holderType === "contact" ? "contact" : "company");

/* ---------- holders ---------- */

/** { type, id, name, allowance } for a company or contact in this workspace; 404 if missing. */
async function loadHolder(workspaceId, type, id) {
  if (!mongoose.isValidObjectId(id)) throw new AppError("Invalid identifier.", 400, "INVALID_ID");
  if (type === "contact") {
    const c = await Contact.findOne({ _id: id, workspaceId }).select("firstName lastName email meetingRoomCreditHours").lean();
    if (!c) throw new AppError("Contact not found.", 404, "NOT_FOUND");
    return { type, id: String(c._id), name: personName(c) || c.email || "Contact", allowance: Number(c.meetingRoomCreditHours) || 0 };
  }
  const c = await Company.findOne({ _id: id, workspaceId }).select("name meetingRoomCreditHours").lean();
  if (!c) throw new AppError("Company not found.", 404, "NOT_FOUND");
  return { type: "company", id: String(c._id), name: c.name, allowance: Number(c.meetingRoomCreditHours) || 0 };
}

/** Ledger rows of one holder. Company rows are those without holderType "contact". */
function ledgerFilter(workspaceId, holder) {
  return holder.type === "contact"
    ? { workspaceId, holderType: "contact", contactId: oid(holder.id) }
    : { workspaceId, companyId: oid(holder.id), holderType: { $ne: "contact" } };
}

const holderOut = (h) => ({ type: h.type, id: h.id, name: h.name });
const legacyKey = (h) => ({ [h.type]: { id: h.id, name: h.name } }); // company: {…} or contact: {…}

/** { allowance, adjustments, used, remaining } from a holder's allowance and its ledger rows for one month. */
function summarise(allowanceValue, rows) {
  let used = 0;
  let adjustments = 0;
  for (const r of rows) {
    if (r.type === "use") used += r.hours;
    else if (r.type === "refund") used -= r.hours;
    else if (r.type === "adjust") adjustments += r.hours;
  }
  const allowance = Number(allowanceValue) || 0;
  return { allowance, adjustments: round(adjustments), used: round(used), remaining: round(allowance + adjustments - used) };
}

/**
 * Month (YYYY-MM, HK) of the holder's next credit booking from today on that isn't cancelled, or null.
 * The credits card opens on it when the current month has no entries (24 Nov retest).
 */
async function nextCreditBookingMonth(workspaceId, holder) {
  const filter = ledgerFilter(workspaceId, holder);
  const [uses, refunds] = await Promise.all([
    CreditLedger.find({ ...filter, type: "use", bookingRef: { $type: "string" } }).select("bookingRef").lean(),
    CreditLedger.find({ ...filter, type: "refund", bookingRef: { $type: "string" } }).select("bookingRef").lean(),
  ]);
  const refunded = new Set(refunds.map((r) => r.bookingRef));
  const refs = uses.map((u) => u.bookingRef).filter((ref) => !refunded.has(ref));
  if (!refs.length) return null;
  const today = hkParts(new Date());
  const next = await Booking.findOne({
    workspaceId,
    externalRef: { $in: refs },
    status: { $nin: ["cancelled", "refunded", "expired"] },
    startAt: { $gte: hkInstant(today.year, today.month, today.day) },
  })
    .sort({ startAt: 1 })
    .select("startAt")
    .lean();
  return next ? currentMonth(next.startAt) : null;
}

async function holderCredits(workspaceId, holder, monthValue) {
  const month = parseMonth(monthValue);
  const rows = await CreditLedger.find({ ...ledgerFilter(workspaceId, holder), month }).sort({ at: 1 }).lean();
  return {
    holder: holderOut(holder),
    ...legacyKey(holder),
    month,
    nextBookingMonth: await nextCreditBookingMonth(workspaceId, holder),
    ...summarise(holder.allowance, rows),
    entries: rows.map((r) => ({
      id: String(r._id), at: r.at, type: r.type, hours: r.hours, bookingRef: r.bookingRef, room: r.room, by: r.by, note: r.note,
    })),
  };
}

/** GET /companies/:id/credits?month=YYYY-MM */
export async function companyCredits(workspaceId, companyId, monthValue) {
  return holderCredits(workspaceId, await loadHolder(workspaceId, "company", companyId), monthValue);
}
/** GET /contacts/:id/credits?month=YYYY-MM (the person's own allowance, not their company's). */
export async function contactCredits(workspaceId, contactId, monthValue) {
  return holderCredits(workspaceId, await loadHolder(workspaceId, "contact", contactId), monthValue);
}

/**
 * GET /credits?month=YYYY-MM: companies, then people, with an allowance (or ledger rows that month).
 * Each item: { holder: { type, id, name }, company | contact: { id, name }, allowance, adjustments, used, remaining }.
 */
export async function creditsOverview(workspaceId, monthValue) {
  const month = parseMonth(monthValue);
  const rows = await CreditLedger.find({ workspaceId, month }).lean();
  const byHolder = new Map();
  for (const r of rows) {
    const type = rowHolderType(r);
    const k = `${type}:${type === "contact" ? r.contactId : r.companyId}`;
    if (!byHolder.has(k)) byHolder.set(k, []);
    byHolder.get(k).push(r);
  }
  const idsOf = (type) => [...byHolder.keys()].filter((k) => k.startsWith(`${type}:`)).map((k) => k.split(":")[1]).filter(mongoose.isValidObjectId).map(oid);
  const [companies, contacts] = await Promise.all([
    Company.find({ workspaceId, $or: [{ meetingRoomCreditHours: { $gt: 0 }, isArchived: { $ne: true } }, { _id: { $in: idsOf("company") } }] })
      .select("name meetingRoomCreditHours").lean(),
    Contact.find({ workspaceId, $or: [{ meetingRoomCreditHours: { $gt: 0 }, isArchived: { $ne: true } }, { _id: { $in: idsOf("contact") } }] })
      .select("firstName lastName email meetingRoomCreditHours").lean(),
  ]);
  const byName = (a, b) => a.name.localeCompare(b.name);
  const holders = [
    ...companies.map((c) => ({ type: "company", id: String(c._id), name: c.name, allowance: c.meetingRoomCreditHours })).sort(byName),
    ...contacts.map((c) => ({ type: "contact", id: String(c._id), name: personName(c) || c.email || "Contact", allowance: c.meetingRoomCreditHours })).sort(byName),
  ];
  const items = holders.map((h) => ({ holder: holderOut(h), ...legacyKey(h), ...summarise(h.allowance, byHolder.get(`${h.type}:${h.id}`) || []) }));
  return { month, items };
}

/* ---------- timeline ---------- */

async function activityUser(workspaceId, user) {
  if (user?._id || user?.id) return user._id || user.id;
  return (await Workspace.findById(workspaceId).select("createdBy").lean())?.createdBy || null;
}

/** One timeline entry on the holder (company or contact). Never blocks the credit change. */
async function logCredit(workspaceId, holder, { action, hours, month, subject, body = null, bookingRef = null, room = null, user = null }) {
  try {
    const userId = await activityUser(workspaceId, user);
    if (!userId) return;
    await Activity.create({
      workspaceId,
      type: "meeting_room_credits",
      ...(holder.type === "contact" ? { contactId: holder.id } : { companyId: holder.id }),
      userId,
      subject,
      body,
      occurredAt: new Date(),
      metadata: { trigger: "credits", action, holderType: holder.type, hours, month, bookingRef, room },
    });
  } catch (error) {
    console.error("[credits] timeline:", error.message);
  }
}

/* ---------- adjust, refund ---------- */

/** POST /companies/:id/credits/adjust and /contacts/:id/credits/adjust { hours, note, month? } (admin). */
export async function adjustCredits(workspaceId, holderRef, { hours, note, month: monthValue }, user) {
  const month = parseMonth(monthValue);
  const h = Number(hours);
  if (!Number.isFinite(h) || h === 0 || Math.abs(h) > 500 || Math.round(h * 2) !== h * 2)
    throw new AppError("hours must be a non-zero number of hours (halves allowed), between -500 and 500.", 400, "INVALID_HOURS");
  const text = String(note || "").trim();
  if (!text) throw new AppError("Add a note saying why the credits are adjusted.", 400, "NOTE_REQUIRED");
  const holder = await loadHolder(workspaceId, holderRef.type, holderRef.id);
  await CreditLedger.create({
    workspaceId,
    holderType: holder.type,
    companyId: holder.type === "company" ? holder.id : null,
    contactId: holder.type === "contact" ? holder.id : null,
    month, type: "adjust", hours: h, by: user?.name || "Staff", note: text.slice(0, 500),
  });
  await logCredit(workspaceId, holder, {
    action: "adjust", hours: h, month, user,
    subject: `Meeting room credits: ${h > 0 ? "+" : ""}${h} h adjustment for ${month}`,
    body: text.slice(0, 500),
  });
  return holderCredits(workspaceId, holder, month);
}

/** Give the hours back when a credit booking is cancelled. Idempotent (one refund per booking). */
export async function refundCreditsForBooking(workspaceId, ref, by = null, user = null) {
  const use = await CreditLedger.findOne({ workspaceId, bookingRef: ref, type: "use" }).lean();
  if (!use) return null;
  const holderType = rowHolderType(use);
  let refund;
  try {
    refund = await CreditLedger.create({
      workspaceId, holderType, companyId: use.companyId || null, month: use.month, type: "refund", hours: use.hours, bookingRef: ref,
      creditRef: use.creditRef, room: use.room, contactId: use.contactId, by: by || "WordPress", note: "Booking cancelled",
    });
  } catch (error) {
    if (error?.code === 11000) return null; // already refunded
    throw error;
  }
  const holderId = holderType === "contact" ? use.contactId : use.companyId;
  if (holderId)
    await logCredit(workspaceId, { type: holderType, id: String(holderId) }, {
      action: "refund", hours: use.hours, month: use.month, bookingRef: ref, room: use.room, user,
      subject: `Meeting room credits: ${use.hours} h returned (booking ${ref} cancelled)`,
    });
  return refund;
}

// One credit booking at a time per holder in this process, so two staff can't overspend together.
// Fine while Render runs a single instance.
const chains = new Map();
function serial(key, fn) {
  const prev = chains.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  chains.set(key, next);
  next.finally(() => { if (chains.get(key) === next) chains.delete(key); }).catch(() => {});
  return next;
}

const hh = (n) => `${String(n).padStart(2, "0")}:00`;

/**
 * Which pool a credit booking uses when staff don't choose: the person's own hours if they have an
 * allowance or no company; otherwise their company's.
 */
export function defaultHolderType(contact) {
  return (Number(contact?.meetingRoomCreditHours) || 0) > 0 || !contact?.companyId ? "contact" : "company";
}

/**
 * POST /room-bookings/credit-booking { room, date, start, hours, contactId, holder?, notes }.
 * Picks the pool (holder "contact" | "company", or the default above), checks it has enough credits
 * for the booking's month, asks WordPress for a confirmed no-payment booking (same clash checks; 409
 * passed through), records "use" and logs it on the holder's timeline.
 * Returns { booking, holder: { type, id, name }, credits: <that holder's credits for the month> }.
 */
export async function createCreditBooking(workspaceId, input, user) {
  if (!env.BANYAN_CRM_TOKEN) throw new AppError(WP_SYNC_NOT_CONFIGURED_MESSAGE, 503, "WP_BOOKING_NOT_CONFIGURED");
  const room = WP_ROOMS.find((r) => r.key === input.room);
  if (!room) throw new AppError("room must be small, medium or library.", 400, "INVALID_ROOM");
  const contact = await Contact.findOne({ _id: input.contactId, workspaceId }).select("firstName lastName email phone companyId meetingRoomCreditHours").lean();
  if (!contact) throw new AppError("Contact not found.", 404, "CONTACT_NOT_FOUND");
  const holderType = input.holder || defaultHolderType(contact);
  if (holderType === "company" && !contact.companyId)
    throw new AppError("This contact isn't linked to a company, so there are no company credits to use.", 400, "CONTACT_HAS_NO_COMPANY");
  if (!contact.email) throw new AppError("The contact needs an email address for the booking confirmation.", 400, "CONTACT_EMAIL_REQUIRED");
  const company = contact.companyId ? await Company.findOne({ _id: contact.companyId, workspaceId }).select("name").lean() : null;
  if (holderType === "company" && !company) throw new AppError("The contact's company was not found.", 404, "NOT_FOUND");
  const holder = await loadHolder(workspaceId, holderType, holderType === "company" ? company._id : contact._id);
  const month = input.date.slice(0, 7);
  const staff = user?.name || "Staff";
  // WordPress "company": never empty. The company name if there is one, otherwise the person's name.
  const wpCompany = company?.name || personName(contact) || contact.email;

  return serial(`${holder.type}:${holder.id}`, async () => {
    const credits = await holderCredits(workspaceId, holder, month);
    if (input.hours > credits.remaining)
      throw new AppError(
        `${holder.name} has ${credits.remaining} meeting room credit${credits.remaining === 1 ? "" : "s"} left for ${month}; this booking needs ${input.hours}.`,
        409,
        "INSUFFICIENT_CREDITS",
        { remaining: credits.remaining, needed: input.hours, month, holder: holderOut(holder) },
      );

    const creditRef = `CR-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
    const prefix = `${CRM_NOTES_PREFIX} by ${staff}`;
    const notes = String(input.notes || "").trim();
    let res;
    try {
      res = await fetch(new URL("bookings/credit", env.BANYAN_WP_API_URL), {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json", "X-Banyan-Token": env.BANYAN_CRM_TOKEN },
        body: JSON.stringify({
          room: room.key, date: input.date, start: hh(input.start), hours: input.hours,
          first_name: contact.firstName || "", last_name: contact.lastName || "", email: contact.email, phone: contact.phone || "",
          notes: (notes ? `${prefix} – ${notes}` : prefix).slice(0, 1000),
          company: wpCompany, booked_by: `${staff} (CRM)`, credit_ref: creditRef,
        }),
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      throw new AppError(`WordPress is unreachable: ${error.message}`, 502, "WP_BOOKING_UNREACHABLE");
    }
    const json = await res.json().catch(() => ({}));
    if (res.status === 404 && json?.code === "rest_no_route")
      throw new AppError("The website plugin can't make credit bookings yet (needs the credits update).", 501, "WP_CREDITS_UNSUPPORTED");
    if (!res.ok) throw new AppError(json?.message || `WordPress returned ${res.status}.`, [400, 409].includes(res.status) ? res.status : 502, "WP_CREDIT_BOOKING_FAILED");

    // WordPress returns the booking in the GET /bookings/{ref} shape (or a list of one).
    const payload = json?.booking ? json : json?.bookings?.[0] || json?.data || null;
    const ref = payload?.booking?.ref || json?.ref;
    if (!ref) throw new AppError("WordPress didn't return the booking reference.", 502, "WP_CREDIT_BOOKING_FAILED");
    const context = await getWpBookingContext();
    let booking;
    try {
      ({ booking } = await upsertWpBooking(payload, { origin: "snapshot", event: "booking.credit", context }));
    } catch {
      await syncWpRef(ref).catch((error) => console.error("[credits] sync after credit booking:", error.message));
      booking = await Booking.findOne({ workspaceId, externalRef: ref }).lean();
    }
    // The booking belongs to the contact staff chose (and their company, if any), even if another
    // contact shares the email.
    const companyId = company?._id || null;
    if (booking && (String(booking.contactId) !== String(contact._id) || (companyId && String(booking.companyId) !== String(companyId)))) {
      await Booking.updateOne({ _id: booking._id }, { $set: { contactId: contact._id, ...(companyId ? { companyId } : {}) } });
    }
    let recorded = true;
    await CreditLedger.create({
      workspaceId, holderType: holder.type, companyId: holder.type === "company" ? company._id : null,
      month, type: "use", hours: input.hours, bookingRef: ref, creditRef,
      room: room.key, contactId: contact._id, by: staff, note: notes.slice(0, 500) || null,
    }).catch((error) => {
      if (error?.code !== 11000) throw error;
      recorded = false; // already recorded
    });
    if (recorded)
      await logCredit(workspaceId, holder, {
        action: "use", hours: input.hours, month, bookingRef: ref, room: room.key, user,
        subject: `Meeting room credits: ${input.hours} h used (${roomLabel(room)}, ${input.date} ${hh(input.start)}, ${ref})`,
      });
    const fresh = await Booking.findOne({ workspaceId, externalRef: ref }).populate("contactId", "firstName lastName email phone").lean();
    return {
      booking: fresh ? toRoomBookingRow(fresh) : { ref },
      holder: holderOut(holder),
      credits: await holderCredits(workspaceId, holder, month),
    };
  });
}
