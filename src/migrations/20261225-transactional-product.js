/*
 * Round 25 Dec, item 3: deals saved with productType "transactional" (the old New deal window offered the
 * pipeline as a product) become day_pass. metadata.productTypeWas keeps the old value so `down` can undo it.
 * The log lists the count and the deal numbers only.
 */
import { Deal } from "../models/Deal.js";

export const id = "20261225-transactional-product";

export async function up({ apply, log }) {
  const deals = await Deal.find({ productType: "transactional" }).select("_id dealNumber").sort({ dealNumber: 1 }).lean();
  const numbers = deals.map((d) => (d.dealNumber ? `#${d.dealNumber}` : `(no number) ${d._id}`));
  log(`transactional product: ${apply ? "set" : "would set"} ${deals.length} deal(s) to day_pass${numbers.length ? `: ${numbers.join(", ")}` : ""}`);
  if (apply && deals.length)
    await Deal.updateMany(
      { _id: { $in: deals.map((d) => d._id) }, productType: "transactional" },
      { $set: { productType: "day_pass", "metadata.productTypeWas": "transactional" } },
    );
}

export async function down({ apply, log }) {
  const filter = { productType: "day_pass", "metadata.productTypeWas": "transactional" };
  const count = await Deal.countDocuments(filter);
  if (apply) await Deal.updateMany(filter, { $set: { productType: "transactional" }, $unset: { "metadata.productTypeWas": "" } });
  log(`transactional product: ${apply ? "restored" : "would restore"} ${count} deal(s)`);
}
