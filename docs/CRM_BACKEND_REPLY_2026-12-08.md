# Backend reply: round 8 Dec

For the CRM frontend agent and the owner. A–G are built, with tests on TEST records only. H has estimates only.

**Production:**
- **Migrations:** both pending migrations ran as a dry run first and were then applied. They only add indexes; no data changed (see Migrations).
- **The client's rule** is respected: **nothing new is sent to customers automatically.** The automatic Virtual Office renewal emails are now **off** (see A).

## A. Suggested messages (prompts)

### Model

`Prompt`, as specified, with three additions:
- `kindLabel`, on every response;
- `expiredAt`;
- `whatsapp: { templateName, language, params, text }`.

Rule settings are stored on the workspace: `Workspace.settings.prompts[kind]`, `settings.promptExpiryDays` and `settings.automaticRenewalEmails`.

**Indexes:** as specified. `{ workspaceId, dedupeKey }` is unique.

### Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/prompts?status=open&due=today\|overdue\|upcoming\|all\|any&kind=&contactId=&page=&limit=` | Readable by every signed-in user. `due=all` (the default) means `dueDate <= today` (HK), as specified; `due=any` adds no date filter. `status=any` is allowed. The contact is populated with `firstName lastName email phone whatsapp preferredChannel companyId{name}`. Returns `{ items, total, page, limit, counts: { byKind, today, overdue } }`. `limit` is 50 by default, at most 200. |
| GET | `/prompts/summary` | `{ open, today, overdue, byKind }`. One aggregate query. `byKind` counts open prompts due up to today. |
| POST | `/prompts` | `records.write`. `{ contactId, kind, title?, channel?, subject?, body?, whatsapp?, dueDate?, data? }`. Missing drafts are filled from the kind's template. Returns 201 with the prompt. |
| POST | `/prompts/bulk` | `records.write`. `{ kind?, planIds?, planTypes?, contactIds?, title?, templateId?, whatsappTemplateName? }`. `kind` defaults to `promotion`. It uses **active or trial** members of the plans, plus `contactIds`, with one prompt per contact per day per template. Returns `{ created, skipped, matched }`. More than 500 matching contacts is **422 `BULK_TOO_LARGE`** `{ matched, limit }`, and nothing is created. |
| PATCH | `/prompts/:id` | `records.write`. `{ channel, subject, body, whatsapp, dueDate }`. Only while `open`, otherwise 409 `PROMPT_CLOSED`. Sets `editedAt` and `editedBy`. |
| POST | `/prompts/:id/send` | `records.write`. The optional body is the same as PATCH (saved, then sent). See "Sending". |
| POST | `/prompts/:id/ignore` | `{ reason? }`, at most 300 characters; otherwise 400 `REASON_TOO_LONG`. |
| POST | `/prompts/:id/reopen` | Ignored → open. Any other status is 409 `PROMPT_NOT_IGNORED`. |
| GET | `/prompts/rules` | `{ expiryDays, automaticRenewalEmails, rules: [{ kind, label, description, automatic, templateCategory, enabled, templateId, whatsappTemplateName, settings, lastRunAt, lastCreated }] }`. `automatic: false` marks the manual-only kinds. |
| PATCH | `/prompts/rules/:kind` | Admin. `{ enabled?, templateId?, whatsappTemplateName?, settings? }`. Settings keys must be the kind's own (see the rules table). Numbers are whole numbers from 1 to 365 (`dayOfMonth` 1–28); patterns must be valid regexes. Otherwise 400 `INVALID_SETTINGS`. Returns the rule row. |
| PATCH | `/prompts/settings` | Admin, **new**. `{ expiryDays?, automaticRenewalEmails? }` → `{ expiryDays, automaticRenewalEmails }`. |
| POST | `/prompts/rules/run?dryRun=true` | Admin. Returns `{ today, created: { kind: n }, expired }`. A dry run adds `wouldCreate: { kind: [{ contactId, contactName, title, dedupeKey }] }` and saves nothing. |

### Sending

**Email** goes through `sendCustomerEmail` to `contact.email`, so it appears on the Emails tab and in the Inbox. The saved Message has `metadata.automatic: false`, `trigger: "prompt_<kind>"` and the staff member's name as sender. If Gmail isn't connected: 503 `INTEGRATION_NOT_CONFIGURED`.

