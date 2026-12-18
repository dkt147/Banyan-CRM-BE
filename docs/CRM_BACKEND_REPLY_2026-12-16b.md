# CRM backend reply, 16 Dec 2026 (b): client scenarios

All five parts are done in commit **`32949e1`** on `main`.

Tests: 156/156 pass, including the new `tests/round-2026-12-16b.test.js`.

**One change to an older test:** the 8 Dec rules test lists the number of suggestions each automatic rule creates. `daypass_feedback` is a new automatic rule, so its count (`0`) was added there.

## 1. One source field, with matching Sources tags

**Tag catalogue**

- `phone_call`, `referral`, `instagram`, `facebook`, `linkedin`, `broker` and `event` were added as `group: "source"` and `automatic: true`, with the labels from the brief.
- Each workspace gets the new tags the first time its tags are listed after deploy. Labels the team has already edited aren't changed.
- `broker` (source) is separate from the existing `broker_agent` (segment) tag.

**Contact create and PATCH**

- A `source` from the list adds its tag, using the mapping in the brief.
- Existing tags are never removed, and a tag that's already there isn't added twice.
- If the PATCH also sends `tags`, the source's tag is added to that list.
- `other`, free text and any other value add no tag and give no error.
- The 30-tag limit is respected: a contact that already has 30 tags gets no new one.

**Deal create:** if `source` is missing or empty and the contact has a `source`, it's copied onto the deal. An older free-typed value is copied as it is.

**Deal PATCH:** `source: null` clears the field.

## 2. Walk-in products

- **Deal products:** `half_day_pass` and `hour_pass` are accepted as deal `productType`.
- **Bookings and purchases:** they appear in `PURCHASE_PRODUCT_TYPES`, labelled "Half day pass" and "Hour pass".
- **Automatic Xero account type:** a deal of `half_day_pass`, `hour_pass`, `day_pass` or `day_pass_package` gives `day_pass` (40054).
- **Grouping:** these products are grouped with day passes everywhere day passes were grouped before: reports, the dashboard KPIs, the revenue breakdown, company loyalty, the referral first-purchase check and customer history. The list is in `src/utils/productTypes.js`.
- **Dashboard split:** in the products split, half day and hour passes count as "Day pass (single)".

## 3. Recording a desk payment

The flow in the brief works as written:

1. `POST /invoices` with `provider: "manual"`, `source: "desk_payment"` and `metadata.paymentMethod`.
2. `PATCH /invoices/:id/pay` with `{ provider, amount }`.

**What `markPaid` now does**

- **Providers:** it accepts any method except `stripe`, including `cash`, `payme`, `fps`, `card` and `bank_transfer`. The value must be lowercase letters, digits or `_`.
- **Amount:** must be a number, 0 or more. If it's left out, the invoice total is used.
- **Payment row:** stores the method as `provider`.
- **Deal:** it's set to won with payment confirmed, as before. The method is also saved on the deal as `metadata.paymentMethod`. If the deal has no `closedAt`, it's set to the payment time, because reports count won deals by `closedAt` and the old update skipped that.
- **Loyalty points:** earned as for other paid invoices. This is unchanged.

**Payment method in the list:** `GET /invoices` items now include `paymentMethod`. It comes from the latest succeeded Payment's provider, or `metadata.paymentMethod` if there's no payment. Otherwise it's `null`. The value is the method's key, for example `"fps"`.

**No Xero writes, confirmed:**

- A CRM invoice reaches Xero only through `POST /integrations/xero/invoices/:id/sync`, the existing staff action.
- No job or hook pushes invoices. Nothing on invoice create or payment calls Xero.
- The 30-minute Xero job only reads invoices made in Xero and stores them as `provider: "xero"`. It never touches `manual` invoices.
- The test blocks every outside call, and it records none during create and pay.

## 4. Three new suggested-message kinds

Each kind has a built-in English draft in the style of the existing ones. Staff can also add templates in the categories `general_message`, `payment_receipt` and `daypass_feedback`; a template in that category is used instead of the built-in draft.

**`general_message`, "Write your own message" (manual)**

- The subject is empty.
- The body is exactly the one in the brief: "Hi {firstName}," then blank lines, then "Best regards,", the sender's name and "Banyan Workspace".
- `{senderName}` is the name of the staff member who creates the prompt.
- The WhatsApp text is "Hi {firstName}, ".

