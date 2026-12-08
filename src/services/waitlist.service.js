/*
 * Waitlist for offices and desks (8 Dec, C). First come, first served. "Notify" never sends anything:
 * it creates a "waitlist_match" suggested message per entry and marks the entry offered.
 */
import mongoose from "mongoose";
import { Activity } from "../models/Activity.js";
import { Contact } from "../models/Contact.js";
import { WAITLIST_PRODUCTS, WAITLIST_STATUSES, WaitlistEntry } from "../models/WaitlistEntry.js";
import { AppError } from "../utils/AppError.js";
import { hkToday } from "../utils/hkTime.js";
import { createPrompt } from "./prompts.service.js";

export const PRODUCT_LABELS = { private_office: "private office", dedicated_desk: "dedicated desk", hot_desk: "hot desk", other: "space" };
const DATE_RX = /^\d{4}-\d{2}-\d{2}$/;
const POPULATE = [
  { path: "contactId", select: "firstName lastName email phone whatsapp preferredChannel companyId" },
  { path: "companyId", select: "name" },
];
const seatsText = (n) => `${n} seat${n === 1 ? "" : "s"}`;
const describe = (e) => `${PRODUCT_LABELS[e.product] || e.product}, ${seatsText(e.seats)}`;

function clean(body = {}, { partial = false } = {}) {
  const out = {};
  const has = (k) => body[k] !== undefined;
  if (!partial || has("product")) {
    if (!WAITLIST_PRODUCTS.includes(body.product)) throw new AppError(`product must be one of: ${WAITLIST_PRODUCTS.join(", ")}.`, 400, "INVALID_PRODUCT");
    out.product = body.product;
  }
  if (!partial || has("seats")) {
    const n = body.seats === undefined && !partial ? 1 : Number(body.seats);
    if (!Number.isInteger(n) || n < 1 || n > 100) throw new AppError("seats must be a whole number from 1 to 100.", 400, "INVALID_SEATS");
    out.seats = n;
  }
  if (has("budget")) {
    if (body.budget === null || body.budget === "") out.budget = null;
    else {
      const n = Number(body.budget);
      if (!Number.isFinite(n) || n < 0) throw new AppError("budget must be 0 or more (HK$ a month).", 400, "INVALID_BUDGET");
      out.budget = n;
    }
  }
  if (has("moveFrom")) {
    if (body.moveFrom && !DATE_RX.test(String(body.moveFrom))) throw new AppError("moveFrom must be YYYY-MM-DD.", 400, "INVALID_DATE");
    out.moveFrom = body.moveFrom || null;
  }
  if (has("notes")) {
    if (String(body.notes ?? "").length > 1000) throw new AppError("notes must be 1,000 characters or fewer.", 400, "NOTES_TOO_LONG");
    out.notes = String(body.notes ?? "");
  }
  if (has("status")) {
    if (!WAITLIST_STATUSES.includes(body.status)) throw new AppError(`status must be one of: ${WAITLIST_STATUSES.join(", ")}.`, 400, "INVALID_STATUS");
    out.status = body.status;
  }
  if (has("companyId")) {
    if (body.companyId && !mongoose.isValidObjectId(body.companyId)) throw new AppError("Invalid company.", 400, "INVALID_COMPANY");
    out.companyId = body.companyId || null;
  }
  return out;
}

async function log(workspaceId, user, entry, subject) {
  await Activity.create({
    workspaceId, userId: user._id, type: "waitlist", contactId: entry.contactId, companyId: entry.companyId || undefined,
    subject, metadata: { waitlistEntryId: String(entry._id), product: entry.product, seats: entry.seats, status: entry.status },
  }).catch((error) => console.error("[waitlist] activity:", error.message));
}

export async function listWaitlist(workspaceId, query = {}) {
  const filter = { workspaceId };
  if (query.product) filter.product = String(query.product);
  const status = query.status === undefined ? "waiting" : String(query.status);
  if (status && status !== "all") filter.status = status;
  const min = query.seatsMin !== undefined && query.seatsMin !== "" ? Number(query.seatsMin) : null;
  const max = query.seatsMax !== undefined && query.seatsMax !== "" ? Number(query.seatsMax) : null;
  if (Number.isFinite(min) || Number.isFinite(max)) filter.seats = { ...(Number.isFinite(min) ? { $gte: min } : {}), ...(Number.isFinite(max) ? { $lte: max } : {}) };
  if (query.contactId && mongoose.isValidObjectId(query.contactId)) filter.contactId = query.contactId;
  const items = await WaitlistEntry.find(filter).sort({ createdAt: 1, _id: 1 }).limit(500).populate(POPULATE).lean();
  return { items, total: items.length };
}