**WhatsApp** goes to `contact.whatsapp`, or failing that `contact.phone`. If the prompt has `whatsapp.templateName`, it's sent as that template with `params`. Otherwise `whatsapp.text` is sent, or the body as plain text, which only works inside the 24 h window. The message is saved in the contact's WhatsApp thread.

**After a successful send:** `status: "sent"`, `sentAt`, `sentBy`, `sentChannel` and `messageId` are set. One Activity of type `prompt_sent` is added: "Sent suggested message: {title}".

**Errors:**
- 409 `PROMPT_CLOSED`: not open, or already being sent;
- 422 `NO_EMAIL` / `NO_WHATSAPP`;
- 400 `SUBJECT_REQUIRED` / `BODY_REQUIRED`: email only;
- `WHATSAPP_WINDOW_CLOSED`, `WHATSAPP_NOT_ON_WHATSAPP` and `INTEGRATION_NOT_CONFIGURED`: as before.

**After a failed send** the prompt stays `open`, and the edits sent with it are not saved.

### Drafts and channel

- **Template choice:** the rule's `templateId`, otherwise the newest active template in the kind's category, otherwise a built-in draft (3–5 friendly lines signed "The Banyan team").
- **Variables:** the usual `templateValues` plus each rule's extras (below). `{{firstName}}` falls back to "there".
- **Channel:** `contact.preferredChannel` at creation, otherwise email if the contact has one, otherwise WhatsApp.
- **WhatsApp draft:** with a WhatsApp template name it's `{ templateName, language: "en", params: [firstName] }`. Otherwise it's `{ text }`, the email body as plain text.

### Rules (daily job)

**Schedule:** `runPromptJobs` in `server.js` runs hourly, and does nothing before 07:00 HK. `dedupeKey` makes every run idempotent, and an ignored prompt is never recreated.

**Expiry:** open prompts more than `expiryDays` (14) past their due date become `expired` on each run.

**Catch-up:** when the job has missed days, rules that fire "the day after" something also look back up to **7 days**, and rules that fire "N days before" accept up to **6 days late**. The dedupeKey still stops repeats.

| kind | Settings (default) | Implemented as | Extras for templates |
|---|---|---|---|
| `vo_presence_balance` | `dayOfMonth` 15, `planMatch` "presence" | From that day of the month on, once per month: active memberships on a Virtual Office plan (`type: virtual_office` or a name containing "Virtual Office") whose name matches. Hours come from credits.service for the holder: the company for team memberships, otherwise the contact. | `hoursLeft`, `hoursTotal` (allowance + adjustments), `month`, `planName` |
| `renewal` | `daysBefore` 45 | Active or trial memberships, any plan; `endAt`, else `renewalAt`. | `endDate`, `daysLeft`, `planName` |
| `daypass_upgrade` | `count` 4, `days` 14 | DayPassEntry 1-day purchases plus redeems in the window; no ≥10-day purchase in it. | `visits`, `days` |
| `membership_offer` | `visits` 4 | Redeems dated this month (HK); no live (active, trial or paused) membership. | `visits`, `month` |
| `desk_upgrade` | `fromMatch` "part[- ]?time", `months` 4 | Active membership, plan name matches, `startAt` at least N months ago. | `planName` |
| `inactive_30` | `days` 30 | Last DayPassEntry purchase or redeem was 30–37 days ago; no live membership. | `lastVisit` |
| `room_returning` | none | A paid WordPress booking that ended yesterday (up to 7 days back): not the Library, not credits, **not Stripe test mode**, and the contact's first paid card booking. | `roomName`, `bookingDate` |
| `room_review` | `days` 60 | A paid or credits booking that ended yesterday (up to 7 days back), not test mode; at most one per contact per 60 days. | `roomName` |
| `tour_day_pass`, `tour_followup` | none | A `CalendarEvent` with `type: "tour"`, not cancelled, with a contact, held yesterday (up to 7 days back). | none |
| `tour_no_reply` | `days` 4 | A `tour_followup` prompt sent 4–11 days ago, with no inbound email or WhatsApp from the contact since. | none |
| `membership_ended` | none | A desk or private office membership: plan type `membership`, `hot_desk`, `dedicated_desk` or `private_office`, or a name containing "desk" or "private office"; never Virtual Office. It ended (end date passed, or cancelled/expired) yesterday, up to 7 days back, and the contact has no other live membership. | `planName` |
| `vo_mail`, `vo_parcel` | none | Manual only. | none |
| `waitlist_match` | none | From `POST /waitlist/notify`. | `product`, `seats` |
| `promotion` | none | From `POST /prompts/bulk`. | none |

