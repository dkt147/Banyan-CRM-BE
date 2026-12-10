# CRM backend round 9 Dec: Xero accounts, email copy, member import, tours, VO applications, referrals

## Background

- **Client messages on 9 Dec:**
  - She sent the Xero app details and Banyan's chart of accounts (a separate sales account per product).
  - She asked to CC Jojo (`jojo@banyanworkspace.com`) on automatic emails.
  - Jojo is preparing the members list for import.
- **This round also starts phase 2:**
  - the "Book a tour" page;
  - online Virtual Office sign-up with documents;
  - referral links.
- **Not in this round:**
  - the member portal (a separate round, after scoping);
  - the booking page redesign (WordPress, when the photos arrive).

**The frontend is already built against the contract below.** Frontend commit: see the reply. Each screen shows "needs the latest server update (round 9 Dec)" on a 404.

| Section | Screen | File |
|---|---|---|
| A | Settings → Integrations → "Xero sales accounts"; invoice form "Xero account type" | `src/xero/XeroSettingsCard.jsx`, `src/pages/Invoices.jsx` |
| B | Settings → Workspace → "Copy of customer emails" | `src/components/EmailCopySettings.jsx` |
| C | Memberships → Members tab → "Import members" | `src/imports/MemberImport.jsx` |
| D | More → Tours (`/tours`) | `src/pages/Tours.jsx` |
| E | More → VO applications (`/applications`) | `src/pages/Applications.jsx` |
| F | Contact page "Referrals" card; Workspace → "Referral links" | `src/components/ReferralCard.jsx`, `src/components/ReferralSettings.jsx` |

**Rules that still apply:**
- **Nothing goes to a customer automatically.** Every customer message is a suggested message for Jojo to review, except the existing transactional emails.
- **Never touch the Library**, its calendar or any real booking. Use TEST records only.
- **Live Xero is real accounting data.** Don't create, change or delete anything there from tests. Mock the Xero API. The first real sync is done by the owner, with a TEST contact, after you reply.
- **No secrets in files or replies.** The owner has set (or will set) `XERO_CLIENT_ID` and `XERO_CLIENT_SECRET` on Render.
- **The Stripe test mode is intentional.**
- **Error shape:** `{ code, message }`, with plain-English messages. They're shown to staff as they are.

---

## A. Xero: a sales account per type of sale

Today `syncXeroInvoice` sends every line to `env.XERO_SALES_ACCOUNT_CODE` and fails if that's not set. Banyan has one account per product:

| `revenueType` | Label in the CRM | Banyan's code |
|---|---|---|
| `meeting_room` | Meeting rooms (Small, Large) | 40002 |
| `venue_hire` | Venue hire (Library, entire venue, photoshoots) | 40003 |
| `individual_membership` | Hot desk, dedicated desk, Library membership | 40052 |
| `private_office` | Private office memberships | 40053 |
| `day_pass` | Day passes | 40054 |
| `additional_services` | Virtual Office, lockers, printing | 40055 |
| `events` | Event tickets | 40076 |
| `other` | Anything else | 40001 |

**Don't hard-code these codes.** The admin saves them on the screen ("Use Banyan's codes" fills them in).

### A1. Settings

- **Storage:** `Workspace.settings.xero = { accountCodes: { <revenueType>: "<code>" }, defaultAccountCode }`.
- **`GET /integrations/xero/settings`** (any signed-in user) returns `{ connected, organisationName, accountCodes, defaultAccountCode, taxType }`:
  - `connected`: the Xero integration has status connected;
  - `organisationName`: the connected tenant name;
  - `taxType`: `env.XERO_DEFAULT_TAX_TYPE` or null.
- **`PATCH /integrations/xero/settings`** (admin) takes `{ accountCodes, defaultAccountCode }`:
  - **Keys:** only the 8 types above; an unknown key is 400 `INVALID_SETTINGS`.
  - **Codes:** 1–10 letters or digits; `null` or `""` removes one.
  - `accountCodes.other` and `defaultAccountCode` mean the same; keep both in sync.
  - **When Xero is connected,** check every code against the tenant's accounts. Any code that isn't an ACTIVE account of class REVENUE is 422 `INVALID_ACCOUNT_CODE`, with a message naming the code(s), e.g. "40099 isn't an active sales account in Xero."
  - When Xero isn't connected, save without checking.
  - Audit-log the change.
