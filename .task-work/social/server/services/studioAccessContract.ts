import { z } from "zod";

export const studioAccessEventTypes = [
  "community.access.granted", "community.access.revoked",
  "community.group_access.granted", "community.group_access.revoked",
  "group.access.granted", "group.access.revoked",
] as const;

export function isStudioAccessEvent(eventType: string) {
  return (studioAccessEventTypes as readonly string[]).includes(eventType);
}

const id = z.string().trim().min(1).max(300);
const isoDate = z.string().datetime({ offset: true });
const access = z.object({
  status: id,
  source: z.string().optional(),
  role: z.string().optional(),
  startsAt: isoDate.nullish(),
  endsAt: isoDate.nullish(),
}).passthrough();

export const storeGroupSnapshotSchema = z.object({
  externalGroupId: id, name: id,
  description: z.string().optional(), category: z.string().optional(),
  groupType: z.string().optional(), postingPolicy: z.string().optional(),
  joinPolicy: z.string().optional(), status: z.string().optional(),
  sortOrder: z.number().int().optional(), defaultForCommunity: z.boolean().optional(),
  access,
}).passthrough();

export const storeCommunitySnapshotSchema = z.object({
  externalCommunityId: id, name: id,
  type: z.string().optional(), brandId: id.optional(), branchId: id.optional(),
  description: z.string().optional(), imageUrl: z.string().nullish(),
  coverPhotoUrl: z.string().nullish(), visibility: z.string().optional(),
  joinPolicy: z.string().optional(), status: z.string().optional(),
  access, groups: z.array(storeGroupSnapshotSchema),
}).passthrough();

const snapshotSchema = z.object({
  contractVersion: z.number().int().optional(),
  authoritative: z.boolean().optional(), complete: z.boolean().optional(),
  snapshotStartedAt: isoDate.optional(), generatedAt: isoDate.optional(),
  scopes: z.array(z.object({ brandId: id, branchId: id })).optional(),
  communities: z.array(storeCommunitySnapshotSchema),
}).passthrough();

export type StoreCommunityGroupAccessPayload = z.infer<typeof storeGroupSnapshotSchema>;
export type StoreCommunityAccessPayload = z.infer<typeof storeCommunitySnapshotSchema>;
export type StoreCommunityReconciliationResponse = z.infer<typeof snapshotSchema>;

export function parseStoreAccessSnapshot(value: unknown) {
  const snapshot = snapshotSchema.parse(value);
  const authoritative = snapshot.contractVersion === 2 &&
    snapshot.authoritative === true && snapshot.complete === true &&
    Boolean(snapshot.snapshotStartedAt && snapshot.generatedAt && snapshot.scopes);
  if (snapshot.contractVersion === 2 && !authoritative) {
    throw new Error("store_access_snapshot_incomplete");
  }
  if (authoritative) {
    if (new Date(snapshot.generatedAt!).getTime() < new Date(snapshot.snapshotStartedAt!).getTime()) {
      throw new Error("store_access_snapshot_invalid_time");
    }
    const scopes = new Set(snapshot.scopes!.map((scope) => `${scope.brandId}:${scope.branchId}`));
    const communityIds = new Set<string>();
    const groupIds = new Set<string>();
    for (const community of snapshot.communities) {
      if (!community.brandId || !community.branchId ||
          !scopes.has(`${community.brandId}:${community.branchId}`) ||
          (community.type && community.type !== "studio") ||
          communityIds.has(community.externalCommunityId)) {
        throw new Error("store_access_snapshot_scope_mismatch");
      }
      communityIds.add(community.externalCommunityId);
      for (const group of community.groups) {
        if (groupIds.has(group.externalGroupId)) throw new Error("store_access_snapshot_duplicate_group");
        groupIds.add(group.externalGroupId);
      }
    }
  }
  return { snapshot, authoritative };
}

export type AccessRow = {
  status: string;
  accessChangedAt?: Date | null;
  revokedAt?: Date | null;
};

/** Equal conflicting or legacy active state needs recovery, not an event-ID tie break. */
export function decideStudioAccessChange(row: AccessRow | undefined, active: boolean, at: Date) {
  if (!row) return "apply" as const;
  const watermark = row.accessChangedAt ?? (row.status !== "active" ? row.revokedAt : null);
  if (!watermark) return "reconcile" as const;
  if (watermark.getTime() > at.getTime()) return "stale" as const;
  if (watermark.getTime() === at.getTime()) {
    return (row.status === "active") === active ? "same" as const : "reconcile" as const;
  }
  return "apply" as const;
}
