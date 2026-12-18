import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import bcrypt from "bcryptjs";
import express from "express";
import { and, eq, inArray } from "drizzle-orm";
import {
  adminAuditLog,
  apiKeys,
  appLinks,
  befiterIds,
  contactVerificationChallenges,
  contactVerifications,
  identityCreationAuthorizations,
  identityLinkHandoffs,
  identityUpdates,
  publicBefiterIds,
  webhookEvents,
} from "@shared/schema";
import { db, pool } from "./db";
import { registerRoutes } from "./routes";
import {
  allocatePublicBefiterId,
  generatePublicBefiterId,
  isValidPublicBefiterId,
} from "./public-befiter-id";
import {
  IdentityAssociationConflictError,
  IdentityPermanentError,
  IdentityV2RequiredError,
  storage,
} from "./storage";

test("Public BeFiter ID format and allocator handle idempotency, collisions, concurrency, and exhaustion", async () => {
  const generated = generatePublicBefiterId();
  assert.equal(isValidPublicBefiterId(generated), true);
  assert.equal(isValidPublicBefiterId("BF-M-123456"), false);
  assert.equal(isValidPublicBefiterId("BF-M-12345678"), false);
  assert.equal(isValidPublicBefiterId("BF-M-abc1234"), false);
  assert.equal(isValidPublicBefiterId("BF-P-ABC1234"), false);

  // 1. Idempotency: returns existing ID without calling tryReserve
  let reserveCalls = 0;
  const existingRes = await allocatePublicBefiterId({
    findExisting: async () => "BF-M-EXIST01",
    tryReserve: async () => {
      reserveCalls += 1;
      return "BF-M-NEW0001";
    },
  });
  assert.deepEqual(existingRes, { publicBefiterId: "BF-M-EXIST01", assigned: false });
  assert.equal(reserveCalls, 0);

  // 2. Collision retry: first two candidates collide, third succeeds
  const candidates = ["BF-M-COLL001", "BF-M-COLL002", "BF-M-FREE003"];
  let idx = 0;
  const taken = new Set(["BF-M-COLL001", "BF-M-COLL002"]);
  const collisionRes = await allocatePublicBefiterId({
    findExisting: async () => null,
    generate: () => candidates[idx++],
    tryReserve: async (candidate) => (taken.has(candidate) ? null : candidate),
  });
  assert.deepEqual(collisionRes, { publicBefiterId: "BF-M-FREE003", assigned: true });
  assert.equal(idx, 3);

  // 3. Concurrent race: tryReserve returns null because another tx assigned an ID to this identity
  let findCalls = 0;
  const raceRes = await allocatePublicBefiterId({
    findExisting: async () => {
      findCalls += 1;
      return findCalls === 1 ? null : "BF-M-WINNER1";
    },
    generate: () => "BF-M-LOSER01",
    tryReserve: async () => null,
  });
  assert.deepEqual(raceRes, { publicBefiterId: "BF-M-WINNER1", assigned: false });

  // 4. Exhaustion throws cleanly
  await assert.rejects(
    () => allocatePublicBefiterId({
      findExisting: async () => null,
      generate: () => "BF-M-COLL001",
      tryReserve: async () => null,
      maxAttempts: 3,
    }),
    /Could not allocate a unique Public BeFiter ID/,
  );
});

