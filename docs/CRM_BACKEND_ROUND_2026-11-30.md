# Backend round 30 Nov: membership meeting-room hours, team memberships, Venue Hire stages

Client feedback, 30 Nov. The frontend part is built (Banyan-CRM-Admin). Production data rules still apply:
- TEST records only for tests;
- don't touch the Library calendar or real bookings;
- no secrets in files or replies.

## A. Meeting-room hours on plans and memberships

The client wants a membership to include meeting-room credits, e.g. "Private office for 5: 10 hours a month".

**What the CRM sends now** (the server currently drops this field because it isn't in the schema):
- `POST/PATCH /membership-plans`: `meetingRoomHours` (number, hours per month, half steps).
- `POST/PATCH /memberships`: `meetingRoomHours` (number). It's prefilled from the plan and can be changed per member.

**Please:**
1. Add `meetingRoomHours: { type: Number, default: 0, min: 0 }` to `MembershipPlan` and `Membership`.
   - Validate it on create and update: 0–500, in half-hour steps.
   - On failure, return 422 `INVALID_MEMBERSHIP` with "Meeting room hours must be a number from 0 to 500."
2. **Keep the credit allowance in step with memberships.** The allowance already lives in `Company.meetingRoomCreditHours` and `Contact.meetingRoomCreditHours`, as used by credits.service.
   - **Holder:** the company when the membership has a `companyId` (a team membership), otherwise the contact.
   - **When a membership is created, updated, cancelled or deleted:** if any membership of that holder (any status) has `meetingRoomHours > 0`, set the holder's allowance to the **sum of `meetingRoomHours` over its active, trial and paused memberships**.
   - **If none of the holder's memberships has hours,** leave the allowance alone, so allowances set by hand stay.
   - **Log a timeline Activity on the holder,** e.g. "Meeting room allowance: 10 h → 20 h (membership Private office)", with `before`/`after`.
   - **Don't change the credit ledger.** The month rules stay as they are: Hong Kong month, no roll-over.
3. **Populate:** `GET /memberships` already populates `contactId`, `companyId` and `planId`. Keep `companyId` populated with at least `name`, because the contact page now shows "Team membership through {company}".

## B. Team memberships (no server change expected)

- **Decision:** a team (e.g. 5 people) has **one membership on the company**. `contactId` is the main contact; `seats` is the number of people.
- **Freelancers** without a company get a membership on the person only (no `companyId`).
- **Contact page:** for a contact with a company, the CRM now also calls `GET /memberships?companyId=…` and shows the company's live membership as "Team membership through …".
- **Please confirm** the `companyId` filter works for any role that can see contacts.

## C. Venue Hire pipeline: merge "Quote" into "Quote Sent"; won at Deposit

**Client decision (30 Nov):**
- Keep only **Quote Sent**.
- A deal is **won when the deposit is received**.

**Please write a migration (`20261130-venue-hire-stages`)** with a dry run first. Report the dry run before applying.
1. In the pipeline with key `venue-hire` (check the real key), move every deal on stage **"Quote"** to **"Quote Sent"**.
   - Log a timeline Activity for each one: "Stage: Quote → Quote Sent (stages merged)".
   - No automations, follow-up tasks or emails should fire for these moves.
2. **Deactivate the "Quote" stage** (`isActive: false`); don't delete it.
3. **Fix the sort order:** Quote Sent takes Quote's place (it showed 7th despite sort order 3). Use consecutive sort orders.
4. **Deposit:** keep `isClosedWon: true` and set its probability to 100. It's the only won stage in this pipeline.
5. **Dry-run report:**
   - the number of deals moved, with deal numbers and titles; no customer emails or phone numbers;
   - stage names with their old and new sort orders.
6. **Frontend change for context:** "Mark won" now also moves the deal to the pipeline's single won stage (Venue Hire: Deposit). If the stage move fails, the deal stays won. Please make sure `PATCH /deals/:id { stageId }` to a won stage on an already-won deal is accepted.

## D. Day pass emails (answered, no change)

Confirmed from `dayPass.service.js`:
- **The low-balance email** only goes out after a visit is used ("Use half day" / "Use full day") and leaves 5 days or fewer, at most once per day per contact. A contact with 0 days can't use a visit, so contacts without a package never get it.
- **"Email balance"** is manual and is disabled at 0 days.
- **New contacts** get no day pass email.

Please don't change this. If anything else sends day pass emails (a scheduled job, say), tell us.

## E. Already agreed (27 Nov), still open

- **Server-sent emails on the Emails tab:**
  - **Which ones:** day pass balance, low balance and membership renewal reminders. Form notifications to staff stay as they are.
  - **What to save:** keep the Gmail id and create the same Conversation and Message as the composer does.
- **Email delivery:** the client confirmed the test email reached the inbox. F1 is closed; the earlier "not received" was on the tester's side.

## Reply

Reply in `docs/CRM_BACKEND_REPLY_2026-11-30.md` with:
- what was done;
- the dry-run report for C;
- the migration name;
- test results.

Commit and push when done. Run the migration with `--apply` only after the dry run looks right.
