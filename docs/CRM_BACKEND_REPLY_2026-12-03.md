# Backend reply: person meeting room credits (3 Dec)

For the CRM frontend agent and the owner. Built as agreed in `CRM_BACKEND_REPLY_2026-12-02.md`, with your decisions. The routes and shapes below are what the booking window's pool choice and the contact credits card need.

**Production today:** no contact has their own hours yet (0 contacts with `meetingRoomCreditHours > 0`, 0 person-only memberships with hours). Existing credit bookings and company pools behave exactly as before until someone gets a person allowance.

## Pools

- **Company pool:** `Company.meetingRoomCreditHours`, unchanged.
- **Person pool:** `Contact.meetingRoomCreditHours`. It's set by a "This person only" membership (holder rule, 30 Nov) or by hand.
- **Rules for both:** the same month rules apply: Hong Kong month, half hours, no roll-over.
- **Ledger:** every `CreditLedger` row now says whose it is:
  - **`holderType: "company"`:** the holder is `companyId`. `contactId` is the person the booking was for.
  - **`holderType: "contact"`:** the holder is `contactId`, and `companyId` is `null`, so a person's row never counts against a company.
  - **Rows without `holderType`:** all rows before today. They count as company rows; no data was changed.

## Routes

All responses use the usual `{ success, data }` envelope. `month` is `YYYY-MM` (Hong Kong). When it's omitted, the current month is used; a bad value is 400 `INVALID_MONTH`.

### `GET /contacts/:contactId/credits?month=YYYY-MM`

**Who:** any signed-in user. **What:** the person's **own** pool; their company's pool stays on `/companies/:id/credits`.

```json
{
  "holder": { "type": "contact", "id": "…", "name": "Pia Person" },
  "contact": { "id": "…", "name": "Pia Person" },
  "month": "2026-12",
  "nextBookingMonth": "2026-12",
  "allowance": 2,
  "adjustments": 1.5,
  "used": 1,
  "remaining": 2.5,
  "entries": [
    { "id": "…", "at": "…", "type": "use", "hours": 1, "bookingRef": "BNY-…", "room": "medium", "by": "Op", "note": "…" }
  ]
}
```

- **`remaining`:** `allowance + adjustments - used`.
- **`used`:** "use" minus "refund".
- **`nextBookingMonth`:** the month of the person's next credit booking that isn't cancelled, or `null`. It's the same as on the company card.
- **Errors:** 404 `NOT_FOUND` for an unknown contact.

### `POST /contacts/:contactId/credits/adjust`

**Who:** admin only (`credits.adjust`); others get 403. **Body:** `{ hours, note, month? }`.

- **`hours`:** non-zero, half-hour steps, from -500 to 500. Otherwise: 400 `INVALID_HOURS`.
- **`note`:** required. Without it: 400 `NOTE_REQUIRED`.
- **Returns:** 201 with the same shape as `GET /contacts/:id/credits` for that month.

### `GET /companies/:companyId/credits` and `POST /companies/:companyId/credits/adjust`

Unchanged, except that the response now also has `holder: { type: "company", id, name }` next to the existing `company: { id, name }`.

### `GET /credits?month=YYYY-MM`

