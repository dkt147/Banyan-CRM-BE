/*
 * Venue Hire stages (round 30 Nov, C, order confirmed 2 Dec). Per workspace, pipeline key "venue-hire":
 *   1. Active stages, in this order, sort orders 0..7 and these probabilities:
 *        Enquiry 10, Availability Confirmed 20, Viewing 30, Quote Sent 40, Event Confirmed 60,
 *        Agreement Signed 70, Deposit Invoice Sent 80, Deposit Received 100
 *   2. "Deposit Received" is the only won stage (isClosedWon true); won is off on every other stage.
 *   3. "Quote", "Agreement" and "Deposit" are deactivated (isActive: false), not deleted.
 *   4. Deals on a deactivated stage move to its replacement with direct writes, so no automation,
 *      follow-up task or email fires:  Quote -> Quote Sent, Agreement -> Agreement Signed,
 *      Deposit -> Deposit Received. One timeline Activity per moved deal: "Stage: X → Y (stages merged)".
 * Stage follow-up settings (e.g. Quote Sent's) are left as they are.
 * The report lists deal numbers and titles only (no emails or phone numbers).
 * Idempotent: a second run moves nothing and changes nothing.
 */
import { Activity } from "../models/Activity.js";
import { Deal } from "../models/Deal.js";
import { Pipeline } from "../models/Pipeline.js";
import { PipelineStage } from "../models/PipelineStage.js";
import { Workspace } from "../models/Workspace.js";

export const id = "20261130-venue-hire-stages";

export const ORDER = [
  ["enquiry", "Enquiry", 10],
  ["availability-confirmed", "Availability Confirmed", 20],
  ["viewing", "Viewing", 30],
  ["quote-sent", "Quote Sent", 40],
  ["event-confirmed", "Event Confirmed", 60],
  ["agreement-signed", "Agreement Signed", 70],
  ["deposit-invoice-sent", "Deposit Invoice Sent", 80],
  ["deposit-received", "Deposit Received", 100],
];
const WON_KEY = "deposit-received";
export const MERGES = [
  ["quote", "Quote", "quote-sent"],
  ["agreement", "Agreement", "agreement-signed"],
  ["deposit", "Deposit", "deposit-received"],
];

const norm = (s) => String(s || "").trim().toLowerCase();
const find = (stages, key, name) => stages.find((s) => s.key === key) || stages.find((s) => norm(s.name) === norm(name));

export async function up({ apply, log }) {
  const pipelines = await Pipeline.find({ key: "venue-hire" }).select("_id workspaceId name").lean();
  if (!pipelines.length) log("no pipeline with key venue-hire: nothing to do");
  for (const pipeline of pipelines) {
    log(`pipeline "${pipeline.name}" (${pipeline._id})`);
    const stages = await PipelineStage.find({ workspaceId: pipeline.workspaceId, pipelineId: pipeline._id }).lean();
    const ordered = ORDER.map(([key, name, probability]) => ({ stage: find(stages, key, name), key, name, probability }));
    const missing = ordered.filter((o) => !o.stage).map((o) => o.name);
    if (missing.length) { log(`  REVIEW: missing stage(s) ${missing.join(", ")}; skipped this pipeline`); continue; }
    const byKey = Object.fromEntries(ordered.map((o) => [o.key, o.stage]));
    const merges = MERGES.map(([key, name, toKey]) => ({ from: find(stages, key, name), to: byKey[toKey] })).filter((m) => m.from);

    // 1. Deals on merged stages.
    const now = new Date();
    const fallbackUser = apply ? (await Workspace.findById(pipeline.workspaceId).select("createdBy").lean())?.createdBy : null;
    let movedTotal = 0;
    for (const { from, to } of merges) {
      const deals = await Deal.find({ workspaceId: pipeline.workspaceId, stageId: from._id }).select("dealNumber title ownerId contactId companyId").lean();
      movedTotal += deals.length;
      log(`  ${apply ? "moved" : "would move"} ${deals.length} deal(s) from "${from.name}" to "${to.name}"${deals.length ? ":" : ""}`);
      for (const d of deals) log(`    - #${d.dealNumber || d._id}: ${d.title || "(no title)"}`);
      if (!apply || !deals.length) continue;
      await Deal.collection.updateMany(
        { workspaceId: pipeline.workspaceId, _id: { $in: deals.map((d) => d._id) } },
        { $set: { stageId: to._id, stageChangedAt: now } },
      );
      const activities = deals.filter((d) => d.ownerId || fallbackUser).map((d) => ({
        workspaceId: pipeline.workspaceId, userId: d.ownerId || fallbackUser, type: "deal_updated",
        subject: `Stage: ${from.name} → ${to.name} (stages merged)`,
        dealId: d._id, contactId: d.contactId || undefined, companyId: d.companyId || undefined,
        occurredAt: now, createdAt: now, updatedAt: now,
        metadata: { trigger: "migration", migration: id, changed: ["stageId"], changes: [{ field: "stageId", label: "Stage", from: from.name, to: to.name }] },
      }));
      if (activities.length) await Activity.collection.insertMany(activities);
    }
    log(`  deals moved in total: ${movedTotal}`);

    // 2. Order, probability, won flag for the kept stages.
    log(`  stages (sort order old → new, probability old → new, won):`);
    for (const [i, o] of ordered.entries()) {
      const s = o.stage;
      const won = o.key === WON_KEY;
      const set = {};
      if (s.sortOrder !== i) set.sortOrder = i;
      if (s.probability !== o.probability) set.probability = o.probability;
      if (Boolean(s.isClosedWon) !== won) set.isClosedWon = won;
      if (won && s.isClosedLost) set.isClosedLost = false;
      if (s.isActive === false) set.isActive = true;
      log(`    ${String(s.name).padEnd(22)} ${String(s.sortOrder ?? "-").padStart(2)} → ${i}   ${String(s.probability ?? 0).padStart(3)} → ${String(o.probability).padStart(3)}${won ? "   [won]" : ""}${s.isActive === false ? "   (re-activated)" : ""}`);
      if (apply && Object.keys(set).length) await PipelineStage.collection.updateOne({ _id: s._id }, { $set: set });
    }

    // 3. Deactivate merged stages; won off.
    for (const { from } of merges) {
      const set = {};
      if (from.isActive !== false) set.isActive = false;
      if (from.isClosedWon) set.isClosedWon = false;
      log(`    ${String(from.name).padEnd(22)} ${Object.keys(set).length ? `${apply ? "" : "would be "}${[set.isActive === false && "deactivated", set.isClosedWon === false && "won off"].filter(Boolean).join(", ")}` : "already inactive"}`);
      if (apply && Object.keys(set).length) await PipelineStage.collection.updateOne({ _id: from._id }, { $set: set });
    }

    // Anything else in the pipeline: won off, and flag active stages outside the agreed order.
    const known = new Set([...ordered.map((o) => String(o.stage._id)), ...merges.map((m) => String(m.from._id))]);
    for (const s of stages.filter((x) => !known.has(String(x._id)))) {
      if (s.isClosedWon) {
        if (apply) await PipelineStage.collection.updateOne({ _id: s._id }, { $set: { isClosedWon: false } });
        log(`    ${s.name}: ${apply ? "won off" : "would turn won off"}`);
      }
      if (s.isActive !== false) log(`  REVIEW: active stage "${s.name}" is not in the agreed order; left unchanged`);
    }
  }
}

export async function down({ log }) {
  log("no automatic down: re-activate stages and move deals back by hand if needed (activities record the moved deals)");
}
