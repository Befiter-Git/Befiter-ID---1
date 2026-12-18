import test from "node:test";
import assert from "node:assert/strict";
import type { ActiveUserProfile } from "@shared/schema";
import type { VerifiedIdentitySyncJobRuntime } from "./verifiedMemberIdentity";

process.env.NODE_ENV = "development";
process.env.BEFITER_ID_URL_DEV = "https://befiter-id-mock.example.invalid";
process.env.BEFITER_ID_API_KEY_DEV = "mock-dev-key";

const {
  attestOnboardingPhone,
  OnboardingPhoneAttestationError,
} = await import("../befiter-id-service");
const {
  syncVerifiedMemberIdentity,
  VerifiedMemberIdentitySyncError,
  processVerifiedIdentitySyncJob,
} = await import("./verifiedMemberIdentity");

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeProfile(overrides: Partial<ActiveUserProfile> = {}): ActiveUserProfile {
  return {
    id: 1,
    userId: 501,
    bio: null,
    profilePhoto: null,
    phone: "+919876543210",
    gender: "male",
    dateOfBirth: "1992-05-10",
    height: 175,
    weight: 72,
    heightUnit: "cm",
    weightUnit: "kg",
    activityLevel: null,
    interests: null,
    fitnessGoals: ["weight_loss"],
    bmi: null,
    fitnessScore: null,
    targetWeight: null,
    currentAge: 34,
    trueAge: null,
    city: "Bengaluru",
    state: null,
    country: "India",
    pincode: null,
    locality: null,
    landmark: null,
    bloodGroup: null,
    occupation: null,
    maritalStatus: null,
    anniversary: null,
    languagePreference: null,
    emergencyContactName: null,
    emergencyContactPhone: null,
    emergencyContactRelationship: null,
    medicalHistory: null,
    injuries: null,
    healthConditions: null,
    befiterIdSyncedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as ActiveUserProfile;
}

async function withMockFetch(
  handler: (url: URL, init?: RequestInit) => Response | Promise<Response>,
  fn: () => Promise<void>,
) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    return handler(url, init);
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("attestOnboardingPhone sends exact contract body, omits Origin/Referer, and verifies read-back", async () => {
  const calls: Array<{ method: string; path: string; body: any; headers: Headers }> = [];
  const identityId = "id-onboarding-001";
  const phone = "+919876543210";

  await withMockFetch((url, init) => {
    const method = init?.method || "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const headers = new Headers(init?.headers);
    calls.push({ method, path: url.pathname, body, headers });

    if (method === "GET" && url.pathname === `/api/identity/${identityId}`) {
      return jsonResponse({
        identity: {
          id: identityId,
          fullName: "Synthetic Member",
          currentPhone: phone,
          appLinks: [{ appName: "befiter_com", appUserId: "501", befiterId: identityId }],
        },
      });
    }
    if (method === "POST" && url.pathname === `/api/identity/${identityId}/contact-verifications`) {
      return jsonResponse({ success: true }, 200);
    }
    if (method === "GET" && url.pathname === "/api/identity/lookup") {
      return jsonResponse({
        found: true,
        matched_by: "phone",
        identity: {
          id: identityId,
          fullName: "Synthetic Member",
          currentPhone: phone,
          appLinks: [{ appName: "befiter_com", appUserId: "501", befiterId: identityId }],
          contact_verification: {
            phone: { verified: true, verified_by_app: "befiter_com", verified_at: "2026-12-17T10:00:00Z" },
          },
          verified_by_app: "befiter_com",
        },
      });
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  }, async () => {
    const result = await attestOnboardingPhone(identityId, 501, "9876543210");
    assert.equal(result.id, identityId);
    assert.equal(result.contact_verification?.phone?.verified, true);
  });

  const postCall = calls.find((c) => c.path.endsWith("/contact-verifications"));
  assert.ok(postCall, "contact-verifications POST must be called");
  assert.deepEqual(postCall.body, {
    contactType: "phone",
    contactValue: phone,
    context: { method: "phone_otp" },
  });
  assert.equal(postCall.headers.get("origin"), null);
  assert.equal(postCall.headers.get("referer"), null);
  assert.equal(postCall.headers.get("x-api-key"), "mock-dev-key");
});

test("attestOnboardingPhone fails closed with conflict when central phone differs", async () => {
  const identityId = "id-mismatch-002";
  let attestationCalled = false;

  await withMockFetch((url, init) => {
    const method = init?.method || "GET";
    if (method === "GET" && url.pathname === `/api/identity/${identityId}`) {
      return jsonResponse({
        identity: {
          id: identityId,
          fullName: "Synthetic Member",
          currentPhone: "+919999999999",
          appLinks: [{ appName: "befiter_com", appUserId: "501", befiterId: identityId }],
        },
      });
    }
    if (url.pathname.endsWith("/contact-verifications")) {
      attestationCalled = true;
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  }, async () => {
    await assert.rejects(
      () => attestOnboardingPhone(identityId, 501, "+919876543210"),
      (err: unknown) => err instanceof OnboardingPhoneAttestationError && err.reason === "conflict",
    );
  });

  assert.equal(attestationCalled, false);
});

test("syncVerifiedMemberIdentity syncs optional email as unverified contact, preserves Store links, and attests phone only", async () => {
  const identityId = "id-store-linked-003";
  const phone = "+919876543210";
  let upsertBody: any = null;
  let attested = false;
  const attestedContacts: Array<{ contactType: string; contactValue: string }> = [];

  await withMockFetch((url, init) => {
    const method = init?.method || "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;

    if (method === "GET" && url.pathname === "/api/identity/lookup") {
      if (url.searchParams.get("email")) {
        return jsonResponse({ found: false });
      }
      return jsonResponse({
        found: true,
        matched_by: "phone",
        identity: {
          id: identityId,
          publicId: "BF-1003",
          fullName: "Studio Member",
          currentPhone: phone,
          appLinks: attested
            ? [
                { appName: "befiter_store", appUserId: "store-client-77", befiterId: identityId },
                { appName: "befiter_com", appUserId: "501", befiterId: identityId },
              ]
            : [
                { appName: "befiter_store", appUserId: "store-client-77", befiterId: identityId },
              ],
          ...(attested
            ? {
                contact_verification: {
                  phone: { verified: true, verified_by_app: "befiter_com", verified_at: "2026-12-17T10:00:00Z" },
                },
                verified_by_app: "befiter_com",
              }
            : {}),
        },
      });
    }
    if (method === "PUT" && url.pathname === "/api/identity/upsert") {
      upsertBody = body;
      return jsonResponse({ identity: { id: identityId } });
    }
    if (method === "GET" && url.pathname === `/api/identity/${identityId}`) {
      return jsonResponse({
        identity: {
          id: identityId,
          publicId: "BF-1003",
          fullName: "Studio Member",
          currentPhone: phone,
          appLinks: [
            { appName: "befiter_store", appUserId: "store-client-77", befiterId: identityId },
            { appName: "befiter_com", appUserId: "501", befiterId: identityId },
          ],
        },
      });
    }
    if (method === "POST" && url.pathname === `/api/identity/${identityId}/contact-verifications`) {
      attested = true;
      attestedContacts.push({ contactType: body?.contactType, contactValue: body?.contactValue });
      return jsonResponse({ success: true });
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  }, async () => {
    const resultId = await syncVerifiedMemberIdentity(
      {
        id: 501,
        firstName: "Studio",
        lastName: "Member",
        email: "optional-unverified@example.com",
        phone,
        befiterId: null,
        deletionVerificationMethod: "phone",
      },
      makeProfile({ phone }),
      identityId,
    );
    assert.equal(resultId, identityId);
  });

  assert.equal(upsertBody?.phone, phone);
  assert.equal(upsertBody?.email, "optional-unverified@example.com", "Optional email should sync to BeFiter.ID as an unverified contact");
  assert.equal(attested, true);
  assert.deepEqual(attestedContacts, [{ contactType: "phone", contactValue: phone }]);
});

test("syncVerifiedMemberIdentity blocks central phone overwrite on conflict and blocks unverified phones", async () => {
  let networkCalls = 0;

  await withMockFetch(() => {
    networkCalls += 1;
    return jsonResponse({ found: false });
  }, async () => {
    await assert.rejects(
      () =>
        syncVerifiedMemberIdentity(
          {
            id: 501,
            firstName: "Unverified",
            lastName: "User",
            email: "u@example.com",
            phone: null,
            befiterId: null,
            deletionVerificationMethod: "email",
          },
          makeProfile({ phone: "+919876543210" }),
        ),
      (err: unknown) => err instanceof VerifiedMemberIdentitySyncError && err.reason === "conflict",
    );
  });
  assert.equal(networkCalls, 0, "Unverified phone must fail before any BeFiter.id request");

  let upsertCalled = false;
  await withMockFetch((url, init) => {
    const method = init?.method || "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (method === "GET" && url.pathname === "/api/identity/lookup") {
      if (url.searchParams.get("email")) {
        return jsonResponse({
          found: true,
          matched_by: "email",
          identity: {
            id: "id-other-phone",
            currentPhone: "+919111111111",
            appLinks: [{ appName: "befiter_store", appUserId: "store-99", befiterId: "id-other-phone" }],
          },
        });
      }
      return jsonResponse({ found: false });
    }
    if (url.pathname === "/api/identity/upsert") {
      upsertCalled = true;
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  }, async () => {
    await assert.rejects(
      () =>
        syncVerifiedMemberIdentity(
          {
            id: 501,
            firstName: "Conflict",
            lastName: "User",
            email: "existing@example.com",
            phone: "+919876543210",
            befiterId: null,
            deletionVerificationMethod: "phone",
          },
          makeProfile({ phone: "+919876543210" }),
        ),
      (err: unknown) => err instanceof VerifiedMemberIdentitySyncError && err.reason === "conflict",
    );
  });
  assert.equal(upsertCalled, false, "Conflict must not call upsert or overwrite central phone");
});

test("deferred signup sync never auto-links a Store identity without the required Social setup", async () => {
  const identityId = "id-store-signup-guard-004";
  let upsertCalled = false;

  await withMockFetch((url, init) => {
    const method = init?.method || "GET";
    if (method === "GET" && url.pathname === "/api/identity/lookup") {
      if (url.searchParams.get("email")) return jsonResponse({ found: false });
      return jsonResponse({
        found: true,
        matched_by: "phone",
        identity: {
          id: identityId,
          fullName: "Store Member",
          currentPhone: "+919876543210",
          appLinks: [{ appName: "befiter_store", appUserId: "store-user-004", befiterId: identityId }],
        },
      });
    }
    if (method === "PUT" && url.pathname === "/api/identity/upsert") {
      upsertCalled = true;
      return jsonResponse({ identity: { id: identityId } });
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  }, async () => {
    await assert.rejects(
      () => syncVerifiedMemberIdentity(
        {
          id: 504,
          firstName: "New",
          lastName: "Social Member",
          email: "new-member@example.invalid",
          phone: "+919876543210",
          befiterId: null,
          deletionVerificationMethod: "phone",
        },
        makeProfile({ userId: 504, phone: "+919876543210" }),
      ),
      (err: unknown) => err instanceof VerifiedMemberIdentitySyncError && err.reason === "conflict",
    );
  });

  assert.equal(upsertCalled, false, "a deferred retry must not bypass Store's Social setup gate");
});

test("syncVerifiedMemberIdentity allows safe idempotent retry with same appUserId after transient failure", async () => {
  const identityId = "id-retry-004";
  const phone = "+919876543210";
  let attempt = 0;
  let attested = false;
  const upsertUserIds: string[] = [];

  await withMockFetch((url, init) => {
    const method = init?.method || "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;

    if (method === "GET" && url.pathname === "/api/identity/lookup") {
      if (!attested) return jsonResponse({ found: false });
      return jsonResponse({
        found: true,
        matched_by: "phone",
        identity: {
          id: identityId,
          fullName: "Retry Member",
          currentPhone: phone,
          appLinks: [{ appName: "befiter_com", appUserId: "501", befiterId: identityId }],
          contact_verification: {
            phone: { verified: true, verified_by_app: "befiter_com", verified_at: "2026-12-17T10:05:00Z" },
          },
          verified_by_app: "befiter_com",
        },
      });
    }
    if (method === "PUT" && url.pathname === "/api/identity/upsert") {
      upsertUserIds.push(String(body.appUserId));
      return jsonResponse({ identity: { id: identityId } });
    }
    if (method === "GET" && url.pathname === `/api/identity/${identityId}`) {
      return jsonResponse({
        identity: {
          id: identityId,
          fullName: "Retry Member",
          currentPhone: phone,
          appLinks: [{ appName: "befiter_com", appUserId: "501", befiterId: identityId }],
        },
      });
    }
    if (method === "POST" && url.pathname === `/api/identity/${identityId}/contact-verifications`) {
      attempt += 1;
      if (attempt === 1) {
        return jsonResponse({ error: "temporary outage" }, 503);
      }
      attested = true;
      return jsonResponse({ success: true });
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  }, async () => {
    const user = {
      id: 501,
      firstName: "Retry",
      lastName: "Member",
      email: null,
      phone,
      befiterId: null,
      deletionVerificationMethod: "phone",
    };
    const profile = makeProfile({ phone });

    await assert.rejects(
      () => syncVerifiedMemberIdentity(user, profile, undefined, { enqueueOnUnavailable: false }),
      (err: unknown) => err instanceof VerifiedMemberIdentitySyncError && err.reason === "unavailable",
    );

    const syncedId = await syncVerifiedMemberIdentity(user, profile);
    assert.equal(syncedId, identityId);
  });

  assert.deepEqual(upsertUserIds, ["501", "501"]);
});

test("durable identity retry recovers after outage and persists the exact UUID for the same local user", async () => {
  const userId = 90501;
  const identityId = "central-retry-identity-90501";
  const phone = "+919876543210";
  const user = {
    id: userId,
    firstName: "Retry",
    lastName: "Member",
    email: null,
    phone,
    befiterId: null,
    deletionVerificationMethod: "phone",
    userType: "active-user",
    isActive: true,
  } as any;
  let attempts = 0;
  const calls: string[] = [];
  let persisted: { userId: number; identityId: string } | null = null;
  const retries: Array<{ userId: number; retryCount: number; reason: string }> = [];
  const completed: number[] = [];
  const runtime: VerifiedIdentitySyncJobRuntime = {
    loadUser: async (id) => id === userId ? user : undefined,
    loadProfile: async (id) => id === userId ? makeProfile({ userId, phone }) : undefined,
    sync: async (currentUser) => {
      calls.push(String(currentUser.id));
      attempts++;
      if (attempts === 1) throw new VerifiedMemberIdentitySyncError("unavailable");
      return identityId;
    },
    persist: async (id, centralId) => {
      persisted = { userId: id, identityId: centralId };
      return true;
    },
    complete: async (id) => { completed.push(id); },
    retry: async (id, _lease, retryCount, reason) => {
      retries.push({ userId: id, retryCount, reason });
    },
    block: async () => assert.fail("temporary outage must remain retryable"),
    discard: async () => assert.fail("active user must not be discarded"),
  };

  await processVerifiedIdentitySyncJob(
    { userId, retryCount: 0, leaseOwner: "lease-1" },
    runtime,
  );
  assert.deepEqual(retries, [{
    userId, retryCount: 0, reason: "identity_service_unavailable",
  }]);
  assert.equal(persisted, null);

  await processVerifiedIdentitySyncJob(
    { userId, retryCount: 1, leaseOwner: "lease-2" },
    runtime,
  );
  assert.deepEqual(calls, [String(userId), String(userId)]);
  assert.deepEqual(persisted, { userId, identityId });
  assert.deepEqual(completed, [userId]);
});

test("durable identity retry blocks conflicting associations and unverified phone changes", async () => {
  const userId = 90502;
  const phone = "+919876543210";
  const user = {
    id: userId,
    firstName: "Conflict",
    lastName: "Member",
    email: null,
    phone,
    befiterId: "central-existing-identity",
    deletionVerificationMethod: "phone",
    userType: "active-user",
    isActive: true,
  } as any;
  const blocked: Array<{ userId: number; reason: string }> = [];
  let syncCalls = 0;
  let persistCalls = 0;
  const base: VerifiedIdentitySyncJobRuntime = {
    loadUser: async () => user,
    loadProfile: async () => makeProfile({ userId, phone }),
    sync: async () => {
      syncCalls++;
      throw new VerifiedMemberIdentitySyncError("conflict");
    },
    persist: async () => { persistCalls++; return true; },
    complete: async () => assert.fail("conflicting association must not complete"),
    retry: async () => assert.fail("conflicting association must not retry"),
    block: async (id, _lease, reason) => { blocked.push({ userId: id, reason }); },
    discard: async () => assert.fail("active user must not be discarded"),
  };

  await processVerifiedIdentitySyncJob({ userId, retryCount: 0, leaseOwner: "lease-3" }, base);
  assert.deepEqual(blocked, [{ userId, reason: "identity_conflict" }]);
  assert.equal(persistCalls, 0);

  blocked.length = 0;
  const userWithNoLink = { ...user, befiterId: null };
  const alreadyOwnedRuntime = {
    ...base,
    loadUser: async () => userWithNoLink,
    sync: async () => "central-shared-identity",
    persist: async () => false,
    findIdentityOwner: async () => 101,
    checkIdentityDeletion: async () => "clear" as const,
  };
  await processVerifiedIdentitySyncJob(
    { userId, retryCount: 0, leaseOwner: "lease-5" },
    alreadyOwnedRuntime,
  );
  assert.deepEqual(blocked, [{ userId, reason: "identity_link_conflict" }]);

  blocked.length = 0;
  const mismatchedRuntime = {
    ...base,
    sync: async () => { syncCalls++; return "unexpected-identity"; },
    loadProfile: async () => makeProfile({ userId, phone: "+919999999999" }),
  };
  await processVerifiedIdentitySyncJob(
    { userId, retryCount: 0, leaseOwner: "lease-4" },
    mismatchedRuntime,
  );
  assert.deepEqual(blocked, [{ userId, reason: "verified_phone_unavailable" }]);
  assert.equal(syncCalls, 1, "a phone mismatch must not reach central identity resolution");
  assert.equal(persistCalls, 0);

  blocked.length = 0;
  syncCalls = 0;
  const currentUser = {
    ...user,
    befiterId: null,
    updatedAt: new Date("2026-12-18T10:00:00.000Z"),
  };
  const snapshotRuntime = {
    ...base,
    loadUser: async () => currentUser,
    loadProfile: async () => makeProfile({
      userId,
      phone,
      updatedAt: new Date("2026-12-18T10:00:00.000Z"),
    }),
  };
  await processVerifiedIdentitySyncJob({
    userId,
    retryCount: 0,
    leaseOwner: "lease-6",
    userUpdatedAtSnapshot: new Date("2026-12-18T09:00:00.000Z"),
    profileUpdatedAtSnapshot: new Date("2026-12-18T09:00:00.000Z"),
  }, snapshotRuntime);
  assert.deepEqual(blocked, [{ userId, reason: "verified_identity_state_changed" }]);
  assert.equal(syncCalls, 0, "a changed account snapshot must not reuse the earlier OTP authorization");
});
