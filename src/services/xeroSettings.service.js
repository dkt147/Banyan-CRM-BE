/*
 * Xero: a sales account per type of sale (9 Dec, A).
 *
 *  - Codes live on Workspace.settings.xero = { accountCodes: { <revenueType>: "<code>" }, defaultAccountCode }.
 *    accountCodes.other and defaultAccountCode mean the same and are kept in sync.
 *  - When Xero is connected, saved codes are checked against the tenant's ACTIVE REVENUE accounts.
 *  - The invoice push (xero.controller.js syncXeroInvoice) resolves the type, then the code:
 *    accountCodes[type] -> defaultAccountCode -> env.XERO_SALES_ACCOUNT_CODE -> 409.
 *  - Reads from Xero only (GET /Accounts); nothing here writes to Xero.
 */
import { env } from "../config/env.js";
import { Booking } from "../models/Booking.js";
import { Deal } from "../models/Deal.js";
import { Integration } from "../models/Integration.js";
import { Membership } from "../models/Membership.js";
import { MembershipPlan } from "../models/MembershipPlan.js";
import { Workspace } from "../models/Workspace.js";
import { AppError } from "../utils/AppError.js";
import { REVENUE_TYPES, REVENUE_TYPE_KEYS } from "../utils/revenueTypes.js";
import { getConnectedIntegration, getProviderAccessToken, providerJson } from "./providerApi.service.js";
import { isDayPassProduct } from "../utils/productTypes.js";

const XERO_API = "https://api.xero.com/api.xro/2.0";
const CODE = /^[A-Za-z0-9]{1,10}$/;
const CACHE_MS = 10 * 60 * 1000;
const accountCache = new Map(); // workspaceId -> { at, items }

export const revenueLabel = (type) => REVENUE_TYPES[type] || REVENUE_TYPES.other;

async function xeroIntegration(workspaceId) {
  return Integration.findOne({ workspaceId, provider: "xero", status: "connected" }).lean();
}
const isConnected = (integration) => Boolean(integration && integration.accessTokenEncrypted);

function storedSettings(settings) {
  const x = settings?.xero || {};
  const accountCodes = {};
  for (const k of REVENUE_TYPE_KEYS) if (x.accountCodes?.[k]) accountCodes[k] = String(x.accountCodes[k]);
  const defaultAccountCode = x.defaultAccountCode || accountCodes.other || null;
  if (defaultAccountCode && !accountCodes.other) accountCodes.other = defaultAccountCode;
  return { accountCodes, defaultAccountCode };
}

export async function xeroAccountSettings(workspaceId) {
  const ws = await Workspace.findById(workspaceId).select("settings").lean();
  return storedSettings(ws?.settings);
}

/** GET /integrations/xero/settings */
export async function getXeroSettings(workspaceId) {
  const integration = await xeroIntegration(workspaceId);
  const { accountCodes, defaultAccountCode } = await xeroAccountSettings(workspaceId);
  return {
    connected: isConnected(integration),
    organisationName: isConnected(integration) ? integration.config?.tenantName || integration.accountName || null : null,
    accountCodes,
    defaultAccountCode,
    taxType: env.XERO_DEFAULT_TAX_TYPE || null,
  };
}

/** Xero GET /Accounts where Class=="REVENUE" -> [{ code, name, type, status }], cached 10 minutes. */
export async function listXeroAccounts(workspaceId, { fresh = false } = {}) {
  const integration = await xeroIntegration(workspaceId);
  if (!isConnected(integration)) throw new AppError("Xero isn't connected. Connect it under Settings → Integrations first.", 409, "XERO_NOT_CONNECTED");
  const key = String(workspaceId);
  const hit = accountCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return { items: hit.items };
  const connected = await getConnectedIntegration(workspaceId, "xero");
  const token = await getProviderAccessToken(workspaceId, "xero");
  const tenantId = connected.config?.tenantId || connected.externalAccountId || env.XERO_TENANT_ID;
  if (!tenantId) throw new AppError("Xero tenant ID is missing. Reconnect Xero.", 409, "XERO_TENANT_REQUIRED");
  const query = new URLSearchParams({ where: 'Class=="REVENUE"' });
  const data = await providerJson(
    `${XERO_API}/Accounts?${query}`,
    { method: "GET", headers: { Authorization: `Bearer ${token}`, "xero-tenant-id": tenantId, Accept: "application/json" } },
    "Xero",
  );
  const items = (data?.Accounts || [])
    .filter((a) => a.Code)
    .map((a) => ({ code: String(a.Code), name: a.Name || "", type: a.Type || null, status: a.Status || null }))
    .sort((a, b) => a.code.localeCompare(b.code));
  accountCache.set(key, { at: Date.now(), items });
  return { items };
}
export const clearXeroAccountCache = () => accountCache.clear();

const blank = (v) => v === null || v === undefined || v === "";
const invalid = (message, details) => new AppError(message, 400, "INVALID_SETTINGS", details);