- **`GET /integrations/xero/accounts`** (any signed-in user) returns `{ items: [{ code, name, type, status }] }`:
  - from Xero `GET /Accounts` with `where=Class=="REVENUE"`;
  - cache it for 10 minutes;
  - 409 `XERO_NOT_CONNECTED` when Xero isn't connected.

### A2. Invoice type

- **`Invoice.revenueType`:** one of the 8 values, or null. Accept it on `POST`/`PATCH /invoices` (an invalid value is 400), and return it everywhere. The form sends `null` for "Automatic".
- **Resolving the type at sync,** in this order:
  1. `invoice.revenueType` if set;
  2. the membership's plan type (`invoice.membershipId → plan.type`):
     - `private_office` → `private_office`;
     - `virtual_office` → `additional_services`;
     - `membership` (coworking) → `individual_membership`;
  3. the source in `invoice.metadata`:
     - a room booking: `venue_hire` if the room is the Library, otherwise `meeting_room`;
     - a day pass → `day_pass`;
     - an event → `events`;
  4. otherwise `other`.
- **Resolving the account code:**
  - `accountCodes[type]`, then `defaultAccountCode`, then `env.XERO_SALES_ACCOUNT_CODE` (kept as a last fallback);
  - if none of these is set: 409 `XERO_ACCOUNT_CODE_MISSING`, "Set the Xero account code for <label> under Settings → Integrations."
  - **Remove** the hard `requireEnvironment("XERO_SALES_ACCOUNT_CODE")`.
- **Tax:** Hong Kong has no sales tax.
  - If `XERO_DEFAULT_TAX_TYPE` is unset and `invoice.tax` is 0, send `LineAmountTypes: "NoTax"` and don't send `TaxAmount` or `TaxType`.
  - Otherwise, keep the current behaviour.
- **Keep:**
  - `Status: "DRAFT"`;
  - the existing contact matching;
  - the paid/cancelled guards.
- **Save** `metadata.xeroAccountCode` and `metadata.xeroRevenueType` on the invoice, and return them in the sync response.
- **The pull sync** (`xeroInvoiceSync.service.js`) is unchanged.

**Tests (mocked Xero):**
- each resolution path;
- missing code → 409;
- `NoTax` when the tax is 0;
- an invalid code on PATCH → 422 when connected.

---

## B. Copy of customer emails (CC/BCC Jojo)

- **Storage:** `Workspace.settings.emailCopy = { enabled: false, address: null, mode: "cc", includeManual: false }`.
- **`GET /workspace/email-copy`** (any signed-in user) returns that object.
- **`PATCH /workspace/email-copy`** (admin):
  - `address` must be a valid email when `enabled` is true;
  - `mode` is `cc` or `bcc`;
  - otherwise 400 `INVALID_SETTINGS`;
  - audit-log the change.
- **Where it applies:** `sendCustomerEmail`, i.e. the emails sent to customers:
  - day pass emails;
  - renewal emails, when turned on;
  - website form auto-replies;
  - suggested messages sent by hand, only when `includeManual` is true.
- **How it applies:**
  - add the address as `Cc:` or `Bcc:` (the `buildMime` cc/bcc support already exists);
  - skip it when the address is the recipient.
- **Where it doesn't apply:**
  - staff notifications (`sendWorkspaceEmail` to the team);
  - anything that isn't to a customer.
  
  Check `formSubmission.service.js`: only the auto-reply to the person who filled in the form gets the copy.
- **Recording:** add `copiedTo` and `copyMode` to the outbound email record.
- **WordPress booking confirmations** get their own plugin setting (see the WP round doc). **Stripe receipts** can't be copied.

**The owner wants this on** for `jojo@banyanworkspace.com`, CC, automatic emails only. The admin will turn it on from the screen after deploy; don't seed it.

---

## C. Member import

