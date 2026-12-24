import { Contact } from "../models/Contact.js";
import { Invoice } from "../models/Invoice.js";
import { AppError } from "../utils/AppError.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { env } from "../config/env.js";
import {
  getConnectedIntegration,
  getProviderAccessToken,
  providerJson,
  isoDateOnly,
} from "../services/providerApi.service.js";
import { resolveAccountCode, resolveRevenueType, xeroAccountSettings } from "../services/xeroSettings.service.js";
import { getXeroPaymentSettings, paidInvoiceMethod, paymentAccountFor } from "../services/xeroPayments.service.js";

const XERO_API = "https://api.xero.com/api.xro/2.0";

async function xeroRequest(workspaceId, method, path, body) {
  const integration = await getConnectedIntegration(workspaceId, "xero");
  const accessToken = await getProviderAccessToken(workspaceId, "xero");
  const tenantId =
    integration.config?.tenantId ||
    integration.externalAccountId ||
    env.XERO_TENANT_ID;
  if (!tenantId) {
    throw new AppError(
      "Xero tenant ID is missing. Reconnect Xero or set XERO_TENANT_ID.",
      409,
      "XERO_TENANT_REQUIRED",
    );
  }
  return providerJson(
    `${XERO_API}${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "xero-tenant-id": tenantId,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
    "Xero",
  );
}

function xeroValidationError(result) {
  const record = result?.Invoices?.[0] || result?.Contacts?.[0] || result?.Payments?.[0];
  const errors = record?.ValidationErrors || result?.ValidationErrors || [];
  return errors
    .map((item) => item.Message)
    .filter(Boolean)
    .join("; ");
}

async function getOrCreateXeroContact(workspaceId, contact) {
  const name =
    `${contact.firstName || ""} ${contact.lastName || ""}`.trim() ||
    contact.email;
  if (!name)
    throw new AppError(
      "The Banyan contact needs a name or email before syncing to Xero.",
      400,
      "XERO_CONTACT_DETAILS_REQUIRED",
    );

  const email = String(contact.email || "").trim();
  if (email) {
    const where = `EmailAddress="${email.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    const query = new URLSearchParams({ where, page: "1" });
    const lookup = await xeroRequest(
      workspaceId,
      "GET",
      `/Contacts?${query.toString()}`,
    );
    const match = lookup?.Contacts?.find(
      (item) =>
        String(item.EmailAddress || "").toLowerCase() === email.toLowerCase(),
    );
    if (match?.ContactID) return match.ContactID;
  }

  const body = {
    Contacts: [
      { Name: name.slice(0, 255), ...(email ? { EmailAddress: email } : {}) },
    ],
  };
  const created = await xeroRequest(workspaceId, "POST", "/Contacts", body);
  const record = created?.Contacts?.[0];
  if (record?.HasErrors || !record?.ContactID) {
    throw new AppError(
      xeroValidationError(created) ||
        "Xero did not return a ContactID for the synced contact.",
      502,
      "XERO_CONTACT_SYNC_FAILED",
    );
  }
  return record.ContactID;
}

