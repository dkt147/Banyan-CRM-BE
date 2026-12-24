/*
 * Suggested messages ("prompts", client meeting 8 Dec, A).
 *
 * The client's rule: nothing is sent to customers automatically. Rules below create *suggestions*;
 * staff review them each day and edit, send or ignore them. Transactional confirmations are not here.
 *
 *  - Drafts come from the rule's template (rule.templateId), else the newest active template in the
 *    kind's category, else a short built-in draft. {{variables}} are filled at creation.
 *  - The channel is the contact's preferredChannel, else email when they have one, else WhatsApp.
 *  - dedupeKey (unique per workspace) makes every rule idempotent: the daily job is safe to run hourly,
 *    and an ignored suggestion is never created again.
 *  - Rule settings live on Workspace.settings.prompts[kind]; expiry on Workspace.settings.promptExpiryDays.
 *  - All dates are Hong Kong dates ("YYYY-MM-DD").
 */
import mongoose from "mongoose";
import { Activity } from "../models/Activity.js";
import { Booking } from "../models/Booking.js";
import { CalendarEvent } from "../models/CalendarEvent.js";
import { Contact } from "../models/Contact.js";
import { Deal } from "../models/Deal.js";
import { Conversation } from "../models/Conversation.js";
import { DayPassEntry } from "../models/DayPassEntry.js";
import { Membership } from "../models/Membership.js";
import { MembershipPlan } from "../models/MembershipPlan.js";
import { Message } from "../models/Message.js";
import { Prompt } from "../models/Prompt.js";
import { Template } from "../models/Template.js";
import { Workspace } from "../models/Workspace.js";
import { AppError } from "../utils/AppError.js";
import { hkParts, hkToday } from "../utils/hkTime.js";
import { htmlToText, looksLikeHtml } from "../utils/mail.js";
import { companyCredits, contactCredits } from "./credits.service.js";
import { sendCustomerEmail } from "./mail.service.js";
import { invoicePdf } from "./invoicePdf.service.js";
import { renderString, templateValues } from "./template.service.js";
import { conversationForContact, parseSendBody, sendViaMeta, templateText, whatsappConfigured } from "./whatsapp.service.js";

const DAY = 86400000;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const DEFAULT_EXPIRY_DAYS = 14;
const LIVE = ["active", "trial", "paused"];
const SIGN = "\n\nBest wishes,\nThe Banyan team";

/* ---------- dates (HK calendar days as "YYYY-MM-DD") ---------- */
const ymdUtc = (d) => d.toISOString().slice(0, 10);
const toUtcDay = (ymd) => new Date(`${ymd}T00:00:00Z`);
export const addDays = (ymd, n) => ymdUtc(new Date(toUtcDay(ymd).getTime() + n * DAY));
const daysBetween = (fromYmd, toYmd) => Math.round((toUtcDay(toYmd) - toUtcDay(fromYmd)) / DAY);
const hkYmd = (instant) => hkToday(new Date(instant));
const prettyDate = (ymd) => toUtcDay(ymd).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
const monthLabel = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const name = (c) => [c?.firstName, c?.lastName].filter(Boolean).join(" ").trim();
function safeRegex(pattern, fallback) {
  try {
    return new RegExp(String(pattern ?? fallback), "i");
  } catch {
    return new RegExp(fallback, "i");
  }
}

/* ---------- rules ---------- */
/*
 * kind -> { label, description, category (template category), auto (created by the daily job),
 *           settings (defaults), builtin: { subject, body } }
 */
