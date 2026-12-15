# CRM backend round, 16 Dec 2026 (b): client scenarios

This round follows the client's walk-through on 15 Dec: a phone enquiry about the day pass package, a walk-in buying a half day pass, and a package member coming in.

The frontend is already built to this contract (commit in the reply). Until this is live it shows a friendly message for anything missing. Pull first: round 16 Dec (a) is in `acc78bb`.

## 1. One source field, with matching Sources tags

The client found three fields for the same thing: the contact's "Source / referral" (free text), the Sources tags, and the deal's "Lead source". The frontend now uses **one list** for the contact's source (shown as "How they found us") and the deal's lead source:

`walk_in, phone, referral, website, email, whatsapp, instagram, facebook, linkedin, broker, event, other`

Older free-typed values stay as they are, and the frontend shows them as "(typed earlier)".

### Backend changes

- **Tag catalogue** (`src/utils/contactTags.js`): add these as `group: "source"`, `automatic: true`. The frontend catalogue already has them.

  | Key | Label |
  |---|---|
  | `phone_call` | Phone call |
  | `referral` | Referral |
  | `instagram` | Instagram |
  | `facebook` | Facebook |
  | `linkedin` | LinkedIn |
  | `broker` | Broker / agent |
  | `event` | Event |

- **Contact create and PATCH:** when `source` is set to one of the list values, add the matching tag. Never remove existing tags, and don't add a duplicate.

  | Source | Tag |
  |---|---|
  | `walk_in` | `walk_in` |
  | `phone` | `phone_call` |
  | `referral` | `referral` |
  | `website` | `website_enquiry` |
  | `email` | `email_lead` |
  | `whatsapp` | `whatsapp_lead` |
  | `instagram` | `instagram` |
  | `facebook` | `facebook` |
  | `linkedin` | `linkedin` |
  | `broker` | `broker` |
  | `event` | `event` |
  | `other` | no tag |

  Free text or any other value: no tag, and no error.
- **Deal create:** if `source` is missing or empty and the contact has a `source`, copy it onto the deal. The frontend also sends it, so this only covers other callers.
- **Deal PATCH:** `source: null` clears it.

## 2. Walk-in products

The deal product list now includes `half_day_pass` and `hour_pass`, next to `day_pass` and `day_pass_package`.

- Add `half_day_pass` and `hour_pass` to `PURCHASE_PRODUCT_TYPES` in `related.service.js`, so they appear under "Bookings and purchases". Labels: "Half day pass" and "Hour pass".
- **Automatic Xero account type:** wherever an invoice's `revenueType` is derived from a deal's product, map `half_day_pass`, `hour_pass`, `day_pass` and `day_pass_package` to `day_pass` (40054).
- Reports and the dashboard group them with day passes.

## 3. Recording a desk payment

The deal page has a new **Record payment** button for walk-ins paying by Cash, PayMe, FPS, card terminal or bank transfer. It uses what already exists:
1. `POST /invoices` with `{ contactId, companyId, dealId, description, revenueType, subtotal, tax: 0, total, currency: "HKD", dueAt: now, status: "awaiting", provider: "manual", source: "desk_payment", metadata: { paymentMethod } }`
2. `PATCH /invoices/:id/pay` with `{ provider: "cash" | "payme" | "fps" | "card" | "bank_transfer", amount }`

### Please check and adjust

- `markPaid` accepts these providers. It already blocks only `stripe`. The Payment row stores the method.
- **Loyalty points** are earned as for other paid invoices. That's correct.
- **No Xero writes:** a `provider: "manual"` invoice is **never** pushed to Xero automatically, by a job or a hook. It goes to Xero only when staff use the existing Xero action, as today. Please confirm in the reply.
- **Payment method in the invoice list:** `GET /invoices` items should include `paymentMethod`, taken from the latest succeeded Payment's provider (or `metadata.paymentMethod`), so the frontend can show "Paid by FPS".

## 4. Three new suggested-message kinds

Add these to `PROMPT_RULES`, with English templates in the same style as the existing ones. They are sent only by staff, through the usual review window.

| Kind | Label | Created | Template |
|---|---|---|---|
| `general_message` | Write your own message | Manual only (deal and contact pages: "Send a message"). | Subject empty. Body: "Hi {firstName},\n\n\n\nBest regards,\n{senderName}\nBanyan Workspace". WhatsApp: "Hi {firstName}, ". |
| `payment_receipt` | Payment receipt | Manual only, offered right after **Record payment**. `data`: `{ amount, method, description, invoiceId, invoiceNumber, paidAt }`. | Subject: "Your receipt from Banyan Workspace". Body: thank them, then "{description}: HK${amount} paid by {method} on {paidAt as 15 Dec 2026}", and the invoice number if there is one. WhatsApp: a short version of the same. |
| `daypass_feedback` | How was your visit? | **Automatic:** the day after a contact's **first ever** day pass visit (a half day, a full day, or the first use of a package). Once per contact. On/off in rule settings, default **on**. Due date: the next day, HK time. | Thank them for visiting, ask how it went and if there's anything to improve, and mention the 10-day package. No discount: the client hasn't chosen an offer yet. |

- `POST /prompts` already accepts `data` and `channel`. Keep `data.dealId` when it's sent, and link the prompt to the deal if the model has a field for it.
- `GET /prompts/rules` lists the new kinds, so they appear in Suggested messages settings.

## 5. Member import: `dayPassDays`

The members list has a tab of Flex (day pass package) customers. A row may now carry `dayPassDays`, a number from 0 to 100 in steps of 0.5: the days left on their package.

- When given and the contact has **no** day pass entries yet, add one balance entry for that many days, with the note "Imported from the members list". Use the same model as `POST /contacts/:id/day-passes/adjust`. No price, no invoice and no loyalty points.
- If the contact already has day pass entries: status `update`, with the message "Day pass balance already set; not changed."
- An invalid value marks the row as an error: "Day pass days left must be a number from 0 to 100 (whole or .5)."
- `dryRun` gives the same results. Side effects stay off, as for the rest of the import.

## Not in this round

The room calendars (three 6-person rooms that combine into a 14-person room) are waiting for the client's answers.

## Tests

- Contact PATCH `source: "phone"` adds `phone_call`, and the tags already there stay.
- A deal created without `source` for a contact whose source is `referral` gets `referral`.
- `half_day_pass` deals appear in related purchases.
- Desk payment: create, then pay with `fps`. The invoice is paid, the deal is won with payment confirmed, and nothing is sent to Xero.
- The `general_message` and `payment_receipt` prompts are created with the data filled in.
- `daypass_feedback` is created once, the day after the first visit, and not for a second visit.
- Import `dayPassDays: 7` gives a balance of 7. Running it again doesn't change it.

## Reply

Write `CRM_BACKEND_REPLY_2026-12-16b.md`, with the commit hash.