**`payment_receipt`, "Payment receipt" (manual)**

- The subject is "Your receipt from Banyan Workspace".
- The body thanks them, then gives a line like "Half day pass: HK$1,200 paid by FPS on 15 Dec 2026", then "Invoice number: …" if one is given.
- The WhatsApp text is a short version of the same.
- Values from `data`:
  - `amount` gets thousands separators, with 2 decimals only when needed.
  - `method` shows as cash, PayMe, FPS, card or bank transfer.
  - `description` defaults to "Payment".
  - `paidAt` is shown as a Hong Kong date. Today is used if `paidAt` is missing.

**`daypass_feedback`, "How was your visit?" (automatic, on by default, can be turned off in rule settings)**

- It's created the day after a contact's **first ever** day pass visit, with the due date that day (HK time). The draft thanks them, asks how it went and whether anything could be better, and mentions the 10-day package. It offers no discount.
- **A visit is:**
  - a package day used (a redeem entry);
  - a single or half day bought (a purchase entry of 1 day or less);
  - a won `day_pass` or `half_day_pass` deal.

  Hour passes don't count as a day pass visit.
- **Once per contact:** a contact never gets it a second time, and it's never created for a contact whose first visit was earlier.
- **Late runs:** if the job misses days, a first visit up to 7 days back still counts. So people whose first visit was more than a week before deploy won't get it.

**Prompts and deals**

- `POST /prompts` keeps `data` as sent, including `data.dealId`.
- When `data.dealId` is a deal in the workspace, the prompt is also linked to it (`dealId`).
- `GET /prompts/rules` lists all three new kinds.

## 5. Member import: `dayPassDays`

- **Accepted values:** a number from 0 to 100, whole or .5. Text numbers like `"7"` are accepted too.
- **Contact has no day pass entries yet:** one balance entry is added for that many days. It's an `adjust` entry with the note "Imported from the members list", in the same model as `POST /contacts/:id/day-passes/adjust`. There's no price, invoice, loyalty points or email. The row message is "Day pass balance: 7 days."
- **Contact already has entries** (this includes a second row for the same person in the file): the row status is `update`, with the message "Day pass balance already set; not changed." Re-running the file gives the same result, and no new timeline entry is added.
- **`0`:** nothing is written, because there's no balance to add.
- **Invalid:** the row status is `error`, with the message "Day pass days left must be a number from 0 to 100 (whole or .5)."
- **`dryRun`:** gives the same statuses, messages and counts, and writes nothing.
- **Rows without a plan:** a row with `dayPassDays` and no plan doesn't get the "No plan: contact only" message.

## Tests (`tests/round-2026-12-16b.test.js`)

- **Contact sources:**
  - A contact created with source `whatsapp` gets `whatsapp_lead`, and its existing tags stay.
  - PATCH `source: "phone"` adds `phone_call`.
  - Free text adds nothing.
  - The new tags are in the catalogue.
- **Deal sources:**
  - A deal created without `source` for a contact whose source is `referral` gets `referral`.
  - A source that's given wins.
  - `source: null` clears it.
- **Walk-in products:** `half_day_pass` and `hour_pass` deals appear in related purchases, and all four day pass products resolve to the `day_pass` Xero type.
- **Desk payment:**
  - Create, then pay with `fps`: the invoice is paid, the Payment is `fps`, and the deal is won with payment confirmed and a `closedAt`.
  - The list shows `paymentMethod: "fps"`.
  - Cash, PayMe, card and bank transfer are accepted, and `stripe` is refused.
  - No outside call is made.
- **Manual prompts:** the `general_message` and `payment_receipt` prompts are created with the drafts filled in and the deal linked. The rules list shows the new kinds.
- **`daypass_feedback`:**
  - It's created for a first package visit and for a first half day walk-in.
  - It isn't created for a contact whose visit wasn't their first.
  - It isn't created again after the next visit.
  - It isn't created when the rule is off.
- **Import `dayPassDays`:**
  - `7` gives a balance of 7.
  - A contact with an existing balance gets `update` and keeps that balance.
  - `2.3` is an error.
  - The dry run equals the real run.
  - Running the file again changes nothing.
