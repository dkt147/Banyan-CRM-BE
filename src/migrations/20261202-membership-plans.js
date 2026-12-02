/*
 * Banyan's membership plans (2 Dec). Per workspace, creates each plan below unless a plan with the same
 * name already exists (any status; "-" and "–" count as the same). Existing plans, including the
 * inactive "TEST QA" ones, are never changed.
 * Descriptions as agreed on 2 Dec (production got them through 20261202b-membership-plan-descriptions).
 * All: currency HKD, billingInterval monthly, isActive true. Descriptions follow banyanworkspace.com
 * (coworking-desks, virtual-office and serviced-offices pages, read 2 Dec 2026).
 * Private Office: price and hours are set on each membership (both 0 on the plan).
 */
import { MembershipPlan } from "../models/MembershipPlan.js";
import { Workspace } from "../models/Workspace.js";

export const id = "20261202-membership-plans";

export const PLANS = [
  { name: "Hot Desk – Part time", type: "membership", price: 2488, meetingRoomHours: 1,
    description: "Up to 14 days a month, 1 h meeting room, 200 prints, mail handling" },
  { name: "Hot Desk – Full time", type: "membership", price: 3288, meetingRoomHours: 1,
    description: "Unlimited 24/7 access, 1 h meeting room, 200 prints, mail handling" },
  { name: "Dedicated Desk", type: "membership", price: 4000, meetingRoomHours: 4,
    description: "Own desk, 24/7, 4 h meeting room, 200 prints, mail handling, lockable drawer" },
  { name: "Virtual Office – Address", type: "virtual_office", price: 200, meetingRoomHours: 0,
    description: "Business address, mail handling; 12-month minimum" },
  { name: "Virtual Office – Business", type: "virtual_office", price: 800, meetingRoomHours: 0,
    description: "Address plus local phone number and call handling" },
  { name: "Virtual Office – Presence", type: "virtual_office", price: 1588, meetingRoomHours: 4,
    description: "Business plus 4 h meeting room and priority front desk" },
  { name: "Private Office", type: "private_office", price: 0, meetingRoomHours: 0,
    description: "Priced per quote; set price and meeting room hours (2 h per desk) on each membership" },
];

const key = (name) => String(name || "").replace(/[–—-]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();

export async function up({ apply, log }) {
  const workspaces = await Workspace.find({}).select("_id name").lean();
  for (const ws of workspaces) {
    const existing = await MembershipPlan.find({ workspaceId: ws._id }).select("name isActive").lean();
    const have = new Set(existing.map((p) => key(p.name)));
    log(`workspace "${ws.name}" (${ws._id}): ${existing.length} existing plan(s)${existing.length ? ": " + existing.map((p) => `${p.name}${p.isActive === false ? " (inactive)" : ""}`).join(", ") : ""}`);
    for (const plan of PLANS) {
      if (have.has(key(plan.name))) { log(`  skip    ${plan.name} (exists)`); continue; }
      if (apply) await MembershipPlan.create({ ...plan, workspaceId: ws._id, currency: "HKD", billingInterval: "monthly", isActive: true });
      log(`  ${apply ? "created" : "create "} ${plan.name.padEnd(26)} ${plan.type.padEnd(15)} HK$${String(plan.price).padStart(5)}  ${plan.meetingRoomHours} h`);
    }
  }
}

export async function down({ apply, log }) {
  const { Membership } = await import("../models/Membership.js");
  const plans = await MembershipPlan.find({ name: { $in: PLANS.map((p) => p.name) } }).select("_id name").lean();
  for (const p of plans) {
    if (await Membership.exists({ planId: p._id })) { log(`  keep ${p.name} (used by memberships)`); continue; }
    if (apply) await MembershipPlan.deleteOne({ _id: p._id });
    log(`  ${apply ? "removed" : "would remove"} ${p.name}`);
  }
}
