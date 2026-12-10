import { Notification } from "../models/Notification.js";
import { User } from "../models/User.js";

/** In-app notification for every active admin and sales user of the workspace. Never throws. */
export async function notifyTeam(workspaceId, { type, title, body, entityType, entityId }) {
  try {
    const users = await User.find({ workspaceId, isActive: true, role: { $in: ["admin", "manager", "operator"] } }).select("_id").lean();
    if (!users.length) return 0;
    await Notification.insertMany(
      users.map((u) => ({ workspaceId, userId: u._id, type, title: String(title).slice(0, 200), body, entityType, entityId, channel: "in_app" })),
      { ordered: false },
    );
    return users.length;
  } catch (error) {
    console.error("[notify] team notification failed:", error.message);
    return 0;
  }
}
