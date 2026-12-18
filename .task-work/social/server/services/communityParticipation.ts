import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import {
  communities, communityHubs, communityHubMembers, communityMembers,
  communityInvites, notifications,
} from "@shared/schema";
import { AuthorizationError } from "../lib/communityAuthorization";
import { storage } from "../storage";
import { enqueueStoreExit, kickStoreExitDelivery } from "./storeCommunityExit";
import { lockStudioMember } from "./studioAccessState";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function refreshCounts(tx: Transaction, hubId?: number | null, groupId?: number | null) {
  if (hubId) {
    await tx.update(communityHubs).set({
      memberCount: sql`(select count(*)::int from community_hub_members where community_hub_id = ${hubId} and status = 'active')`,
      updatedAt: new Date(),
    }).where(eq(communityHubs.id, hubId));
  }
  if (groupId) {
    await tx.update(communities).set({
      memberCount: sql`(select count(*)::int from community_members where community_id = ${groupId} and status = 'active')`,
    }).where(eq(communities.id, groupId));
  }
}

async function grantMemberships(tx: Transaction, userId: number, hubId: number | null, groupId: number | null, accessSource: string) {
  let membership;
  let groupMembership;
  if (hubId) {
    const [existing] = await tx.select().from(communityHubMembers)
      .where(and(eq(communityHubMembers.communityHubId, hubId), eq(communityHubMembers.userId, userId)));
    if (existing?.status === "banned") throw new AuthorizationError("Community access is blocked");
    [membership] = await tx.insert(communityHubMembers).values({
      communityHubId: hubId, userId, role: "member", status: "active", accessSource,
    }).onConflictDoUpdate({
      target: [communityHubMembers.communityHubId, communityHubMembers.userId],
      // Accepting an invitation must never demote an existing owner/admin.
      set: { status: "active", revokedAt: null, updatedAt: new Date() },
    }).returning();
  }
  if (groupId) {
    const [existing] = await tx.select().from(communityMembers)
      .where(and(eq(communityMembers.communityId, groupId), eq(communityMembers.userId, userId)));
    if (existing?.status === "banned") throw new AuthorizationError("Group access is blocked");
    [groupMembership] = await tx.insert(communityMembers).values({
      communityId: groupId, userId, role: "member", status: "active", accessSource,
    }).onConflictDoUpdate({
      target: [communityMembers.communityId, communityMembers.userId],
      set: { status: "active", accessSource, revokedAt: null },
    }).returning();
  }
  await refreshCounts(tx, hubId, groupId);
  return { membership, groupMembership };
}

/** Legacy group invitations and V2 invitations share one atomic acceptance path. */
export async function acceptSocialInvitation(inviteId: number, userId: number) {
  return db.transaction(async (tx) => {
    const [invite] = await tx.select().from(communityInvites)
      .where(eq(communityInvites.id, inviteId)).for("update");
    if (!invite) throw new AuthorizationError("Invitation not found", 404);
    if (invite.inviteeUserId !== userId) throw new AuthorizationError("Only the invitee can accept");
    if (!["pending", "accepted"].includes(invite.status)) {
      throw new AuthorizationError("Invitation is no longer available", 409);
    }
    const groupId = invite.groupId ?? invite.communityId;
    const [group] = groupId ? await tx.select().from(communities).where(eq(communities.id, groupId)).for("update") : [];
    if (groupId && (!group || !group.isActive || group.status !== "active")) {
      throw new AuthorizationError("Group is no longer available", 404);
    }
    const hubId = invite.communityHubId ?? group?.parentCommunityId ?? null;
    if (invite.communityHubId && group && group.parentCommunityId !== invite.communityHubId) {
      throw new AuthorizationError("Invitation group does not belong to this community", 400);
    }
    const [hub] = hubId ? await tx.select().from(communityHubs).where(eq(communityHubs.id, hubId)) : [];
    if (hubId && (!hub || hub.status !== "active")) throw new AuthorizationError("Community is no longer available", 404);
    if (hub?.type === "studio" || group?.externalGroupId || group?.joinPolicy === "store_managed") {
      throw new AuthorizationError("Studio group access must be approved by your Studio");
    }
    if (!hubId && !groupId) throw new AuthorizationError("Invalid invitation", 400);
    if (invite.status === "accepted") {
      // Replaying Accept after someone has left must not silently rejoin them.
      const [membership] = hubId ? await tx.select().from(communityHubMembers)
        .where(and(eq(communityHubMembers.communityHubId, hubId), eq(communityHubMembers.userId, userId))) : [];
      const [groupMembership] = groupId ? await tx.select().from(communityMembers)
        .where(and(eq(communityMembers.communityId, groupId), eq(communityMembers.userId, userId))) : [];
      return { success: true, membership, groupMembership, communityHubId: hubId, groupId };
    }
    if (invite.expiresAt && invite.expiresAt < new Date()) throw new AuthorizationError("Invitation has expired", 410);
    if (group?.maxMembers) {
      const [existing] = await tx.select().from(communityMembers)
        .where(and(eq(communityMembers.communityId, group.id), eq(communityMembers.userId, userId)));
      const [count] = await tx.select({ count: sql<number>`count(*)::int` }).from(communityMembers)
        .where(and(eq(communityMembers.communityId, group.id), eq(communityMembers.status, "active")));
      if (existing?.status !== "active" && count.count >= group.maxMembers) throw new AuthorizationError("This group is full", 409);
    }
    const result = await grantMemberships(tx, userId, hubId, groupId, "invitation");
    await tx.update(communityInvites).set({ status: "accepted", communityHubId: hubId, groupId })
      .where(eq(communityInvites.id, inviteId));
    await tx.delete(notifications).where(and(
      eq(notifications.userId, userId), eq(notifications.type, "community_invite"), eq(notifications.relatedId, inviteId),
    ));
    return { success: true, ...result, communityHubId: hubId, groupId };
  });
}