export const PROMPT_RULES = {
  vo_mail: {
    label: "Mail received", description: "Manual only (contact page button).", category: "vo_mail", auto: false, settings: {},
    builtin: { subject: "You have mail at Banyan", body: "Hi {{firstName}},\n\nA letter has arrived for you at Banyan Workspace. Let us know if you'd like us to scan it, forward it or keep it for collection." },
  },
  vo_parcel: {
    label: "Parcel received", description: "Manual only.", category: "vo_parcel", auto: false, settings: {},
    builtin: { subject: "A parcel has arrived for you", body: "Hi {{firstName}},\n\nA parcel has arrived for you at Banyan Workspace. It's at the front desk whenever you'd like to collect it." },
  },
  vo_presence_balance: {
    label: "Monthly meeting room balance (VO Presence)",
    description: "On the given day of the month, for each active Virtual Office membership whose plan matches planMatch: the meeting room hours left this month.",
    category: "vo_balance", auto: true, settings: { dayOfMonth: 15, planMatch: "presence" },
    builtin: { subject: "Your meeting room hours for {{month}}", body: "Hi {{firstName}},\n\nA quick note: you have {{hoursLeft}} of your {{hoursTotal}} meeting room hours left for {{month}}. Just reply if you'd like us to book a room for you." },
  },
  renewal: {
    label: "Renewal reminder",
    description: "daysBefore days before the end (or renewal) date of an active or trial membership, any plan.",
    category: "renewal_reminder", auto: true, settings: { daysBefore: 45 },
    builtin: { subject: "Your {{planName}} renews on {{endDate}}", body: "Hi {{firstName}},\n\nYour {{planName}} is due to end on {{endDate}} ({{daysLeft}} days from now). We'd love to keep you with us. Reply to this message and we'll sort out the renewal." },
  },
  daypass_upgrade: {
    label: "Suggest the 10-day pack",
    description: "At least count day pass purchases or visits in the last days days, and no 10-day pack bought in that time.",
    category: "daypass_upgrade", auto: true, settings: { count: 4, days: 14 },
    builtin: { subject: "Save with a 10-day pass pack", body: "Hi {{firstName}},\n\nGreat to see you so often at Banyan! You've used {{visits}} day passes recently. Our 10-day pack works out cheaper per day. Reply and we'll set it up for you." },
  },
  membership_offer: {
    label: "Offer a membership",
    description: "At least visits day pass visits in a calendar month, and no live membership.",
    category: "membership_offer", auto: true, settings: { visits: 4 },
    builtin: { subject: "A desk of your own at Banyan?", body: "Hi {{firstName}},\n\nYou've been in {{visits}} times this month. A membership could save you money and give you more: meeting room hours, mail handling and 24/7 access. Happy to show you the options." },
  },
  desk_upgrade: {
    label: "Suggest an upgrade (part-time → full-time)",
    description: "An active membership on a plan matching fromMatch that started at least months months ago.",
    category: "desk_upgrade", auto: true, settings: { fromMatch: "part[- ]?time", months: 4 },
    builtin: { subject: "Thinking about full-time?", body: "Hi {{firstName}},\n\nYou've been with us on {{planName}} for a few months now. If you're here most days, the full-time plan could suit you better, with unlimited 24/7 access. Want us to walk you through it?" },
  },
  inactive_30: {
    label: "No visit for 30 days",
    description: "A day pass customer whose last visit or purchase was days days ago (up to a week later if the job missed days), with no live membership.",
    category: "win_back", auto: true, settings: { days: 30 },
    builtin: { subject: "We miss you at Banyan", body: "Hi {{firstName}},\n\nIt's been a while since your last visit on {{lastVisit}}. Your desk is waiting whenever you'd like to come back. We'd love to see you." },
  },
  room_returning: {
    label: "Returning-customer discount",
    description: "The day after a contact's first paid meeting room booking (not the Library, not credits, not cancelled, not Stripe test mode).",
    category: "room_returning", auto: true, settings: {},
    builtin: { subject: "Thanks for booking with Banyan", body: "Hi {{firstName}},\n\nThank you for booking the {{roomName}} with us. As a thank-you, here's a returning-customer discount for your next booking. Just reply and we'll apply it." },
  },
  room_review: {
    label: "Ask for a review",
    description: "The day after a paid or credits room booking ended, at most once per contact every days days.",
    category: "review_request", auto: true, settings: { days: 60 },
    builtin: { subject: "How was your meeting at Banyan?", body: "Hi {{firstName}},\n\nWe hope your meeting in the {{roomName}} went well. If you have a minute, a short review would mean a lot to our small team." },
  },
  tour_day_pass: {
    label: "Free day pass after a tour",
    description: "The day after a tour (calendar event type tour, not cancelled).",
    category: "tour_day_pass", auto: true, settings: {},
    builtin: { subject: "A free day pass, on us", body: "Hi {{firstName}},\n\nThanks for visiting Banyan Workspace. We'd love you to try a day with us: here's a free day pass. Reply to choose your day." },
  },
  tour_followup: {
    label: "Tour follow-up",
    description: "The day after a tour (a separate suggestion from the day pass, so it can be tailored).",
    category: "tour_followup", auto: true, settings: {},
    builtin: { subject: "Great to meet you at Banyan", body: "Hi {{firstName}},\n\nThank you for coming to see the space. Do you have any questions, or would you like a proposal? We're happy to help." },
  },
  tour_no_reply: {
    label: "Follow-up: no reply after 4 days",
    description: "days days after a tour follow-up was sent, when no email or WhatsApp has come in from the contact since.",
    category: "tour_followup", auto: true, settings: { days: 4 },
    builtin: { subject: "Just checking in", body: "Hi {{firstName}},\n\nJust checking in after your visit to Banyan. If now isn't the right time, no problem at all. We're here whenever you're ready." },
  },
  membership_ended: {
    label: "Alumni offer (left Banyan)",
    description: "The day after a desk or private office membership ended (cancelled, expired or end date passed), when the contact has no other live membership.",
    category: "alumni_offer", auto: true, settings: {},
    builtin: { subject: "Stay part of Banyan", body: "Hi {{firstName}},\n\nThank you for being part of Banyan. You're always welcome back: our alumni pass, a Virtual Office to keep your Hong Kong address, or simply staying in our network. Let us know what suits you." },
  },
  waitlist_match: {
    label: "Space available (waitlist)", description: "Created from the waitlist (POST /waitlist/notify).", category: "waitlist_available", auto: false, settings: {},
    builtin: { subject: "Space available at Banyan", body: "Hi {{firstName}},\n\nGood news: a {{product}} for {{seats}} has become available at Banyan Workspace. Would you like to come and see it?" },
  },
  // 9 Dec, G: manual kinds created from Tours and VO applications.
  tour_confirmation: {
    label: "Tour confirmation", description: "Created when a tour request is confirmed (Tours page).", category: "follow_up", auto: false, settings: {},
    builtin: { subject: "Your tour of Banyan Workspace: {{tourDate}}", body: "Hi {{firstName}},\n\nThank you for your interest in Banyan Workspace. Your tour is confirmed for {{tourDate}} at {{tourTime}} (Hong Kong time).\n\nJust reply to this message if you need to change the time. We look forward to showing you around." },
  },
  vo_welcome: {
    label: "Virtual Office welcome", description: "Created when a Virtual Office application is approved.", category: "virtual_office", auto: false, settings: {},
    builtin: { subject: "Welcome to Banyan Workspace", body: "Hi {{firstName}},\n\nWelcome to Banyan! Your Virtual Office ({{planName}}) for {{companyName}} starts on {{startDate}}, and from then you can use Banyan Workspace as your registered business address.\n\nMail handling: {{mailHandling}}. Letters and parcels can be collected from the front desk during opening hours; please bring photo ID.\n\nJust reply if you have any questions." },
  },
  vo_documents_needed: {
    label: "Virtual Office: documents needed", description: "Created when staff ask a Virtual Office applicant for more information.", category: "virtual_office", auto: false, settings: {},
    builtin: { subject: "Your Virtual Office application", body: "Hi {{firstName}},\n\nThank you for your Virtual Office application. To finish it we still need a few more details." },
  },
  // 16 Dec (b): staff-written message, desk payment receipt, feedback after a first day pass visit.
  general_message: {
    label: "Write your own message", description: "Manual only (deal and contact pages: Send a message).", category: "general_message", auto: false, settings: {},
    builtin: { subject: "", body: "Hi {{firstName}},\n\n\n\nBest regards,\n{{senderName}}\nBanyan Workspace", noSign: true, whatsapp: "Hi {{firstName}}, " },
  },
  payment_receipt: {
    label: "Payment receipt", description: "Manual only, offered after Record payment on a deal.", category: "payment_receipt", auto: false, settings: {},
    builtin: {
      subject: "Your receipt from Banyan Workspace",
      body: "Hi {{firstName}},\n\nThank you for your payment. Here are the details for your records:\n\n{{description}}: HK${{amount}} paid by {{method}} on {{paidAt}}{{invoiceLine}}",
      whatsapp: "Hi {{firstName}}, thank you for your payment. {{description}}: HK${{amount}} paid by {{method}} on {{paidAt}}{{invoiceShort}}. The Banyan team",
    },
  },
  daypass_feedback: {
    label: "How was your visit?",
    description: "The day after a contact's first ever day pass visit (a half day, a full day, or the first use of a package). Once per contact.",
    category: "daypass_feedback", auto: true, settings: {},
    builtin: {
      subject: "How was your day at Banyan?",
      body: "Hi {{firstName}},\n\nThank you for spending the day with us at Banyan Workspace. How did it go? We'd love to hear if there's anything we could do better.\n\nIf you'd like to come back regularly, our 10-day package works out cheaper per day. Just reply and we'll set it up for you.",
      whatsapp: "Hi {{firstName}}, thanks for visiting Banyan Workspace! How was your day? Let us know if there's anything we could do better. If you'd like to come back, our 10-day package works out cheaper per day.",
    },
  },
  promotion: {
    label: "Promotion", description: "Created in bulk (POST /prompts/bulk).", category: "promotion", auto: false, settings: {},
    builtin: { subject: "News from Banyan Workspace", body: "Hi {{firstName}},\n\nWe have an offer we think you'll like. Reply to this message to find out more." },
  },
};
export const PROMPT_KINDS = Object.keys(PROMPT_RULES);

async function workspaceSettings(workspaceId) {
  return (await Workspace.findById(workspaceId).select("settings").lean())?.settings || {};
}
function ruleConfig(settings, kind) {
  const rule = PROMPT_RULES[kind];
  const saved = settings?.prompts?.[kind] || {};
  return {
    enabled: saved.enabled ?? true,
    templateId: saved.templateId || null,
    whatsappTemplateName: saved.whatsappTemplateName || null,
    settings: { ...rule.settings, ...(saved.settings || {}) },
    lastRunAt: saved.lastRunAt || null,
    lastCreated: saved.lastCreated ?? null,
  };
}
export const expiryDays = (settings) => {
  const n = Number(settings?.promptExpiryDays);
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : DEFAULT_EXPIRY_DAYS;
};

/* ---------- drafts ---------- */
export function channelFor(contact) {
  if (contact?.preferredChannel === "email" || contact?.preferredChannel === "whatsapp") return contact.preferredChannel;
  if (contact?.email) return "email";
  if (contact?.whatsapp || contact?.phone) return "whatsapp";
  return "email";
}

async function chooseTemplate(workspaceId, kind, config, templateId = null) {
  const id = templateId || config.templateId;
  if (id && mongoose.isValidObjectId(id)) {
    const t = await Template.findOne({ _id: id, workspaceId, isActive: { $ne: false } }).lean();
    if (t) return t;
  }
  // Several kinds can share a category (9 Dec: vo_welcome, vo_documents_needed): prefer the template
  // named after the rule, then the newest in the category.
  const inCategory = await Template.find({ workspaceId, category: PROMPT_RULES[kind].category, isActive: { $ne: false } }).sort({ updatedAt: -1 }).lean();
  const label = PROMPT_RULES[kind].label.toLowerCase();
  return inCategory.find((t) => String(t.name || "").trim().toLowerCase() === label) || inCategory[0] || null;
}

