/*
 * Background Gmail sync, every 5 minutes. Messages are stored by ingestGmailMessage (gmailIngest.service.js),
 * the same function the "Sync Gmail" button uses.
 */
import { Integration } from "../models/Integration.js";
import { getProviderAccessToken, providerJson } from "./providerApi.service.js";
import { ingestGmailMessage, internalMatcher } from "./gmailIngest.service.js";
import { Message } from "../models/Message.js";

let running = false;

export async function pollGmailInboxes() {
  if (running) return;
  running = true;
  try {
    const integrations = await Integration.find({ provider: "gmail", status: "connected" }).select("workspaceId accountName config").lean();
    for (const integration of integrations) {
      try {
        const workspaceId = integration.workspaceId;
        const token = await getProviderAccessToken(workspaceId, "gmail");
        const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
        const list = await providerJson("https://gmail.googleapis.com/gmail/v1/users/me/messages?q=newer_than:2d&maxResults=50", { headers }, "Gmail background sync");
        const isInternal = await internalMatcher(workspaceId, integration.config?.email || integration.accountName);
        for (const item of list.messages || []) {
          try {
            if (await Message.exists({ workspaceId, "metadata.gmailMessageId": item.id })) continue;
            const message = await providerJson(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(item.id)}?format=full`, { headers }, "Gmail message fetch");
            await ingestGmailMessage({ workspaceId, isInternal, unreadFromLabel: false }, message);
          } catch (error) {
            console.error("[gmail-poller] message failed:", error.message);
          }
        }
        await Integration.updateOne({ workspaceId, provider: "gmail" }, { $set: { lastSyncedAt: new Date() } });
      } catch (error) {
        console.error("[gmail-poller] workspace sync failed:", error.message);
      }
    }
  } catch (error) {
    console.error("[gmail-poller] failed:", error.message);
  } finally {
    running = false;
  }
}
