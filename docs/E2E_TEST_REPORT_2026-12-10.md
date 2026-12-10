# E2E test report: 10 Dec 2026 (round 9 Dec)

**Handoff:** `E2E_TEST_HANDOFF_2026-12-10.md` (the revised version, with §5 and §6 using the existing WP records)
**Site:** https://banyan-crm-admin.vercel.app. The new frontend build `index-wLYElqfB.js` is live; the earlier run today saw the old `index-D3E5VWAD.js`. The backend is on Render.
**Run:** Thu 10 Dec 2026, about 17:20–18:15 HKT, signed in as Banyan Admin. No login details appear in this report or in any screenshot.

**Sign-offs:**
- **§1 box not ticked:** 1.3 was not run, and no Xero codes were saved.
- **Xero:** no Sync and no Connect.
- **Settings:** no setting was saved.
- **Website forms:** none submitted for this test. §5 used TEST QA vo, as asked.
- **Room bookings:** none.
- **Imports:** only `TEST-import.csv`.

---

## 1. Summary

| ID | Result | Exact on-screen text / evidence |
|---|---|---|
| 1.1 | **Pass** (note) | The card is on Settings → Integrations, below the status cards (after Eventbrite): "Xero sales accounts · Each invoice goes to the Xero account for its type. Xero isn't connected yet: use Connect Xero above, then check these codes." It lists 7 types plus "Anything else". **All codes are empty.** Note shown: "No tax rate is set: Hong Kong has no sales tax, so Xero uses each account's own default. Invoices are sent to Xero as drafts." |
| 1.2 | **Pass** | **Use Banyan's codes** fills: Meeting rooms 40002, Venue hire 40003, Individual memberships 40052, Private office memberships 40053, Day passes 40054, Additional services 40055, Event tickets 40076, Anything else 40001. After a reload, all 8 are empty again, because nothing was saved. |
| 1.3 | **Not tested (not authorised)** | §1 box not ticked |
| 1.4 | **Pass** | There are no invoices ("No invoices."), so I used **Create invoice**. The "Xero account type" select has: "Automatic (from the membership or booking)", Meeting rooms, Venue hire, Individual memberships, Private office memberships, Day passes, Additional services, Event tickets, Anything else. Closed with **Cancel**; nothing saved or synced. |
| 2.1 | **Pass** | "Copy of customer emails · Keep the team in the loop on what customers receive". "Send a copy of automatic customer emails" is **unticked**, "Copy to" is **empty**, "How" is **CC (the customer sees this address)** (other option: "BCC (hidden from the customer)"), and "Also copy emails sent by hand from Suggested messages" is **unticked**. Help text: "Covers emails the CRM sends: website form replies, day pass emails and renewal emails. Website booking confirmations are copied by the booking plugin's own setting. Stripe receipts can't be copied." Button: Save email copy |
| 2.2 | **Pass** | Ticking the box enables Copy to, How and Also copy; unticking greys them out again. After a reload: unticked, empty, CC, so nothing changed. |
| 2.3 | **Pass** | "Referral links · Each contact can have a personal link (on their contact page) · Discount on the first day pass (%)" = **0**. "Once per new customer who comes through someone's link. 0 turns the discount off." Button: Save referral discount (not clicked) |
| 3.1 | **Pass** | Members tab: **Import members** next to **+ Add member**. The Plans tab shows only "+ Create plan". |
| 3.2 | **Pass** | "Import members · Upload the members list as a CSV file. Each row is one person and their membership. Existing contacts are matched by email, then phone, so nobody is added twice. Nothing is sent to members." 3 tips: "Start from the template…", "Dates are day first: 14/03/2026. Plan names must match a plan under Memberships → Plans.", "In Excel or Google Sheets, save or download the sheet as CSV." **Download template** produces `banyan-members-template.csv` with the header row and "Ada,Chan,ada@example.com,+852 9123 4567,Example Ltd,Hot desk,01/12/2026,,2500,1,". I caught the file in the page, so nothing was saved to disk. |
| 3.3 | **Pass** | "TEST-import.csv: 5 rows. Match each field to a column of the file." All 11 selects were matched automatically; "Full name (if no first/last)" shows "Not in the file". Red box: "**1 row will be left out** · Row 5: No email or phone, Start date "31/02/2026" not understood". In the preview, row 5 is highlighted (class `im-bad`). |
| 3.4 | **Pass** (notes) | "Ready to import: 2 new contacts, 1 existing contacts matched, 1 new companies, 2 memberships. 1 rows have problems and won't be imported. Nothing has been saved yet." The table lists only: "4 · Problem · Plan "No such plan" not found. Plans: Dedicated Desk, Hot Desk – Full time, Hot Desk – Part time, Private Office, TEST QA plan, TEST QA team plan, TEST QA Virtual Office plan, Virtual Office – Address, Virtual Office – Business, Virtual Office – Presence." **Row 6 is not listed** (see F2). An API search for "import" found **0** contacts before the import. |
| 3.5 | **Pass** | "Imported · 2 new contacts, 1 existing contacts matched, 1 new companies, 2 memberships added, 1 with problems. **No emails were sent.**" Created: TEST QA import one (company **TEST QA Co import**, TEST QA team plan, active, 2 seats) and TEST QA import two (TEST QA team plan, **expired**, 1 seat), both with source "Import". TEST QA freelancer was not duplicated. Suggested messages: no new items for them. |
| 3.6 | **Pass** | Second run: "Ready to import: 0 new contacts, 3 existing contacts matched, 0 new companies, 0 memberships. 3 rows will be skipped. 1 rows have problems…" Rows: "2 Skipped · Already has this membership", "3 Skipped · Already has this membership", "4 Problem · Plan "No such plan" not found…", "6 Skipped · Already in the CRM; nothing to add." / "There's nothing new to import." Closed with Cancel. |
| 4.1 | **Pass** (nit) | More → **Tours**: "Tour requests from the website, and tours logged on a contact page. Confirming a request, or marking a tour as done, adds a message to Suggested messages for you to review. Nothing is sent automatically." Tabs: Requests, Upcoming, Past. All three load; Upcoming says "No tours booked." Nit: the row links read "ConfirmEditCancel tour" with no spaces between them. |
| 4.2 | **Pass** | Log a tour on TEST QA freelancer, today at 10:00 (earlier than the time I logged it, 17:46), 30 min, Hot desk, "TEST tour". Result: "Tour logged. Follow-up suggestions will appear in Suggested messages tomorrow." Past: "Thu 10 Dec, 10:00 · TEST QA freelancer · Hot desk · **Done** · **CRM** · TEST tour". |
| 4.3 | **Pass** (nit) | Edit → Confirmed, 30 Dec 2026 10:00 → "Saved. A message is waiting in Suggested messages for you to review." Upcoming: "Wed 30 Dec, 10:00 · TEST QA freelancer · Hot desk · Confirmed · CRM". Suggestion: "TOUR CONFIRMATION · TEST QA freelancer · Confirm the tour on Wed, 30 Dec 2026 at 10:00". It opened with subject "Your tour of Banyan Workspace: Wed, 30 Dec 2026" and message "…Your tour is confirmed for Wed, 30 Dec 2026 at 10:00 (Hong Kong time)…". Closed with ×, then Ignored: "Ignored: tour confirmation for TEST QA freelancer." Nit: the type shows in lower case ("tour confirmation · 1", "tour confirmation: TEST QA freelancer"). |
| 4.4 | **Pass** | Upcoming → Done → "Tour done", with "How did it go?" = "TEST outcome" → "Saved. A message is waiting in Suggested messages for you to review." Past: "Wed 30 Dec, 10:00 … Done · CRM · TEST outcome". Suggestion "TOUR FOLLOW-UP · TEST QA freelancer · Tour on Wed, 30 Dec 2026: follow up" → Ignored. |
| 4.5 | **Pass** | Edit → Cancelled → "Saved." Past: "Wed 30 Dec, 10:00 · TEST QA freelancer · Hot desk · **Cancelled** · CRM". |
| 5.1 | **Pass** | Requests: "Wed 30 Dec, afternoon (asked for) · TEST QA tour · Team of 3 · +852 5555 0010 · Private office · Requested · Website · TEST tour request, please ignore Also interested in: Virtual Office." |
| 5.2 | **Pass** (note) | Confirm → "Confirm tour · TEST QA tour · asked: Wed 30 Dec, afternoon", pre-filled **2026-12-30 15:00**, 30 min → "Saved. A message is waiting in Suggested messages for you to review." Requests is now empty; Upcoming shows "Wed 30 Dec, 15:00 … Confirmed · Website". Suggestion: "Confirm the tour on Wed, 30 Dec 2026 at 15:00", with message "Your tour is confirmed for Wed, 30 Dec 2026 at 15:00 (Hong Kong time)". Closed with × and Ignored. **Cancel tour** asked "Mark the tour with TEST QA tour as cancelled?"; Past now shows it as Cancelled. Note: the greeting is "Hi TEST," (see F5). |
| 5.3 | **Pass** | VO applications: "10 Dec 2026 · TEST QA vo · TEST QA VO Co · Virtual Office – Address · 3 · In review". It was already In review, because the WP round opened its record on 10 Dec. |
| 5.4 | **Pass** | "Applicant TEST QA vo · …vo1210… · +852 5555 0011 · Company TEST QA VO Co · BR TEST-12345678 · Business TEST consulting, please ignore · Directors / owners TEST Director One, TEST Director Two · Plan wanted Virtual Office – Address · from 4 Jan 2027 · Mail **Forward · TEST address, please ignore**". Documents: "ID / passport TEST-sample-id.jpg · 9 KB", "Proof of address TEST-sample-address.pdf · 1 KB", "Business registration (BR) TEST-sample-address.pdf · 1 KB". Note: "Documents are private. Each open is logged; don't download copies to personal devices." Status: In review · Banyan Admin. |
| 5.5 | **Pass** (note) | Each document opens a short-lived **https** link: `https://banyan-crm-be-n69x.onrender.com/api/v1/documents/<id>/file?exp=…&uid=…&sig=…`, valid for about 10 minutes. All three load (200): JPG `image/jpeg` 8912 B, and two PDFs `application/pdf` 408 B. The JPG showed the sample picture. Note: when the browser blocked the pop-up (the click came from my script), the document opened in the CRM tab itself, which closed the window (see F6). |
| 5.6 | **Pass** (note) | Ask for documents → "Message to the applicant (you'll review it in Suggested messages before it's sent)", with text "Hi TEST, thank you for your Virtual Office application. To finish it we still need: " (it ends empty) → **Add to Suggested messages** → "Marked as waiting for documents. Your message is in Suggested messages for review." The status changed to "Waiting for documents". Suggestion "VIRTUAL OFFICE: DOCUMENTS NEEDED · TEST QA vo" → Ignored: "Ignored: vo documents needed for TEST QA vo." |
| 5.7 | **Pass** (finding) | Approve: "Creates a Virtual Office membership for TEST QA VO Co and adds a welcome message to Suggested messages. Nothing is sent yet." **The Plan select was pre-set to the real "Virtual Office – Address"** (F3); I changed it to TEST QA Virtual Office plan; start date 2026-12-10 → "Approved. The membership was created, and a welcome message is waiting in Suggested messages." Result: an active membership on TEST QA Virtual Office plan for TEST QA VO Co / TEST QA vo. Suggestion "VIRTUAL OFFICE WELCOME · TEST QA vo · TEST QA VO Co" → "Ignored: vo welcome for TEST QA vo." Reopened (All filter): "Approved · Banyan Admin", with only Close and the document buttons. |
| 5.8 | **Done** | That TEST VO membership → **cancelled**. |
| 6.1 | **Pass** | TEST QA freelancer: the Referrals card sits under Day pass credits, with the link `https://banyanworkspace.com/?ref=CEFVQGZ` in a read-only field and **Copy link**. |
| 6.2 | **Pass** | Copy link → "Link copied." Listed: "TEST QA room ref · joined 10 Dec 2026 · no purchase yet" and "TEST QA vo · joined 10 Dec 2026 · no purchase yet". |
| 6.3 | **Pass** | TEST QA vo: "Referrals · Referred by TEST QA freelancer · **Create referral link** · People who book through it get a one-time day pass discount." Not clicked. |
| 7.1 | **Pass** | I added a TEST QA Virtual Office plan membership to TEST QA freelancer and reloaded. The header buttons are now: New deal · **Mail received** · **Parcel received** · Log a tour · Add to waitlist… The 9 Dec pattern bug is fixed. I then cancelled the membership. |