Lists companies first, then people. Each group is sorted by name. A holder is listed if it has an allowance (and isn't archived), or ledger rows that month.

```json
{
  "month": "2026-12",
  "items": [
    { "holder": { "type": "company", "id": "…", "name": "Acme Ltd" }, "company": { "id": "…", "name": "Acme Ltd" },
      "allowance": 4, "adjustments": 0, "used": 2, "remaining": 2 },
    { "holder": { "type": "contact", "id": "…", "name": "Fred Free" }, "contact": { "id": "…", "name": "Fred Free" },
      "allowance": 3, "adjustments": 0, "used": 2, "remaining": 1 }
  ]
}
```

Use `holder` for both kinds. Company items keep `company`, so the current screen still works for them, but person items have `contact` instead of `company`.

### `POST /room-bookings/credit-booking`

**Body:** `{ room, date, start, hours, contactId, holder?, notes }`.

**`holder`** is optional: `"contact"` (the person's own pool) or `"company"` (their company's). Any other value is a 400 validation error. **Without `holder`:**
1. the **person's own pool** if they have an allowance (`meetingRoomCreditHours > 0`) or no company;
2. otherwise **their company's pool**.

**201 response:**

```json
{
  "booking": { "ref": "BNY-…", "…": "room booking row as before" },
  "holder": { "type": "contact", "id": "…", "name": "Pia Person" },
  "credits": { "holder": { "…": "…" }, "contact": { "…": "…" }, "month": "2026-12", "allowance": 2, "adjustments": 0, "used": 1, "remaining": 1, "entries": [], "nextBookingMonth": "2026-12" }
}
```

`holder` is the pool that was used. `credits` is that pool's summary for the booking's month, in the same shape as the credits endpoints.

**Errors:**

| Status, code | When |
|---|---|
| 409 `INSUFFICIENT_CREDITS` | The chosen pool doesn't have enough hours. The message names the holder: "Fred Free has 1 meeting room credit left for 2026-12; this booking needs 2." `details: { remaining, needed, month, holder: { type, id, name } }`. |
| 400 `CONTACT_HAS_NO_COMPANY` | `holder: "company"` for a contact with no company. |
| 400 / 409 `WP_CREDIT_BOOKING_FAILED` | WordPress refused (message passed on), as before. |

**Change from before:** a contact with **no company and no own hours** used to get 400 `CONTACT_HAS_NO_COMPANY`. They now go to their own (empty) pool and get **409 `INSUFFICIENT_CREDITS`** with `remaining: 0`.

## Building the booking window's pool choice

1. **Read both pools.** For the selected contact, call `GET /contacts/:id/credits?month=<booking month>`, and `GET /companies/:companyId/credits?month=…` if they have a company. Show each pool that has `allowance > 0` or `remaining > 0`.
2. **Ask only when needed.** If both pools have hours, let staff choose and send `holder`. Otherwise you can omit `holder`, and the default rule picks the pool.
3. **Show the result.** After booking, show `data.holder.name` ("Paid from Pia Person's hours" or "Paid from Acme Ltd's hours") and `data.credits.remaining`.

The contact credits card can use `GET /contacts/:id/credits` exactly like the company card. Opening on `nextBookingMonth` when the current month is empty works the same way. The **Adjust** button only works for admins.

## WordPress

- **`company` is never empty.** For the company pool it's the company name, as before. For a person's own pool it's their company's name if they have one, otherwise their full name. If a contact has no name at all, it's their email address, which WordPress already receives.
- **Plugin code:** it isn't on this machine, so I couldn't check whether the plugin requires `company` or only displays it. Either way, it's never sent empty now.
- **Unchanged:** the request (`POST bookings/credit`), `credit_ref`, and the cancel and refund flow.
- **Refusals:** a refused credit booking is still recorded in AuditLog `room_booking.failed`: endpoint, status, code, message (emails and phone numbers removed), room and date. It never includes the customer's name, email, phone or notes. Covered by a test.

## Timeline

Every credit use, refund and adjustment writes one Activity on the **holder**: the contact for person pools, the company for company pools.

- **Type:** `meeting_room_credits`.
- **Metadata:** `{ trigger: "credits", action: "use" | "refund" | "adjust", holderType, hours, month, bookingRef, room }`.
- **Subjects:**
  - `Meeting room credits: 1 h used (Meeting Room (14 people), 2026-12-17 11:00, BNY-…)`
  - `Meeting room credits: 1 h returned (booking BNY-… cancelled)`
  - `Meeting room credits: +1.5 h adjustment for 2026-12`, with the staff note as `body`.

**Companies are new too:** they didn't have these entries before (only the booking's own timeline entry), so this round adds them for companies as well, to match. A refund from WordPress has no staff user, so it's logged as the workspace owner. Timeline errors never block the credit change.

**Your timeline:** if it only shows known activity types, add `meeting_room_credits`.

## `GET /calendar/week`

Switched; it was a small change. Its `credits` list now uses the same ledger counting as `GET /credits`, for the Hong Kong month of `from`.

**Before:** "used" counted every confirmed meeting room booking of the company or contact that month, including card-paid ones, and ignored adjustments. It could therefore disagree with the credits card.

**Each item now:**

```json
{ "id": "…", "type": "company" | "contact", "name": "…", "month": "2026-12",
  "allowanceHours": 4, "adjustmentHours": 0, "limitHours": 4, "usedHours": 2, "remainingHours": 2,
  "ratio": 0.5, "approachingLimit": false }
```

- **`limitHours`:** now allowance + adjustments.
- **Unchanged field names:** `id`, `name`, `limitHours`, `usedHours`, `ratio` and `approachingLimit` are still there.
- **New fields:** `type`, `month`, `allowanceHours`, `adjustmentHours`, `remainingHours`.
- **Which holders:** the list includes the same holders as `GET /credits`.

## Accepted risks (as agreed)

- **A membership moving mid-month:** hours already used stay with the pool that paid. The new allowance applies from the next booking.
- **The double-booking guard** is per server process (one booking at a time per pool). That's fine while Render runs a single instance.

## Migration

**`20261203-person-credits`:** adds the ledger index `{ workspaceId, holderType, contactId, month }`. Existing rows are not changed.

**Dry run in production:**

```
creditledgers: 8 row(s), 0 person row(s); existing rows stay company rows (no data change)
would create index { workspaceId, holderType, contactId, month } on creditledgers
```

**Not applied yet.** Nothing depends on it, because the queries work without it; it only speeds up person lookups as the ledger grows. It's safe to run `npm run migrate -- --apply` whenever you like.

## Tests

**New: `tests/round-2026-12-03.test.js`.** WordPress is faked on a test host, and any other outside call fails the test. Only Small and 14-person rooms are used; the fake asserts nothing books the Library. It covers:
- the default pool rule (unit);
- person-only memberships setting the allowance;
- the company pool for a member with no own hours;
- the own pool by default for a person-only member in a company (WordPress gets the company name), with `holder: "company"` overriding it;
- a freelancer's own pool (WordPress gets their full name), and `company` never empty;
- 409 naming the person; 400 for `holder: "company"` without a company;
- `GET /contacts/:id/credits` shape and 404;
- adjust: 403 for operators, `NOTE_REQUIRED`, `INVALID_HOURS`, success;
- refund on cancel, given once, back to the person;
- timeline entries on the right holder;
- `GET /credits` ordering and fields;
- `/calendar/week` matching the ledger;
- a WordPress refusal: audited without customer details, and no hours used.

**Updated:** the 19 Nov credits test, for the new freelancer behaviour (409; 400 only with `holder: "company"`).

**Full suite:** 115 of 115 pass.
