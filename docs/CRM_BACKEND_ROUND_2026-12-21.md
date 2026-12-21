# Backend round 21 Dec: find invoices by customer, and from the top search bar

Pull first. Reply in `docs/CRM_BACKEND_REPLY_2026-12-21.md` with the commit hash.

## What the client saw

Jojo typed "INV-0600" and a client's name into the search bar at the top of the CRM and got "No matches", although INV-0600 was on the screen. That bar is the global search (`GET /search`). It covers contacts, bookings and deals, not invoices. The Invoices page had no search of its own.

## Frontend (done, commit to follow)

The Invoices page now has a search box, a status filter and paging (50 a page, newest due date first). It calls `GET /invoices?search=&status=&page=&limit=50&sort=dueAt&order=desc`. The cards at the top (Total, Awaiting, Overdue, Paid) use `pagination.total` from calls with `limit=1`.

Today `search` only matches `invoiceNumber`, `description` and `status` (resourceRegistry `searchable`).

## Changes

1. **`GET /invoices?search=`: also match the customer.** Besides the current fields, match invoices whose `contactId` is a contact matching the term, using the same `contactSearchFilter` as bookings (name, email, phone), and whose `companyId` is a company whose name matches. Escape the term for regex. The current resource search passes it raw: fix that for every resource, since "(" or "+" in a search gives a 500. Keep the other filters and paging as they are.
2. **Xero invoices without a CRM contact** (the Contact column shows "—"): if the Xero contact name is stored on the invoice (for example in `metadata`), include it in the search. Say in the reply which field holds it. If nothing is stored, say so. Do not call Xero.
3. **`GET /search` (top bar):** add an `invoices` group. Invoice number matches come first (prefix match, case-insensitive), then invoices whose contact or company matches. Return at most 5 items: `{ _id, invoiceNumber, total, currency, status, dueAt, contactName, companyName }`. The frontend will link each one to `/invoices?search=<invoiceNumber>`.
4. **Tests:**
   - Search by invoice number, contact name, contact email and company name.
   - A term with regex characters gives a 200 response.
   - `/search` returns the invoices group.