export async function reviewSocialCommunityRequest(hubId: number, userId: number, managerId: number, action: "approve" | "deny", groupId?: number) {
  return db.transaction(async (tx) => {
    // Lock the hub to serialize membership/count changes with request decisions.
    const [hub] = await tx.select().from(communityHubs).where(eq(communityHubs.id, hubId)).for("update");
    const [manager] = await tx.select().from(communityHubMembers)
      .where(and(eq(communityHubMembers.communityHubId, hubId), eq(communityHubMembers.userId, managerId)));
    if (!hub || hub.type === "studio" || hub.status !== "active" || manager?.status !== "active" || !["owner", "admin"].includes(manager.role)) {
      throw new AuthorizationError("Only social community owners and admins can review requests");
    }
    const [request] = await tx.select().from(communityHubMembers)
      .where(and(eq(communityHubMembers.communityHubId, hubId), eq(communityHubMembers.userId, userId))).for("update");
    if (!request || request.status !== "pending") throw new AuthorizationError("Request is no longer pending", 409);
    if (groupId !== undefined) {
      const [group] = await tx.select().from(communities).where(eq(communities.id, groupId)).for("update");
      if (!group || group.parentCommunityId !== hubId || group.externalGroupId || group.groupType === "announcement" || group.status !== "active" || !group.isActive) {
        throw new AuthorizationError("Select an active group in this community", 400);
      }
      const [existing] = await tx.select().from(communityMembers)
        .where(and(eq(communityMembers.communityId, groupId), eq(communityMembers.userId, userId)));
      const [count] = await tx.select({ count: sql<number>`count(*)::int` }).from(communityMembers)
        .where(and(eq(communityMembers.communityId, groupId), eq(communityMembers.status, "active")));
      if (group.maxMembers && existing?.status !== "active" && count.count >= group.maxMembers) {
        throw new AuthorizationError("This group is full", 409);
      }
    }
    if (action === "deny") {
      const [member] = await tx.update(communityHubMembers)
        .set({ status: "left", revokedAt: new Date(), updatedAt: new Date() })
        .where(eq(communityHubMembers.id, request.id)).returning();
      return { success: true, member };
    }
    const result = await grantMemberships(tx, userId, hubId, groupId ?? null, "public_join");
    return { success: true, member: result.membership, groupMembership: result.groupMembership };
  });
}