/** { subject, body, whatsapp } for a contact, with {{variables}} filled. */
export async function buildDraft(workspaceId, kind, contact, extras = {}, config = null, { templateId = null, whatsappTemplateName = null } = {}) {
  const cfg = config || ruleConfig(await workspaceSettings(workspaceId), kind);
  const template = await chooseTemplate(workspaceId, kind, cfg, templateId);
  const values = { ...templateValues({ contact }), firstName: contact?.firstName || "there", ...Object.fromEntries(Object.entries(extras).map(([k, v]) => [k, String(v ?? "")])) };
  const builtin = PROMPT_RULES[kind].builtin;
  const source = template || { subject: builtin.subject, body: builtin.body + (builtin.noSign ? "" : SIGN) };
  const isHtml = looksLikeHtml(source.body);
  const subject = renderString(source.subject, values).replace(/[\r\n]+/g, " ").slice(0, 998);
  const body = renderString(source.body, values, { html: isHtml }).slice(0, 20000);
  const waName = whatsappTemplateName || cfg.whatsappTemplateName;
  const whatsapp = waName
    ? { templateName: waName, language: "en", params: [values.firstName], text: null }
    : { templateName: null, language: null, params: undefined, text: (!template && builtin.whatsapp ? renderString(builtin.whatsapp, values) : isHtml ? htmlToText(body) : body).slice(0, 4096) };
  return { subject, body, whatsapp };
}

/**
 * Creates one prompt unless its dedupeKey exists. Returns the prompt, or null when skipped.
 * input: { kind, contact (lean, with companyId), title, dedupeKey, dueDate?, data?, extras?, refs?, source?, createdBy?, channel?, subject?, body?, whatsapp? }
 */
export async function createPrompt(workspaceId, input, config = null) {
  if (await Prompt.exists({ workspaceId, dedupeKey: input.dedupeKey })) return null;
  const draft = await buildDraft(workspaceId, input.kind, input.contact, input.extras || {}, config, input);
  try {
    return await Prompt.create({
      workspaceId,
      contactId: input.contact._id,
      companyId: input.refs?.companyId ?? (input.contact.companyId?._id || input.contact.companyId || null),
      membershipId: input.refs?.membershipId || null,
      bookingId: input.refs?.bookingId || null,
      dealId: input.refs?.dealId || null,
      calendarEventId: input.refs?.calendarEventId || null,
      kind: input.kind,
      title: String(input.title || PROMPT_RULES[input.kind].label).slice(0, 160),
      dueDate: input.dueDate || hkToday(),
      channel: input.channel || channelFor(input.contact),
      subject: input.subject ?? draft.subject,
      body: input.body ?? draft.body,
      whatsapp: input.whatsapp ? { ...draft.whatsapp, ...input.whatsapp } : draft.whatsapp,
      dedupeKey: input.dedupeKey,
      data: input.data || {},
      createdBy: input.createdBy || null,
      source: input.source || "rule",
    });
  } catch (error) {
    if (error?.code === 11000) return null; // created meanwhile
    throw error;
  }
}

/* ---------- rule evaluation: each returns candidates ---------- */
const CONTACT_FIELDS = "firstName lastName email phone whatsapp preferredChannel companyId isArchived";
async function contactsById(workspaceId, ids) {
  const list = await Contact.find({ workspaceId, _id: { $in: [...new Set(ids.map(String))].map(oid) }, isArchived: { $ne: true } })
    .select(CONTACT_FIELDS).populate("companyId", "name").lean();
  return new Map(list.map((c) => [String(c._id), c]));
}
async function liveMembershipContactIds(workspaceId, contactIds, exceptId = null) {
  const rows = await Membership.find({ workspaceId, contactId: { $in: contactIds.map(oid) }, status: { $in: LIVE }, ...(exceptId ? { _id: { $ne: exceptId } } : {}) })
    .select("contactId endAt").lean();
  const now = new Date();
  return new Set(rows.filter((m) => !m.endAt || new Date(m.endAt) > now).map((m) => String(m.contactId)));
}
async function plansById(workspaceId) {
  const plans = await MembershipPlan.find({ workspaceId }).select("name type").lean();
  return new Map(plans.map((p) => [String(p._id), p]));
}
const isVirtualOffice = (plan) => plan?.type === "virtual_office" || /virtual\s*office/i.test(plan?.name || "");

