/*
 * Virtual Office applications (9 Dec, E).
 *
 *  - Website intake (multipart, signed like the booking webhook): contact (find or create), the
 *    Application, its Documents (GridFS, private) and a team notification. Nothing goes to the applicant.
 *  - Staff: list, open (submitted -> in_review), notes/status, approve (company + VO membership +
 *    "Virtual Office welcome" suggestion), ask for more information ("documents needed" suggestion).
 *    Nothing is sent: suggestions wait in Suggested messages.
 *  - Retention (daily): documents of rejected applications are deleted 90 days after rejection;
 *    approved ones are kept while the membership is live and for 5 years after it ends.
 */
import mongoose from "mongoose";
import { Activity } from "../models/Activity.js";
import { Application, APPLICATION_STATUSES, OPEN_APPLICATION_STATUSES } from "../models/Application.js";
import { Company } from "../models/Company.js";
import { Contact } from "../models/Contact.js";
import { Document } from "../models/Document.js";
import { Membership } from "../models/Membership.js";
import { MembershipPlan } from "../models/MembershipPlan.js";
import { AppError } from "../utils/AppError.js";
import { hkInstant, hkToday, parseHkDate } from "../utils/hkTime.js";
import { escapeRegex, normalizePhone } from "../utils/phone.js";
import { findOrCreateContact } from "./contactMatching.service.js";
import { syncAllowanceForMembership } from "./membershipAllowance.service.js";
import { deletePrivateFile, putPrivateFile, sniffFileType } from "./privateFiles.service.js";
import { createPrompt } from "./prompts.service.js";
import { getIntakeContext } from "./publicEnquiry.service.js";
import { notifyTeam } from "./staffNotify.service.js";

const DAY = 86400000;
export const REJECTED_RETENTION_DAYS = 90;
export const ENDED_RETENTION_YEARS = 5;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 30 * 1024 * 1024;
export const FILE_RULES = {
  id_document: { min: 1, max: 4, label: "ID or passport" },
  address_proof: { min: 1, max: 1, label: "Proof of address" },
  br_certificate: { min: 0, max: 1, label: "Business registration certificate" },
  ci_certificate: { min: 0, max: 1, label: "Certificate of incorporation" },
};
const MAIL = { hold: "keep for pick-up", forward: "forward", scan: "scan and email" };
const CONTACT_POPULATE = { path: "contactId", select: "firstName lastName email phone whatsapp preferredChannel companyId", populate: { path: "companyId", select: "name" } };
const oidOk = (id) => mongoose.isValidObjectId(id);
const fullName = (c) => [c?.firstName, c?.lastName].filter(Boolean).join(" ").trim();
const prettyYmd = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });

async function load(workspaceId, id) {
  if (!oidOk(id)) throw new AppError("Application not found.", 404, "NOT_FOUND");
  const app = await Application.findOne({ _id: id, workspaceId });
  if (!app) throw new AppError("Application not found.", 404, "NOT_FOUND");
  return app;
}
const closed = (app) => app.status === "approved" || app.status === "rejected";
const assertOpen = (app) => {
  if (closed(app)) throw new AppError(`This application was already ${app.status}.`, 409, "APPLICATION_CLOSED");
};

/* ---------- staff ---------- */
export async function listApplications(workspaceId, { type = "virtual_office", status = "open", limit } = {}) {
  const max = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const filter = { workspaceId, type };
  if (status === "open") filter.status = { $in: OPEN_APPLICATION_STATUSES };
  else if (status && status !== "all") {
    if (!APPLICATION_STATUSES.includes(status)) throw new AppError(`status must be open, all or one of: ${APPLICATION_STATUSES.join(", ")}.`, 400, "VALIDATION_ERROR");
    filter.status = status;
  }
  const items = await Application.find(filter).sort({ createdAt: -1 }).limit(max).populate(CONTACT_POPULATE).lean();
  return {
    items: items.map(({ documents, ...a }) => ({ ...a, documentCount: (documents || []).length })),
  };
}

async function detail(workspaceId, id) {
  const app = await Application.findOne({ _id: id, workspaceId })
    .populate(CONTACT_POPULATE)
    .populate("reviewedBy", "name email")
    .populate({ path: "documents", select: "kind name size contentType createdAt" })
    .lean();
  return { ...app, documents: (app.documents || []).map((d) => ({ _id: d._id, kind: d.kind, name: d.name, size: d.size, contentType: d.contentType, createdAt: d.createdAt })) };
}

