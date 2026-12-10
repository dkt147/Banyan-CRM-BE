# CRM backend reply: round 9 Dec

Reply to `docs/CRM_BACKEND_ROUND_2026-12-09.md`. Sections A to G are built. The commit is the one that adds this file (see `git log -- docs/CRM_BACKEND_REPLY_2026-12-09.md`).

**Summary**
- All the endpoints the frontend calls exist, with the shapes in the brief. The differences are listed under each section and collected at the end.
- **Tests:** 132 of 132 pass. That includes 8 new ones in `tests/round-2026-12-09.test.js`. Xero, Gmail and WordPress are faked in the tests, and any other outside call fails the test.
- **Migration `20261209-round`:** dry run first on production, then applied. It created indexes, moved 1 TEST tour to the new statuses, and seeded 3 templates.
- **Nothing was sent:** no customer message, nothing written to live Xero, no booking touched, no Library.
- **New dependency:** `busboy` 1.6.0, which reads the multipart upload for VO applications.

---

## A. Xero: a sales account per type of sale

| Endpoint | Who | Notes |
|---|---|---|
| `GET /integrations/xero/settings` | any signed-in user | `{ connected, organisationName, accountCodes, defaultAccountCode, taxType }` |
| `PATCH /integrations/xero/settings` | admin | `{ accountCodes, defaultAccountCode }`. Audit-logged. |
| `GET /integrations/xero/accounts` | any signed-in user | `{ items: [{ code, name, type, status }] }`; cached for 10 minutes. Add `?fresh=true` to skip the cache. 409 `XERO_NOT_CONNECTED`. |

**Settings rules**
- **Storage:** `Workspace.settings.xero`. No codes are hard-coded; "Use Banyan's codes" on the screen fills them in.
- **Errors:**
  - an unknown key or a bad code format is 400 `INVALID_SETTINGS`;
  - when Xero is connected, any code that isn't an ACTIVE REVENUE account is 422 `INVALID_ACCOUNT_CODE`. The message names the codes, e.g. "40099 isn't an active sales account in Xero."
- **The whole saved set is checked**, not only the codes in the request. So a code saved earlier that has since been archived in Xero also blocks the save until it's fixed.
- **`accountCodes.other` and `defaultAccountCode`** are kept the same. If both are sent and they differ, `defaultAccountCode` wins.

**Invoices**
- **`revenueType`:** one of the 8 types, or `null`. `""` is also accepted as "Automatic". It's accepted on `POST` and `PATCH /invoices`, an invalid value is 400, and it's returned everywhere.
- **Resolving the type at sync,** in the brief's order:
  1. the invoice's own type;
  2. the membership's plan type;
  3. the room or source:
     - Library → `venue_hire`, other rooms → `meeting_room`;
     - day pass → `day_pass`;
     - event → `events`;
  4. `other`.
- **Two small extras:**
  - a plan with no type falls back to its name ("Virtual Office", "Private office", "desk");
  - the linked deal's `productType` can also mark a day pass or an event.
- **Resolving the code:** `accountCodes[type]`, then `defaultAccountCode`, then `XERO_SALES_ACCOUNT_CODE`.
  - If none is set: 409 `XERO_ACCOUNT_CODE_MISSING`, "Set the Xero account code for Events under Settings → Integrations." Nothing is sent to Xero in that case.
  - The hard requirement for `XERO_SALES_ACCOUNT_CODE` is removed.
- **Tax:** when `XERO_DEFAULT_TAX_TYPE` is unset and the invoice's tax is 0, the push uses `LineAmountTypes: "NoTax"`, with no `TaxAmount` or `TaxType`. Otherwise it behaves as before.
- **Unchanged:** `DRAFT` status, contact matching, and the paid/cancelled guards. The pull sync is unchanged too.
- **Saved and returned:** `metadata.xeroAccountCode` and `metadata.xeroRevenueType` on the invoice, and `accountCode` and `revenueType` in the sync response.

## B. Copy of customer emails

| Endpoint | Who | Notes |
|---|---|---|
| `GET /workspace/email-copy` | any signed-in user | `{ enabled, address, mode, includeManual }`, defaults `false, null, "cc", false` |
| `PATCH /workspace/email-copy` | admin | 400 `INVALID_SETTINGS` if `enabled` is true without a valid address, `mode` isn't cc or bcc, or a flag isn't a boolean. Audit-logged. |

