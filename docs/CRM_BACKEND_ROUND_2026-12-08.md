# Backend round 8 Dec: suggested messages, contact preference, waitlist, room holds, KPIs

## Background

Client meeting on 8 Dec, after the students' deck. The client approved starting now, with delivery targeted for this week. The frontend is built against this contract in Banyan-CRM-Admin.

**Production data rules still apply:**
- Use TEST records only.
- Don't touch the Library calendar or any real booking.
- Don't put secrets in files or replies.
- Run every migration as a dry run first.

**The client's key decision:**
- **Nothing is sent to customers automatically.** The CRM *suggests* messages; Jojo reviews them each day and chooses to edit, send or ignore.
- **Exception:** transactional confirmations (booking and day pass purchase) still go out automatically.
- Messages go by the contact's **preferred channel** (email or WhatsApp).

**Phases:**
- **Phase 1 (this round):** A–G.
- **Phase 2 (not now, listed in H):** online VO registration with documents, the "Book a tour" public page, referral links, the member portal and networking, and the booking page redesign with photos.

---

## A. Suggested messages ("prompts")

### Model `Prompt`

```
workspaceId, contactId (required), companyId?, membershipId?, bookingId?, dealId?, calendarEventId?
kind: String (see the rules table), required
title: String ≤ 160      // the reason, e.g. "4 day passes in 14 days, suggest the 10-day pack"
dueDate: "YYYY-MM-DD"    // HK date it appears on the list
channel: "email" | "whatsapp"            // contact.preferredChannel at creation, else email if there is one, else WhatsApp
subject: String ≤ 998, body: String ≤ 20000  // email draft, filled from the rule's template ({{variables}} rendered)
whatsapp: { templateName?, language?, params?: [String], text?: String } // WhatsApp draft
status: "open" | "sent" | "ignored" | "expired"  (default open)
sentAt, sentBy (User), sentChannel, messageId?   // the Message created by the send
ignoredAt, ignoredBy, ignoreReason?
editedAt, editedBy
dedupeKey: String, unique per workspace          // e.g. "renewal_45:<membershipId>:<endDate>"
data: Mixed                                      // numbers behind the suggestion (counts, dates), shown as "why"
createdBy?: User (manual prompts), source: "rule" | "manual" | "bulk"
timestamps
```

**Indexes:**
- `{workspaceId, status, dueDate}`
- `{workspaceId, contactId, createdAt:-1}`
- unique `{workspaceId, dedupeKey}`

### Endpoints (`records.write` for writes; the list is readable by anyone who can see contacts)

| Method | Path | Notes |
|---|---|---|
| GET | `/prompts?status=open&due=today\|overdue\|upcoming\|all&kind=&contactId=&page=&limit=` | Populate `contactId` (firstName, lastName, email, phone, whatsapp, preferredChannel, companyId{name}). Default `status=open&due=all`, where `dueDate <= today HK`. Returns `{items, total, counts: {byKind: {kind: n}, today, overdue}}`. |
| GET | `/prompts/summary` | `{ open, today, overdue, byKind }` for the dashboard card. It should be cheap. |
| POST | `/prompts` | Manual: `{contactId, kind, title?, channel?, subject?, body?, whatsapp?, dueDate?, data?}`. Fills the drafts from the kind's template when they're not given. Returns the prompt. |
| POST | `/prompts/bulk` | `{kind, planIds?:[], planTypes?:[], contactIds?:[], title?, templateId?, whatsappTemplateName?}`. Creates one prompt per matching **active or trial** member (deduplicated per contact per day). Returns `{created, skipped}`. Used for promotions to VO tiers 1 and 2. Limit 500. |
| PATCH | `/prompts/:id` | Edit `{channel, subject, body, whatsapp, dueDate}`. Only while `open`. Sets `editedAt` and `editedBy`. |
| POST | `/prompts/:id/send` | Body is optional and is the same as PATCH (save, then send). **Email:** `sendCustomerEmail` (so it shows on the Emails tab and Inbox) to `contact.email`. **WhatsApp:** `whatsapp.text` (only inside the 24h window) or `whatsapp.templateName` with params, sent through the existing WhatsApp service. Sets `status=sent`, `sentAt`, `sentBy`, `sentChannel`, `messageId`, and logs a timeline Activity on the contact: "Sent suggested message: {title}". **Errors:** keep the existing codes (`WHATSAPP_WINDOW_CLOSED`, `WHATSAPP_NOT_ON_WHATSAPP`, `INTEGRATION_NOT_CONFIGURED`); 422 `NO_EMAIL` / `NO_WHATSAPP` when the contact has no address for the channel; 409 `PROMPT_CLOSED` when it isn't open. |
| POST | `/prompts/:id/ignore` | `{reason?}` (≤ 300 chars). Sets `status=ignored`. Ignoring never re-creates the same `dedupeKey`. |
| POST | `/prompts/:id/reopen` | Sets an ignored prompt back to `open`. |
| GET | `/prompts/rules` | One row per kind: `{kind, label, description, enabled, templateId, whatsappTemplateName, settings: {...}, lastRunAt, lastCreated}`. |
| PATCH | `/prompts/rules/:kind` | Admin only. `{enabled?, templateId?, whatsappTemplateName?, settings?}`. Stored on the Workspace (e.g. `workspace.settings.prompts[kind]`) or in a small `PromptRule` model. |
| POST | `/prompts/rules/run` | Admin only. Runs the daily job now, idempotent through `dedupeKey`. Returns `{created: {kind: n}}`. Accepts `?dryRun=true`, which returns what it would create without saving. |