const EVALUATORS = {
  async vo_presence_balance(ws, { today, cfg }) {
    const day = Number(cfg.settings.dayOfMonth) || 15;
    if (Number(today.slice(8, 10)) < day) return [];
    const month = today.slice(0, 7);
    const match = safeRegex(cfg.settings.planMatch, "presence");
    const plans = await plansById(ws);
    const memberships = await Membership.find({ workspaceId: ws, status: "active", planId: { $ne: null } }).select("contactId companyId planId").lean();
    const out = [];
    for (const m of memberships) {
      const plan = plans.get(String(m.planId));
      if (!plan || !isVirtualOffice(plan) || !match.test(plan.name)) continue;
      const credits = m.companyId
        ? await companyCredits(ws, m.companyId, month).catch(() => null)
        : await contactCredits(ws, m.contactId, month).catch(() => null);
      if (!credits) continue;
      const total = Math.round((credits.allowance + credits.adjustments) * 100) / 100;
      out.push({
        contactId: m.contactId, refs: { membershipId: m._id, companyId: m.companyId || null },
        title: `${credits.remaining} of ${total} meeting room hours left for ${monthLabel(month)}`,
        dedupeKey: `vo_balance:${m._id}:${month}`,
        extras: { hoursLeft: credits.remaining, hoursTotal: total, month: monthLabel(month), planName: plan.name },
        data: { hoursLeft: credits.remaining, hoursTotal: total, month, holder: credits.holder },
      });
    }
    return out;
  },

  async renewal(ws, { today, cfg }) {
    const daysBefore = Number(cfg.settings.daysBefore) || 45;
    const plans = await plansById(ws);
    const rows = await Membership.find({ workspaceId: ws, status: { $in: ["active", "trial"] }, $or: [{ endAt: { $ne: null } }, { renewalAt: { $ne: null } }] })
      .select("contactId companyId planId endAt renewalAt memberCode").lean();
    const out = [];
    for (const m of rows) {
      const end = hkYmd(m.endAt || m.renewalAt);
      const daysLeft = daysBetween(today, end);
      // daysBefore days out; up to 6 days later if the job missed days.
      if (daysLeft > daysBefore || daysLeft < daysBefore - 6) continue;
      const planName = plans.get(String(m.planId))?.name || "membership";
      out.push({
        contactId: m.contactId, refs: { membershipId: m._id, companyId: m.companyId || null },
        title: `${planName} ends on ${prettyDate(end)} (${daysLeft} days)`,
        dedupeKey: `renewal:${m._id}:${end}`,
        extras: { endDate: prettyDate(end), daysLeft, planName },
        data: { endDate: end, daysLeft, planName },
      });
    }
    return out;
  },

  async daypass_upgrade(ws, { today, cfg }) {
    const count = Number(cfg.settings.count) || 4;
    const days = Number(cfg.settings.days) || 14;
    const since = new Date(toUtcDay(addDays(today, -days)).getTime() - 8 * 3600000); // HK midnight
    const rows = await DayPassEntry.find({ workspaceId: ws, at: { $gte: since }, type: { $in: ["purchase", "redeem"] } }).select("contactId type days").lean();
    const by = new Map();
    for (const r of rows) {
      const k = String(r.contactId);
      const e = by.get(k) || { visits: 0, pack: false };
      if (r.type === "redeem" || (r.type === "purchase" && r.days === 1)) e.visits += 1;
      if (r.type === "purchase" && r.days >= 10) e.pack = true;
      by.set(k, e);
    }
    const month = today.slice(0, 7);
    return [...by].filter(([, e]) => e.visits >= count && !e.pack).map(([contactId, e]) => ({
      contactId, title: `${e.visits} day passes in ${days} days: suggest the 10-day pack`,
      dedupeKey: `dp_upgrade:${contactId}:${month}`, extras: { visits: e.visits, days }, data: { visits: e.visits, days },
    }));
  },

  async membership_offer(ws, { today, cfg }) {
    const visits = Number(cfg.settings.visits) || 4;
    const month = today.slice(0, 7);
    const rows = await DayPassEntry.find({ workspaceId: ws, type: "redeem", date: { $regex: `^${month}-` } }).select("contactId").lean();
    const counts = new Map();
    for (const r of rows) counts.set(String(r.contactId), (counts.get(String(r.contactId)) || 0) + 1);
    const candidates = [...counts].filter(([, n]) => n >= visits);
    const members = await liveMembershipContactIds(ws, candidates.map(([id]) => id));
    return candidates.filter(([id]) => !members.has(id)).map(([contactId, n]) => ({
      contactId, title: `${n} day pass visits in ${monthLabel(month)}, no membership: offer one`,
      dedupeKey: `mem_offer:${contactId}:${month}`, extras: { visits: n, month: monthLabel(month) }, data: { visits: n, month },
    }));
  },

  async desk_upgrade(ws, { today, cfg }) {
    const match = safeRegex(cfg.settings.fromMatch, "part[- ]?time");
    const months = Number(cfg.settings.months) || 4;
    const { year, month, day } = hkParts(toUtcDay(today));
    const cutoff = new Date(Date.UTC(year, month - 1 - months, day));
    const plans = await plansById(ws);
    const rows = await Membership.find({ workspaceId: ws, status: "active", planId: { $ne: null }, startAt: { $ne: null } }).select("contactId companyId planId startAt").lean();
    return rows
      .filter((m) => match.test(plans.get(String(m.planId))?.name || "") && toUtcDay(hkYmd(m.startAt)) <= cutoff)
      .map((m) => {
        const planName = plans.get(String(m.planId)).name;
        return {
          contactId: m.contactId, refs: { membershipId: m._id, companyId: m.companyId || null },
          title: `On ${planName} since ${prettyDate(hkYmd(m.startAt))}: suggest full-time`,
          dedupeKey: `desk_upgrade:${m._id}`, extras: { planName }, data: { planName, startedAt: hkYmd(m.startAt) },
        };
      });
  },

  // 16 Dec (b): the day after a contact's first ever day pass visit; once per contact (dedupe by contact).
  // A visit: a package day used (redeem), a single or half day pass bought (entry of 1 day or less), or a
  // won day pass / half day pass deal. Up to 7 days late if the job missed days.
  async daypass_feedback(ws, { today }) {
    const fromYmd = addDays(today, -7);
    const toYmd = addDays(today, -1);
    const from = new Date(toUtcDay(fromYmd).getTime() - 8 * 3600000);
    const to = new Date(toUtcDay(today).getTime() - 8 * 3600000);
    const visitDeal = { workspaceId: ws, status: "won", productType: { $in: ["day_pass", "half_day_pass"] }, "metadata.isTest": { $ne: true } };
    const [redeems, buys, deals] = await Promise.all([
      DayPassEntry.find({ workspaceId: ws, type: "redeem", $or: [{ date: { $gte: fromYmd, $lte: toYmd } }, { date: null, at: { $gte: from, $lt: to } }] }).select("contactId").lean(),
      DayPassEntry.find({ workspaceId: ws, type: "purchase", days: { $lte: 1 }, at: { $gte: from, $lt: to } }).select("contactId").lean(),
      Deal.find({ ...visitDeal, contactId: { $ne: null }, closedAt: { $gte: from, $lt: to } }).select("contactId").lean(),
    ]);
    const ids = [...new Set([...redeems, ...buys, ...deals].map((r) => String(r.contactId)))];
    if (!ids.length) return [];
    const done = new Set((await Prompt.find({ workspaceId: ws, kind: "daypass_feedback", contactId: { $in: ids.map(oid) } }).select("contactId").lean()).map((p) => String(p.contactId)));
    const out = [];
    for (const id of ids.filter((x) => !done.has(x))) {
      const contactId = oid(id);
      const [r, b, d] = await Promise.all([
        DayPassEntry.find({ workspaceId: ws, contactId, type: "redeem" }).select("date at").lean(),
        DayPassEntry.find({ workspaceId: ws, contactId, type: "purchase", days: { $lte: 1 } }).select("at").lean(),
        Deal.find({ ...visitDeal, contactId, closedAt: { $ne: null } }).select("closedAt").lean(),
      ]);
      const dates = [...r.map((e) => e.date || hkYmd(e.at)), ...b.map((e) => hkYmd(e.at)), ...d.map((e) => hkYmd(e.closedAt))].sort();
      const first = dates[0];
      if (!first || first < fromYmd || first > toYmd) continue;
      out.push({
        contactId, title: `First day pass visit on ${prettyDate(first)}: ask how it went`,
        dedupeKey: `dp_feedback:${id}`, extras: { visitDate: prettyDate(first) }, data: { visitDate: first },
      });
    }
    return out;
  },

  async inactive_30(ws, { today, cfg }) {
    const days = Number(cfg.settings.days) || 30;
    const rows = await DayPassEntry.aggregate([
      { $match: { workspaceId: oid(ws), type: { $in: ["purchase", "redeem"] } } },
      { $project: { contactId: 1, day: { $ifNull: ["$date", { $dateToString: { date: "$at", format: "%Y-%m-%d", timezone: "+08:00" } }] } } },
      { $group: { _id: "$contactId", last: { $max: "$day" } } },
    ]);
    const due = rows.filter((r) => {
      const since = daysBetween(r.last, today);
      return since >= days && since <= days + 7;
    });
    const members = await liveMembershipContactIds(ws, due.map((r) => r._id));
    return due.filter((r) => !members.has(String(r._id))).map((r) => ({
      contactId: r._id, title: `No visit since ${prettyDate(r.last)} (${daysBetween(r.last, today)} days)`,
      dedupeKey: `inactive:${r._id}:${r.last}`, extras: { lastVisit: prettyDate(r.last) }, data: { lastVisit: r.last },
    }));
  },

  async room_returning(ws, { today }) {
    const from = new Date(toUtcDay(addDays(today, -7)).getTime() - 8 * 3600000);
    const to = new Date(toUtcDay(today).getTime() - 8 * 3600000);
    const paidCard = { "metadata.wp.status": "paid", "metadata.wp.payment.method": { $ne: "credits" }, "metadata.wp.payment.mode": { $ne: "test" }, "metadata.wp.roomKey": { $ne: "library" } };
    const recent = await Booking.find({ workspaceId: ws, externalRef: { $type: "string" }, contactId: { $ne: null }, endAt: { $gte: from, $lt: to }, ...paidCard })
      .select("contactId startAt endAt metadata.wp.roomName").lean();
    const out = [];
    for (const b of recent) {
      const earlier = await Booking.exists({ workspaceId: ws, externalRef: { $type: "string" }, contactId: b.contactId, _id: { $ne: b._id }, startAt: { $lt: b.startAt }, "metadata.wp.status": "paid", "metadata.wp.payment.method": { $ne: "credits" } });
      if (earlier) continue;
      out.push({
        contactId: b.contactId, refs: { bookingId: b._id },
        title: `First paid room booking (${b.metadata?.wp?.roomName || "meeting room"}, ${prettyDate(hkYmd(b.startAt))}): offer a returning-customer discount`,
        dedupeKey: `room_ret:${b._id}`, extras: { roomName: b.metadata?.wp?.roomName || "meeting room", bookingDate: prettyDate(hkYmd(b.startAt)) },
        data: { bookingDate: hkYmd(b.startAt) },
      });
    }
    return out;
  },

  async room_review(ws, { today, cfg }) {
    const days = Number(cfg.settings.days) || 60;
    const from = new Date(toUtcDay(addDays(today, -7)).getTime() - 8 * 3600000);
    const to = new Date(toUtcDay(today).getTime() - 8 * 3600000);
    const rows = await Booking.find({ workspaceId: ws, externalRef: { $type: "string" }, contactId: { $ne: null }, endAt: { $gte: from, $lt: to }, "metadata.wp.status": "paid", "metadata.wp.payment.mode": { $ne: "test" } })
      .sort({ endAt: -1 }).select("contactId startAt metadata.wp.roomName").lean();
    const seen = new Set();
    const out = [];
    const recentSince = new Date(Date.now() - days * DAY);
    for (const b of rows) {
      const k = String(b.contactId);
      if (seen.has(k)) continue;
      seen.add(k);
      if (await Prompt.exists({ workspaceId: ws, kind: "room_review", contactId: b.contactId, createdAt: { $gte: recentSince } })) continue;
      out.push({
        contactId: b.contactId, refs: { bookingId: b._id },
        title: `Room booking on ${prettyDate(hkYmd(b.startAt))}: ask for a review`,
        dedupeKey: `room_review:${b.contactId}:${today.slice(0, 7)}`, extras: { roomName: b.metadata?.wp?.roomName || "meeting room" },
        data: { bookingDate: hkYmd(b.startAt) },
      });
    }
    return out;
  },

  async tour_day_pass(ws, ctx) {
    return (await recentTours(ws, ctx)).map((e) => ({
      contactId: e.contactId, refs: { calendarEventId: e._id },
      title: `Tour on ${prettyDate(hkYmd(e.startAt))}: offer a free day pass`, dedupeKey: `tour_dp:${e._id}`, data: { tourDate: hkYmd(e.startAt) },
    }));
  },
  async tour_followup(ws, ctx) {
    return (await recentTours(ws, ctx)).map((e) => ({
      contactId: e.contactId, refs: { calendarEventId: e._id },
      title: `Tour on ${prettyDate(hkYmd(e.startAt))}: follow up`, dedupeKey: `tour_fu:${e._id}`, data: { tourDate: hkYmd(e.startAt) },
    }));
  },

  async tour_no_reply(ws, { cfg, now }) {
    const days = Number(cfg.settings.days) || 4;
    const sent = await Prompt.find({ workspaceId: ws, kind: "tour_followup", status: "sent", sentAt: { $lte: new Date(now - days * DAY), $gte: new Date(now - (days + 7) * DAY) } })
      .select("contactId sentAt calendarEventId").lean();
    const out = [];
    for (const p of sent) {
      const convs = await Conversation.find({ workspaceId: ws, contactId: p.contactId }).select("_id").lean();
      const replied = convs.length && (await Message.exists({ workspaceId: ws, conversationId: { $in: convs.map((c) => c._id) }, direction: "inbound", createdAt: { $gt: p.sentAt } }));
      if (replied) continue;
      out.push({
        contactId: p.contactId, refs: { calendarEventId: p.calendarEventId || null },
        title: `No reply ${days} days after the tour follow-up`, dedupeKey: `tour_nr:${p._id}`, data: { followUpSentAt: p.sentAt },
      });
    }
    return out;
  },

  async membership_ended(ws, { today, now }) {
    const from = addDays(today, -7);
    const plans = await plansById(ws);
    const rows = await Membership.find({
      workspaceId: ws,
      $or: [
        { status: { $in: ["cancelled", "expired"] }, updatedAt: { $gte: new Date(now - 9 * DAY) } },
        { endAt: { $gte: new Date(now - 9 * DAY), $lt: new Date(now) } },
      ],
    }).select("contactId companyId planId status endAt updatedAt").lean();
    const out = [];
    for (const m of rows) {
      const plan = plans.get(String(m.planId));
      if (!plan || isVirtualOffice(plan)) continue;
      if (!(["membership", "hot_desk", "dedicated_desk", "private_office"].includes(plan.type) || /desk|private\s*office/i.test(plan.name))) continue;
      const endedOn = m.endAt && new Date(m.endAt) < new Date(now) ? hkYmd(m.endAt) : ["cancelled", "expired"].includes(m.status) ? hkYmd(m.updatedAt) : null;
      if (!endedOn || endedOn < from || endedOn >= today) continue; // from the day after, up to a week
      const others = await liveMembershipContactIds(ws, [m.contactId], m._id);
      if (others.has(String(m.contactId))) continue;
      out.push({
        contactId: m.contactId, refs: { membershipId: m._id, companyId: m.companyId || null },
        title: `${plan.name} ended on ${prettyDate(endedOn)}: alumni offer`, dedupeKey: `alumni:${m._id}`,
        extras: { planName: plan.name }, data: { planName: plan.name, endedOn },
      });
    }
    return out;
  },
};

