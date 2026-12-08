/*
 * /api/v1/room-bookings — WordPress meeting-room bookings for CRM staff.
 *
 * Reads come from the CRM cache (Booking rows with externalRef), kept fresh by the
 * WordPress webhook and the updated_since sync job. New bookings are NOT created here:
 * the staff browser calls WordPress /availability, /checkout and /session directly
 * (public endpoints), using GET /config for the rules, then calls POST /sync.
 */
import { Router } from "express";
import { z } from "zod";
import { createCreditBooking, refundCreditsForBooking } from "../services/credits.service.js";
import { env } from "../config/env.js";
import { requireAuth, requirePermission } from "../middleware/auth.middleware.js";
import { Booking } from "../models/Booking.js";
import { Contact } from "../models/Contact.js";
import { AppError } from "../utils/AppError.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { escapeRegex } from "../utils/phone.js";
import { can } from "../utils/permissions.js";
import {
  CRM_NOTES_PREFIX,
  WP_BOOKING_RULES,
  WP_ROOMS,
  WP_SYNC_NOT_CONFIGURED_MESSAGE,
  cancelWpBooking,
  createStaffCheckout,
  createWpHold,
  releaseWpHold,
  getWpLastSync,
  roomLabel,
  syncWpIfStale,
  syncWpIncremental,
  syncWpRange,
  syncWpRef,
  toRoomBookingRow,
  buildRoomBookingTimeline,
} from "../services/wpRoomBooking.service.js";
import {
  backfillPreview,
  getRoomCalendarSettings,
  roomCalendarStatus,
  saveRoomCalendarSettings,
  syncBookingToRoomCalendar,
} from "../services/roomCalendar.service.js";
import { partnerBlockStatus, syncPartnerBlocks } from "../services/partnerBlocks.service.js";
import { recordRoomBookingFailure } from "../utils/roomBookingFailures.js";

const r = Router();
r.use(requireAuth);

const DATE_RX = /^\d{4}-\d{2}-\d{2}$/;

// Everything the booking modal needs (spec §3 and §7 window.BNRB).
r.get(
  "/config",
  asyncHandler(async (req, res) => {
    const staffName = req.user.name || req.user.email;
    res.json({
      success: true,
      data: {
        rest: env.BANYAN_WP_API_URL,
        rooms: WP_ROOMS.map(({ key, name, capacity, price }) => ({ key, name, capacity, price, label: roomLabel({ name, capacity }) })),
        ...WP_BOOKING_RULES,
        enabled: true,
        timezone: "Asia/Hong_Kong",
        returnUrl: env.BANYAN_BOOKING_RETURN_URL,
        staffName,
        notesPrefix: `${CRM_NOTES_PREFIX} by ${staffName}`,
        syncConfigured: Boolean(env.BANYAN_CRM_TOKEN),
        // { at, mode, created, updated, failed, error } or null before the first run.
        lastSync: await getWpLastSync(req.workspaceId),
        syncIntervalMinutes: env.BANYAN_BOOKING_SYNC_MINUTES,
        // Room → Google Calendar ID ({ small, medium, library }); the calendar UI treats these as read-only.
        googleCalendars: (await getRoomCalendarSettings(req.workspaceId)).calendars,
      },
    });
  }),
);

// Filters match WP admin: active (paid+pending+blocked) | paid | blocked | pending | cancelled | expired | all.
function statusClause(filter, now) {
  const livePending = { "metadata.wp.status": "pending", holdExpiresAt: { $gt: now } };
  const lapsedPending = { "metadata.wp.status": "pending", $or: [{ holdExpiresAt: null }, { holdExpiresAt: { $lte: now } }] };
  switch (filter) {
    case "all": return null;
    case "paid": return { "metadata.wp.status": "paid" };
    case "blocked": return { "metadata.wp.status": "blocked" };
    case "pending": return livePending;
    case "cancelled": return { "metadata.wp.status": "cancelled" };
    case "expired": return { $or: [{ "metadata.wp.status": { $in: ["expired", "error"] } }, lapsedPending] };
    case "active": return { $or: [{ "metadata.wp.status": { $in: ["paid", "blocked"] } }, livePending] };
    default: throw new AppError("status must be active, paid, blocked, pending, cancelled, expired or all.", 400, "INVALID_FILTER");
  }
}

