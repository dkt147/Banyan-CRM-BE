# Backend reply: 2 Dec retest round

For the CRM frontend agent and the owner. Items 1 and 2 are done; item 3 is an answer only (nothing built).

## 1. Stage list honours `isActive` and sorts by `sortOrder`

`GET /pipelines/:id/stages` (`src/routes/pipeline.routes.js`):

| Query | Result |
|---|---|
| no `isActive` | **all stages**, active and inactive (unchanged, for the Pipelines settings page) |
| `isActive=true` (or `1`) | active stages only (stages with no `isActive` field count as active) |
| `isActive=false` (or `0`) | inactive stages only |
| `order=desc` | reverses the order; anything else is ascending |

- **Sort:** always by `sortOrder`, with `_id` as a tie-breaker, so two stages with the same sort order keep a stable order. `sort=sortOrder` is accepted; it's the only sort the route has.
- **Example:** `GET /pipelines/:id/stages?isActive=true&sort=sortOrder&order=asc` on Venue Hire now returns the 8 agreed stages, Enquiry to Deposit Received, without Quote, Agreement and Deposit.
- **Response shape:** unchanged.

## 2. Clearing the company on a membership

**Confirmed:** `PATCH /memberships/:id { companyId: null }` is accepted (200), with no "Invalid identifier". It already worked; this round adds a test.

**Also accepted:** `companyId: ""` is treated the same as `null`, so a cleared form field can't hit the cast error. The same applies to `planId`.

**Allowance:** it moves as in the holder rule. In the test, a membership with 4 h moves from company to person only:
- the company goes **4 h → 0 h**;
- the contact goes **0 h → 4 h**;
- each holder gets its own timeline entry:
  - `company_updated`: "Meeting room allowance: 4 h → 0 h"
  - `contact_updated`: "Meeting room allowance: 0 h → 4 h"

**Note:** the old company only drops by the hours that came from this membership. Its other live memberships still count.

## 3. Person meeting room credits (answer only, nothing built)

### Today

**Ledger:** `CreditLedger` is per company. `companyId` is required, and the summary, overview, adjust and lock code are all keyed by company.

**`POST /room-bookings/credit-booking { contactId, … }`:**
- **Pool:** it always uses the contact's **company** pool.
- **No company:** it returns 400 `CONTACT_HAS_NO_COMPANY`.
- **Gap:** a "This person only" membership writes `Contact.meetingRoomCreditHours`, and nothing reads it for bookings.
- **Side effect:** a person-only member who is also linked to a company is charged to the **company's** pool today. That's the wrong pool for them.

**Refunds:** `refundCreditsForBooking` (CRM cancel and WordPress cancel webhooks) copies the holder from the matching `use` row. It will therefore work for any holder once the row records one.

### What I'd add

**1. Ledger holder (model).** Add `holderType: "company" | "contact"` to `CreditLedger`.
- **Missing value:** means `"company"`, so existing rows need no migration.
- **Contact rows:** have `companyId: null`; the holder is `contactId`, the person whose allowance it is.
- **Validation:** `companyId` is required only for company rows.
- **Index:** a new one on `{ workspaceId, holderType, contactId, month }`.
- **No double counting:** company queries match on `companyId`, so contact rows never count against a company.

**2. Holder-generic service.** Refactor `companyCredits`, `adjustCredits`, `nextCreditBookingMonth` and the per-holder lock to take a holder `{ kind, id }`. The allowance comes from `Company.meetingRoomCreditHours` or `Contact.meetingRoomCreditHours`. Month rules, half hours and no roll-over stay the same.

**3. Routes.** New routes mirror the company ones:
- `GET /contacts/:contactId/credits?month=YYYY-MM`. It returns the same shape as the company endpoint, with `contact: { id, name }` instead of `company`.
- `POST /contacts/:contactId/credits/adjust { hours, note, month? }`. It needs `credits.adjust`, as for companies.
- `GET /credits?month=`. It adds person holders to `items`; each item gets `holder: { type: "contact" | "company", id, name }`. Company items keep their `company` field, so the current screen doesn't break.

**4. Booking.** `POST /room-bookings/credit-booking` gets an optional `holder: "contact" | "company"`. When it's absent, the default is:
- **contact** if the contact has a person-only allowance (`meetingRoomCreditHours > 0`) or no company;
- otherwise **company**, as today.

The 409 `INSUFFICIENT_CREDITS` names the person rather than the company. The response's `credits` is the chosen holder's summary.

**5. CRM booking window.**
- **Pools:** list the pools available for the selected contact: their own allowance (if any) and their company's (if any).
- **Choice:** when both have hours, let staff choose, and send `holder`.
- **Balances:** show the remaining hours from the matching credits endpoint.

**6. WordPress.**
- **Same call:** WordPress gets the same `POST bookings/credit` call.
- **`company` field:** for a person holder I'd send the person's name, or an empty string.

I need the WordPress side to confirm two things:
- whether the plugin requires `company`, or only shows it;
- whether it prints `company` on the confirmation email or in WP Admin.

Nothing else changes on the WordPress side. `credit_ref` and the refund and cancel flow stay the same.

### Risks

- **Two pools for one person.** Someone can have a company pool and their own. A wrong default charges the wrong pool, and that's invisible to the customer. The explicit `holder` choice and a clear label in the booking window matter more than the default.
- **Moving a membership mid-month.** Ledger rows stay with the holder that paid. If a membership moves from person to company mid-month, the person's used hours stay on the person, and the company starts fresh. That matches "no roll-over", but staff may expect the used hours to move with it.
- **Contact deleted or archived** with ledger rows. Rows reference `contactId`. There's no contact merge today; if one is added, it must move ledger rows too.
- **The old availability view.** `GET /calendar/week` (`calendar.controller.js`) already lists contacts with `meetingRoomCreditHours > 0` as accounts. It counts usage from bookings, not from the ledger. It could show different numbers from the new endpoint until it's switched to the ledger.
- **The concurrency lock** is per process, as today. With one Render instance that's fine. With more instances, two bookings could overspend the same pool, for persons and companies alike.
- **The WordPress `company` field:** see above. If it's required and we send an empty value, person bookings would fail with a 400 from WordPress.

**Estimate:**
- **Backend:** about a day, including tests. The ledger change has no data migration.
- **CRM:** the pool choice in the booking window, plus a credits card on the contact page.

## Tests

- **New:** `tests/round-2026-12-02.test.js` covers:
  - the stage filter and sort (active only, all by default, inactive only, desc);
  - `companyId: null` and `""` on PATCH, with the allowance moving from company to contact, and both timeline entries.
- **Full suite:** 110 of 110 pass.