async function recentTours(ws, { today }) {
  const from = new Date(toUtcDay(addDays(today, -7)).getTime() - 8 * 3600000);
  const to = new Date(toUtcDay(today).getTime() - 8 * 3600000);
  // 9 Dec, D: requested, no-show and cancelled tours didn't happen.
  return CalendarEvent.find({ workspaceId: ws, type: "tour", status: { $nin: ["cancelled", "requested", "no_show"] }, contactId: { $ne: null }, startAt: { $gte: from, $lt: to } })
    .select("contactId startAt").lean();
}

/**
 * Runs every enabled automatic rule for one workspace, and expires old open prompts.
 * dryRun: nothing is saved; returns what would be created.
 */
export async function runPromptRules(workspaceId, { dryRun = false, now = new Date(), kinds = null } = {}) {
  const ws = String(workspaceId);
  const settings = await workspaceSettings(ws);
  const today = hkToday(now);
  const created = {};
  const wouldCreate = {};
  for (const [kind, rule] of Object.entries(PROMPT_RULES)) {
    if (!rule.auto || (kinds && !kinds.includes(kind))) continue;
    const cfg = ruleConfig(settings, kind);
    if (!cfg.enabled) continue;
    let candidates = [];
    try {
      candidates = await EVALUATORS[kind](ws, { today, cfg, now: now.getTime() });
    } catch (error) {
      console.error(`[prompts] rule ${kind}:`, error.message);
      continue;
    }
    const existing = new Set((await Prompt.find({ workspaceId: ws, dedupeKey: { $in: candidates.map((c) => c.dedupeKey) } }).select("dedupeKey").lean()).map((p) => p.dedupeKey));
    const fresh = candidates.filter((c) => !existing.has(c.dedupeKey));
    const contacts = await contactsById(ws, fresh.map((c) => c.contactId));
    const usable = fresh.filter((c) => contacts.has(String(c.contactId)));
    if (dryRun) {
      wouldCreate[kind] = usable.map((c) => ({ contactId: String(c.contactId), contactName: name(contacts.get(String(c.contactId))), title: c.title, dedupeKey: c.dedupeKey }));
      created[kind] = usable.length;
      continue;
    }
    let n = 0;
    for (const c of usable) {
      const p = await createPrompt(ws, { ...c, kind, contact: contacts.get(String(c.contactId)), dueDate: today, source: "rule" }, cfg).catch((error) => {
        console.error(`[prompts] create ${kind}:`, error.message);
        return null;
      });
      if (p) n += 1;
    }
    created[kind] = n;
    await Workspace.updateOne({ _id: ws }, { $set: { [`settings.prompts.${kind}.lastRunAt`]: now, [`settings.prompts.${kind}.lastCreated`]: n } });
  }
  let expired = 0;
  const cutoff = addDays(today, -expiryDays(settings));
  if (dryRun) expired = await Prompt.countDocuments({ workspaceId: ws, status: "open", dueDate: { $lt: cutoff } });
  else expired = (await Prompt.updateMany({ workspaceId: ws, status: "open", dueDate: { $lt: cutoff } }, { $set: { status: "expired", expiredAt: now } })).modifiedCount;
  return dryRun ? { dryRun: true, today, created, wouldCreate, expired } : { today, created, expired };
}

