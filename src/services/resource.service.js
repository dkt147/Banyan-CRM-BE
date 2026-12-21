import { AppError } from "../utils/AppError.js";
import { escapeRegex } from "../utils/phone.js";

export function createResourceService(Model, config = {}) {
  const {
    searchable = [],
    populate = [],
    defaultSort = { createdAt: -1 },
    ownerField = null,
    createdByField = null,
    softDeleteField = null,
    validate = null, // optional (payload, existingDoc | null) => throws AppError
    afterChange = null, // optional async (workspaceId, { before, after, userId, action }) after a write
    baseFilter = null, // optional filter every list/get/update/delete adds (e.g. hide private documents)
    decorateList = null, // optional async (workspaceId, items) => items, for computed list fields
    searchClauses = null, // optional async (workspaceId, search) => extra $or clauses for ?search=
  } = config;
  function base(workspaceId) {
    return { workspaceId, ...(baseFilter || {}) };
  }
  async function list(workspaceId, query = {}) {
    const page = Math.max(Number(query.page) || 1, 1),
      limit = Math.min(Math.max(Number(query.limit) || 25, 1), 100);
    const filter = base(workspaceId);
    const search = String(query.search ?? "").trim().slice(0, 200);
    if (search && (searchable.length || searchClauses)) {
      // Escaped: "(" or "+" in a search is plain text, not a regex (21 Dec).
      const or = searchable.map((f) => ({
        [f]: { $regex: escapeRegex(search), $options: "i" },
      }));
      if (searchClauses) or.push(...(await searchClauses(workspaceId, search)));
      filter.$or = or.length ? or : [{ _id: null }];
    }
    const reserved = new Set(["page", "limit", "search", "sort", "order"]);
    for (const [k, v] of Object.entries(query)) {
      if (reserved.has(k) || v === "" || v == null) continue;
      if (config.filters?.includes(k)) filter[k] = v;
    }
    const sortField = config.sortFields?.includes(query.sort)
      ? query.sort
      : Object.keys(defaultSort)[0];
    const sort = { [sortField]: query.order === "asc" ? 1 : -1 };
    let q = Model.find(filter)
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit);
    for (const p of populate) q = q.populate(p);
    const [items, total] = await Promise.all([
      q.lean(),
      Model.countDocuments(filter),
    ]);
    return {
      items: decorateList ? await decorateList(workspaceId, items) : items,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    };
  }
  async function get(workspaceId, id) {
    let q = Model.findOne({ _id: id, ...base(workspaceId) });
    for (const p of populate) q = q.populate(p);
    const doc = await q;
    if (!doc) throw new AppError("Resource not found.", 404, "NOT_FOUND");
    return doc;
  }
  async function create(workspaceId, userId, payload) {
    if (validate) validate(payload || {}, null);
    const data = { ...payload, workspaceId };
    // Fields fixed by baseFilter can't be set through the generic routes.
    if (baseFilter) for (const k of Object.keys(baseFilter)) delete data[k];
    if (ownerField && !data[ownerField]) data[ownerField] = userId;
    if (createdByField) data[createdByField] = userId;
    const doc = await Model.create(data);
    if (afterChange) await afterChange(workspaceId, { before: null, after: doc.toObject(), userId, action: "create" });
    return doc;
  }
  async function update(workspaceId, id, userId, payload) {
    const forbidden = new Set(["_id", "workspaceId", "createdAt", "updatedAt"]);
    if (ownerField) forbidden.add(ownerField);
    for (const k of Object.keys(baseFilter || {})) forbidden.add(k);
    const patch = Object.fromEntries(
      Object.entries(payload).filter(([k]) => !forbidden.has(k)),
    );
    if (createdByField) delete patch[createdByField];
    let existing = null;
    if (validate || afterChange) {
      existing = await Model.findOne({ _id: id, ...base(workspaceId) }).lean();
      if (!existing) throw new AppError("Resource not found.", 404, "NOT_FOUND");
      if (validate) validate(patch, existing);
    }
    const doc = await Model.findOneAndUpdate(
      { _id: id, ...base(workspaceId) },
      patch,
      { new: true, runValidators: true },
    );
    if (!doc) throw new AppError("Resource not found.", 404, "NOT_FOUND");
    if (afterChange) await afterChange(workspaceId, { before: existing, after: doc.toObject(), userId, action: "update" });
    return doc;
  }
  async function remove(workspaceId, id, userId = null) {
    const doc = await Model.findOne({ _id: id, ...base(workspaceId) });
    if (!doc) throw new AppError("Resource not found.", 404, "NOT_FOUND");
    const before = afterChange ? doc.toObject() : null;
    if (softDeleteField) {
      doc[softDeleteField] = true;
      await doc.save();
      if (afterChange) await afterChange(workspaceId, { before, after: doc.toObject(), userId, action: "remove" });
      return doc;
    }
    await doc.deleteOne();
    if (afterChange) await afterChange(workspaceId, { before, after: null, userId, action: "remove" });
    return doc;
  }
  return { list, get, create, update, remove };
}