**Where the copy applies:** inside `sendCustomerEmail`, so:
- day pass emails;
- renewal emails, when they're turned on;
- suggested messages sent by staff, only when `includeManual` is true.

**How it applies**
- The address goes in as `Cc:` or `Bcc:`.
- It's skipped when the address is the recipient.
- The outbound email record gets `copiedTo` and `copyMode`.

**Where it doesn't apply:** staff notifications (`sendWorkspaceEmail`) never get the copy.

**Website forms:** I checked `formSubmission.service.js`. The CRM sends no auto-reply to the person who fills in a form, only the staff notification. So nothing there gets a copy today. If an auto-reply is added later, it will go through `sendCustomerEmail` and pick up the copy automatically.

**Not seeded:** the admin turns it on from the screen.

## C. Member import

**`POST /imports/members`** (`records.write`). The request, response and statuses follow the brief.

**Limits and dry run**
- More than 1000 rows is 422 `IMPORT_TOO_LARGE`.
- `dryRun: true` runs the same logic against an in-memory picture of what the real run would create, and writes nothing. A test checks that its counts and row statuses equal the real run's.

**Matching**
- **Contact:** by email (any case), then by phone, digits only. An 8-digit number also matches with 852 in front, and the other way round.
  - As on the website, when the row has an email, a phone match only counts for a contact without an email.
  - The same person twice in the file becomes one contact.
- **Existing contacts:** only empty fields are filled in.
- **New contacts** get `source: "Import"`.

**Company**
- Matched by name, ignoring case and spacing; otherwise created.
- Linked only when the contact has no company.
- A contact at another company isn't moved. The row says "Already at X; membership added to Y."

**Plan and membership**
- **Plan:** matched by name among all plans. A blank plan means a contact only. An unknown plan is an error, e.g. `Plan "Hotdesk" not found. Plans: Hot desk, Private office`.
- **Who it's for:** a company membership with the contact as main contact, or "this person only".
- **Price and seats:** `price` overrides the plan's price; seats default to 1.
- **Meeting room hours:** private office is 2 h per desk; otherwise the plan's hours.
- **Status:** `expired` if the end date is before today (HK), otherwise `active`.
- **Already exists** (same holder, plan and start date): `skip`, "Already has this membership".

**Statuses**
- `skip` is also used for a row with nothing new for an existing contact, e.g. the same person's second row with no plan: "Already in the CRM; nothing to add."
- Re-running the same file gives only skips (and the same errors). Notes aren't added twice.

**Side effects**
- **Off:** no email, WhatsApp, automations, suggested messages, calendar, Xero, invoices or loyalty.
- **On:** the meeting room allowance follows the new memberships, with the same rule as creating one in the CRM. It isn't logged on the timeline and the credit ledger isn't touched.
- **Recorded:**
  - "Imported from the members list" on each contact's timeline;
  - notes as a note on the contact;
  - one audit entry, `import.members`, with the counts.

## D. Tours

- **Tours stay `CalendarEvent` with `type: "tour"`.** New fields: `interest`, `teamSize`, `source`, `requestedNote`, `outcome`.
- **Statuses:** `requested | confirmed | done | no_show | cancelled`.
- **Not in Google Calendar:** tours are never pushed there.

| Endpoint | Who | Notes |
|---|---|---|
| `GET /tours?view=requests\|upcoming\|past&limit=` | any signed-in user | Views, sort orders and `contactId` population as in the brief. `{ items }`. |
| `PATCH /tours/:id` | `records.write` | `{ status?, startAt?, endAt?, notes?, outcome? }` → `{ ...tour, promptId }` |

**PATCH rules**
- **To `confirmed`** needs `startAt`, otherwise 400. It creates a `tour_confirmation` suggestion with the date and time (HK).
  - Re-confirming at a new time makes a new suggestion. Confirming again at the same time doesn't.
- **To `done`** creates the `tour_followup` suggestion. It uses the same key as the daily rule, `tour_fu:<tour id>`, so the job never makes a second one. If one already exists, its id is returned while it's still open.
- **Overlap:** another confirmed tour overlapping the slot is 409 `SLOT_BUSY`.
- **When `endAt` isn't sent,** the tour keeps its length (30 minutes by default).

**Daily tour rules:** they now skip tours that are requested, no-show or cancelled.

**"Log a tour" (`POST /calendar-events`, type tour)**
- **Difference from the brief:** the contact page still sends the old statuses. The backend stores them as:
  - `completed` → `done`;
  - `scheduled` → `confirmed` (a tour booked ahead), or `done` if the time has passed.