/** GET /applications/:id — opening a submitted application moves it to in_review. */
export async function getApplication(workspaceId, id, user) {
  const app = await load(workspaceId, id);
  if (app.status === "submitted") {
    app.status = "in_review";
    app.statusChangedAt = new Date();
    app.reviewedBy = user?._id || null;
    app.reviewedAt = new Date();
    await app.save();
  }
  return detail(workspaceId, app._id);
}

/** PATCH /applications/:id { status?, notes? }. Rejecting sends nothing. */
export async function updateApplication(workspaceId, id, user, body = {}) {
  const app = await load(workspaceId, id);
  assertOpen(app);
  if (body.notes !== undefined) {
    if (body.notes !== null && typeof body.notes !== "string") throw new AppError("Notes must be text.", 400, "VALIDATION_ERROR");
    if ((body.notes || "").length > 1000) throw new AppError("Notes are too long (max 1000 characters).", 400, "VALIDATION_ERROR");
    app.notes = body.notes ? body.notes.trim() : null;
  }
  if (body.status !== undefined && body.status !== app.status) {
    if (!["in_review", "needs_info", "rejected", "submitted"].includes(body.status))
      throw new AppError(
        body.status === "approved" ? "Use Approve to approve an application." : `status must be one of: submitted, in_review, needs_info, rejected.`,
        400,
        "VALIDATION_ERROR",
      );
    app.status = body.status;
    app.statusChangedAt = new Date();
    if (body.status === "rejected") app.rejectedAt = new Date();
  }
  app.reviewedBy = user?._id || app.reviewedBy;
  app.reviewedAt = new Date();
  await app.save();
  if (app.status === "rejected" && body.status === "rejected")
    await Activity.create({ workspaceId, userId: user._id, type: "application", contactId: app.contactId, subject: "Virtual Office application rejected", metadata: { applicationId: app._id } }).catch(() => {});
  return detail(workspaceId, app._id);
}

async function findOrCreateCompany(workspaceId, name, ownerId) {
  const clean = String(name || "").trim().slice(0, 200);
  if (!clean) return null;
  const existing = await Company.findOne({ workspaceId, name: new RegExp(`^\\s*${escapeRegex(clean).replace(/\s+/g, "\\s+")}\\s*$`, "i") }).sort({ createdAt: 1 });
  if (existing) return { company: existing, created: false };
  return { company: await Company.create({ workspaceId, name: clean, ownerId }), created: true };
}

/** POST /applications/:id/approve { planId, startDate } -> { membershipId, contactId, companyId, promptId } */
export async function approveApplication(workspaceId, id, user, body = {}) {
  const app = await load(workspaceId, id);
  assertOpen(app);
  const planId = body.planId || app.planId;
  if (!planId || !oidOk(planId)) throw new AppError("Choose the Virtual Office plan.", 400, "VALIDATION_ERROR");
  const plan = await MembershipPlan.findOne({ _id: planId, workspaceId }).lean();
  if (!plan) throw new AppError("That plan wasn't found.", 400, "VALIDATION_ERROR");
  const startDate = String(body.startDate || app.startDate || "").trim();
  const parsed = parseHkDate(startDate);
  if (!parsed) throw new AppError("Choose the start date.", 400, "VALIDATION_ERROR");

  const contact = await Contact.findOne({ _id: app.contactId, workspaceId });
  if (!contact) throw new AppError("The applicant's contact record no longer exists.", 409, "CONTACT_MISSING");
  const found = await findOrCreateCompany(workspaceId, app.companyName, user._id);
  const company = found?.company || null;
  if (company && !contact.companyId) {
    contact.companyId = company._id;
    await contact.save();
  }
  const membership = await Membership.create({
    workspaceId, contactId: contact._id, companyId: company?._id || null, planId: plan._id,
    startAt: hkInstant(parsed.year, parsed.month, parsed.day), status: "active",
    monthlyValue: Number(plan.price) || 0, currency: plan.currency || "HKD", seats: 1,
    meetingRoomHours: Number(plan.meetingRoomHours) || 0,
    metadata: { source: "vo_application", applicationId: String(app._id), mailHandling: app.mailHandling, forwardAddress: app.forwardAddress || null },
  });
  await syncAllowanceForMembership(workspaceId, { before: null, after: membership.toObject(), userId: user._id });

  app.status = "approved";
  app.statusChangedAt = new Date();
  app.membershipId = membership._id;
  app.companyId = company?._id || null;
  app.planId = plan._id;
  app.planName = plan.name;
  app.startDate = startDate;
  app.reviewedBy = user._id;
  app.reviewedAt = new Date();
  await app.save();
  if (company) await Document.updateMany({ workspaceId, applicationId: app._id }, { $set: { companyId: company._id } });

  const prompt = await createPrompt(workspaceId, {
    kind: "vo_welcome", contact: contact.toObject(), refs: { membershipId: membership._id, companyId: company?._id || null },
    title: `Virtual Office welcome: ${app.companyName || fullName(contact)}`,
    dedupeKey: `vo_welcome:${app._id}`,
    extras: { planName: plan.name, companyName: app.companyName || fullName(contact), startDate: prettyYmd(startDate), mailHandling: MAIL[app.mailHandling] || app.mailHandling },
    data: { applicationId: String(app._id) },
    source: "manual", createdBy: user._id,
  });
  await Activity.create({
    workspaceId, userId: user._id, type: "application", contactId: contact._id, companyId: company?._id,
    subject: `Virtual Office application approved: ${plan.name} from ${prettyYmd(startDate)}`,
    metadata: { applicationId: app._id, membershipId: membership._id },
  }).catch(() => {});
  return { membershipId: String(membership._id), contactId: String(contact._id), companyId: company ? String(company._id) : null, promptId: prompt ? String(prompt._id) : null };
}

