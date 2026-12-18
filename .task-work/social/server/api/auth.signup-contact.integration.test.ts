import assert from "node:assert/strict";
import crypto from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import test from "node:test";
import { CURRENT_TERMS_VERSION } from "@shared/constants/terms";
import { deriveAgeFromDateOfBirth } from "@shared/utils/date-of-birth";

test("regular signup creates a session and supports phone recovery", {
  skip: process.env.RUN_SIGNUP_CONTACT_DEV_TESTS !== "1",
  timeout: 60_000,
}, async (t) => {
  assert.equal(process.env.NODE_ENV, "development");

  const envKeys = [
    "NODE_ENV",
    "BEFITER_ID_URL",
    "BEFITER_ID_API_KEY",
    "BEFITER_ID_URL_DEV",
    "BEFITER_ID_API_KEY_DEV",
    "BEFITER_STORE_URL",
    "BEFITER_S2S_KEY",
    "BEFITER_STORE_S2S_KEY",
    "RESEND_BEFITER_COM_KEY",
    "WABA_CONNECT_BASE_URL",
    "WABA_CONNECT_LICENSE_NUMBER",
    "WABA_CONNECT_API_KEY",
    "WABA_CONNECT_OTP_TEMPLATE",
  ] as const;
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  const createdUserIds: number[] = [];
  const otpKeys: string[] = [];
  const cleanupEmails: string[] = [];
  const identityDirectory = new Map<string, Record<string, any>>();
  const identitiesById = new Map<string, Record<string, any>>();
  const identitiesByAppUserId = new Map<string, Record<string, any>>();
  const upsertPayloads: Record<string, any>[] = [];
  const phoneAttestations: Record<string, any>[] = [];
  let failNextUpsert = false;
  let failIdentityLookups = false;
  const wabaSendContacts: string[] = [];
  const wabaSendCodes = new Map<string, string>();
  let centralDobWrites = 0;
  let server: Server | undefined;
  let localOrigin = "";
  const email = `signup-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}@example.invalid`;
  const duplicateEmail = `duplicate-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}@example.invalid`;
  cleanupEmails.push(email, duplicateEmail);
  let emailAndPhone = "";
  let phoneOnly = "";
  let existingIdentityPhone = "";
  let retryPhone = "";
  let deferredSignupPhone = "";
  let storeMemberPhone = "";

  const { db, pool } = await import("../db");
  const schema = await import("@shared/schema");
  const { eq, inArray, sql } = await import("drizzle-orm");
  let storage: typeof import("../storage").storage;

  try {
    process.env.NODE_ENV = "test";
    process.env.BEFITER_ID_URL = "https://identity.signup-test.invalid";
    process.env.BEFITER_ID_API_KEY = "synthetic-test-key";
    process.env.BEFITER_STORE_URL = "";
    process.env.BEFITER_S2S_KEY = "";
    process.env.BEFITER_STORE_S2S_KEY = "";
    process.env.RESEND_BEFITER_COM_KEY = "";
    process.env.WABA_CONNECT_BASE_URL = "https://waba.signup-test.invalid";
    process.env.WABA_CONNECT_LICENSE_NUMBER = "synthetic-license";
    process.env.WABA_CONNECT_API_KEY = "synthetic-api-key";
    process.env.WABA_CONNECT_OTP_TEMPLATE = "synthetic-otp-template";
    ({ storage } = await import("../storage"));

    const target = await db.execute(sql`
      SELECT current_database() AS database_name, current_schema() AS schema_name
    `);
    assert.equal(target.rows[0]?.database_name, "heliumdb", "signup fixtures must use the development database");
    assert.equal(target.rows[0]?.schema_name, "public");

    const existingIdentityEmail = `existing-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}@example.invalid`;
    cleanupEmails.push(existingIdentityEmail);
    existingIdentityPhone = `+1202555${String(crypto.randomInt(1000, 9999))}`;
    const existingIdentity: Record<string, any> = {
      id: `central-existing-${crypto.randomUUID()}`,
      publicId: `BF-EXISTING-${crypto.randomUUID().slice(0, 8)}`,
      fullName: "Synthetic Existing Identity",
      email: existingIdentityEmail,
      currentPhone: existingIdentityPhone,
      dateOfBirth: null,
      contact_verification: {
        email: { verified: false },
        phone: { verified: false },
      },
      appLinks: [{ appName: "synthetic_partner", appUserId: `partner-${crypto.randomUUID()}` }],
    };
    identitiesById.set(existingIdentity.id, existingIdentity);
    identityDirectory.set(existingIdentityEmail, existingIdentity);
    identityDirectory.set(existingIdentityPhone, existingIdentity);

    const { registerAuthRoutes } = await import("./auth");
    const express = (await import("express")).default;
    const app = express();
    app.use(express.json());
    registerAuthRoutes(app);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    localOrigin = `http://127.0.0.1:${address.port}`;

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), localOrigin);
      if (url.origin === localOrigin) return originalFetch(input, init);
      // Never allow a route under test to contact a real provider.
      if (url.hostname.includes("resend")) {
        return Response.json({ id: "synthetic-test-message" }, { status: 200 });
      }
      if (url.hostname === "waba.signup-test.invalid") {
        if (url.pathname === "/api/accountvalidity.php") {
          return Response.json({ success: true }, { status: 200 });
        }
        if (url.pathname === "/api/sendtemplate.php") {
          const contact = url.searchParams.get("Contact") || "";
          const code = url.searchParams.get("Param") || "";
          assert.match(code, /^\d{6}$/, "mocked WhatsApp request must carry a six-digit OTP");
          wabaSendContacts.push(contact);
          wabaSendCodes.set(contact, code);
          return Response.json({ success: true }, { status: 200 });
        }
        throw new Error(`Unexpected synthetic WhatsApp request: ${url.pathname}`);
      }
      assert.equal(url.hostname, "identity.signup-test.invalid", "never contact a real identity provider");
      if (url.pathname === "/api/identity/upsert" && init?.method === "PUT") {
        assert.ok(new Headers(init.headers).get("x-api-key"), "identity upsert must include server authentication");
        const payload = JSON.parse(String(init.body || "{}"));
        const appUserId = String(payload.appUserId);
        upsertPayloads.push(payload);
        if (failNextUpsert) {
          failNextUpsert = false;
          return Response.json({ error: "Synthetic identity service outage" }, { status: 503 });
        }
        let identity = identityDirectory.get(payload.phone) ||
          (payload.email ? identityDirectory.get(payload.email) : undefined);
        if (!identity) {
          identity = {
            id: `central-synthetic-${appUserId}`,
            publicId: `BF-SYN-${appUserId}`,
            fullName: payload.fullName,
            email: payload.email,
            currentPhone: payload.phone,
            dateOfBirth: null,
            contact_verification: {},
            appLinks: [],
          };
        } else {
          assert.equal(payload.phone, identity.currentPhone, "verified signup must not replace a central phone");
          if (payload.email && identity.email) {
            assert.equal(identity.email, payload.email, "upsert must not overwrite an existing central email");
          } else if (payload.email) {
            identity.email = payload.email;
          }
          identity.fullName = payload.fullName;
        }
        const nonSocialLinks = (identity.appLinks || []).filter((link: any) => link.appName !== "befiter_com");
        const existingSocialLinks = (identity.appLinks || []).filter((link: any) => link.appName === "befiter_com");
        assert.ok(existingSocialLinks.every((link: any) => String(link.appUserId) === appUserId),
          "upsert must not replace a different Social app link");
        identity.appLinks = [
          ...nonSocialLinks,
          ...existingSocialLinks.filter((link: any) => String(link.appUserId) !== appUserId),
          { appName: "befiter_com", appUserId },
        ];
        identitiesById.set(identity.id, identity);
        identitiesByAppUserId.set(appUserId, identity);
        if (payload.email) identityDirectory.set(payload.email, identity);
        if (payload.phone) identityDirectory.set(payload.phone, identity);
        return Response.json({ identity });
      }
      const phoneAttestationPath = url.pathname.match(/^\/api\/identity\/([^/]+)\/contact-verifications$/);
      if (phoneAttestationPath && init?.method === "POST") {
        assert.ok(new Headers(init.headers).get("x-api-key"), "phone attestation must be server-authenticated");
        const identityId = decodeURIComponent(phoneAttestationPath[1]);
        const identity = identitiesById.get(identityId);
        assert.ok(identity, "phone attestation must target a known central identity");
        const payload = JSON.parse(String(init.body || "{}"));
        assert.equal(payload.contactType, "phone");
        assert.equal(payload.contactValue, identity.currentPhone);
        assert.deepEqual(payload.context, { method: "phone_otp" });
        const socialLinks = identity.appLinks.filter((link: any) => link.appName === "befiter_com");
        assert.equal(socialLinks.length, 1, "attested identity must already have one Social app link");
        assert.equal(identitiesByAppUserId.get(String(socialLinks[0].appUserId)), identity);
        phoneAttestations.push({ identityId, ...payload });
        identity.contact_verification = {
          ...identity.contact_verification,
          phone: { verified: true, verified_by_app: "befiter_com" },
        };
        identity.verified_by_app = "befiter_com";
        return Response.json({ success: true });
      }
      const dobPath = url.pathname.match(/^\/api\/identity\/([^/]+)\/date-of-birth$/);
      if (dobPath) {
        assert.ok(new Headers(init?.headers).get("x-api-key"), "DOB updates must include server authentication");
        const identity = identitiesById.get(decodeURIComponent(dobPath[1]));
        if (!identity) return Response.json({ found: false }, { status: 404 });
        const payload = JSON.parse(String(init?.body || "{}"));
        if ((identity.dateOfBirth ?? null) !== payload.expectedDateOfBirth) {
          return Response.json({ code: "DOB_CONFLICT" }, { status: 409 });
        }
        identity.dateOfBirth = payload.dateOfBirth;
        centralDobWrites++;
        return Response.json({ success: true });
      }
      if (url.pathname === "/api/identity/lookup") {
        if (failIdentityLookups) {
          return Response.json({ error: "Synthetic identity service outage" }, { status: 503 });
        }
        const contact = url.searchParams.get("email") || url.searchParams.get("phone") || "";
        const identity = identityDirectory.get(contact);
        return identity
          ? Response.json({
              found: true,
              identity,
              contact_verification: identity.contact_verification || {},
              matched_by: url.searchParams.has("email") ? "email" : "phone",
            })
          : Response.json({ found: false }, { status: 404 });
      }
      const identityPath = url.pathname.match(/^\/api\/identity\/([^/]+)$/);
      if (identityPath) {
        assert.ok(new Headers(init?.headers).get("x-api-key"), "identity reads must include server authentication");
        const identity = identitiesById.get(decodeURIComponent(identityPath[1]));
        return identity
          ? Response.json({ identity })
          : Response.json({ found: false }, { status: 404 });
      }
      return Response.json({ found: false }, { status: 404 });
    }) as typeof fetch;

    const post = async (path: string, body: unknown, sessionToken?: string) => {
      const response = await originalFetch(`${localOrigin}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "user-agent": "Synthetic signup integration",
          "x-befiter-platform": "capacitor",
          ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
        },
        body: JSON.stringify(body),
      });
      return { response, body: await response.json() as Record<string, any> };
    };
    const get = async (path: string) => {
      const response = await originalFetch(`${localOrigin}${path}`, { cache: "no-store" });
      return { response, body: await response.json() as Record<string, any> };
    };
    const seedOtp = async (key: string, code: string) => {
      otpKeys.push(key);
      await storage.createLoginOtp(key, code, new Date(Date.now() + 5 * 60_000));
    };
    const requestPhoneOtp = async (phone: string) => {
      const request = await post("/api/auth/phone/request-otp", { phone, purpose: "signup" });
      assert.equal(request.response.status, 200, JSON.stringify(request.body));
      const contact = phone.replace(/^\+/, "");
      const code = wabaSendCodes.get(contact);
      assert.ok(code, "mocked WhatsApp delivery must capture the synthetic OTP");
      assert.ok(await storage.getLoginOtp(`phone:${phone}`, code),
        "phone OTP must be persisted before it is delivered");
      otpKeys.push(`phone:${phone}`);
      return { request, code };
    };
    const verifyPhoneOtp = async (phone: string, code: string) => post("/api/auth/phone/verify-otp", {
      phone,
      code,
      purpose: "signup",
    });

    for (let attempt = 0; attempt < 50; attempt++) {
      const first = String((crypto.randomInt(0, 9000) + attempt) % 9000 + 1000);
      const second = String((Number(first) - 999) % 9000 + 1000);
      const candidateEmailAndPhone = `+1202555${first}`;
      const candidatePhoneOnly = `+1202555${second}`;
      const candidateExistingIdentityPhone = `+1202555${crypto.randomInt(1000, 9999)}`;
      if (
        candidateEmailAndPhone !== candidatePhoneOnly &&
        candidateExistingIdentityPhone !== candidateEmailAndPhone &&
        candidateExistingIdentityPhone !== candidatePhoneOnly &&
        (await storage.getUsersByPhone(candidateEmailAndPhone)).length === 0 &&
        (await storage.getUsersByPhone(candidatePhoneOnly)).length === 0 &&
        (await storage.getUsersByPhone(candidateExistingIdentityPhone)).length === 0
      ) {
        emailAndPhone = candidateEmailAndPhone;
        phoneOnly = candidatePhoneOnly;
        existingIdentityPhone = candidateExistingIdentityPhone;
        break;
      }
    }
    assert.ok(emailAndPhone && phoneOnly, "synthetic phone numbers must not already belong to Social accounts");
    identityDirectory.delete(existingIdentity.currentPhone);
    existingIdentity.currentPhone = existingIdentityPhone;
    identityDirectory.set(existingIdentityPhone, existingIdentity);
    const emailPassword = "SignupPass1!";
    const phonePassword = "PhonePass2@";

    assert.equal(await storage.getUserByEmail(email), undefined);

    const beforeUnverifiedAttemptUpserts = upsertPayloads.length;
    await seedOtp(email, "173201");
    const emailVerification = await post("/api/auth/verify-otp", { email, code: "173201" });
    assert.equal(emailVerification.response.status, 200);
    assert.equal(emailVerification.body.needsSignup, true);
    assert.ok(emailVerification.body.otpToken);

    const unverifiedPhoneSignup = await post("/api/auth/register", {
      email,
      phone: emailAndPhone,
      password: emailPassword,
      fullName: "Synthetic Email Signup",
      userType: "active-user",
      otpToken: emailVerification.body.otpToken,
      hasAgreedToTerms: true,
      dateOfBirth: "1995-01-01",
    });
    assert.equal(unverifiedPhoneSignup.response.status, 400);
    assert.match(unverifiedPhoneSignup.body.message, /verify your phone with whatsapp/i);
    assert.equal(upsertPayloads.length, beforeUnverifiedAttemptUpserts,
      "an email OTP must not create or link a central identity when phone OTP is missing");
    assert.equal(identitiesByAppUserId.size, 0, "an unverified phone must not receive a Social app link");
    assert.equal(await storage.getUserByEmail(email), undefined);
    assert.equal(identityDirectory.has(email), false);
    assert.equal(identityDirectory.has(emailAndPhone), false);
    assert.equal(phoneAttestations.length, 0);

    const signupOtp = await requestPhoneOtp(emailAndPhone);
    assert.equal(wabaSendContacts.at(-1), emailAndPhone.replace(/^\+/, ""),
      "WhatsApp OTP delivery must target the normalized phone");
    const signupPhoneVerification = await verifyPhoneOtp(emailAndPhone, signupOtp.code);
    assert.equal(signupPhoneVerification.response.status, 200, JSON.stringify(signupPhoneVerification.body));
    assert.equal(signupPhoneVerification.body.needsSignup, true);
    assert.ok(signupPhoneVerification.body.phoneOtpToken);

    const emailSignup = await post("/api/auth/register", {
      email,
      phone: emailAndPhone,
      password: emailPassword,
      fullName: "Synthetic Email Signup",
      userType: "active-user",
      phoneOtpToken: signupPhoneVerification.body.phoneOtpToken,
      hasAgreedToTerms: true,
      height: 170,
      weight: 70,
      heightUnit: "cm",
      weightUnit: "kg",
      dateOfBirth: "1995-01-01",
      gender: "prefer-not-to-say",
    });
    assert.equal(emailSignup.response.status, 201, JSON.stringify(emailSignup.body));
    assert.equal(emailSignup.body.user.hasAgreedToTerms, true);
    const emailUserId = emailSignup.body.user.id as number;
    createdUserIds.push(emailUserId);
    const emailIdentity = identitiesByAppUserId.get(String(emailUserId));
    assert.equal(emailIdentity?.email, email, "optional email must sync as a contact");
    assert.equal(emailIdentity?.contact_verification?.email?.verified, undefined,
      "optional email must not be marked verified");
    assert.equal(emailIdentity?.contact_verification?.phone?.verified, true);
    assert.equal(emailIdentity?.contact_verification?.phone?.verified_by_app, "befiter_com");
    assert.equal(phoneAttestations.length, 1);
    assert.deepEqual(phoneAttestations[0], {
      identityId: emailIdentity?.id,
      contactType: "phone",
      contactValue: emailAndPhone,
      context: { method: "phone_otp" },
    });
    assert.equal(upsertPayloads.at(-1)?.email, email,
      "new identity upsert must include optional email as unverified");
    assert.equal(emailIdentity?.dateOfBirth, "1995-01-01", "direct signup must save DOB centrally");
    assert.deepEqual(emailIdentity?.appLinks, [{ appName: "befiter_com", appUserId: String(emailUserId) }]);
    assert.ok(emailIdentity?.publicId, "new central identity must receive a public BeFiter ID");
    assert.equal(
      emailSignup.body.user.currentAge,
      deriveAgeFromDateOfBirth("1995-01-01"),
      "signup age must be derived from DOB",
    );
    assert.equal(emailIdentity?.appLinks[0]?.appName, "befiter_com");

    const existingEmailCheck = await get(`/api/auth/check-email/${encodeURIComponent(email)}`);
    assert.equal(existingEmailCheck.response.status, 200);
    assert.equal(existingEmailCheck.body.status, "has-account");
    const existingPhoneCheck = await get(`/api/auth/check-phone/${encodeURIComponent(emailAndPhone)}`);
    assert.equal(existingPhoneCheck.response.status, 200);
    assert.equal(existingPhoneCheck.body.status, "has-account");

    const existingIdentityId = existingIdentity.id;
    const existingIdentityPublicId = existingIdentity.publicId;
    const existingIdentityLinks = structuredClone(existingIdentity.appLinks);
    const existingOtp = await requestPhoneOtp(existingIdentityPhone);
    const existingOtpVerification = await verifyPhoneOtp(existingIdentityPhone, existingOtp.code);
    assert.equal(existingOtpVerification.response.status, 200, JSON.stringify(existingOtpVerification.body));
    const existingIdentitySignup = await post("/api/auth/register", {
      email: existingIdentityEmail,
      phone: existingIdentityPhone,
      password: "ExistingPass7!",
      fullName: "Synthetic Existing Identity",
      userType: "active-user",
      phoneOtpToken: existingOtpVerification.body.phoneOtpToken,
      hasAgreedToTerms: true,
      dateOfBirth: "1994-04-05",
      gender: "prefer-not-to-say",
    });
    assert.equal(existingIdentitySignup.response.status, 201, JSON.stringify(existingIdentitySignup.body));
    const existingIdentityUserId = existingIdentitySignup.body.user.id as number;
    createdUserIds.push(existingIdentityUserId);
    assert.equal(existingIdentitySignup.body.user.identitySyncPending, false);
    assert.equal(existingIdentity.publicId, existingIdentityPublicId, "existing public BeFiter ID must be preserved");
    assert.equal(existingIdentity.id, existingIdentityId, "existing central UUID must not be replaced");
    const [existingLinkedUser] = await db.select({ befiterId: schema.users.befiterId })
      .from(schema.users)
      .where(eq(schema.users.id, existingIdentityUserId));
    assert.equal(existingLinkedUser.befiterId, existingIdentityId,
      "Social account must link to the existing central UUID");
    assert.equal(existingIdentity.email, existingIdentityEmail, "existing central email must not be overwritten");
    assert.deepEqual(existingIdentity.contact_verification.email, { verified: false },
      "existing email verification state must remain unchanged");
    assert.equal(existingIdentity.contact_verification.phone.verified, true);
    assert.equal(existingIdentity.contact_verification.phone.verified_by_app, "befiter_com");
    assert.deepEqual(existingIdentity.appLinks, [
      ...existingIdentityLinks,
      { appName: "befiter_com", appUserId: String(existingIdentityUserId) },
    ], "existing app links must remain and the exact Social link must be added");
    assert.equal(phoneAttestations.at(-1)?.identityId, existingIdentity.id);
    assert.equal(phoneAttestations.at(-1)?.contactValue, existingIdentityPhone);
    assert.equal(upsertPayloads.at(-1)?.email, undefined,
      "existing central email must not be sent as an overwrite");

    const existingSocialRoute = await post("/api/auth/signup-route", { email, phone: emailAndPhone });
    assert.equal(existingSocialRoute.response.status, 200);
    assert.equal(existingSocialRoute.body.route, "social-sign-in");
    assert.equal(existingSocialRoute.body.identifier, email);

    const existingEmailOnlyRoute = await post("/api/auth/signup-route", { email });
    assert.equal(existingEmailOnlyRoute.response.status, 200);
    assert.equal(existingEmailOnlyRoute.body.route, "social-sign-in");
    const existingPhoneOnlyRoute = await post("/api/auth/signup-route", { phone: emailAndPhone });
    assert.equal(existingPhoneOnlyRoute.response.status, 200);
    assert.equal(existingPhoneOnlyRoute.body.route, "social-sign-in");

    const emailWithNewPhoneRoute = await post("/api/auth/signup-route", { email, phone: phoneOnly });
    assert.equal(emailWithNewPhoneRoute.response.status, 409);
    assert.equal(emailWithNewPhoneRoute.body.code, "CONTACTS_DO_NOT_MATCH");
    assert.equal(
      emailWithNewPhoneRoute.body.message,
      "Email and phone don't match one account. Correct them or use new contact details.",
    );
    const newEmailWithExistingPhoneRoute = await post("/api/auth/signup-route", {
      email: `unlinked-${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}@example.invalid`,
      phone: emailAndPhone,
    });
    assert.equal(newEmailWithExistingPhoneRoute.response.status, 409);
    assert.equal(newEmailWithExistingPhoneRoute.body.code, "CONTACTS_DO_NOT_MATCH");

    const existingStoreIdentity = {
      id: identitiesByAppUserId.get(String(emailUserId))?.id,
      publicId: emailIdentity?.publicId,
      fullName: "Synthetic Existing Studio Member",
      email,
      currentPhone: emailAndPhone,
      dateOfBirth: "1995-01-01",
      contact_verification: emailIdentity?.contact_verification,
      appLinks: [
        { appName: "befiter_store", appUserId: `store-client-${crypto.randomUUID()}` },
        { appName: "befiter_com", appUserId: String(emailUserId) },
      ],
    };
    assert.ok(existingStoreIdentity.id);
    identitiesById.set(existingStoreIdentity.id!, existingStoreIdentity);
    identityDirectory.set(email, existingStoreIdentity);
    identityDirectory.set(emailAndPhone, existingStoreIdentity);
    const existingStoreRoute = await post("/api/auth/signup-route", { email, phone: emailAndPhone });
    assert.equal(existingStoreRoute.response.status, 200, JSON.stringify(existingStoreRoute.body));
    assert.equal(existingStoreRoute.body.route, "studio-member");
    assert.equal(existingStoreRoute.body.identifier, emailAndPhone);
    assert.equal(existingStoreRoute.body.firstTime, false);
    assert.equal(existingStoreRoute.body.returningStudioCompletionRequired, true);

    const storeMemberEmail = `store-${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}@example.invalid`;
    cleanupEmails.push(storeMemberEmail);
    for (let attempt = 0; attempt < 50; attempt++) {
      const candidate = `+1202555${crypto.randomInt(1000, 9999)}`;
      if ((await storage.getUsersByPhone(candidate)).length === 0 &&
          candidate !== emailAndPhone && candidate !== phoneOnly && candidate !== existingIdentityPhone) {
        storeMemberPhone = candidate;
        break;
      }
    }
    assert.ok(storeMemberPhone, "Store fixture needs an unused phone");
    assert.equal((await storage.getUsersByPhone(storeMemberPhone)).length, 0);
    const storeIdentity = {
      id: `synthetic-store-${crypto.randomUUID()}`,
      publicId: `BF-STORE-${crypto.randomUUID().slice(0, 8)}`,
      fullName: "Synthetic Studio Member",
      email: storeMemberEmail,
      currentPhone: storeMemberPhone,
      contact_verification: { phone: { verified: false }, email: { verified: false } },
      appLinks: [{ appName: "befiter_store", appUserId: `store-client-${crypto.randomUUID()}` }],
    };
    identitiesById.set(storeIdentity.id, storeIdentity);
    identityDirectory.set(storeMemberEmail, storeIdentity);
    identityDirectory.set(storeMemberPhone, storeIdentity);
    const firstTimeStoreRoute = await post("/api/auth/signup-route", {
      email: storeMemberEmail,
      phone: storeMemberPhone,
    });
    assert.equal(firstTimeStoreRoute.response.status, 200);
    assert.equal(firstTimeStoreRoute.body.route, "studio-member");
    assert.equal(firstTimeStoreRoute.body.identifier, storeMemberPhone);
    assert.equal(firstTimeStoreRoute.body.firstTime, true);

    const storePhoneOnlyRoute = await post("/api/auth/signup-route", { phone: storeMemberPhone });
    assert.equal(storePhoneOnlyRoute.response.status, 200);
    assert.equal(storePhoneOnlyRoute.body.route, "studio-member");
    assert.equal(storePhoneOnlyRoute.body.identifier, storeMemberPhone);

    const storeEmailOnlyRoute = await post("/api/auth/signup-route", { email: storeMemberEmail });
    assert.equal(storeEmailOnlyRoute.response.status, 409);
    assert.equal(storeEmailOnlyRoute.body.code, "STUDIO_PHONE_REQUIRED");
    assert.equal(storeEmailOnlyRoute.body.identifier, undefined);

    const storeIdentityBeforeDirectSignup = structuredClone(storeIdentity);
    const upsertsBeforeStoreBlock = upsertPayloads.length;
    const storeSignupOtp = await requestPhoneOtp(storeMemberPhone);
    const storeSignupOtpVerification = await verifyPhoneOtp(storeMemberPhone, storeSignupOtp.code);
    assert.equal(storeSignupOtpVerification.response.status, 200, JSON.stringify(storeSignupOtpVerification.body));
    const accidentalSocialSignup = await post("/api/auth/register", {
      email: storeMemberEmail,
      phone: storeMemberPhone,
      password: "StoreDirect8!",
      fullName: storeIdentity.fullName,
      userType: "active-user",
      phoneOtpToken: storeSignupOtpVerification.body.phoneOtpToken,
      hasAgreedToTerms: true,
      dateOfBirth: "1995-01-01",
    });
    assert.equal(accidentalSocialSignup.response.status, 409);
    assert.equal(accidentalSocialSignup.body.code, "STUDIO_SETUP_REQUIRED");
    assert.equal(await storage.getUserByEmail(storeMemberEmail), undefined);
    assert.equal(upsertPayloads.length, upsertsBeforeStoreBlock,
      "a Store-linked identity must not be linked through direct Social signup");
    assert.deepEqual(storeIdentity, storeIdentityBeforeDirectSignup,
      "blocked direct signup must preserve the Store UUID, public ID, verification state and app link");

    const partlyMatchedRoute = await post("/api/auth/signup-route", {
      email: `unmatched-${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}@example.invalid`,
      phone: storeMemberPhone,
    });
    assert.equal(partlyMatchedRoute.response.status, 409);
    assert.equal(partlyMatchedRoute.body.code, "CONTACTS_DO_NOT_MATCH");
    assert.equal(
      partlyMatchedRoute.body.message,
      "Email and phone don't match one account. Correct them or use new contact details.",
    );

    const differentStoreIdentity = {
      id: `synthetic-store-${crypto.randomUUID()}`,
      fullName: "Another Synthetic Studio Member",
      email: `other-${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}@example.invalid`,
      currentPhone: `+1202555${String(crypto.randomInt(1000, 9999))}`,
      appLinks: [{ appName: "befiter_store", appUserId: `store-client-${crypto.randomUUID()}` }],
    };
    identityDirectory.set(differentStoreIdentity.email, differentStoreIdentity);
    identityDirectory.set(differentStoreIdentity.currentPhone, differentStoreIdentity);
    const mismatchedStoreRoute = await post("/api/auth/signup-route", {
      email: storeMemberEmail,
      phone: differentStoreIdentity.currentPhone,
    });
    assert.equal(mismatchedStoreRoute.response.status, 409);
    assert.equal(mismatchedStoreRoute.body.code, "CONTACTS_DO_NOT_MATCH");
    assert.equal(
      mismatchedStoreRoute.body.message,
      "Email and phone don't match one account. Correct them or use new contact details.",
    );

    const regularSignupRoute = await post("/api/auth/signup-route", {
      email: `regular-${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}@example.invalid`,
    });
    assert.equal(regularSignupRoute.response.status, 200);
    assert.equal(regularSignupRoute.body.route, "regular-sign-up");

    await seedOtp(duplicateEmail, "173204");
    const seededDuplicateEmailVerification = await post("/api/auth/verify-otp", {
      email: duplicateEmail,
      code: "173204",
    });
    assert.equal(seededDuplicateEmailVerification.response.status, 200);
    assert.ok(seededDuplicateEmailVerification.body.otpToken);
    const duplicateOtp = await requestPhoneOtp(emailAndPhone);
    const duplicatePhoneVerification = await verifyPhoneOtp(emailAndPhone, duplicateOtp.code);
    assert.equal(duplicatePhoneVerification.response.status, 200);
    const upsertsBeforeDuplicate = upsertPayloads.length;
    const duplicatePhoneSignup = await post("/api/auth/register", {
      email: duplicateEmail,
      phone: emailAndPhone,
      password: "DuplicatePass4!",
      fullName: "Duplicate Phone Signup",
      userType: "active-user",
      phoneOtpToken: duplicatePhoneVerification.body.phoneOtpToken,
      hasAgreedToTerms: true,
      dateOfBirth: "1995-01-01",
    });
    assert.equal(duplicatePhoneSignup.response.status, 409);
    assert.match(duplicatePhoneSignup.body.message, /phone number.*sign in/i);
    assert.equal(upsertPayloads.length, upsertsBeforeDuplicate, "duplicate phone must not create or link a central identity");
    assert.equal(await storage.getUserByEmail(duplicateEmail), undefined);

    const phoneSignupOtp = await requestPhoneOtp(phoneOnly);
    const phoneVerification = await verifyPhoneOtp(phoneOnly, phoneSignupOtp.code);
    assert.equal(phoneVerification.response.status, 200);
    assert.equal(phoneVerification.body.needsSignup, true);
    assert.ok(phoneVerification.body.phoneOtpToken);

    const phoneSignup = await post("/api/auth/register", {
      phone: phoneOnly,
      password: phonePassword,
      fullName: "Synthetic Phone Signup",
      userType: "active-user",
      phoneOtpToken: phoneVerification.body.phoneOtpToken,
      hasAgreedToTerms: true,
      heightUnit: "cm",
      weightUnit: "kg",
      dateOfBirth: "1995-01-01",
      gender: "prefer-not-to-say",
    });
    assert.equal(phoneSignup.response.status, 201, JSON.stringify(phoneSignup.body));
    assert.equal(phoneSignup.body.user.hasAgreedToTerms, true);
    const phoneUserId = phoneSignup.body.user.id as number;
    createdUserIds.push(phoneUserId);
    const phoneIdentity = identitiesByAppUserId.get(String(phoneUserId));
    assert.equal(phoneIdentity?.dateOfBirth, "1995-01-01", "phone-only signup must save DOB centrally");
    assert.equal(phoneIdentity?.email, undefined);
    assert.equal(phoneIdentity?.contact_verification?.phone?.verified, true);
    assert.equal(phoneIdentity?.contact_verification?.email?.verified, undefined);
    assert.deepEqual(phoneIdentity?.appLinks, [{ appName: "befiter_com", appUserId: String(phoneUserId) }]);
    assert.equal(phoneAttestations.at(-1)?.contactValue, phoneOnly);
    assert.equal(upsertPayloads.at(-1)?.email, undefined, "phone-only signup must not invent or sync an email");
    assert.equal(centralDobWrites, 3, "all successful direct signup paths must sync DOB centrally");

    const retryEmail = `retry-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}@example.invalid`;
    cleanupEmails.push(retryEmail);
    retryPhone = "";
    for (let attempt = 0; attempt < 50; attempt++) {
      const candidate = `+1202555${crypto.randomInt(1000, 9999)}`;
      if ((await storage.getUsersByPhone(candidate)).length === 0 &&
          candidate !== emailAndPhone && candidate !== phoneOnly && candidate !== existingIdentityPhone) {
        retryPhone = candidate;
        break;
      }
    }
    assert.ok(retryPhone, "retry fixture needs an unused phone");
    const retryOtp = await requestPhoneOtp(retryPhone);
    const retryVerification = await verifyPhoneOtp(retryPhone, retryOtp.code);
    assert.equal(retryVerification.response.status, 200);
    const attestationsBeforeRetryableSignup = phoneAttestations.length;
    failNextUpsert = true;
    const retrySignup = await post("/api/auth/register", {
      email: retryEmail,
      phone: retryPhone,
      password: "RetrySignup8!",
      fullName: "Synthetic Retry Signup",
      userType: "active-user",
      phoneOtpToken: retryVerification.body.phoneOtpToken,
      hasAgreedToTerms: true,
      dateOfBirth: "1992-05-06",
    });
    assert.equal(retrySignup.response.status, 201, JSON.stringify(retrySignup.body));
    const retryUserId = retrySignup.body.user.id as number;
    createdUserIds.push(retryUserId);
    assert.equal(retrySignup.body.user.identitySyncPending, true);
    assert.equal(retrySignup.body.user.identitySyncConflict, false);
    assert.equal(await storage.getUserByEmail(retryEmail).then(user => user?.befiterId), null);
    const [durableIdentityRetry] = await db.select()
      .from(schema.verifiedIdentitySyncJobs)
      .where(eq(schema.verifiedIdentitySyncJobs.userId, retryUserId));
    assert.equal(durableIdentityRetry?.status, "pending",
      "a transient identity outage must leave a durable retry for the same local user");
    assert.equal(phoneAttestations.length, attestationsBeforeRetryableSignup,
      "failed upsert must not attest phone or create a central app link");

    const sendCountBeforeIdentityRetry = wabaSendContacts.length;
    const identityRetry = await post("/api/auth/identity-sync/retry", {}, retrySignup.body.sessionToken);
    assert.equal(identityRetry.response.status, 200, JSON.stringify(identityRetry.body));
    assert.equal(identityRetry.body.success, true);
    assert.equal(identityRetry.body.befiterId, `central-synthetic-${retryUserId}`);
    assert.equal(wabaSendContacts.length, sendCountBeforeIdentityRetry,
      "identity-sync retry must not send another WhatsApp OTP");
    const retriedIdentity = identitiesByAppUserId.get(String(retryUserId));
    const [linkedRetryUser] = await db.select({ befiterId: schema.users.befiterId })
      .from(schema.users)
      .where(eq(schema.users.id, retryUserId));
    assert.equal(linkedRetryUser.befiterId, `central-synthetic-${retryUserId}`,
      "identity-sync retry must persist the central UUID locally");
    assert.equal(retriedIdentity?.contact_verification?.phone?.verified, true);
    assert.equal(retriedIdentity?.contact_verification?.email?.verified, undefined);
    assert.equal(retriedIdentity?.email, retryEmail);
    assert.deepEqual(retriedIdentity?.appLinks, [{ appName: "befiter_com", appUserId: String(retryUserId) }]);
    assert.equal(phoneAttestations.length, attestationsBeforeRetryableSignup + 1);
    assert.equal(centralDobWrites, 4, "identity retry must complete the pending central DOB sync");

    const deferredSignupEmail = `deferred-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}@example.invalid`;
    cleanupEmails.push(deferredSignupEmail);
    for (let attempt = 0; attempt < 50; attempt++) {
      const candidate = `+1202555${crypto.randomInt(1000, 9999)}`;
      if ((await storage.getUsersByPhone(candidate)).length === 0 &&
          candidate !== emailAndPhone && candidate !== phoneOnly &&
          candidate !== existingIdentityPhone && candidate !== retryPhone) {
        deferredSignupPhone = candidate;
        break;
      }
    }
    assert.ok(deferredSignupPhone, "deferred signup fixture needs an unused phone");
    const deferredOtp = await requestPhoneOtp(deferredSignupPhone);
    const deferredVerification = await verifyPhoneOtp(deferredSignupPhone, deferredOtp.code);
    assert.equal(deferredVerification.response.status, 200);
    failIdentityLookups = true;
    const deferredSignup = await post("/api/auth/register", {
      email: deferredSignupEmail,
      phone: deferredSignupPhone,
      password: "DeferredSignup9!",
      fullName: "Synthetic Deferred Signup",
      userType: "active-user",
      phoneOtpToken: deferredVerification.body.phoneOtpToken,
      hasAgreedToTerms: true,
      dateOfBirth: "1993-06-07",
    });
    failIdentityLookups = false;
    assert.equal(deferredSignup.response.status, 201, JSON.stringify(deferredSignup.body));
    const deferredUserId = deferredSignup.body.user.id as number;
    createdUserIds.push(deferredUserId);
    assert.equal(deferredSignup.body.user.identitySyncPending, true);
    assert.equal(deferredSignup.body.user.identitySyncConflict, false);
    assert.equal(identitiesByAppUserId.has(String(deferredUserId)), false,
      "an ID outage must not create a speculative central link");
    const [deferredUserBeforeRetry] = await db.select({ befiterId: schema.users.befiterId })
      .from(schema.users)
      .where(eq(schema.users.id, deferredUserId));
    assert.equal(deferredUserBeforeRetry.befiterId, null);
    const [deferredJob] = await db.select()
      .from(schema.verifiedIdentitySyncJobs)
      .where(eq(schema.verifiedIdentitySyncJobs.userId, deferredUserId));
    assert.equal(deferredJob?.status, "pending",
      "signup must queue durable identity resolution for the same local user");

    const deferredSendCount = wabaSendContacts.length;
    const deferredRetry = await post("/api/auth/identity-sync/retry", {}, deferredSignup.body.sessionToken);
    assert.equal(deferredRetry.response.status, 200, JSON.stringify(deferredRetry.body));
    assert.equal(deferredRetry.body.success, true);
    assert.equal(deferredRetry.body.befiterId, `central-synthetic-${deferredUserId}`);
    assert.equal(wabaSendContacts.length, deferredSendCount,
      "identity recovery must not request another phone OTP");
    const [linkedDeferredUser] = await db.select({ befiterId: schema.users.befiterId })
      .from(schema.users)
      .where(eq(schema.users.id, deferredUserId));
    assert.equal(linkedDeferredUser.befiterId, `central-synthetic-${deferredUserId}`,
      "recovery must save the exact UUID for the same Social user");
    assert.equal(upsertPayloads.at(-1)?.appUserId, String(deferredUserId));
    assert.equal(centralDobWrites, 5, "recovered signup must complete the pending central DOB sync");

    for (const userId of createdUserIds) {
      const [user] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
      assert.equal(user.termsAgreedVersion, CURRENT_TERMS_VERSION);
      assert.equal(
        (await db.select().from(schema.termsAgreements).where(eq(schema.termsAgreements.userId, userId))).length,
        1,
        "accepted terms must be recorded",
      );
      assert.equal(
        (await db.select().from(schema.userSessions).where(eq(schema.userSessions.userId, userId))).length,
        1,
        "signup must create an immediate session",
      );
    }

    const emailLogin = await post("/api/auth/login", {
      identifier: email,
      password: emailPassword,
    });
    assert.equal(emailLogin.response.status, 200);
    assert.equal(emailLogin.body.user.id, emailUserId);

    const phoneLogin = await post("/api/auth/login", {
      identifier: phoneOnly,
      password: phonePassword,
    });
    assert.equal(phoneLogin.response.status, 200);
    assert.equal(phoneLogin.body.user.id, phoneUserId);

    await seedOtp(`phone:${emailAndPhone}`, "173203");
    const recoveryVerification = await post("/api/auth/phone/verify-otp", {
      phone: emailAndPhone,
      code: "173203",
      purpose: "reset",
    });
    assert.equal(recoveryVerification.response.status, 200);
    assert.ok(recoveryVerification.body.otpToken);

    const passwordReset = await post("/api/auth/set-password", {
      phone: emailAndPhone,
      otpToken: recoveryVerification.body.otpToken,
      password: "ResetPass3#",
    });
    assert.equal(passwordReset.response.status, 200);

    const recoveredPhoneLogin = await post("/api/auth/login", {
      identifier: emailAndPhone,
      password: "ResetPass3#",
    });
    assert.equal(recoveredPhoneLogin.response.status, 200);
    assert.equal(recoveredPhoneLogin.body.user.id, emailUserId);

    t.diagnostic("Email+phone signup, phone-only signup, terms, sessions, logins, and recovery passed.");
  } finally {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    globalThis.fetch = originalFetch;
    const emailUsers = (await Promise.all(cleanupEmails.map((value) => storage.getUserByEmail(value))))
      .filter((user): user is NonNullable<typeof user> => Boolean(user));
    const phoneNumbers = [emailAndPhone, phoneOnly, existingIdentityPhone, retryPhone, deferredSignupPhone, storeMemberPhone].filter(Boolean);
    const phoneUsers = phoneNumbers.length
      ? (await Promise.all(phoneNumbers.map((value) => storage.getUsersByPhone(value)))).flat()
      : [];
    const cleanupUserIds = [...new Set([
      ...createdUserIds,
      ...emailUsers.map((user) => user.id),
      ...phoneUsers.map((user) => user.id),
    ])];
    if (cleanupUserIds.length) {
      await db.delete(schema.activities).where(inArray(schema.activities.userId, cleanupUserIds));
      await db.delete(schema.userSessions).where(inArray(schema.userSessions.userId, cleanupUserIds));
      await db.delete(schema.activeUserProfiles).where(inArray(schema.activeUserProfiles.userId, cleanupUserIds));
      await db.delete(schema.memberProfiles).where(inArray(schema.memberProfiles.userId, cleanupUserIds));
      await db.delete(schema.termsAgreements).where(inArray(schema.termsAgreements.userId, cleanupUserIds));
      await db.delete(schema.users).where(inArray(schema.users.id, cleanupUserIds));
      const remainingUsers = await db.select({ id: schema.users.id })
        .from(schema.users)
        .where(inArray(schema.users.id, cleanupUserIds));
      assert.equal(remainingUsers.length, 0, "synthetic Social accounts must be removed after the test");
    }
    if (otpKeys.length) {
      await db.delete(schema.loginOtps).where(inArray(schema.loginOtps.email, otpKeys));
      const remainingOtps = await db.select({ id: schema.loginOtps.id })
        .from(schema.loginOtps)
        .where(inArray(schema.loginOtps.email, otpKeys));
      assert.equal(remainingOtps.length, 0, "synthetic OTP records must be removed after the test");
    }
    await pool.end();
    for (const key of envKeys) {
      const value = previousEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
