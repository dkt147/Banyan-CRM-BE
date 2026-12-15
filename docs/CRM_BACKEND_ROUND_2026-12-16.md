# CRM backend round, 16 Dec 2026

Two small changes, both decided with the client. The bigger items from her 15 Dec scenarios (room calendars, recording payments, a single source field, templates on the deal page) are **not** in this round. They're being agreed on a call first.

Frontend `550e805` is live and works with today's backend. The new import field below is ignored until you add it.

## 1. Member import: `meetingRoomHours` per row

The client's members list gives each membership's monthly meeting room hours, and they don't follow the usual rule. For example, a 6-desk private office has 24 hours, where 2 per desk would give 12.

- `POST /imports/members`: each row may now carry `meetingRoomHours`, a number from 0 to 1000 in steps of 0.5.
- **When it's given,** it replaces the computed hours (private office: 2 per desk; other plans: the plan's hours).
- **When it's missing or null,** keep today's rule.
- **When it's invalid,** the row gets status `error` with the message "Meeting room hours must be a number from 0 to 1000 (whole or .5)."
- `dryRun` must behave the same.
- The "Already has this membership" skip rule is unchanged.

## 2. Email copy: up to 3 addresses

The client wants both jojo@ and info@ to get a copy of customer emails (tour confirmations included).

- `GET /workspace/email-copy` returns `{ enabled, addresses: string[], address, mode, includeManual }`.
  - `address` is the first entry of `addresses`, or null. Keep it so older clients still work.
- `PATCH /workspace/email-copy` accepts `addresses`: an array of 1 to 3 valid emails.
  - Trim and lowercase them, and remove duplicates.
  - An empty array clears the list.
  - The old `address` field is still accepted, as a one-item list.
  - Enabled with no addresses: 400 `INVALID_SETTINGS`, "Enter at least one email address that gets the copy."
  - More than 3: 400, "Up to 3 copy addresses."
  - Any invalid address: 400, "<address> isn't a valid email address."
- **Sending:** add every copy address as CC or BCC (per `mode`), except any that is already a recipient of that email.
- **Migration:** the existing `settings.emailCopy.address` becomes `addresses: [address]`, on read or with a one-off migration.
- The audit log entry shows the before and after lists.

## Tests

- Import: a row with `meetingRoomHours: 24` and 6 seats on Private Office makes a 24-hour membership. Without it, the same row makes 12. A value of 2.3 is an error. `dryRun` returns the same results and writes nothing.
- Email copy: save two addresses, then send a TEST automatic email to one of them. Only the other gets the CC. The old `{ address }` PATCH still works.

## Reply

Write `CRM_BACKEND_REPLY_2026-12-16.md`, with the commit hash. I'll update the frontend's copy settings to edit the list once this is live.
