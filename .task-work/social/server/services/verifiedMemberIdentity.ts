import type { ActiveUserProfile, User } from "@shared/schema";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import {
  users,
  verifiedIdentitySyncJobs,
  type VerifiedIdentitySyncJob,
} from "@shared/schema";
import {
  checkStoreIdentityDeletion,
  persistBefiterIdentityLink,
} from "./accountDeletionIdentity";
import {
  attestOnboardingPhone,
  getBefiterProfile,
  lookupBefiterIDForProvisioning,
  normalizePhoneE164,
  toCm,
  toKg,
  upsertBefiterIdentity,
  type BefiterIdentity,
} from "../befiter-id-service";
import {
  identityContinuityHashes,
  requireExactSocialAssociation,
} from "./identityAssociation";
import { isDevelopmentDummyOtpContact } from "../dev/dummyOtpDelivery";

export class VerifiedMemberIdentitySyncError extends Error {
  constructor(public readonly reason: "conflict" | "unavailable") {
    super(reason);
    this.name = "VerifiedMemberIdentitySyncError";
  }
}

export interface VerifiedIdentitySyncJobRuntime {
  loadUser(userId: number): Promise<User | undefined>;
  loadProfile(userId: number): Promise<ActiveUserProfile | undefined>;
  sync(user: User, profile: ActiveUserProfile): Promise<string>;
  persist(userId: number, identityId: string): Promise<boolean>;
  complete(userId: number, leaseOwner: string | null): Promise<void>;
  retry(userId: number, leaseOwner: string | null, retryCount: number, reason: string): Promise<void>;
  block(userId: number, leaseOwner: string | null, reason: string): Promise<void>;
  discard(userId: number, leaseOwner: string | null): Promise<void>;
  checkIdentityDeletion?(identityId: string): Promise<"clear" | "deleted" | "unavailable">;
  findIdentityOwner?(identityId: string): Promise<number | null>;
}

type VerifiedIdentitySyncJobInput =
  Pick<VerifiedIdentitySyncJob, "userId" | "retryCount" | "leaseOwner"> &
  Partial<Pick<VerifiedIdentitySyncJob, "userUpdatedAtSnapshot" | "profileUpdatedAtSnapshot">>;

function timestampMatches(snapshot: Date | null | undefined, current: Date | null | undefined): boolean {
  if (!snapshot) return true;
  if (!current) return false;
  return new Date(snapshot).getTime() === new Date(current).getTime();
}

function identityPhone(identity: BefiterIdentity): string | null {
  return normalizePhoneE164(identity.currentPhone ?? identity.phone ?? "");
}

function publicIdSnapshot(identity: BefiterIdentity): unknown {
  const record = identity as BefiterIdentity & Record<string, unknown>;
  return record.publicId ?? record.publicBefiterId ?? record.befiterId ?? null;
}

/**
 * Sync only a phone already proven by Social or Store OTP. The central phone
 * is never changed here: existing identities must already contain that exact
 * E.164 number. Re-running this with the same Social appUserId is idempotent.
 */
