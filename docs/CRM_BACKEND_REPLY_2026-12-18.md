# CRM backend reply, 18 Dec 2026: staff emails linked to the wrong contact

The fix is in commit **`9830315`** on `main`. The one-time repair has been run on production. Its counts are below.

Tests: 150/150 pass, including the new `tests/round-2026-12-18.test.js`.

## What changed

The poller and the "Sync Gmail" button used to have separate copies of the same code. Both now call one function, `ingestGmailMessage`, in `src/services/gmailIngest.service.js`.

- **Internal addresses.** An address is internal if it is any of these:
  - the connected Gmail address (info@);
  - the email of any user in the workspace, active or not;
  - any address on `banyanworkspace.com`, the connected address's domain. This rule is skipped when the connected address is on a public domain (gmail.com, googlemail.com, outlook.com, hotmail.com, live.com, yahoo.com, icloud.com or me.com);
  - any address on a domain listed in `settings.internalEmailDomains`. This optional setting has no UI. It's empty unless set in the database.
- **Every address is read.** From, To, Cc and Reply-To are all parsed: comma or semicolon lists, `"Leung, Jojo" <jojo@…>`, and bare addresses.
- **Who the customer is.**
  - When the sender is external, the message is **inbound** and the customer is the sender, as before.
  - When the sender is internal (staff or info@), the message is **outbound**. The customer is the first external address in To, then Cc, then Reply-To.
  - When every address is internal, as in a staff forward to info@, the customer is the first external address in the body's forwarded header block. Both the Gmail block (`---------- Forwarded message ---------`) and the Outlook block (`From:` followed by `Sent:`) are recognised.
  - When there's still no external address, the message is stored with no contact. A contact is never created for an internal address.
- **Which conversation.**
  - A message whose Gmail thread already has a conversation goes on that conversation, which keeps its contact.
  - Otherwise the message joins the latest open email conversation with the same customer address, as long as that conversation had activity in the last 30 days and the subject matches once `Re:` / `Fwd:` / `Fw:` are removed. The extra Gmail thread id is saved on the conversation (`metadata.gmailThreadIds`), so later messages in that thread follow it. This is what joins Jojo's reply from her own mailbox to the ICL thread.
  - Otherwise a new conversation is created.
  - If a conversation with no contact yet (staff only so far) later gets a customer, it takes that customer.
- **Contacts.**
  - If the customer's email matches a contact, the message is linked to it.
  - If no contact matches and the message is inbound, one is created as before.
  - If no contact matches and the message is outbound, one is created with source `email` and the note "Contact created automatically from an email sent by the team".
- **Messages.**
  - Outbound messages are saved with `direction: "outbound"` and `status: "sent"`. The sender's name and address come from From.
  - Outbound messages never add to `unreadCount`.
  - Messages sent from info@ in Gmail are now stored. Before, they were skipped.
  - Cc and Reply-To are now saved in `metadata.cc` and `metadata.replyTo`.
- **No duplicates.** Emails sent from the CRM (`/google/gmail/send` and the automatic customer emails) already saved their Gmail id when sent. The sync skips any id it already has and checks again just before saving.
- **Tasks.** "Respond to new email enquiry" is created only for a new conversation that starts with an inbound email from an external address. It's never created for staff emails.

Unread counting is unchanged:

- The poller counts every new inbound message as unread.
- The Sync Gmail button counts an inbound message as unread only when Gmail has it as unread.

## One-time repair (production, 18 Dec)

The repair is migration `20261218-gmail-internal-repair`. It ran as a dry run first, then with `--apply`, and the counts were identical. It is recorded in the migrations ledger. It works from the database only and never reads from or writes to Gmail.

| | Count |
|---|---|
| Email conversations with an internal participant or a staff contact | 4 |
| Relinked to the customer | 2 (1 new contact created) |
| Left without a contact (staff-only, no external address) | 2 |
| Messages from internal addresses marked outbound | 3 |
| Open "Respond to new email enquiry" tasks cancelled | 3 |
| Contacts auto-created for internal addresses: deleted | 3 |
| Contacts auto-created for internal addresses: kept | 1 |

Each cancelled task has a note added to its description: "Cancelled automatically (18 Dec 2026): this task was created for an email from the team, not a customer enquiry."

**Kept contact:** `nancy@banyanworkspace.com` has an invoice linked to it, so it wasn't deleted. Please check whether that invoice belongs on a customer's record and move it by hand. The contact can be deleted after that.

**What deleting removed:** with each deleted contact, its automatic timeline entries and any open (unsent) suggested messages went too. The cancelled tasks are kept, with their contact link cleared.

**Before deleting,** the repair checked that nothing else uses the contact: deals, bookings, invoices, memberships, notes, other tasks, sent suggested messages, documents, applications, agreements, check-ins, day passes, credits, loyalty, event registrations, form submissions, the waitlist and calendar events.

**Checked afterwards:**

- No email conversation with a banyanworkspace.com participant is linked to a contact.
- Both ICL Partners conversations are linked to the ICL contact.

**Not touched:** `test.booking@banyanworkspace.com` is a staff-domain contact that wasn't created by the email sync.

**Limit:** Cc and Reply-To weren't stored before today. Old messages were judged on To and the body only. A staff email whose only customer address was in Cc was left without a contact. The Inbox "Link contact" button fixes those by hand.

## Tests (`tests/round-2026-12-18.test.js`)

Gmail is faked; nothing calls Gmail.

- A staff reply from her own mailbox with info@ in Cc goes on the customer's existing conversation, as outbound. No Jojo contact and no task are created.
- A staff forward to info@ (Gmail format) goes on the original sender's contact, which is created with the "sent by the team" note. There's no task.
- A customer email to info@ behaves as before: inbound, contact, task, unread.
- A message only between staff has no contact and no task. An inactive user's gmail.com address counts as internal.
- A message sent from info@ in Gmail is stored as outbound on the customer's thread.
- A CRM-sent message is stored once after both the poller and the Sync Gmail button have run.
- The repair: dry run equals the real run; it relinks, marks messages outbound, cancels tasks, deletes an unused staff contact and keeps one with a deal; re-running it changes nothing.
- Unit tests cover address parsing, forwarded blocks (Gmail and Outlook) and subject matching.

No frontend change is needed.
