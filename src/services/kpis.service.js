/*
 * GET /reports/kpis?from=YYYY-MM&to=YYYY-MM (client meeting 8 Dec, E). Hong Kong months.
 * Test payments never count (Stripe test mode, deals/invoices flagged metadata.isTest).
 * Every rate is a fraction from 0 to 1, or null when there is nothing to divide by.
 * A value that can't be worked out from the data we hold is null with a `note`; approximations are
 * flagged with approximate: true and a note.
 */
import mongoose from "mongoose";
import { Activity } from "../models/Activity.js";
import { Booking } from "../models/Booking.js";
import { Company } from "../models/Company.js";
import { Contact } from "../models/Contact.js";
import { Conversation } from "../models/Conversation.js";
import { DayPassEntry } from "../models/DayPassEntry.js";
import { Deal } from "../models/Deal.js";
import { EventRegistration } from "../models/EventRegistration.js";
import { FormSubmission } from "../models/FormSubmission.js";
import { Invoice } from "../models/Invoice.js";
import { Membership } from "../models/Membership.js";
import { MembershipPlan } from "../models/MembershipPlan.js";
import { Message } from "../models/Message.js";
import { Pipeline } from "../models/Pipeline.js";
import { PipelineStage } from "../models/PipelineStage.js";
import { AppError } from "../utils/AppError.js";
import { hkInstant } from "../utils/hkTime.js";
import { DAY_PASS_PRODUCT_TYPES, SINGLE_PASS_PRODUCT_TYPES } from "../utils/productTypes.js";

const HOUR = 3600000;
const DAY = 24 * HOUR;
const MONTH_DAYS = 30.4375;
const MONTH_RX = /^(\d{4})-(0[1-9]|1[0-2])$/;
const LIVE = ["active", "trial", "paused"];
const TYPE_LABELS = {
  membership: "Coworking desks", hot_desk: "Hot desk", dedicated_desk: "Dedicated desk", private_office: "Private office",
  virtual_office: "Virtual office", day_pass: "Day pass", day_pass_package: "Day pass package", other: "Other",
};
const label = (type) => TYPE_LABELS[type] || String(type || "other").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const round = (n, d = 2) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);
const rate = (part, whole) => (whole > 0 ? round(part / whole, 4) : null);
const average = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const oid = (v) => new mongoose.Types.ObjectId(String(v));

export function kpiRange(from, to) {
  const f = MONTH_RX.exec(String(from || ""));
  const t = MONTH_RX.exec(String(to || from || ""));
  if (!f || !t) throw new AppError("from and to must be months like 2026-12.", 400, "INVALID_PERIOD");
  const start = hkInstant(+f[1], +f[2], 1);
  const end = hkInstant(+t[1], +t[2] + 1, 1);
  if (end <= start) throw new AppError("from must not be after to.", 400, "INVALID_PERIOD");
  if ((+t[1] - +f[1]) * 12 + (+t[2] - +f[2]) > 35) throw new AppError("At most 36 months per request.", 400, "INVALID_PERIOD");
  return { from: `${f[1]}-${f[2]}`, to: `${t[1]}-${t[2]}`, start, end };
}

async function planTypes(ws) {
  const plans = await MembershipPlan.find({ workspaceId: ws }).select("name type").lean();
  return new Map(plans.map((p) => [String(p._id), p.type || "other"]));
}
const membershipType = (m, plans) => (m.planId && plans.get(String(m.planId))) || m.metadata?.productType || "other";
function groupBy(rows, keyOf) {
  const map = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(r);
  }
  return map;
}

