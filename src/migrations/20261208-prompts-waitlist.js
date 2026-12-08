/*
 * Round 8 Dec: indexes for the new collections (Prompt, WaitlistEntry). Additive only; nothing is
 * changed in existing data. The report also previews what the suggested-message rules would create
 * today (counts per kind only, no names), without creating anything: the hourly job does that.
 */
import { Prompt } from "../models/Prompt.js";
import { WaitlistEntry } from "../models/WaitlistEntry.js";
import { Workspace } from "../models/Workspace.js";
import { automaticRenewalEmails, runPromptRules } from "../services/prompts.service.js";

export const id = "20261208-prompts-waitlist";

export async function up({ apply, log }) {
  for (const Model of [Prompt, WaitlistEntry]) {
    if (apply) await Model.createIndexes();
    log(`${apply ? "created" : "would create"} indexes for ${Model.collection.collectionName}`);
  }
  const workspaces = await Workspace.find({}).select("_id name settings").lean();
  for (const ws of workspaces) {
    const preview = await runPromptRules(ws._id, { dryRun: true });
    const parts = Object.entries(preview.created).map(([kind, n]) => `${kind} ${n}`).join(", ");
    log(`workspace "${ws.name}": suggested messages the rules would create today (${preview.today}): ${parts || "none"}; open ones to expire: ${preview.expired}`);
    log(`  automatic Virtual Office renewal emails: ${automaticRenewalEmails(ws.settings || {}) ? "on" : "off (the renewal suggestion replaces them)"}`);
  }
}

export async function down({ apply, log }) {
  log(`${apply ? "kept" : "would keep"} prompts and waitlistentries indexes (dropping them is not needed to revert)`);
}
