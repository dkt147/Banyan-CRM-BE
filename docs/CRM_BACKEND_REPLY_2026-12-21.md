# CRM backend reply, 21 Dec 2026: find invoices by customer, and from the top search bar

The change is in commit **`db753b5`** on `main`.

Tests: 161/161 pass, including the new `tests/round-2026-12-21.test.js`. No outside calls are made, and Xero isn't called.

## 1. `GET /invoices?search=` matches the customer

An invoice matches if the term is found in any of these:

- the invoice's own `invoiceNumber`, `description` or `status`, as before;
- its contact (`contactId`), using the same `contactSearchFilter` as bookings. That filter checks name, email and phone, and it splits the term into words, so "Jojo Leung" works;
- its company (`companyId`), by name or legal name;
- the stored Xero contact name (see 2).

The status filter, `contactId` and the other filters, paging, `sort=dueAt` and `order` all work as before, alongside `search`. `pagination.total` counts the matching invoices.

The search runs in the generic resource service through a new optional `searchClauses` setting, so `GET /invoices` keeps its route and response shape. `paymentMethod` from 16 Dec (b) is still added.

**Regex-safe for every resource.** The generic search now escapes the term, so `(`, `+`, `[`, `*`, `?`, `\` and `.*` are searched as plain text and return 200. This applies to every route that uses the generic list (companies, invoices, payments, agreements, tasks and the rest), not only invoices. The term is trimmed and capped at 200 characters.

## 2. Xero invoices without a CRM contact

The Xero invoice pull already stores the Xero contact's name on every invoice it creates or updates, in **`metadata.xeroContactName`**. That field is now included in the search.

It is filled in on each pull, so invoices pulled before this field was added get it at the next sync. Xero is not called by the search.

## 3. `GET /search`: `invoices` group

The response now has an `invoices` array next to `contacts`, `companies`, `deals` and `bookings`. It is empty for terms shorter than 2 characters, like the other groups.

- First come invoices whose number starts with the term (case-insensitive), newest due date first.
- Then come invoices whose number contains the term elsewhere, so "0600" finds INV-0600 (follow-up, see below).
- Then come invoices whose contact, company or Xero contact name matches, until there are 5 in total.

Each item:

```json
{ "_id": "…", "invoiceNumber": "INV-0600", "total": 1000, "currency": "HKD", "status": "awaiting", "dueAt": "2026-12-31T00:00:00.000Z", "contactName": "Jane Chan", "companyName": "Acme Ltd" }
```

- `contactName` is the CRM contact's name, or their email if no name is set. When the invoice has no CRM contact, it falls back to `metadata.xeroContactName`, so the row isn't blank. Otherwise it's `""`.
- `companyName` is the CRM company's name, or `""` if there is none.
- `status` is the stored status (`draft`, `awaiting`, `overdue`, `paid` or `cancelled`).

The 5-item cap applies even if `limit` is set higher on `/search`.

## 4. Tests

`tests/round-2026-12-21.test.js` covers:

- search by invoice number, contact name (last name and full name), contact email and company name, with the description still matching;
- a search combined with the status filter, paging and newest-due-first sorting;
- a Xero invoice with no contact, found by `metadata.xeroContactName`, including a name with brackets;
- regex characters on `/invoices`, `/companies`, `/payments` and `/agreements`, all 200, with `.*` matching nothing;
- the `/search` invoices group: its fields, number matching (starts-with before contains), contact, company and Xero name matches, number matches before customer matches, the 5-item cap, no results from another workspace, and a regex-character term.

## Follow-up: number matched anywhere in `/search`

Commit **`1038d3e`**. In the top bar, the invoice number is now matched anywhere in it (contains, case-insensitive), not only at the start. Numbers that start with the term still come first, then numbers that contain it, then customer matches, with 5 at most. "0600" now finds INV-0600. The test checks this order, and that a number that only contains the term comes after the starts-with matches even when its due date is later. Tests: 161/161 pass.