r.get(
  "/",
  asyncHandler(async (req, res) => {
    const q = req.query;
    // Pending holds, expiries and admin blocks have no webhook: refresh in the background when
    // the last sync is over a minute old. This response uses the current cache; the next poll sees the result.
    syncWpIfStale(60 * 1000);
    const now = new Date();
    const page = Math.max(Number(q.page) || 1, 1);
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 500);
    const range = ["upcoming", "past", "all"].includes(q.range) ? q.range : "upcoming";
    const and = [{ workspaceId: req.workspaceId, externalRef: { $type: "string" } }];

    const sc = statusClause(String(q.status || "active"), now);
    if (sc) and.push(sc);
    if (range === "upcoming") and.push({ endAt: { $gt: now } });
    if (range === "past") and.push({ endAt: { $lte: now } });
    // from/to: inclusive Hong Kong dates (calendar views).
    if (q.from || q.to) {
      if ((q.from && !DATE_RX.test(q.from)) || (q.to && !DATE_RX.test(q.to)))
        throw new AppError("from/to must be YYYY-MM-DD.", 400, "INVALID_DATES");
      const startAt = {};
      if (q.from) startAt.$gte = new Date(`${q.from}T00:00:00+08:00`);
      if (q.to) startAt.$lt = new Date(new Date(`${q.to}T00:00:00+08:00`).getTime() + 86400000);
      and.push({ startAt });
    }
    if (q.room) and.push({ "metadata.wp.roomKey": String(q.room) });
    if (q.contactId) and.push({ contactId: String(q.contactId) });
    const search = String(q.search || "").trim();
    if (search) {
      const rx = { $regex: escapeRegex(search), $options: "i" };
      and.push({
        $or: [
          { externalRef: rx },
          { "metadata.wp.customer.firstName": rx },
          { "metadata.wp.customer.lastName": rx },
          { "metadata.wp.customer.email": rx },
          { "metadata.wp.customer.phone": rx },
          { title: rx },
        ],
      });
    }

    const filter = { $and: and };
    const order = q.order === "asc" || q.order === "desc" ? q.order : range === "upcoming" ? "asc" : "desc";
    const [rows, total] = await Promise.all([
      Booking.find(filter)
        .sort({ startAt: order === "asc" ? 1 : -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate("contactId", "firstName lastName email phone")
        .select("-metadata.wpRawPayload")
        .lean(),
      Booking.countDocuments(filter),
    ]);
    res.json({
      success: true,
      data: {
        items: rows.map((b) => toRoomBookingRow(b, now)),
        pagination: { page, limit, total, pages: Math.ceil(total / limit) },
      },
    });
  }),
);

// Pull from WordPress now. Body { from, to } (YYYY-MM-DD) re-reads that date range;
// empty body runs the incremental updated_since sync. Call it after a CRM checkout is paid.
r.post(
  "/sync",
  requirePermission("bookings.write"),
  asyncHandler(async (req, res) => {
    if (!env.BANYAN_CRM_TOKEN) throw new AppError(WP_SYNC_NOT_CONFIGURED_MESSAGE, 503, "WP_BOOKING_NOT_CONFIGURED");
    const { from, to, ref } = req.body || {};
    // { ref }: refresh one booking (fastest after a CRM checkout is paid).
    if (ref) return res.json({ success: true, data: await syncWpRef(ref) });
    if (from || to) {
      if (!DATE_RX.test(from || "") || !DATE_RX.test(to || "")) throw new AppError("from and to must both be YYYY-MM-DD.", 400, "INVALID_DATES");
      const days = (new Date(to) - new Date(from)) / 86400000;
      if (days < 0 || days > 400) throw new AppError("The sync range must be 0–400 days.", 400, "INVALID_DATES");
      return res.json({ success: true, data: { mode: "range", ...(await syncWpRange(from, to)) } });
    }
    res.json({ success: true, data: await syncWpIncremental() });
  }),
);

// Staff checkout via the CRM backend (no WordPress rate limit; notes prefixed server-side).
// Body: { room, date, start, hours, first_name, last_name, email, phone, notes }. → { url, ref, session_id }
r.post(
  "/checkout",
  requirePermission("bookings.write"),
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await createStaffCheckout(req.body || {}, req.user.name || req.user.email) });
  }),
);

