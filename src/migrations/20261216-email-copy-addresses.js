/*
 * Round 16 Dec: copy of customer emails goes to up to 3 addresses.
 * settings.emailCopy.address (one address) becomes settings.emailCopy.addresses: [address].
 * The code also reads the old field, so this only tidies the stored settings. Counts only in the log.
 */
import { Workspace } from "../models/Workspace.js";

export const id = "20261216-email-copy-addresses";

export async function up({ apply, log }) {
  const workspaces = await Workspace.find({ "settings.emailCopy.address": { $exists: true } }).select("_id settings.emailCopy").lean();
  let moved = 0;
  for (const ws of workspaces) {
    const s = ws.settings?.emailCopy || {};
    const addresses = Array.isArray(s.addresses) && s.addresses.length ? s.addresses : s.address ? [String(s.address).trim().toLowerCase()] : [];
    moved += 1;
    if (apply)
      await Workspace.updateOne(
        { _id: ws._id },
        { $set: { "settings.emailCopy.addresses": addresses }, $unset: { "settings.emailCopy.address": "" } },
      );
  }
  log(`email copy: ${apply ? "moved" : "would move"} the single address into a list in ${moved} workspace(s)`);
}

export async function down({ apply, log }) {
  const workspaces = await Workspace.find({ "settings.emailCopy.addresses.0": { $exists: true } }).select("_id settings.emailCopy").lean();
  for (const ws of workspaces)
    if (apply)
      await Workspace.updateOne(
        { _id: ws._id },
        { $set: { "settings.emailCopy.address": ws.settings.emailCopy.addresses[0] }, $unset: { "settings.emailCopy.addresses": "" } },
      );
  log(`email copy: ${apply ? "restored" : "would restore"} the single address (the first of the list) in ${workspaces.length} workspace(s)`);
}