/** PATCH /integrations/xero/settings { accountCodes, defaultAccountCode } -> { before, after } */
export async function updateXeroSettings(workspaceId, body = {}) {
  const ws = await Workspace.findById(workspaceId).select("settings");
  if (!ws) throw new AppError("Workspace not found.", 404, "NOT_FOUND");
  const before = storedSettings(ws.settings);
  const next = { ...before.accountCodes };

  if (body.accountCodes !== undefined) {
    if (!body.accountCodes || typeof body.accountCodes !== "object" || Array.isArray(body.accountCodes))
      throw invalid("accountCodes must be an object of sale type → account code.");
    for (const [k, v] of Object.entries(body.accountCodes)) {
      if (!REVENUE_TYPE_KEYS.includes(k)) throw invalid(`"${k}" isn't a sale type. Use: ${REVENUE_TYPE_KEYS.join(", ")}.`);
      if (blank(v)) delete next[k];
      else if (!CODE.test(String(v).trim())) throw invalid(`The code for ${revenueLabel(k)} must be 1–10 letters or digits.`);
      else next[k] = String(v).trim();
    }
  }
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  let fallback = next.other || null;
  if (has("defaultAccountCode")) {
    const v = body.defaultAccountCode;
    if (blank(v)) fallback = null;
    else if (!CODE.test(String(v).trim())) throw invalid("The default account code must be 1–10 letters or digits.");
    else fallback = String(v).trim();
  }
  // other and defaultAccountCode are the same setting. When both are sent and differ, defaultAccountCode wins.
  if (has("defaultAccountCode")) {
    if (fallback) next.other = fallback;
    else delete next.other;
  } else fallback = next.other || null;

  const integration = await xeroIntegration(workspaceId);
  if (isConnected(integration)) {
    const { items } = await listXeroAccounts(workspaceId);
    const ok = new Set(items.filter((a) => a.status === "ACTIVE").map((a) => a.code));
    const bad = [...new Set(Object.values(next))].filter((code) => !ok.has(code));
    if (bad.length)
      throw new AppError(
        `${bad.join(", ")} ${bad.length > 1 ? "aren't active sales accounts" : "isn't an active sales account"} in Xero.`,
        422,
        "INVALID_ACCOUNT_CODE",
        { codes: bad },
      );
  }
  ws.settings = { ...(ws.settings || {}), xero: { ...(ws.settings?.xero || {}), accountCodes: next, defaultAccountCode: fallback } };
  ws.markModified("settings");
  await ws.save();
  return { before, after: storedSettings(ws.settings) };
}

/* ---------- resolving an invoice's sale type ---------- */
const PLAN_TYPE = { private_office: "private_office", virtual_office: "additional_services", membership: "individual_membership" };

function planRevenueType(plan) {
  if (!plan) return null;
  if (PLAN_TYPE[plan.type]) return PLAN_TYPE[plan.type];
  if (/virtual\s*office/i.test(plan.name || "")) return "additional_services";
  if (/private\s*office/i.test(plan.name || "")) return "private_office";
  if (/desk|library\s*member|coworking/i.test(plan.name || "")) return "individual_membership";
  return null;
}
const isLibrary = (name) => /library/i.test(String(name || ""));

/** { type, from } — from: "invoice" | "membership" | "booking" | "day_pass" | "event" | "default". */
export async function resolveRevenueType(invoice) {
  if (invoice.revenueType && REVENUE_TYPE_KEYS.includes(invoice.revenueType)) return { type: invoice.revenueType, from: "invoice" };
  const ws = invoice.workspaceId;
  const membershipId = invoice.membershipId?._id || invoice.membershipId;
  if (membershipId) {
    const m = await Membership.findOne({ _id: membershipId, workspaceId: ws }).select("planId").lean();
    const plan = m?.planId ? await MembershipPlan.findById(m.planId).select("type name").lean() : null;
    const type = planRevenueType(plan);
    if (type) return { type, from: "membership" };
  }
  const meta = invoice.metadata || {};
  const bookingId = meta.bookingId || meta.roomBookingId;
  if (bookingId || meta.bookingRef || meta.roomName || meta.resourceName) {
    let room = meta.roomName || meta.resourceName || "";
    if (!room && bookingId) {
      const b = await Booking.findOne({ _id: bookingId, workspaceId: ws }).select("resourceName metadata.wp.roomName").lean().catch(() => null);
      room = b?.metadata?.wp?.roomName || b?.resourceName || "";
    }
    return { type: isLibrary(room) ? "venue_hire" : "meeting_room", from: "booking" };
  }
  if (meta.dayPass || meta.dayPassAccountId || /day[_ ]?pass/i.test(String(meta.productType || meta.source || ""))) return { type: "day_pass", from: "day_pass" };
  if (meta.eventId || meta.eventRegistrationId || meta.eventbriteEventId || /event/i.test(String(meta.productType || ""))) return { type: "events", from: "event" };
  const dealId = invoice.dealId?._id || invoice.dealId;
  if (dealId) {
    const deal = await Deal.findOne({ _id: dealId, workspaceId: ws }).select("productType").lean();
    if (isDayPassProduct(deal?.productType)) return { type: "day_pass", from: "day_pass" };
    if (deal?.productType === "event") return { type: "events", from: "event" };
  }
  return { type: "other", from: "default" };
}

/** Account code for a sale type, or 409 XERO_ACCOUNT_CODE_MISSING. */
export function resolveAccountCode(type, settings) {
  const code = settings.accountCodes?.[type] || settings.defaultAccountCode || env.XERO_SALES_ACCOUNT_CODE || null;
  if (!code)
    throw new AppError(
      `Set the Xero account code for ${revenueLabel(type)} under Settings → Integrations.`,
      409,
      "XERO_ACCOUNT_CODE_MISSING",
      { revenueType: type },
    );
  return code;
}