/** POST /applications/:id/request-info { message } -> { promptId } */
export async function requestApplicationInfo(workspaceId, id, user, body = {}) {
  const app = await load(workspaceId, id);
  assertOpen(app);
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) throw new AppError("Write the message to the applicant.", 400, "VALIDATION_ERROR");
  if (message.length > 2000) throw new AppError("The message is too long (max 2000 characters).", 400, "VALIDATION_ERROR");
  const contact = await Contact.findOne({ _id: app.contactId, workspaceId }).lean();
  if (!contact) throw new AppError("The applicant's contact record no longer exists.", 409, "CONTACT_MISSING");
  app.status = "needs_info";
  app.statusChangedAt = new Date();
  app.reviewedBy = user._id;
  app.reviewedAt = new Date();
  await app.save();
  const prompt = await createPrompt(workspaceId, {
    kind: "vo_documents_needed", contact, refs: {},
    title: `Virtual Office application: more information needed`,
    dedupeKey: `vo_docs:${app._id}:${Date.now()}`,
    body: message, whatsapp: { templateName: null, language: null, params: undefined, text: message },
    data: { applicationId: String(app._id) },
    source: "manual", createdBy: user._id,
  });
  return { promptId: prompt ? String(prompt._id) : null };
}

/* ---------- website intake (E3) ---------- */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const truthy = (v) => v === true || ["true", "1", "yes", "on"].includes(String(v ?? "").toLowerCase());
const one = (v) => (Array.isArray(v) ? v[0] : v);
const str = (v) => String(one(v) ?? "").trim();

/**
 * fields: { name: value | [values] }, files: [{ field, filename, buffer }].
 * Throws 422 { details: { fields } } on any problem. Returns the cleaned application.
 */