**`POST /imports/members`** (`records.write`).

**Request body:**
```
{ dryRun: boolean,
  rows: [{ row, firstName, lastName, email, phone, company, plan, startDate, endDate, price, seats, notes }] }
```
- `row` is the spreadsheet row number, which we echo back.
- **Dates** are `YYYY-MM-DD` (already parsed by the screen) or `""`.
- At most **1000 rows**; more is 422 `IMPORT_TOO_LARGE`.
- Rows the screen found invalid (no name, no email or phone, a bad date) are not sent.

**Returns:**
```
{ summary: { rows, contactsCreated, contactsMatched, companiesCreated, companiesMatched, membershipsCreated, skipped, errors },
  results: [{ row, status: "create"|"update"|"skip"|"error", message, contactId?, companyId?, membershipId? }] }
```
- `create`: a new contact.
- `update`: an existing contact matched (with a new membership, if any).
- `skip`: nothing to do.
- `error`: the row was not imported. The message is shown as it is, e.g. `Plan "Hotdesk" not found. Plans: Hot desk, Dedicated desk, …`.

**`dryRun: true` runs the same logic and writes nothing.** The counts must match what the real run would do.

**Rules per row:**
1. **Contact:**
   - **Match:** by email (case-insensitive), then by normalised phone (digits only; an 8-digit number gets +852).
   - **Matched:** fill in only empty fields; never overwrite.
   - **New:** create it with `source: "Import"`.
   - **Same person twice in the file:** match within the file too, so they become one contact.
2. **Company** (if given):
   - **Match:** by name (case-insensitive, trimmed); otherwise create it.
   - **Link:** link the contact if it has no company.
   - **Different company:** if the contact is already at a different company, don't move them. Status `update`, message "Already at <X>; membership added to <company>."
3. **Plan:**
   - **Match:** by name (case-insensitive) among all plans, active or not.
   - **Blank plan:** contact only, with the message "No plan: contact only".
   - **Unknown plan:** `error`.
4. **Membership:**
   - **Who it's for:** with a company, a company membership with this contact as the main contact. Otherwise, a "this person only" membership.
   - **Price and seats:** `price` overrides the plan price; `seats` defaults to 1.
   - **Meeting room hours:** use the same rules as creating a membership in the CRM (private office: 2 per desk).
   - **Status:** ended if `endDate` is before today (HK), otherwise active. Use the existing ended status name.
   - **Already exists** (same holder, plan and start date): `skip`, "Already has this membership". This makes re-running the same file safe.
5. **Notes:** add them as a note on the contact.

**Side effects are OFF for imports:**
- no emails or WhatsApp;
- no automations or workflows;
- no suggested messages (welcome etc.);
- no Google Calendar;
- no Xero;
- no invoices;
- no loyalty points.

**What it does record:**
- a timeline entry "Imported from the members list" on each contact;
- one audit-log entry with the counts.

Rows are independent: one failing row doesn't stop the others.

**Tests:**
- matching by email and by phone;
- duplicates within the file;
- an unknown plan;
- re-running is idempotent;
- dry run vs real counts are equal;
- no prompts or emails are created.

---

## D. Tours (phase 2)

Tours stay `CalendarEvent` with `type: "tour"` (8 Dec), and are not added to Google Calendar.

### D1. Fields
- `status`: `requested | confirmed | done | no_show | cancelled`.
- `interest`: `hot_desk | dedicated_desk | private_office | virtual_office | meeting_room | events | other`.
- `teamSize`, `source` (`website | crm`), `requestedNote` (the time the visitor asked for, as text), `outcome`, `contactId`.
- **Migration** for tours without a status:
  - `done` if `startAt` is in the past;
  - otherwise `confirmed`;
  - `source: "crm"`.

### D2. Staff API (`records.write` for writes)

**`GET /tours?view=requests|upcoming|past&limit=`**
- `requests`: status requested, oldest first.
- `upcoming`: status confirmed and `startAt ≥ now − 2 h`, soonest first.
- `past`: done, no_show or cancelled, or confirmed with `startAt < now − 2 h`; newest first.
- Populate `contactId` with `firstName lastName email phone companyId{name}`.