**Totals:** 28 checks passed (some with notes), and 5.8 is a clean-up step, marked Done. 1.3 was not tested because it wasn't authorised. No check failed.

---

## 2. Findings

**F1: The new frontend wasn't live at first.** Side: deployment.
- On the first run today, the site was still serving the 9 Dec build (`index-D3E5VWAD.js`).
- It's live now (`index-wLYElqfB.js`), and this whole report was run on it.

**F2: The import check doesn't list rows that will be imported, or the matched row 6.** Side: screen. Severity: low.
- **First run:** 3.4 listed only the problem row (4). Row 6 (the TEST QA freelancer match) and rows 2–3 weren't shown, although the counts were right.
- **Second run:** it listed every row, Skipped included.
- **Also:**
  - The wording is plural even for one: "1 existing contacts", "1 new companies", "1 rows have problems".
  - The plan list in the error includes the **inactive** "TEST QA plan".
  - **Import now** is still shown when "There's nothing new to import."

**F3: Approve pre-selects the plan the applicant asked for.** Side: screen. Severity: medium for testing, possibly intended.
- In 5.7 the Plan select opened on the real "Virtual Office – Address". Someone clicking straight through would create a membership on a real plan.
- That's probably right for real applications. For TEST ones, the plan has to be changed on purpose. This is just a note for the handoff.

