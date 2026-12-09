# Browser test: 9 Dec (suggested messages, waitlist, key results, room holds, preferred contact)

**Live CRM:** https://banyan-crm-admin.vercel.app. Sign in as admin; the login is sent separately. Never put it in the report or screenshots.

**Versions:**
- CRM frontend `d5d2d61`
- backend `cbdb009`
- WordPress plugin 1.4.1

If a screen says "needs the latest server update", mark the check **Blocked (server)** and carry on.

## 0. Safety rules (these override everything below)

- **TEST records only.** You may look at real records, but don't change them.
- **Nothing goes to a real customer:**
  - Only send a suggested message in §2.6, and only if its box is ticked.
  - Close everything else with Cancel or ×.
  - No WhatsApp sends.
- **Suggested messages for real customers:** you may open them to look, then **Cancel**. Don't Send, Ignore or Save them.
- **Admin settings stay as they are:**
  - On Suggested messages → Rules, don't change any tick box, template, number or setting.
  - Never click **Run now**. **Preview today's run** is allowed: it saves nothing.
- **Room holds:** Small room only, **30 Dec 2026**, and only if the §5 box is ticked. **Never the Library.** Release every hold you make.
- **Plans:** leave the real plans alone. Use the TEST plans named below, Active while testing and **Inactive** after.
- **Clean-up:** set every TEST membership you create to **cancelled**, and every TEST waitlist entry to **Removed**.

**TEST records:**
- **Contacts:**
  - `TEST QA focus` (at `TEST QA Co focus`);
  - `TEST QA teammate`;
  - `TEST QA freelancer` (no company). Its email must be your own `+freelancer` alias.

## 1. Preferred contact method

| # | Steps | Expected |
|---|---|---|
| 1.1 | Open `TEST QA freelancer`. In Details, edit **Preferred contact** → WhatsApp. Save. | It shows "WhatsApp". After a reload it's still WhatsApp. The Activity tab has a "Preferred contact method" entry. |
| 1.2 | Set it back to **Email**. | It shows "Email". |

## 2. Suggested messages

