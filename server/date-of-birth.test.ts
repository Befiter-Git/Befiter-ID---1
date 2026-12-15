import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import bcrypt from "bcryptjs";
import express from "express";
import { eq, inArray } from "drizzle-orm";
import {
  apiKeys,
  appLinks,
  befiterIds,
  contactVerificationChallenges,
  contactVerifications,
  identityUpdates,
  isValidDateOfBirth,
  webhookEvents,
} from "@shared/schema";
import { db, pool } from "./db";
import { registerRoutes } from "./routes";
import {
  DATE_OF_BIRTH_CHANGE_TTL_MS,
  dateOfBirthUpdateRequestSchema,
  isDateOfBirthApp,
  socialDobChangeRequiresOtp,
} from "./date-of-birth";
import { signWebhookPayload } from "./webhook-publisher";
import { normalizeWebhookTimestamp } from "./webhook-schedule";

const today = new Date("2026-12-15T12:00:00.000Z");

test("DOB validation accepts real past calendar dates only", () => {
  assert.equal(isValidDateOfBirth("2000-02-29", today), true);
  assert.equal(isValidDateOfBirth("2026-12-15", today), true);
  assert.equal(isValidDateOfBirth("2001-02-29", today), false);
  assert.equal(isValidDateOfBirth("2026-13-01", today), false);
  assert.equal(isValidDateOfBirth("2026-12-16", today), false);
  assert.equal(isValidDateOfBirth("", today), false);
});

test("only Store and Social are allowed DOB writers", () => {
  assert.equal(isDateOfBirthApp("befiter_store"), true);
  assert.equal(isDateOfBirthApp("befiter_com"), true);
  assert.equal(isDateOfBirthApp("other_app"), false);
  assert.equal(isDateOfBirthApp(undefined), false);
});

test("Social requires a fresh OTP only when changing an existing DOB", () => {
  assert.equal(socialDobChangeRequiresOtp("befiter_com", null, "1990-01-01"), false);
  assert.equal(socialDobChangeRequiresOtp("befiter_com", "1990-01-01", "1990-01-01"), false);
  assert.equal(socialDobChangeRequiresOtp("befiter_com", "1990-01-01", "1991-01-01"), true);
  assert.equal(socialDobChangeRequiresOtp("befiter_store", "1990-01-01", "1991-01-01"), false);
  assert.equal(DATE_OF_BIRTH_CHANGE_TTL_MS, 10 * 60 * 1000);
});

test("DOB update contract requires a compare-and-set value and rejects client OTP claims", () => {
  const base = {
    appUserId: "social-user-1",
    dateOfBirth: "1990-01-01",
    expectedDateOfBirth: null,
  };
  assert.equal(dateOfBirthUpdateRequestSchema.safeParse(base).success, true);
  assert.equal(dateOfBirthUpdateRequestSchema.safeParse({
    ...base,
    dateOfBirth: "2099-01-01",
  }).success, false);
  assert.equal(dateOfBirthUpdateRequestSchema.safeParse({
    ...base,
    dateOfBirth: "",
  }).success, false);
  assert.equal(dateOfBirthUpdateRequestSchema.safeParse({
    ...base,
    otpVerified: true,
  }).success, false);
});

test("Store audit context distinguishes CRM approval from brand OTP approval", () => {
  const base = {
    appUserId: "store-user-1",
    dateOfBirth: "1990-01-01",
    expectedDateOfBirth: null,
  };
  assert.equal(dateOfBirthUpdateRequestSchema.safeParse({
    ...base,
    storeAuthorization: {
      actorRole: "crm_super_admin",
      authorizationReference: "crm-audit-123456",
    },
  }).success, true);
  assert.equal(dateOfBirthUpdateRequestSchema.safeParse({
    ...base,
    storeAuthorization: {
      actorRole: "brand_super_admin",
      authorizationReference: "brand-audit-123456",
      brandId: "brand-1",
      otpReference: "otp-audit-123456",
    },
  }).success, true);
  assert.equal(dateOfBirthUpdateRequestSchema.safeParse({
    ...base,
    storeAuthorization: {
      actorRole: "brand_super_admin",
      authorizationReference: "brand-audit-123456",
      brandId: "brand-1",
    },
  }).success, false);
});

test("webhook scheduling normalizes database timestamp strings to Date values", () => {
  const iso = "2026-12-15T12:00:00.000Z";
  assert.equal(normalizeWebhookTimestamp(iso)?.toISOString(), iso);
  assert.equal(normalizeWebhookTimestamp(new Date(iso))?.toISOString(), iso);
  assert.equal(normalizeWebhookTimestamp(null), undefined);
  assert.throws(
    () => normalizeWebhookTimestamp("not-a-timestamp"),
    /Invalid webhook retry timestamp/,
  );
});