async function syncVerifiedMemberIdentityOnce(
  user: Pick<User, "id" | "firstName" | "lastName" | "email" | "phone" | "befiterId" | "deletionVerificationMethod">,
  profile: ActiveUserProfile,
  expectedIdentityId?: string | null,
): Promise<string> {
  const phone = normalizePhoneE164(profile.phone || "");
  if (!phone || normalizePhoneE164(user.phone || "") !== phone) {
    throw new VerifiedMemberIdentitySyncError("conflict");
  }
  if (isDevelopmentDummyOtpContact("phone", phone)) {
    throw new VerifiedMemberIdentitySyncError("conflict");
  }
  if (user.befiterId && expectedIdentityId && user.befiterId !== expectedIdentityId) {
    throw new VerifiedMemberIdentitySyncError("conflict");
  }

  const [phoneLookup, emailLookup] = await Promise.all([
    lookupBefiterIDForProvisioning("", phone),
    user.email
      ? lookupBefiterIDForProvisioning(String(user.email).trim().toLowerCase())
      : Promise.resolve({ status: "not_found" as const }),
  ]);
  if ([phoneLookup, emailLookup].some((result) => result.status === "unavailable")) {
    throw new VerifiedMemberIdentitySyncError("unavailable");
  }
  if ([phoneLookup, emailLookup].some((result) => result.status === "conflict")) {
    throw new VerifiedMemberIdentitySyncError("conflict");
  }

  const phoneIdentity = phoneLookup.status === "found" ? phoneLookup.identity : null;
  const emailIdentity = emailLookup.status === "found" ? emailLookup.identity : null;
  if (phoneIdentity && emailIdentity && phoneIdentity.id !== emailIdentity.id) {
    throw new VerifiedMemberIdentitySyncError("conflict");
  }
  let existingIdentity: BefiterIdentity | null = phoneIdentity || emailIdentity;
  if (phoneIdentity) {
    if (phoneLookup.status !== "found" || phoneLookup.matched_by !== "phone" ||
        identityPhone(phoneIdentity) !== phone) {
      throw new VerifiedMemberIdentitySyncError("conflict");
    }
  } else if (emailIdentity && identityPhone(emailIdentity) !== phone) {
    // Email is only a conflict check; the OTP-proven phone must already be
    // the central identity's current number before we can link or attest it.
    throw new VerifiedMemberIdentitySyncError("conflict");
  }

  const knownIdentityId = expectedIdentityId || user.befiterId || existingIdentity?.id || null;
  if (knownIdentityId) {
    if (existingIdentity && existingIdentity.id !== knownIdentityId) {
      throw new VerifiedMemberIdentitySyncError("conflict");
    }
    if (!existingIdentity) {
      try {
        existingIdentity = await getBefiterProfile(knownIdentityId);
      } catch {
        throw new VerifiedMemberIdentitySyncError("conflict");
      }
      if (!existingIdentity || existingIdentity.id !== knownIdentityId) {
        throw new VerifiedMemberIdentitySyncError("unavailable");
      }
    }
    if (identityPhone(existingIdentity) !== phone) {
      throw new VerifiedMemberIdentitySyncError("conflict");
    }
    const socialLinks = (existingIdentity.appLinks || [])
      .filter((link) => link.appName === "befiter_com");
    if (socialLinks.length > 1 ||
        socialLinks.some((link) => String(link.appUserId) !== String(user.id))) {
      throw new VerifiedMemberIdentitySyncError("conflict");
    }
  }

  const hasExactSocialLink = existingIdentity?.appLinks?.some(
    (link) => link.appName === "befiter_com" && String(link.appUserId) === String(user.id),
  ) ?? false;
  const isNewSocialAssociation = Boolean(
    existingIdentity &&
    !hasExactSocialLink &&
    user.befiterId !== existingIdentity.id &&
    expectedIdentityId !== existingIdentity.id,
  );
  if (isNewSocialAssociation && existingIdentity?.appLinks?.some((link) => link.appName === "befiter_store")) {
    // Signup normally checks this before creating the local account. Repeat
    // the guard here because a deferred retry may run after an ID outage and
    // must not bypass Store's required setup flow.
    throw new VerifiedMemberIdentitySyncError("conflict");
  }
  if (isNewSocialAssociation && existingIdentity) {
    const deletionState = await checkStoreIdentityDeletion(existingIdentity.id);
    if (deletionState === "deleted") {
      throw new VerifiedMemberIdentitySyncError("conflict");
    }
    if (deletionState === "unavailable") {
      throw new VerifiedMemberIdentitySyncError("unavailable");
    }
  }

  const storeLinksBefore = existingIdentity
    ? identityContinuityHashes(existingIdentity).storeLinks
    : null;
  const publicIdBefore = existingIdentity ? publicIdSnapshot(existingIdentity) : null;
  const normalizedEmail = user.email?.trim().toLowerCase() || undefined;
  const existingEmail = existingIdentity?.email?.trim().toLowerCase() || undefined;
  // Sync optional email as an unverified contact for new or email-less
  // identities without overwriting an existing central email.
  const emailForUpsert = !existingEmail ? normalizedEmail : undefined;

  let identityId: string | null;
  try {
    identityId = await upsertBefiterIdentity(user.id, {
      fullName: `${user.firstName || ""} ${user.lastName || ""}`.trim() || "Member",
      phone,
      email: emailForUpsert,
      gender: profile.gender || undefined,
      profilePhoto: profile.profilePhoto && !profile.profilePhoto.startsWith("data:")
        ? profile.profilePhoto
        : undefined,
      height: toCm(profile.height, "cm") ?? undefined,
      weight: toKg(profile.weight, "kg") ?? undefined,
      fitnessGoals: profile.fitnessGoals?.length ? profile.fitnessGoals : undefined,
      city: profile.city || undefined,
      state: profile.state || undefined,
      country: profile.country || undefined,
      pincode: profile.pincode || undefined,
      locality: profile.locality || undefined,
      landmark: profile.landmark || undefined,
      bloodGroup: profile.bloodGroup || undefined,
      occupation: profile.occupation || undefined,
      maritalStatus: profile.maritalStatus || undefined,
      anniversary: profile.anniversary || undefined,
      languagePreference: profile.languagePreference || undefined,
      emergencyContactName: profile.emergencyContactName || undefined,
      emergencyContactPhone: profile.emergencyContactPhone || undefined,
      emergencyContactRelationship: profile.emergencyContactRelationship || undefined,
      medicalHistory: profile.medicalHistory || undefined,
      injuries: profile.injuries || undefined,
      healthConditions: profile.healthConditions || undefined,
    }, {
      verifiedIdentityId: knownIdentityId || undefined,
      verifiedPhone: phone,
    });
  } catch (error) {
    throw new VerifiedMemberIdentitySyncError(
      (error as any)?.status === 409 ? "conflict" : "unavailable",
    );
  }
  if (!identityId) throw new VerifiedMemberIdentitySyncError("unavailable");
  if (knownIdentityId && identityId !== knownIdentityId) {
    throw new VerifiedMemberIdentitySyncError("conflict");
  }

  let afterUpsert: BefiterIdentity | null;
  try {
    afterUpsert = await getBefiterProfile(identityId);
  } catch {
    throw new VerifiedMemberIdentitySyncError("unavailable");
  }
  if (!afterUpsert || afterUpsert.id !== identityId) {
    throw new VerifiedMemberIdentitySyncError("unavailable");
  }
  if (identityPhone(afterUpsert) !== phone) {
    throw new VerifiedMemberIdentitySyncError("conflict");
  }
  try {
    requireExactSocialAssociation(afterUpsert, user.id);
  } catch {
    throw new VerifiedMemberIdentitySyncError("conflict");
  }
  if (existingIdentity &&
      identityContinuityHashes(afterUpsert).storeLinks !== storeLinksBefore) {
    throw new VerifiedMemberIdentitySyncError("conflict");
  }
  if (existingIdentity && publicIdBefore !== null &&
      publicIdSnapshot(afterUpsert) !== publicIdBefore) {
    throw new VerifiedMemberIdentitySyncError("conflict");
  }

  try {
    await attestOnboardingPhone(identityId, user.id, phone);
  } catch (error) {
    throw new VerifiedMemberIdentitySyncError(
      (error as any)?.reason === "conflict" ? "conflict" : "unavailable",
    );
  }

  return identityId;
}

