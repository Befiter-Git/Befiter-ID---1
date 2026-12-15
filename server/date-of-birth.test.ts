import assert from "node:assert/strict";
import test from "node:test";
import { isValidDateOfBirth } from "@shared/schema";
import {
  DATE_OF_BIRTH_CHANGE_TTL_MS,
  dateOfBirthUpdateRequestSchema,
  isDateOfBirthApp,
  socialDobChangeRequiresOtp,
} from "./date-of-birth";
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
    dateOfBirth: "2026-12-16",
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