test("end-to-end DOB workflow: Social, Store, unauthorized callers, validation, conflicts, audit, and signed webhooks", async () => {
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

  try {
    const socialKey = await createTestApiKey("befiter_com");
    const storeKey = await createTestApiKey("befiter_store");
    const otherKey = await createTestApiKey("third_party_app");

    const runId = randomUUID().slice(0, 8);
    const email = `dob-sync-${runId}@example.invalid`;
    const phone = `+1202555${Math.floor(1000 + Math.random() * 8999)}`;
    const socialUserId = `social-dob-${runId}`;
    const storeUserId = `store-dob-${runId}`;

    // 1. Create an identity without DOB via Store, and link Social
    const createRes = await apiRequest("POST", "/api/identity/create", storeKey, {
      appUserId: storeUserId,
      fullName: "Synthetic DOB Member",
      email,
      currentPhone: phone,
    });
    assert.equal(createRes.status, 201);
    const befiterId = createRes.json.identity.id as string;
    createdIdentityIds.push(befiterId);
    assert.equal(createRes.json.identity.dateOfBirth, null);

    const linkRes = await apiRequest("POST", `/api/identity/${befiterId}/link`, socialKey, {
      appUserId: socialUserId,
      email,
      phone,
    });
    assert.equal(linkRes.status, 201);

    // 2. Unauthorized app cannot update DOB
    const unauthAppRes = await apiRequest("POST", `/api/identity/${befiterId}/date-of-birth`, otherKey, {
      appUserId: "other-1",
      dateOfBirth: "1991-04-12",
      expectedDateOfBirth: null,
    });
    assert.equal(unauthAppRes.status, 403);
    assert.equal(unauthAppRes.json.code, "APP_NOT_ALLOWED");

    // 3. Browser-origin request is rejected
    const browserRes = await apiRequest(
      "POST",
      `/api/identity/${befiterId}/date-of-birth`,
      socialKey,
      { appUserId: socialUserId, dateOfBirth: "1991-04-12", expectedDateOfBirth: null },
      { Origin: "https://befiter.com" },
    );
    assert.equal(browserRes.status, 403);
    assert.equal(browserRes.json.code, "SERVER_TO_SERVER_ONLY");

    // 4. Invalid, future, and blank dates are rejected
    for (const badDob of ["2025-02-29", "2099-01-01", "", "12-04-1991"]) {
      const badRes = await apiRequest("POST", `/api/identity/${befiterId}/date-of-birth`, socialKey, {
        appUserId: socialUserId,
        dateOfBirth: badDob,
        expectedDateOfBirth: null,
      });
      assert.equal(badRes.status, 422);
    }

    // 5. First-time DOB entry from Social without OTP succeeds
    const firstDobRes = await apiRequest("POST", `/api/identity/${befiterId}/date-of-birth`, socialKey, {
      appUserId: socialUserId,
      dateOfBirth: "1991-04-12",
      expectedDateOfBirth: null,
    });
    assert.equal(firstDobRes.status, 200);
    assert.equal(firstDobRes.json.changed, true);
    assert.equal(firstDobRes.json.identity.dateOfBirth, "1991-04-12");

    // 6. Blank DOB on generic PATCH must never clear existing DOB
    const blankPatchRes = await apiRequest("PATCH", `/api/identity/${befiterId}`, socialKey, {
      city: "Bengaluru",
      dateOfBirth: "",
    });
    assert.equal(blankPatchRes.status, 200);
    assert.equal(blankPatchRes.json.identity.city, "Bengaluru");
    assert.equal(blankPatchRes.json.identity.dateOfBirth, "1991-04-12");

    // 7. Generic PATCH with a different DOB is blocked
    const bypassPatchRes = await apiRequest("PATCH", `/api/identity/${befiterId}`, socialKey, {
      dateOfBirth: "1992-05-15",
    });
    assert.equal(bypassPatchRes.status, 409);
    assert.equal(bypassPatchRes.json.code, "DOB_UPDATE_REQUIRES_AUTHORIZED_ENDPOINT");

    // 8. Existing DOB change from Social WITHOUT OTP is rejected
    const noOtpRes = await apiRequest("POST", `/api/identity/${befiterId}/date-of-birth`, socialKey, {
      appUserId: socialUserId,
      dateOfBirth: "1992-05-15",
      expectedDateOfBirth: "1991-04-12",
    });
    assert.equal(noOtpRes.status, 403);
    assert.equal(noOtpRes.json.code, "DOB_OTP_REQUIRED");

    // 9. Conflict: stale expectedDateOfBirth is rejected and logged in audit history
    const conflictRes = await apiRequest("POST", `/api/identity/${befiterId}/date-of-birth`, storeKey, {
      appUserId: storeUserId,
      dateOfBirth: "1993-06-20",
      expectedDateOfBirth: "1980-01-01",
      storeAuthorization: {
        actorRole: "crm_super_admin",
        authorizationReference: `crm-conflict-${runId}`,
      },
    });
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.json.code, "DOB_CONFLICT");

    // 10. Existing DOB change from Social WITH verified email OTP succeeds and consumes attestation
    const emailOtpRef = `dob-email-otp-${randomUUID()}`;
    const emailAttestRes = await apiRequest("POST", `/api/identity/${befiterId}/contact-verifications`, socialKey, {
      contactType: "email",
      contactValue: email,
      context: {
        method: "email_otp",
        reference: emailOtpRef,
        purpose: "date_of_birth_change",
        subjectAppUserId: socialUserId,
      },
    });
    assert.equal(emailAttestRes.status, 201);
    assert.equal(emailAttestRes.json.date_of_birth_attestation.reference, emailOtpRef);

    const socialEmailChangeRes = await apiRequest("POST", `/api/identity/${befiterId}/date-of-birth`, socialKey, {
      appUserId: socialUserId,
      dateOfBirth: "1992-05-15",
      expectedDateOfBirth: "1991-04-12",
      attestationReference: emailOtpRef,
    });
    assert.equal(socialEmailChangeRes.status, 200);
    assert.equal(socialEmailChangeRes.json.changed, true);
    assert.equal(socialEmailChangeRes.json.identity.dateOfBirth, "1992-05-15");

    // Replay of consumed OTP attestation is rejected
    const replayRes = await apiRequest("POST", `/api/identity/${befiterId}/date-of-birth`, socialKey, {
      appUserId: socialUserId,
      dateOfBirth: "1993-01-01",
      expectedDateOfBirth: "1992-05-15",
      attestationReference: emailOtpRef,
    });
    assert.equal(replayRes.status, 409);
    assert.equal(replayRes.json.code, "DOB_ATTESTATION_USED");

    // 11. Existing DOB change from Social WITH verified WhatsApp OTP succeeds
    const waOtpRef = `dob-whatsapp-otp-${randomUUID()}`;
    const waAttestRes = await apiRequest("POST", `/api/identity/${befiterId}/contact-verifications`, socialKey, {
      contactType: "phone",
      contactValue: phone,
      context: {
        method: "whatsapp_otp",
        reference: waOtpRef,
        purpose: "date_of_birth_change",
        subjectAppUserId: socialUserId,
      },
    });
    assert.equal(waAttestRes.status, 201);

    const socialWaChangeRes = await apiRequest("POST", `/api/identity/${befiterId}/date-of-birth`, socialKey, {
      appUserId: socialUserId,
      dateOfBirth: "1992-08-20",
      expectedDateOfBirth: "1992-05-15",
      attestationReference: waOtpRef,
    });
    assert.equal(socialWaChangeRes.status, 200);
    assert.equal(socialWaChangeRes.json.identity.dateOfBirth, "1992-08-20");

    // 12. Store updates: CRM Super Admin (no OTP) and Brand Super Admin (with OTP + brandId)
    const storeNoAuthRes = await apiRequest("POST", `/api/identity/${befiterId}/date-of-birth`, storeKey, {
      appUserId: storeUserId,
      dateOfBirth: "1990-03-10",
      expectedDateOfBirth: "1992-08-20",
    });
    assert.equal(storeNoAuthRes.status, 403);
    assert.equal(storeNoAuthRes.json.code, "STORE_AUTHORIZATION_REQUIRED");

    const storeCrmRes = await apiRequest("POST", `/api/identity/${befiterId}/date-of-birth`, storeKey, {
      appUserId: storeUserId,
      dateOfBirth: "1990-03-10",
      expectedDateOfBirth: "1992-08-20",
      storeAuthorization: {
        actorRole: "crm_super_admin",
        authorizationReference: `crm-auth-${runId}`,
      },
    });
    assert.equal(storeCrmRes.status, 200);
    assert.equal(storeCrmRes.json.identity.dateOfBirth, "1990-03-10");

    const storeBrandRes = await apiRequest("POST", `/api/identity/${befiterId}/date-of-birth`, storeKey, {
      appUserId: storeUserId,
      dateOfBirth: "1990-09-25",
      expectedDateOfBirth: "1990-03-10",
      storeAuthorization: {
        actorRole: "brand_super_admin",
        authorizationReference: `brand-auth-${runId}`,
        brandId: "brand-42",
        otpReference: `brand-otp-${runId}`,
      },
    });
    assert.equal(storeBrandRes.status, 200);
    assert.equal(storeBrandRes.json.identity.dateOfBirth, "1990-09-25");

    // 13. Audit history includes Social, Store, authorization context, and conflict record
    const auditRows = await db.select().from(identityUpdates)
      .where(eq(identityUpdates.befiterId, befiterId));
    assert.ok(auditRows.some(r => r.appName === "befiter_com" && r.fieldChanged === "dateOfBirth" && r.newValue === "1991-04-12"));
    assert.ok(auditRows.some(r => r.appName === "befiter_com" && r.fieldChanged === "dateOfBirth.authorization" && r.newValue?.includes("whatsapp_otp")));
    assert.ok(auditRows.some(r => r.appName === "befiter_store" && r.fieldChanged === "dateOfBirth.authorization" && r.newValue?.includes("brand_super_admin_otp")));
    assert.ok(auditRows.some(r => r.appName === "befiter_store" && r.fieldChanged === "dateOfBirth.conflict" && r.oldValue === "1991-04-12"));

    // 14. Signed webhook delivery & exact BeFiter ID matching for Store
    const recentWebhooks = await db.select().from(webhookEvents)
      .where(eq(webhookEvents.eventType, "identity.updated"));
    const matchingStoreEvents = recentWebhooks
      .filter((row) => row.destination === "store" && row.createdAt >= startedAt)
      .map((row) => ({ row, parsed: JSON.parse(row.payload) }))
      .filter(({ parsed }) => parsed.data?.befiter_id === befiterId && parsed.data?.dateOfBirth === "1990-09-25");

    assert.equal(matchingStoreEvents.length, 1);
    const { row: storeWebhookRow, parsed: envelope } = matchingStoreEvents[0];
    assert.equal(envelope.event_type, "identity.updated");
    assert.equal(envelope.data.befiter_id, befiterId);
    assert.equal(envelope.data.dateOfBirth, "1990-09-25");
    assert.equal(envelope.data.identity.id, befiterId);
    assert.equal(envelope.data.identity.dateOfBirth, "1990-09-25");
    assert.deepEqual(envelope.data.changed_fields, ["dateOfBirth"]);

    // Verify HMAC-SHA256 signature matches Store's verification formula
    const testSecret = "test-webhook-secret-for-verification";
    const signed = signWebhookPayload(storeWebhookRow.payload, testSecret, "1765800000");
    const expectedSig = createHmac("sha256", testSecret)
      .update(`1765800000.${storeWebhookRow.payload}`)
      .digest("hex");
    assert.equal(signed.header, `v1,t=1765800000,sig=${expectedSig}`);

    // 15. Lookup still works and returns the canonical DOB
    const lookupRes = await apiRequest(
      "GET",
      `/api/identity/lookup?email=${encodeURIComponent(email)}`,
      socialKey,
    );
    assert.equal(lookupRes.status, 200);
    assert.equal(lookupRes.json.found, true);
    assert.equal(lookupRes.json.identity.id, befiterId);
    assert.equal(lookupRes.json.identity.dateOfBirth, "1990-09-25");
  } finally {
    httpServer.closeAllConnections();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    if (createdIdentityIds.length > 0) {
      await db.delete(contactVerificationChallenges).where(inArray(contactVerificationChallenges.befiterId, createdIdentityIds));
      await db.delete(contactVerifications).where(inArray(contactVerifications.befiterId, createdIdentityIds));
      await db.delete(identityUpdates).where(inArray(identityUpdates.befiterId, createdIdentityIds));
      await db.delete(appLinks).where(inArray(appLinks.befiterId, createdIdentityIds));
      await db.delete(befiterIds).where(inArray(befiterIds.id, createdIdentityIds));
      const allHooks = await db.select({ id: webhookEvents.id, payload: webhookEvents.payload }).from(webhookEvents);
      const testHookIds = allHooks
        .filter((h) => createdIdentityIds.some((id) => h.payload.includes(id)))
        .map((h) => h.id);
      if (testHookIds.length > 0) {
        await db.delete(webhookEvents).where(inArray(webhookEvents.id, testHookIds));
      }
    }
    if (createdKeyIds.length > 0) {
      await db.delete(apiKeys).where(inArray(apiKeys.id, createdKeyIds));
    }
    await pool.end();
  }
});
