import { and, eq, sql } from "drizzle-orm";
import { db } from "../db";
import {
  communities, communityGroups, communityHubs, communityHubMembers,
  communityMembers, memberProfiles, studioAccessSnapshots, users,
} from "@shared/schema";
import { parseStoreAccessSnapshot, type StoreCommunityReconciliationResponse } from "./studioAccessContract";
import {
  lockStudioMember, pendingStudioLeaves, refreshStudioCounts, studioLeaveBlocks,
  writeStudioGroup, writeStudioParent,
} from "./studioAccessState";
export type {
  StoreCommunityAccessPayload, StoreCommunityGroupAccessPayload, StoreCommunityReconciliationResponse,
} from "./studioAccessContract";

export type CommunitySyncResult = {
  success: boolean; syncedCount: number; authoritative?: boolean; error?: string;
  scopes?: { brandId: string; branchId: string }[];
};
const inFlight = new Map<number, Promise<CommunitySyncResult>>();

export async function getStudioLinkedIdentity(userId: number): Promise<string | null> {
  const [user] = await db.select({ befiterId: users.befiterId }).from(users).where(eq(users.id, userId));
  if (user?.befiterId && !/^(cm|cgm):/i.test(user.befiterId)) return user.befiterId;
  const [profile] = await db.select({ clientId: memberProfiles.clientId }).from(memberProfiles)
    .where(eq(memberProfiles.userId, userId));
  return profile?.clientId && !/^(cm|cgm):/i.test(profile.clientId) ? profile.clientId : null;
}

/** Coalesce recovery for one person; database locks serialize commits across instances. */
export function syncMemberCommunityAccess(userId: number, _options: { force?: boolean } = {}) {
  const existing = inFlight.get(userId);
  if (existing) return existing;
  const pending = (async (): Promise<CommunitySyncResult> => {
    try {
      const identity = await getStudioLinkedIdentity(userId);
      if (!identity) return { success: false, syncedCount: 0, error: "store_member_link_missing" };
      // A snapshot overlapping a newer event/leave must be discarded, then refetched.
      for (let attempt = 0; attempt < 2; attempt++) {
        const snapshot = await fetchStoreCommunitySnapshot(identity);
        try {
          const syncedCount = await applyStoreCommunitySnapshot(userId, snapshot);
          return {
            success: true, syncedCount, authoritative: parseStoreAccessSnapshot(snapshot).authoritative,
            scopes: snapshot.scopes,
          };
        } catch (error) {
          if (!(error instanceof Error) || error.message !== "store_access_snapshot_overlapped" || attempt === 1) throw error;
        }
      }
      throw new Error("store_access_snapshot_overlapped");
    } catch (error) {
      const reason = error instanceof Error && /^store_[a-z_]+$/.test(error.message)
        ? error.message : "store_access_recovery_failed";
      console.warn("[studio-access] recovery failed", { outcome: "failed", reason });
      return { success: false, syncedCount: 0, error: reason };
    }
  })().finally(() => inFlight.delete(userId));
  inFlight.set(userId, pending);
  return pending;
}

export async function syncMemberCommunityAccessByBefiterId(
  befiterId: string, explicitUserId?: number, options: { force?: boolean } = {},
) {
  const matches = await db.execute<{ id: number }>(sql`
    select distinct u.id from users u left join member_profiles p on p.user_id = u.id
    where u.befiter_id = ${befiterId} or p.client_id = ${befiterId}`);
  const ids = matches.rows.map((row) => row.id);
  if (ids.length !== 1 || (explicitUserId && ids[0] !== explicitUserId)) {
    return { success: false, syncedCount: 0, error: "store_member_link_unresolved" };
  }
  return syncMemberCommunityAccess(ids[0], options);
}

export async function fetchStoreCommunitySnapshot(identity: string): Promise<StoreCommunityReconciliationResponse> {
  const base = (process.env.BEFITER_STORE_URL || "").replace(/\/+$/, "");
  const socialKey = process.env.BEFITER_S2S_KEY || "";
  const storeKey = process.env.BEFITER_STORE_S2S_KEY || socialKey;
  if (!base || !storeKey) throw new Error("store_access_connection_unconfigured");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`${base}/api/s2s/community-access/member/${encodeURIComponent(identity)}`, {
      headers: { Authorization: `Bearer ${socialKey || storeKey}`, "x-befiter-secret": storeKey },
      signal: controller.signal,
    });
    // Neither an unknown identity nor any failed/invalid response grants permission to delete.
    if (!response.ok) throw new Error(response.status === 404
      ? "store_member_link_unresolved" : "store_access_recovery_http_error");
    const payload: unknown = await response.json();
    return parseStoreAccessSnapshot(payload).snapshot;
  } finally {
    clearTimeout(timeout);
  }
}