### Daily job

- Add it to `server.js` with the other intervals.
- It runs once per HK day, after 07:00 HK, and is safe to run hourly because of `dedupeKey`.
- **Expiry:** prompts still `open` 14 days after their `dueDate` become `expired`. Make the 14 a workspace setting.

### Rules

Every rule has `enabled` (default **on** unless noted), a template category for the email draft, and an optional WhatsApp template name. Thresholds go in `settings`, and the client can change them on the rules screen. Use the contact's HK local dates.

| kind | Label (shown to staff) | Creates a prompt when… | dedupeKey | Default template category |
|---|---|---|---|---|
| `vo_mail` | Mail received | Manual only (contact page button). | `vo_mail:<contact>:<now ms>` | `vo_mail` |
| `vo_parcel` | Parcel received | Manual only. | `vo_parcel:<contact>:<now ms>` | `vo_parcel` |
| `vo_presence_balance` | Monthly meeting room balance (VO Presence) | On the **15th** (`settings.dayOfMonth`, default 15), for each active membership whose plan name matches `settings.planMatch` (default `/presence/i`) **and** is a Virtual Office plan. Draft variables: `{{hoursLeft}}`, `{{hoursTotal}}`, `{{month}}`, from credits.service for the holder (company for team memberships, else the contact). | `vo_balance:<membership>:<YYYY-MM>` | `vo_balance` |
| `renewal` | Renewal reminder | `settings.daysBefore` (default **45**) days before `endAt` (or `renewalAt`) of an active or trial membership, any plan. Variables: `{{endDate}}`, `{{daysLeft}}`, `{{planName}}`. | `renewal:<membership>:<end YYYY-MM-DD>` | `renewal_reminder` |
| `daypass_upgrade` | Suggest the 10-day pack | A contact with ≥ `settings.count` (4) day pass **purchases or visits** (DayPassEntry purchase of 1 day, or redeem) within `settings.days` (14), and no package purchase (≥ 10 days) in that window. | `dp_upgrade:<contact>:<YYYY-MM>` | `daypass_upgrade` |
| `membership_offer` | Offer a membership | ≥ `settings.visits` (4) day pass visits in a calendar month, and no active membership. | `mem_offer:<contact>:<YYYY-MM>` | `membership_offer` |
| `desk_upgrade` | Suggest an upgrade (part-time → full-time) | Active membership on a plan matching `settings.fromMatch` (default `/part[- ]?time/i`), started ≥ `settings.months` (4) months ago. | `desk_upgrade:<membership>` | `desk_upgrade` |
| `inactive_30` | No visit for 30 days | A day pass customer (has at least one redeem or day pass purchase) whose last visit or purchase was **exactly** `settings.days` (30) days ago, or between 30 and 37 if the job missed days, with no active membership. | `inactive:<contact>:<last visit date>` | `win_back` |
| `room_returning` | Returning-customer discount | The day after a **paid** meeting room booking (not Library; not credits; not cancelled) that is the contact's **first** paid room booking. | `room_ret:<booking>` | `room_returning` |
| `room_review` | Ask for a review | The day after any completed paid or credits room booking, at most once per contact per `settings.days` (60). | `room_review:<contact>:<YYYY-MM>` | `review_request` |
| `tour_day_pass` | Free day pass after a tour | The day after a CalendarEvent `type: "tour"` (status not cancelled) for the contact. | `tour_dp:<event>` | `tour_day_pass` |
| `tour_followup` | Tour follow-up | Same day as `tour_day_pass` (separate prompt, so Jojo can tailor it). | `tour_fu:<event>` | `tour_followup` |
| `tour_no_reply` | Follow-up: no reply after 4 days | `settings.days` (4) days after a `tour_followup` prompt was **sent**, when no inbound message (email or WhatsApp) from the contact has arrived since. | `tour_nr:<prompt>` | `tour_followup` |
| `membership_ended` | Alumni offer (left Banyan) | The day after a hot desk, dedicated desk or private office membership becomes `cancelled` or `expired` (or `endAt` passes) and the contact has no other live membership. Offers the alumni pass, keeping a HK address (VO) or joining the network. | `alumni:<membership>` | `alumni_offer` |
| `waitlist_match` | Space available (waitlist) | Created by `POST /waitlist/notify` (section C). | `wl:<entry>:<YYYY-MM-DD>` | `waitlist_available` |
| `promotion` | Promotion | Created by `POST /prompts/bulk`. | `promo:<contact>:<YYYY-MM-DD>:<templateId>` | `promotion` |

