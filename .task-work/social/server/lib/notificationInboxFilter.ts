import { and, eq, gte, or, sql } from "drizzle-orm";
import { notifications } from "@shared/schema";

export function notificationInboxFilter(userId: number, readCutoff: Date) {
  return and(
    eq(notifications.userId, userId),
    or(
      eq(notifications.isRead, false),
      gte(
        sql<Date>`COALESCE(${notifications.readAt}, ${notifications.createdAt})`,
        readCutoff,
      ),
    ),
  );
}
