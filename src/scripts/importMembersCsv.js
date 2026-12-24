/*
 * Member import from a CSV on this machine (25 Dec, item 4), through the same service as the
 * Member Import screen (POST /imports/members), with the columns mapped the way the screen maps them.
 *
 *   node src/scripts/importMembersCsv.js <file.csv>             dry run (default): nothing is written
 *   node src/scripts/importMembersCsv.js <file.csv> --apply     writes, only if the dry run has no errors
 *   options: --workspace <slug>   (needed when there is more than one workspace)
 *            --user <email>       (the admin the import is recorded as; default: the first admin)
 *
 * Personal data: the file is read in place and never copied. The output has row numbers, statuses,
 * counts, first names and error messages only. Every outside call (Gmail, WhatsApp, Xero, ...) is
 * blocked for the whole run and counted, so the import cannot send or create anything outside the CRM.
 * The connection string is never printed.
 */
import fs from "node:fs";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { mapImportRows, parseCsv } from "../utils/csvImport.js";

const mask = (s) => String(s).replace(/mongodb(\+srv)?:\/\/[^\s"']+/gi, "mongodb://***");
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const file = args.find((a) => !a.startsWith("--") && a !== flag("--workspace") && a !== flag("--user"));
const apply = args.includes("--apply");

const blocked = [];
globalThis.fetch = async (input) => {
  const url = new URL(typeof input === "string" ? input : input.url || String(input));
  blocked.push(url.hostname);
  throw new Error(`outside calls are blocked during the import (${url.hostname})`);
};

async function main() {
  if (!file || !fs.existsSync(file)) throw new Error("Give the path of a CSV file that exists.");
  const { headers, rows } = parseCsv(fs.readFileSync(file, "utf8"));
  const { map, rows: mapped } = mapImportRows(headers, rows);
  const fieldsMatched = Object.keys(map).join(", ");
  const localProblems = mapped.filter((r) => r.problems.length);
  const toSend = mapped.filter((r) => !r.problems.length).map((r) => ({ row: r.row, ...r.data }));

  mongoose.set("strictQuery", true);
  mongoose.set("autoIndex", false);
  await mongoose.connect(env.MONGODB_URI, { autoIndex: false, autoCreate: false });
  const { Workspace } = await import("../models/Workspace.js");
  const { User } = await import("../models/User.js");
  const { AuditLog } = await import("../models/AuditLog.js");
  const { importMembers } = await import("../services/memberImport.service.js");

  const slug = flag("--workspace");
  const workspaces = await Workspace.find(slug ? { slug } : {}).select("_id name slug").lean();
  if (workspaces.length !== 1) throw new Error(slug ? `No workspace "${slug}".` : `There are ${workspaces.length} workspaces: pass --workspace <slug>.`);
  const ws = workspaces[0];
  const email = flag("--user");
  const user = await User.findOne({ workspaceId: ws._id, ...(email ? { email: email.toLowerCase() } : { role: "admin" }) }).sort({ createdAt: 1 }).lean();
  if (!user) throw new Error("No admin user found for the import.");

  const firstName = new Map(toSend.map((r) => [r.row, r.firstName || "(no first name)"]));
  const report = (label, data) => {
    const by = { create: 0, update: 0, skip: 0, error: 0 };
    for (const r of data.results) by[r.status] = (by[r.status] || 0) + 1;
    console.log(`\n${label}: ${toSend.length} rows sent, ${localProblems.length} held back by the screen's own checks`);
    console.log(`  create ${by.create} · update ${by.update} · skip ${by.skip} · error ${by.error}`);
    console.log(`  summary: ${JSON.stringify(data.summary)}`);
    for (const r of localProblems) console.log(`  row ${r.row} (${r.data.firstName || "no first name"}): not sent: ${r.problems.join(", ")}`);
    for (const r of data.results.filter((x) => x.status === "error")) console.log(`  row ${r.row} (${firstName.get(r.row)}): ERROR ${r.message}`);
    return by;
  };

  console.log(`[import] ${file.split(/[\\/]/).pop()}: ${rows.length} data rows; columns matched: ${fieldsMatched}`);
  console.log(`[import] workspace "${ws.name}", recorded as an admin user`);
  const dry = await importMembers(ws._id, user, { dryRun: true, rows: toSend });
  const dryBy = report("DRY RUN", dry);

  if (apply) {
    if (dryBy.error || localProblems.length) throw new Error("The dry run has errors: nothing was written. Fix them first.");
    const real = await importMembers(ws._id, user, { dryRun: false, rows: toSend });
    report("IMPORTED", real);
    await AuditLog.create({ workspaceId: ws._id, userId: user._id, action: "import.members", entityType: "import", after: { ...real.summary, source: "importMembersCsv script" } }).catch(() => {});
  }
  console.log(`\n[import] outside calls attempted (all blocked): ${blocked.length}${blocked.length ? ` (${[...new Set(blocked)].join(", ")})` : ""}`);
}

main()
  .catch((error) => { console.error("[import] failed:", mask(error.message)); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