**Template behaviour:**
- **Choosing the template:** use the rule's `templateId` if it's set. Otherwise use the newest active template in the default category. Otherwise use a short built-in draft, which you write; keep it to 3–5 friendly lines signed "The Banyan team".
- **Variables:** render them with `template.service` (`templateValues({contact})` plus the rule's extras).
- **WhatsApp draft:** fill `whatsapp.templateName` and params `[firstName, …]` when the rule has a WhatsApp template. Otherwise leave `whatsapp.text` with a plain-text version of the email body; it can only be sent inside the 24h window, and the UI says so.

**Existing automatic renewal emails:**
- `membershipRenewalJobs.service.js` currently emails VO members automatically at 60 and 30 days. Per the client's decision, put that behind a workspace setting `automaticRenewalEmails` (default **false** once the `renewal` rule is enabled).
- Report what you changed.

## B. Preferred contact method

- `Contact.preferredChannel: { type: String, enum: ["email", "whatsapp", null], default: null }`.
- Accept it on `POST/PATCH /contacts`, and return it everywhere a contact is returned.
- **Public endpoints** (website bookings, day pass purchases, forms, enquiries): accept the optional fields `whatsapp` and `preferredChannel` ("email" | "whatsapp"). Save them on the matched or created contact. **Don't overwrite** an existing non-empty `whatsapp` with an empty one.
  - When `preferredChannel === "whatsapp"`, also set `whatsappOptInAt` (if empty) and `consentSource: "website"`.
- **Not part of this round, for later:** the WordPress plugin change that adds the fields to checkout.

## C. Waitlist

### Model `WaitlistEntry`

```
workspaceId, contactId (required), companyId?
product: "private_office" | "dedicated_desk" | "hot_desk" | "other"
seats: Number 1–100            // capacity they need
budget?: Number (HK$/month), moveFrom?: "YYYY-MM-DD", notes?: String ≤ 1000
status: "waiting" | "offered" | "joined" | "removed" (default waiting)
offeredAt?, statusChangedAt, createdBy, timestamps
```

### Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/waitlist?product=&status=waiting&seatsMin=&seatsMax=&contactId=` | Populate the contact (name, email, phone, whatsapp, preferredChannel) and the company name. Sort by `createdAt` ascending (first come, first served). |
| POST | `/waitlist` | Create. 409 `ALREADY_WAITING` if the contact already has a `waiting` entry for the same product. Log an Activity: "Added to the waitlist: private office, 4 seats". |
| PATCH | `/waitlist/:id` | Edit any field, including status. Log an Activity on status change. |
| DELETE | `/waitlist/:id` | Hard delete is admin only. Staff set `status: removed`. |
| POST | `/waitlist/notify` | `{product, seatsMax?, seatsMin?, entryIds?}`. For each matching `waiting` entry, create a `waitlist_match` prompt and set the entry to `offered`. Returns `{created}`. |

## D. Tours (phase 1: logged by staff)

- A tour is a `CalendarEvent` with `type: "tour"` and `contactId`. Allow `type: "tour"` on create and on the list filter, if it isn't already.
  - The CRM contact page gets a **"Log a tour"** button: `POST /calendar-events {type:"tour", title:"Tour: {name}", startAt, endAt, contactId, assignedTo, notes}`.
- **It should feed:**
  - prompts `tour_day_pass`, `tour_followup` and `tour_no_reply`;
  - KPI E (tour → member).
- **Phase 2:** a public "Book a tour" page that reads Jojo's Google Calendar free/busy and sends the confirmation and invite.

## E. KPIs: `GET /reports/kpis?from=YYYY-MM&to=YYYY-MM`

All results are HK months. Test payments never count. **Every `rate` is a fraction from 0 to 1** (0.42 = 42%). Each block carries a one-sentence `definition` (shown as a tooltip), like `/reports/periodic`.

```
{
  enquiryResponse: { medianHours, averageHours, count, withinOneDayRate, definition },
     // first inbound (form submission, website enquiry, inbound email or WhatsApp from a new contact or new deal)
     // → first outbound email/WhatsApp to that contact by staff, or a logged call/activity. Business hours not excluded.
  quoteTurnaround: { medianDays, averageDays, count, definition },
     // deal created → first time the deal entered a stage named /quote/i (e.g. "Quote Sent"), from the stage history.
  activeMemberships: { total, byType: [{ type, label, count }] },
     // right now; type from plan.type (hot_desk, dedicated_desk, private_office, virtual_office, …)
  lifecycle: [{ type, label, endedCount, averageMonths, medianMonths, activeCount, averageMonthsActiveSoFar }],
     // membership startAt → endAt (or cancelled date) per plan type
  renewalRate: [{ type, label, due, renewed, rate }],
     // memberships whose end/renewal date fell in the range: renewed = continued (new membership or extended endAt) within 30 days
  referralRate: [{ type, label, newMembers, referred, rate }],
     // new memberships in range whose contact.source or deal.source matches /referr/i
  conversion: [{ type, label, deals, won, rate }],
     // membership-pipeline deals created in range, by product type, won / all closed (+ open count)
  revenueByCompany: [{ companyId, name, revenue, invoices }],   // top 50, paid invoices in range (+ paid room bookings by the company's contacts)
  repeatBooking: [{ product, label, customers, repeatCustomers, rate }],
     // products: meeting_room, library, event_ticket, day_pass (single), day_pass_package. Repeat = ≥ 2 purchases in the range.
}
```

If a number can't be calculated from the data we hold (e.g. there's no stage history before a date), return `null` with a `note`. Don't guess. Report which ones are approximate.

