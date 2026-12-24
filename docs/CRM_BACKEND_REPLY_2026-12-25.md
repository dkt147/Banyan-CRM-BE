# CRM backend reply, 25 Dec 2026: client feedback 23 Dec

Commits on `main`:
- **`45a9c4a`**: items 1, 2, 3 and 6.
- **`869e0b9`**: item 5 fixes and the member import script for item 4.

Tests: 169/169 pass, including the new `tests/round-2026-12-25.test.js`. Gmail, WhatsApp and Xero are faked in the tests; nothing reached them.

| Item | Status |
|---|---|
| 1. Capacity setting | Done |
| 2. Receipt PDF | Done. The business address needs setting (see 2) |
| 3. "transactional" product | Done. **1 deal** moved on production: **#3379** |
| 4. Members import | **Not run: the three files are not on this machine any more.** The script is ready (see 4) |
| 5. Data loading | Findings and backend fixes below |
| 6. Paid desk sales to Xero | Built, **off**. Needs Charlotte's bank account codes |

## 1. Desk and office capacity

- `GET /workspace/capacity` returns `{ desks, offices }`, each a number or `null`. Any signed-in user can read it.
- `PATCH /workspace/capacity { desks, offices }`:
  - needs `workspace.manage` (admins); other roles get 403;
  - whole numbers from 0 to 10000. A number sent as text (`"10"`) is accepted. Anything else gets 400 `INVALID_CAPACITY`, for example "Desks must be a whole number from 0 to 10000.";
  - either field can be left out, and the other is kept. `null` clears a field;
  - stored in `workspace.settings.capacity`, with an audit log entry (`capacity.update`).
- Dashboard (`GET /dashboard/complete`, `overview.occupancy`):
  - uses the workspace setting first, then `DASHBOARD_DESK_CAPACITY` / `DASHBOARD_OFFICE_CAPACITY`. A setting of 0 means "none" and does not fall back to the env value;
  - `configured` is true when either capacity is above 0;
  - `percent` (overall) counts only the capacities that are set. With only desks set, it is the desk percent.

Production has no capacity set yet. Staff can set it on the new Workspace settings card.

## 2. Payment receipt PDF

- When a `payment_receipt` suggestion is sent **by email** and `data.invoiceId` is an invoice in the workspace, the email carries the PDF as an attachment named `<invoiceNumber>.pdf`, or `receipt.pdf` when the invoice has no number. The message saved on the Emails tab lists the file in `metadata.attachments`.
- Without an `invoiceId`, or with an invoice from another workspace, the email goes as before, with no attachment.
- WhatsApp sends are unchanged: text only, no attachment.
- If the PDF can't be built, the error is logged (`[prompts] receipt PDF failed; sending without it`) and the email goes without it. The send is never blocked.
- `GET /invoices/:id/pdf` (staff sign-in) returns the same PDF with `Content-Type: application/pdf` and `Content-Disposition: inline; filename="<invoiceNumber>.pdf"`. An unknown id, or an invoice in another workspace, gets 404.