/** Leaving the parent removes child access as well; it never deletes chat history. */
export async function leaveSocialCommunity(hubId: number, userId: number) {
  return db.transaction(async (tx) => {
    const [hub] = await tx.select().from(communityHubs).where(eq(communityHubs.id, hubId)).for("update");
    const [member] = await tx.select().from(communityHubMembers)
      .where(and(eq(communityHubMembers.communityHubId, hubId), eq(communityHubMembers.userId, userId))).for("update");
    if (!hub || member?.status !== "active") throw new AuthorizationError("Not an active member", 404);
    if (hub.type === "studio" || member.accessSource === "store_membership") throw new AuthorizationError("Studio community access is managed by your Studio");
    if (hub.createdByUserId === userId || member.role === "owner") throw new AuthorizationError("Transfer ownership before leaving your community", 409);
    const groups = await tx.select({ id: communities.id }).from(communities).where(eq(communities.parentCommunityId, hubId));
    const [ownedGroup] = await tx.select({ id: communities.id }).from(communities)
      .where(and(eq(communities.parentCommunityId, hubId), eq(communities.ownerId, userId), eq(communities.status, "active")));
    if (ownedGroup) throw new AuthorizationError("Transfer your group ownership before leaving this community", 409);
    if (groups.length) {
      await tx.update(communityMembers).set({ status: "left", revokedAt: new Date() })
        .where(and(eq(communityMembers.userId, userId), inArray(communityMembers.communityId, groups.map((g) => g.id))));
      for (const group of groups) await refreshCounts(tx, null, group.id);
    }
    await tx.update(communityHubMembers).set({ status: "left", revokedAt: new Date(), updatedAt: new Date() })
      .where(eq(communityHubMembers.id, member.id));
    await refreshCounts(tx, hubId);
    return { success: true };
  });
}

/** Commit the Studio exit and its durable notification without changing paid access. */
export async function leaveStudioCommunityWithStore(hubId: number, userId: number) {
  const hub = await storage.getCommunityHubById(hubId);
  if (!hub) throw new AuthorizationError("Community not found", 404);
  const member = await storage.getCommunityHubMember(hubId, userId);
  if (!member || (member.status !== "active" &&
    !(member.status === "left" && member.accessSource === "self_left"))) {
    throw new AuthorizationError("Not an active member", 404);
  }
  if (hub.type !== "studio" && member.accessSource !== "store_membership") {
    throw new AuthorizationError("This exit action is only for Studio communities", 400);
  }

  let exitEventId: string | undefined;
  const localResult = await db.transaction(async (tx) => {
    await lockStudioMember(tx, userId);
    const [lockedHub] = await tx.select().from(communityHubs)
      .where(eq(communityHubs.id, hubId)).for("update");
    const [lockedMember] = await tx.select().from(communityHubMembers)
      .where(and(
        eq(communityHubMembers.communityHubId, hubId),
        eq(communityHubMembers.userId, userId),
      )).for("update");
    if (!lockedHub || !lockedMember) {
      throw new AuthorizationError("Community membership was not found", 404);
    }
    if (lockedMember.status === "left" && lockedMember.accessSource === "self_left") {
      if (lockedMember.revokedAt) {
        exitEventId = await enqueueStoreExit(tx, {
          scope: "community", externalId: lockedHub.externalCommunityId ?? "", localId: lockedHub.id,
          userId, leftAt: lockedMember.revokedAt.toISOString(),
        });
      }
      return { success: true, storeSync: "pending" };
    }
    if (lockedMember.status !== "active") {
      throw new AuthorizationError("Not an active member", 404);
    }

    const childGroups = await tx.select({ id: communities.id }).from(communities)
      .where(eq(communities.parentCommunityId, hubId));
    const now = new Date();
    if (childGroups.length) {
      const groupIds = childGroups.map((group) => group.id);
      await tx.update(communityMembers).set({
        status: "left",
        accessSource: "self_left",
        revokedAt: now,
        accessChangedAt: now,
      }).where(and(
        eq(communityMembers.userId, userId),
        inArray(communityMembers.communityId, groupIds),
      ));
      for (const group of childGroups) await refreshCounts(tx, null, group.id);
    }
    await tx.update(communityHubMembers).set({
      status: "left",
      accessSource: "self_left",
      revokedAt: now,
      updatedAt: now,
      accessChangedAt: now,
    }).where(eq(communityHubMembers.id, lockedMember.id));
    await refreshCounts(tx, hubId);
    exitEventId = await enqueueStoreExit(tx, {
      scope: "community", externalId: lockedHub.externalCommunityId ?? "", localId: lockedHub.id,
      userId, leftAt: now.toISOString(),
    });
    return { success: true, storeSync: "pending" };
  });

  kickStoreExitDelivery(exitEventId);
  return localResult;
}
