/*
 * Member import (9 Dec, C): POST /imports/members { dryRun, rows }.
 *
 *  - Rows are independent: a failing row never stops the others.
 *  - dryRun runs the same logic against an in-memory picture of what the real run would create, so its
 *    counts equal the real run's. Nothing is written in a dry run.
 *  - Side effects are off: no emails, WhatsApp, automations, workflows, suggested messages, Google
 *    Calendar, Xero, invoices or loyalty points. Only the meeting room allowance follows the new
 *    memberships (the same rule as creating one in the CRM; no timeline entry, no credit ledger change).
 *  - Recorded: "Imported from the members list" on each contact's timeline; one audit entry (route).
 */
import mongoose from "mongoose";
import { Activity } from "../models/Activity.js";
import { Company } from "../models/Company.js";
import { Contact } from "../models/Contact.js";
import { Membership } from "../models/Membership.js";
import { MembershipPlan } from "../models/MembershipPlan.js";
import { AppError } from "../utils/AppError.js";
import { hkInstant, hkToday, parseHkDate } from "../utils/hkTime.js";
import { escapeRegex, normalizePhone } from "../utils/phone.js";
import { syncAllowanceForMembership } from "./membershipAllowance.service.js";
import { DayPassEntry } from "../models/DayPassEntry.js";
import { importDayPassBalance } from "./dayPass.service.js";

export const IMPORT_LIMIT = 1000;
const OFFICE_HOURS_PER_DESK = 2; // 2 Dec decision: private offices get 2 meeting room hours per desk
const MAX_IMPORT_HOURS = 1000;
const HOURS_ERROR = "Meeting room hours must be a number from 0 to 1000 (whole or .5).";

const DAY_PASS_ERROR = "Day pass days left must be a number from 0 to 100 (whole or .5).";
/** 16 Dec (b): optional dayPassDays per row (days left on a Flex package). null when not given; throws when invalid. */
export function rowDayPassDays(value) {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return null;
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 100 || !Number.isInteger(n * 2)) throw new AppError(DAY_PASS_ERROR, 422);
  return n;
}

/** 16 Dec: optional meetingRoomHours per row. null when not given (keep the plan rule); throws when invalid. */
export function rowMeetingRoomHours(value) {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return null;
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > MAX_IMPORT_HOURS || !Number.isInteger(n * 2)) throw new AppError(HOURS_ERROR, 422);
  return n;
}
const clean = (v) => (v === undefined || v === null ? "" : String(v).trim());
const key = (v) => clean(v).toLowerCase().replace(/\s+/g, " ");
const name = (c) => [c?.firstName, c?.lastName].filter(Boolean).join(" ").trim();
const newId = () => new mongoose.Types.ObjectId();

/** Digits forms to match a phone: an 8-digit Hong Kong number also matches with 852 in front, and back. */
export function phoneVariants(phone) {
  const d = normalizePhone(phone);
  if (!d) return [];
  if (d.length === 8) return [`852${d}`, d];
  if (d.length === 11 && d.startsWith("852")) return [d, d.slice(3)];
  return [d];
}
const startOf = (ymd) => {
  const p = parseHkDate(ymd);
  return p ? hkInstant(p.year, p.month, p.day) : null;
};