The PDF is built with `pdfkit`, which is new in `package.json`. There was no PDF library in the repo, and no outside service is used. It shows:
- the business name and address;
- the invoice number;
- the date paid in HK time (e.g. "25 Dec 2026");
- the customer's name, company and email;
- the description and amount (HK$), and the total;
- "Paid by FPS" (the latest successful payment's method, else the method saved on the invoice);
- a large "PAID".

An unpaid invoice prints as "INVOICE" with its due date and no "PAID".

**Business name and address:** the workspace had no address stored anywhere. They are read from `workspace.settings.business { name, address }`:
- `GET /workspace/business-details` returns `{ name, address }`;
- `PATCH /workspace/business-details { name, address }` needs `workspace.manage` and writes an audit entry. `address` can have line breaks, up to 500 characters.

Until the address is set, the PDF shows the name only (it falls back to the workspace name, "Banyan"). The settings page needs a field for this, or I can set it once Charlotte gives the address.

**Limit:** the standard PDF fonts cover Latin text only, so a customer name in Chinese characters would not print correctly. Supporting it needs a CJK font file in the repo, which is several MB. Say if you want it.

## 3. Deals with product "transactional"

- **Count on production: 1 deal, #3379.** It is now `day_pass`. Its old value is kept in `metadata.productTypeWas`, so the change can be undone (migration `20261225-transactional-product`, applied).
- From now on, `POST /deals` and `PATCH /deals/:id` with `productType: "transactional"` get **400** `INVALID_PRODUCT_TYPE`, "Choose the product, e.g. Day pass; the pipeline is Transactional."
- Also fixed while there: `GET /deals?search=` escapes the term like the other searches since 21 Dec, so `(` no longer gives a 500.
- The same migration run also applied the optional 16 Dec email-copy tidy-up. It changed nothing (0 workspaces had the old single address).

## 4. Members import

**Not run.** None of the three files is at the path in the brief:

```
C:\Users\HP\AppData\Local\Temp\claude\f6bf9dbc09e6e157\09e58943-fc87-44f9-a27d-55c2b659ebce\scratchpad\
```

That `scratchpad` folder now holds only three unrelated `.cjs` files. I also searched Temp, Downloads, Desktop, Documents and `E:\Projects` for `banyan-*import*.csv` and found nothing; the temporary folder was probably cleaned. Nothing was imported, and no copy of any file was made.

To run it, put the three files back (anywhere outside both repos) and tell me where. Running one file is one command:

```
node src/scripts/importMembersCsv.js "<path>\banyan-members-import.csv"           # dry run
node src/scripts/importMembersCsv.js "<path>\banyan-members-import.csv" --apply   # writes, only if the dry run has no errors
```

The script (commit `869e0b9`):
- **Same path as the screen.** It calls the same `importMembers` service as `POST /imports/members`. The columns are matched the way the Member Import screen matches them: its column names, its date parsing (day first) and its row checks are copied into `src/utils/csvImport.js`. Rows the screen would hold back ("No name", "No email or phone", a date it doesn't understand) are listed and not sent.
- **Dry run first.** The dry run is the default. `--apply` runs the dry run again first and stops, writing nothing, if there is any error or held-back row. A "plan not found" error lists the existing plan names. The script never creates plans.
- **What it prints:** the count of create / update / skip / error, then every error and held-back row with its row number, first name and message. Nothing else from the file is printed.
- **Nothing reaches the outside.** The import service already sends no email or WhatsApp and runs no automations. On top of that, the script blocks every outside call for the whole run, which covers Gmail, WhatsApp and Xero. It prints how many were attempted. In a smoke test on a test database it was 0.
- **Privacy:** the file is read where it is and never copied. The connection string is never printed: errors are masked.
- **Flex package file:** rows without a plan become contacts with the note. `dayPassDays` can be added when Charlotte sends the days left; the import sets a balance only once.

I'll report the per-file counts and the final counts once the files are back.

## 5. "Data loading not always working"

### What I could check

- **Render logs and metrics:** I have no access from this machine (no API key or CLI). I couldn't see restarts, memory, 5xx or 429 counts, or whether the service is on the free plan.
- **`GET /health` from outside**, six requests: all 200 in 110–470 ms, database connected. The service was awake at that moment.
- **Database (read-only):** every collection is small. The largest is messages with 325 documents, then tasks (293), conversations (251), contacts (213) and invoices (202), and they have the usual indexes (`workspaceId` and the compound ones). Every query, including the dashboard, `/invoices?search=` and `/search`, works on a few hundred documents, so a missing index cannot explain pages that fail to load. The Atlas free tier's connection limit (500) is far above what one API process uses (Mongoose's pool is at most 100).
- **Background jobs:** they run inside the API process: Gmail and Calendar every 5 minutes, automations every 15, Xero and Eventbrite every 30, plus renewals and prompts hourly. Each catches its own errors, so I found nothing that would crash the process.

### Most likely causes

1. **Free-tier sleep (Render).** A free instance sleeps after about 15 minutes with no requests. The background jobs don't keep it awake, because only incoming requests count. The first page after a quiet spell then waits 30–60 seconds or times out with a 502, which matches "sometimes doesn't load". Every deploy also restarts the service, and there were many deploys this week. **I can't confirm the plan from here; the account owner can see it on Render.** Options for the owner:
   - a paid instance, which doesn't sleep;
   - or a free outside monitor that calls `GET /api/v1/health` every 10 minutes during office hours. One always-awake service fits in the free plan's 750 hours a month.
2. **Rate limit returning 429 instead of 401 (fixed).** Access tokens last 15 minutes. A request with an *expired* token wasn't counted under its user (300 a minute). It fell into the anonymous bucket of 60 a minute per IP, and the whole office shares one IP. When a page opened right after expiry fired a burst of requests, that bucket could fill up. The browser then got 429 instead of 401, so it never refreshed the token, and the retries hit 429 again. Now an expired token that the server signed counts as its user, so the response is 401, the frontend refreshes, and the page loads. Forged or unknown tokens still use the anonymous limit. Normal use stays far below 300 a minute per user.
3. **`TRUST_PROXY_HOPS` (please check on Render).** If it isn't set on Render, the server sees Render's proxy address instead of each visitor's, so all anonymous traffic shares one bucket of 60 a minute. The fix above takes staff out of that bucket. Still, setting `TRUST_PROXY_HOPS=1` on the Render service is the right setting behind Render's proxy. It's an environment change, so I haven't made it.

### Backend changes (commit `869e0b9`)

- **Rate limit:** the expired-token fix described in cause 2.
- **`GET /health`:** still doesn't query the database. It now also returns:
  - `uptimeSeconds`, which resets on every restart or wake-up, so the owner can tell whether the service slept;
  - `memoryMb`;
  - `commit`, the deployed commit on Render.
- **Slow requests:** a `[slow]` line in the logs for any request over 3 seconds (method, path without the query, status, time), so the slow pages can be found in the Render logs.
- **Database timeout:** a database call now gives up after 10 seconds instead of 30. A page then gets an error that the frontend's retry can handle, instead of hanging.
- **Crash protection:** an unhandled promise rejection is logged instead of crashing the process. Before, a crash meant a Render restart and a minute of failed pages. An uncaught exception is still logged and then exits, because the process may be in a bad state.

## 6. Paid desk sales to Xero (built, off)

- **Settings** (`workspace.settings.xero`):
  - `paidInvoiceSync`: false by default, and false on production;
  - `paymentAccounts: { cash, payme, fps, card, bank_transfer }`: each the Xero bank account the method is paid into. Give the account's code, or its AccountID, since Xero bank accounts often have no code. Nothing is set yet.
- **`GET /integrations/xero/payment-settings`** returns `{ paidInvoiceSync, paymentAccounts }`.
- **`PATCH /integrations/xero/payment-settings { paidInvoiceSync?, paymentAccounts? }`**:
  - needs `workspace.manage` and writes an audit entry (`xero_payment_settings.update`);
  - an empty value clears a method's account;
  - an unknown method, or a value that isn't a code (1–10 letters or digits) or an AccountID, gets 400 `INVALID_SETTINGS`.
- **`GET /integrations/xero/bank-accounts`** lists `{ code, accountId, name, status, currency }` for each bank account. It's a read-only call to Xero (GET /Accounts, Type BANK), and it gets 409 `XERO_NOT_CONNECTED` when Xero isn't connected. Charlotte can pick the accounts from this list.
- **`POST /integrations/xero/invoices/:id/sync`** (the existing "Send to Xero" button):
  - **Unpaid invoices:** unchanged. They are sent as DRAFT, with no payment.
  - **Paid invoices while the setting is off:** refused as before, with 409 `XERO_PAID_INVOICE_REQUIRES_RECONCILIATION`. The message is now "Sending paid invoices to Xero is switched off. Only unpaid invoices can be sent for now."
  - **Paid invoices while the setting is on:**
    1. The method is the latest successful payment's provider, else the `metadata.paymentMethod` saved by "Record payment". If no bank account is mapped for that method, the call gets 409 `XERO_PAYMENT_ACCOUNT_REQUIRED` ("No Xero bank account is set for payments by fps…"), **before anything is sent to Xero**. A Stripe payment has no mapping, so it is refused the same way.
    2. The invoice is created in Xero as **AUTHORISED**, because Xero takes a payment only against an approved invoice. It uses the same contact lookup, sales account and tax rules as before. With no due date, the due date is the payment date.
    3. Then a Xero **Payment** is recorded: `PUT /Payments`, against the mapped bank account, with the full amount, the payment date (HK) and the reference "Banyan fps".
    4. The CRM invoice records `metadata.xeroPaymentId`, `xeroPaymentMethod`, `xeroPaymentAccount` and `xeroPaymentSyncedAt`. The response adds `payment: { xeroPaymentId, method, account }`; it is `null` for unpaid invoices.
  - **If the payment step fails:** the invoice is already in Xero and is saved as such. The call returns 502 `XERO_PAYMENT_SYNC_FAILED`: "The invoice is in Xero, but the payment couldn't be recorded: … Send it again to retry the payment." Sending again records only the payment; it doesn't create a second invoice.
  - **A second send after success:** 409 `XERO_PAYMENT_ALREADY_SYNCED`.
- **Never automatic.** Only the button sends, one invoice at a time. The 30-minute Xero job still only pulls from Xero.
- **Tests:** a fake Xero covers off, no mapping, a code, an AccountID, a failed payment then a retry, and an unchanged unpaid invoice. Nothing was run against live Xero.

**To switch it on:**
1. Charlotte gives a Xero bank account for each method: cash, PayMe, FPS, card and bank transfer.
2. Set them with the PATCH above.
3. Set `paidInvoiceSync: true`.
4. Send one test sale and check it in Xero.

## Notes

- **Credentials:** no connection string or password was printed in this round. The migrate script and the import script both mask any connection string in their errors.
- **Frontend column matching:** the Member Import screen's `"e-mail"` alias never matches. Header names are normalised to `"e mail"` first, so a column headed "E-mail" isn't picked up automatically and staff have to choose it. "Email" works. The script copies the screen exactly, so the same applies there.