/* ---------- enquiry response ---------- */
const STAFF_ACTIVITY_TYPES = ["call", "email", "whatsapp", "meeting", "email_sent", "whatsapp_sent", "prompt_sent"];
async function enquiryResponse(ws, { start, end }) {
  const range = { $gte: start, $lt: end };
  const [deals, forms, newContacts] = await Promise.all([
    Deal.find({ workspaceId: ws, createdAt: range, contactId: { $ne: null }, "metadata.isTest": { $ne: true } }).select("contactId createdAt").lean(),
    FormSubmission.find({ workspaceId: ws, createdAt: range, contactId: { $ne: null } }).select("contactId createdAt").lean(),
    Contact.find({ workspaceId: ws, createdAt: range }).select("_id").lean(),
  ]);
  const inbound = [];
  if (newContacts.length) {
    const convs = await Conversation.find({ workspaceId: ws, contactId: { $in: newContacts.map((c) => c._id) } }).select("contactId").lean();
    const convContact = new Map(convs.map((c) => [String(c._id), c.contactId]));
    const msgs = await Message.find({ workspaceId: ws, conversationId: { $in: convs.map((c) => c._id) }, direction: "inbound", createdAt: range }).select("conversationId createdAt").lean();
    for (const m of msgs) inbound.push({ contactId: convContact.get(String(m.conversationId)), createdAt: m.createdAt });
  }
  // First enquiry per contact in the range.
  const first = new Map();
  for (const e of [...deals, ...forms, ...inbound]) {
    const k = String(e.contactId);
    if (!first.has(k) || e.createdAt < first.get(k)) first.set(k, e.createdAt);
  }
  const hours = [];
  for (const [contactId, at] of first) {
    const convs = await Conversation.find({ workspaceId: ws, contactId: oid(contactId) }).select("_id").lean();
    const [msg, act] = await Promise.all([
      convs.length
        ? Message.findOne({ workspaceId: ws, conversationId: { $in: convs.map((c) => c._id) }, direction: "outbound", createdAt: { $gt: at }, "metadata.automatic": { $ne: true } }).sort({ createdAt: 1 }).select("createdAt").lean()
        : null,
      Activity.findOne({ workspaceId: ws, contactId: oid(contactId), type: { $in: STAFF_ACTIVITY_TYPES }, createdAt: { $gt: at } }).sort({ createdAt: 1 }).select("createdAt").lean(),
    ]);
    const replies = [msg?.createdAt, act?.createdAt].filter(Boolean).map((d) => new Date(d).getTime());
    if (replies.length) hours.push((Math.min(...replies) - new Date(at).getTime()) / HOUR);
  }
  return {
    medianHours: round(median(hours), 1), averageHours: round(average(hours), 1), count: hours.length, enquiries: first.size,
    withinOneDayRate: rate(hours.filter((h) => h <= 24).length, hours.length),
    definition: "Hours from a contact's first enquiry in the period (new deal, form submission, or first inbound email/WhatsApp from a new contact) to the first reply by staff (email or WhatsApp that wasn't automatic, or a logged call, meeting or message). Business hours are not excluded.",
    approximate: true,
    note: "Enquiries with no staff reply yet are left out of the median and average (count is the number answered; enquiries is the total).",
  };
}

/* ---------- quote turnaround ---------- */
async function quoteTurnaround(ws, { start, end }) {
  const deals = await Deal.find({ workspaceId: ws, createdAt: { $gte: start, $lt: end }, "metadata.isTest": { $ne: true } }).select("createdAt stageId stageChangedAt").lean();
  if (!deals.length) return { medianDays: null, averageDays: null, count: 0, definition: QUOTE_DEF };
  const quoteStages = await PipelineStage.find({ workspaceId: ws, name: /quote/i }).select("_id name").lean();
  const quoteIds = new Set(quoteStages.map((s) => String(s._id)));
  const days = [];
  let unknown = 0;
  for (const d of deals) {
    const act = await Activity.findOne({
      workspaceId: ws, dealId: d._id, type: "deal_updated",
      "metadata.changes": { $elemMatch: { field: "stageId", to: /quote/i } },
    }).sort({ createdAt: 1 }).select("createdAt occurredAt").lean();
    let at = act ? act.occurredAt || act.createdAt : null;
    if (!at && quoteIds.has(String(d.stageId))) {
      if (d.stageChangedAt) at = d.stageChangedAt;
      else { unknown += 1; continue; }
    }
    if (at) days.push(Math.max(0, (new Date(at) - new Date(d.createdAt)) / DAY));
  }
  return {
    medianDays: round(median(days), 1), averageDays: round(average(days), 1), count: days.length, dealsCreated: deals.length,
    definition: QUOTE_DEF,
    ...(unknown ? { note: `${unknown} deal(s) in a quote stage have no stage history, so they're left out.` } : {}),
  };
}
const QUOTE_DEF = "Days from a deal being created to the first time it entered a stage whose name contains \"quote\" (from the deal's stage history). Deals created in the period; deals that never reached a quote stage are left out.";