// Cancel in WordPress. Body { refund?: boolean, reason?: string }. A refund needs bookings.refund (admin).
// 501 WP_CANCEL_UNSUPPORTED until the plugin has POST /bookings/{ref}/cancel.
r.post(
  "/:ref/cancel",
  requirePermission("bookings.write"),
  asyncHandler(async (req, res) => {
    const refund = req.body?.refund === true;
    if (refund && !can(req.user, "bookings.refund")) throw new AppError("Only admins can refund bookings.", 403, "FORBIDDEN");
    const data = await cancelWpBooking(req.params.ref, { refund, reason: req.body?.reason, staffName: req.user.name || req.user.email });
    // Credit bookings get their hours back (also done by the sync; this covers a failed sync).
    await refundCreditsForBooking(req.workspaceId, String(req.params.ref).toUpperCase(), `${req.user.name || "Staff"} (CRM)`, req.user).catch(() => {});
    res.json({ success: true, data });
  }),
);

/* ---------- Meeting room credits (19 Nov, §5) ---------- */
const creditBookingSchema = z.object({
  room: z.enum(["small", "medium", "library"]),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD."),
  // 10 or "10:00" (whole hours, Hong Kong time)
  start: z.union([z.number(), z.string().regex(/^\d{1,2}(:00)?$/,"start must be a whole hour like 10:00.")]).transform((v) => Number(String(v).split(":")[0])),
  hours: z.coerce.number().int().min(1).max(9),
  contactId: z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid contact."),
  // Which pool pays (3 Dec). Absent: the person's own hours if they have an allowance or no company,
  // otherwise the company's.
  holder: z.enum(["contact", "company"]).optional(),
  notes: z.string().trim().max(800).optional().default(""),
}).refine((b) => b.start >= WP_BOOKING_RULES.open && b.start + b.hours <= WP_BOOKING_RULES.close, {
  message: `Bookings run from ${WP_BOOKING_RULES.open}:00 to ${WP_BOOKING_RULES.close}:00.`, path: ["start"],
});

// Staff book for a member's company using its monthly credits. 409 INSUFFICIENT_CREDITS { remaining }.
r.post(
  "/credit-booking",
  requirePermission("bookings.write"),
  asyncHandler(async (req, res) => {
    const input = creditBookingSchema.parse(req.body || {});
    const data = await createCreditBooking(req.workspaceId, input, req.user);
    res.status(201).json({ success: true, data });
  }),
);

/* ---------- Manual room holds (8 Dec, F) ---------- */
const holdSchema = z.object({
  room: z.enum(["small", "medium", "library"]),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD."),
  start: z.union([z.number(), z.string().regex(/^\d{1,2}(:00)?$/, "start must be a whole hour like 10:00.")]).transform((v) => Number(String(v).split(":")[0])),
  hours: z.coerce.number().int().min(1).max(9),
  holdHours: z.coerce.number().int().min(1, "holdHours must be 1 to 72.").max(72, "holdHours must be 1 to 72."),
  contactId: z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid contact.").nullable().optional(),
  notes: z.string().trim().max(800).optional().default(""),
}).refine((b) => b.start >= WP_BOOKING_RULES.open && b.start + b.hours <= WP_BOOKING_RULES.close, {
  message: `Bookings run from ${WP_BOOKING_RULES.open}:00 to ${WP_BOOKING_RULES.close}:00.`, path: ["start"],
});