**F4: Suggestion types show their internal names.** Side: screen. Severity: low.
- Examples: "tour confirmation · 1", "tour confirmation: TEST QA freelancer", "Ignored: vo documents needed for TEST QA vo.", "vo welcome · 1".
- The card headings are fine ("TOUR CONFIRMATION", "VIRTUAL OFFICE: DOCUMENTS NEEDED", "VIRTUAL OFFICE WELCOME").

**F5: Website contacts get "Hi TEST,".** Side: WordPress or server. Severity: low.
- WordPress splits the full name at the first space: "TEST QA tour" became first name "TEST", last name "QA tour". So the tour confirmation and the "documents needed" message both start with "Hi TEST,".
- With real names this is usually right ("Chan Tai Man" is ambiguous anyway).
- The "documents needed" text also ends in an empty "we still need: ", for staff to complete.

**F6: A document opens in the same tab when pop-ups are blocked.** Side: screen. Severity: low.
- The click opens a blank tab, then loads the signed link into it.
- When the browser blocked the pop-up, the CRM tab itself navigated to the file, and the application window was lost.
- Possibly only because the click came from my script. A real click normally opens a new tab.

**F7: Success messages use the pink error colour.** Side: screen. Severity: low.
- Example: "Applications · Approved. The membership was created…".
- This was already noted on 9 Dec.