export const syncXeroInvoice = asyncHandler(async (req, res) => {
  const invoice = await Invoice.findOne({
    _id: req.params.invoiceId,
    workspaceId: req.workspaceId,
  }).populate("contactId");
  if (!invoice) throw new AppError("Invoice not found.", 404, "NOT_FOUND");
  if (!invoice.contactId) {
    throw new AppError(
      "A contact must be linked to this invoice before syncing it to Xero.",
      400,
      "XERO_INVOICE_CONTACT_REQUIRED",
    );
  }
  if (invoice.status === "cancelled") {
    throw new AppError(
      "Cancelled invoices cannot be synced to Xero.",
      409,
      "XERO_INVOICE_CANCELLED",
    );
  }
  // Paid desk sales (25 Dec, item 6): only when workspace.settings.xero.paidInvoiceSync is on, and only
  // with a bank account mapped for the method. Checked before anything is sent to Xero.
  let paidPath = null;
  if (invoice.status === "paid") {
    const paymentSettings = await getXeroPaymentSettings(req.workspaceId);
    if (!paymentSettings.paidInvoiceSync) {
      throw new AppError(
        "Sending paid invoices to Xero is switched off. Only unpaid invoices can be sent for now.",
        409,
        "XERO_PAID_INVOICE_REQUIRES_RECONCILIATION",
      );
    }
    if (invoice.metadata?.xeroPaymentId) {
      throw new AppError("This invoice and its payment are already in Xero.", 409, "XERO_PAYMENT_ALREADY_SYNCED");
    }
    const method = await paidInvoiceMethod(invoice);
    paidPath = { method, account: paymentAccountFor(method, paymentSettings) };
  }

  // Sales account per type of sale (9 Dec, A2): resolved before anything is sent to Xero.
  const { type: revenueType } = await resolveRevenueType(invoice);
  const accountCode = resolveAccountCode(revenueType, await xeroAccountSettings(req.workspaceId));

  // Make sure the target tenant is connected before creating any accounting records.
  await getConnectedIntegration(req.workspaceId, "xero");
  const xeroContactId = await getOrCreateXeroContact(
    req.workspaceId,
    invoice.contactId,
  );
  const existingXeroInvoiceId =
    invoice.metadata?.xeroInvoiceId || invoice.externalId || "";
  const paidDate = isoDateOnly(invoice.paidAt || new Date());
  const lineItem = {
    Description: String(
      invoice.description || invoice.invoiceNumber || "Banyan services",
    ).slice(0, 4000),
    Quantity: 1,
    UnitAmount: Number(invoice.subtotal || invoice.total || 0),
    AccountCode: accountCode,
  };
  // Hong Kong has no sales tax: with no tax type set and no tax on the invoice, send NoTax.
  const noTax = !env.XERO_DEFAULT_TAX_TYPE && Number(invoice.tax || 0) === 0;
  if (!noTax) {
    if (env.XERO_DEFAULT_TAX_TYPE) lineItem.TaxType = env.XERO_DEFAULT_TAX_TYPE;
    if (Number(invoice.tax || 0) >= 0) lineItem.TaxAmount = Number(invoice.tax || 0);
  }

  const xeroInvoice = {
    Type: "ACCREC",
    Contact: { ContactID: xeroContactId },
    Date: isoDateOnly(invoice.createdAt || new Date()),
    ...(invoice.dueAt ? { DueDate: isoDateOnly(invoice.dueAt) } : paidPath ? { DueDate: paidDate } : {}),
    ...(invoice.invoiceNumber
      ? { InvoiceNumber: invoice.invoiceNumber.slice(0, 255) }
      : {}),
    CurrencyCode: String(invoice.currency || "HKD").toUpperCase(),
    LineAmountTypes: noTax ? "NoTax" : "Exclusive",
    LineItems: [lineItem],
    // Unpaid invoices stay drafts in Xero, so nothing is issued without approval. A paid desk sale is
    // AUTHORISED, because Xero only takes a payment against an approved invoice.
    Status: paidPath ? "AUTHORISED" : "DRAFT",
    ...(invoice._id
      ? { Reference: `Banyan invoice ${invoice._id}`.slice(0, 255) }
      : {}),
  };
  if (existingXeroInvoiceId) xeroInvoice.InvoiceID = existingXeroInvoiceId;

  // A paid invoice whose earlier send created the AUTHORISED invoice but not the payment: only retry the payment.
  const retryPaymentOnly = Boolean(paidPath && existingXeroInvoiceId && invoice.metadata?.xeroStatus === "AUTHORISED");
  const result = retryPaymentOnly
    ? { Invoices: [{ InvoiceID: existingXeroInvoiceId, InvoiceNumber: invoice.metadata?.xeroInvoiceNumber || invoice.invoiceNumber, Status: "AUTHORISED" }] }
    : await xeroRequest(req.workspaceId, "POST", "/Invoices", { Invoices: [xeroInvoice] });
  const returnedInvoice = result?.Invoices?.[0];
  if (returnedInvoice?.HasErrors || !returnedInvoice?.InvoiceID) {
    throw new AppError(
      xeroValidationError(result) ||
        "Xero did not return an InvoiceID for the invoice sync.",
      502,
      "XERO_INVOICE_SYNC_FAILED",
    );
  }

  invoice.provider = "xero";
  invoice.externalId = returnedInvoice.InvoiceID;
  invoice.metadata = {
    ...(invoice.metadata?.toObject
      ? invoice.metadata.toObject()
      : invoice.metadata || {}),
    xeroInvoiceId: returnedInvoice.InvoiceID,
    xeroInvoiceNumber:
      returnedInvoice.InvoiceNumber || invoice.invoiceNumber || "",
    xeroStatus: returnedInvoice.Status || (paidPath ? "AUTHORISED" : "DRAFT"),
    xeroSyncedAt: new Date(),
    xeroAccountCode: accountCode,
    xeroRevenueType: revenueType,
  };
  invoice.markModified("metadata");
  await invoice.save();

  let payment = null;
  if (paidPath) {
    const paymentResult = await xeroRequest(req.workspaceId, "PUT", "/Payments", {
      Payments: [{
        Invoice: { InvoiceID: returnedInvoice.InvoiceID },
        Account: paidPath.account,
        Date: paidDate,
        Amount: Number(invoice.total || 0),
        Reference: `Banyan ${paidPath.method}`.slice(0, 255),
      }],
    }).catch((error) => ({ error }));
    const returnedPayment = paymentResult?.Payments?.[0];
    if (paymentResult?.error || returnedPayment?.HasErrors || !returnedPayment?.PaymentID) {
      const detail = paymentResult?.error?.message || xeroValidationError(paymentResult) || "Xero did not return a PaymentID.";
      throw new AppError(
        `The invoice is in Xero, but the payment couldn't be recorded: ${detail} Send it again to retry the payment.`,
        502,
        "XERO_PAYMENT_SYNC_FAILED",
        { xeroInvoiceId: returnedInvoice.InvoiceID },
      );
    }
    payment = { xeroPaymentId: returnedPayment.PaymentID, method: paidPath.method, account: paidPath.account.Code || paidPath.account.AccountID };
    invoice.metadata = {
      ...invoice.metadata,
      xeroPaymentId: returnedPayment.PaymentID,
      xeroPaymentMethod: paidPath.method,
      xeroPaymentAccount: payment.account,
      xeroPaymentSyncedAt: new Date(),
    };
    invoice.markModified("metadata");
    await invoice.save();
  }

  return res.json({
    success: true,
    data: {
      invoiceId: invoice._id,
      xeroInvoiceId: returnedInvoice.InvoiceID,
      xeroInvoiceNumber: returnedInvoice.InvoiceNumber || null,
      xeroStatus: invoice.metadata.xeroStatus,
      syncedAt: invoice.metadata.xeroSyncedAt,
      accountCode,
      revenueType,
      payment,
    },
  });
});