const date = (value?: string | null) => value ? new Date(value) : null;
const active = (status?: string) => status === "active";

/** An exact mirror only for the signed-in person and explicitly returned Store branch scopes. */
export async function applyStoreCommunitySnapshot(userId: number, value: unknown): Promise<number> {
  const { snapshot, authoritative } = parseStoreAccessSnapshot(value);
  const at = snapshot.snapshotStartedAt ? new Date(snapshot.snapshotStartedAt) : new Date();
  const scopeKeys = new Set((snapshot.scopes ?? []).map((scope) => `${scope.brandId}:${scope.branchId}`));
  const scoped = (hub: { brandId: string | null; branchId: string | null }) =>
    authoritative && scopeKeys.has(`${hub.brandId}:${hub.branchId}`);
  return db.transaction(async (tx) => {
    await lockStudioMember(tx, userId);
    const leaves = await pendingStudioLeaves(tx, userId);
    const currentHubs = await tx.select({ hub: communityHubs, member: communityHubMembers })
      .from(communityHubMembers).innerJoin(communityHubs, eq(communityHubMembers.communityHubId, communityHubs.id))
      .where(and(eq(communityHubMembers.userId, userId), eq(communityHubs.type, "studio"),
        sql`${communityHubs.externalCommunityId} is not null`));
    const currentGroups = await tx.select({ hub: communityHubs, group: communities, member: communityMembers })
      .from(communityMembers).innerJoin(communities, eq(communityMembers.communityId, communities.id))
      .innerJoin(communityHubs, eq(communities.parentCommunityId, communityHubs.id))
      .where(and(eq(communityMembers.userId, userId), eq(communityHubs.type, "studio"),
        sql`${communities.externalGroupId} is not null`));
    if (authoritative && (
      currentHubs.some(({ hub, member }) => scoped(hub) && member.accessChangedAt && member.accessChangedAt > at) ||
      currentGroups.some(({ hub, member }) => scoped(hub) && member.accessChangedAt && member.accessChangedAt > at) ||
      leaves.some((leave) => new Date(leave.leftAt) > at)
    )) throw new Error("store_access_snapshot_overlapped");

    const returnedHubIds = new Set<number>();
    const returnedGroupIds = new Set<number>();
    const touchedHubIds = new Set<number>();
    let count = 0;
    for (const item of [...snapshot.communities].sort((a, b) => a.externalCommunityId.localeCompare(b.externalCommunityId))) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"studio-metadata:" + item.externalCommunityId}))`);
      const [existingHub] = await tx.select().from(communityHubs)
        .where(eq(communityHubs.externalCommunityId, item.externalCommunityId));
      if (existingHub && existingHub.type !== "studio") throw new Error("store_access_metadata_conflict");
      const [hub] = await tx.insert(communityHubs).values({
        externalCommunityId: item.externalCommunityId, type: "studio",
        brandId: item.brandId, branchId: item.branchId, name: item.name,
        description: item.description ?? "", imageUrl: item.imageUrl, coverPhotoUrl: item.coverPhotoUrl,
        visibility: item.visibility ?? "private", joinPolicy: "store_managed",
        status: item.status ?? "active", updatedAt: at,
      }).onConflictDoUpdate({
        target: communityHubs.externalCommunityId,
        set: {
          name: item.name, description: item.description ?? existingHub?.description ?? "",
          brandId: item.brandId ?? existingHub?.brandId, branchId: item.branchId ?? existingHub?.branchId,
          imageUrl: item.imageUrl ?? existingHub?.imageUrl, coverPhotoUrl: item.coverPhotoUrl ?? existingHub?.coverPhotoUrl,
          status: item.status ?? existingHub?.status ?? "active", updatedAt: at,
        },
      }).returning();
      returnedHubIds.add(hub.id);
      touchedHubIds.add(hub.id);
      const [parent] = await tx.select().from(communityHubMembers).where(and(
        eq(communityHubMembers.communityHubId, hub.id), eq(communityHubMembers.userId, userId),
      ));
      const parentActive = active(item.access.status) && active(hub.status);
      const parentBlocked = studioLeaveBlocks(leaves, item.externalCommunityId) ||
        (!authoritative && parent?.accessSource === "self_left");
      if (!parentBlocked && (authoritative || (parentActive && !parent))) {
        await writeStudioParent(tx, hub.id, userId, parentActive, at, {
          role: item.access.role, startsAt: date(item.access.startsAt), endsAt: date(item.access.endsAt),
        });
        count++;
      }
      for (const group of item.groups) {
        const [existing] = await tx.select().from(communities)
          .where(eq(communities.externalGroupId, group.externalGroupId));
        if (existing?.parentCommunityId && existing.parentCommunityId !== hub.id) {
          throw new Error("store_access_group_parent_conflict");
        }
        const groupType = ["announcement", "announcements"].includes(group.groupType ?? "")
          ? "announcement" : group.groupType ?? existing?.groupType ?? "general";
        const metadata = {
          name: group.name, description: group.description ?? existing?.description ?? "",
          category: group.category ?? existing?.category ?? "fitness", parentCommunityId: hub.id,
          groupType, joinPolicy: "store_managed", status: group.status ?? "active",
          isActive: active(group.status ?? "active"),
          defaultForCommunity: group.defaultForCommunity ?? groupType === "announcement",
          sortOrder: group.sortOrder ?? existing?.sortOrder ?? 0,
        };
        const [saved] = existing
          ? await tx.update(communities).set(metadata).where(eq(communities.id, existing.id)).returning()
          : await tx.insert(communities).values({ ...metadata, externalGroupId: group.externalGroupId }).returning();
        await tx.insert(communityGroups).values({
          communityId: saved.id, hubId: hub.id, name: group.name, externalId: group.externalGroupId,
          kind: groupType === "announcement" ? "announcements" : "standard",
          postingPolicy: group.postingPolicy ?? (groupType === "announcement" ? "admins" : "members"),
        }).onConflictDoUpdate({
          target: communityGroups.externalId, set: {
            communityId: saved.id, hubId: hub.id, name: group.name,
            kind: groupType === "announcement" ? "announcements" : "standard",
            ...(group.postingPolicy ? { postingPolicy: group.postingPolicy } : {}),
          },
        });
        returnedGroupIds.add(saved.id);
        const [membership] = await tx.select().from(communityMembers).where(and(
          eq(communityMembers.communityId, saved.id), eq(communityMembers.userId, userId),
        ));
        const groupActive = parentActive && active(group.access.status) && saved.isActive;
        const blocked = parentBlocked || studioLeaveBlocks(leaves, item.externalCommunityId, group.externalGroupId) ||
          (!authoritative && membership?.accessSource === "self_left");
        if (!blocked && (authoritative || (groupActive && !membership))) {
          await writeStudioGroup(tx, saved.id, userId, groupActive, at, {
            startsAt: date(group.access.startsAt), endsAt: date(group.access.endsAt),
          });
        }
      }
    }
    if (authoritative) {
      // Empty scopes are intentionally not a global revoke.
      for (const { hub, member } of currentHubs) {
        if (scoped(hub) && !returnedHubIds.has(hub.id) &&
            !studioLeaveBlocks(leaves, hub.externalCommunityId!)) {
          touchedHubIds.add(hub.id);
          await writeStudioParent(tx, hub.id, userId, false, at);
        }
      }
      for (const { hub, group } of currentGroups) {
        if (scoped(hub) && !returnedGroupIds.has(group.id) &&
            !studioLeaveBlocks(leaves, hub.externalCommunityId!, group.externalGroupId!)) {
          touchedHubIds.add(hub.id);
          await writeStudioGroup(tx, group.id, userId, false, at);
        }
      }
      for (const scope of snapshot.scopes!) {
        const [previous] = await tx.select().from(studioAccessSnapshots).where(and(
          eq(studioAccessSnapshots.userId, userId), eq(studioAccessSnapshots.brandId, scope.brandId),
          eq(studioAccessSnapshots.branchId, scope.branchId),
        ));
        if (previous && previous.snapshotStartedAt > at) throw new Error("store_access_snapshot_overlapped");
        await tx.insert(studioAccessSnapshots).values({
          userId, ...scope, snapshotStartedAt: at, generatedAt: new Date(snapshot.generatedAt!),
        }).onConflictDoUpdate({
          target: [studioAccessSnapshots.userId, studioAccessSnapshots.brandId, studioAccessSnapshots.branchId],
          set: { snapshotStartedAt: at, generatedAt: new Date(snapshot.generatedAt!) },
        });
      }
    }
    for (const hubId of touchedHubIds) await refreshStudioCounts(tx, hubId);
    return count;
  });
}

export async function runCommunityAccessReconciliationJob() {
  const members = await db.select({ id: users.id }).from(users)
    .where(sql`${users.befiterId} is not null and ${users.befiterId} <> ''`).limit(100);
  let repairedCount = 0;
  for (const member of members) {
    const result = await syncMemberCommunityAccess(member.id);
    if (result.success) repairedCount += result.syncedCount;
  }
  return { checkedCount: members.length, repairedCount };
}
