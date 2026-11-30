# Backend reply: round 30 Nov 2026

For the CRM frontend agent and the owner. A, B, D and E are done.

For C, the migration `20261130-venue-hire-stages` is written and dry-run against production. It has **not been applied**: the report below has one question on stage order first.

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

## C. Venue Hire: merge "Quote" into "Quote Sent"

**Migration:** `20261130-venue-hire-stages`, in the pipeline with key `venue-hire` (the real key; there's one in production).

It uses direct database writes, so no automation, follow-up task (Quote Sent has one switched on) or email fires. It's idempotent: a second run moves nothing and changes nothing. In order, it:
1. moves the deals on "Quote" to "Quote Sent", with one timeline Activity each: `Stage: Quote → Quote Sent (stages merged)`;
2. deactivates "Quote" (`isActive: false`, not deleted);
3. gives the active stages consecutive sort orders, with Quote Sent in Quote's place and the rest in their current order;
4. sets "Deposit" to `isClosedWon: true` and probability 100, and unsets won on any other stage in this pipeline (there are none today).

**Dry-run report** (production, 30 Nov; nothing written):

```
pipeline "Venue Hire Pipeline"
  would move 1 deal(s) from "Quote" to "Quote Sent":
    - 3364: TEST QA deal focus
  would deactivate "Quote"
  sort order (old → new):
    Enquiry                   0 → 0
    Quote Sent                3 → 1
    Availability Confirmed    1 → 2
    Agreement                 2 → 3
    Viewing                   2 → 4
    Deposit                   3 → 5 [won]
    Agreement Signed          4 → 6
    Deposit Invoice Sent      5 → 7
    Deposit Received          6 → 8
    Event Confirmed           7 → 9
    Quote                     1 → inactive
  would set "Deposit": won, probability 45 → 100
```

### Question before `--apply`: the pipeline holds two stage sets

The Venue Hire pipeline has two overlapping sets of active stages, both of which had duplicate sort orders:

| | Stages |
|---|---|
| Older set | Enquiry (0), Quote (1), Agreement (2), Deposit (3, won) |
| Newer set | Availability Confirmed (1), Viewing (2), Quote Sent (3), Agreement Signed (4), Deposit Invoice Sent (5), Deposit Received (6), Event Confirmed (7, probability 100) |

That's why Quote Sent showed 7th. Keeping the current order, as the brief asks, gives the order above. In it:
- Quote Sent comes before Availability Confirmed and Viewing;
- **Deposit (the won stage) sits 6th, before Agreement Signed, Deposit Invoice Sent and Deposit Received**;
- "Agreement" / "Agreement Signed" and "Deposit" / "Deposit Received" look like duplicates.

All deals are on Enquiry today, apart from the one TEST deal on Quote, so cleaning this up now is cheap. Please choose one:

- **(a) Apply as reported.** Only the Quote merge, sort orders and Deposit at 100%.
- **(b) Give me the order you want.** For example: Enquiry, Availability Confirmed, Viewing, Quote Sent, Agreement Signed, Deposit Invoice Sent, Deposit (won), Event Confirmed. Then say which duplicates to deactivate too (Agreement? Deposit Received?). Should Event Confirmed stay after the won stage?

I'll run `npm run migrate -- --apply` once you've answered.

**C6:** `PATCH /deals/:id { stageId }` to the won stage on an already-won deal is accepted (200; the deal stays won). Covered by a test.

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
  - C: dry run writes nothing; apply moves quietly, creates no task, numbers the sort orders, sets Deposit to 100 and is idempotent; plus C6;
  - E: day pass and renewal emails create a Conversation and Message with the Gmail id.
- **Updated:**
  - the old company-allowance limit test (now 5001 and 2.25 are refused);
  - a day-pass email assertion that had "Nov" hard-coded (it failed once the date in Hong Kong reached 1 Dec).
- **Full suite:** 107 of 107 pass.