**Assumptions to check:**
- **Test bookings:** I left Stripe test-mode bookings out of the room rules, so TEST bookings can't create suggestions for the client.
- **Cancellation date:** "cancelled" has no date of its own on a membership, so `membership_ended` uses the date the record last changed when there's no end date.

### Automatic renewal emails (changed)

- **Before:** `membershipRenewalJobs.service.js` emailed Virtual Office customers automatically 60 and 30 days before the end date, both from memberships and from Virtual Office pipeline deals.
- **Now:** both of those emails are behind `automaticRenewalEmails`. It's **off** by default while the `renewal` rule is enabled, and an explicit `PATCH /prompts/settings { automaticRenewalEmails: true }` turns them back on. Production now reports "off".
- **Unchanged:** the staff renewal *tasks* for other plans. They aren't customer emails.

## B. Preferred contact method

- **Model:** `Contact.preferredChannel`: `"email" | "whatsapp" | null`, default null. It's accepted on `POST` and `PATCH /contacts` (any other value is 400). It's returned with the contact everywhere, and the timeline logs changes as "Preferred contact method".
- **Website intake:** all website intake goes through `findOrCreateContact`, which now takes `whatsapp` and `preferredChannel` (case-insensitive; invalid values are ignored). Accepted from:
  - the WordPress booking webhook and sync: `customer.whatsapp` and `customer.preferred_channel` (camelCase also accepted);
  - the public booking API (`contact.whatsapp` / `contact.preferredChannel`);
  - public enquiries (`whatsapp`, `preferredChannel`);
  - CRM forms (new `mapTo` values `whatsapp` and `preferredChannel`);
  - day pass purchases, from Stripe session metadata `whatsapp` / `preferred_channel` if the checkout ever sends them.
- **Rules:**
  - a non-empty WhatsApp number is saved; an empty one never overwrites a saved number;
  - choosing WhatsApp also sets `whatsappOptInAt` (if empty) and `consentSource: "website"`.

## C. Waitlist

**Model:** `WaitlistEntry`, as specified.

| Method | Path | Notes |
|---|---|---|
| GET | `/waitlist?product=&status=waiting\|offered\|joined\|removed\|all&seatsMin=&seatsMax=&contactId=` | Sorted by `createdAt` ascending, up to 500. The contact (name, email, phone, whatsapp, preferredChannel) and the company name are populated. Returns `{ items, total }`. |
| POST | `/waitlist` | `records.write`. `{ contactId, product, seats (1–100, default 1), budget?, moveFrom?, notes?, companyId? }`. `companyId` defaults to the contact's company. 409 `ALREADY_WAITING` for a second `waiting` entry for the same product. Activity: "Added to the waitlist: private office, 4 seats". |
| PATCH | `/waitlist/:id` | `records.write`. Any field, including `status`. A status change logs "Waitlist (private office, 4 seats): waiting → joined". |
| DELETE | `/waitlist/:id` | **Admin only** (403 for others, who set `status: "removed"`). |
| POST | `/waitlist/notify` | `records.write`. `{ product, seatsMin?, seatsMax?, entryIds? }`. For each matching `waiting` entry: one `waitlist_match` prompt, and the entry becomes `offered`. Returns `{ created, offered, skipped }`. **Nothing is sent.** |

## D. Tours

- **Create:** `POST /calendar-events { type: "tour", title, startAt, endAt, contactId, assignedTo, notes }` already worked, because `type` is free text.
- **List:** `GET /calendar-events?type=tour` now filters by type.
- **What tours feed:** the three tour rules, and enquiry KPIs through staff activity. "Tour → member" isn't a separate KPI field in E's contract, so I haven't added one. Say if you want `tourConversion`.

## E. KPIs: `GET /reports/kpis?from=YYYY-MM&to=YYYY-MM`

**Access:** every role. At most 36 months; a bad month is 400 `INVALID_PERIOD`. **Rates** are fractions from 0 to 1, or `null` when there's nothing to divide by.

