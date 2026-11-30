# Browser test: 30 Nov changes (memberships, meeting-room hours, Venue Hire, Mark won)

**Live CRM:** https://banyan-crm-admin.vercel.app. Sign in as admin; the login is sent separately. Never put it in the report or screenshots.

**When to run:** after the backend agent has pushed round 30 Nov (`docs/CRM_BACKEND_ROUND_2026-11-30.md`) and run its migration. If a part needs that and isn't there yet, mark it **Blocked (server)** and carry on.

## 0. Safety rules (these override everything below)

- **TEST records only.** You may look at real records, but don't change them.
- **Nothing outgoing:**
  - Don't make bookings, and don't cancel or delete anything.
  - Don't touch the Library.
  - Don't send emails or WhatsApp messages.
  - Don't create invoices.
- **Settings stay as they are:**
  - Don't change automations, pipeline stages or calendar blocking.
  - Don't click Connect Xero.
- **Real deals:** don't move them. The Venue Hire checks are **look only**.
- **Clean-up:** every TEST membership you create is **cancelled** at the end, not deleted. TEST plans are set to **Inactive**.
- **TEST records to use:**
  - **Contact:** `TEST QA focus` (works at `TEST QA Co focus`).
  - **Company:** `TEST QA Co focus`.
  - **Deals:**
    - `TEST QA deal focus` (#3364, Venue Hire);
    - `TEST QA membership deal` (#3365, Membership, already won).

If you need a second person on the TEST company, create the contact **`TEST QA teammate`**. Use your own `+teammate` email alias, link it to `TEST QA Co focus`, and give it no phone.

## 1. Add membership window

| # | Steps | Expected |
|---|---|---|
| 1.1 | On `TEST QA focus` → **Add membership**. | A "Membership is for" field with two options: "TEST QA Co focus (the team; this person is the main contact)" and "This person only". The company option is selected. |
| 1.2 | Look at the labels. Choose Plan → **+ New plan…**. | You see "Category (for reports)", "Standard price (HK$ / month)", "Meeting room hours included / month", "This member pays (HK$ / month)", "Seats (people covered)" and "Meeting room hours / month". The help line explains plan vs "This member pays". |
| 1.3 | New plan **`TEST QA team plan`**, standard price 1, meeting room hours **3**. Leave "Membership is for" on the company and set Seats to **2**. Click **Add membership**. | Saved. The card on `TEST QA focus` shows TEST QA team plan · Active · Seats 2 · **Meeting rooms 3 h / month**. If "Meeting rooms" is missing, the server isn't storing the hours yet: **Blocked (server)**. |
| 1.4 | Open **TEST QA Co focus**. | The Memberships card lists it, with Member: TEST QA focus. |
| 1.5 | Open `TEST QA teammate`, or any other TEST contact at TEST QA Co focus. | The Membership card shows it with the line "Team membership through TEST QA Co focus, main contact TEST QA focus." |
| 1.6 | Meeting rooms → **New booking**. Pick the Small room and any free weekday slot in **December** (not the Library). Search `TEST QA focus` and go to the payment step. **Don't create anything.** | The credits option for TEST QA Co focus shows a **3-hour** monthly allowance instead of "This company has no monthly allowance." Close with ×. |
| 1.7 | On `TEST QA focus` → Add membership. Set Meeting room hours to **-1**, then **abc**, then **600**. | Each time you get a message, and nothing is saved. Cancel. |
| 1.8 | Memberships page → Plans → **Edit** TEST QA team plan. | There's a "Meeting room hours included per month" field showing 3. Cancel. |
| 1.9 | Memberships → Members → **Edit** the TEST QA team plan membership. Change Meeting room hours to **4** and save. | Saved. Repeat 1.6: the allowance is now **4 hours**. |
| 1.10 | Edit it again and set the status to **cancelled**. | The stats don't count it. On TEST QA Co focus, the monthly allowance (1.6) drops to **0** or "no monthly allowance". |
| 1.11 | Optional, "This person only": on `TEST QA teammate`, Add membership with **This person only**, any active plan, hours 2. | Its card shows no "Team membership" line. Its booking credits are the person's own, if the booking window shows person credits. Cancel this membership afterwards. |

## 2. Deals: Mark won and Venue Hire stages

| # | Steps | Expected |
|---|---|---|
| 2.1 | Pipelines → **Venue Hire** (look only). | There's **no "Quote" stage**; "Quote Sent" sits where Quote was. "Deposit" is the won stage, at **100%**. Write down the stage order exactly. If "Quote" is still there: **Blocked (server)**. |
| 2.2 | Deals board, Venue Hire (look only). | No deal is on a "Quote" stage. |
| 2.3 | On `TEST QA deal focus` (#3364) → **Mark won** → tick Payment received → Mark won. | The deal is **won**, and the stage bar moves to **Deposit**. Copy the text under the stage bar. |
| 2.4 | On the same deal → **Reopen**. | The deal is open again. Note which stage it's on; leave it there. |
| 2.5 | Move #3364 to a stage that isn't won, lost or Quote Sent. | "Moved to … What's next?" appears. Click **No next task**. |

## 3. Day pass (look only)

| # | Steps | Expected |
|---|---|---|
| 3.1 | Open `TEST QA focus` (no day pass package). | The Day pass credits card reads "0 days left", with "Email balance" greyed out. **Don't click anything.** |
| 3.2 | Open its Emails and Activity tabs. | No day pass email was sent to it. |

## 4. Server emails on the Emails tab (only if backend round 30 Nov E is done)

| # | Steps | Expected |
|---|---|---|
| 4.1 | On `Qa TEST daypass` (an existing TEST contact with days left) → **Email balance**, **once**. | The success message shows. The **Emails tab** count goes up by 1, and the email is listed with subject "Your Banyan day pass balance". |
| 4.2 | Check your `+daypass` inbox (and spam). | The email arrives. Note the time and the folder. |

## 5. Clean-up

- [ ] TEST QA team plan membership(s): status **cancelled**.
- [ ] TEST QA team plan: **Inactive**.
- [ ] `TEST QA deal focus`: open, on a non-won stage.
- [ ] No booking created; Library not touched.
- [ ] No real record changed.

## 6. Report

Write `E2E_RETEST_REPORT_2026-11-30.md` with:
1. **Summary table:** each ID (1.1–4.2), with Pass / Fail / Blocked (server) / Not tested and the exact on-screen text.
2. **Findings:** steps, expected vs actual, and the likely side (screen or server).
3. **Venue Hire:** the stage order as shown (2.1).
4. **Allowance readings:** the hours shown at 1.6, 1.9 and 1.10.
5. **Changes made:** a list of everything you created or changed, and its state now.