**`PATCH /tours/:id { status?, startAt?, endAt?, notes?, outcome? }`**
- **To `confirmed`:** needs `startAt`, otherwise 400. Creates a suggested message of a new manual kind, `tour_confirmation`:
  - label "Tour confirmation";
  - template category `follow_up`;
  - a default draft with the date and time (HK) and the address.

  Return `{ ...tour, promptId }`.
- **To `done`:** creates the existing `tour_followup` suggested message, if there isn't already an open one for this tour, and returns `promptId`. Make sure the daily job doesn't create a second one for the same tour.
- **Overlap:** 409 `SLOT_BUSY` if another confirmed tour overlaps `startAt–endAt`.
- **Log a tour** from the contact page (8 Dec) creates `status: "done"`, `source: "crm"` (it's logged after the visit).
- Add `tour_confirmation` to `GET /prompts/rules` as `automatic: false`.

### D3. Website intake (from the WP "Book a tour" page)

**`POST` on the existing WordPress intake route** (same auth as the booking sync). Body:
```
{ name, email, phone, whatsapp?, preferred_channel?, interest, team_size?, preferred_date, preferred_time, message?, consent, ref? }
```
It does the following:
- `findOrCreateContact` (with whatsapp, preferredChannel and the referral, see F);
- creates a tour with:
  - `status: "requested"`;
  - `source: "website"`;
  - `startAt` = preferred date and time in HK;
  - `requestedNote` = "Wed 16 Dec, morning" or similar;
- a staff notification, "New tour request from …".

**No email to the visitor:** the website shows the confirmation on the page.

**Validation:** 422 with field errors; `preferred_date` must be today or later (HK).

**Rate limits:** the same as the other public intake.

---

## E. Virtual Office applications (phase 2)

Banyan offers registered addresses, so applications collect identity and company documents. Treat them as personal data under the PDPO:
- private storage only;
- short-lived links;
- every access logged;
- deletable.

**Storage:** there is no file storage in the backend today. Use **MongoDB GridFS** in the existing database (a `privateFiles` bucket), so no new provider account is needed. Never serve files from a public URL.

### E1. Model `Application`

```
{ workspaceId, type: "virtual_office", status: submitted|in_review|needs_info|approved|rejected,
  contactId, companyId?, applicantName, companyName, brNumber?, businessNature?, directors: [String],
  planId?, planName?, startDate?, mailHandling: hold|forward|scan, forwardAddress?, message?,
  documents: [Document ids], consentAt, source: "website", notes?, reviewedBy?, reviewedAt?, membershipId? }
```

`Document` gets:
- `storage: "gridfs"`;
- `storageKey` (the GridFS id);
- `kind` (`id_document | br_certificate | ci_certificate | address_proof | other`);
- `contentType`, `size`, `private: true`, `applicationId`.

### E2. Staff API (`records.write`)

- **`GET /applications?type=virtual_office&status=open|<status>|all&limit=`**
  - `open` = submitted, in_review and needs_info.
  - Items include `contactId` (populated), `companyName`, `planName`, `documentCount`, `status` and `createdAt`.
- **`GET /applications/:id`:** the full record with `documents: [{ _id, kind, name, size, contentType }]` and `reviewedBy{name}`.
  - Opening a `submitted` application sets it to `in_review`.
- **`GET /documents/:id/download`** returns `{ url, expiresAt }`:
  - a signed link to a streaming route, valid for 10 minutes;
  - sent with `Content-Disposition: inline`;
  - **audit-logged** (user, document, time).
  - Only `records.write` users can open private documents.
- **`PATCH /applications/:id { status?, notes? }`:**
  - 409 `APPLICATION_CLOSED` when it's already approved or rejected.
  - Rejecting sends nothing.
- **`POST /applications/:id/approve { planId, startDate }`:**
  - matches or creates the company by `companyName`;
  - creates the Virtual Office membership (company membership, applicant as the main contact);
  - sets the status to approved, with `membershipId`;
  - creates a suggested message of a new manual kind, `vo_welcome` ("Virtual Office welcome": address, mail handling, how to collect).
  - Returns `{ membershipId, contactId, companyId, promptId }`.
  - 409 `APPLICATION_CLOSED` when it's already closed.
- **`POST /applications/:id/request-info { message }`:**
  - sets the status to `needs_info`;
  - creates a suggested message of a new manual kind, `vo_documents_needed`, with `message` as the body (preferred channel);
  - returns `{ promptId }`.
- **Notifications:** staff are notified on new applications, and when an applicant uploads more documents (WP re-upload link, later).

### E3. Website intake (multipart, from WordPress server to CRM)

**Fields:**
- **Applicant:** name, email, phone, whatsapp?, preferred_channel?
- **Company:** company_name, br_number?, business_nature, directors[]
- **Service:** plan_name, start_date, mail_handling, forward_address?
- **Other:** message?, consent (required), ref?

**Files:**
- **Required:**
  - `id_document`: 1–4 files;
  - `address_proof`: 1 file;
  - `br_certificate`: 1 file (if the company is registered).
- **Optional:** `ci_certificate`.
- **Types:** PDF, JPG, PNG or HEIC.
- **Size:** ≤ 10 MB each, ≤ 30 MB in total.
- **Content check:** check the type by its content, not only by the name.

**What it does:**
- `findOrCreateContact`;
- creates the Application and the Documents;
- sends the staff notification;
- **sends no customer email.**

**Retention:** delete documents of rejected applications 90 days after rejection, with a daily job.
- Keep approved ones while the membership is live.
- Keep them for 5 years after it ends: Hong Kong's customer due diligence rules for company service providers. Note this in the reply so the owner can confirm.

---

## F. Referral links (phase 2)

- **Contact fields:**
  - `referralCode`: unique per workspace, 7 characters, A–Z and 2–9 without O, I, L, 0 or 1;
  - `referredBy` (a Contact id) and `referredAt`;
  - `referralDiscountUsedAt`.
- **Settings:** `Workspace.settings.referral = { discountPercent: 0 }`.
  - `GET /referrals/settings` (any signed-in user);
  - `PATCH /referrals/settings { discountPercent }` (admin): a whole number from 0 to 100.
- **`GET /contacts/:id/referral`** returns:
  ```
  { code, link, referredBy, referred: [{ contact, at, firstPurchaseAt, discountUsedAt }] }
  ```
  - `code` and `link` are null when there's no code yet.
  - `link` = `${PUBLIC_WEBSITE_URL}/?ref=${code}`.
  - `referredBy` is a populated contact or null.
  - `firstPurchaseAt` is their first paid booking or day pass.
- **`POST /contacts/:id/referral`** (`records.write`): creates the code if it's missing (idempotent), and returns the same shape.
- **Attribution:** every website intake (booking sync, day pass, form, tour, VO application) may carry `ref`. If the code is valid and the contact is new (created by this intake), set `referredBy`, `referredAt` and a timeline entry on both contacts. Otherwise, ignore it.
  - **Existing contacts aren't referred.** If the contact already existed, there's no referral.
  - **Self-referral is ignored.**
- **Discount check for WordPress:**
  - `GET` on the WordPress route `referral/check?code=&email=` returns `{ valid, discountPercent }`;
  - `valid` only if the code exists, `discountPercent > 0`, the email has no paid booking or day pass, and has no `referralDiscountUsedAt`.
  - When a purchase comes in with `referral_discount_applied: true`, set `referralDiscountUsedAt`.
- **KPIs:** the referral table in `/reports/kpis` counts `referredBy`.

---

## G. Prompt kinds added

All three are `automatic: false` and show in Rules as "Manual":
- `tour_confirmation`;
- `vo_welcome`;
- `vo_documents_needed`.

Seed a default template for each (category `follow_up` / `virtual_office`). Don't send anything.

## Reply

Write `docs/CRM_BACKEND_REPLY_2026-12-09.md` with:
- the commit;
- the endpoints as built, and any difference from the above;
- migrations, and whether they've been applied;
- test results;
- anything the owner must do (Render variables, confirming retention, turning on the email copy).