export function validateApplication(fields = {}, files = []) {
  const errors = {};
  const name = str(fields.name);
  const email = str(fields.email).toLowerCase();
  const phone = str(fields.phone);
  if (!name) errors.name = "Enter your name.";
  else if (name.length > 200) errors.name = "The name is too long.";
  if (!email || email.length > 254 || !EMAIL.test(email)) errors.email = "Enter a valid email address.";
  if (!normalizePhone(phone)) errors.phone = "Enter your phone number.";
  const channel = str(fields.preferred_channel ?? fields.preferredChannel);
  if (channel && !["email", "whatsapp"].includes(channel)) errors.preferred_channel = 'Choose "email" or "whatsapp".';
  const companyName = str(fields.company_name);
  if (!companyName) errors.company_name = "Enter the company name.";
  else if (companyName.length > 200) errors.company_name = "The company name is too long.";
  const brNumber = str(fields.br_number) || null;
  if (brNumber && brNumber.length > 40) errors.br_number = "The BR number is too long.";
  const businessNature = str(fields.business_nature);
  if (!businessNature) errors.business_nature = "Describe the nature of the business.";
  else if (businessNature.length > 500) errors.business_nature = "Keep this under 500 characters.";
  const directorsRaw = [fields.directors, fields["directors[]"]].flat().filter((v) => v !== undefined && v !== null);
  const directors = directorsRaw.flatMap((d) => (String(d).trim().startsWith("[") ? safeJsonList(d) : [d])).map((d) => String(d).trim()).filter(Boolean);
  if (!directors.length) errors.directors = "Enter at least one director or owner.";
  else if (directors.length > 10 || directors.some((d) => d.length > 200)) errors.directors = "Up to 10 names, each under 200 characters.";
  const planName = str(fields.plan_name);
  if (!planName) errors.plan_name = "Choose a plan.";
  const startDate = str(fields.start_date);
  if (!parseHkDate(startDate)) errors.start_date = "Choose a start date.";
  const mailHandling = str(fields.mail_handling);
  if (!MAIL[mailHandling]) errors.mail_handling = "Choose hold, forward or scan.";
  const forwardAddress = str(fields.forward_address) || null;
  if (mailHandling === "forward" && !forwardAddress) errors.forward_address = "Enter the forwarding address.";
  if (forwardAddress && forwardAddress.length > 500) errors.forward_address = "The address is too long.";
  const message = str(fields.message) || null;
  if (message && message.length > 2000) errors.message = "The message is too long (max 2000 characters).";
  if (!truthy(one(fields.consent))) errors.consent = "Please confirm and agree to the privacy notice.";

  // Files: kinds, counts, sizes, and the type from the content.
  const byKind = {};
  let total = 0;
  const documents = [];
  for (const f of files) {
    const kind = String(f.field || "").replace(/\[\]$/, "");
    if (!FILE_RULES[kind]) {
      errors[kind || "files"] = `Unexpected file field "${f.field}".`;
      continue;
    }
    byKind[kind] = (byKind[kind] || 0) + 1;
    total += f.buffer.length;
    if (f.truncated || f.buffer.length > MAX_FILE_BYTES) errors[kind] = `${f.filename || "A file"} is larger than 10 MB.`;
    else if (!f.buffer.length) errors[kind] = `${f.filename || "A file"} is empty.`;
    else {
      const type = sniffFileType(f.buffer);
      if (!type) errors[kind] = `${f.filename || "A file"} isn't a PDF, JPG, PNG or HEIC file.`;
      else documents.push({ kind, filename: cleanFilename(f.filename, type.ext), buffer: f.buffer, ...type });
    }
  }
  const registered = Boolean(brNumber) || truthy(one(fields.registered_in_hk ?? fields.is_registered));
  for (const [kind, rule] of Object.entries(FILE_RULES)) {
    const n = byKind[kind] || 0;
    const min = kind === "br_certificate" && registered ? 1 : rule.min;
    if (n < min && !errors[kind]) errors[kind] = `Add the ${rule.label.toLowerCase()}.`;
    if (n > rule.max && !errors[kind]) errors[kind] = `At most ${rule.max} file${rule.max > 1 ? "s" : ""} for ${rule.label.toLowerCase()}.`;
  }
  if (total > MAX_TOTAL_BYTES) errors.files = "The files are larger than 30 MB in total.";
  if (Object.keys(errors).length) throw new AppError("Please check the highlighted fields.", 422, "VALIDATION_ERROR", { fields: errors });
  const parts = name.split(/\s+/);
  return {
    firstName: parts[0], lastName: parts.slice(1).join(" "), applicantName: name, email, phone,
    whatsapp: str(fields.whatsapp) || undefined, preferredChannel: channel || undefined,
    companyName, brNumber, businessNature, directors, planName, startDate, mailHandling,
    forwardAddress: mailHandling === "forward" ? forwardAddress : null, message,
    ref: str(fields.ref) || undefined, documents,
  };
}
function safeJsonList(v) {
  try {
    const list = JSON.parse(v);
    return Array.isArray(list) ? list : [v];
  } catch {
    return [v];
  }
}
function cleanFilename(name, ext) {
  const base = String(name || "document").split(/[\\/]/).pop().replace(/[^\w.\- ()]+/g, "_").slice(0, 120) || "document";
  return /\.[a-z0-9]{2,5}$/i.test(base) ? base : `${base}.${ext}`;
}