async function enqueueVerifiedIdentitySync(
  userId: number,
  userUpdatedAtSnapshot: Date | null,
  profileUpdatedAtSnapshot: Date | null,
): Promise<void> {
  const now = new Date();
  await db.insert(verifiedIdentitySyncJobs).values({
    userId,
    status: "pending",
    nextAttemptAt: now,
    userUpdatedAtSnapshot,
    profileUpdatedAtSnapshot,
    updatedAt: now,
  }).onConflictDoUpdate({
    target: verifiedIdentitySyncJobs.userId,
    set: {
      status: "pending",
      retryCount: 0,
      nextAttemptAt: now,
      userUpdatedAtSnapshot,
      profileUpdatedAtSnapshot,
      leaseExpiresAt: null,
      leaseOwner: null,
      lastError: null,
      updatedAt: now,
    },
  });
}

export async function syncVerifiedMemberIdentity(
  user: Pick<User, "id" | "firstName" | "lastName" | "email" | "phone" | "befiterId" | "deletionVerificationMethod">,
  profile: ActiveUserProfile,
  expectedIdentityId?: string | null,
  options: { enqueueOnUnavailable?: boolean } = {},
): Promise<string> {
  try {
    return await syncVerifiedMemberIdentityOnce(user, profile, expectedIdentityId);
  } catch (error) {
    if (
      options.enqueueOnUnavailable !== false &&
      error instanceof VerifiedMemberIdentitySyncError &&
      error.reason === "unavailable"
    ) {
      try {
        const userUpdatedAt = (user as typeof user & { updatedAt?: Date | null }).updatedAt ?? null;
        await enqueueVerifiedIdentitySync(user.id, userUpdatedAt, profile.updatedAt ?? null);
      } catch (queueError) {
        console.error("[BeFiter.ID] Durable identity retry could not be queued", {
          errorName: queueError instanceof Error ? queueError.name : "UnknownError",
        });
      }
    }
    throw error;
  }
}

