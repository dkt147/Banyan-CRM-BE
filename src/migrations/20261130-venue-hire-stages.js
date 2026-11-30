/*
 * Venue Hire stages (round 30 Nov, C). Per workspace, in the pipeline with key "venue-hire":
 *   1. Deals on "Quote" move to "Quote Sent" with direct writes, so no automation, follow-up task or
 *      email fires. One timeline Activity per deal: "Stage: Quote → Quote Sent (stages merged)".
 *   2. "Quote" is deactivated (isActive: false), not deleted.
 *   3. Sort orders: active stages in their current order (sortOrder, then _id), with Quote Sent in
 *      Quote's place, numbered 0, 1, 2, ...
 *   4. "Deposit": isClosedWon true and probability 100; any other won stage in the pipeline is unset.
 * The report lists deal numbers and titles only (no emails or phone numbers).
 * Idempotent: a second run finds nothing on Quote and consecutive sort orders.
 */
import { Activity } from "../models/Activity.js";
import { Deal } from "../models/Deal.js";
import { Pipeline } from "../models/Pipeline.js";
import { PipelineStage } from "../models/PipelineStage.js";
import { Workspace } from "../models/Workspace.js";

export const id = "20261130-venue-hire-stages";

const byKeyOrName = (stages, key, nameRx) => stages.find((s) => s.key === key) || stages.find((s) => nameRx.test(String(s.name || "").trim()));
const order = (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || String(a._id).localeCompare(String(b._id));

export async function up({ apply, log }) {
  const pipelines = await Pipeline.find({ key: "venue-hire" }).select("_id workspaceId name").lean();
  if (!pipelines.length) log("no pipeline with key venue-hire: nothing to do");
  for (const pipeline of pipelines) {
    log(`pipeline "${pipeline.name}" (${pipeline._id})`);
    const stages = await PipelineStage.find({ workspaceId: pipeline.workspaceId, pipelineId: pipeline._id }).lean();
    const quote = byKeyOrName(stages, "quote", /^quote$/i);
    const quoteSent = byKeyOrName(stages, "quote-sent", /^quote sent$/i);
    const deposit = byKeyOrName(stages, "deposit", /^deposit$/i);
    if (!quoteSent) { log("  REVIEW: no \"Quote Sent\" stage; skipped this pipeline"); continue; }
    if (!quoteSent.isActive) { log("  REVIEW: \"Quote Sent\" is inactive; skipped this pipeline"); continue; }

    // 1. Deals on Quote -> Quote Sent.
    const deals = quote ? await Deal.find({ workspaceId: pipeline.workspaceId, stageId: quote._id }).select("dealNumber title ownerId contactId companyId").lean() : [];
    log(`  ${apply ? "moved" : "would move"} ${deals.length} deal(s) from "Quote" to "Quote Sent"${deals.length ? ":" : ""}`);
    for (const d of deals) log(`    - ${d.dealNumber || d._id}: ${d.title || "(no title)"}`);
    if (apply && deals.length) {
      const now = new Date();
      const fallbackUser = (await Workspace.findById(pipeline.workspaceId).select("createdBy").lean())?.createdBy;
      await Deal.collection.updateMany(
        { workspaceId: pipeline.workspaceId, stageId: quote._id },
        { $set: { stageId: quoteSent._id, stageChangedAt: now } },
      );
      const activities = deals
        .filter((d) => d.ownerId || fallbackUser)
        .map((d) => ({
          workspaceId: pipeline.workspaceId, userId: d.ownerId || fallbackUser, type: "deal_updated",
          subject: "Stage: Quote → Quote Sent (stages merged)",
          dealId: d._id, contactId: d.contactId || undefined, companyId: d.companyId || undefined,
          occurredAt: now,
          metadata: {
            trigger: "migration", migration: id,
            changed: ["stageId"],
            changes: [{ field: "stageId", label: "Stage", from: quote.name, to: quoteSent.name }],
          },
        }));
      if (activities.length) await Activity.insertMany(activities);
    }

    // 2. Deactivate Quote.
    if (quote?.isActive) {
      if (apply) await PipelineStage.collection.updateOne({ _id: quote._id }, { $set: { isActive: false } });
      log(`  ${apply ? "deactivated" : "would deactivate"} "Quote"`);
    } else log(`  "Quote" ${quote ? "already inactive" : "not found"}`);

    // 3. Sort orders.
    const active = stages.filter((s) => s.isActive).sort(order);
    const list = [];
    for (const s of active) {
      if (String(s._id) === String(quoteSent._id)) continue;
      if (quote && String(s._id) === String(quote._id)) list.push(quoteSent);
      else list.push(s);
    }
    if (!list.some((s) => String(s._id) === String(quoteSent._id))) list.splice(active.findIndex((s) => String(s._id) === String(quoteSent._id)), 0, quoteSent);
    log(`  sort order (old → new):`);
    for (const [i, s] of list.entries()) {
      const flag = s.isClosedWon || (deposit && String(s._id) === String(deposit._id)) ? " [won]" : "";
      log(`    ${String(s.name).padEnd(24)} ${String(s.sortOrder ?? "-").padStart(2)} → ${i}${flag}`);
      if (apply && s.sortOrder !== i) await PipelineStage.collection.updateOne({ _id: s._id }, { $set: { sortOrder: i } });
    }
    if (quote?.isActive) log(`    ${String(quote.name).padEnd(24)} ${String(quote.sortOrder ?? "-").padStart(2)} → inactive`);

    // 4. Deposit is the only won stage, at 100%.
    if (!deposit) { log("  REVIEW: no \"Deposit\" stage found"); continue; }
    if (!deposit.isClosedWon || deposit.probability !== 100) {
      if (apply) await PipelineStage.collection.updateOne({ _id: deposit._id }, { $set: { isClosedWon: true, isClosedLost: false, probability: 100 } });
      log(`  ${apply ? "set" : "would set"} "Deposit": won, probability ${deposit.probability ?? 0} → 100`);
    } else log(`  "Deposit" already won at 100%`);
    const otherWon = stages.filter((s) => s.isClosedWon && String(s._id) !== String(deposit._id));
    for (const s of otherWon) {
      if (apply) await PipelineStage.collection.updateOne({ _id: s._id }, { $set: { isClosedWon: false } });
      log(`  ${apply ? "unset" : "would unset"} won on "${s.name}"`);
    }
  }
}

export async function down({ log }) {
  log("no automatic down: re-activate \"Quote\" and move deals back by hand if needed (activities record the moved deals)");
}
