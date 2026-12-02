/*
 * Plan descriptions as agreed on 2 Dec. 20261202-membership-plans had already created the plans with
 * longer site-based texts, and re-running it skips existing names, so this sets the agreed texts.
 * A description is only changed while it still holds the text 20261202 wrote (or is empty), so edits
 * made in the CRM since are kept. Nothing else on the plans is touched.
 */
import { MembershipPlan } from "../models/MembershipPlan.js";
import { PLANS } from "./20261202-membership-plans.js";

export const id = "20261202b-membership-plan-descriptions";

// The texts 20261202-membership-plans first wrote (before the agreed wording).
const FIRST_TEXTS = {
  "Hot Desk – Part time": "Up to 14 days a month, 1 h meeting room, 200 prints, mail handling",
  "Hot Desk – Full time": "Unlimited 24/7 access, 1 h meeting room, 200 prints, mail handling, month to month",
  "Dedicated Desk": "Your own desk with a lockable drawer, unlimited 24/7 access, 4 h meeting room, 200 prints, mail handling",
  "Virtual Office – Address": "Registered business address, mail receiving and alerts, scan, pickup or courier forwarding",
  "Virtual Office – Business": "Everything in Address, plus a dedicated local number and call handling (forwarding, transfers, alerts)",
  "Virtual Office – Presence": "Everything in Business, plus 4 h meeting room a month and priority front-desk support",
  "Private Office": "Private suite with 24/7 access, meeting room allowance, mail handling and business address. Price and hours are set on each membership",
};

export async function up({ apply, log }) {
  for (const plan of PLANS) {
    const rows = await MembershipPlan.find({ name: plan.name }).select("_id workspaceId description").lean();
    if (!rows.length) { log(`  not found  ${plan.name}`); continue; }
    for (const row of rows) {
      const current = row.description || "";
      if (current === plan.description) { log(`  ok         ${plan.name}`); continue; }
      if (current && current !== FIRST_TEXTS[plan.name]) { log(`  REVIEW: ${plan.name} was edited in the CRM; kept: "${current}"`); continue; }
      if (apply) await MembershipPlan.collection.updateOne({ _id: row._id }, { $set: { description: plan.description, updatedAt: new Date() } });
      log(`  ${apply ? "updated" : "update "}    ${plan.name}: "${plan.description}"`);
    }
  }
}

export async function down({ apply, log }) {
  for (const plan of PLANS) {
    const first = FIRST_TEXTS[plan.name];
    if (!first || first === plan.description) continue;
    const r = apply ? await MembershipPlan.collection.updateMany({ name: plan.name, description: plan.description }, { $set: { description: first } }) : null;
    log(`  ${apply ? `restored ${r.modifiedCount}` : "would restore"} ${plan.name}`);
  }
}
