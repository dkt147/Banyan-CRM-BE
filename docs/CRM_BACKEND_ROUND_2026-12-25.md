# Backend round 25 Dec: client feedback 23 Dec

Pull first. Reply in `docs/CRM_BACKEND_REPLY_2026-12-25.md` with the commit hash and the counts asked for below.

The frontend changes listed at the end are already done. Don't change the frontend.

## 1. Desk and office capacity as a setting

The dashboard occupancy card reads `DASHBOARD_DESK_CAPACITY` and `DASHBOARD_OFFICE_CAPACITY` from env. Neither is set on Render, so the card says "configure capacity" and staff can't set it.

- Add `GET /workspace/capacity`, which returns `{ desks, offices }` (numbers or null).
- Add `PATCH /workspace/capacity { desks, offices }`:
  - whole numbers from 0 to 10000;
  - needs `workspace.manage`;
  - store in `workspace.settings.capacity`;
  - write an audit log entry.
- In `dashboard.controller.js`, use the workspace setting first, then the env values.
- Change `configured` to true when either capacity is above 0, not only when both are. Compute the overall percent from the capacities that are set.
- Tests: GET and PATCH, validation, a non-manager gets 403, and the dashboard uses the setting.

## 2. Payment receipt: attach the invoice as a PDF

When a `payment_receipt` prompt is sent by email and `data.invoiceId` is an invoice in the workspace, attach a PDF of the invoice. Name it `<invoiceNumber or "receipt">.pdf`.

The PDF contains:
- the Banyan Workspace name and address from the workspace settings;
- the invoice number, the date paid (HK time), the customer's name, company and email;
- the description and amount (HK$);
- the method ("Paid by FPS");
- "PAID".

Use an existing PDF library in the repo if there is one, otherwise `pdfkit`. No external service.

- WhatsApp sends are unchanged, with no attachment.
- If the PDF fails, send the email without it and log the error. Never block the send.
- Also add `GET /invoices/:id/pdf` (staff auth), which returns the same PDF inline. The frontend will add a "PDF" link on invoices later.
- Tests: the attachment is present for a receipt with an invoiceId, absent without one, and the endpoint returns `application/pdf`.

## 3. Deals saved with product "transactional"

The old New deal window on the Pipelines page offered "Transactional" as a product. That window is replaced: the product list no longer has it, and choosing a product now chooses the pipeline.

- Count the deals with `productType: "transactional"` and set them to `day_pass`. Report the count and the deal numbers.
- From now on, reject `"transactional"` as a deal `productType` with a 400 ("Choose the product, e.g. Day pass; the pipeline is Transactional.").

## 4. Run the members import (dry run first)

Charlotte asked "Did you import members?". It hasn't been run yet. The three files are on this machine, outside both repos. **They contain personal data: never copy them into the repo or into logs, and never commit them.**

- `C:\Users\HP\AppData\Local\Temp\claude\f6bf9dbc09e6e157\09e58943-fc87-44f9-a27d-55c2b659ebce\scratchpad\banyan-members-import.csv`: private offices and coworking, 29 rows.
- `C:\Users\HP\AppData\Local\Temp\claude\f6bf9dbc09e6e157\09e58943-fc87-44f9-a27d-55c2b659ebce\scratchpad\banyan-virtual-office-import.csv`: 16 rows.
- `C:\Users\HP\AppData\Local\Temp\claude\f6bf9dbc09e6e157\09e58943-fc87-44f9-a27d-55c2b659ebce\scratchpad\banyan-flex-package-import.csv`: Flex package customers, 29 rows. These are contacts with a note. There is no `dayPassDays` yet, because Charlotte hasn't sent the days left.

Steps:
1. Run each file through the same import service as `POST /members/import` (or whatever the Member Import screen calls), in the production workspace. Map the columns the same way the screen does.
2. **Dry run first.** Report per file: the counts of create, update, skip and error, and every error with its row number and message (no personal data beyond the first name).
3. Run for real only if the dry run has no errors other than "plan not found" or duplicate-contact updates. If a plan is not found, stop and list the plan names. Don't create plans.
4. The import must not send any email or WhatsApp, and must not create Xero records. Confirm this in the reply.
5. Report the final counts. Before you finish, delete any copy of the files you made.
6. **Database credentials:** never print the connection string. Last round it leaked into tool output; mask it in any error you log.

## 5. "Data loading not always working"

Charlotte and Jojo report pages that sometimes don't load.

- Check what you can: Render logs and metrics if you have access (restarts, memory, response times, 5xx, 429), the rate limiter (300 requests a minute per user), and slow endpoints (the dashboard, `/invoices` with search, `/search`).
- Report the findings and fix what's in the backend: slow queries without indexes, 429s from normal use, crashes.
- **Everything runs on free tiers** (Render, MongoDB Atlas, Vercel). Render free instances sleep after about 15 minutes idle, so the first request takes 30–60 seconds or times out. That is the most likely cause.
  - `GET /health` should answer fast and not touch the database.
  - Report anything else that makes it worse, such as the Atlas free-tier connection limit or slow queries.
  - Don't change plans: the account owner decides.
- The frontend now retries page loads (GET only) twice after a network error, a 502/503/504 or a 429.

## Frontend changes already pushed (for your information)

- **Pipelines page:**
  - New deal uses the shared New deal window: type-to-search contact (`GET /contacts?search=&sort=firstName`), "+ New contact", and the product chooses the pipeline.
  - The deal preview has an "Open full deal page" button.
- **Deal page:**
  - a Payments card (paid so far vs the deal value, each payment and its method, from `GET /invoices?dealId=`);
  - "Record payment" is always available ("Record another payment" after the first), for deals paid in parts.
- **Invoices page:**
  - a Created column;
  - an "Open in Xero" link when `metadata.xeroInvoiceId`, `metadata.onlineInvoiceUrl` or a Xero `externalId` is set; otherwise "Not in Xero".
- **Templates page:** every suggested-message category (`general_message`, `payment_receipt`, `daypass_feedback`, `follow_up`, `tour_followup` and so on) is in the category list, so staff can replace the built-in drafts.
- **Workspace settings:** a "Desk and office capacity" card using item 1.

## 6. Paid desk sales and Xero: prepare, don't switch on

`POST /integrations/xero/invoices/:id/sync` refuses paid invoices, and desk payments are paid straight away, so cash, PayMe, FPS and card sales can't reach Xero today. The Invoices page now has a "Send to Xero" button, with a confirmation, for unpaid CRM invoices only.

- Build the paid path behind a setting that is **off** by default (`workspace.settings.xero.paidInvoiceSync`):
  1. create the invoice in Xero (AUTHORISED);
  2. then create a Xero Payment against the bank account mapped to the method.
- The mapping is `workspace.settings.xero.paymentAccounts: { cash, payme, fps, card, bank_transfer }`, each a Xero bank account code. Charlotte has to give these codes.
- Add GET/PATCH for the mapping (`workspace.manage`). `GET /integrations/xero/bank-accounts` lists the Xero bank accounts (a read-only Xero call).
- Never sync automatically: staff send each invoice with the button. **Don't run this against live Xero in tests.** Mock it.

## Frontend added after this doc was first written

- **Invoices page:** a "Send to Xero" button for unpaid CRM invoices that aren't in Xero yet. It asks for confirmation, then calls `POST /integrations/xero/invoices/:id/sync`.
