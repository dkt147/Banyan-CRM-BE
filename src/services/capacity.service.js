import { env } from "../config/env.js";
import { Workspace } from "../models/Workspace.js";
import { AppError } from "../utils/AppError.js";

/*
 * Desk and office capacity (25 Dec, item 1). Stored in workspace.settings.capacity so staff can set it;
 * the dashboard falls back to DASHBOARD_DESK_CAPACITY / DASHBOARD_OFFICE_CAPACITY when it isn't set.
 */
const MAX = 10000;
const stored = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

/** { desks, offices } as stored (numbers or null). */
export function capacitySettings(settings) {
  const c = settings?.capacity || {};
  return { desks: stored(c.desks), offices: stored(c.offices) };
}

export async function getCapacity(workspaceId) {
  const ws = await Workspace.findById(workspaceId).select("settings.capacity").lean();
  return capacitySettings(ws?.settings);
}

/** The capacity the dashboard uses: the setting first, then env. 0 or unset -> null. */
export async function effectiveCapacity(workspaceId) {
  const s = await getCapacity(workspaceId);
  const pick = (setting, fallback) => (setting !== null ? setting : fallback > 0 ? fallback : null) || null;
  return { desks: pick(s.desks, env.DASHBOARD_DESK_CAPACITY), offices: pick(s.offices, env.DASHBOARD_OFFICE_CAPACITY) };
}

function parse(value, label) {
  if (value === null || value === "") return null;
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (!Number.isInteger(n) || n < 0 || n > MAX)
    throw new AppError(`${label} must be a whole number from 0 to ${MAX}.`, 400, "INVALID_CAPACITY");
  return n;
}

/** PATCH { desks, offices }: either may be left out; null clears it. -> { before, after } */
export async function updateCapacity(workspaceId, body = {}) {
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (!has("desks") && !has("offices")) throw new AppError("Send desks and/or offices.", 400, "INVALID_CAPACITY");
  const ws = await Workspace.findById(workspaceId).select("settings");
  if (!ws) throw new AppError("Workspace not found.", 404, "NOT_FOUND");
  const before = capacitySettings(ws.settings);
  const after = {
    desks: has("desks") ? parse(body.desks, "Desks") : before.desks,
    offices: has("offices") ? parse(body.offices, "Offices") : before.offices,
  };
  ws.settings = { ...(ws.settings || {}), capacity: after };
  ws.markModified("settings");
  await ws.save();
  return { before, after };
}
