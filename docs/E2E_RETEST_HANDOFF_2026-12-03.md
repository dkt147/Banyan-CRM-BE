# Browser test: 3 Dec (person meeting room credits, plus the 2 Dec re-checks)

**Live CRM:** https://banyan-crm-admin.vercel.app. Sign in as admin; the login is sent separately. Never put it in the report or screenshots.

**Before you start:** the CRM and the server must both have the 3 Dec update. If a check says "needs the latest server update", or a person credits card doesn't appear at all, mark it **Blocked (server)** and carry on.

## 0. Safety rules (these override everything below)

- **TEST records only.** You may look at real records, but don't change them.
- **Don't send or book anything:**
  - No bookings: close every booking window at the payment step with ×. Section 4 is the one exception, and only if its box is ticked.
  - Never touch the Library. Don't cancel or delete any booking.
  - No emails, WhatsApp messages or invoices.
- **Settings stay as they are:**
  - Don't change automations or pipeline stages.
  - Don't click Connect Xero.
- **Leave the real plans alone:** Hot Desk, Dedicated Desk, Virtual Office and Private Office. Use the `TEST QA team plan` (set it Active while testing, Inactive after).
- **Clean-up:** set every TEST membership you create to **cancelled**, and every hours adjustment you make is undone with an opposite adjustment.

**TEST records:**
- **Contacts:**
  - `TEST QA focus`, at `TEST QA Co focus`;
  - `TEST QA teammate`, at TEST QA Co focus;
  - `TEST QA freelancer`: create it if missing, using your own `+freelancer` email alias, **no company**, no phone.
- **Company:** `TEST QA Co focus`.

## 1. Re-checks from 2 Dec

| # | Steps | Expected |
|---|---|---|
| 1.1 | Pipelines → Venue Hire, "Active only" ticked. Then open `TEST QA deal focus` (#3364). | Only 8 stages: Enquiry, Availability Confirmed, Viewing, Quote Sent, Event Confirmed, Agreement Signed, Deposit Invoice Sent, Deposit Received. There's no Quote, Agreement or Deposit on the board or the deal's stage bar. |
| 1.2 | `TEST QA focus` → Add membership → TEST QA team plan. | Meeting room hours shows the plan's hours, or 0, never empty. Clear it and click Add membership: you get "Enter the meeting room hours per month (0 if none)." and nothing is saved. Switch the plan to **Private Office**: "This member pays" empties and hours become 2 × seats. Cancel. |
| 1.3 | Memberships → Members → Edit the cancelled TEST QA teammate membership. Clear **Company** and save. | It saves with no "Invalid identifier". Note what Company shows afterwards. |

## 2. Person credits card

| # | Steps | Expected |
|---|---|---|
| 2.1 | Open `TEST QA freelancer` (no company). | An **"Own meeting room credits"** card, saying "Only this person can use them…" and "No allowance set." |
| 2.2 | Open `TEST QA focus` (has a company, no own hours). | **No** own credits card. Their hours come from the company. |
| 2.3 | On `TEST QA freelancer` → Add membership → **TEST QA team plan**, with meeting room hours **2**. ("Membership is for" doesn't appear, because there's no company.) | Saved. The own credits card shows a monthly allowance of **2 h**, used 0, remaining 2. |
| 2.4 | On the same card → **Adjust credits**: +1.5, note "TEST adjust". | Remaining **3.5 h**, Adjustments +1.5 h, and a new "Adjusted" row with your note. The contact's Activity tab (after reload) shows "Meeting room credits: +1.5 h adjustment…". |
| 2.5 | Adjust again: −1.5, note "TEST undo". | Back to remaining 2 h. |
| 2.6 | On the card, try Adjust with no note, then with hours 0.3. | You get a message each time, and nothing is saved. |
| 2.7 | Bookings and Calendar → the **Meeting room credits** box. | `TEST QA freelancer` is listed with "(own hours)" and links to the contact. TEST QA Co focus appears too if it has an allowance. |

## 3. Booking window: which hours pay (look only)

Every booking window is closed at the payment step with ×. Use the **Small room**, a free **December weekday** slot, and **never the Library**.

| # | Steps | Expected |
|---|---|---|
| 3.1 | Meeting rooms → New booking → search **TEST QA freelancer** → payment step. | Options: "Card, through Stripe" and **"TEST QA freelancer's own hours"**, with "2 of 2 hours left in December 2026 · uses 1". There's no company option. |
| 3.2 | Choose the own-hours option. | The line under it says "Booked for TEST QA freelancer, with no payment, from their own hours." The button reads "Book with credits". **Close with ×; don't book.** |
| 3.3 | Give TEST QA Co focus an allowance through a TEST membership: on `TEST QA focus` → Add membership → TEST QA team plan, "for TEST QA Co focus (the team)", hours 3. Then New booking → **TEST QA focus** → payment step. | Only the **company** option: "Meeting room credits from TEST QA Co focus · 3 of 3 hours left in December 2026". No own-hours option. Close with ×. |
| 3.4 | On `TEST QA teammate` → Add membership → **This person only**, TEST QA team plan, hours 1. Then New booking → **TEST QA teammate** → payment step. | **Both** options: "TEST QA teammate's own hours" (1 of 1) and "Meeting room credits from TEST QA Co focus" (3 of 3). Each can be selected, and the line under it names the right pool. Close with ×. |
| 3.5 | New booking → TEST QA teammate, **2 hours**. | Own hours: "needs 2", greyed out. The company option is still available (3 left). Close with ×. |

## 4. One real credit booking (only if this box is ticked)

- [ ] **Owner authorises one TEST credit booking.** Not ticked means skip §4 and write "Not tested (not authorised)".

| # | Steps | Expected |
|---|---|---|
| 4.1 | New booking → **Small room**, an empty **December weekday** slot, 1 hour, `TEST QA freelancer` → own hours → **Book with credits**. Notes: "TEST credit booking, please ignore". | "Booked with meeting room credits". You see "Paid from: TEST QA freelancer's own hours" and "Credits left 1 h". Write down the booking ref. |
| 4.2 | Open `TEST QA freelancer`. | The own credits card shows used 1 h, remaining 1 h, and a "Booked" row with the ref. Activity shows "Meeting room credits: 1 h used (…)". |
| 4.3 | **Don't cancel the booking yourself.** List the ref in the report; the team cancels it. | |

## 5. Clean-up

- [ ] Every TEST membership you created (freelancer, team, teammate) is set to **cancelled**.
- [ ] The TEST QA team plan is set back to **Inactive**.
- [ ] Each adjustment has a matching undo, so there's no net change.
- [ ] No booking made, except the one in §4 if its box was ticked (ref listed). The Library was not touched.
- [ ] No real record changed.

## 6. Report

Write `E2E_RETEST_REPORT_2026-12-03.md` with:
1. **A summary table:** each ID (1.1–4.3) with Pass / Fail / Blocked (server) / Not tested and the **exact on-screen text**.
2. **Findings:** the steps, expected vs actual, and the likely side (screen or server).
3. **The readings** of each credits line you saw (own and company), per step.
4. **What you created or changed,** and its state now.
