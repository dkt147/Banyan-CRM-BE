import { Company } from "../models/Company.js";
import { Contact } from "../models/Contact.js";
import { Invoice } from "../models/Invoice.js";
import { escapeRegex } from "../utils/phone.js";
import { contactSearchFilter } from "./contact.service.js";

/*
 * Invoice search by customer (21 Dec). An invoice matches on its own number, description,
 * status, the Xero contact name stored at sync (metadata.xeroContactName, for invoices
 * with no CRM contact), its CRM contact (name, email, phone: the same filter as bookings)
 * or its company's name. The term is always escaped, so "(" or "+" is plain text.
 */
const MAX_IDS = 500;

/** Contact and company ids whose name (or the contact's email/phone) matches the term. */
async function customerIds(workspaceId, term) {
  const rx = { $regex: escapeRegex(term), $options: "i" };
  const filter = await contactSearchFilter(workspaceId, term);
  const [contactIds, companyIds] = await Promise.all([
    filter ? Contact.find({ workspaceId, ...filter }).limit(MAX_IDS).distinct("_id") : [],
    Company.find({ workspaceId, $or: [{ name: rx }, { legalName: rx }] }).limit(MAX_IDS).distinct("_id"),
  ]);
  return { contactIds, companyIds };
}

/** Clauses for the customer side of a search: CRM contact, company, or stored Xero name. */
async function customerClauses(workspaceId, term) {
  const rx = { $regex: escapeRegex(term), $options: "i" };
  const { contactIds, companyIds } = await customerIds(workspaceId, term);
  return [
    { "metadata.xeroContactName": rx },
    ...(contactIds.length ? [{ contactId: { $in: contactIds } }] : []),
    ...(companyIds.length ? [{ companyId: { $in: companyIds } }] : []),
  ];
}

/** $or clauses for GET /invoices?search= (resource service `searchClauses`). */
export async function invoiceSearchClauses(workspaceId, search) {
  const term = String(search || "").trim().slice(0, 200);
  if (!term) return [];
  const rx = { $regex: escapeRegex(term), $options: "i" };
  return [
    { invoiceNumber: rx },
    { description: rx },
    { status: rx },
    ...(await customerClauses(workspaceId, term)),
  ];
}

const personName = (c) => (c ? [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email || "" : "");

/**
 * The invoices group of GET /search: numbers that start with the term first, then
 * numbers that contain it, then invoices whose customer matches. At most `limit` items.
 */
export async function searchInvoicesForTopBar(workspaceId, term, limit = 5) {
  const select = "invoiceNumber total currency status dueAt contactId companyId metadata.xeroContactName";
  const populate = (q) => q.populate("contactId", "firstName lastName email").populate("companyId", "name");
  const prefix = await populate(
    Invoice.find({ workspaceId, invoiceNumber: { $regex: `^${escapeRegex(term)}`, $options: "i" } })
      .select(select).sort({ dueAt: -1, createdAt: -1 }).limit(limit),
  ).lean();
  // Then numbers that contain the term elsewhere ("0600" finds INV-0600).
  let contains = [];
  if (prefix.length < limit) {
    contains = await populate(
      Invoice.find({ workspaceId, _id: { $nin: prefix.map((i) => i._id) }, invoiceNumber: { $regex: escapeRegex(term), $options: "i" } })
        .select(select).sort({ dueAt: -1, createdAt: -1 }).limit(limit - prefix.length),
    ).lean();
  }
  const byNumber = [...prefix, ...contains];
  let rest = [];
  if (byNumber.length < limit) {
    rest = await populate(
      Invoice.find({ workspaceId, _id: { $nin: byNumber.map((i) => i._id) }, $or: await customerClauses(workspaceId, term) })
        .select(select).sort({ dueAt: -1, createdAt: -1 }).limit(limit - byNumber.length),
    ).lean();
  }
  return [...byNumber, ...rest].map((i) => ({
    _id: String(i._id),
    invoiceNumber: i.invoiceNumber || "",
    total: i.total ?? 0,
    currency: i.currency || "HKD",
    status: i.status,
    dueAt: i.dueAt || null,
    contactName: personName(i.contactId) || i.metadata?.xeroContactName || "",
    companyName: i.companyId?.name || "",
  }));
}