/* ---------- memberships ---------- */
async function membershipKpis(ws, { start, end }) {
  const plans = await planTypes(ws);
  const all = await Membership.find({ workspaceId: ws, "metadata.isTest": { $ne: true } }).select("contactId planId status startAt endAt renewalAt updatedAt metadata.productType").lean();
  const now = new Date();
  const isLive = (m) => LIVE.includes(m.status) && (!m.endAt || new Date(m.endAt) > now);
  const typeOf = (m) => membershipType(m, plans);

  // Active right now.
  const active = all.filter((m) => ["active", "trial"].includes(m.status) && (!m.endAt || new Date(m.endAt) > now));
  const byType = [...groupBy(active, typeOf)].map(([type, rows]) => ({ type, label: label(type), count: rows.length })).sort((a, b) => b.count - a.count);

  // Lifecycle: memberships that ended in the period; live ones so far.
  const endedAt = (m) => (m.endAt && new Date(m.endAt) <= now ? new Date(m.endAt) : ["cancelled", "expired"].includes(m.status) ? new Date(m.updatedAt) : null);
  const lifecycle = [...groupBy(all.filter((m) => m.startAt), typeOf)].map(([type, rows]) => {
    const ended = rows.filter((m) => {
      const e = endedAt(m);
      return e && e >= start && e < end;
    });
    const lengths = ended.map((m) => (endedAt(m) - new Date(m.startAt)) / DAY / MONTH_DAYS).filter((x) => x >= 0);
    const live = rows.filter(isLive);
    const soFar = live.map((m) => (now - new Date(m.startAt)) / DAY / MONTH_DAYS).filter((x) => x >= 0);
    return {
      type, label: label(type), endedCount: ended.length, averageMonths: round(average(lengths), 1), medianMonths: round(median(lengths), 1),
      activeCount: live.length, averageMonthsActiveSoFar: round(average(soFar), 1),
    };
  });

  // Renewal: end/renewal date in the period and already passed.
  const due = all.filter((m) => {
    const d = m.endAt || m.renewalAt;
    return d && new Date(d) >= start && new Date(d) < end && new Date(d) <= now;
  });
  const byContact = groupBy(all, (m) => String(m.contactId));
  const renewedOf = (m) => {
    const d = new Date(m.endAt || m.renewalAt);
    if (LIVE.includes(m.status) && (!m.endAt || new Date(m.endAt) > d)) return true; // still running past the date
    return (byContact.get(String(m.contactId)) || []).some(
      (o) => String(o._id) !== String(m._id) && o.startAt && Math.abs(new Date(o.startAt) - d) <= 30 * DAY,
    );
  };
  const renewalRate = [...groupBy(due, typeOf)].map(([type, rows]) => {
    const renewed = rows.filter(renewedOf).length;
    return { type, label: label(type), due: rows.length, renewed, rate: rate(renewed, rows.length) };
  });

  // Referral: new memberships in the period whose contact was referred (referral link, 9 Dec F), or whose
  // contact or deal source mentions a referral (referrals recorded by hand before the links).
  const fresh = all.filter((m) => m.startAt && new Date(m.startAt) >= start && new Date(m.startAt) < end);
  const contactIds = [...new Set(fresh.map((m) => String(m.contactId)))].map(oid);
  const [contacts, referralDeals] = await Promise.all([
    Contact.find({ _id: { $in: contactIds } }).select("source referredBy").lean(),
    Deal.find({ workspaceId: ws, contactId: { $in: contactIds }, source: /referr/i }).select("contactId").lean(),
  ]);
  const referred = new Set([
    ...contacts.filter((c) => c.referredBy || /referr/i.test(c.source || "")).map((c) => String(c._id)),
    ...referralDeals.map((d) => String(d.contactId)),
  ]);
  const referralRate = [...groupBy(fresh, typeOf)].map(([type, rows]) => {
    const n = rows.filter((m) => referred.has(String(m.contactId))).length;
    return { type, label: label(type), newMembers: rows.length, referred: n, rate: rate(n, rows.length) };
  });

  return {
    activeMemberships: { total: active.length, byType, definition: "Active and trial memberships right now (end date not passed), by plan type." },
    lifecycle,
    lifecycleDefinition: "Months from start to end for memberships that ended in the period (end date, or the date it was cancelled/expired), and how long the live ones have run so far.",
    lifecycleNote: "A cancelled or expired membership with no end date uses the date its record last changed, so those lengths are approximate.",
    renewalRate,
    renewalDefinition: "Memberships whose end (or renewal) date fell in the period and has passed. Renewed: still running past that date, or the same contact started another membership within 30 days of it.",
    renewalNote: "Approximate: the CRM doesn't keep the history of end dates, so an extension is recognised only because the membership is still running.",
    referralRate,
    referralDefinition: "Memberships that started in the period whose contact came through a referral link (referredBy), or whose source, or one of whose deals' source, mentions a referral.",
  };
}

