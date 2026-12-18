import { storage } from "../storage";
import { randomUUID } from "node:crypto";
import { db } from "../db";
import { webhookOutbox, users, memberProfiles } from "@shared/schema";
import { getStudioLinkedIdentity, syncMemberCommunityAccess } from "./communityAccessSync";
import { and, eq, lte, sql } from "drizzle-orm";
import { studioTextTargetAllowed } from "../webhooks/studio-text-contract";
import { fetchStoreApi } from "../lib/store-write-guard";

export class StoreCommunityExitError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "StoreCommunityExitError";
  }
}

type StoreExitAcknowledgment = {
  success?: unknown;
  applied?: unknown;
  scope?: unknown;
  communityId?: unknown;
  groupId?: unknown;
  status?: unknown;
};

const STORE_EXIT_TIMEOUT_MS = 10_000;

function isMatchingGroupAcknowledgment(
  result: StoreExitAcknowledgment | null,
  expectedGroupId: string,
  expectedCommunityId?: string | null,
) {
  return result?.success === true &&
    (result.applied === undefined || result.applied === true) &&
    result.scope === "group" &&
    result.groupId === expectedGroupId &&
    typeof result.communityId === "string" &&
    result.communityId.length > 0 &&
    (!expectedCommunityId || result.communityId === expectedCommunityId) &&
    result.status === "left";
}

function isMatchingCommunityAcknowledgment(
  result: StoreExitAcknowledgment | null,
  expectedCommunityId: string,
) {
  return result?.success === true &&
    (result.applied === undefined || result.applied === true) &&
    result.scope === "community" &&
    result.communityId === expectedCommunityId &&
    result.status === "left";
}

async function requestStoreExit(
  path: string,
  masterClientId: string,
  matchesAcknowledgment: (result: StoreExitAcknowledgment | null) => boolean,
) {
  const configuredBase = process.env.BEFITER_STORE_URL || "";
  const storeBase = configuredBase.replace(/\/+$/, "");
  const socialKey = process.env.BEFITER_S2S_KEY || "";
  const storeKey = process.env.BEFITER_STORE_S2S_KEY || socialKey;
  if (!storeBase || !socialKey || !storeKey) {
    throw new StoreCommunityExitError(
      "The Store connection is not configured.",
      503,
      true,
    );
  }
  if (!studioTextTargetAllowed(storeBase)) {
    throw new StoreCommunityExitError("A development Store target is required.", 503, true);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), STORE_EXIT_TIMEOUT_MS);
  try {
    const response = await fetchStoreApi(`${storeBase}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${socialKey}`,
        "x-befiter-secret": storeKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ masterClientId }),
      signal: controller.signal,
    });
    const result = await response.json().catch(() => null) as StoreExitAcknowledgment | null;
    if (!response.ok) {
      const message = response.status === 404
        ? "Store could not find the linked member or exit scope."
        : response.status >= 400 && response.status < 500
          ? "Store rejected the exit request."
          : "Store did not acknowledge the exit.";
      throw new StoreCommunityExitError(
        message,
        response.status,
        response.status === 429 || response.status >= 500,
      );
    }
    if (!matchesAcknowledgment(result)) {
      throw new StoreCommunityExitError(
        "Store returned an exit acknowledgment that did not match the request.",
        502,
      );
    }
  } catch (error) {
    if (error instanceof StoreCommunityExitError) throw error;
    if ((error as { name?: string })?.name === "AbortError") {
      throw new StoreCommunityExitError("Store exit request timed out.", 504, true);
    }
    throw new StoreCommunityExitError("Store exit request failed.", 502, true);
  } finally {
    clearTimeout(timeout);
  }
}

export function leaveStoreCommunityGroup(
  externalGroupId: string,
  masterClientId: string,
  expectedCommunityId?: string | null,
) {
  return requestStoreExit(
    `/api/s2s/community/groups/${encodeURIComponent(externalGroupId)}/leave`,
    masterClientId,
    (result) => isMatchingGroupAcknowledgment(
      result,
      externalGroupId,
      expectedCommunityId,
    ),
  );
}