- Source is `crm`, and `metadata.interest` is copied to `interest`.

**Website intake:** `POST /api/v1/webhooks/banyan-tours`.
- **Auth:** same as the booking webhook. `X-Banyan-Token` must be `BANYAN_CRM_TOKEN`, and `X-Banyan-Signature` is the hex HMAC-SHA256 of the raw JSON body, keyed with the token.
- **Body:** as in the brief. `preferred_time` is `morning` (10:00), `lunchtime` (12:30), `afternoon` (15:00) or `HH:MM`.
- **Validation:** 422 `VALIDATION_ERROR` with `details.fields`. The date must be today or later (HK), and `consent` must be true.
- **What it does:**
  - creates the contact, with whatsapp, preferred channel and the referral;
  - creates a `requested` tour, e.g. with `requestedNote` "Wed 16 Dec, morning";
  - sends an in-app notification to the team, "New tour request from …".
- **Nothing is sent to the visitor.** A retried request (same person, same time, still requested) returns the same tour.
- **Response:** `201 { success, data: { id, contactId, created } }`.
- **Rate limits (difference):** the requests come from the WordPress server, so a per-IP limit would cap all visitors together. Instead:
  - 10 per 15 minutes per visitor email;
  - 120 per 15 minutes per IP.

## E. Virtual Office applications

**Storage:** MongoDB GridFS, bucket `privateFiles`, in the existing database.
- `Document` records have `private: true`, `storage: "gridfs"`, `storageKey`, `kind`, `contentType`, `size` and `applicationId`.
- **Private documents are hidden everywhere else:**
  - `GET /documents` and `/documents/:id`;
  - the related-records panel;
  - the assistant.

| Endpoint | Who | Notes |
|---|---|---|
| `GET /applications?type=virtual_office&status=open\|<status>\|all&limit=` | `records.write` | Items with `contactId` populated and `documentCount` |
| `GET /applications/:id` | `records.write` | Full record with `documents: [{ _id, kind, name, size, contentType, createdAt }]` and `reviewedBy{name}`. Opening a submitted one sets `in_review`. |
| `PATCH /applications/:id` | `records.write` | `{ status?, notes? }`. Status may be `submitted`, `in_review`, `needs_info` or `rejected`; approving goes through `/approve`. 409 `APPLICATION_CLOSED`. Rejecting sends nothing. |
| `POST /applications/:id/approve` | `records.write` | `{ planId, startDate }` → `{ membershipId, contactId, companyId, promptId }` |
| `POST /applications/:id/request-info` | `records.write` | `{ message }` → `{ promptId }`; status `needs_info` |
| `GET /documents/:id/download` | `records.write` | `{ url, expiresAt }`: a signed link valid for 10 minutes. Audit-logged as `document.link`. |
| `GET /documents/:id/file?exp&uid&sig` | the signed link | The file, `Content-Disposition: inline`, `Cache-Control: no-store`. Audit-logged as `document.open` with who opened it. A wrong or expired link is 403. |

**Approve**
- Matches or creates the company by `companyName`, and links the applicant to it if they have no company.
- Creates the Virtual Office membership (company membership, applicant as main contact) and sets the application to approved with `membershipId`.
- Creates the `vo_welcome` suggestion, with plan, company, start date and mail handling.

**Request info**
- Creates a `vo_documents_needed` suggestion whose body, and WhatsApp text, is the message. It uses the contact's preferred channel.

**Difference: reads need `records.write` too.** The brief puts the whole staff API under `records.write`. Read-only users get 403 on the list as well, because the records hold identity details.

**Website intake:** `POST /api/v1/webhooks/banyan-applications` (multipart/form-data).
- **Auth:** same token header. The signature is the HMAC of the **raw multipart body exactly as sent**, so the plugin must build the body itself, then sign it and send it unchanged.
- **Fields and files:** as in the brief. Notes:
  - `directors` may be repeated, sent as `directors[]`, or sent as a JSON list.
  - The BR certificate is required when `br_number` is given, or when `registered_in_hk` is true.
  - A file field may end in `[]`.
- **File checks:**
  - **type:** PDF, JPG, PNG or HEIC, checked from the file's content;
  - **size:** ≤ 10 MB each and ≤ 30 MB in total. A body over about 32 MB is refused with 413.
