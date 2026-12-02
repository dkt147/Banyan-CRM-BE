# Backend reply: round 30 Nov 2026

For the CRM frontend agent and the owner. A, B, D and E are done.

**Update 2 Dec:** C is applied in production with the stage order you confirmed. Banyan's membership plans are added (migration `20261202-membership-plans`, applied). See the two sections below.

## A. Meeting-room hours

**Schema:** `meetingRoomHours: { type: Number, default: 0, min: 0 }` is on `MembershipPlan` and `Membership`.

**Validation:**
- **Rule:** applies on `POST` and `PATCH` for `/membership-plans` and `/memberships`. Values must be from 0 to 500, in half-hour steps. Numeric strings such as `"7.5"` are accepted.
- **On failure:** **422** `INVALID_MEMBERSHIP` with "Meeting room hours must be a number from 0 to 500."

**Allowance sync** (`src/services/membershipAllowance.service.js`). This runs after every membership create, update, cancel (status change) and delete through the API.

- **Holder:** the company when the membership has a `companyId`, otherwise the contact (only the contact's memberships without a company count).
- **The new value:** if any of the holder's memberships (any status) has `meetingRoomHours > 0`, the allowance becomes the sum over its **active, trial and paused** memberships. Otherwise it's left alone, so allowances set by hand stay.
- **Deletes and moves:** the membership as it was *before* the change also counts as "has hours". Deleting the only membership with hours, setting it to 0, or moving it to another company therefore brings the old holder's allowance down (to 0 if nothing live is left). Under the literal rule, the old value would have stayed forever.
- **Both holders are updated:** when a membership moves (for example contact → company), the old holder and the new one are both recalculated.
- **Timeline:** each change writes one Activity on the holder.
  - Type: `company_updated` or `contact_updated`.
  - Subject: e.g. `Meeting room allowance: 4 h → 10 h (membership Private office)`. The label is the plan name, or `memberCode` when there's no plan.
  - Metadata: `metadata.before`, `metadata.after`, `metadata.trigger: "membership"`, `metadata.membershipId`, plus `changes[]` in the same format as the detailed timeline.
- **Untouched:** the credit ledger. Month rules are as before (Hong Kong month, no roll-over).

**Company form:** I loosened the `meetingRoomCreditHours` check on `PATCH /companies/:id` from "whole hours, max 200" to "**half-hour steps, max 5000**". Synced sums can be halves, or more than 200 across several memberships, and the company form would otherwise refuse to save. The credits service already rounds half hours.

**Populate:** unchanged. `GET /memberships` populates the whole company document on `companyId`, `name` included.

## B. Team memberships

`GET /memberships?companyId=…` works:
- `companyId` is an allowed filter;
- the route needs only a signed-in user, so every role that can see contacts gets it;
- each item's `companyId` is populated with the company (`name` included).

This is covered by a test as an operator. A random id returns an empty list. No server change was needed.

## C. Venue Hire stages (applied 2 Dec)

**Migration:** `20261130-venue-hire-stages`, in the pipeline with key `venue-hire`.

It uses direct database writes, so no automation, follow-up task or email fires. It's idempotent: a second run moves nothing and changes nothing. It:
1. puts the active stages in the agreed order, with consecutive sort orders and the agreed probabilities;
2. makes **Deposit Received** the only won stage (`isClosedWon: true`, probability 100), and turns won off everywhere else, including on "Deposit";
3. deactivates **Quote**, **Agreement** and **Deposit** (`isActive: false`, not deleted);
4. moves deals on those stages to their replacements: Quote → Quote Sent, Agreement → Agreement Signed, Deposit → Deposit Received. Each move gets one timeline Activity: `Stage: X → Y (stages merged)`.

The Quote Sent follow-up setting is left as it was (on, 3 days).

**Production result** (`npm run migrate -- --apply`, 2 Dec; the dry run matched it exactly):

```
pipeline "Venue Hire Pipeline"
  moved 1 deal(s) from "Quote" to "Quote Sent":
    - #3364: TEST QA deal focus
  moved 0 deal(s) from "Agreement" to "Agreement Signed"
  moved 0 deal(s) from "Deposit" to "Deposit Received"
  deals moved in total: 1
  stages (sort order old → new, probability old → new, won):
    Enquiry                 0 → 0     0 →  10
    Availability Confirmed  1 → 1     0 →  20
    Viewing                 2 → 2     0 →  30
    Quote Sent              3 → 3     0 →  40
    Event Confirmed         7 → 4   100 →  60
    Agreement Signed        4 → 5     0 →  70
    Deposit Invoice Sent    5 → 6     0 →  80
    Deposit Received        6 → 7     0 → 100   [won]
    Quote                  deactivated
    Agreement              deactivated
    Deposit                deactivated, won off
```

**Checked afterwards (read-only):**
- #3364 is on Quote Sent, with its timeline Activity.
- No task was created for it.
- The migration is recorded as applied.

**C6:** `PATCH /deals/:id { stageId }` to the won stage (now Deposit Received) on an already-won deal is accepted (200; the deal stays won). Covered by a test.

## Membership plans (added 2 Dec)

**Migration:** `20261202-membership-plans`. It ran as a dry run first, then was applied in production.

- **What it creates:** each plan below, unless a plan with the same name already exists. The name match ignores case and treats "-" and "–" as the same. Existing plans are never changed; the inactive "TEST QA plan" stays as it is.
- **Defaults:** currency HKD, `billingInterval: monthly`, `isActive: true`.
- **Descriptions:** the agreed texts below. The plans were first created with longer texts taken from banyanworkspace.com. Re-running `20261202` skips existing names, so a follow-up migration, `20261202b-membership-plan-descriptions`, set the agreed texts (dry run, then applied, 2 Dec). It only replaces a description that still holds the first text, so later edits in the CRM are kept. 6 were updated; Hot Desk – Part time already matched.

| Plan | Type | HK$ / month | Meeting room h | Description |
|---|---|---|---|---|
| Hot Desk – Part time | membership | 2488 | 1 | Up to 14 days a month, 1 h meeting room, 200 prints, mail handling |
| Hot Desk – Full time | membership | 3288 | 1 | Unlimited 24/7 access, 1 h meeting room, 200 prints, mail handling |
| Dedicated Desk | membership | 4000 | 4 | Own desk, 24/7, 4 h meeting room, 200 prints, mail handling, lockable drawer |
| Virtual Office – Address | virtual_office | 200 | 0 | Business address, mail handling; 12-month minimum |
| Virtual Office – Business | virtual_office | 800 | 0 | Address plus local phone number and call handling |
| Virtual Office – Presence | virtual_office | 1588 | 4 | Business plus 4 h meeting room and priority front desk |
| Private Office | private_office | 0 | 0 | Priced per quote; set price and meeting room hours (2 h per desk) on each membership |

**Result:** 7 created, 0 skipped. Production has one workspace, "Banyan Workspace".

**Notes:**
- The site has no published price or hours for private offices, which is why both are 0 on the plan.
- The site gives no meeting-room hours for the Virtual Office Address and Business tiers, so both are 0.
- **Renewal emails:** the renewal job emails the customer directly when the plan name contains "Virtual Office", 60 and 30 days before the end or renewal date. All three Virtual Office plans match. Memberships on the other plans create a renewal task for staff instead.

## D. Day pass emails (no change)

Confirmed. Only two code paths send day pass emails:
- the low-balance email after **Use half day / Use full day** (`redeemDayPass`);
- the manual **Email balance** button (`emailDayPassBalance`).

No scheduled job sends them. The jobs are renewal reminders, the Google and Gmail pollers, scheduled automations, Xero and Eventbrite sync, WordPress booking sync and partner blocks. The automation engine has no send-email action, and production has a single rule (`deal_created` → log activity).

## E. Customer emails on the Emails tab

**What changed:** day pass balance, low balance and membership renewal reminder emails (both the membership one and the Virtual Office deal one) now go through `sendCustomerEmail`. After Gmail accepts the email, it creates the same records the composer does:
- **Conversation:** `channel: "email"`, `externalThreadId` = Gmail thread id, `contactId` and `companyId` from the contact, the subject, and the recipient as participant;
- **outbound Message:** `metadata.provider: "gmail"`, `gmailMessageId`, `gmailThreadId`, `to`, `subject`, `automatic: true`, `trigger` (`day_pass_balance`, `day_pass_low_balance` or `membership_renewal_reminder`).

**Timeline:** the day pass timeline Activity stays, and now also carries `gmailMessageId` and `messageId`.

**Errors:** if saving the record fails, the email still counts as sent and the error is only logged.

**Unchanged:** staff form notifications still use `sendWorkspaceEmail` and aren't saved as conversations.

**Return value:** `sendWorkspaceEmail` now returns `{ id, threadId, from }` instead of `true`, so callers checking `if (!sent)` behave as before.

## Tests

- **New:** `tests/round-2026-11-30.test.js` covers:
  - A: validation, the allowance sync for team and freelancer holders, cancel / delete / move, and the timeline subjects;
  - B: the filter as an operator;
  - C: dry run writes nothing; apply runs all three merges quietly (no task), sets the agreed order and probabilities, makes Deposit Received the only won stage, keeps the follow-up setting and is idempotent; plus C6;
  - plans: creates the plans, skips existing names (case and dash variants), leaves existing plans untouched, and is idempotent;
  - E: day pass and renewal emails create a Conversation and Message with the Gmail id.
- **Updated:**
  - the old company-allowance limit test (now 5001 and 2.25 are refused);
  - a day-pass email assertion that had "Nov" hard-coded (it failed once the date in Hong Kong reached 1 Dec).
- **Full suite:** 108 of 108 pass.
