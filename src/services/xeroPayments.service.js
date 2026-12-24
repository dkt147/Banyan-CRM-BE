/*
 * Paid desk sales to Xero (25 Dec, item 6). Prepared, not switched on.
 *
 *  - workspace.settings.xero.paidInvoiceSync: false by default. While false, POST
 *    /integrations/xero/invoices/:id/sync refuses paid invoices as before.
 *  - workspace.settings.xero.paymentAccounts: { cash, payme, fps, card, bank_transfer } -> the Xero bank
 *    account each method is paid into (its code, or its AccountID when the bank account has no code).
 *  - When on, a paid invoice is sent by staff with the button: invoice (AUTHORISED), then a Xero Payment
 *    against the mapped bank account. Nothing is sent automatically.
 *  - listXeroBankAccounts only reads from Xero (GET /Accounts, Type BANK).
 */
import { env } from "../config/env.js";
import { Integration } from "../models/Integration.js";
import { Payment } from "../models/Payment.js";
import { Workspace } from "../models/Workspace.js";
import { AppError } from "../utils/AppError.js";
import { getConnectedIntegration, getProviderAccessToken, providerJson } from "./providerApi.service.js";

const XERO_API = "https://api.xero.com/api.xro/2.0";
export const PAYMENT_ACCOUNT_METHODS = ["cash", "payme", "fps", "card", "bank_transfer"];
const CODE = /^[A-Za-z0-9]{1,10}$/;
const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stored(settings) {
  const x = settings?.xero || {};
  const paymentAccounts = {};
  for (const m of PAYMENT_ACCOUNT_METHODS) paymentAccounts[m] = x.paymentAccounts?.[m] ? String(x.paymentAccounts[m]) : null;
  return { paidInvoiceSync: x.paidInvoiceSync === true, paymentAccounts };
}

export async function getXeroPaymentSettings(workspaceId) {
  const ws = await Workspace.findById(workspaceId).select("settings.xero").lean();
  return stored(ws?.settings);
}

/** PATCH { paidInvoiceSync?, paymentAccounts?: { method: code | null } } -> { before, after } */
export async function updateXeroPaymentSettings(workspaceId, body = {}) {
  const ws = await Workspace.findById(workspaceId).select("settings");
  if (!ws) throw new AppError("Workspace not found.", 404, "NOT_FOUND");
  const before = stored(ws.settings);
  const after = { paidInvoiceSync: before.paidInvoiceSync, paymentAccounts: { ...before.paymentAccounts } };
  if ("paidInvoiceSync" in body) {
    if (typeof body.paidInvoiceSync !== "boolean") throw new AppError("paidInvoiceSync must be true or false.", 400, "INVALID_SETTINGS");
    after.paidInvoiceSync = body.paidInvoiceSync;
  }
  if ("paymentAccounts" in body) {
    const pa = body.paymentAccounts;
    if (!pa || typeof pa !== "object" || Array.isArray(pa)) throw new AppError("paymentAccounts must be an object of payment method -> Xero bank account code.", 400, "INVALID_SETTINGS");
    for (const [k, v] of Object.entries(pa)) {
      if (!PAYMENT_ACCOUNT_METHODS.includes(k)) throw new AppError(`"${k}" isn't a payment method. Use: ${PAYMENT_ACCOUNT_METHODS.join(", ")}.`, 400, "INVALID_SETTINGS");
      const code = v == null ? "" : String(v).trim();
      if (!code) after.paymentAccounts[k] = null;
      else if (!CODE.test(code) && !ACCOUNT_ID.test(code)) throw new AppError(`The bank account for ${k} must be a Xero account code (1–10 letters or digits) or AccountID.`, 400, "INVALID_SETTINGS");
      else after.paymentAccounts[k] = code;
    }
  }
  ws.settings = { ...(ws.settings || {}), xero: { ...(ws.settings?.xero || {}), paidInvoiceSync: after.paidInvoiceSync, paymentAccounts: after.paymentAccounts } };
  ws.markModified("settings");
  await ws.save();
  return { before, after };
}

/** GET /integrations/xero/bank-accounts: Xero bank accounts, read only. -> { items: [{ code, accountId, name, status, currency }] } */
export async function listXeroBankAccounts(workspaceId) {
  const integration = await Integration.findOne({ workspaceId, provider: "xero", status: "connected" }).lean();
  if (!integration?.accessTokenEncrypted) throw new AppError("Xero isn't connected. Connect it under Settings → Integrations first.", 409, "XERO_NOT_CONNECTED");
  const connected = await getConnectedIntegration(workspaceId, "xero");
  const token = await getProviderAccessToken(workspaceId, "xero");
  const tenantId = connected.config?.tenantId || connected.externalAccountId || env.XERO_TENANT_ID;
  if (!tenantId) throw new AppError("Xero tenant ID is missing. Reconnect Xero.", 409, "XERO_TENANT_REQUIRED");
  const query = new URLSearchParams({ where: 'Type=="BANK"' });
  const data = await providerJson(
    `${XERO_API}/Accounts?${query}`,
    { method: "GET", headers: { Authorization: `Bearer ${token}`, "xero-tenant-id": tenantId, Accept: "application/json" } },
    "Xero",
  );
  const items = (data?.Accounts || [])
    .filter((a) => a.Type === "BANK" || !a.Type)
    .map((a) => ({ code: a.Code ? String(a.Code) : null, accountId: a.AccountID || null, name: a.Name || "", status: a.Status || null, currency: a.CurrencyCode || null }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { items };
}

/** The payment method of a paid invoice: the latest succeeded Payment, else metadata.paymentMethod. */
export async function paidInvoiceMethod(invoice) {
  const p = await Payment.findOne({ workspaceId: invoice.workspaceId, invoiceId: invoice._id, status: "succeeded" }).sort({ paidAt: -1, createdAt: -1 }).select("provider").lean();
  return String(p?.provider || invoice.metadata?.paymentMethod || "").toLowerCase() || null;
}

/** Xero Account reference for the method, or throws 409 before anything is sent to Xero. */
export function paymentAccountFor(method, settings) {
  const value = method ? settings.paymentAccounts[method] : null;
  if (!value) {
    const label = method || "an unknown method";
    throw new AppError(
      `No Xero bank account is set for payments by ${label}. Set it under Settings → Xero → Payment accounts first.`,
      409,
      "XERO_PAYMENT_ACCOUNT_REQUIRED",
      { method },
    );
  }
  return ACCOUNT_ID.test(value) ? { AccountID: value } : { Code: value };
}
