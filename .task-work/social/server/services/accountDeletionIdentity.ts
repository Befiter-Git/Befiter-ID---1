import { and, eq, ne, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  accountDeletionTombstones,
  activeUserProfiles,
  identityReassociationAttempts,
  userSessions,
  users,
  type User,
} from "@shared/schema";
import { db } from "../db";
import { hashDeletedStoreIdentity } from "./accountDeletionPolicy";
import { identityContinuityHashes, requireExactSocialAssociation } from "./identityAssociation";
import type { BefiterIdentity, IdentityContactType } from "../befiter-id-service";

let tombstoneLookupWarningLogged = false;

export { hashDeletedStoreIdentity };

export type StoreIdentityDeletionState = "deleted" | "clear" | "unavailable";

const tombstoneReturnedUser = sql<number | null>`
  NULLIF(to_jsonb(${accountDeletionTombstones})->>'returned_social_user_id', '')::integer
`;
// This is a raw SQL expression, so Neon may return the timestamp as a string
// even though the database column is timestamptz. Do not assume a Date object.
const tombstoneReturnedAt = sql<unknown>`
  NULLIF(to_jsonb(${accountDeletionTombstones})->>'returned_at', '')::timestamptz
`;

function timestampMillis(value: unknown): number | null {
  const date = value instanceof Date
    ? value
    : typeof value === "string" || typeof value === "number"
      ? new Date(value)
      : null;
  if (!date) return null;
  const milliseconds = date.getTime();
  return Number.isFinite(milliseconds) ? milliseconds : null;
}

