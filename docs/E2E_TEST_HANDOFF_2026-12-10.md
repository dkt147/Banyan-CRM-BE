# Browser test: round 9 Dec (Xero accounts, email copy, member import, tours, VO applications, referrals)

**Live CRM:** https://banyan-crm-admin.vercel.app. Sign in as admin; the login is sent separately. Never put it in the report or screenshots.

**Versions:** CRM frontend: the latest `main`. Backend `049c03d`.

**When to run:**
- **After** the backend reply `docs/CRM_BACKEND_REPLY_2026-12-09.md` exists (it does now).
- **Read-only users:** VO applications show "only staff who can edit records can see them". That is expected; test as admin.
- §5 and §6.3 also need `docs/WP_REPLY_2026-12-09.md`.

If a screen says "needs the latest server update (round 9 Dec)", mark the check **Blocked (server)** and carry on.

## 0. Safety rules (these override everything below)

- **TEST records only.** You may look at real records, but don't change them.
- **Xero is Banyan's real accounting:**
  - Never click **Sync to Xero** on any invoice.
  - Never click **Connect/Reconnect Xero**.
  - Only save account codes if the §1 box is ticked.
- **Admin settings stay as they are** (email copy, referral discount, suggested message rules), unless a step says otherwise and its box is ticked.
- **Nothing goes to a real customer:**
  - Don't send any suggested message; close them with Cancel. Ignore only TEST ones.
  - No WhatsApp.
- **Imports:** only the TEST file below. Never import any other file.
- **Website forms:** only on the WP **draft** pages, and only if the box is ticked. Use TEST names and your own `+alias` emails, and **sample files only** (a blank PDF or a picture of a cat): never a real ID.
- **Never the Library.** No room bookings in this test.
- **Clean-up:**
  - every TEST membership you create → **cancelled**;
  - every TEST suggestion → **Ignored**;
  - every TEST tour → **Cancelled**;
  - every TEST application → **Rejected**.

**TEST records:**
- `TEST QA freelancer` (own `+freelancer` alias);
- `TEST QA focus` at `TEST QA Co focus`;
- plans `TEST QA team plan` and `TEST QA Virtual Office plan`. Set them Active while testing, **Inactive** after.

## 1. Xero sales accounts

- [ ] **Owner authorises saving Banyan's account codes** (§1.3). Not ticked: skip 1.3.

| # | Steps | Expected |
|---|---|---|
| 1.1 | Settings → Integrations. | A "Xero sales accounts" card under the status cards. It shows either "Connected to …" or "Xero isn't connected yet…". A table of 7 sale types plus "Anything else", and a note that no tax rate is set. Write down the codes shown. |
| 1.2 | Click **Use Banyan's codes**. | The fields fill: 40002, 40003, 40052, 40053, 40054, 40055, 40076, and 40001 for Anything else. **If 1.3 isn't authorised:** reload the page; the codes go back to what was saved. |
| 1.3 | (Box ticked) Click **Save account codes**. | "Xero account codes saved." The codes stay after a reload. If Xero is connected, the account names show under each code. If a code is wrong, a red "These codes aren't active sales accounts…" message (report it). |
| 1.4 | More → Invoices → open any **TEST** invoice (or New invoice, then Cancel). | A "Xero account type" select: "Automatic (from the membership or booking)" plus the 8 types. **Cancel**; don't save a real invoice. Don't sync. |

## 2. Copy of customer emails

| # | Steps | Expected |
|---|---|---|
| 2.1 | Settings → Workspace. | Below the profile: "Copy of customer emails", with the tick box "Send a copy of automatic customer emails", a "Copy to" address, "How" (CC / BCC), and "Also copy emails sent by hand…". **Look only.** Write down what's set. |
| 2.2 | Untick and tick the box without saving. | "Copy to" and "How" grey out and come back. Reload; nothing has changed. |
| 2.3 | Below: "Referral links" → "Discount on the first day pass (%)". | It shows a number (0 = off). **Look only.** |

## 3. Member import

Save this as `TEST-import.csv` (plain text, UTF-8):

```
First name,Last name,Email,Phone,Company,Plan,Start date,End date,Monthly price,Seats,Notes
TEST QA,import one,YOURNAME+imp1@YOURDOMAIN,,TEST QA Co import,TEST QA team plan,01/12/2026,,1,2,TEST import row
TEST QA,import two,YOURNAME+imp2@YOURDOMAIN,+852 5555 0102,,TEST QA team plan,15/11/2026,30/11/2026,1,1,TEST ended
TEST QA,import three,YOURNAME+imp3@YOURDOMAIN,,,No such plan,01/12/2026,,,,TEST bad plan
TEST QA,import four,,,,TEST QA team plan,31/02/2026,,,,TEST bad date
TEST QA,freelancer,YOURNAME+freelancer@YOURDOMAIN,,,,,,,,TEST match existing
```

Replace `YOURNAME+…@YOURDOMAIN` with your own aliases (the last row must be the `TEST QA freelancer` email).

| # | Steps | Expected |
|---|---|---|
| 3.1 | Memberships → **Members** tab. | An **Import members** button next to "+ Add member". It isn't shown on the Plans tab. |
| 3.2 | Import members. | A window: an intro ("Nothing is sent to members"), 3 tips, **Download template** and **Choose CSV file**. Download template gives `banyan-members-template.csv` with the header row and one example row. |
| 3.3 | Choose `TEST-import.csv`. | "TEST-import.csv: 5 rows". The column selects are filled in automatically. A red box: "1 row will be left out", "Row 5: No email or phone, Start date "31/02/2026" not understood". The preview table shows the rows, with row 5 highlighted. |
| 3.4 | **Check rows.** | "Ready to import: …" with counts. Expected about: 2 new contacts, 1 existing contact matched, 1 new company, 2 memberships, 1 row with problems. Row 4 says Plan "No such plan" not found (listing plans); row 6 is matched, or "No plan: contact only". "Nothing has been saved yet." Check in another tab that no contact "TEST QA import one" exists yet. |
| 3.5 | **Import now.** | "Imported: … No emails were sent." Contacts: "TEST QA import one" (at TEST QA Co import) and "TEST QA import two" exist. Their membership is on TEST QA team plan; import two's is ended. "TEST QA freelancer" has no duplicate. Suggested messages has **no** new items for them. |
| 3.6 | Run 3.3–3.4 again with the same file. | Rows 2–3 now show "Skipped", "Already has this membership". Close with Cancel. |