/** Hourly job: every active workspace, once 07:00 HK has passed. Idempotent through dedupeKey. */
let jobRunning = false;
export async function runPromptJobs(now = new Date()) {
  if (jobRunning) return;
  const hkHour = (now.getUTCHours() + 8) % 24;
  if (hkHour < 7) return;
  jobRunning = true;
  try {
    const workspaces = await Workspace.find({ isActive: { $ne: false } }).select("_id").lean();
    for (const w of workspaces) await runPromptRules(w._id, { now }).catch((error) => console.error("[prompts] job:", error.message));
  } finally {
    jobRunning = false;
  }
}

/* ---------- API ---------- */
const POPULATE_CONTACT = { path: "contactId", select: "firstName lastName email phone whatsapp preferredChannel companyId", populate: { path: "companyId", select: "name" } };

function dueFilter(due, today) {
  if (due === "today") return { dueDate: today };
  if (due === "overdue") return { dueDate: { $lt: today } };
  if (due === "upcoming") return { dueDate: { $gt: today } };
  if (due === "any") return {};
  return { dueDate: { $lte: today } }; // "all": everything due up to today
}

export async function listPrompts(workspaceId, query = {}) {
  const today = hkToday();
  const page = Math.max(Number(query.page) || 1, 1);
  const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 200);
  const status = query.status === "any" ? null : ["open", "sent", "ignored", "expired"].includes(query.status) ? query.status : "open";
  const base = { workspaceId, ...(status ? { status } : {}) };
  if (query.contactId && mongoose.isValidObjectId(query.contactId)) base.contactId = oid(query.contactId);
  const filter = { ...base, ...dueFilter(query.due, today), ...(query.kind ? { kind: String(query.kind) } : {}) };
  const [items, total, byKindRows, todayCount, overdueCount] = await Promise.all([
    Prompt.find(filter).sort({ dueDate: 1, createdAt: 1 }).skip((page - 1) * limit).limit(limit).populate(POPULATE_CONTACT).lean(),
    Prompt.countDocuments(filter),
    Prompt.aggregate([{ $match: { ...base, ...dueFilter(query.due, today) } }, { $group: { _id: "$kind", n: { $sum: 1 } } }]),
    Prompt.countDocuments({ ...base, dueDate: today }),
    Prompt.countDocuments({ ...base, dueDate: { $lt: today } }),
  ]);
  return {
    items: items.map(withLabel),
    total,
    page,
    limit,
    counts: { byKind: Object.fromEntries(byKindRows.map((r) => [r._id, r.n])), today: todayCount, overdue: overdueCount },
  };
}
const withLabel = (p) => ({ ...p, kindLabel: PROMPT_RULES[p.kind]?.label || p.kind });

export async function promptSummary(workspaceId) {
  const today = hkToday();
  const [rows] = await Prompt.aggregate([
    { $match: { workspaceId: oid(workspaceId), status: "open" } },
    {
      $facet: {
        open: [{ $count: "n" }],
        today: [{ $match: { dueDate: today } }, { $count: "n" }],
        overdue: [{ $match: { dueDate: { $lt: today } } }, { $count: "n" }],
        byKind: [{ $match: { dueDate: { $lte: today } } }, { $group: { _id: "$kind", n: { $sum: 1 } } }],
      },
    },
  ]);
  const n = (k) => rows?.[k]?.[0]?.n || 0;
  return { open: n("open"), today: n("today"), overdue: n("overdue"), byKind: Object.fromEntries((rows?.byKind || []).map((r) => [r._id, r.n])) };
}

async function loadContact(workspaceId, contactId) {
  if (!mongoose.isValidObjectId(contactId)) throw new AppError("Invalid contact.", 400, "INVALID_CONTACT");
  const contact = await Contact.findOne({ _id: contactId, workspaceId }).select(CONTACT_FIELDS).populate("companyId", "name").lean();
  if (!contact) throw new AppError("Contact not found.", 404, "CONTACT_NOT_FOUND");
  return contact;
}
function checkKind(kind) {
  if (!PROMPT_RULES[kind]) throw new AppError(`kind must be one of: ${PROMPT_KINDS.join(", ")}.`, 400, "INVALID_PROMPT_KIND");
}
const DATE_RX = /^\d{4}-\d{2}-\d{2}$/;

/** Edits from PATCH / send: { channel, subject, body, whatsapp, dueDate }. */
function cleanEdit(body = {}) {
  const set = {};
  if (body.channel !== undefined) {
    if (!["email", "whatsapp"].includes(body.channel)) throw new AppError("channel must be email or whatsapp.", 400, "INVALID_CHANNEL");
    set.channel = body.channel;
  }
  if (body.subject !== undefined) set.subject = String(body.subject ?? "").replace(/[\r\n]+/g, " ").slice(0, 998);
  if (body.body !== undefined) {
    if (String(body.body ?? "").length > 20000) throw new AppError("body must be 20,000 characters or fewer.", 400, "PROMPT_BODY_TOO_LONG");
    set.body = String(body.body ?? "");
  }
  if (body.dueDate !== undefined) {
    if (!DATE_RX.test(String(body.dueDate))) throw new AppError("dueDate must be YYYY-MM-DD.", 400, "INVALID_DATE");
    set.dueDate = String(body.dueDate);
  }
  if (body.whatsapp !== undefined) {
    const w = body.whatsapp || {};
    if (w.params !== undefined && (!Array.isArray(w.params) || w.params.length > 10)) throw new AppError("whatsapp.params must be a list of at most 10 values.", 400, "INVALID_WHATSAPP_TEMPLATE");
    set.whatsapp = {
      templateName: w.templateName ? String(w.templateName) : null,
      language: w.language ? String(w.language) : w.templateName ? "en" : null,
      params: Array.isArray(w.params) ? w.params.map((p) => String(p ?? "")) : undefined,
      text: w.text != null ? String(w.text).slice(0, 4096) : null,
    };
  }
  return set;
}

export async function createManualPrompt(workspaceId, user, body = {}) {
  checkKind(body.kind);
  const contact = await loadContact(workspaceId, body.contactId);
  const edit = cleanEdit(body);
  const data = body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data : {};
  // 16 Dec (b): keep data.dealId and link the prompt to the deal.
  const dealId = data.dealId && mongoose.isValidObjectId(data.dealId) && (await Deal.exists({ _id: data.dealId, workspaceId })) ? data.dealId : null;
  const prompt = await createPrompt(workspaceId, {
    kind: body.kind, contact,
    extras: { senderName: user?.name || "The Banyan team", ...manualExtras(body.kind, data) },
    refs: { dealId },
    title: body.title ? String(body.title).slice(0, 160) : PROMPT_RULES[body.kind].label,
    dueDate: edit.dueDate || hkToday(),
    dedupeKey: `${body.kind}:${contact._id}:${Date.now()}`,
    data,
    source: "manual", createdBy: user?._id || null,
    ...("channel" in edit ? { channel: edit.channel } : {}),
    ...("subject" in edit ? { subject: edit.subject } : {}),
    ...("body" in edit ? { body: edit.body } : {}),
    ...("whatsapp" in edit ? { whatsapp: edit.whatsapp } : {}),
  });
  if (!prompt) throw new AppError("This suggestion already exists.", 409, "PROMPT_EXISTS");
  return Prompt.findById(prompt._id).populate(POPULATE_CONTACT).lean().then(withLabel);
}