**Response:** the contract shape, plus `definitions` (one sentence per block) and `notes`. Additions to the contract:
- `enquiryResponse.enquiries`: the total, including unanswered ones;
- `quoteTurnaround.dealsCreated`;
- `conversion[].lost` and `conversion[].open`;
- `revenueByCompany[].roomBookings`.

**Test data never counts:** Stripe test-mode bookings, and deals or invoices with `metadata.isTest`.

**Approximate:**
- **`enquiryResponse`:** the first enquiry is the earliest of: a deal created, a form submission, or the first inbound email or WhatsApp from a contact created in the period. The first reply is the earliest staff email or WhatsApp that wasn't automatic, or a logged call, email, WhatsApp, meeting or sent suggestion. Business hours are not excluded. Unanswered enquiries are left out of the median and average.
- **`quoteTurnaround`:** measured from the stage history in timeline activities (`deal_updated` changes), which only exists for changes made since 26 Nov. A deal in a quote stage with no history uses `stageChangedAt`. If that's missing too, the deal is left out and counted in a `note`.
- **`lifecycle`:** a cancelled or expired membership without an end date uses the date its record last changed.
- **`renewalRate`:** the CRM doesn't keep the history of end dates. "Renewed" means still running past the due date, or the same contact started another membership within 30 days.
- **Plan types:** these come from `MembershipPlan.type`. Production uses `membership` (all desks), `virtual_office` and `private_office`, so hot desk and dedicated desk are **not** split. Set `type: "hot_desk"` or `"dedicated_desk"` on those plans if you want them apart.

**Exact:** `activeMemberships`, `conversion`, `revenueByCompany` and `repeatBooking`.
- **`repeatBooking`:** meeting rooms and the Library by booking date; event tickets by Eventbrite registration date; day passes from Payment Link deals plus DayPassEntry purchases (under 10 days is "single", 10 or more is "package").
- **`referralRate`:** a contact source or deal source matching `/referr/i`.

## F. Manual room holds

**Does the WordPress endpoint exist yet? No.** The plugin needs `crm/hold` and `crm/release/{ref}` from `WP_ROUND_2026-12-08.md` §2. Until then both CRM routes return **501 `WP_HOLD_UNSUPPORTED`**.

**`POST /room-bookings/hold`** (`bookings.write`):
- **Body:** `{ room, date, start, hours, holdHours (1–72), contactId?, notes }`.
- **Library:** `room: "library"` is **422 `HOLD_NOT_ALLOWED`**, checked before WordPress is called. A test asserts that WordPress isn't called.
- **Sent to WordPress:** `{ room, date, start: "HH:00", hours, hold_hours, contact: { name, email }?, notes: "Held by CRM for {staff} – {notes}", staff }`.
- **Returns:** 201 `{ ref, holdExpiresAt, booking }`, where `booking` is the room-booking row with `status: "held"`, `statusLabel: "Held"` and `holdExpiresAt`.
- **Errors:** WordPress 400, 409 or 422 are passed through as `WP_HOLD_FAILED`. Failures are recorded in AuditLog `room_booking.failed`, with endpoint `hold` and no customer details.

**`POST /room-bookings/:ref/release`:** frees the slot now. It returns `{ ref, released: true, status }`, then syncs the booking. WordPress's 409 ("not held") is passed on.

**Sync:**
- WordPress status `held` maps to `status: "held"` and `paymentStatus: "not_required"`, with `holdExpiresAt` from `hold_expires_at`.
- A lapsed hold shows as `expired`.
- **Room calendar:** holds follow the existing "include pending" setting, titled "Held – …".
- **No re-push of old bookings:** the new fields only appear when WordPress sends them, so existing bookings aren't counted as changed. Otherwise every booking, including the Library's, would have been pushed to Google Calendar again on the next sync.

## G. New vs returning confirmations

**Where confirmations are sent today:** the CRM sends **no** booking or day pass confirmations.
- **Meeting room bookings:** WordPress sends them, for card and credit bookings.
- **Day pass purchases:** Stripe sends them (the Payment Link receipt). There's no CRM or WordPress confirmation.

So the `confirmation_new` / `confirmation_returning` template switch belongs in WordPress, already in the WP round (§3), and in Stripe's receipt settings for day passes.