// Hold a slot in WordPress for holdHours (1-72); WordPress frees it after that. Never the Library (422).
r.post(
  "/hold",
  requirePermission("bookings.write"),
  asyncHandler(async (req, res) => {
    const input = holdSchema.parse(req.body || {});
    if (input.room === "library") throw new AppError("Holds aren't allowed on the Library.", 422, "HOLD_NOT_ALLOWED");
    let contact = null;
    if (input.contactId) {
      contact = await Contact.findOne({ _id: input.contactId, workspaceId: req.workspaceId }).select("firstName lastName email companyId").lean();
      if (!contact) throw new AppError("Contact not found.", 404, "CONTACT_NOT_FOUND");
    }
    const data = await createWpHold(req.workspaceId, input, { staffName: req.user.name || req.user.email || "Staff", contact });
    res.status(201).json({ success: true, data });
  }),
);
// Free a held slot now. 409 from WordPress when the booking isn't held.
r.post(
  "/:ref/release",
  requirePermission("bookings.write"),
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await releaseWpHold(req.params.ref, req.user.name || req.user.email || "Staff") });
  }),
);

/* ---------- Google Calendar for room bookings (feedback 17 Nov, #7) ---------- */
r.get(
  "/google-calendars",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await roomCalendarStatus(req.workspaceId) });
  }),
);

// Body: { calendars: { small, medium, library }, includePending, showPartnerEvents,
//         partnerBlocks: { enabled, rooms: { small, medium, library } } }.
// Checks the connected Google account can write to each calendar; pushes start from now (no backfill).
r.put(
  "/google-calendars",
  requirePermission("workspace.manage"),
  asyncHandler(async (req, res) => {
    const { warnings } = await saveRoomCalendarSettings(req.workspaceId, req.body || {}, req.user._id);
    res.json({ success: true, data: { ...(await roomCalendarStatus(req.workspaceId)), warnings } });
  }),
);

// Dry run only: upcoming bookings that are not in Google Calendar because they predate the setting.
r.get(
  "/google-calendars/backfill-preview",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await backfillPreview(req.workspaceId) });
  }),
);

// Re-run the Google Calendar push for one booking (e.g. after fixing calendar access).
r.post(
  "/:ref/google-calendar-sync",
  requirePermission("bookings.write"),
  asyncHandler(async (req, res) => {
    const b = await Booking.findOne({ workspaceId: req.workspaceId, externalRef: String(req.params.ref).toUpperCase() }).select("_id");
    if (!b) throw new AppError("Booking not found.", 404, "NOT_FOUND");
    res.json({ success: true, data: await syncBookingToRoomCalendar(b._id) });
  }),
);

/* ---------- partner calendar events → WordPress blocks (option 3) ---------- */
r.get(
  "/partner-blocks",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await partnerBlockStatus(req.workspaceId) });
  }),
);
// Dry run: what would be blocked in WordPress, and which partner events clash with bookings.
r.get(
  "/partner-blocks/preview",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await syncPartnerBlocks(req.workspaceId, { dryRun: true }) });
  }),
);
r.post(
  "/partner-blocks/sync",
  requirePermission("workspace.manage"),
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await syncPartnerBlocks(req.workspaceId, { dryRun: false }) });
  }),
);

r.get(
  "/:ref",
  asyncHandler(async (req, res) => {
    const b = await Booking.findOne({ workspaceId: req.workspaceId, externalRef: String(req.params.ref).toUpperCase() })
      .populate("contactId", "firstName lastName email phone")
      .lean();
    if (!b) throw new AppError("Booking not found.", 404, "NOT_FOUND");
    const timeline = await buildRoomBookingTimeline(b);
    res.json({ success: true, data: { ...toRoomBookingRow(b), notes: b.notes || "", timeline, raw: b.metadata?.wpRawPayload || null } });
  }),
);

// Failed checkout / credit-booking / sync calls -> AuditLog "room_booking.failed" (no customer details).
r.use(recordRoomBookingFailure);

export default r;