const PAYMENT_METHODS = { cash: "cash", payme: "PayMe", fps: "FPS", card: "card", bank_transfer: "bank transfer", stripe: "card (online)" };
const shortDate = (value) => {
  const ymd = DATE_RX.test(String(value || "")) ? String(value) : hkToday(value ? new Date(value) : new Date());
  return toUtcDay(ymd).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
};
/** Template values from a manual prompt's data (payment_receipt: amount, method, description, invoiceNumber, paidAt). */
export function manualExtras(kind, data = {}) {
  if (kind !== "payment_receipt") return {};
  const amount = Number(data.amount);
  const invoiceNumber = String(data.invoiceNumber || "").trim();
  const paidAt = data.paidAt && !Number.isNaN(new Date(data.paidAt).getTime()) ? data.paidAt : null;
  return {
    amount: Number.isFinite(amount) ? amount.toLocaleString("en-HK", { minimumFractionDigits: amount % 1 ? 2 : 0, maximumFractionDigits: 2 }) : String(data.amount ?? ""),
    method: PAYMENT_METHODS[String(data.method || "").toLowerCase()] || String(data.method || "").trim() || "card",
    description: String(data.description || "").trim() || "Payment",
    paidAt: shortDate(paidAt),
    invoiceLine: invoiceNumber ? `\nInvoice number: ${invoiceNumber}` : "",
    invoiceShort: invoiceNumber ? ` (invoice ${invoiceNumber})` : "",
  };
}

export const BULK_LIMIT = 500;
/** POST /prompts/bulk: one prompt per matching active/trial member (one per contact per day). */
export async function createBulkPrompts(workspaceId, user, body = {}) {
  const kind = body.kind || "promotion";
  checkKind(kind);
  const ids = new Set();
  const planIds = Array.isArray(body.planIds) ? body.planIds.filter((id) => mongoose.isValidObjectId(id)) : [];
  const planTypes = Array.isArray(body.planTypes) ? body.planTypes.map(String) : [];
  if (planIds.length || planTypes.length) {
    const typed = planTypes.length ? await MembershipPlan.find({ workspaceId, type: { $in: planTypes } }).select("_id").lean() : [];
    const allPlanIds = [...planIds.map(oid), ...typed.map((p) => p._id)];
    const ms = await Membership.find({ workspaceId, status: { $in: ["active", "trial"] }, planId: { $in: allPlanIds } }).select("contactId").lean();
    for (const m of ms) ids.add(String(m.contactId));
  }
  if (Array.isArray(body.contactIds)) for (const id of body.contactIds) if (mongoose.isValidObjectId(id)) ids.add(String(id));
  if (!ids.size) return { created: 0, skipped: 0, matched: 0 };
  if (ids.size > BULK_LIMIT) throw new AppError(`At most ${BULK_LIMIT} contacts per bulk run (${ids.size} matched).`, 422, "BULK_TOO_LARGE", { matched: ids.size, limit: BULK_LIMIT });
  const contacts = await contactsById(workspaceId, [...ids]);
  const today = hkToday();
  const templateId = body.templateId && mongoose.isValidObjectId(body.templateId) ? String(body.templateId) : null;
  const prefix = kind === "promotion" ? "promo" : kind;
  let created = 0;
  let skipped = ids.size - contacts.size; // archived or missing contacts
  for (const contact of contacts.values()) {
    const p = await createPrompt(workspaceId, {
      kind, contact, title: body.title ? String(body.title).slice(0, 160) : PROMPT_RULES[kind].label,
      dueDate: today, dedupeKey: `${prefix}:${contact._id}:${today}:${templateId || "none"}`,
      source: "bulk", createdBy: user?._id || null, templateId,
      whatsappTemplateName: body.whatsappTemplateName ? String(body.whatsappTemplateName) : null,
    });
    if (p) created += 1;
    else skipped += 1;
  }
  return { created, skipped, matched: ids.size };
}

async function openPrompt(workspaceId, id) {
  if (!mongoose.isValidObjectId(id)) throw new AppError("Invalid identifier.", 400, "INVALID_ID");
  const prompt = await Prompt.findOne({ _id: id, workspaceId });
  if (!prompt) throw new AppError("Suggestion not found.", 404, "NOT_FOUND");
  return prompt;
}
const requireOpen = (prompt) => {
  if (prompt.status !== "open") throw new AppError(`This suggestion is ${prompt.status}, not open.`, 409, "PROMPT_CLOSED", { status: prompt.status });
};

export async function updatePrompt(workspaceId, id, user, body = {}) {
  const prompt = await openPrompt(workspaceId, id);
  requireOpen(prompt);
  const set = cleanEdit(body);
  if (Object.keys(set).length) {
    prompt.set({ ...set, editedAt: new Date(), editedBy: user?._id || null });
    await prompt.save();
  }
  return Prompt.findById(prompt._id).populate(POPULATE_CONTACT).lean().then(withLabel);
}

const sending = new Set();
/** POST /prompts/:id/send: optional edits, then send by the prompt's channel. */
/**
 * 25 Dec, item 2: a payment_receipt email carries the invoice as a PDF when data.invoiceId is an
 * invoice in the workspace. A PDF failure is logged and the email goes without it.
 */
export async function receiptAttachments(workspaceId, prompt) {
  const invoiceId = prompt?.data?.invoiceId;
  if (prompt?.kind !== "payment_receipt" || !invoiceId || !mongoose.isValidObjectId(String(invoiceId))) return [];
  try {
    const pdf = await invoicePdf(workspaceId, invoiceId);
    return pdf ? [{ filename: pdf.fileName, contentType: "application/pdf", content: pdf.buffer }] : [];
  } catch (error) {
    console.error("[prompts] receipt PDF failed; sending without it:", error.message);
    return [];
  }
}

