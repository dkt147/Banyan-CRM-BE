/*
 * Round 9 Dec:
 *  1. Indexes: Application (new), Document (applicationId), Contact (referral code unique per
 *     workspace; referredBy), CalendarEvent (tours).
 *  2. Tours without a tour status (D1): done if startAt has passed, otherwise confirmed; source "crm";
 *     interest copied from metadata.interest ("Log a tour", 8 Dec) when valid.
 *  3. Default templates for the new manual suggested messages (G): "Tour confirmation" (follow_up),
 *     "Virtual Office welcome" and "Virtual Office: documents needed" (virtual_office), linked to their
 *     rule. Existing templates with those names are left alone. Nothing is sent.
 * Counts only in the log, no names.
 */
import { Application } from "../models/Application.js";
import { CalendarEvent } from "../models/CalendarEvent.js";
import { Contact } from "../models/Contact.js";
import { Document } from "../models/Document.js";
import { Template } from "../models/Template.js";
import { Workspace } from "../models/Workspace.js";
import { PROMPT_RULES } from "../services/prompts.service.js";
import { TOUR_INTERESTS, TOUR_STATUSES } from "../services/tours.service.js";

export const id = "20261209-round";
const SIGN = "\n\nBest wishes,\nThe Banyan team";
const NEW_KINDS = ["tour_confirmation", "vo_welcome", "vo_documents_needed"];

export async function up({ apply, log }) {
  for (const Model of [Application, Document, Contact, CalendarEvent]) {
    if (apply) await Model.createIndexes();
    log(`${apply ? "created" : "would create"} missing indexes for ${Model.collection.collectionName}`);
  }

  const now = new Date();
  const tours = await CalendarEvent.find({ type: "tour" }).select("status startAt source interest metadata").lean();
  let done = 0, confirmed = 0, sourced = 0, interest = 0;
  for (const t of tours) {
    const set = {};
    if (!TOUR_STATUSES.includes(t.status)) {
      set.status = t.status === "cancelled" ? "cancelled" : new Date(t.startAt) < now ? "done" : "confirmed";
      if (set.status === "done") done += 1;
      if (set.status === "confirmed") confirmed += 1;
    }
    if (!t.source) { set.source = "crm"; sourced += 1; }
    if (!t.interest && TOUR_INTERESTS.includes(t.metadata?.interest)) { set.interest = t.metadata.interest; interest += 1; }
    if (apply && Object.keys(set).length) await CalendarEvent.updateOne({ _id: t._id }, { $set: set });
  }
  log(`tours: ${tours.length} in total; ${apply ? "set" : "would set"} ${done} to done, ${confirmed} to confirmed, source "crm" on ${sourced}, interest on ${interest}`);

  const workspaces = await Workspace.find({}).select("_id name createdBy settings").lean();
  for (const ws of workspaces) {
    const prompts = { ...(ws.settings?.prompts || {}) };
    let created = 0, linked = 0;
    for (const kind of NEW_KINDS) {
      const rule = PROMPT_RULES[kind];
      let template = await Template.findOne({ workspaceId: ws._id, name: rule.label }).select("_id").lean();
      if (!template) {
        created += 1;
        if (apply)
          template = await Template.create({
            workspaceId: ws._id, name: rule.label, category: rule.category,
            subject: rule.builtin.subject, body: rule.builtin.body + SIGN, isActive: true, createdBy: ws.createdBy,
          });
      }
      if (!prompts[kind]?.templateId) {
        linked += 1;
        if (template) prompts[kind] = { ...(prompts[kind] || {}), templateId: String(template._id) };
      }
    }
    if (apply && linked) await Workspace.updateOne({ _id: ws._id }, { $set: { "settings.prompts": prompts } });
    log(`workspace "${ws.name}": ${apply ? "created" : "would create"} ${created} template(s), ${apply ? "linked" : "would link"} ${linked} rule(s) to their template`);
  }
}

export async function down({ apply, log }) {
  log(`${apply ? "kept" : "would keep"} tour statuses, templates and indexes (the code reads both old and new tour statuses)`);
}
