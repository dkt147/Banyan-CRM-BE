/*
 * Meeting-room allowance follows memberships (round 30 Nov, A2).
 *   Holder: the company when the membership has a companyId (team membership), otherwise the contact.
 *   After a membership is created, updated or deleted, for each holder touched (old and new):
 *     - if no membership of the holder (any status) has meetingRoomHours > 0: leave the allowance alone
 *       (allowances set by hand stay), unless the membership as it was before this change had hours
 *       for this holder (deleted, moved or set to 0: then the sum may drop to 0);
 *     - otherwise allowance = sum of meetingRoomHours over its active, trial and paused memberships.
 *   A change is logged on the holder's timeline. The credit ledger is never touched.
 */
import { Activity } from "../models/Activity.js";
import { Company } from "../models/Company.js";
import { Contact } from "../models/Contact.js";
import { Membership } from "../models/Membership.js";
import { MembershipPlan } from "../models/MembershipPlan.js";

export const LIVE_STATUSES = ["active", "trial", "paused"];

const idOf = (v) => (v && typeof v === "object" && v._id ? v._id : v) || null;

/** { kind: "company" | "contact", id } or null. */
export function holderOf(membership) {
  if (!membership) return null;
  const companyId = idOf(membership.companyId);
  if (companyId) return { kind: "company", id: companyId };
  const contactId = idOf(membership.contactId);
  return contactId ? { kind: "contact", id: contactId } : null;
}

const fmt = (h) => `${Number.isInteger(h) ? h : h.toFixed(1)} h`;

async function membershipLabel(membership) {
  const planId = idOf(membership?.planId);
  if (planId) {
    const plan = await MembershipPlan.findById(planId).select("name").lean();
    if (plan?.name) return plan.name;
  }
  return membership?.memberCode || null;
}

async function syncHolder(workspaceId, holder, { userId, membership, hadHours = false }) {
  const filter = holder.kind === "company" ? { workspaceId, companyId: holder.id } : { workspaceId, contactId: holder.id, companyId: null };
  const all = await Membership.find(filter).select("status meetingRoomHours").lean();
  // hadHours: the membership as it was before this change gave this holder hours (deleted, moved, or set to 0).
  if (!hadHours && !all.some((m) => Number(m.meetingRoomHours) > 0)) return null;
  const after = all.filter((m) => LIVE_STATUSES.includes(m.status)).reduce((s, m) => s + (Number(m.meetingRoomHours) || 0), 0);
  const Model = holder.kind === "company" ? Company : Contact;
  const doc = await Model.findOne({ _id: holder.id, workspaceId }).select("meetingRoomCreditHours").lean();
  if (!doc) return null;
  const before = Number(doc.meetingRoomCreditHours) || 0;
  if (before === after) return null;
  await Model.updateOne({ _id: holder.id, workspaceId }, { $set: { meetingRoomCreditHours: after } });
  const label = await membershipLabel(membership);
  if (userId) {
    await Activity.create({
      workspaceId, userId,
      type: holder.kind === "company" ? "company_updated" : "contact_updated",
      subject: `Meeting room allowance: ${fmt(before)} → ${fmt(after)}${label ? ` (membership ${label})` : ""}`,
      ...(holder.kind === "company" ? { companyId: holder.id } : { contactId: holder.id }),
      metadata: {
        trigger: "membership",
        membershipId: membership?._id,
        before, after,
        changed: ["meetingRoomCreditHours"],
        changes: [{ field: "meetingRoomCreditHours", label: "Meeting room credits (h/month)", from: fmt(before), to: fmt(after) }],
      },
    }).catch((error) => console.error("[membership-allowance] activity failed:", error.message));
  }
  return { holder: holder.kind, id: holder.id, before, after };
}

/**
 * Called after a membership changes. `before` / `after` are the membership before and after (null on
 * create / delete). Never throws: a failed sync must not undo the membership save.
 */
export async function syncAllowanceForMembership(workspaceId, { before = null, after = null, userId = null } = {}) {
  const holders = [holderOf(before), holderOf(after)].filter(Boolean);
  const seen = new Set();
  const results = [];
  for (const holder of holders) {
    const key = `${holder.kind}:${holder.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const prev = holderOf(before);
      const hadHours = Boolean(prev && `${prev.kind}:${prev.id}` === key && Number(before.meetingRoomHours) > 0);
      const r = await syncHolder(workspaceId, holder, { userId, membership: after || before, hadHours });
      if (r) results.push(r);
    } catch (error) {
      console.error("[membership-allowance] sync failed:", error.message);
    }
  }
  return results;
}