/** Website VO sign-up -> { id, contactId }. */
export async function createApplicationFromWebsite(fields, files, { now = new Date() } = {}) {
  const v = validateApplication(fields, files);
  const { workspace, owner } = await getIntakeContext();
  const workspaceId = workspace._id;
  const { contact } = await findOrCreateContact(
    workspaceId, owner._id,
    { firstName: v.firstName, lastName: v.lastName, email: v.email, phone: v.phone, whatsapp: v.whatsapp, preferredChannel: v.preferredChannel, ref: v.ref },
    { source: "website", tags: ["vo_application"] },
  );
  const plan = await MembershipPlan.findOne({ workspaceId, name: new RegExp(`^\\s*${escapeRegex(v.planName)}\\s*$`, "i") }).select("name").lean();
  const appId = new mongoose.Types.ObjectId();
  const saved = [];
  try {
    for (const d of v.documents) {
      const fileId = await putPrivateFile(d.buffer, { filename: d.filename, contentType: d.contentType, metadata: { workspaceId: String(workspaceId), applicationId: String(appId), kind: d.kind } });
      const doc = await Document.create({
        workspaceId, name: d.filename, type: "vo_application", storage: "gridfs", storageKey: String(fileId),
        kind: d.kind, contentType: d.contentType, mimeType: d.contentType, size: d.buffer.length, private: true,
        applicationId: appId, contactId: contact._id, uploadedBy: owner._id, metadata: { source: "website" },
      });
      saved.push({ fileId, docId: doc._id });
    }
    await Application.create({
      _id: appId, workspaceId, type: "virtual_office", status: "submitted", contactId: contact._id,
      applicantName: v.applicantName, companyName: v.companyName, brNumber: v.brNumber, businessNature: v.businessNature,
      directors: v.directors, planId: plan?._id || null, planName: plan?.name || v.planName, startDate: v.startDate,
      mailHandling: v.mailHandling, forwardAddress: v.forwardAddress, message: v.message,
      documents: saved.map((s) => s.docId), consentAt: now, source: "website", statusChangedAt: now,
    });
  } catch (error) {
    // Nothing half-saved: remove the files and records written so far.
    for (const s of saved) {
      await deletePrivateFile(s.fileId).catch(() => {});
      await Document.deleteOne({ _id: s.docId }).catch(() => {});
    }
    throw error;
  }
  await Activity.create({
    workspaceId, userId: owner._id, type: "application", contactId: contact._id,
    subject: `Virtual Office application received (${v.companyName})`, metadata: { applicationId: appId },
  }).catch(() => {});
  await notifyTeam(workspaceId, {
    type: "vo_application", title: `New Virtual Office application from ${v.applicantName}`,
    body: `${v.companyName} · ${v.planName} from ${prettyYmd(v.startDate)} · ${v.documents.length} document${v.documents.length === 1 ? "" : "s"}`,
    entityType: "application", entityId: appId,
  });
  return { id: String(appId), contactId: String(contact._id) };
}

/* ---------- retention (daily) ---------- */
async function deleteDocuments(app) {
  const docs = await Document.find({ workspaceId: app.workspaceId, applicationId: app._id, private: true }).select("storageKey").lean();
  for (const d of docs) if (d.storageKey) await deletePrivateFile(d.storageKey);
  await Document.deleteMany({ workspaceId: app.workspaceId, applicationId: app._id, private: true });
  await Application.updateOne({ _id: app._id }, { $set: { documents: [], documentsDeletedAt: new Date() } });
  return docs.length;
}

/** Deletes documents past their retention. Returns { applications, documents }. */
export async function runApplicationRetention(now = new Date(), { dryRun = false } = {}) {
  const out = { applications: 0, documents: 0 };
  const rejected = await Application.find({
    status: "rejected", documentsDeletedAt: null,
    $or: [{ rejectedAt: { $lte: new Date(now - REJECTED_RETENTION_DAYS * DAY) } }, { rejectedAt: null, statusChangedAt: { $lte: new Date(now - REJECTED_RETENTION_DAYS * DAY) } }],
  }).select("workspaceId documents").lean();
  const approved = await Application.find({ status: "approved", documentsDeletedAt: null, membershipId: { $ne: null } }).select("workspaceId membershipId documents").lean();
  const due = [...rejected];
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - ENDED_RETENTION_YEARS);
  for (const a of approved) {
    const m = await Membership.findById(a.membershipId).select("status endAt updatedAt").lean();
    const ended = !m ? null : m.endAt && m.endAt < now ? m.endAt : ["expired", "cancelled"].includes(m.status) ? m.updatedAt : null;
    if (ended && ended <= cutoff) due.push(a);
  }
  for (const a of due) {
    out.applications += 1;
    out.documents += dryRun ? (a.documents || []).length : await deleteDocuments(a);
  }
  return out;
}

/** Hourly in server.js; deletes once a day after 03:00 HK. */
let lastRetentionDay = null;
export async function runApplicationRetentionJob(now = new Date()) {
  const today = hkToday(now);
  if (lastRetentionDay === today || new Date(now.getTime() + 8 * 3600000).getUTCHours() < 3) return null;
  lastRetentionDay = today;
  const r = await runApplicationRetention(now);
  if (r.documents) console.log(`[applications] retention: deleted ${r.documents} document(s) of ${r.applications} application(s)`);
  return r;
}
