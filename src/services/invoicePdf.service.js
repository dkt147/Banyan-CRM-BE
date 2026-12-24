import PDFDocument from "pdfkit";
import { Invoice } from "../models/Invoice.js";
import { Payment } from "../models/Payment.js";
import { Workspace } from "../models/Workspace.js";

/*
 * Invoice / receipt PDF (25 Dec, item 2). Built locally with pdfkit, no outside service.
 * Used as the attachment of a payment_receipt email and by GET /invoices/:id/pdf.
 *
 * Business name and address come from workspace.settings.business { name, address } (PATCH
 * /workspace/business-details); the name falls back to the workspace name. The standard PDF fonts
 * cover Latin text only, so Chinese characters in a name would not print.
 */
export const METHOD_LABELS = { cash: "Cash", payme: "PayMe", fps: "FPS", card: "Card", bank_transfer: "Bank transfer", stripe: "Card (online)", manual: "Manual" };
const methodLabel = (m) => (m ? METHOD_LABELS[String(m).toLowerCase()] || String(m) : "");
const personName = (c) => (c ? [c.firstName, c.lastName].filter(Boolean).join(" ") : "");
export const hkDate = (value) =>
  value ? new Date(value).toLocaleDateString("en-GB", { timeZone: "Asia/Hong_Kong", day: "numeric", month: "short", year: "numeric" }) : "";
const money = (n) => `HK$${Number(n || 0).toLocaleString("en-HK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Safe file name: <invoiceNumber>.pdf, or receipt.pdf. */
export const pdfFileName = (invoice) => `${String(invoice?.invoiceNumber || "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "receipt"}.pdf`;

/** Business details for the PDF header: { name, address } (address may be "" when not set). */
export function businessDetails(workspace) {
  const b = workspace?.settings?.business || {};
  return { name: String(b.name || workspace?.name || "Banyan Workspace").trim(), address: String(b.address || "").trim() };
}

/** Everything the PDF prints, from the database. null when the invoice isn't in the workspace. */
export async function invoicePdfData(workspaceId, invoiceId) {
  const invoice = await Invoice.findOne({ _id: invoiceId, workspaceId })
    .populate("contactId", "firstName lastName email")
    .populate("companyId", "name")
    .lean();
  if (!invoice) return null;
  const [workspace, payment] = await Promise.all([
    Workspace.findById(workspaceId).select("name settings.business").lean(),
    Payment.findOne({ workspaceId, invoiceId: invoice._id, status: "succeeded" }).sort({ paidAt: -1, createdAt: -1 }).select("provider paidAt").lean(),
  ]);
  const paid = invoice.status === "paid";
  const method = payment?.provider || invoice.metadata?.paymentMethod || null;
  return {
    business: businessDetails(workspace),
    invoiceNumber: invoice.invoiceNumber || "",
    paid,
    paidAt: paid ? invoice.paidAt || payment?.paidAt || null : null,
    dueAt: invoice.dueAt || null,
    customer: {
      name: personName(invoice.contactId) || invoice.metadata?.xeroContactName || "",
      company: invoice.companyId?.name || "",
      email: invoice.contactId?.email || "",
    },
    description: invoice.description || "Banyan services",
    total: Number(invoice.total || 0),
    currency: String(invoice.currency || "HKD").toUpperCase(),
    method: paid ? methodLabel(method) : "",
    fileName: pdfFileName(invoice),
  };
}

/** Renders the data from invoicePdfData to a PDF Buffer. */
export function renderInvoicePdf(d) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 56, info: { Title: d.paid ? `Receipt ${d.invoiceNumber}` : `Invoice ${d.invoiceNumber}`, Author: d.business.name } });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    doc.font("Helvetica-Bold").fontSize(18).text(d.business.name, left, 56);
    if (d.business.address) doc.font("Helvetica").fontSize(10).fillColor("#444").text(d.business.address, { width: width / 2 });
    doc.fillColor("#000");

    doc.font("Helvetica-Bold").fontSize(22).text(d.paid ? "RECEIPT" : "INVOICE", left, 56, { width, align: "right" });
    doc.font("Helvetica").fontSize(10);
    const meta = [
      d.invoiceNumber ? `Invoice number: ${d.invoiceNumber}` : null,
      d.paid && d.paidAt ? `Date paid: ${hkDate(d.paidAt)}` : null,
      !d.paid && d.dueAt ? `Due: ${hkDate(d.dueAt)}` : null,
    ].filter(Boolean);
    doc.text(meta.join("\n"), left, 86, { width, align: "right" });

    let y = 160;
    doc.font("Helvetica-Bold").fontSize(10).text("Billed to", left, y);
    doc.font("Helvetica").text([d.customer.name, d.customer.company, d.customer.email].filter(Boolean).join("\n") || "-", left, y + 14, { width: width / 2 });

    y = 250;
    doc.moveTo(left, y).lineTo(left + width, y).strokeColor("#999").stroke();
    doc.font("Helvetica-Bold").text("Description", left, y + 8).text(`Amount (${d.currency === "HKD" ? "HK$" : d.currency})`, left, y + 8, { width, align: "right" });
    doc.moveTo(left, y + 24).lineTo(left + width, y + 24).stroke();
    doc.font("Helvetica").text(d.description, left, y + 32, { width: width - 140 });
    const amount = d.currency === "HKD" ? money(d.total) : `${d.currency} ${Number(d.total).toFixed(2)}`;
    doc.text(amount, left, y + 32, { width, align: "right" });
    y = Math.max(doc.y, y + 48) + 12;
    doc.moveTo(left, y).lineTo(left + width, y).stroke();
    doc.font("Helvetica-Bold").text("Total", left, y + 8).text(amount, left, y + 8, { width, align: "right" });

    if (d.paid) {
      y += 50;
      if (d.method) doc.font("Helvetica").fontSize(11).text(`Paid by ${d.method}`, left, y);
      doc.font("Helvetica-Bold").fontSize(36).fillColor("#1a7f37").text("PAID", left, y - 6, { width, align: "right" });
      doc.fillColor("#000");
    }
    doc.font("Helvetica").fontSize(9).fillColor("#666").text(`Thank you. ${d.business.name}`, left, doc.page.height - 90, { width, align: "center" });
    doc.end();
  });
}

/** { buffer, fileName } for an invoice in the workspace, or null. */
export async function invoicePdf(workspaceId, invoiceId) {
  const data = await invoicePdfData(workspaceId, invoiceId);
  if (!data) return null;
  return { buffer: await renderInvoicePdf(data), fileName: data.fileName, data };
}