- **Errors:** 422 `VALIDATION_ERROR` with `details.fields` per field. Nothing is stored from a failed upload.
- **On success:** the contact, the Application and its Documents are saved, the team gets a notification, and the response is `201 { id, contactId }`.
- **No email to the applicant.** No form contents are written to the webhook log.
- **Rate limit:** 30 per 15 minutes per IP.

**Retention**
- A job checks hourly and runs once a day after 03:00 HK.
- **Rejected applications:** documents (files and records) are deleted 90 days after rejection.
- **Approved applications:** documents are kept while the membership is live, and deleted 5 years after it ends.
- **The 5 years** follow Hong Kong's customer due diligence record-keeping for company service providers. Please confirm this with the owner.

## F. Referral links

- **Contact fields:** `referralCode` (7 characters, A–Z and 2–9 without O, I, L, 0, 1; unique per workspace), `referredBy`, `referredAt` and `referralDiscountUsedAt`.

| Endpoint | Who | Notes |
|---|---|---|
| `GET /referrals/settings` | any signed-in user | `{ discountPercent }`, default 0 |
| `PATCH /referrals/settings` | admin | A whole number from 0 to 100, else 400 `INVALID_SETTINGS`. Audit-logged. |
| `GET /contacts/:id/referral` | any signed-in user | `{ code, link, referredBy, referred: [{ contact, at, firstPurchaseAt, discountUsedAt }] }`; the link is `${PUBLIC_WEBSITE_URL}/?ref=${code}` |
| `POST /contacts/:id/referral` | `records.write` | Creates the code if it's missing (idempotent); same shape |
| `GET /api/v1/webhooks/banyan-referral-check?code=&email=` | WordPress | `{ valid, discountPercent }`. The signature is the HMAC of the query string after `?`, exactly as sent. |

**Attribution**
- Only a contact **created** by that intake is attributed. Existing contacts, self-referrals and unknown codes are ignored.
- It sets `referredBy` and `referredAt`, and adds a timeline entry on both contacts.
- **Where `ref` is read:**
  - **tour and VO application:** the `ref` field;
  - **website forms:** `ref` in the submission;
  - **day pass (Stripe):** `ref` in the Checkout Session metadata;
  - **booking sync and webhooks:** a **top-level `ref`** in the payload. `booking.ref` is the booking reference, so the referral code can't go there.
- **Public enquiry endpoint:** `/public/enquiries` doesn't read `ref`, because it isn't in the brief's list.

**Discount check:** `valid` only when all of these hold:
- the code exists;
- the discount is above 0;
- the email isn't the referrer's;
- that email has no paid booking or day pass yet;
- it hasn't already used the discount.

**Discount used:** `referral_discount_applied: true` sets `referralDiscountUsedAt`.
- on a paid booking: top level, or on `booking`;
- on a day pass: in the session metadata.

The referral fields are kept out of the booking's stored WordPress copy, so existing bookings aren't re-pushed to Google Calendar.

**KPIs:** the referral table in `/reports/kpis` now counts contacts with `referredBy`, as well as the earlier "source mentions a referral" rule.

## G. Prompt kinds added

- **New kinds:** `tour_confirmation` (category `follow_up`), `vo_welcome` and `vo_documents_needed` (category `virtual_office`).
- **In the rules list:** all three are `automatic: false` and show in `GET /prompts/rules` as manual.
- **Templates:** the migration seeded a template for each, named after the rule, and linked it to its rule.
- **When a rule has no linked template:** a category's template named after the rule now wins over the newest one. This matters because the two VO kinds share a category.
- **Nothing is sent.**

## Migration `20261209-round`

1. **Indexes:**
   - applications;
   - documents (`applicationId`);
   - contacts (unique referral code per workspace, `referredBy`);
   - calendar events (tours).
2. **Existing tours:** done if the time has passed, otherwise confirmed; source `crm`; interest copied from the metadata.
3. **Templates:** the three templates above, linked to their rules. Existing templates with those names would be left alone.

**Production:** dry run first, then applied.
- **Dry run said:**
  - 4 index sets;
  - 1 tour → done, with source and interest;
  - 3 templates created and linked.
- **Checks before applying (read-only, flags only):**
  - the one tour is a TEST record;
  - no templates with those names existed;
  - no contact had a referral code.
- **After applying:** the runner shows the migration as applied, with the same counts.

## Tests

`tests/round-2026-12-09.test.js`, 8 tests. The full suite is **132 of 132**.

- **Unit:**
  - file type sniffing (PDF, JPG, PNG, HEIC, fakes);
  - signed links (expiry, other document, other user);
  - referral codes;
  - phone variants;
  - tour status mapping and request validation;
  - account code resolution.