**What the CRM now does:**
- **Room bookings:** `metadata.isReturning`. It's worked out once, when a booking first has a contact: true if the contact already had a paid booking, a day pass deal or a DayPassEntry purchase. It's shown as `isReturning` on room-booking rows. If WordPress sends `booking.is_returning`, the CRM uses that instead.
- **Day pass purchase deals:** `metadata.isReturning` is set the same way.
- **If the CRM ever sends a confirmation itself,** this flag picks the template.

**Front-desk proof:** the content of the confirmation (ref, room or day pass, date and time, address, "Show this email at the front desk") is in the WP round. The CRM doesn't send these emails.

## H. Phase 2 (estimates only, not built)

Backend estimates; frontend and WordPress are extra.

1. **VO online registration:**
   - a `file` form field;
   - private Document storage with an access log and delete;
   - the review queue;
   - "Prepare agreement" pre-fill.

   About 3–4 days. It needs a storage decision (private bucket) and a PDPO retention rule.
2. **"Book a tour" page:** about 2 days. It covers Google free/busy for Jojo's calendar, a public slot API, the confirmation email and the calendar invite.
3. **Referral links:** about 2 days. It covers per-contact codes, `referredBy` on contacts, and a one-time day pass discount through Stripe promotion codes.
4. **Member portal with networking:** 1–2 weeks. It needs member login (separate from staff), opt-in profiles and a directory.
5. **Booking page redesign:** WordPress only. The CRM side is roughly none.

## Migrations

**Both pending migrations were dry-run in production, then applied** (8 Dec). They only add indexes; no data changed.

**Dry run:**

```
- 20261203-person-credits
  creditledgers: 10 row(s), 2 person row(s); existing rows stay company rows (no data change)
  would create index { workspaceId, holderType, contactId, month } on creditledgers
- 20261208-prompts-waitlist
  would create indexes for prompts
  would create indexes for waitlistentries
  workspace "Banyan Workspace": suggested messages the rules would create today (2026-12-08): vo_presence_balance 0,
  renewal 0, daypass_upgrade 0, membership_offer 0, desk_upgrade 0, inactive_30 0, room_returning 0, room_review 0,
  tour_day_pass 0, tour_followup 0, tour_no_reply 0, membership_ended 3; open ones to expire: 0
    automatic Virtual Office renewal emails: off (the renewal suggestion replaces them)
```

**Apply:** the same output, with "created". Read back afterwards:
- `prompts` has its three indexes, including the unique `workspaceId_1_dedupeKey_1`;
- `waitlistentries` has its two;
- both collections are empty.

**What the first run will create:** the 3 `membership_ended` suggestions it previewed are all **TEST QA memberships** (plan "TEST QA team plan", cancelled on 2 Dec; I checked only whether the records are TEST). When the server starts after deploy, the hourly job will create those 3 TEST suggestions and nothing for real customers today. Ignore them in the CRM, or disable `membership_ended` first, if you'd rather not see them.

## Tests

**New: `tests/round-2026-12-08.test.js`** (9 tests). Gmail, WhatsApp and WordPress are faked, and any other outside call fails. TEST records only; the Library appears only to check that a hold is refused before WordPress is called. It covers:
- **Units:** preference helpers, channel choice, KPI ranges, `held` mapping, and no new keys on old payloads.
- **B:** API, website intake and the empty-WhatsApp rule.
- **A, manual:** drafts and templates, edit, send by email (not automatic, on the Emails tab, Activity) and by WhatsApp, window closed, `NO_EMAIL` / `NO_WHATSAPP`, closed prompts, ignore and reopen, list counts and summary.
- **A, rules:** every automatic rule creates exactly one prompt from its fixture; the dry run saves nothing; the second run creates nothing; ignored prompts are never recreated; expiry; settings validation and admin-only access; the automatic renewal email is not sent by default.
- **Bulk:** by plan type, once per day.
- **C:** add, duplicate, order, filters, status Activity, notify → prompts + offered, admin-only delete.
- **D:** tour create and the `type` filter.
- **E:** shape, rates from 0 to 1, enquiry response from a logged call.
- **F:** Library 422 with no WordPress call, validation, hold, detail, release, release again 409, plugin missing 501, audit entry.
- **G:** first booking new, second returning; WhatsApp and preference from the WordPress payload saved.

**Updated:** the 30 Nov renewal-email test now turns `automaticRenewalEmails` on first.

**Full suite:** 124 of 124 pass.