/* ---------- conversion ---------- */
const MEMBERSHIP_PIPELINES = { membership: "membership", "private-office": "private_office", "virtual-office": "virtual_office" };
async function conversion(ws, { start, end }) {
  const pipelines = await Pipeline.find({ workspaceId: ws, key: { $in: Object.keys(MEMBERSHIP_PIPELINES) } }).select("key").lean();
  const keyOf = new Map(pipelines.map((p) => [String(p._id), p.key]));
  const deals = await Deal.find({ workspaceId: ws, pipelineId: { $in: pipelines.map((p) => p._id) }, createdAt: { $gte: start, $lt: end }, "metadata.isTest": { $ne: true } })
    .select("pipelineId productType status").lean();
  const typeOf = (d) => (d.productType && d.productType !== "other" ? d.productType : MEMBERSHIP_PIPELINES[keyOf.get(String(d.pipelineId))] || "other");
  return [...groupBy(deals, typeOf)].map(([type, rows]) => {
    const won = rows.filter((d) => d.status === "won").length;
    const lost = rows.filter((d) => d.status === "lost").length;
    return { type, label: label(type), deals: rows.length, won, lost, open: rows.length - won - lost, rate: rate(won, won + lost) };
  });
}

/* ---------- revenue by company ---------- */
async function revenueByCompany(ws, { start, end }) {
  const range = { $gte: start, $lt: end };
  const [invoices, bookings] = await Promise.all([
    Invoice.find({ workspaceId: ws, status: "paid", paidAt: range, companyId: { $ne: null }, "metadata.isTest": { $ne: true } }).select("companyId total").lean(),
    Booking.find({ workspaceId: ws, externalRef: { $type: "string" }, "metadata.wp.status": { $in: ["paid", "cancelled"] }, "metadata.wp.payment.mode": "live", "metadata.wp.payment.method": { $ne: "credits" }, "metadata.wp.payment.paidAt": { $ne: null } })
      .select("companyId contactId metadata.wp.payment").lean(),
  ]);
  const totals = new Map();
  const add = (companyId, amount, invoice) => {
    const k = String(companyId);
    const t = totals.get(k) || { revenue: 0, invoices: 0, bookings: 0 };
    t.revenue += amount;
    if (invoice) t.invoices += 1;
    else t.bookings += 1;
    totals.set(k, t);
  };
  for (const i of invoices) add(i.companyId, Number(i.total) || 0, true);
  const paidBookings = bookings.filter((b) => {
    const at = new Date(b.metadata.wp.payment.paidAt);
    const refunded = b.metadata.wp.payment.refund;
    return at >= start && at < end && !refunded;
  });
  const contactCompany = new Map(
    (await Contact.find({ _id: { $in: paidBookings.filter((b) => !b.companyId && b.contactId).map((b) => b.contactId) }, companyId: { $ne: null } }).select("companyId").lean())
      .map((c) => [String(c._id), c.companyId]),
  );
  for (const b of paidBookings) {
    const companyId = b.companyId || contactCompany.get(String(b.contactId));
    if (companyId) add(companyId, Number(b.metadata.wp.payment.amount) || 0, false);
  }
  const names = new Map((await Company.find({ _id: { $in: [...totals.keys()].map(oid) } }).select("name").lean()).map((c) => [String(c._id), c.name]));
  return [...totals]
    .map(([companyId, t]) => ({ companyId, name: names.get(companyId) || "(deleted company)", revenue: round(t.revenue), invoices: t.invoices, roomBookings: t.bookings }))
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 50);
}