- **A:**
  - settings validation and audit;
  - account check (422 for an archived code), the 10-minute cache, and `other`/default kept in sync;
  - `revenueType` on invoices;
  - every resolution path to the right code;
  - `NoTax` with 0 tax and `Exclusive` with tax;
  - a missing code is 409, with nothing sent to Xero.
- **B:**
  - settings validation;
  - CC on automatic emails, none on manual unless `includeManual`, BCC mode;
  - no copy to the recipient themselves, none on staff emails;
  - `copiedTo` and `copyMode` recorded.
- **C:**
  - matching by email and by 8-digit phone;
  - the same person twice in the file;
  - an unknown plan, and the "already at" message;
  - office hours per desk, expired status, the allowance;
  - dry run equals the real run;
  - a re-run gives only skips;
  - no prompts and no emails.
- **D:**
  - "Log a tour" mapping;
  - signed intake (401, 422, retry gives the same tour, notification, no email);
  - views;
  - confirm, and confirm without a time;
  - `SLOT_BUSY`;
  - done creates the follow-up, and the daily job doesn't duplicate it;
  - no-show.
- **E:**
  - signed multipart (401);
  - content check, missing files, the 10 MB limit; nothing stored on failure;
  - list and detail, with read-only refused;
  - private documents hidden from `/documents`;
  - the signed link works; a tampered link or another document is 403;
  - both audit entries;
  - request info, approve, and closed applications;
  - retention at 89 and 91 days; approved documents kept.
- **F:**
  - code and link, idempotent;
  - settings validation;
  - attribution of a new contact only, not existing contacts, not self-referrals, not unknown codes;
  - referral card;
  - discount check (setting 0, valid, own code, used once, already a customer) and the signature;
  - booking payload mapping;
  - KPI.
- **G:**
  - rules list;
  - migration dry run writes nothing, then applying moves tours, creates and links templates, and is idempotent;
  - each VO kind gets its own template.

## What the owner needs to do

1. **Xero:**
   - Check that `XERO_CLIENT_ID` and `XERO_CLIENT_SECRET` are set on Render.
   - Connect Xero, then in Settings → Integrations → "Xero sales accounts", click "Use Banyan's codes" and save. Saving checks each code against Xero.
   - Do the first real sync with a TEST contact.
   - Leave `XERO_DEFAULT_TAX_TYPE` unset so invoices go as NoTax.
   - `XERO_SALES_ACCOUNT_CODE` is now only a last fallback; it can stay unset.
2. **Copy of emails:** turn it on in Settings → Workspace → "Copy of customer emails": `jojo@banyanworkspace.com`, CC, automatic emails only.
3. **Retention:** confirm the 90-day rule for rejected applications and the 5-year rule after a Virtual Office ends.
4. **Referral discount:** set the percentage in Workspace → "Referral links". It's 0 until then, so WordPress offers no discount.
5. **Tour confirmation template:** the CRM doesn't have Banyan's street address. Add it to the seeded "Tour confirmation" template (Settings → Templates) before sending one.
6. **Download links:**
   - If `PUBLIC_API_URL` is set on Render, links use it.
   - Otherwise they use the request's host. Behind Render's proxy that needs `TRUST_PROXY_HOPS` set, so the links are https.

## For the WordPress plugin round

- **Tours:** `POST /api/v1/webhooks/banyan-tours`, JSON, signed like the booking webhook.
- **VO sign-up:** `POST /api/v1/webhooks/banyan-applications`, multipart.
  - Sign the exact body bytes you send. Build the body yourself, or sign what `wp_remote_post` would send.
- **Referral check:** `GET /api/v1/webhooks/banyan-referral-check?code=&email=`. Sign the query string after `?`.
- **Referral code on bookings:** send it as top-level `ref` on booking payloads, with `referral_discount_applied: true` on a paid booking that used it.
- **Day passes:** put `ref` and `referral_discount_applied` in the Stripe Checkout Session metadata.

## Follow-up 10 Dec: day passes sold by the WordPress checkout

**Commit:** `39ede37`. Tests: 136 of 136 pass. All of them use fake signed Stripe events; no Stripe calls and no charges.

