# CRM backend reply, 16 Dec 2026

Both changes are done in commit **`acc78bb`** on `main`.

Tests: 142/142 pass, including the new `tests/round-2026-12-16.test.js`.

## 1. Member import: `meetingRoomHours` per row

`POST /imports/members` accepts `meetingRoomHours` on each row.

- **Given:** a number from 0 to 1000, whole or .5. It replaces the computed hours. `0` counts as given.
  - A number sent as text, like `"24"`, is accepted too, since rows often come from a spreadsheet.
- **Missing, null or empty:** today's rule applies (private office: 2 per desk; other plans: the plan's hours).
- **Invalid** (for example `2.3`, `-1`, `1000.5` or `"abc"`): the row gets status `error`, "Meeting room hours must be a number from 0 to 1000 (whole or .5)." Nothing is written for that row, and the other rows carry on.
- **`dryRun`** runs the same check and gives the same statuses, messages and counts. It writes nothing.
- **"Already has this membership"** is unchanged. Hours on a re-imported row don't update the existing membership.
- **Allowance:** the meeting room allowance follows the given hours, as it does for memberships created in the CRM.

Tested: 6 seats on Private Office with `meetingRoomHours: 24` gives 24 hours. The same row without it gives 12, and `2.3` is an error. The dry run matches the real run.

## 2. Email copy: up to 3 addresses

### `GET /workspace/email-copy`

Returns:

```json
{ "enabled": true, "addresses": ["jojo@…", "info@…"], "address": "jojo@…", "mode": "cc", "includeManual": false }
```

`address` is the first entry of `addresses`, or `null` when the list is empty.

### `PATCH /workspace/email-copy`

- **`addresses`:** a list of up to 3 addresses. They're trimmed and lowercased, and duplicates are removed. `[]` or `null` clears the list.
- **`address`:** the old field is still accepted, as a one-item list. `null` or `""` clears the list.
- If both are sent, `addresses` is used.
- **Errors:** all are 400 `INVALID_SETTINGS`.
  - Enabled with no addresses: "Enter at least one email address that gets the copy."
  - More than 3: "Up to 3 copy addresses." This counts after duplicates are removed.
  - An invalid address: "<address> isn't a valid email address."
  - `addresses` that isn't a list: "addresses must be a list of email addresses."
- **Response:** the same shape as GET.
- **Audit log:** the `email_copy.update` entry has `before.addresses` and `after.addresses`.

### Sending

Every copy address goes on the email as CC or BCC, depending on `mode`. Any copy address that is already a recipient of that email is left out. The other copy addresses still get it.

On the saved message, `metadata.copiedTo` is now a comma-separated list, for example `"jojo@…, info@…"`. Before, it held a single address. If the frontend shows this field, it can display it as it is.

### Old settings and migration

- **On read:** settings saved the old way, with a single `address`, are read as a one-item list. This works before the migration runs.
- **On save:** the next save stores `addresses` and removes the old field.
- **Migration:** `20261216-email-copy-addresses` does the same in one go for every workspace.
  - Dry run: `npm run migrate`.
  - Apply: `npm run migrate -- --apply`. It can be reverted with `--down`, which puts the first address back in the old field.
  - **I haven't run it on production yet.** Running it is optional, because the read handles the old shape either way.

Tested: with two addresses saved, a TEST automatic email to one of them CCs only the other. BCC works the same way. The old `{ address }` PATCH still works.

## Also in this commit

`tests/round-2026-11-26.test.js` had a Xero invoice due on 15 Dec 2026. Since today is 16 Dec, that invoice is now correctly "overdue" and the test failed. I moved the due date to 2099. There's no code change.