## F. Manual room hold (Jojo)

`POST /room-bookings/hold` `{room, date, start, hours, holdHours (1–72), contactId?, notes}`:
- It creates a **held** booking in WordPress that blocks the slot until `now + holdHours`, then frees it automatically.
- **Same path as `credit-booking`:** the server calls a new WP endpoint `POST /wp-json/banyan/v1/crm/hold`. Ask the WP agent; spec below.
- **Never for the Library**: return 422 `HOLD_NOT_ALLOWED` for `room: "library"`.
- **Response:** `{ ref, holdExpiresAt, booking }`. It shows in Bookings with status "held" and "Hold ends".
- `POST /room-bookings/:ref/release`: frees the slot now.
- **Sync:** the booking sync maps WP status `held` to `status: "held"` with `holdExpiresAt`, so `GET /room-bookings/:ref` returns it. The CRM booking drawer shows "Hold ends" and a "Release hold" button for `held` rows.
- **Errors:** 409 if the slot is taken (same as checkout); 501 if the WP plugin doesn't have the endpoint yet.
- **To turn a hold into a real booking:** release it, then book (card or credits).

**WP plugin, for the WP agent:**
- Add `crm/hold` (token auth, like `crm/credit-booking`): it creates a booking with status `held`, `hold_expires_at` and notes "Held by CRM for {staff}".
- Add `crm/release/{ref}`.
- Holds count as busy in availability and calendar blocking.
- The existing cron releases expired holds (as for checkout holds).

## G. New vs returning confirmation emails

- **Day pass purchase and meeting room booking confirmations:** tell us where each one is sent today (server or WordPress).
- **Wherever it's sent:**
  - Add `isReturning` (the contact had a previous paid booking or day pass purchase).
  - Use the template category `confirmation_new` or `confirmation_returning` when one is active, with the current text as the fallback.
- **Front-desk proof:** the confirmation must include the booking ref, room or day pass, date and time, so it can be shown at the front desk. The client dropped QR check-in.

## H. Phase 2 (don't build yet; for estimates only)

1. **Virtual Office online registration:**
   - a public form with document upload (Form `file` field → Document, private storage, PDPO-safe: access-logged, deletable);
   - Jojo reviews, and "Prepare agreement" pre-fills an Agreement from the submission (download, edit, send);
   - ID verification is deferred by the client.
2. **"Book a tour" public page:** Jojo's Google Calendar free/busy, confirmation email and calendar invite.
3. **Personal referral links:** a one-time day pass discount per referred customer, and tracking who referred whom.
4. **Member portal with an opt-in networking directory.**
5. **Website booking page redesign with room photos** (WP plugin).

## Reply

Reply in `docs/CRM_BACKEND_REPLY_2026-12-08.md` with:
- what was done, per section;
- the migration names, with their dry-run output;
- for F, whether the WP endpoint exists yet;
- for G, where confirmations are sent;
- for E, any approximations;
- test results on TEST records only.

Commit and push when done.