export async function createWaitlistEntry(workspaceId, user, body = {}) {
  if (!mongoose.isValidObjectId(body.contactId)) throw new AppError("contactId is required.", 400, "INVALID_CONTACT");
  const contact = await Contact.findOne({ _id: body.contactId, workspaceId }).select("companyId").lean();
  if (!contact) throw new AppError("Contact not found.", 404, "CONTACT_NOT_FOUND");
  const data = clean(body);
  if (await WaitlistEntry.exists({ workspaceId, contactId: contact._id, product: data.product, status: "waiting" }))
    throw new AppError("This contact is already waiting for that product.", 409, "ALREADY_WAITING");
  const entry = await WaitlistEntry.create({
    workspaceId, contactId: contact._id, companyId: data.companyId ?? contact.companyId ?? null,
    ...data, status: "waiting", statusChangedAt: new Date(), createdBy: user?._id || null,
  });
  await log(workspaceId, user, entry, `Added to the waitlist: ${describe(entry)}`);
  return WaitlistEntry.findById(entry._id).populate(POPULATE).lean();
}

export async function updateWaitlistEntry(workspaceId, id, user, body = {}) {
  if (!mongoose.isValidObjectId(id)) throw new AppError("Invalid identifier.", 400, "INVALID_ID");
  const entry = await WaitlistEntry.findOne({ _id: id, workspaceId });
  if (!entry) throw new AppError("Waitlist entry not found.", 404, "NOT_FOUND");
  const data = clean(body, { partial: true });
  const statusChanged = data.status && data.status !== entry.status;
  const product = data.product || entry.product;
  if ((data.status === "waiting" || (data.product && entry.status === "waiting")) &&
      (await WaitlistEntry.exists({ workspaceId, contactId: entry.contactId, product, status: "waiting", _id: { $ne: entry._id } })))
    throw new AppError("This contact is already waiting for that product.", 409, "ALREADY_WAITING");
  const before = entry.status;
  entry.set(data);
  if (statusChanged) {
    entry.statusChangedAt = new Date();
    if (data.status === "offered") entry.offeredAt = new Date();
  }
  await entry.save();
  if (statusChanged) await log(workspaceId, user, entry, `Waitlist (${describe(entry)}): ${before} → ${entry.status}`);
  return WaitlistEntry.findById(entry._id).populate(POPULATE).lean();
}

/** Admins delete; anyone else gets 403 and should set status "removed". */
export async function deleteWaitlistEntry(workspaceId, id) {
  if (!mongoose.isValidObjectId(id)) throw new AppError("Invalid identifier.", 400, "INVALID_ID");
  const entry = await WaitlistEntry.findOneAndDelete({ _id: id, workspaceId });
  if (!entry) throw new AppError("Waitlist entry not found.", 404, "NOT_FOUND");
  return { deleted: true, id: String(entry._id) };
}

/** POST /waitlist/notify { product, seatsMin?, seatsMax?, entryIds? } -> { created, offered, skipped }. */
export async function notifyWaitlist(workspaceId, user, body = {}) {
  if (!WAITLIST_PRODUCTS.includes(body.product)) throw new AppError(`product must be one of: ${WAITLIST_PRODUCTS.join(", ")}.`, 400, "INVALID_PRODUCT");
  const filter = { workspaceId, product: body.product, status: "waiting" };
  const min = Number(body.seatsMin);
  const max = Number(body.seatsMax);
  if (Number.isFinite(min) || Number.isFinite(max)) filter.seats = { ...(Number.isFinite(min) ? { $gte: min } : {}), ...(Number.isFinite(max) ? { $lte: max } : {}) };
  if (Array.isArray(body.entryIds) && body.entryIds.length) filter._id = { $in: body.entryIds.filter((id) => mongoose.isValidObjectId(id)) };
  const entries = await WaitlistEntry.find(filter).sort({ createdAt: 1 }).limit(200);
  const today = hkToday();
  let created = 0;
  let skipped = 0;
  for (const entry of entries) {
    const contact = await Contact.findOne({ _id: entry.contactId, workspaceId }).select("firstName lastName email phone whatsapp preferredChannel companyId").populate("companyId", "name").lean();
    if (!contact) { skipped += 1; continue; }
    const prompt = await createPrompt(workspaceId, {
      kind: "waitlist_match", contact, title: `Space available: ${describe(entry)}`,
      dedupeKey: `wl:${entry._id}:${today}`, dueDate: today, source: "rule", createdBy: user?._id || null,
      refs: { companyId: entry.companyId || null },
      extras: { product: PRODUCT_LABELS[entry.product], seats: seatsText(entry.seats) },
      data: { waitlistEntryId: String(entry._id), product: entry.product, seats: entry.seats },
    });
    if (prompt) created += 1;
    else skipped += 1;
    entry.status = "offered";
    entry.offeredAt = new Date();
    entry.statusChangedAt = new Date();
    await entry.save();
    await log(workspaceId, user, entry, `Waitlist (${describe(entry)}): waiting → offered`);
  }
  return { created, offered: entries.length, skipped };
}