export async function importMembers(workspaceId, user, body = {}) {
  const dryRun = body.dryRun === true;
  const rows = Array.isArray(body.rows) ? body.rows : null;
  if (!rows) throw new AppError("Send rows as a list.", 400, "VALIDATION_ERROR");
  if (rows.length > IMPORT_LIMIT)
    throw new AppError(`At most ${IMPORT_LIMIT} rows can be imported at once. Split the file and import it in parts.`, 422, "IMPORT_TOO_LARGE", { limit: IMPORT_LIMIT, rows: rows.length });

  const plans = await MembershipPlan.find({ workspaceId }).select("name type price meetingRoomHours currency").lean();
  const planByName = new Map(plans.map((p) => [key(p.name), p]));
  const planList = plans.map((p) => p.name).sort((a, b) => a.localeCompare(b)).join(", ");
  const today = hkToday();

  // In-file picture: contacts and companies seen or created in this run, and memberships created.
  const st = {
    byEmail: new Map(), byPhone: new Map(), byId: new Map(),
    companies: new Map(), membershipKeys: new Set(),
    createdContacts: new Set(), matchedContacts: new Set(), createdCompanies: new Set(), matchedCompanies: new Set(),
    timelined: new Set(), companyNames: new Map(), notes: new Set(), dayPassSet: new Set(),
  };
  const summary = { rows: rows.length, contactsCreated: 0, contactsMatched: 0, companiesCreated: 0, companiesMatched: 0, membershipsCreated: 0, skipped: 0, errors: 0 };
  const results = [];
  const remember = (c) => {
    st.byId.set(String(c._id), c);
    if (c.email) st.byEmail.set(c.email.toLowerCase(), c);
    for (const v of phoneVariants(c.phone)) if (!st.byPhone.has(v)) st.byPhone.set(v, c);
  };

  async function findContact(email, phone) {
    if (email) {
      const hit = st.byEmail.get(email);
      if (hit) return hit;
      const c = await Contact.findOne({ workspaceId, email }).sort({ isArchived: 1, createdAt: 1 }).lean();
      if (c) return c;
    }
    const variants = phoneVariants(phone);
    for (const v of variants) {
      const hit = st.byPhone.get(v);
      if (hit && (!email || !hit.email)) return hit;
    }
    if (variants.length) {
      // As on the website: with an email given, a phone match only counts for a contact without an email.
      const c = await Contact.findOne({
        workspaceId, phoneNormalized: { $in: variants },
        ...(email ? { $or: [{ email: null }, { email: "" }, { email: { $exists: false } }] } : {}),
      }).sort({ isArchived: 1, createdAt: 1 }).lean();
      if (c) return c;
    }
    return null;
  }

  async function findCompany(companyName) {
    const k = key(companyName);
    if (st.companies.has(k)) return st.companies.get(k);
    const c = await Company.findOne({ workspaceId, name: new RegExp(`^\\s*${escapeRegex(clean(companyName)).replace(/\s+/g, "\\s+")}\\s*$`, "i") })
      .select("name").sort({ createdAt: 1 }).lean();
    if (c) {
      st.companies.set(k, c);
      st.companyNames.set(String(c._id), c.name);
    }
    return c;
  }

  for (const [i, raw] of rows.entries()) {
    const r = raw && typeof raw === "object" ? raw : {};
    const rowNo = Number.isInteger(r.row) ? r.row : i + 1;
    const out = { row: rowNo, status: "create", message: "" };
    try {
      const firstName = clean(r.firstName).slice(0, 100);
      const lastName = clean(r.lastName).slice(0, 100);
      const email = clean(r.email).toLowerCase() || null;
      const phone = clean(r.phone) || null;
      const companyName = clean(r.company).slice(0, 200);
      const planName = clean(r.plan);
      const startDate = clean(r.startDate);
      const endDate = clean(r.endDate);
      if (!firstName && !lastName) throw new AppError("No name.", 422);
      if (!email && !normalizePhone(phone)) throw new AppError("No email or phone.", 422);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError(`"${email}" isn't a valid email.`, 422);
      if (startDate && !parseHkDate(startDate)) throw new AppError(`Start date "${startDate}" isn't a date (YYYY-MM-DD).`, 422);
      if (endDate && !parseHkDate(endDate)) throw new AppError(`End date "${endDate}" isn't a date (YYYY-MM-DD).`, 422);
      if (startDate && endDate && endDate < startDate) throw new AppError("The end date is before the start date.", 422);
      let plan = null;
      if (planName) {
        plan = planByName.get(key(planName));
        if (!plan) throw new AppError(`Plan "${planName}" not found. Plans: ${planList || "none yet"}.`, 422);
      }
      const seats = r.seats === undefined || r.seats === null || r.seats === "" ? 1 : Number(r.seats);
      if (!Number.isInteger(seats) || seats < 1 || seats > 500) throw new AppError("Seats must be a whole number from 1 to 500.", 422);
      const price = r.price === undefined || r.price === null || r.price === "" ? null : Number(r.price);
      if (price !== null && (!Number.isFinite(price) || price < 0)) throw new AppError("Price must be 0 or more.", 422);
      const hoursGiven = rowMeetingRoomHours(r.meetingRoomHours);
      const dayPassDays = rowDayPassDays(r.dayPassDays);

      /* 1. contact */
      let contact = await findContact(email, phone);
      let contactCreated = false;
      let changed = false;
      if (contact) {
        const id = String(contact._id);
        out.status = "update";
        if (!st.createdContacts.has(id) && !st.matchedContacts.has(id)) {
          st.matchedContacts.add(id);
          summary.contactsMatched += 1;
        }
        // Fill in only empty fields; never overwrite.
        const fill = {};
        if (!contact.email && email) fill.email = email;
        if (!contact.phone && phone) fill.phone = phone;
        if (!contact.lastName && lastName && (contact.firstName || "").toLowerCase() === firstName.toLowerCase()) fill.lastName = lastName;
        if (Object.keys(fill).length) {
          changed = true;
          if (!dryRun) await Contact.updateOne({ _id: contact._id, workspaceId }, { $set: fill });
          contact = { ...contact, ...fill };
        }
      } else {
        const doc = {
          _id: newId(), workspaceId, ownerId: user._id,
          firstName: firstName || lastName, lastName: firstName ? lastName : "",
          email: email || undefined, phone: phone || undefined, source: "Import", language: "en",
        };
        if (!dryRun) contact = (await Contact.create(doc)).toObject();
        else contact = { ...doc, companyId: null };
        contactCreated = true;
        out.status = "create";
        st.createdContacts.add(String(contact._id));
        summary.contactsCreated += 1;
      }
      remember(contact);
      out.contactId = String(contact._id);

      /* 2. company */
      let company = null;
      const messages = [];
      if (companyName) {
        company = await findCompany(companyName);
        if (company) {
          const id = String(company._id);
          if (!st.createdCompanies.has(id) && !st.matchedCompanies.has(id)) {
            st.matchedCompanies.add(id);
            summary.companiesMatched += 1;
          }
        } else {
          const doc = { _id: newId(), workspaceId, name: companyName, ownerId: user._id };
          company = dryRun ? doc : (await Company.create(doc)).toObject();
          st.companies.set(key(companyName), company);
          st.companyNames.set(String(company._id), company.name);
          st.createdCompanies.add(String(company._id));
          summary.companiesCreated += 1;
        }
        out.companyId = String(company._id);
        const current = contact.companyId?._id || contact.companyId || null;
        if (!current) {
          changed = true;
          if (!dryRun) await Contact.updateOne({ _id: contact._id, workspaceId }, { $set: { companyId: company._id } });
          contact = { ...contact, companyId: company._id };
          remember(contact);
        } else if (String(current) !== String(company._id)) {
          const at = st.companyNames.get(String(current)) || (await Company.findById(current).select("name").lean())?.name || "another company";
          messages.push(`Already at ${at}; membership added to ${company.name}.`);
        }
      }

      /* 3-4. plan and membership */
      let membershipCreated = false;
      let alreadyHas = false;
      if (!plan) { if (dayPassDays === null) messages.push("No plan: contact only"); }
      else {
        const startAt = startOf(startDate);
        const endAt = startOf(endDate);
        const holder = company ? { companyId: company._id } : { contactId: contact._id, companyId: null };
        const mKey = `${company ? `co:${company._id}` : `ct:${contact._id}`}:${plan._id}:${startDate}`;
        const exists = st.membershipKeys.has(mKey) || (await Membership.exists({ workspaceId, ...holder, planId: plan._id, startAt: startAt || null }));
        if (exists) {
          alreadyHas = true;
          messages.push("Already has this membership");
        } else {
          // 16 Dec: hours given in the row replace the rule (private office: 2 per desk; others: the plan's).
          const hours = hoursGiven ?? (plan.type === "private_office" ? seats * OFFICE_HOURS_PER_DESK : Number(plan.meetingRoomHours) || 0);
          const doc = {
            workspaceId, contactId: contact._id, companyId: company ? company._id : null, planId: plan._id,
            startAt: startAt || undefined, endAt: endAt || undefined,
            status: endDate && endDate < today ? "expired" : "active",
            monthlyValue: price ?? (Number(plan.price) || 0), currency: plan.currency || "HKD",
            seats, meetingRoomHours: hours,
            metadata: { source: "import", importedAt: new Date(), importedBy: String(user._id) },
          };
          if (!dryRun) {
            const m = await Membership.create(doc);
            out.membershipId = String(m._id);
            await syncAllowanceForMembership(workspaceId, { before: null, after: m.toObject(), userId: null });
          }
          st.membershipKeys.add(mKey);
          membershipCreated = true;
          summary.membershipsCreated += 1;
        }
      }

      /* 4b. day pass balance (16 Dec b) */
      let dayPassAdded = false;
      let dayPassAlreadySet = false;
      if (dayPassDays !== null) {
        const id = String(contact._id);
        const hasEntries = st.dayPassSet.has(id) || (!contactCreated && (await DayPassEntry.exists({ workspaceId, contactId: contact._id })));
        if (hasEntries) {
          dayPassAlreadySet = true;
          messages.push("Day pass balance already set; not changed.");
        } else if (dayPassDays > 0) {
          if (!dryRun) await importDayPassBalance(workspaceId, contact._id, dayPassDays, user);
          st.dayPassSet.add(id);
          dayPassAdded = true;
          messages.push(`Day pass balance: ${dayPassDays} day${dayPassDays === 1 ? "" : "s"}.`);
        }
      }

      /* 5. notes */
      // The same note is never added twice, so re-running the same file is safe.
      const noteText = clean(r.notes).slice(0, 5000);
      const noteKey = `${contact._id}|${noteText}`;
      const noteAdded = Boolean(noteText) && !st.notes.has(noteKey) &&
        (contactCreated || !(await Activity.exists({ workspaceId, type: "note", contactId: contact._id, body: noteText, "metadata.source": "import" })));
      if (noteAdded) {
        st.notes.add(noteKey);
        if (!dryRun)
          await Activity.create({ workspaceId, type: "note", userId: user._id, subject: "Note", body: noteText, contactId: contact._id, companyId: contact.companyId || undefined, occurredAt: new Date(), metadata: { source: "import" } });
      }

      // Nothing new for an existing contact: skip (re-running the same file only gives skips).
      const nothingNew = !contactCreated && !membershipCreated && !changed && !noteAdded && !dayPassAdded;
      // 16 Dec (b): a balance already set is reported as an update (with its message), never written again.
      if (nothingNew && dayPassAlreadySet) out.status = "update";
      else if (nothingNew) {
        out.status = "skip";
        const i = messages.indexOf("No plan: contact only");
        if (!alreadyHas && !plan) {
          if (i >= 0) messages.splice(i, 1, "Already in the CRM; nothing to add.");
          else messages.push("Already in the CRM; nothing to add.");
        }
        summary.skipped += 1;
      }
      if (!dryRun && !nothingNew && !st.timelined.has(String(contact._id))) {
        st.timelined.add(String(contact._id));
        await Activity.create({
          workspaceId, type: "import", userId: user._id, contactId: contact._id, companyId: contact.companyId || undefined,
          subject: "Imported from the members list", occurredAt: new Date(), metadata: { source: "member_import", row: rowNo },
        });
      }
      out.message = messages.join(" ");
    } catch (error) {
      if (!(error instanceof AppError)) console.error("[import] row failed:", error.message);
      out.status = "error";
      out.message = error instanceof AppError ? error.message : "This row could not be imported.";
      delete out.contactId;
      delete out.companyId;
      summary.errors += 1;
    }
    results.push(out);
  }
  return { dryRun, summary, results };
}