/* ---------- repeat bookings ---------- */
async function repeatBooking(ws, { start, end }) {
  const range = { $gte: start, $lt: end };
  const [rooms, tickets, dayPassDeals, dayPassEntries] = await Promise.all([
    Booking.find({ workspaceId: ws, externalRef: { $type: "string" }, contactId: { $ne: null }, startAt: range, "metadata.wp.status": "paid", "metadata.wp.payment.mode": { $ne: "test" } })
      .select("contactId metadata.wp.roomKey").lean(),
    EventRegistration.find({ workspaceId: ws, contactId: { $ne: null }, registeredAt: range, status: { $nin: ["cancelled", "refunded"] } }).select("contactId").lean(),
    Deal.find({ workspaceId: ws, status: "won", productType: { $in: DAY_PASS_PRODUCT_TYPES }, closedAt: range, "metadata.isTest": { $ne: true } }).select("contactId productType").lean(),
    DayPassEntry.find({ workspaceId: ws, type: "purchase", at: range }).select("contactId days").lean(),
  ]);
  const products = {
    meeting_room: rooms.filter((b) => b.metadata?.wp?.roomKey !== "library"),
    library: rooms.filter((b) => b.metadata?.wp?.roomKey === "library"),
    event_ticket: tickets,
    day_pass: [...dayPassDeals.filter((d) => SINGLE_PASS_PRODUCT_TYPES.includes(d.productType)), ...dayPassEntries.filter((e) => e.days < 10)],
    day_pass_package: [...dayPassDeals.filter((d) => d.productType === "day_pass_package"), ...dayPassEntries.filter((e) => e.days >= 10)],
  };
  const labels = { meeting_room: "Meeting rooms", library: "The Library", event_ticket: "Event tickets", day_pass: "Day pass (single)", day_pass_package: "Day pass package" };
  return Object.entries(products).map(([product, rows]) => {
    const counts = new Map();
    for (const r of rows) if (r.contactId) counts.set(String(r.contactId), (counts.get(String(r.contactId)) || 0) + 1);
    const repeat = [...counts.values()].filter((n) => n >= 2).length;
    return { product, label: labels[product], customers: counts.size, repeatCustomers: repeat, rate: rate(repeat, counts.size) };
  });
}

export async function kpiReport(workspaceId, { from, to } = {}) {
  const range = kpiRange(from, to);
  const ws = oid(workspaceId);
  const [enquiry, quote, members, conv, revenue, repeat] = await Promise.all([
    enquiryResponse(ws, range), quoteTurnaround(ws, range), membershipKpis(ws, range), conversion(ws, range), revenueByCompany(ws, range), repeatBooking(ws, range),
  ]);
  return {
    from: range.from, to: range.to, timezone: "Asia/Hong_Kong", currency: "HKD",
    enquiryResponse: enquiry,
    quoteTurnaround: quote,
    activeMemberships: members.activeMemberships,
    lifecycle: members.lifecycle,
    renewalRate: members.renewalRate,
    referralRate: members.referralRate,
    conversion: conv,
    revenueByCompany: revenue,
    repeatBooking: repeat,
    definitions: {
      lifecycle: members.lifecycleDefinition,
      renewalRate: members.renewalDefinition,
      referralRate: members.referralDefinition,
      conversion: "Deals created in the period in the Membership, Private office and Virtual office pipelines, by product type: won ÷ (won + lost). Open deals are listed but not in the rate.",
      revenueByCompany: "Top 50 companies: paid invoices (by paid date) plus paid live room bookings by the company's contacts (by payment date, refunded ones left out).",
      repeatBooking: "Customers with at least one purchase of the product in the period; repeat customers made two or more. Meeting rooms by booking date; event tickets by registration date; day passes by purchase date.",
    },
    notes: {
      lifecycle: members.lifecycleNote,
      renewalRate: members.renewalNote,
      enquiryResponse: enquiry.note,
    },
  };
}