export async function sendPrompt(workspaceId, id, user, body = {}) {
  const key = String(id);
  if (sending.has(key)) throw new AppError("This suggestion is already being sent.", 409, "PROMPT_CLOSED");
  sending.add(key);
  try {
    const prompt = await openPrompt(workspaceId, id);
    requireOpen(prompt);
    const edit = cleanEdit(body || {});
    if (Object.keys(edit).length) prompt.set({ ...edit, editedAt: new Date(), editedBy: user?._id || null });
    const contact = await Contact.findOne({ _id: prompt.contactId, workspaceId }).select(CONTACT_FIELDS).lean();
    if (!contact) throw new AppError("Contact not found.", 404, "CONTACT_NOT_FOUND");
    let messageId = null;
    if (prompt.channel === "email") {
      if (!contact.email) throw new AppError("This contact has no email address.", 422, "NO_EMAIL");
      if (!String(prompt.subject || "").trim()) throw new AppError("Add a subject before sending.", 400, "SUBJECT_REQUIRED");
      if (!String(prompt.body || "").trim()) throw new AppError("Add a message before sending.", 400, "BODY_REQUIRED");
      const isHtml = looksLikeHtml(prompt.body);
      const attachments = await receiptAttachments(workspaceId, prompt);
      const sent = await sendCustomerEmail(workspaceId, {
        contact, to: contact.email, subject: prompt.subject, attachments,
        ...(isHtml ? { html: prompt.body } : { text: prompt.body }),
        label: "Gmail suggested message", trigger: `prompt_${prompt.kind}`, automatic: false, senderName: user?.name || "Banyan Workspace",
      });
      if (!sent) throw new AppError("Gmail isn't connected, so emails can't be sent.", 503, "INTEGRATION_NOT_CONFIGURED");
      messageId = sent.message?._id || null;
    } else {
      const to = contact.whatsapp || contact.phone;
      if (!String(to || "").replace(/\D/g, "")) throw new AppError("This contact has no WhatsApp number.", 422, "NO_WHATSAPP");
      if (!whatsappConfigured()) throw new AppError("WhatsApp isn't set up on the server.", 503, "INTEGRATION_NOT_CONFIGURED");
      const w = prompt.whatsapp || {};
      const parsed = w.templateName
        ? parseSendBody({ to, template: { name: w.templateName, language: w.language || "en", params: w.params || [] } })
        : parseSendBody({ to, text: w.text || htmlToText(prompt.body || "") });
      const { providerMessageId } = await sendViaMeta(parsed);
      const storedText = parsed.template ? await templateText(parsed.template) : parsed.text;
      const conversation = await conversationForContact(workspaceId, contact, parsed.to);
      const message = await Message.create({
        workspaceId, conversationId: conversation._id, direction: "outbound",
        senderName: user?.name || "Banyan Workspace", senderAddress: user?.phone || user?.email || "",
        body: storedText.slice(0, 10000), status: "sent",
        metadata: {
          provider: "whatsapp", whatsappMessageId: providerMessageId, recipient: parsed.to, trigger: `prompt_${prompt.kind}`,
          ...(parsed.template ? { template: parsed.template } : {}),
        },
      });
      conversation.lastMessageAt = new Date();
      await conversation.save();
      messageId = message._id;
    }
    prompt.set({ status: "sent", sentAt: new Date(), sentBy: user?._id || null, sentChannel: prompt.channel, messageId });
    await prompt.save();
    await Activity.create({
      workspaceId, userId: user._id, type: "prompt_sent", contactId: prompt.contactId, companyId: prompt.companyId || undefined,
      subject: `Sent suggested message: ${prompt.title}`.slice(0, 300),
      metadata: { promptId: String(prompt._id), kind: prompt.kind, channel: prompt.channel, messageId: messageId ? String(messageId) : null },
    }).catch((error) => console.error("[prompts] activity:", error.message));
    return Prompt.findById(prompt._id).populate(POPULATE_CONTACT).lean().then(withLabel);
  } finally {
    sending.delete(key);
  }
}

export async function ignorePrompt(workspaceId, id, user, body = {}) {
  const prompt = await openPrompt(workspaceId, id);
  requireOpen(prompt);
  const reason = body?.reason == null ? null : String(body.reason).trim();
  if (reason && reason.length > 300) throw new AppError("reason must be 300 characters or fewer.", 400, "REASON_TOO_LONG");
  prompt.set({ status: "ignored", ignoredAt: new Date(), ignoredBy: user?._id || null, ignoreReason: reason || null });
  await prompt.save();
  return Prompt.findById(prompt._id).populate(POPULATE_CONTACT).lean().then(withLabel);
}

export async function reopenPrompt(workspaceId, id) {
  const prompt = await openPrompt(workspaceId, id);
  if (prompt.status !== "ignored") throw new AppError("Only ignored suggestions can be reopened.", 409, "PROMPT_NOT_IGNORED", { status: prompt.status });
  prompt.set({ status: "open", ignoredAt: null, ignoredBy: null, ignoreReason: null });
  await prompt.save();
  return Prompt.findById(prompt._id).populate(POPULATE_CONTACT).lean().then(withLabel);
}

export async function listRules(workspaceId) {
  const settings = await workspaceSettings(workspaceId);
  return {
    expiryDays: expiryDays(settings),
    automaticRenewalEmails: automaticRenewalEmails(settings),
    rules: Object.entries(PROMPT_RULES).map(([kind, rule]) => ({
      kind, label: rule.label, description: rule.description, automatic: rule.auto, templateCategory: rule.category,
      ...ruleConfig(settings, kind),
    })),
  };
}

/** PATCH /prompts/rules/:kind (admin): { enabled?, templateId?, whatsappTemplateName?, settings? }. */
export async function updateRule(workspaceId, kind, body = {}) {
  checkKind(kind);
  const set = {};
  if (body.enabled !== undefined) set[`settings.prompts.${kind}.enabled`] = Boolean(body.enabled);
  if (body.templateId !== undefined) {
    if (body.templateId && !(mongoose.isValidObjectId(body.templateId) && (await Template.exists({ _id: body.templateId, workspaceId }))))
      throw new AppError("Template not found.", 404, "TEMPLATE_NOT_FOUND");
    set[`settings.prompts.${kind}.templateId`] = body.templateId || null;
  }
  if (body.whatsappTemplateName !== undefined) {
    const n = body.whatsappTemplateName ? String(body.whatsappTemplateName) : null;
    if (n && !/^[a-z0-9_]{1,512}$/.test(n)) throw new AppError("whatsappTemplateName must be lowercase letters, numbers and underscores.", 400, "INVALID_WHATSAPP_TEMPLATE");
    set[`settings.prompts.${kind}.whatsappTemplateName`] = n;
  }
  if (body.settings !== undefined) {
    if (!body.settings || typeof body.settings !== "object" || Array.isArray(body.settings)) throw new AppError("settings must be an object.", 400, "INVALID_SETTINGS");
    const allowed = PROMPT_RULES[kind].settings;
    for (const [k, v] of Object.entries(body.settings)) {
      if (!(k in allowed)) throw new AppError(`Unknown setting "${k}" for ${kind}.`, 400, "INVALID_SETTINGS");
      if (typeof allowed[k] === "number") {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1 || n > 365) throw new AppError(`${k} must be a whole number from 1 to 365.`, 400, "INVALID_SETTINGS");
        if (k === "dayOfMonth" && n > 28) throw new AppError("dayOfMonth must be from 1 to 28.", 400, "INVALID_SETTINGS");
        set[`settings.prompts.${kind}.settings.${k}`] = n;
      } else {
        const s = String(v ?? "").slice(0, 100);
        try { new RegExp(s, "i"); } catch { throw new AppError(`${k} is not a valid pattern.`, 400, "INVALID_SETTINGS"); }
        set[`settings.prompts.${kind}.settings.${k}`] = s;
      }
    }
  }
  if (Object.keys(set).length) await Workspace.updateOne({ _id: workspaceId }, { $set: set });
  return (await listRules(workspaceId)).rules.find((r) => r.kind === kind);
}

/** PATCH /prompts/settings (admin): { expiryDays?, automaticRenewalEmails? }. */
export async function updatePromptSettings(workspaceId, body = {}) {
  const set = {};
  if (body.expiryDays !== undefined) {
    const n = Number(body.expiryDays);
    if (!Number.isInteger(n) || n < 1 || n > 365) throw new AppError("expiryDays must be a whole number from 1 to 365.", 400, "INVALID_SETTINGS");
    set["settings.promptExpiryDays"] = n;
  }
  if (body.automaticRenewalEmails !== undefined) set["settings.automaticRenewalEmails"] = Boolean(body.automaticRenewalEmails);
  if (Object.keys(set).length) await Workspace.updateOne({ _id: workspaceId }, { $set: set });
  const { expiryDays: e, automaticRenewalEmails: a } = await listRules(workspaceId);
  return { expiryDays: e, automaticRenewalEmails: a };
}

/**
 * Automatic Virtual Office renewal emails (60 and 30 days): off by default once the "renewal" rule
 * is enabled (client decision 8 Dec: suggest, don't send). An explicit workspace setting wins.
 */
export function automaticRenewalEmails(settings) {
  if (typeof settings?.automaticRenewalEmails === "boolean") return settings.automaticRenewalEmails;
  return !ruleConfig(settings, "renewal").enabled;
}
export async function automaticRenewalEmailsFor(workspaceId) {
  return automaticRenewalEmails(await workspaceSettings(workspaceId));
}