const IDENTITY_SYNC_LEASE_MS = 2 * 60_000;
const IDENTITY_SYNC_BATCH_SIZE = 10;
const IDENTITY_SYNC_TICK_MS = 15_000;
let identitySyncTimer: NodeJS.Timeout | null = null;
let identitySyncTickRunning = false;
let identitySyncSchemaWarningLogged = false;

async function claimVerifiedIdentitySyncJobs(): Promise<Array<VerifiedIdentitySyncJobInput>> {
  const leaseOwner = randomUUID();
  const result = await db.execute(sql`
    WITH due AS (
      SELECT user_id
      FROM verified_identity_sync_jobs
      WHERE (status = 'pending' AND next_attempt_at <= now())
         OR (status = 'processing' AND lease_expires_at <= now())
      ORDER BY next_attempt_at ASC, created_at ASC
      LIMIT ${IDENTITY_SYNC_BATCH_SIZE}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE verified_identity_sync_jobs job
    SET status = 'processing',
        lease_owner = ${leaseOwner}::uuid,
        lease_expires_at = now() + (${IDENTITY_SYNC_LEASE_MS} * interval '1 millisecond'),
        updated_at = now()
    FROM due
    WHERE job.user_id = due.user_id
    RETURNING job.user_id AS "userId", job.retry_count AS "retryCount", job.lease_owner AS "leaseOwner",
      job.user_updated_at_snapshot AS "userUpdatedAtSnapshot",
      job.profile_updated_at_snapshot AS "profileUpdatedAtSnapshot"
  `);
  const rows = (result as unknown as {
    rows?: Array<VerifiedIdentitySyncJobInput>;
  }).rows;
  return Array.isArray(rows) ? rows : [];
}

