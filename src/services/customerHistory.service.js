/*
 * New vs returning customers (8 Dec, G). A customer is returning when they already had a paid room
 * booking or a day pass purchase before this one. Stored on the booking / day pass deal as
 * metadata.isReturning, so screens and any CRM-sent confirmation can tell the two apart.
 */
import { Booking } from "../models/Booking.js";
import { DayPassEntry } from "../models/DayPassEntry.js";
import { Deal } from "../models/Deal.js";
import { DAY_PASS_PRODUCT_TYPES } from "../utils/productTypes.js";

/** before: only purchases before this instant count; except: { bookingId?, dealId? } to leave out. */
export async function isReturningCustomer(workspaceId, contactId, { before = new Date(), except = {} } = {}) {
  if (!contactId) return false;
  const [booking, dayPass, entry] = await Promise.all([
    Booking.exists({
      workspaceId, contactId, createdAt: { $lt: before }, ...(except.bookingId ? { _id: { $ne: except.bookingId } } : {}),
      $or: [{ paymentStatus: "paid" }, { "metadata.wp.status": "paid" }],
    }),
    Deal.exists({
      workspaceId, contactId, status: "won", productType: { $in: DAY_PASS_PRODUCT_TYPES }, createdAt: { $lt: before },
      ...(except.dealId ? { _id: { $ne: except.dealId } } : {}),
    }),
    DayPassEntry.exists({ workspaceId, contactId, type: "purchase", at: { $lt: before } }),
  ]);
  return Boolean(booking || dayPass || entry);
}