| # | Steps | Expected |
|---|---|---|
| 2.1 | Sidebar → **Suggested messages**. | The page opens with the intro text, and the tabs To review, Coming up, Sent and Ignored. There may be 3 "Alumni offer" suggestions for TEST QA contacts (created by the server's first run). Note what's listed (names and types only). |
| 2.2 | Dashboard. | If anything is open, the card says "N suggested messages to review", with a **Review messages** button that opens the page. |
| 2.3 | **Rules** (look only). Then **Preview today's run**. | A table of rules with labels, settings, email template and WhatsApp template. Mail and parcel show **"Manual"**. Below the rules: "Unanswered suggestions expire after (days)" and the renewal-email tick box, which is **unticked**. The preview says "Would add N messages", with names if any. **Don't click Run now.** |
| 2.4 | For each TEST QA "Alumni offer": click **Review**. | A window opens: the reason at the top, Email and WhatsApp buttons (the preferred one is marked), subject and message filled in. Click **Save draft** on one after adding " (test edit)" to its subject. It closes with "Draft saved." Reopen it: the edit is still there. |
| 2.5 | On a TEST suggestion, choose **WhatsApp**. | If WhatsApp isn't connected: the "Not connected" notice, and Send is greyed out. Switch back to Email. **Don't send.** |
| 2.6 | **Only if this box is ticked:** - [ ] *Owner authorises one test email to `TEST QA freelancer` (own alias).* On a TEST suggestion for **TEST QA freelancer**, set the subject to "TEST, please ignore" and click **Send by Email**. If there is no suggestion for that contact, create one in §3.3 first. | "Sent to …". It moves to the **Sent** tab with "Sent … by …". The contact's **Emails** tab lists it. The email arrives in your inbox (check spam too, and note where it landed). |
| 2.7 | On the other TEST suggestions: **Ignore** (from the list). | They leave To review and appear under **Ignored**. Then use **Review again** on one: it returns to To review. Then Ignore it again. |
| 2.8 | Click the type chips (e.g. "Alumni offer"). | The list filters by that type; "All" clears it. |
| 2.9 | **Promotion to a group:** choose **only `TEST QA team plan`** (set it Active first if needed), any template, reason "TEST promo". | "N messages added to the review list". Only TEST QA members appear, under "Promotion". Ignore them all afterwards. If no TEST member is active on that plan: "0 messages", which is a Pass. |

## 3. Contact page actions

| # | Steps | Expected |
|---|---|---|
| 3.1 | Open `TEST QA freelancer`. | New buttons: **Log a tour** and **Add to waitlist**. There's no "Mail received", because it isn't a Virtual Office member. |
| 3.2 | **Log a tour**: today's date and time, 30 minutes, "Hot desk", notes "TEST tour". Save. | "Tour logged…" appears. The Calendar shows "Tour: TEST QA freelancer". Nothing is added to Google Calendar. |
| 3.3 | **Virtual Office buttons:** Memberships → Plans → **+ New plan** `TEST QA Virtual Office plan` (price 1, hours 0, Active). On `TEST QA freelancer` → Add membership → that plan. Reload. | **Mail received** and **Parcel received** appear. |
| 3.4 | Click **Mail received**. | A review window opens straight away, with a draft about mail received (keep or forward). **Cancel.** The message stays on the Suggested messages list. Ignore it there, unless you're using it for 2.6. |
| 3.5 | **Parcel received.** | Same as 3.4, with a parcel draft. Cancel and ignore it. |
| 3.6 | Clean-up: set the TEST VO membership to **cancelled**, and the TEST VO plan to **Inactive**. | |

## 4. Waitlist

| # | Steps | Expected |
|---|---|---|
| 4.1 | On `TEST QA freelancer` → **Add to waitlist**: Private office, seats 3, budget 9000, notes "TEST". Save. | "Added to the waitlist." |
| 4.2 | Add the same contact again for Private office. | "…is already waiting for a private office. Edit that entry instead." |
| 4.3 | Sidebar → More → **Waitlist**, Private office tab. | The TEST entry: seats 3, HK$9,000, Waiting. "Fits up to 2 seats" hides it; 3 shows it again. |
| 4.4 | Tick **only** the TEST entry → "Space available: message 1". Confirm. | "1 message added to Suggested messages, and marked as offered… Nothing has been sent yet." Its status is **Offered**. On Suggested messages there's a "Space available (waitlist)" suggestion for it; ignore it. |
| 4.5 | Status filter → **All statuses**. | Entries of every status show. |
| 4.6 | **Edit** the entry: seats 4. Then **Remove** it. | Saved. Then it shows **Removed**, which is the clean-up. |

## 5. Room holds (only if this box is ticked)

- [ ] **Owner authorises one TEST hold on the Small room, 30 Dec 2026.** Not ticked means skip §5 and write "Not tested (not authorised)".

| # | Steps | Expected |
|---|---|---|
| 5.1 | Meeting rooms → New booking → **Library**, any day → Continue. | There's **no** "Hold instead" box for the Library. Close with ×. |
| 5.2 | New booking → **Small room**, **30 Dec 2026**, a free hour → Continue. Tick **Hold this slot without payment**, choose 2 hours, search `TEST QA freelancer`, notes "TEST hold, please ignore". Click **Hold the room**. | "Room held", with the reference and "Released at …" about 2 hours from now. Write down the ref. |
| 5.3 | New booking → Small room, 30 Dec → the same hour. | That hour is taken. Close with ×. |
| 5.4 | Bookings → open the held booking. | Status Held, "Hold ends …", and a **Release hold** button. |
| 5.5 | **Release hold** → confirm. | The status changes to released or expired, and the hour is free again in New booking. Close with ×. |

## 6. Key results

| # | Steps | Expected |
|---|---|---|
| 6.1 | Reports → **Key results**. | Three tiles: Enquiry response time, Quote turnaround and Active memberships. Six tables: renewal, conversion, referral, how long members stay, repeat booking and revenue per company. Write down the numbers shown. "—" or "No data" is fine. |
| 6.2 | Change the range (3, 6 or 12 months; this year). | The numbers reload without an error. Hovering a tile shows its definition. |

## 7. Clean-up

- [ ] Every suggestion you created or that was listed for TEST QA is **Ignored** (or Sent in 2.6).
- [ ] The TEST VO membership is **cancelled**, and the `TEST QA Virtual Office plan` and `TEST QA team plan` are **Inactive**.
- [ ] The TEST waitlist entry is **Removed**.
- [ ] The §5 hold (if made) is released. No other booking was made, and the Library was not touched.
- [ ] No rule or setting was changed, and **Run now** was never clicked.
- [ ] No real record changed, and nothing was sent to a real customer.

## 8. Report

Write `E2E_TEST_REPORT_2026-12-09.md` with:
1. **A summary table:** each ID with Pass / Fail / Blocked (server) / Not tested, and the **exact on-screen text**.
2. **Findings:** steps, expected vs actual, and the likely side (screen, server or WordPress).
3. **The suggestions you saw** in 2.1 and 2.3: types and TEST names only. Don't list real customers' names.
4. **The key results numbers** (6.1).
5. **What you created or changed,** and its state now, including the hold ref.