export async function processVerifiedIdentitySyncJob(
  job: VerifiedIdentitySyncJobInput,
  runtime: VerifiedIdentitySyncJobRuntime = {
    loadUser: async (userId) => (await storage.getUser(userId)) ?? undefined,
    loadProfile: async (userId) => (await storage.getActiveUserProfile(userId)) ?? undefined,
    sync: (user, profile) => syncVerifiedMemberIdentity(user, profile, user.befiterId, {
      enqueueOnUnavailable: false,
    }),
    persist: persistBefiterIdentityLink,
    complete: async (userId, leaseOwner) => {
      await db.delete(verifiedIdentitySyncJobs).where(sql`
        ${verifiedIdentitySyncJobs.userId} = ${userId}
        AND ${verifiedIdentitySyncJobs.leaseOwner} = ${leaseOwner}::uuid
      `);
    },
    retry: async (userId, leaseOwner, retryCount, reason) => {
      const delayMs = Math.min(60 * 60_000, 15_000 * 2 ** Math.min(retryCount, 8));
      await db.update(verifiedIdentitySyncJobs).set({
        status: "pending",
        retryCount: sql`${verifiedIdentitySyncJobs.retryCount} + 1`,
        nextAttemptAt: new Date(Date.now() + delayMs),
        leaseExpiresAt: null,
        leaseOwner: null,
        lastError: reason,
        updatedAt: new Date(),
      }).where(sql`
        ${verifiedIdentitySyncJobs.userId} = ${userId}
        AND ${verifiedIdentitySyncJobs.leaseOwner} = ${leaseOwner}::uuid
      `);
    },
    block: async (userId, leaseOwner, reason) => {
      await db.update(verifiedIdentitySyncJobs).set({
        status: "blocked",
        leaseExpiresAt: null,
        leaseOwner: null,
        lastError: reason,
        updatedAt: new Date(),
      }).where(sql`
        ${verifiedIdentitySyncJobs.userId} = ${userId}
        AND ${verifiedIdentitySyncJobs.leaseOwner} = ${leaseOwner}::uuid
      `);
    },
    discard: async (userId, leaseOwner) => {
      await db.delete(verifiedIdentitySyncJobs).where(sql`
        ${verifiedIdentitySyncJobs.userId} = ${userId}
        AND ${verifiedIdentitySyncJobs.leaseOwner} = ${leaseOwner}::uuid
      `);
    },
    checkIdentityDeletion: checkStoreIdentityDeletion,
    findIdentityOwner: async (identityId) => {
      const [owner] = await db.select({ id: users.id }).from(users)
        .where(eq(users.befiterId, identityId)).limit(1);
      return owner?.id ?? null;
    },
  },
): Promise<void> {
  try {
    const user = await runtime.loadUser(job.userId);
    if (!user || !user.isActive || user.userType !== "active-user") {
      await runtime.discard(job.userId, job.leaseOwner);
      return;
    }
    const profile = await runtime.loadProfile(job.userId);
    if (
      !timestampMatches(job.userUpdatedAtSnapshot, user.updatedAt) ||
      !timestampMatches(job.profileUpdatedAtSnapshot, profile?.updatedAt)
    ) {
      await runtime.block(job.userId, job.leaseOwner, "verified_identity_state_changed");
      return;
    }
    const phone = normalizePhoneE164(profile?.phone || "");
    if (!profile || !user.phone || !phone ||
        normalizePhoneE164(user.phone) !== phone ||
        isDevelopmentDummyOtpContact("phone", phone)) {
      await runtime.block(job.userId, job.leaseOwner, "verified_phone_unavailable");
      return;
    }

    const identityId = await runtime.sync(user, profile);
    const persisted = await runtime.persist(job.userId, identityId);
    if (!persisted) {
      const current = await runtime.loadUser(job.userId);
      if (!current || !current.isActive) {
        await runtime.discard(job.userId, job.leaseOwner);
        return;
      }
      if (current.befiterId === identityId) {
        await runtime.complete(job.userId, job.leaseOwner);
        return;
      }
      if (current.befiterId) {
        await runtime.block(job.userId, job.leaseOwner, "identity_link_conflict");
        return;
      }
      const ownerId = await runtime.findIdentityOwner?.(identityId);
      if (ownerId !== undefined && ownerId !== null && ownerId !== job.userId) {
        await runtime.block(job.userId, job.leaseOwner, "identity_link_conflict");
        return;
      }
      if (ownerId === job.userId) {
        await runtime.complete(job.userId, job.leaseOwner);
        return;
      }
      const deletionState = await runtime.checkIdentityDeletion?.(identityId) ?? "unavailable";
      if (deletionState === "deleted") {
        await runtime.block(job.userId, job.leaseOwner, "identity_deleted");
        return;
      }
      await runtime.retry(job.userId, job.leaseOwner, job.retryCount, "identity_link_deferred");
      return;
    }
    await runtime.complete(job.userId, job.leaseOwner);
  } catch (error) {
    if (error instanceof VerifiedMemberIdentitySyncError && error.reason === "conflict") {
      await runtime.block(job.userId, job.leaseOwner, "identity_conflict");
      return;
    }
    const reason = error instanceof VerifiedMemberIdentitySyncError
      ? "identity_service_unavailable"
      : "identity_sync_retry_failed";
    await runtime.retry(job.userId, job.leaseOwner, job.retryCount, reason);
  }
}

async function runVerifiedIdentitySyncTick(): Promise<void> {
  if (identitySyncTickRunning) return;
  identitySyncTickRunning = true;
  try {
    const jobs = await claimVerifiedIdentitySyncJobs();
    for (const job of jobs) await processVerifiedIdentitySyncJob(job);
  } catch (error) {
    const queryError = error && typeof error === "object"
      ? error as { code?: unknown; cause?: { code?: unknown } }
      : {};
    const code = String(queryError.cause?.code ?? queryError.code ?? "");
    if (code === "42P01") {
      if (!identitySyncSchemaWarningLogged) {
        identitySyncSchemaWarningLogged = true;
        console.warn("[BeFiter.ID] Durable identity retry table is not available yet; worker will retry after schema sync");
      }
    } else {
      console.error("[BeFiter.ID] Identity retry worker tick failed", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  } finally {
    identitySyncTickRunning = false;
  }
}

export function startVerifiedIdentitySyncRetryWorker(): void {
  if (identitySyncTimer) return;
  void runVerifiedIdentitySyncTick();
  identitySyncTimer = setInterval(() => void runVerifiedIdentitySyncTick(), IDENTITY_SYNC_TICK_MS);
  if (typeof identitySyncTimer.unref === "function") identitySyncTimer.unref();
  console.log("[BeFiter.ID] Durable identity retry worker started");
}

export function stopVerifiedIdentitySyncRetryWorker(): void {
  if (identitySyncTimer) {
    clearInterval(identitySyncTimer);
    identitySyncTimer = null;
  }
}