## 4. Tours

| # | Steps | Expected |
|---|---|---|
| 4.1 | More → **Tours**. | The intro text, and the tabs Requests, Upcoming and Past. Each tab loads (an empty list is fine). |
| 4.2 | On `TEST QA freelancer`, **Log a tour** (today, a time **earlier today**, 30 min, "TEST tour"). Then Tours → **Past**. | The tour is listed: Done, From: CRM. (A tour logged for a future time is saved as Confirmed and shows under Upcoming instead.) |
| 4.3 | On that tour, **Edit** → Status **Confirmed**, a time on **30 Dec 2026, 10:00**. Save. | "Saved. A message is waiting in Suggested messages…" (or "Saved."). It's listed under **Upcoming** as Confirmed. Suggested messages has a "Tour confirmation" for TEST QA freelancer: open it, check the date and time, **Cancel**, then **Ignore** it. |
| 4.4 | Upcoming → **Done** → "How did it go?" = "TEST outcome". Save. | It moves to Past as Done, with the outcome shown. A tour follow-up suggestion appears; **Ignore** it. |
| 4.5 | Edit it → Status **Cancelled**. | It shows Cancelled. |

## 5. Website forms (only if the box is ticked and the WP reply exists)

- [ ] **Owner authorises one TEST tour request and one TEST VO application on the WP draft pages.**

| # | Steps | Expected |
|---|---|---|
| 5.1 | On the WP **draft** "Book a tour" page: TEST QA tourtest, your `+tour` alias, Private office, team 3, a weekday next week, morning, "TEST". | The on-page thank-you. **No email** arrives. CRM Tours → **Requests** lists it (From: Website, Team of 3). |
| 5.2 | **Confirm** it with a time (10:00 that day). | It moves to Upcoming. A "Tour confirmation" suggestion exists; **Ignore** it. Then **Cancel tour**. |
| 5.3 | On the WP **draft** "Virtual Office sign-up" page: TEST QA votest, your `+vo` alias, company "TEST QA VO Co", the TEST VO plan, and sample files (a blank PDF and a JPG). | The thank-you. No email. |
| 5.4 | CRM More → **VO applications**. | The application is listed (New), with its document count. **Open**: the details, Documents named by type, the privacy note. Opening it changes the status to In review. |
| 5.5 | Click a document. | It opens in a new tab from a short-lived link. Write down whether it shows. |
| 5.6 | **Ask for documents** → keep the text → **Add to Suggested messages**. | "Marked as waiting for documents…". A "documents needed" suggestion exists; **Ignore** it. |
| 5.7 | Open it again → **Approve** → plan `TEST QA Virtual Office plan`, today → **Approve and create membership**. | "Approved. The membership was created…". The contact and the company "TEST QA VO Co" exist, with an active TEST VO membership. A "Virtual Office welcome" suggestion exists; **Ignore** it. Opening the application again shows Approved, with no action buttons. |
| 5.8 | Clean-up: cancel that TEST VO membership. | |

## 6. Referrals

| # | Steps | Expected |
|---|---|---|
| 6.1 | Open `TEST QA freelancer`. | A "Referrals" card under Day passes, with **Create referral link**. |
| 6.2 | Create it, then **Copy link**. | A link like `https://banyanworkspace.com/?ref=ABCDEFG`, and "Link copied." After a reload, it's the same code. "Nobody has used this link yet." |
| 6.3 | (Only with the §5 box and the WP reply) Open that link in a private window, then submit the **draft** Book a tour page as `TEST QA referred` with a new `+ref` alias. | The new contact's Referrals card says "Referred by TEST QA freelancer". TEST QA freelancer's card lists it ("no purchase yet"). Cancel that tour. |

## 7. Earlier fix to re-check

| # | Steps | Expected |
|---|---|---|
| 7.1 | On `TEST QA freelancer`, add a membership on `TEST QA Virtual Office plan`. Reload. | **Mail received** and **Parcel received** now appear (the earlier pattern bug is fixed). Cancel the membership after. |

## 8. Clean-up

- [ ] **Memberships:** the TEST memberships from §3, §5 and §7 are **cancelled**, and both TEST plans are **Inactive**.
- [ ] **TEST suggestions:** all **Ignored**.
- [ ] **TEST tours:** all **Cancelled** or Done; the §5 TEST application is Approved with a cancelled membership, or Rejected.
- [ ] **No Xero sync and no Connect** was done, and settings are unchanged (except §1.3 if ticked).
- [ ] **No real record changed,** and nothing was sent to anyone.

## 9. Report

Write `docs/E2E_TEST_REPORT_2026-12-10.md` with:
1. **A summary table:** each ID with Pass / Fail / Blocked (server) / Not tested, and the **exact on-screen text**.
2. **Findings:** steps, expected vs actual, and the likely side (screen, server or WordPress).
3. **The Xero codes and settings** seen in 1.1 and 2.1.
4. **The import results** (3.4 and 3.5 counts, and per-row messages).
5. **What you created,** and its state now.
