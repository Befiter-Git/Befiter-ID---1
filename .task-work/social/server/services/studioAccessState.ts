import { and, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { communities, communityHubs, communityHubMembers, communityMembers, webhookOutbox } from "@shared/schema";

export type AccessTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type PendingStudioLeave = {
  scope: "group" | "community"; externalId: string; externalCommunityId?: string;
  leftAt: string;
};

/** Shared by recovery, events and local leave writes, including across app instances. */
export async function lockStudioMember(tx: AccessTransaction, userId: number) {
  await tx.execute(sql`select pg_advisory_xact_lock(1398035780, ${userId})`);
}

export async function pendingStudioLeaves(tx: AccessTransaction, userId: number) {
  const rows = await tx.select({ payload: webhookOutbox.payload }).from(webhookOutbox).where(and(
    sql`${webhookOutbox.eventType} in ('social.studio.group.leave', 'social.studio.community.leave')`,
    sql`${webhookOutbox.payload}->>'userId' = ${String(userId)}`,
    sql`${webhookOutbox.status} not in ('delivered', 'superseded')`,
  ));
  return rows.map((row) => row.payload as PendingStudioLeave);
}

export function studioLeaveBlocks(
  leaves: PendingStudioLeave[], externalCommunityId: string, externalGroupId?: string,
) {
  return leaves.some((leave) =>
    (leave.scope === "community" && leave.externalId === externalCommunityId) ||
    (externalGroupId && leave.scope === "group" && leave.externalId === externalGroupId));
}

export async function writeStudioParent(
  tx: AccessTransaction, hubId: number, userId: number, active: boolean, at: Date,
  details: { role?: string; startsAt?: Date | null; endsAt?: Date | null; joinedAt?: Date | null } = {},
) {
  const [existing] = await tx.select().from(communityHubMembers).where(and(
    eq(communityHubMembers.communityHubId, hubId), eq(communityHubMembers.userId, userId),
  ));
  const values = {
    role: details.role ?? existing?.role ?? "member",
    status: active ? "active" : existing?.accessSource === "self_left" ? "left" : "revoked",
    accessSource: !active && existing?.accessSource === "self_left" ? "self_left" : "store_membership",
    accessStartsAt: details.startsAt ?? existing?.accessStartsAt ?? null,
    accessEndsAt: details.endsAt ?? existing?.accessEndsAt ?? null,
    grantedAt: existing?.grantedAt ?? details.joinedAt ?? at,
    revokedAt: active ? null : existing?.accessSource === "self_left" ? existing.revokedAt ?? at : at,
    updatedAt: at, accessChangedAt: at,
  };
  const [row] = await tx.insert(communityHubMembers).values({
    communityHubId: hubId, userId, ...values,
  }).onConflictDoUpdate({
    target: [communityHubMembers.communityHubId, communityHubMembers.userId], set: values,
  }).returning();
  return row;
}

export async function writeStudioGroup(
  tx: AccessTransaction, groupId: number, userId: number, active: boolean, at: Date,
  details: { role?: string; startsAt?: Date | null; endsAt?: Date | null; joinedAt?: Date | null } = {},
) {
  const [existing] = await tx.select().from(communityMembers).where(and(
    eq(communityMembers.communityId, groupId), eq(communityMembers.userId, userId),
  ));
  const values = {
    role: details.role ?? existing?.role ?? "member", status: active ? "active" : "left",
    accessSource: !active && existing?.accessSource === "self_left" ? "self_left" : "store_membership",
    accessStartsAt: details.startsAt ?? existing?.accessStartsAt ?? null,
    accessEndsAt: details.endsAt ?? existing?.accessEndsAt ?? null,
    joinedAt: existing?.joinedAt ?? details.joinedAt ?? at,
    revokedAt: active ? null : existing?.accessSource === "self_left" ? existing.revokedAt ?? at : at,
    accessChangedAt: at,
  };
  const [row] = await tx.insert(communityMembers).values({
    communityId: groupId, userId, ...values,
  }).onConflictDoUpdate({
    target: [communityMembers.communityId, communityMembers.userId], set: values,
  }).returning();
  return row;
}

export async function refreshStudioCounts(tx: AccessTransaction, hubId: number) {
  await tx.update(communityHubs).set({
    memberCount: sql`(select count(*)::int from community_hub_members where community_hub_id = ${hubId} and status = 'active')`,
  }).where(eq(communityHubs.id, hubId));
  await tx.update(communities).set({
    memberCount: sql`(select count(*)::int from community_members m where m.community_id = ${communities.id} and m.status = 'active')`,
  }).where(eq(communities.parentCommunityId, hubId));
}