test("end-to-end v2 identity lifecycle: Store bulk approval, Social WhatsApp signup, Studio handoff, conflicts, email isolation, contact change, and permanence", async () => {
  const app = express();
  app.use(express.json());
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);

  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const createdKeyIds: string[] = [];
  const createdIdentityIds: string[] = [];
  const startedAt = new Date();

  async function createTestApiKey(appName: string): Promise<string> {
    const rawKey = `befiter_${randomBytes(18).toString("base64url").slice(0, 24)}`;
    const keyPrefix = rawKey.slice(0, 10);
    const keyHash = await bcrypt.hash(rawKey, 4);
    const [row] = await db.insert(apiKeys).values({
      appName,
      keyHash,
      keyPrefix,
      isActive: true,
    }).returning();
    createdKeyIds.push(row.id);
    return rawKey;
  }

  async function apiRequest(
    method: string,
    path: string,
    apiKey: string,
    body?: Record<string, unknown>,
    extraHeaders?: Record<string, string>,
  ) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        ...(extraHeaders ?? {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  const freshRef = (prefix: string) => `${prefix}-${randomBytes(20).toString("hex")}`;
  const nowIso = () => new Date().toISOString();

  try {
    const storeKey = await createTestApiKey("befiter_store");
    const socialKey = await createTestApiKey("befiter_com");
    const otherKey = await createTestApiKey("third_party_app");

    const runId = randomUUID().slice(0, 8);
    const storePhone = `+1202555${Math.floor(1000 + Math.random() * 8999)}`;
    const socialPhone = `+1202556${Math.floor(1000 + Math.random() * 8999)}`;
    const newSocialPhone = `+1202557${Math.floor(1000 + Math.random() * 8999)}`;
    const legacyPhone = `+1202558${Math.floor(1000 + Math.random() * 8999)}`;

    const storeUnverifiedEmail = `store-bulk-${runId}@example.test`;
    const socialUnverifiedEmail = `social-direct-${runId}@example.test`;

    // 1. Browser-origin request is rejected
    const browserRes = await apiRequest(
      "POST",
      "/api/v2/identity/resolve",
      storeKey,
      {
        flow: "store_approved_bulk",
        appUserId: `store-u-${runId}`,
        authorizationReference: freshRef("store-bulk"),
        fullName: "Bulk Member",
        phone: storePhone,
      },
      { Origin: "https://befiter.store" },
    );
    assert.equal(browserRes.status, 403);
    assert.equal(browserRes.json.code, "SERVER_TO_SERVER_ONLY");

    // 2. Store approved bulk member creates identity + permanent Public ID without OTP,
    //    and isolates optional unverified email into app metadata (not befiter_ids.email)
    const storeAuthRef = freshRef("store-bulk-auth");
    const storeBulkPayload = {
      flow: "store_approved_bulk",
      appUserId: `store-member-${runId}`,
      authorizationReference: storeAuthRef,
      fullName: "Approved Bulk Member",
      phone: storePhone,
      email: storeUnverifiedEmail,
    };
    const storeBulkRes = await apiRequest("POST", "/api/v2/identity/resolve", storeKey, storeBulkPayload);
    assert.equal(storeBulkRes.status, 201);
    assert.equal(storeBulkRes.json.created, true);
    assert.equal(storeBulkRes.json.replayed, false);

    const storeIdentityId = storeBulkRes.json.identity.id as string;
    const storePublicId = storeBulkRes.json.identity.publicBefiterId as string;
    createdIdentityIds.push(storeIdentityId);
    assert.equal(isValidPublicBefiterId(storePublicId), true);
    assert.equal(storeBulkRes.json.identity.email, null);
    const storeLink = storeBulkRes.json.identity.appLinks.find((l: any) => l.appName === "befiter_store");
    assert.equal(storeLink.metadata.unverifiedEmail, storeUnverifiedEmail);
    const publicIdSearch = await storage.searchIdentities(storePublicId, 1, 10);
    assert.ok(publicIdSearch.results.some((identity) =>
      identity.id === storeIdentityId && identity.publicBefiterId === storePublicId,
    ));
    const partialPublicIdSearch = await storage.searchIdentities(storePublicId.slice(4, 9), 1, 10);
    assert.ok(partialPublicIdSearch.results.some((identity) =>
      identity.id === storeIdentityId && identity.publicBefiterId === storePublicId,
    ));

    // A manually registered Store member receives a central identity only
    // with a fresh app-scoped OTP attestation.
    const storeManualPhone = `+1202560${Math.floor(1000 + Math.random() * 8999)}`;
    const storeManualRes = await apiRequest("POST", "/api/v2/identity/resolve", storeKey, {
      flow: "store_manual_registration",
      appUserId: `store-manual-${runId}`,
      authorizationReference: freshRef("store-manual-auth"),
      fullName: "Manual Store Member",
      phone: storeManualPhone,
      verification: {
        contactType: "phone",
        contactValue: storeManualPhone,
        method: "whatsapp_otp",
        reference: freshRef("store-manual-otp"),
        verifiedAt: nowIso(),
      },
    });
    assert.equal(storeManualRes.status, 201);
    assert.equal(isValidPublicBefiterId(storeManualRes.json.identity.publicBefiterId), true);
    const storeManualIdentityId = storeManualRes.json.identity.id as string;
    createdIdentityIds.push(storeManualIdentityId);
    assert.ok(await storage.getContactVerification(
      storeManualIdentityId,
      "phone",
      storeManualPhone,
      "befiter_store",
    ));

    // 3. Exact idempotent replay returns 200 with same UUID & Public ID
    const replayRes = await apiRequest("POST", "/api/v2/identity/resolve", storeKey, storeBulkPayload);
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.json.created, false);
    assert.equal(replayRes.json.replayed, true);
    assert.equal(replayRes.json.identity.id, storeIdentityId);
    assert.equal(replayRes.json.identity.publicBefiterId, storePublicId);

    // 4. Reusing authorizationReference with a different payload returns 409
    const refConflictRes = await apiRequest("POST", "/api/v2/identity/resolve", storeKey, {
      ...storeBulkPayload,
      appUserId: `store-other-${runId}`,
    });
    assert.equal(refConflictRes.status, 409);
    assert.equal(refConflictRes.json.code, "AUTHORIZATION_REFERENCE_CONFLICT");

    // 5. Social direct signup rejects missing OTP and non-WhatsApp OTP
    const noOtpRes = await apiRequest("POST", "/api/v2/identity/resolve", socialKey, {
      flow: "social_direct_signup",
      appUserId: `social-u-${runId}`,
      authorizationReference: freshRef("social-no-otp"),
      fullName: "Social Member",
      phone: socialPhone,
    });
    assert.equal(noOtpRes.status, 422);

    const smsOtpRes = await apiRequest("POST", "/api/v2/identity/resolve", socialKey, {
      flow: "social_direct_signup",
      appUserId: `social-u-${runId}`,
      authorizationReference: freshRef("social-sms"),
      fullName: "Social Member",
      phone: socialPhone,
      verification: {
        contactType: "phone",
        contactValue: socialPhone,
        method: "phone_otp",
        reference: freshRef("sms-ref"),
        verifiedAt: nowIso(),
      },
    });
    assert.equal(smsOtpRes.status, 422);

    // 6. Conflict protection: Social signup with Store member's phone fails closed without disclosing IDs
    const phoneConflictRes = await apiRequest("POST", "/api/v2/identity/resolve", socialKey, {
      flow: "social_direct_signup",
      appUserId: `social-conflict-${runId}`,
      authorizationReference: freshRef("social-conflict"),
      fullName: "Another Person",
      phone: storePhone,
      verification: {
        contactType: "phone",
        contactValue: storePhone,
        method: "whatsapp_otp",
        reference: freshRef("wa-conflict"),
        verifiedAt: nowIso(),
      },
    });
    assert.equal(phoneConflictRes.status, 409);
    assert.equal(phoneConflictRes.json.code, "IDENTITY_LINK_RECOVERY_REQUIRED");
    const serializedConflict = JSON.stringify(phoneConflictRes.json);
    assert.equal(serializedConflict.includes(storeIdentityId), false);
    assert.equal(serializedConflict.includes(storePublicId), false);

    // 7. Valid Social direct signup with WhatsApp OTP succeeds, records phone attestation,
    //    and isolates optional unverified email
    const socialWaRef = freshRef("wa-social-signup");
    const socialCreateRes = await apiRequest("POST", "/api/v2/identity/resolve", socialKey, {
      flow: "social_direct_signup",
      appUserId: `social-u-${runId}`,
      authorizationReference: freshRef("social-auth"),
      fullName: "Social Verified Member",
      phone: socialPhone,
      email: socialUnverifiedEmail,
      verification: {
        contactType: "phone",
        contactValue: socialPhone,
        method: "whatsapp_otp",
        reference: socialWaRef,
        verifiedAt: nowIso(),
      },
    });
    assert.equal(socialCreateRes.status, 201);
    const socialIdentityId = socialCreateRes.json.identity.id as string;
    const socialPublicId = socialCreateRes.json.identity.publicBefiterId as string;
    createdIdentityIds.push(socialIdentityId);
    assert.equal(isValidPublicBefiterId(socialPublicId), true);
    assert.notEqual(socialPublicId, storePublicId);

    const phoneVerification = await storage.getContactVerification(
      socialIdentityId,
      "phone",
      socialPhone,
      "befiter_com",
    );
    assert.ok(phoneVerification);

    // Replaying the same WhatsApp verification reference for a new signup is blocked
    const replayVerifRes = await apiRequest("POST", "/api/v2/identity/resolve", socialKey, {
      flow: "social_direct_signup",
      appUserId: `social-u2-${runId}`,
      authorizationReference: freshRef("social-auth-2"),
      fullName: "Second Social",
      phone: socialPhone,
      verification: {
        contactType: "phone",
        contactValue: socialPhone,
        method: "whatsapp_otp",
        reference: socialWaRef,
        verifiedAt: nowIso(),
      },
    });
    assert.equal(replayVerifRes.status, 409);
    assert.equal(replayVerifRes.json.code, "ATTESTATION_REFERENCE_USED");

    // 8. Studio Login handoff (Store -> Social without a second OTP)
    const studioTargetSocialUserId = `social-studio-${runId}`;
    const handoffVerifRef = freshRef("store-studio-otp");
    const handoffRes = await apiRequest("POST", "/api/v2/identity/link-handoffs", storeKey, {
      befiterId: storeIdentityId,
      sourceAppUserId: `store-member-${runId}`,
      targetApp: "befiter_com",
      targetAppUserId: studioTargetSocialUserId,
      verification: {
        contactType: "phone",
        contactValue: storePhone,
        method: "whatsapp_otp",
        reference: handoffVerifRef,
        verifiedAt: nowIso(),
      },
    });
    assert.equal(handoffRes.status, 201);
    const handoffToken = handoffRes.json.handoffToken as string;
    assert.ok(handoffToken.length >= 32);

    // Wrong Social user cannot consume the handoff
    const wrongUserConsume = await apiRequest("POST", "/api/v2/identity/link-handoffs/consume", socialKey, {
      handoffToken,
      appUserId: "wrong-social-user",
    });
    assert.equal(wrongUserConsume.status, 403);
    assert.equal(wrongUserConsume.json.code, "INVALID_HANDOFF");

    // Correct Social user consumes the handoff without a second OTP
    const consumeRes = await apiRequest("POST", "/api/v2/identity/link-handoffs/consume", socialKey, {
      handoffToken,
      appUserId: studioTargetSocialUserId,
    });
    assert.equal(consumeRes.status, 200);
    assert.equal(consumeRes.json.replayed, false);
    assert.equal(consumeRes.json.identity.id, storeIdentityId);
    assert.equal(consumeRes.json.identity.publicBefiterId, storePublicId);
    assert.ok(consumeRes.json.identity.appLinks.some((l: any) => l.appName === "befiter_store" && l.appUserId === `store-member-${runId}`));
    assert.ok(consumeRes.json.identity.appLinks.some((l: any) => l.appName === "befiter_com" && l.appUserId === studioTargetSocialUserId));

    // Exact retry of handoff consumption is idempotent
    const consumeReplayRes = await apiRequest("POST", "/api/v2/identity/link-handoffs/consume", socialKey, {
      handoffToken,
      appUserId: studioTargetSocialUserId,
    });
    assert.equal(consumeReplayRes.status, 200);
    assert.equal(consumeReplayRes.json.replayed, true);

    // 9. Lookup by Public BeFiter ID respects app-link isolation
    const linkedLookup = await apiRequest("GET", `/api/v2/identity/by-public-id/${storePublicId}`, socialKey);
    assert.equal(linkedLookup.status, 200);
    assert.equal(linkedLookup.json.identity.id, storeIdentityId);

    const unlinkedLookup = await apiRequest("GET", `/api/v2/identity/by-public-id/${storePublicId}`, otherKey);
    assert.equal(unlinkedLookup.status, 404);

    const badFormatLookup = await apiRequest("GET", "/api/v2/identity/by-public-id/INVALID-ID", socialKey);
    assert.equal(badFormatLookup.status, 422);

    // 10. Unverified email update isolates to caller's metadata and does not overwrite central email
    const updatedUnverifiedEmail = `updated-unverified-${runId}@example.test`;
    const emailMetaRes = await apiRequest(
      "PATCH",
      `/api/v2/identity/${storeIdentityId}/unverified-email`,
      socialKey,
      { appUserId: studioTargetSocialUserId, email: updatedUnverifiedEmail },
    );
    assert.equal(emailMetaRes.status, 200);
    assert.equal(emailMetaRes.json.emailVerified, false);
    assert.equal(emailMetaRes.json.identity.email, null);
    const updatedSocialLink = emailMetaRes.json.identity.appLinks.find((l: any) => l.appName === "befiter_com");
    assert.equal(updatedSocialLink.metadata.unverifiedEmail, updatedUnverifiedEmail);

    // 11. Verified contact change archives old phone and rejects recycled phone belonging to another identity
    const recycledPhoneRes = await apiRequest(
      "POST",
      `/api/v2/identity/${socialIdentityId}/contact-changes`,
      socialKey,
      {
        appUserId: `social-u-${runId}`,
        authorizationReference: freshRef("recycled-phone"),
        expectedContactValue: socialPhone,
        verification: {
          contactType: "phone",
          contactValue: storePhone,
          method: "whatsapp_otp",
          reference: freshRef("wa-recycled"),
          verifiedAt: nowIso(),
        },
      },
    );
    assert.equal(recycledPhoneRes.status, 409);
    assert.equal(recycledPhoneRes.json.code, "CONTACT_RECOVERY_REQUIRED");

    const phoneChangeRes = await apiRequest(
      "POST",
      `/api/v2/identity/${socialIdentityId}/contact-changes`,
      socialKey,
      {
        appUserId: `social-u-${runId}`,
        authorizationReference: freshRef("phone-change"),
        expectedContactValue: socialPhone,
        verification: {
          contactType: "phone",
          contactValue: newSocialPhone,
          method: "whatsapp_otp",
          reference: freshRef("wa-phone-change"),
          verifiedAt: nowIso(),
        },
      },
    );
    assert.equal(phoneChangeRes.status, 200);
    assert.equal(phoneChangeRes.json.identity.currentPhone, newSocialPhone);
    assert.ok((phoneChangeRes.json.identity.previousPhones as string[]).includes(socialPhone));

    // Stale expectedContactValue fails closed with 409
    const staleChangeRes = await apiRequest(
      "POST",
      `/api/v2/identity/${socialIdentityId}/contact-changes`,
      socialKey,
      {
        appUserId: `social-u-${runId}`,
        authorizationReference: freshRef("phone-stale"),
        expectedContactValue: socialPhone,
        verification: {
          contactType: "phone",
          contactValue: `+1202559${Math.floor(1000 + Math.random() * 8999)}`,
          method: "whatsapp_otp",
          reference: freshRef("wa-phone-stale"),
          verifiedAt: nowIso(),
        },
      },
    );
    assert.equal(staleChangeRes.status, 409);
    assert.equal(staleChangeRes.json.code, "CONTACT_CONFLICT");

    // 12. Permanent identity deletion protection & legacy contact mutation guard
    await assert.rejects(
      () => storage.deleteIdentity(storeIdentityId, "test-admin"),
      IdentityPermanentError,
    );

    const legacyPatchRes = await apiRequest("PATCH", `/api/identity/${storeIdentityId}`, storeKey, {
      email: `bypass-${runId}@example.test`,
    });
    assert.equal(legacyPatchRes.status, 409);
    assert.equal(legacyPatchRes.json.code, "AUTHORIZED_IDENTITY_ENDPOINT_REQUIRED");

    // 13. Legacy v1 create assigns a permanent Public ID automatically for new identities
    const legacyCreateRes = await apiRequest("POST", "/api/identity/create", storeKey, {
      appUserId: `legacy-u-${runId}`,
      fullName: "Legacy Member",
      email: `legacy-${runId}@example.test`,
      currentPhone: legacyPhone,
    });
    assert.equal(legacyCreateRes.status, 201);
    const legacyIdentityId = legacyCreateRes.json.identity.id as string;
    createdIdentityIds.push(legacyIdentityId);
    assert.equal(isValidPublicBefiterId(legacyCreateRes.json.identity.publicBefiterId), true);
    assert.equal(legacyCreateRes.json.identity.email, null);
    const legacyLink = legacyCreateRes.json.identity.appLinks.find((l: any) => l.appName === "befiter_store");
    assert.equal(legacyLink.metadata.unverifiedEmail, `legacy-${runId}@example.test`);

    const legacyCreateRetry = await apiRequest("POST", "/api/identity/create", storeKey, {
      appUserId: `legacy-u-${runId}`,
      fullName: "Legacy Member",
      email: `legacy-${runId}@example.test`,
      currentPhone: legacyPhone,
    });
    assert.equal(legacyCreateRetry.status, 200);
    assert.equal(legacyCreateRetry.json.identity.id, legacyIdentityId);
    assert.equal(legacyCreateRetry.json.identity.publicBefiterId, legacyCreateRes.json.identity.publicBefiterId);
    assert.equal(legacyCreateRetry.json.identity.email, null);

    const unverifiedEmailLookup = await apiRequest(
      "GET",
      `/api/identity/lookup?email=${encodeURIComponent(`legacy-${runId}@example.test`)}`,
      socialKey,
    );
    assert.equal(unverifiedEmailLookup.status, 200);
    assert.equal(unverifiedEmailLookup.json.found, false);

    // 13a. Task #43 regression: missing email stays NULL (never quarantine...@befiter.invalid),
    //      verified phone via phone/currentPhone is preserved (never unknown-*), Public ID is assigned,
    //      retries are idempotent, and different appUserIds cannot silently relink.
    const noEmailPhone = `+1202561${Math.floor(1000 + Math.random() * 8999)}`;
    const noEmailAppUserId = `social-no-email-${runId}`;
    const upsertNoEmailRes = await apiRequest("PUT", "/api/identity/upsert", socialKey, {
      appUserId: noEmailAppUserId,
      fullName: "Phone Only Member",
      currentPhone: noEmailPhone,
    });
    assert.equal(upsertNoEmailRes.status, 201);
    const noEmailIdentityId = upsertNoEmailRes.json.identity.id as string;
    const noEmailPublicId = upsertNoEmailRes.json.identity.publicBefiterId as string;
    createdIdentityIds.push(noEmailIdentityId);
    assert.equal(upsertNoEmailRes.json.identity.email, null);
    assert.equal(upsertNoEmailRes.json.identity.currentPhone, noEmailPhone);
    assert.equal(isValidPublicBefiterId(noEmailPublicId), true);

    // Legacy upsert keeps a syntactically valid but unverified email in the
    // caller's app metadata, never in the central email column.
    const upsertEmail = `upsert-unverified-${runId}@example.test`;
    const upsertEmailPhone = `+1202562${Math.floor(1000 + Math.random() * 8999)}`;
    const upsertEmailRes = await apiRequest("PUT", "/api/identity/upsert", socialKey, {
      appUserId: `social-email-${runId}`,
      fullName: "Unverified Email Member",
      phone: upsertEmailPhone,
      email: upsertEmail,
    });
    assert.equal(upsertEmailRes.status, 201);
    const upsertEmailIdentityId = upsertEmailRes.json.identity.id as string;
    const upsertEmailPublicId = upsertEmailRes.json.identity.publicBefiterId as string;
    createdIdentityIds.push(upsertEmailIdentityId);
    assert.equal(upsertEmailRes.json.identity.email, null);
    assert.equal(upsertEmailRes.json.identity.currentPhone, upsertEmailPhone);
    const upsertEmailLink = upsertEmailRes.json.identity.appLinks.find((l: any) => l.appName === "befiter_com");
    assert.equal(upsertEmailLink.metadata.unverifiedEmail, upsertEmail);

    const upsertEmailRetry = await apiRequest("PUT", "/api/identity/upsert", socialKey, {
      appUserId: `social-email-${runId}`,
      fullName: "Unverified Email Member",
      phone: upsertEmailPhone,
      email: upsertEmail,
    });
    assert.equal(upsertEmailRetry.status, 200);
    assert.equal(upsertEmailRetry.json.identity.id, upsertEmailIdentityId);
    assert.equal(upsertEmailRetry.json.identity.publicBefiterId, upsertEmailPublicId);
    assert.equal(upsertEmailRetry.json.identity.email, null);
    assert.equal(
      upsertEmailRetry.json.identity.appLinks.find((l: any) => l.appName === "befiter_com").metadata.unverifiedEmail,
      upsertEmail,
    );

    // Retrying upsert for the same appUserId is idempotent and preserves UUID + Public ID
    const upsertRetryRes = await apiRequest("PUT", "/api/identity/upsert", socialKey, {
      appUserId: noEmailAppUserId,
      fullName: "Phone Only Member",
      phone: noEmailPhone,
    });
    assert.equal(upsertRetryRes.status, 200);
    assert.equal(upsertRetryRes.json.identity.id, noEmailIdentityId);
    assert.equal(upsertRetryRes.json.identity.publicBefiterId, noEmailPublicId);
    assert.equal(upsertRetryRes.json.identity.email, null);
    assert.equal(upsertRetryRes.json.identity.currentPhone, noEmailPhone);

    // Another appUserId in the same app cannot silently relink the existing identity
    const relinkConflictRes = await apiRequest("PUT", "/api/identity/upsert", socialKey, {
      appUserId: `social-other-${runId}`,
      fullName: "Conflicting Member",
      phone: noEmailPhone,
    });
    assert.equal(relinkConflictRes.status, 409);
    assert.equal(relinkConflictRes.json.code, "CONTACT_MATCH_CONFLICT");

    // Email-only create stores currentPhone as NULL (never unknown-*) and assigns a Public ID
    const emailOnlyEmail = `email-only-${runId}@example.test`;
    const emailOnlyCreateRes = await apiRequest("POST", "/api/identity/create", storeKey, {
      appUserId: `store-email-only-${runId}`,
      fullName: "Email Only Member",
      email: emailOnlyEmail,
    });
    assert.equal(emailOnlyCreateRes.status, 201);
    const emailOnlyIdentityId = emailOnlyCreateRes.json.identity.id as string;
    createdIdentityIds.push(emailOnlyIdentityId);
    assert.equal(emailOnlyCreateRes.json.identity.email, null);
    assert.equal(emailOnlyCreateRes.json.identity.currentPhone, null);
    const emailOnlyLink = emailOnlyCreateRes.json.identity.appLinks.find((l: any) => l.appName === "befiter_store");
    assert.equal(emailOnlyLink.metadata.unverifiedEmail, emailOnlyEmail);
    assert.equal(isValidPublicBefiterId(emailOnlyCreateRes.json.identity.publicBefiterId), true);

    // Repeated app-link requests are idempotent, while either unique-key
    // conflict fails closed instead of silently returning a false link.
    const retrySocialUserId = `legacy-social-linked-${runId}`;
    const firstLink = await storage.linkApp(legacyIdentityId, "befiter_com", retrySocialUserId);
    const firstLinkEvents = (await db.select().from(webhookEvents)).filter((event) => {
      if (event.eventType !== "identity.app_linked" || event.createdAt < startedAt) return false;
      const payload = JSON.parse(event.payload);
      return payload.data?.identity?.id === legacyIdentityId
        && payload.data?.app_user_id === retrySocialUserId;
    });
    assert.equal(firstLinkEvents.length, 2);

    const retriedLink = await storage.linkApp(legacyIdentityId, "befiter_com", retrySocialUserId);
    assert.equal(retriedLink.id, firstLink.id);
    const retriedLinkEvents = (await db.select().from(webhookEvents)).filter((event) => {
      if (event.eventType !== "identity.app_linked" || event.createdAt < startedAt) return false;
      const payload = JSON.parse(event.payload);
      return payload.data?.identity?.id === legacyIdentityId
        && payload.data?.app_user_id === retrySocialUserId;
    });
    assert.equal(retriedLinkEvents.length, 2);
    const ensuredSocialUserId = `legacy-social-ensured-${runId}`;
    await storage.ensureAppLink(emailOnlyIdentityId, "befiter_com", ensuredSocialUserId);
    await storage.ensureAppLink(emailOnlyIdentityId, "befiter_com", ensuredSocialUserId);
    const ensuredSocialLinks = await db.select().from(appLinks).where(and(
      eq(appLinks.appName, "befiter_com"),
      eq(appLinks.appUserId, ensuredSocialUserId),
    ));
    assert.equal(ensuredSocialLinks.length, 1);
    assert.equal(ensuredSocialLinks[0].befiterId, emailOnlyIdentityId);
    const ensuredLinkEvents = (await db.select().from(webhookEvents)).filter((event) => {
      if (event.eventType !== "identity.app_linked" || event.createdAt < startedAt) return false;
      const payload = JSON.parse(event.payload);
      return payload.data?.identity?.id === emailOnlyIdentityId
        && payload.data?.app_user_id === ensuredSocialUserId;
    });
    assert.equal(ensuredLinkEvents.length, 2);
    await assert.rejects(
      () => storage.ensureAppLink(legacyIdentityId, "befiter_store", `different-store-user-${runId}`),
      IdentityAssociationConflictError,
    );
    await assert.rejects(
      () => storage.ensureAppLink(emailOnlyIdentityId, "befiter_com", retrySocialUserId),
      IdentityAssociationConflictError,
    );

    // Concurrent retries for one app-local user serialize through identity
    // creation and return the same central UUID and permanent Public ID.
    const concurrentLegacyUserId = `legacy-concurrent-${runId}`;
    const concurrentLegacyPayload = {
      appUserId: concurrentLegacyUserId,
      fullName: "Concurrent Legacy Member",
      email: `concurrent-legacy-${runId}@example.test`,
      currentPhone: `+1202553${Math.floor(1000 + Math.random() * 8999)}`,
    };
    const [legacyConcurrentA, legacyConcurrentB] = await Promise.all([
      apiRequest("POST", "/api/identity/create", storeKey, concurrentLegacyPayload),
      apiRequest("POST", "/api/identity/create", storeKey, concurrentLegacyPayload),
    ]);
    assert.deepEqual([legacyConcurrentA.status, legacyConcurrentB.status].sort(), [200, 201]);
    assert.equal(legacyConcurrentA.json.identity.id, legacyConcurrentB.json.identity.id);
    assert.equal(
      legacyConcurrentA.json.identity.publicBefiterId,
      legacyConcurrentB.json.identity.publicBefiterId,
    );
    assert.equal(isValidPublicBefiterId(legacyConcurrentA.json.identity.publicBefiterId), true);
    const concurrentLegacyIdentityId = legacyConcurrentA.json.identity.id as string;
    createdIdentityIds.push(concurrentLegacyIdentityId);
    const concurrentLinks = await db.select().from(appLinks).where(and(
      eq(appLinks.appName, "befiter_store"),
      eq(appLinks.appUserId, concurrentLegacyUserId),
    ));
    assert.equal(concurrentLinks.length, 1);
    assert.equal(concurrentLinks[0].befiterId, concurrentLegacyIdentityId);
    const concurrentPublicIds = await db.select().from(publicBefiterIds)
      .where(eq(publicBefiterIds.befiterId, concurrentLegacyIdentityId));
    assert.equal(concurrentPublicIds.length, 1);
    const concurrentCreateEvents = (await db.select().from(webhookEvents)).filter((event) => {
      if (event.eventType !== "identity.created" || event.createdAt < startedAt) return false;
      return JSON.parse(event.payload).data?.identity?.id === concurrentLegacyIdentityId;
    });
    assert.equal(concurrentCreateEvents.length, 2);

    // 13b. Admin profile edit on a v2 identity with unchanged email/phone/publicBefiterId succeeds
    //      without logging a spurious publicBefiterId audit entry; changing email is blocked.
    const adminUpdated = await storage.adminUpdateIdentity(
      storeIdentityId,
      {
        fullName: "Approved Bulk Member Edited",
        email: storeBulkRes.json.identity.email,
        currentPhone: storePhone,
        publicBefiterId: storePublicId,
      } as any,
      "test-admin",
    );
    assert.equal(adminUpdated.fullName, "Approved Bulk Member Edited");
    const storeAudit = await storage.getAuditLog(storeIdentityId);
    assert.equal(
      storeAudit.some((row) => row.fieldChanged === "publicBefiterId" && row.appName === "__admin__:test-admin"),
      false,
    );
    await assert.rejects(
      () => storage.adminUpdateIdentity(storeIdentityId, { email: `new-admin-${runId}@example.test` }, "test-admin"),
      IdentityV2RequiredError,
    );

    // 13c. Legacy identity that underwent a Studio handoff still requires approved backfill
    //      and cannot bypass LEGACY_IDENTITY_REVIEW_REQUIRED via handoff authorization rows.
    const legacyHandoffRes = await apiRequest("POST", "/api/v2/identity/link-handoffs", storeKey, {
      befiterId: legacyIdentityId,
      sourceAppUserId: `legacy-u-${runId}`,
      targetApp: "befiter_com",
      targetAppUserId: `legacy-social-${runId}`,
      verification: {
        contactType: "phone",
        contactValue: legacyPhone,
        method: "whatsapp_otp",
        reference: freshRef("legacy-studio-otp"),
        verifiedAt: nowIso(),
      },
    });
    assert.equal(legacyHandoffRes.status, 201);
    const legacyResolveRes = await apiRequest("POST", "/api/v2/identity/resolve", storeKey, {
      flow: "store_approved_bulk",
      appUserId: `legacy-u-${runId}`,
      authorizationReference: freshRef("legacy-resolve-bypass"),
      fullName: "Legacy Member",
      phone: legacyPhone,
    });
    assert.equal(legacyResolveRes.status, 409);
    assert.equal(legacyResolveRes.json.code, "LEGACY_IDENTITY_REVIEW_REQUIRED");

    // 14. Concurrency: simultaneous resolve calls with same authorizationReference create at most one identity
    const concurrentRef = freshRef("concurrent-bulk");
    const concurrentPhone = `+1202554${Math.floor(1000 + Math.random() * 8999)}`;
    const concurrentPayload = {
      flow: "store_approved_bulk",
      appUserId: `store-concurrent-${runId}`,
      authorizationReference: concurrentRef,
      fullName: "Concurrent Member",
      phone: concurrentPhone,
    };
    const [c1, c2] = await Promise.all([
      apiRequest("POST", "/api/v2/identity/resolve", storeKey, concurrentPayload),
      apiRequest("POST", "/api/v2/identity/resolve", storeKey, concurrentPayload),
    ]);
    const statuses = [c1.status, c2.status].sort();
    assert.equal(statuses.includes(201), true);
    const createdConcurrentId = (c1.json.identity?.id ?? c2.json.identity?.id) as string;
    createdIdentityIds.push(createdConcurrentId);
    if (c1.json.identity?.id && c2.json.identity?.id) {
      assert.equal(c1.json.identity.id, c2.json.identity.id);
      assert.equal(c1.json.identity.publicBefiterId, c2.json.identity.publicBefiterId);
    }

    // 15. Verify webhook outbox captured identity.created and identity.app_linked with publicBefiterId
    const events = await db.select().from(webhookEvents);
    const recentEvents = events.filter((e) => e.createdAt >= startedAt);
    const createdEvent = recentEvents.find((e) => {
      if (e.eventType !== "identity.created") return false;
      const parsed = JSON.parse(e.payload);
      return parsed.data?.identity?.id === storeIdentityId;
    });
    assert.ok(createdEvent);
    assert.equal(JSON.parse(createdEvent.payload).data.identity.publicBefiterId, storePublicId);

    const linkedEvent = recentEvents.find((e) => {
      if (e.eventType !== "identity.app_linked") return false;
      const parsed = JSON.parse(e.payload);
      return parsed.data?.identity?.id === storeIdentityId && parsed.data?.app_user_id === studioTargetSocialUserId;
    });
    assert.ok(linkedEvent);
    assert.equal(JSON.parse(linkedEvent.payload).data.identity.publicBefiterId, storePublicId);
  } finally {
    if (createdIdentityIds.length > 0) {
      const allEvents = await db.select().from(webhookEvents);
      const testEventIds = allEvents
        .filter((e) => e.createdAt >= startedAt && createdIdentityIds.some((id) => e.payload.includes(id)))
        .map((e) => e.id);
      if (testEventIds.length > 0) {
        await db.delete(webhookEvents).where(inArray(webhookEvents.id, testEventIds));
      }
      await db.delete(adminAuditLog).where(inArray(adminAuditLog.befiterId, createdIdentityIds));
      await db.delete(identityLinkHandoffs).where(inArray(identityLinkHandoffs.befiterId, createdIdentityIds));
      await db.delete(identityCreationAuthorizations).where(inArray(identityCreationAuthorizations.befiterId, createdIdentityIds));
      await db.delete(contactVerificationChallenges).where(inArray(contactVerificationChallenges.befiterId, createdIdentityIds));
      await db.delete(contactVerifications).where(inArray(contactVerifications.befiterId, createdIdentityIds));
      await db.delete(identityUpdates).where(inArray(identityUpdates.befiterId, createdIdentityIds));
      await db.delete(appLinks).where(inArray(appLinks.befiterId, createdIdentityIds));
      await db.delete(publicBefiterIds).where(inArray(publicBefiterIds.befiterId, createdIdentityIds));
      await db.delete(befiterIds).where(inArray(befiterIds.id, createdIdentityIds));
    }
    if (createdKeyIds.length > 0) {
      await db.delete(apiKeys).where(inArray(apiKeys.id, createdKeyIds));
    }
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await pool.end();
  }
});