export const getXeroInvoice = asyncHandler(async (req, res) => {
  const invoice = await Invoice.findOne({
    _id: req.params.invoiceId,
    workspaceId: req.workspaceId,
  });
  if (!invoice) throw new AppError("Invoice not found.", 404, "NOT_FOUND");
  const xeroInvoiceId = invoice.metadata?.xeroInvoiceId || invoice.externalId;
  if (!xeroInvoiceId)
    throw new AppError(
      "This Banyan invoice has not been synced to Xero yet.",
      404,
      "XERO_INVOICE_NOT_SYNCED",
    );

  const result = await xeroRequest(
    req.workspaceId,
    "GET",
    `/Invoices/${encodeURIComponent(xeroInvoiceId)}`,
  );
  const external = result?.Invoices?.[0];
  if (!external)
    throw new AppError(
      "Invoice was not found in the connected Xero organisation.",
      404,
      "XERO_INVOICE_NOT_FOUND",
    );
  res.json({ success: true, data: external });
});

export const getXeroStatus = asyncHandler(async (req, res) => {
  const integration = await getConnectedIntegration(req.workspaceId, "xero");
  res.json({
    success: true,
    data: {
      connected: true,
      accountName: integration.accountName,
      tenantId:
        integration.config?.tenantId || integration.externalAccountId || null,
      lastSyncedAt: integration.lastSyncedAt || null,
      // Xero -> CRM invoice pull (26 Nov, E): { lastSyncAt, lastResult, lastError }.
      invoiceSync: integration.config?.invoiceSync || null,
    },
  });
});