/** Always acquire this before a user-row lock when both are needed. */
export async function lockIdentityLifecycle(query: any, identityId: string): Promise<void> {
  await query.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`social-account:${identityId}`}, 0))`);
}

export async function isVerifiedIdentityReturnSchemaReady(): Promise<boolean> {
  try {
    const result = await db.execute(sql`
      SELECT
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'account_deletion_tombstones'
            AND column_name = 'returned_social_user_id'
        )
        AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'account_deletion_tombstones'
            AND column_name = 'returned_at'
        )
        AND to_regclass('public.identity_reassociation_attempts') IS NOT NULL AS ready
    `);
    const rows = (result as unknown as { rows?: Array<{ ready: boolean }> }).rows;
    return rows?.[0]?.ready === true;
  } catch {
    return false;
  }
}

export async function withIdentityLifecycleLock<T>(identityId: string, action: () => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await lockIdentityLifecycle(tx, identityId);
    return action();
  });
}

// Shared Studio/community messages remain shared content. Only identity-scoped
// personal caches and access grants are suppressed after Social deletion.
export function isDeletionProtectedWebhook(source: string, eventType: string): boolean {
  return source === "befiter-id" || (
    source === "befiter-store" &&
    (/^(membership|freeze|booking|attendance|checkin|checkout)\./.test(eventType) ||
      /^community\.(group_)?access\./.test(eventType))
  );
}

export async function checkStoreIdentityDeletion(
  value: string | null | undefined,
): Promise<StoreIdentityDeletionState> {
  if (!value?.trim()) return "clear";
  const identityHash = hashDeletedStoreIdentity(value);
  try {
    const [match] = await db
      .select({
        id: accountDeletionTombstones.id,
        returnedSocialUserId: tombstoneReturnedUser,
        returnedAt: tombstoneReturnedAt,
      })
      .from(accountDeletionTombstones)
      .where(eq(accountDeletionTombstones.storeIdentityHash, identityHash))
      .limit(1);
    if (!match) return "clear";
    if (match.returnedSocialUserId && match.returnedAt) {
      const [returnedUser] = await db.select({ id: users.id })
        .from(users)
        .where(sql`${users.id} = ${match.returnedSocialUserId}
          AND ${users.isActive} = true AND ${users.befiterId} = ${value.trim()}`)
        .limit(1);
      if (returnedUser) return "clear";
    }
    return "deleted";
  } catch (error) {
    // This also covers deployments where the tombstone schema is unavailable.
    // Callers must defer Store linking/sync rather than break ordinary sign-in.
    if (!tombstoneLookupWarningLogged) {
      tombstoneLookupWarningLogged = true;
      console.error(
        "[account-deletion] identity tombstone lookup unavailable; Store relinking is deferred:",
        error instanceof Error ? error.name : "UnknownError",
      );
    }
    return "unavailable";
  }
}

/** A retained tombstone only admits events newer than an explicitly verified return. */
export async function checkStoreIdentityEvent(
  value: string | null | undefined,
  occurredAt: Date,
): Promise<StoreIdentityDeletionState> {
  if (!value?.trim()) return "clear";
  const identityHash = hashDeletedStoreIdentity(value);
  try {
    const [tombstone] = await db.select({
      returnedSocialUserId: tombstoneReturnedUser,
      returnedAt: tombstoneReturnedAt,
    }).from(accountDeletionTombstones)
      .where(eq(accountDeletionTombstones.storeIdentityHash, identityHash))
      .limit(1);
    if (!tombstone) return "clear";
    const returnedAtMillis = timestampMillis(tombstone.returnedAt);
    const occurredAtMillis = timestampMillis(occurredAt);
    if (
      !tombstone.returnedSocialUserId ||
      returnedAtMillis === null ||
      occurredAtMillis === null ||
      occurredAtMillis <= returnedAtMillis
    ) return "deleted";

    const [returnedUser] = await db.select({ id: users.id })
      .from(users)
      .where(sql`${users.id} = ${tombstone.returnedSocialUserId}
        AND ${users.isActive} = true AND ${users.befiterId} = ${value.trim()}`)
      .limit(1);
    return returnedUser ? "clear" : "deleted";
  } catch (error) {
    if (!tombstoneLookupWarningLogged) {
      tombstoneLookupWarningLogged = true;
      console.error(
        "[account-deletion] identity event guard unavailable:",
        error instanceof Error ? error.name : "UnknownError",
      );
    }
    return "unavailable";
  }
}

/** Only the active Social account explicitly recorded by the verified-return transaction can sync. */
export async function canSocialUserUseIdentity(
  userId: number,
  identityId: string,
): Promise<boolean> {
  try {
    const [user] = await db.select({ id: users.id })
      .from(users)
      .where(sql`${users.id} = ${userId}
        AND ${users.isActive} = true AND ${users.befiterId} = ${identityId}`)
      .limit(1);
    return !!user && (await checkStoreIdentityDeletion(identityId)) === "clear";
  } catch {
    return false;
  }
}

export interface VerifiedIdentityReturnInput {
  identityId: string;
  identitySnapshot: BefiterIdentity;
  email: string | null;
  phone: string | null;
  firstName: string;
  lastName: string;
  username: string;
  password: string;
  verificationMethod: "email" | "phone";
  sessionToken: string;
  expiresAt: Date;
  deviceInfo: string;
  verificationContact: string;
  verificationContactType: IdentityContactType;
  authorizeReassociation: (
    oldUserId: number,
    newUserId: number,
    intent: { reference: string; idempotencyKey: string },
  ) => Promise<BefiterIdentity>;
}

/**
 * Persists the reassociation intent before contacting BeFiter.id. A remote
 * success is recorded durably before the local account/session transaction, so
 * a later OTP return can safely resume local completion without reversing the
 * central association.
 */
export async function createVerifiedIdentityReturn(
  input: VerifiedIdentityReturnInput,
): Promise<User> {
  const identityId = input.identityId.trim();
  if (!identityId) throw new Error("verified_return_invalid_identity");
  if (typeof input.authorizeReassociation !== "function") {
    throw new Error("verified_return_reassociation_required");
  }
  if (!(await isVerifiedIdentityReturnSchemaReady())) {
    throw new Error("verified_return_schema_unavailable");
  }
  if (input.identitySnapshot.id !== identityId) throw new Error("verified_return_invalid_identity");
  const snapshots = identityContinuityHashes(input.identitySnapshot);
  const identityHash = hashDeletedStoreIdentity(identityId);
  const contactHash = hashDeletedStoreIdentity(
    `verified-return-contact:v1:${input.verificationContactType}:${input.verificationContact.trim().toLowerCase()}`,
  );
  const leaseOwner = randomUUID();

  const attempt = await db.transaction(async (tx) => {
    await lockIdentityLifecycle(tx, identityId);
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + 2 * 60 * 1000);
    const [tombstone] = await tx.select({
      id: accountDeletionTombstones.id,
      userId: accountDeletionTombstones.userId,
      returnedSocialUserId: accountDeletionTombstones.returnedSocialUserId,
    }).from(accountDeletionTombstones)
      .where(eq(accountDeletionTombstones.storeIdentityHash, identityHash))
      .limit(1)
      .for("update");
    if (!tombstone) throw new Error("verified_return_tombstone_missing");
    if (tombstone.returnedSocialUserId) throw new Error("verified_return_already_completed");

    const [owner] = await tx.select({ id: users.id })
      .from(users)
      .where(eq(users.befiterId, identityId))
      .limit(1);
    if (owner) throw new Error("verified_return_identity_conflict");

    const [pending] = await tx.select().from(identityReassociationAttempts)
      .where(and(
        eq(identityReassociationAttempts.identityId, identityId),
        ne(identityReassociationAttempts.state, "completed"),
      ))
      .limit(1)
      .for("update");

    if (pending && (
      pending.oldUserId !== tombstone.userId ||
      pending.identitySnapshotHash !== snapshots.identity ||
      pending.storeLinksSnapshotHash !== snapshots.storeLinks
    )) {
      throw new Error("verified_return_pending_identity_changed");
    }
    if (pending?.leaseExpiresAt && pending.leaseExpiresAt.getTime() > now.getTime()) {
      throw new Error("verified_return_in_progress");
    }

    if (pending) {
      const rotateIntent = pending.state !== "remote_reassociated";
      const [claimed] = await tx.update(identityReassociationAttempts).set({
        contactType: input.verificationContactType,
        contactHash,
        verificationReference: rotateIntent ? randomUUID() : pending.verificationReference,
        idempotencyKey: rotateIntent ? randomUUID() : pending.idempotencyKey,
        leaseOwner,
        leaseExpiresAt,
        updatedAt: now,
        lastFailureCode: null,
      }).where(eq(identityReassociationAttempts.id, pending.id)).returning();
      return claimed;
    }

    requireExactSocialAssociation(input.identitySnapshot, tombstone.userId);
    const nextIdResult = await tx.execute(sql`
      SELECT nextval(pg_get_serial_sequence('users', 'id'))::integer AS id
    `);
    const newUserId = Number(
      (nextIdResult as unknown as { rows?: Array<{ id: number | string }> }).rows?.[0]?.id,
    );
    if (!Number.isSafeInteger(newUserId) || newUserId <= 0) {
      throw new Error("verified_return_user_id_unavailable");
    }
    const [created] = await tx.insert(identityReassociationAttempts).values({
      id: randomUUID(),
      identityId,
      oldUserId: tombstone.userId,
      newUserId,
      contactType: input.verificationContactType,
      contactHash,
      identitySnapshotHash: snapshots.identity,
      storeLinksSnapshotHash: snapshots.storeLinks,
      verificationReference: randomUUID(),
      idempotencyKey: randomUUID(),
      state: "prepared",
      leaseOwner,
      leaseExpiresAt,
      updatedAt: now,
    }).returning();
    return created;
  });

  try {
    if (attempt.state !== "remote_reassociated") {
      const claimed = await db.update(identityReassociationAttempts).set({
        state: "associating",
        updatedAt: new Date(),
      }).where(and(
        eq(identityReassociationAttempts.id, attempt.id),
        eq(identityReassociationAttempts.leaseOwner, leaseOwner),
      )).returning({ id: identityReassociationAttempts.id });
      if (!claimed.length) throw new Error("verified_return_attempt_lease_lost");
    }

    const reassociatedIdentity = await input.authorizeReassociation(
      attempt.oldUserId,
      attempt.newUserId,
      {
        reference: attempt.verificationReference,
        idempotencyKey: attempt.idempotencyKey,
      },
    );
    requireExactSocialAssociation(reassociatedIdentity, attempt.newUserId);
    const resultingHashes = identityContinuityHashes(reassociatedIdentity);
    if (reassociatedIdentity.id !== identityId ||
        resultingHashes.identity !== attempt.identitySnapshotHash ||
        resultingHashes.storeLinks !== attempt.storeLinksSnapshotHash) {
      throw new Error("verified_return_identity_changed");
    }

    if (attempt.state !== "remote_reassociated") {
      const marked = await db.update(identityReassociationAttempts).set({
        state: "remote_reassociated",
        remoteReassociatedAt: new Date(),
        updatedAt: new Date(),
      }).where(and(
        eq(identityReassociationAttempts.id, attempt.id),
        eq(identityReassociationAttempts.leaseOwner, leaseOwner),
      )).returning({ id: identityReassociationAttempts.id });
      if (!marked.length) throw new Error("verified_return_attempt_lease_lost");
    }

    return await db.transaction(async (tx) => {
      await lockIdentityLifecycle(tx, identityId);
      const [currentAttempt] = await tx.select().from(identityReassociationAttempts)
        .where(eq(identityReassociationAttempts.id, attempt.id))
        .limit(1)
        .for("update");
      if (!currentAttempt || currentAttempt.leaseOwner !== leaseOwner ||
          currentAttempt.state !== "remote_reassociated") {
        throw new Error("verified_return_attempt_lease_lost");
      }
      const [tombstone] = await tx.select({
        id: accountDeletionTombstones.id,
        returnedSocialUserId: accountDeletionTombstones.returnedSocialUserId,
      }).from(accountDeletionTombstones)
        .where(eq(accountDeletionTombstones.storeIdentityHash, identityHash))
        .limit(1)
        .for("update");
      if (!tombstone) throw new Error("verified_return_tombstone_missing");
      if (tombstone.returnedSocialUserId) throw new Error("verified_return_already_completed");
      const [owner] = await tx.select({ id: users.id }).from(users)
        .where(eq(users.befiterId, identityId)).limit(1);
      if (owner) throw new Error("verified_return_identity_conflict");

      const [user] = await tx.insert(users).values({
        id: attempt.newUserId,
        email: input.email,
        phone: input.phone,
        firstName: input.firstName,
        lastName: input.lastName,
        username: input.username,
        password: input.password,
        userType: "active-user",
        hasPassword: false,
        isActive: true,
        befiterId: identityId,
        befiterTag: "member",
        deletionVerificationMethod: input.verificationMethod,
        termsAgreedVersion: null,
      }).returning();

      await tx.insert(activeUserProfiles).values({
        userId: user.id,
        phone: input.phone,
      });
      await tx.insert(userSessions).values({
        userId: user.id,
        sessionToken: input.sessionToken,
        expiresAt: input.expiresAt,
        deviceInfo: input.deviceInfo,
      });
      await tx.update(accountDeletionTombstones).set({
        returnedSocialUserId: user.id,
        returnedAt: new Date(),
      }).where(eq(accountDeletionTombstones.id, tombstone.id));
      await tx.update(identityReassociationAttempts).set({
        state: "completed",
        leaseOwner: null,
        leaseExpiresAt: null,
        completedAt: new Date(),
        updatedAt: new Date(),
      }).where(eq(identityReassociationAttempts.id, attempt.id));

      return user;
    });
  } catch (error) {
    try {
      await db.update(identityReassociationAttempts).set({
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: new Date(),
        lastFailureCode: "return_attempt_incomplete",
      }).where(and(
        eq(identityReassociationAttempts.id, attempt.id),
        eq(identityReassociationAttempts.leaseOwner, leaseOwner),
        ne(identityReassociationAttempts.state, "completed"),
      ));
    } catch (releaseError) {
      console.error("[account-deletion] returning-user attempt release failed:",
        releaseError instanceof Error ? releaseError.name : "UnknownError");
    }
    throw error;
  }
}

export async function isDeletedStoreIdentity(value: string | null | undefined): Promise<boolean> {
  return (await checkStoreIdentityDeletion(value)) !== "clear";
}

/**
 * Serializes identity links with account deletion's user-row lock. A delayed
 * response must never restore a deleted account's link or overwrite another
 * identity. The database unique index arbitrates concurrent links.
 */
export async function persistBefiterIdentityLink(userId: number, identityId: string): Promise<boolean> {
  if (!identityId.trim()) return false;
  try {
    return await db.transaction(async (tx) => {
      await lockIdentityLifecycle(tx, identityId);
      const [user] = await tx.select({
        isActive: users.isActive,
        befiterId: users.befiterId,
      }).from(users).where(eq(users.id, userId)).limit(1).for("update");
      if (!user?.isActive || (user.befiterId && user.befiterId !== identityId)) return false;
      const [deleted] = await tx.select({ id: accountDeletionTombstones.id })
        .from(accountDeletionTombstones)
        .where(eq(accountDeletionTombstones.storeIdentityHash, hashDeletedStoreIdentity(identityId)))
        .limit(1);
      if (deleted) return false;
      await tx.update(users).set({ befiterId: identityId, befiterTag: "member" })
        .where(eq(users.id, userId));
      return true;
    });
  } catch (error: any) {
    // Includes a conflicting identity owner or an unavailable safety table.
    // Do not fall back to an unchecked link.
    console.warn("[account-deletion] identity link deferred:", error?.code === "23505" ? "identity_conflict" : "safety_check_failed");
    return false;
  }
}