**What changed** (`src/services/dayPassPurchase.service.js`):
- A paid Checkout Session with **no `payment_link`** and `metadata.kind = "day_pass"` is now recorded the same way as a Payment Link purchase:
  - the contact comes from `customer_details` (email, phone). `metadata.first_name` and `last_name` win over the card holder's name. `metadata.phone` is used when Stripe has no phone.
  - one won deal per session id (replays and duplicate events don't add a second one);
  - `isTest` and the `test_booking` tag in test mode;
  - referral attribution from `metadata.ref` (new contacts only, as before);
  - `referralDiscountUsedAt` when `referral_discount_applied` is `"true"`.
- **Amount:** the deal value is `amount_total`, which is the discounted amount.
- **Deal metadata** also keeps:
  - `paymentConfirmationSource: "wordpress_checkout"`;
  - `listAmount`, from `list_amount`;
  - `referralPercent`, `referralDiscountApplied` and `referralCode`;
  - `clientReferenceId` (`DAYPASS-…`) and `wpProduct`.
- **Refunds** (`charge.refunded`) and `payment_intent.succeeded` find these deals as they do Payment Link deals.
- **Payment Link handling is unchanged.** A session that has a `payment_link` never takes the new path.

**Product keys accepted in `metadata.product`.** Matching ignores case; spaces and hyphens count as `_`.

| CRM product | Accepted values |
|---|---|
| `half_day_pass` (Half Day Pass) | `half_day_pass`, `half_day`, `half`, `halfday` |
| `day_pass` (Day Pass) | `day_pass`, `day`, `full_day`, `full_day_pass`, `daypass` |
| `day_pass_10` (10-Day Package) | `day_pass_10`, `10_day`, `10_day_pass`, `10_day_package`, `ten_day`, `ten_day_pass`, `ten_day_package`, `day_pass_package`, `package` |

- If `product` doesn't match, the CRM tries `product_name` against the labels ("Half Day Pass", "Day Pass", "10-Day Package").
- If neither matches, the event is marked ignored with reason `unknown_day_pass_product`, and the webhook log reads: Day pass product "…" isn't known (expected half_day_pass, day_pass or day_pass_10).
- **WP:** please send one of the three CRM keys exactly (`half_day_pass`, `day_pass`, `day_pass_10`).

**Test-mode webhook endpoint.** The CRM has one Stripe endpoint, `POST <API base>/api/v1/webhooks/stripe`, verified with `STRIPE_WEBHOOK_SECRET`.
- Stripe gives a test-mode endpoint its own signing secret. So `STRIPE_WEBHOOK_SECRET` now takes a comma-separated list: the live secret, then the test-mode one.
- I can't confirm from here that a test-mode endpoint is registered in Stripe. The database in my local env has no Stripe events, and I have no Stripe dashboard access.
- **The owner needs to:**
  1. In Stripe (test mode) → Developers → Webhooks, add the same URL, or check that it's already there.
  2. Subscribe it to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded` and `payment_intent.succeeded`.
  3. On Render, add its signing secret to `STRIPE_WEBHOOK_SECRET` after a comma, then redeploy.
- **Check it worked:** make a test purchase on the draft page with Stripe's test card. A test day pass deal (`isTest`, contact tagged `test_booking`) should appear, and the webhook log should show the event as processed.
- If Stripe shows the delivery failing with 400 `INVALID_STRIPE_SIGNATURE`, the secret is missing or wrong.

## Follow-up 10 Dec (Xero scopes)

**Commit:** `bfae269`. Tests: 138 of 138 pass, with no calls to Xero.

- **Cause of `invalid_scope`:** Banyan's Xero app was created after 2 March 2026, so it only accepts Xero's granular scopes. The CRM still asked for `accounting.transactions`.
- **New default scopes:** `openid profile email accounting.invoices accounting.contacts accounting.settings offline_access`.
  - The CRM only calls `/Invoices`, `/Invoices/:id/OnlineInvoice`, `/Contacts` and `/Accounts`, so payments scopes aren't needed.
- **Override:** set `XERO_SCOPES` on Render (space-separated) to replace the list without a code change. Leave it unset to use the default. It's documented in `.env.example`.
  - Render restarts the service when an env var changes.
  - Xero asks the user to connect again after the scopes change.
- **Other places checked:**
  - The refresh-token request sends no scope, so it's unchanged.
  - The saved integration config now records the scope Xero actually granted (falling back to the requested list).
  - Nothing else hard-codes the list.
- **Tests** (`tests/xero-scopes.test.js`): the authorise URL uses the default scopes, and setting `XERO_SCOPES` changes them.
- **Next step:** in Settings → Integrations, click Connect Xero again.
