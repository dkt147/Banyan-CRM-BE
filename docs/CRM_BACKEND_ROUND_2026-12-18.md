# Backend round 18 Dec: staff emails linked to the wrong contact

Pull first. Reply in `docs/CRM_BACKEND_REPLY_2026-12-18.md` with the commit hash.

## What the client saw

Jojo (jojo@banyanworkspace.com) replied to ICL Partners (assist@iclpartners.co) from her own mailbox and copied info@. In the CRM, the email appears in the Inbox and on **Jojo's own contact record**, not on the ICL Partners contact. The same thing happens when staff forward a customer thread to info@ ("Fwd: Event at Banyan Workspace on Wednesday, 13th January 2027").

## Cause (`src/services/gmailPoller.service.js`)

- Gmail is connected as info@. Each new message's contact is taken from the **From** header only (`participantEmail = from`).
- A staff member's email (From: jojo@…) is therefore treated as an inbound customer email. It finds or **auto-creates a contact for the staff member** (tag `email_lead`), links the conversation to it, and creates a "Respond to new email enquiry — Jojo Leung" task.
- To and Cc are never looked at. `email()` only reads the first address.
- Messages sent from info@ itself are skipped (`if (direction !== "inbound") continue;`), so replies sent from the info@ Gmail are missing from the conversation.

Check `syncGmailInbox` (the "Sync Gmail" button) and make the same fixes there if it shares this logic. Better still, make both use one function.

## Changes

1. **Internal addresses.** A message address is internal if it is:
   - the connected Gmail address;
   - the email of any User in the workspace (active or not);
   - on the connected address's domain (banyanworkspace.com). Skip the domain rule for public domains (gmail.com, outlook.com, hotmail.com, yahoo.com, icloud.com).

   Optionally add `workspace.settings.internalEmailDomains` (array) for extra domains.
2. **Parse every address** in From, To, Cc and Reply-To. Handle comma lists, quoted names that contain commas, and `<addr>` forms.
3. **Choose the customer (external party)** for each message:
   - If the sender is external, the customer is the sender (direction inbound). This is the same as today.
   - If the sender is internal (staff or info@), the direction is **outbound**. The customer is the first external address in To, then Cc, then Reply-To.
   - If every address is internal (a forward to colleagues), look in the plain-text body's forwarded header block (`---------- Forwarded message ---------` then a `From:` line, or Outlook's `From:` / `Sent:` block) and take the first external address there.
   - If there is still no external address, store the message on the conversation **without a contactId**. Never create a contact for an internal address.
4. **Find the conversation.**
   - If a conversation already exists for the Gmail `threadId`, add the message to it and keep its contact.
   - If not, look for the latest open email conversation whose `participantAddress` is the chosen customer address, but only if it has activity within the last 30 days and the subject matches after stripping `Re:` / `Fwd:` / `Fw:`. This joins Jojo's reply from her own mailbox to the ICL thread, which Gmail gives a different threadId.
   - Otherwise create a new conversation with `participantAddress` = the customer address and `contactId` = the customer's contact.
5. **Contacts.**
   - Find the customer's contact by email.
   - If none exists **and the message is inbound**, auto-create one as today.
   - For outbound messages to an unknown address, auto-create the contact too, with source `email` and the note "Contact created automatically from an email sent by the team".
6. **Messages.**
   - Store outbound messages with `direction: "outbound"`, `status: "sent"`, and senderName/senderAddress from the From header.
   - Don't increase `unreadCount` for outbound messages.
   - Keep the `gmailMessageId` de-duplication. A message sent from the CRM (`/google/gmail/send`) must not be stored twice when the poller sees it; store or match its Gmail id when it is sent.
7. **Tasks.** Create the "Respond to new email enquiry" task only for a new conversation that starts with an **inbound** message from an external address. Never create it for staff emails.
8. **One-time repair (run once, report counts in the reply):**
   - For every email conversation whose `participantAddress` (or linked contact's email) is internal:
     - re-run step 3 on its messages to find the external party;
     - set `participantAddress`, `participantName` and `contactId` (create the contact if needed);
     - mark messages sent by internal addresses as `direction: "outbound"`.
   - If no external party is found, clear the contactId.
   - Open "Respond to new email enquiry — <staff name>" tasks created for internal senders: set them to `cancelled` with a note.
   - **Contacts auto-created for internal addresses** (notes "Contact created automatically from an inbound email." and an internal email): delete them only if nothing else references them (deals, bookings, tasks other than the cancelled ones, invoices, memberships, notes). Otherwise leave them and list them in the reply.
   - Don't touch Gmail itself. Read only.
9. **Tests:**
   - Staff reply with info@ in Cc goes to the customer's contact, outbound.
   - Staff forward to info@ goes to the original sender's contact.
   - Customer email to info@ behaves as today.
   - A message only between staff has no contact and no task.
   - A message sent from info@ in Gmail is stored as outbound on the customer's thread.
   - A CRM-sent message is not stored twice.

## Frontend

No frontend change is needed. The Inbox "Link contact" button still works for fixing a thread by hand.