---

## 3. Xero codes and settings seen (1.1 and 2.1)

**Xero:**
- Not connected: "Xero isn't connected yet…".
- **All 8 account codes are empty** (Meeting rooms, Venue hire, Individual memberships, Private office memberships, Day passes, Additional services, Event tickets, Anything else).
- **Use Banyan's codes** fills 40002 / 40003 / 40052 / 40053 / 40054 / 40055 / 40076 / 40001. Not saved.

**Copy of customer emails:**
- Off (unticked).
- Copy to is empty.
- How is CC.
- "Also copy emails sent by hand" is unticked.

**Referral discount:** 0% (off).

---

## 4. Import results

**File:** `TEST-import.csv`, 5 rows, using the `devzelektra+imp1/2/3@gmail.com` aliases and `devzelektra+freelancer@gmail.com` for row 6.

| Row | Who | First check (3.4) | After import (3.5) | Second check (3.6) |
|---|---|---|---|---|
| 2 | TEST QA import one, TEST QA Co import | (not listed: will import) | New contact + new company + membership TEST QA team plan, active, 2 seats | Skipped · Already has this membership |
| 3 | TEST QA import two | (not listed: will import) | New contact + membership TEST QA team plan, **expired** (end 30/11/2026) | Skipped · Already has this membership |
| 4 | TEST QA import three | Problem · Plan "No such plan" not found. Plans: … | Not imported | Problem (same) |
| 5 | TEST QA import four | Left out before the check: "No email or phone, Start date "31/02/2026" not understood" | Not imported | Left out |
| 6 | TEST QA freelancer | (not listed) | Matched to the existing contact; no duplicate | Skipped · Already in the CRM; nothing to add. |

**Counts:**
- **3.4:** 2 new contacts, 1 existing matched, 1 new company, 2 memberships, 1 with problems.
- **3.5:** the same, plus "No emails were sent."

---

## 5. Created or changed, and state now

| Item | State now |
|---|---|
| **TEST QA team plan** and **TEST QA Virtual Office plan** | Set Active for the test → now **Inactive** |
| Contacts **TEST QA import one** and **TEST QA import two**, company **TEST QA Co import** (from the import) | Exist; both memberships **cancelled** |
| Tour: TEST QA freelancer (logged 10 Dec 10:00 → confirmed 30 Dec 10:00 → done → cancelled) | **Cancelled** |
| Tour request: TEST QA tour (from the WP test) | Confirmed for 30 Dec 15:00, then **Cancelled** |
| VO application: **TEST QA vo** | **Approved**; its membership (TEST QA Virtual Office plan, TEST QA VO Co) is **cancelled** |
| TEST QA freelancer: TEST QA Virtual Office plan membership (7.1) | **Cancelled** |
| Suggestions: TEST QA freelancer "Free day pass after a tour" and "Tour follow-up" (from 9 Dec) | **Ignored** |
| Suggestions: tour confirmation and tour follow-up (TEST QA freelancer); tour confirmation (TEST QA tour); documents needed and VO welcome (TEST QA vo) | All **Ignored**. To review (0) |

**Not touched:**
- No Xero sync or connect.
- No setting saved (Xero codes, email copy, referral discount).
- No real record changed.
- Nothing sent.
- No room booking.
- The Library wasn't touched.

**Note:** the tour logged today as Done at 10:00 said "Follow-up suggestions will appear in Suggested messages tomorrow". It was later moved and cancelled, so tomorrow's run should skip it. If a follow-up does appear for TEST QA freelancer, ignore it.

**Also from the WP follow-up today:** TEST QA vo2's application is **Rejected**. See `WP_REPLY_2026-12-09.md`, "Follow-up 10 Dec".
