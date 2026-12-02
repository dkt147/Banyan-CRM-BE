/*
 * Person meeting room credits (3 Dec): adds the CreditLedger index for person holders
 * { workspaceId, holderType, contactId, month }. Additive only: existing rows are not changed
 * (rows without holderType are company rows), and no index is dropped.
 */
import { CreditLedger } from "../models/CreditLedger.js";

export const id = "20261203-person-credits";

export async function up({ apply, log }) {
  const total = await CreditLedger.countDocuments({});
  const person = await CreditLedger.countDocuments({ holderType: "contact" });
  log(`creditledgers: ${total} row(s), ${person} person row(s); existing rows stay company rows (no data change)`);
  if (apply) await CreditLedger.createIndexes();
  log(`${apply ? "created" : "would create"} index { workspaceId, holderType, contactId, month } on creditledgers`);
}

export async function down({ apply, log }) {
  log(`${apply ? "kept" : "would keep"} creditledgers indexes (dropping them is not needed to revert)`);
}