export function leaveStoreCommunity(
  externalCommunityId: string,
  masterClientId: string,
) {
  return requestStoreExit(
    `/api/s2s/community/${encodeURIComponent(externalCommunityId)}/leave`,
    masterClientId,
    (result) => isMatchingCommunityAcknowledgment(result, externalCommunityId),
  );
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type StoreExitIntent = {
  scope: "group" | "community";
  externalId: string;
  externalCommunityId?: string | null;
  localId?: number;
  userId: number;
  leftAt: string;
  masterClientId?: string | null;
};

export function isStoreExitOutboxEvent(eventType: string) {
  return eventType === "social.studio.group.leave" || eventType === "social.studio.community.leave";
}

/** Save alongside the access change, not in a fire-and-forget callback. */
export async function enqueueStoreExit(tx: Transaction, input: Omit<StoreExitIntent, "masterClientId">) {
  const [user] = await tx.select({ befiterId: users.befiterId }).from(users).where(eq(users.id, input.userId));
  const [profile] = await tx.select({ clientId: memberProfiles.clientId }).from(memberProfiles)
    .where(eq(memberProfiles.userId, input.userId));
  const masterClientId = user?.befiterId ?? profile?.clientId ?? null;
  const payload: StoreExitIntent = { ...input, masterClientId };
  const dedupKey = `studio-exit:${input.scope}:${input.externalId || `local-${input.localId}`}:${input.userId}:${input.leftAt}`;
  const path = input.scope === "group"
    ? `/api/s2s/community/groups/${encodeURIComponent(input.externalId)}/leave`
    : `/api/s2s/community/${encodeURIComponent(input.externalId)}/leave`;
  await tx.insert(webhookOutbox).values({
    eventId: randomUUID(), eventType: `social.studio.${input.scope}.leave`,
    targetUrl: path, source: "befiter-com", befiterId: masterClientId,
    dedupKey, payload, status: "pending",
  }).onConflictDoNothing({ target: webhookOutbox.dedupKey });
  const [row] = await tx.select({ eventId: webhookOutbox.eventId }).from(webhookOutbox)
    .where(eq(webhookOutbox.dedupKey, dedupKey));
  if (!row) throw new Error("studio_exit_not_durably_queued");
  return row.eventId;
}

export async function storeExitStillCurrent(intent: StoreExitIntent): Promise<boolean> {
  const result = intent.scope === "group"
    ? await db.execute(sql`
        SELECT m.status, m.access_source, m.revoked_at
        FROM community_members m JOIN communities g ON g.id = m.community_id
        WHERE m.user_id = ${intent.userId} AND g.external_group_id = ${intent.externalId}`)
    : await db.execute(sql`
        SELECT m.status, m.access_source, m.revoked_at
        FROM community_hub_members m JOIN community_hubs h ON h.id = m.community_hub_id
        WHERE m.user_id = ${intent.userId} AND h.external_community_id = ${intent.externalId}`);
  const member = result.rows[0] as { status: string; access_source: string; revoked_at: string | Date } | undefined;
  if (!member || member.status !== "left" || member.access_source !== "self_left" ||
      new Date(member.revoked_at).getTime() !== new Date(intent.leftAt).getTime()) return false;

  // An incoming grant alone cannot supersede an unconfirmed leave. Only an
  // actual newer local membership/exit state can make this intent obsolete.
  return true;
}

export async function processClaimedStoreExit(row: {
  eventId: string; payload: unknown; attemptCount: number;
}) {
  const intent = row.payload as StoreExitIntent;
  try {
    if (!intent || !["group", "community"].includes(intent.scope) ||
        !Number.isInteger(intent.userId) ||
        !Number.isFinite(new Date(intent.leftAt).getTime())) {
      throw new StoreCommunityExitError("invalid_exit_intent", 400);
    }
    if (!intent.externalId && intent.localId) {
      const entity = intent.scope === "group"
        ? await storage.getCommunityById(intent.localId)
        : await storage.getCommunityHubById(intent.localId);
      intent.externalId = intent.scope === "group"
        ? (entity as { externalGroupId?: string | null })?.externalGroupId ?? ""
        : (entity as { externalCommunityId?: string | null })?.externalCommunityId ?? "";
      if (intent.externalId) await db.update(webhookOutbox).set({ payload: intent })
        .where(eq(webhookOutbox.eventId, row.eventId));
    }
    if (!intent.externalId) throw new StoreCommunityExitError("missing_store_scope_mapping", 503, true);
    const user = await storage.getUser(intent.userId);
    const linkedIdentity = await getStudioLinkedIdentity(intent.userId);
    if (!user || (intent.masterClientId && linkedIdentity !== intent.masterClientId) ||
        !await storeExitStillCurrent(intent)) {
      await db.update(webhookOutbox).set({
        status: "superseded", lastError: "newer_access_or_exit_state",
      }).where(eq(webhookOutbox.eventId, row.eventId));
      return;
    }
    const masterClientId = intent.masterClientId ?? linkedIdentity;
    if (!masterClientId) throw new StoreCommunityExitError("missing_store_member_link", 503, true);
    if (!intent.masterClientId) {
      intent.masterClientId = masterClientId;
      await db.update(webhookOutbox).set({ payload: intent, befiterId: masterClientId })
        .where(eq(webhookOutbox.eventId, row.eventId));
      if (!await storeExitStillCurrent(intent)) {
        await db.update(webhookOutbox).set({ status: "superseded", lastError: "newer_store_access" })
          .where(eq(webhookOutbox.eventId, row.eventId));
        return;
      }
    }
    if (intent.scope === "group") {
      await leaveStoreCommunityGroup(intent.externalId, masterClientId, intent.externalCommunityId);
    } else {
      await leaveStoreCommunity(intent.externalId, masterClientId);
    }
    await db.update(webhookOutbox).set({
      status: "delivered", deliveredAt: new Date(), lastError: null,
      lastStatusCode: 200, attemptCount: row.attemptCount + 1,
    }).where(eq(webhookOutbox.eventId, row.eventId));
    console.info("[community-exit] Store acknowledged", { eventId: row.eventId, scope: intent.scope });
    void syncMemberCommunityAccess(intent.userId, { force: true });
  } catch (error) {
    const attempt = row.attemptCount + 1;
    if (error instanceof StoreCommunityExitError && !error.retryable) {
      await db.update(webhookOutbox).set({
        status: "dead",
        attemptCount: attempt,
        lastStatusCode: error.statusCode,
        lastError: error.message,
      }).where(eq(webhookOutbox.eventId, row.eventId));
      console.error("[community-exit] Store rejected exit; kept for review", {
        eventId: row.eventId,
        scope: intent?.scope,
        statusCode: error.statusCode,
        reason: error.message,
      });
      return;
    }
    const delay = Math.min(6 * 60 * 60_000, 30_000 * 2 ** Math.min(attempt - 1, 10));
    await db.update(webhookOutbox).set({
      status: "pending", attemptCount: attempt, nextAttemptAt: new Date(Date.now() + delay),
      lastStatusCode: error instanceof StoreCommunityExitError ? error.statusCode : null,
      lastError: error instanceof StoreCommunityExitError ? error.message : "exit_delivery_failed",
    }).where(eq(webhookOutbox.eventId, row.eventId));
    console.warn("[community-exit] retained for retry", { eventId: row.eventId, attempt });
  }
}

/** The transaction has committed before this optional first delivery starts. */
export async function deliverStoreExitNow(eventId: string) {
  const [row] = await db.update(webhookOutbox).set({ status: "in_flight" })
    .where(and(eq(webhookOutbox.eventId, eventId), eq(webhookOutbox.status, "pending"),
      lte(webhookOutbox.nextAttemptAt, new Date())))
    .returning();
  if (row) await processClaimedStoreExit(row);
}

export function kickStoreExitDelivery(eventId: string | undefined) {
  if (!eventId) return;
  void deliverStoreExitNow(eventId)
    .catch(() => console.warn("[community-exit] delivery deferred to outbox worker", { eventId }));
}
