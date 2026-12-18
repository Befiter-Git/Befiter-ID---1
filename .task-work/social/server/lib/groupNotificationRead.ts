import { and, eq, inArray, lte } from "drizzle-orm";
import { notifications } from "@shared/schema";

export function groupNotificationReadFilter(
  userId: number,
  groupId: number,
  readAt: Date,
  channel?: "chat" | "announcements",
) {
  const types = channel === "chat"
    ? ["group_message"]
    : channel === "announcements"
      ? ["group_announcement"]
      : ["group_message", "group_announcement"];
  return and(
    eq(notifications.userId, userId),
    eq(notifications.relatedId, groupId),
    inArray(notifications.type, types),
    eq(notifications.isRead, false),
    lte(notifications.createdAt, readAt),
  );
}
