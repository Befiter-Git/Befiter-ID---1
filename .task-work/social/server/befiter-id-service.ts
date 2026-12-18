import {
  IdentityAssociationError,
  requireIdentityContinuity,
  requireExactSocialAssociation,
  requirePreservedReassociation,
  type IdentityAppLink,
} from "./services/identityAssociation";
import { calculateAgeFromDateOfBirth, deriveAgeFromDateOfBirth } from "@shared/utils/date-of-birth";
import { resolveBefiterIdConfig } from "./befiter-id-config";
import { isDevelopmentDummyOtpContact } from "./dev/dummyOtpDelivery";

const { url: BEFITER_ID_URL, apiKey: BEFITER_ID_API_KEY } = resolveBefiterIdConfig();

// ---------------------------------------------------------------------------
// Wire-format normalizers (Befiter ID guide compliance)
// ---------------------------------------------------------------------------

/**
 * Normalize a phone string to E.164. Befiter ID requires `+<countrycode><digits>`.
 * Defaults to +91 (India) when only 10 digits are provided.
 * Returns null when the input cannot be safely converted.
 */
export function normalizePhoneE164(raw: unknown): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  // Strip spaces, dashes, parens, dots
  const cleaned = s.replace(/[\s\-().]/g, "");
  if (/^\+\d{8,15}$/.test(cleaned)) return cleaned;
  // Indian trunk-prefix form (0XXXXXXXXXX) → +91XXXXXXXXXX
  if (/^0[6-9]\d{9}$/.test(cleaned)) return `+91${cleaned.slice(1)}`;
  // Bare 10-digit Indian mobile → +91XXXXXXXXXX
  if (/^[6-9]\d{9}$/.test(cleaned)) return `+91${cleaned}`;
  // 12 digits starting with 91 (no plus) → +91XXXXXXXXXX
  if (/^91[6-9]\d{9}$/.test(cleaned)) return `+${cleaned}`;
  return null;
}

/**
 * Normalize a date string to YYYY-MM-DD. Accepts ISO timestamps and slices.
 * Returns null when the input is not a valid date.
 */
export function normalizeISODate(raw: unknown): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  // Already YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00Z`);
    return isNaN(d.getTime()) ? null : s;
  }
  // ISO with time — slice the date portion
  const m = s.match(/^(\d{4}-\d{2}-\d{2})T/);
  if (m) {
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : m[1];
  }
  // Last resort: parse and reformat
  const d = new Date(s);
  if (isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

/**
 * Convert a height to canonical centimetres (integer). `unit` defaults to "cm".
 * Supports "ft" inputs encoded as feet.inches (e.g. 5.8 = 5'8") which is the
 * convention used by our Units settings on befiter.com.
 * Returns null on invalid/out-of-range input.
 */
export function toCm(value: unknown, unit?: string | null): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!isFinite(n) || n <= 0) return null;
  const u = (unit || "cm").toLowerCase();
  let cm: number;
  if (u === "ft") {
    const feet = Math.floor(n);
    const inches = Math.round((n - feet) * 10);
    cm = (feet * 12 + inches) * 2.54;
  } else {
    cm = n;
  }
  const rounded = Math.round(cm);
  if (rounded < 50 || rounded > 300) return null;
  return rounded;
}

/**
 * Convert a weight to canonical kilograms (number, 1 decimal). `unit` defaults to "kg".
 * Returns null on invalid/out-of-range input.
 */
export function toKg(value: unknown, unit?: string | null): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!isFinite(n) || n <= 0) return null;
  const u = (unit || "kg").toLowerCase();
  const kg = u === "lbs" ? n * 0.453592 : n;
  const rounded = Math.round(kg * 10) / 10;
  if (rounded < 20 || rounded > 300) return null;
  return rounded;
}

// ---------------------------------------------------------------------------

export interface BefiterIdentity {
  id: string;
  appLinks?: IdentityAppLink[];
  fullName: string;
  /** Per Befiter ID guide: API returns `currentPhone`, never `phone`. */
  currentPhone?: string;
  /** @deprecated Older field name retained for backward compatibility. */
  phone?: string;
  previousPhones?: string[];
  email?: string;
  dateOfBirth?: string;
  gender?: string;
  profilePhoto?: string;
  city?: string;
  state?: string;
  country?: string;
  height?: number | string;
  weight?: number | string;
  bloodGroup?: string;
  fitnessGoals?: string[];
  pincode?: string;
  locality?: string;
  landmark?: string;
  occupation?: string;
  maritalStatus?: string;
  anniversary?: string;
  languagePreference?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  emergencyContactRelationship?: string;
  medicalHistory?: string;
  injuries?: string;
  healthConditions?: string;
  contact_verification?: {
    email?: { verified?: boolean; verified_by_app?: string | null; verified_at?: string | null };
    phone?: { verified?: boolean; verified_by_app?: string | null; verified_at?: string | null };
  };
  verified_by_app?: string;
  verified_at?: string | null;
}

export interface BefiterUpsertFields {
  tag?: string;
  fullName?: string;
  email?: string;
  phone?: string;
  dateOfBirth?: string;
  gender?: string;
  profilePhoto?: string;
  height?: number;
  weight?: number;
  fitnessGoals?: string[];
  city?: string;
  state?: string;
  country?: string;
  pincode?: string;
  locality?: string;
  landmark?: string;
  bloodGroup?: string;
  occupation?: string;
  maritalStatus?: string;
  anniversary?: string;
  languagePreference?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  emergencyContactRelationship?: string;
  medicalHistory?: string;
  injuries?: string;
  healthConditions?: string;
}

function isConfigured(): boolean {
  return !!(BEFITER_ID_URL && BEFITER_ID_API_KEY);
}

/** Thrown when BeFiter ID returns 403 — identity exists but belongs to another app. */
export class BefiterIDResponseError extends Error {
  readonly code: string | null;

  constructor(
    public readonly status: number,
    public readonly path: string,
    body: unknown,
  ) {
    const response = body && typeof body === "object"
      ? body as Record<string, unknown>
      : {};
    const nestedError = response.error && typeof response.error === "object"
      ? response.error as Record<string, unknown>
      : undefined;
    const candidate = response.code ?? nestedError?.code ?? response.error;
    const code = typeof candidate === "string" &&
      /^[A-Za-z0-9_.:-]{1,80}$/.test(candidate)
      ? candidate
      : null;
    super(`BeFiterID ${status} on ${path}${code ? ` (${code})` : ""}`);
    this.code = code;
    this.name = "BefiterIDResponseError";
  }
}

class BefiterID403Error extends BefiterIDResponseError {
  readonly body: { befiter_id?: string };

  constructor(body: unknown, path: string) {
    super(403, path, body);
    const response = body && typeof body === "object"
      ? body as Record<string, unknown>
      : {};
    this.body = {
      befiter_id: typeof response.befiter_id === "string"
        ? response.befiter_id
        : undefined,
    };
    this.name = "BefiterID403Error";
  }
}

const BEFITER_ID_TIMEOUT_MS = 5000;

async function callBefiterID(
  method: string, path: string, body?: object, extraHeaders?: Record<string, string>,
): Promise<any> {
  if (!isConfigured()) {
    console.warn("[BeFiterID] Not configured — skipping.");
    return null;
  }
  const url = `${BEFITER_ID_URL}${path}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BEFITER_ID_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": BEFITER_ID_API_KEY!,
        ...extraHeaders,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!res.ok) {
      const text = await res.text();
      let errorBody: unknown = null;
      try { errorBody = text ? JSON.parse(text) : null; } catch {}
      if (res.status === 403) {
        throw new BefiterID403Error(errorBody, path);
      }
      throw new BefiterIDResponseError(res.status, path, errorBody);
    }
    const responseText = await res.text();
    if (!responseText) return null;
    return JSON.parse(responseText);
  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err.name === "AbortError") {
      throw new Error(`BeFiterID ${method} ${path} timed out after ${BEFITER_ID_TIMEOUT_MS}ms`);
    }
    throw err;
  }
}

/**
 * Link an existing BeFiter ID identity to this app.
 * Called when upsert returns 403 (identity created by another app e.g. befiter.store).
 * BeFiter ID verifies that the supplied email AND phone match the identity before linking.
 */
async function linkBefiterIdentity(
  befiterId: string,
  appUserId: string | number,
  email?: string,
  phone?: string,
): Promise<string | null> {
  const payload: Record<string, any> = { appUserId: String(appUserId) };
  if (email) payload.email = email.trim().toLowerCase();
  if (phone) {
    const e164 = normalizePhoneE164(phone);
    if (e164) payload.phone = e164;
  }
  const res = await callBefiterID("POST", `/api/identity/${befiterId}/link`, payload);
  const id: string = res?.identity?.id ?? res?.befiter_id ?? res?.id ?? null;
  if (id) {
    console.log(`[BeFiterID] Linked identity ${befiterId} for appUserId=${appUserId}`);
  }
  return id;
}

/**
 * Look up an identity by email or phone.
 *
 * BeFiter ID is the identity authority for this application. A phone-only
 * identity is valid when the lookup response contains a stable identity id.
 * The caller still never receives a session from lookup alone; password setup
 * or phone OTP verification remains the authentication step.
 */
export async function lookupBefiterID(email = "", phone?: string): Promise<BefiterIdentity | null> {
  const result = await lookupBefiterIDRaw(email, phone);
  if (!result) return null;
  const identity = result.identity;
  // The current API uses currentPhone in responses. Keep phone as a
  // compatibility field for existing callers and profile prefill.
  if (!identity.phone && identity.currentPhone) {
    identity.phone = identity.currentPhone;
  }
  const identityId = identity.id || (identity as any).befiterId;
  if (identityId && !identity.id) identity.id = String(identityId);
  return identityId ? identity : null;
}

/**
 * Raw lookup that returns both the identity and the `matched_by` reason so the
 * caller can decide how to treat unverified phone matches (e.g. form pre-fill).
 */
export async function lookupBefiterIDRaw(
  email: string,
  phone?: string,
): Promise<{ identity: BefiterIdentity; matched_by: "email" | "phone" | "appUserId" } | null> {
  if (!isConfigured()) return null;
  try {
    const params = new URLSearchParams();
    if (email) params.set("email", email);
    if (phone) {
      const e164 = normalizePhoneE164(phone);
      if (e164) params.set("phone", e164);
    }
    const lookupRes = await callBefiterID("GET", `/api/identity/lookup?${params.toString()}`);
    if (lookupRes?.found) {
      return {
        identity: lookupRes.identity as BefiterIdentity,
        matched_by: lookupRes.matched_by ?? "email",
      };
    }
    return null;
  } catch (err: any) {
    console.error("[BeFiterID] Lookup failed:", err.message);
    return null;
  }
}

export type ProvisioningIdentityLookup =
  | { status: "found"; identity: BefiterIdentity; matched_by: "email" | "phone" | "appUserId" }
  | { status: "not_found" }
  | { status: "conflict" }
  | { status: "unavailable" };

export type IdentityContactType = "email" | "phone";

export class VerifiedReturnCheckError extends Error {
  constructor(
    public readonly reason:
      | "disabled"
      | "unavailable"
      | "conflict"
      | "identity_mismatch"
      | "contact_mismatch"
      | "not_verified"
      | "wrong_app",
  ) {
    super(reason);
    this.name = "VerifiedReturnCheckError";
  }
}

export class OnboardingPhoneAttestationError extends Error {
  constructor(public readonly reason: "conflict" | "unavailable") {
    super(reason);
    this.name = "OnboardingPhoneAttestationError";
  }
}

const EXPECTED_SOCIAL_VERIFICATION_APP = "befiter_com";
const RETURN_CONTACT_ATTESTATION_PRODUCTION_FLAG = "BEFITER_ID_CONTACT_VERIFICATION_ENABLED";

function isReturnContactAttestationEnabled(): boolean {
  if (process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test") return true;
  return process.env.NODE_ENV === "production" &&
    process.env[RETURN_CONTACT_ATTESTATION_PRODUCTION_FLAG] === "true";
}

function normalizeReturnContact(type: IdentityContactType, value: string): string {
  if (type === "email") return value.trim().toLowerCase();
  const phone = normalizePhoneE164(value);
  if (!phone) throw new VerifiedReturnCheckError("contact_mismatch");
  return phone;
}

function identityContact(identity: BefiterIdentity, type: IdentityContactType): string {
  if (type === "email") return (identity.email ?? "").trim().toLowerCase();
  return normalizePhoneE164(identity.currentPhone ?? identity.phone ?? "") ?? "";
}

async function lookupReturnContact(
  type: IdentityContactType,
  contact: string,
): Promise<ProvisioningIdentityLookup> {
  let last: ProvisioningIdentityLookup = { status: "unavailable" };
  // ID may commit the attestation before the lookup replica sees it. Retry only
  // the read; never replay the OTP attestation or create a session on uncertainty.
  for (let attempt = 0; attempt < 2; attempt++) {
    last = await lookupBefiterIDForProvisioning(
      type === "email" ? contact : "",
      type === "phone" ? contact : undefined,
    );
    if (last.status === "found" || last.status === "conflict") return last;
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 120));
  }
  return last;
}

/**
 * Attests an OTP-verified contact to BeFiter.id, then independently confirms
 * identity, exact contact, verification state, and app attribution by lookup.
 * This endpoint is intentionally disabled in production until the ID API is
 * promoted and the deployment is explicitly reviewed.
 */
export async function verifyDeletedSocialReturnContact(
  identityId: string,
  type: IdentityContactType,
  rawContact: string,
  reassociationContext?: { reference: string; subjectAppUserId: string },
): Promise<BefiterIdentity> {
  if (!isReturnContactAttestationEnabled()) {
    throw new VerifiedReturnCheckError("disabled");
  }
  if (!isConfigured() || !identityId.trim()) {
    throw new VerifiedReturnCheckError("unavailable");
  }

  const contact = normalizeReturnContact(type, rawContact);
  const expectedIdentity = identityId.trim();
  const contextMethod = type === "email" ? "email_otp" : "phone_otp";
  try {
    await callBefiterID(
      "POST",
      `/api/identity/${encodeURIComponent(expectedIdentity)}/contact-verifications`,
      {
        contactType: type,
        contactValue: contact,
        context: {
          method: contextMethod,
          ...(reassociationContext ? {
            reference: reassociationContext.reference,
            purpose: "app_user_reassociation",
            subjectAppUserId: reassociationContext.subjectAppUserId,
          } : {}),
        },
      },
    );
  } catch (error: any) {
    if (error?.status === 409) throw new VerifiedReturnCheckError("conflict");
    throw new VerifiedReturnCheckError("unavailable");
  }

  let primary = await lookupReturnContact(type, contact);
  if (primary.status === "conflict") throw new VerifiedReturnCheckError("conflict");
  if (primary.status !== "found") throw new VerifiedReturnCheckError("unavailable");
  if (primary.matched_by !== type || primary.identity.id !== expectedIdentity) {
    throw new VerifiedReturnCheckError("identity_mismatch");
  }
  if (identityContact(primary.identity, type) !== contact) {
    throw new VerifiedReturnCheckError("contact_mismatch");
  }
  if (primary.identity.contact_verification?.[type]?.verified !== true) {
    await new Promise((resolve) => setTimeout(resolve, 120));
    primary = await lookupReturnContact(type, contact);
    if (primary.status === "conflict") throw new VerifiedReturnCheckError("conflict");
    if (primary.status !== "found") throw new VerifiedReturnCheckError("unavailable");
    if (primary.matched_by !== type || primary.identity.id !== expectedIdentity) {
      throw new VerifiedReturnCheckError("identity_mismatch");
    }
    if (identityContact(primary.identity, type) !== contact) {
      throw new VerifiedReturnCheckError("contact_mismatch");
    }
  }
  if (primary.identity.contact_verification?.[type]?.verified !== true) {
    throw new VerifiedReturnCheckError("not_verified");
  }
  if ((primary.identity.contact_verification?.[type]?.verified_by_app ??
      primary.identity.verified_by_app) !== EXPECTED_SOCIAL_VERIFICATION_APP) {
    throw new VerifiedReturnCheckError("wrong_app");
  }

  // If the identity exposes its other current contact, ensure it does not
  // resolve to a different central identity. Missing secondary contacts are OK.
  const otherType: IdentityContactType = type === "email" ? "phone" : "email";
  const otherContact = identityContact(primary.identity, otherType);
  if (otherContact) {
    const secondary = await lookupReturnContact(otherType, otherContact);
    if (secondary.status === "conflict" || (
      secondary.status === "found" && secondary.identity.id !== expectedIdentity
    )) {
      throw new VerifiedReturnCheckError("conflict");
    }
    if (secondary.status === "unavailable") {
      throw new VerifiedReturnCheckError("unavailable");
    }
  }

  return primary.identity;
}

/**
 * Records a Social phone OTP that has already succeeded, then independently
 * verifies the exact identity, current phone, Social app link, and verifier.
 * The caller must establish OTP proof before invoking this server-only helper.
 */
export async function attestOnboardingPhone(
  identityId: string,
  appUserId: string | number,
  rawPhone: string,
): Promise<BefiterIdentity> {
  if (!isConfigured() || !identityId.trim()) {
    throw new OnboardingPhoneAttestationError("unavailable");
  }

  const phone = normalizePhoneE164(rawPhone);
  if (!phone) throw new OnboardingPhoneAttestationError("conflict");
  const expectedIdentity = identityId.trim();

  try {
    const before = await readBefiterIdentityRequired(expectedIdentity);
    if (normalizePhoneE164(before.currentPhone ?? before.phone ?? "") !== phone) {
      throw new OnboardingPhoneAttestationError("conflict");
    }
    requireExactSocialAssociation(before, appUserId);

    try {
      await callBefiterID(
        "POST",
        `/api/identity/${encodeURIComponent(expectedIdentity)}/contact-verifications`,
        {
          contactType: "phone",
          contactValue: phone,
          context: { method: "phone_otp" },
        },
      );
    } catch (error: any) {
      if (error instanceof BefiterIDResponseError &&
          [400, 409, 410, 422].includes(error.status)) {
        throw new OnboardingPhoneAttestationError("conflict");
      }
      throw error;
    }

    const confirmed = await lookupReturnContact("phone", phone);
    if (confirmed.status === "conflict") {
      throw new OnboardingPhoneAttestationError("conflict");
    }
    if (confirmed.status !== "found") {
      throw new OnboardingPhoneAttestationError("unavailable");
    }
    if (confirmed.matched_by !== "phone" ||
        confirmed.identity.id !== expectedIdentity ||
        normalizePhoneE164(confirmed.identity.currentPhone ?? confirmed.identity.phone ?? "") !== phone) {
      throw new OnboardingPhoneAttestationError("conflict");
    }
    requireExactSocialAssociation(confirmed.identity, appUserId);
    requireIdentityContinuity(before, confirmed.identity);

    const verification = confirmed.identity.contact_verification?.phone;
    if (verification?.verified !== true ||
        (verification.verified_by_app ?? confirmed.identity.verified_by_app) !== EXPECTED_SOCIAL_VERIFICATION_APP) {
      throw new OnboardingPhoneAttestationError("unavailable");
    }
    return confirmed.identity;
  } catch (error) {
    if (error instanceof OnboardingPhoneAttestationError) throw error;
    if (error instanceof IdentityAssociationError) {
      throw new OnboardingPhoneAttestationError("conflict");
    }
    throw new OnboardingPhoneAttestationError("unavailable");
  }
}

/**
 * Only the dedicated OTP-authorized operation may replace a deleted Social
 * user's appUserId. Never use upsert/link as a reassociation fallback.
 */
export async function reassociateDeletedSocialReturn(
  identityId: string,
  oldUserId: number,
  newUserId: number,
  type: IdentityContactType,
  verifiedContact: string,
  lookupIdentity?: BefiterIdentity,
  intent?: { reference: string; idempotencyKey: string },
): Promise<BefiterIdentity> {
  if (process.env.NODE_ENV !== "development" && process.env.NODE_ENV !== "test") {
    throw new VerifiedReturnCheckError("disabled");
  }
  if (!isConfigured() || !Number.isSafeInteger(oldUserId) || !Number.isSafeInteger(newUserId) ||
      oldUserId <= 0 || newUserId <= 0 || oldUserId === newUserId) {
    throw new VerifiedReturnCheckError("conflict");
  }
  const path = `/api/identity/${encodeURIComponent(identityId)}`;
  if (!intent || !/^[0-9a-f-]{36}$/i.test(intent.reference) ||
      !/^[0-9a-f-]{36}$/i.test(intent.idempotencyKey)) {
    throw new VerifiedReturnCheckError("conflict");
  }
  const { reference, idempotencyKey } = intent;
  try {
    const initial = await callBefiterID("GET", path);
    const before = (initial?.identity ?? initial) as BefiterIdentity;
    if (before?.id !== identityId) throw new IdentityAssociationError();
    if (lookupIdentity) requireIdentityContinuity(lookupIdentity, before);
    const remoteAlreadyAssociated = (() => {
      try {
        requireExactSocialAssociation(before, newUserId);
        return true;
      } catch {
        return false;
      }
    })();
    const expectedContact = normalizeReturnContact(type, verifiedContact);
    if (identityContact(before, type) !== expectedContact) {
      throw new VerifiedReturnCheckError("contact_mismatch");
    }
    if (remoteAlreadyAssociated) {
      // Detail responses omit contact evidence; obtain it from the authenticated
      // contact lookup rather than treating a profile read as verification.
      const lookup = await lookupReturnContact(type, expectedContact);
      if (lookup.status === "conflict") throw new VerifiedReturnCheckError("conflict");
      if (lookup.status !== "found") throw new VerifiedReturnCheckError("unavailable");
      if (lookup.matched_by !== type || lookup.identity.id !== identityId ||
          identityContact(lookup.identity, type) !== expectedContact) {
        throw new VerifiedReturnCheckError("identity_mismatch");
      }
      requireExactSocialAssociation(lookup.identity, newUserId);
      requireIdentityContinuity(before, lookup.identity);
      if (lookup.identity.contact_verification?.[type]?.verified !== true) {
        throw new VerifiedReturnCheckError("not_verified");
      }
      if ((lookup.identity.contact_verification?.[type]?.verified_by_app ??
          lookup.identity.verified_by_app) !== EXPECTED_SOCIAL_VERIFICATION_APP) {
        throw new VerifiedReturnCheckError("wrong_app");
      }
      return lookup.identity;
    }
    requireExactSocialAssociation(before, oldUserId);
    if (lookupIdentity) requireExactSocialAssociation(lookupIdentity, oldUserId);

    const verified = await verifyDeletedSocialReturnContact(identityId, type, verifiedContact, {
      reference,
      subjectAppUserId: String(newUserId),
    });
    // An attestation must not incidentally alter identity or other app links.
    requirePreservedReassociation(before, verified, oldUserId);

    const body = {
      expectedAppUserId: String(oldUserId),
      newAppUserId: String(newUserId),
      attestationReference: reference,
    };
    let result: any;
    try {
      result = await callBefiterID("POST", `${path}/reassociate-app-user`, body, {
        "Idempotency-Key": idempotencyKey,
      });
    } catch (error) {
      // A competing retry may have committed first. Accept only if a fresh read
      // proves the exact intended appUserId and all immutable data is unchanged.
      if (error instanceof BefiterIDResponseError && error.status === 409) {
        const refreshed = await callBefiterID("GET", path);
        const current = (refreshed?.identity ?? refreshed) as BefiterIdentity;
        requireExactSocialAssociation(current, newUserId);
        requireIdentityContinuity(before, current);
        return current;
      }
      throw error;
    }
    if (result?.reassociated !== true || !result?.identity) throw new IdentityAssociationError();
    requirePreservedReassociation(before, result.identity, newUserId);
    return result.identity as BefiterIdentity;
  } catch (error) {
    if (error instanceof VerifiedReturnCheckError) throw error;
    if (error instanceof IdentityAssociationError) throw new VerifiedReturnCheckError("identity_mismatch");
    if (error instanceof BefiterIDResponseError) {
      if ([400, 409, 410, 422].includes(error.status)) throw new VerifiedReturnCheckError("conflict");
      if ([401, 403].includes(error.status)) throw new VerifiedReturnCheckError("wrong_app");
    }
    throw new VerifiedReturnCheckError("unavailable");
  }
}

/**
 * Provisioning callers must distinguish a genuine no-match from an identity
 * service outage. The legacy lookup helper intentionally collapses both to
 * null for profile-prefill callers; that is unsafe for account creation.
 */
export async function lookupBefiterIDForProvisioning(
  email = "",
  phone?: string,
): Promise<ProvisioningIdentityLookup> {
  const normalizedPhone = phone ? normalizePhoneE164(phone) : null;
  const syntheticDevelopmentPhone = Boolean(
    normalizedPhone && isDevelopmentDummyOtpContact("phone", normalizedPhone),
  );
  if (syntheticDevelopmentPhone && !email) {
    return { status: "not_found" };
  }

  if (!isConfigured()) return { status: "unavailable" };
  const params = new URLSearchParams();
  if (email) params.set("email", email.trim().toLowerCase());
  if (normalizedPhone && !syntheticDevelopmentPhone) {
    params.set("phone", normalizedPhone);
  }

  try {
    const lookupRes = await callBefiterID("GET", `/api/identity/lookup?${params.toString()}`);
    if (lookupRes?.found === false) return { status: "not_found" };
    if (lookupRes?.found !== true) return { status: "unavailable" };
    const identity = lookupRes.identity as BefiterIdentity | undefined;
    if (!identity) return { status: "unavailable" };
    // The live API returns per-contact verification beside identity, not
    // inside it. Preserve that authenticated evidence for OTP return checks.
    if (lookupRes.contact_verification &&
        typeof lookupRes.contact_verification === "object" &&
        !Array.isArray(lookupRes.contact_verification)) {
      identity.contact_verification = lookupRes.contact_verification;
    }
    const id = identity.id || (identity as any).befiterId;
    if (!id) return { status: "unavailable" };
    if (!identity.id) identity.id = String(id);
    if (!identity.phone && identity.currentPhone) identity.phone = identity.currentPhone;
    return {
      status: "found",
      identity,
      matched_by: lookupRes.matched_by ?? "email",
    };
  } catch (error: any) {
    if (error?.status === 404) return { status: "not_found" };
    if (error?.status === 409) return { status: "conflict" };
    console.error("[BeFiterID] Provisioning lookup unavailable:", error instanceof Error ? error.name : "UnknownError");
    return { status: "unavailable" };
  }
}

/** Sentinel error thrown when a stored befiter_id no longer exists in BeFiter ID (404). */
export class BefiterIDNotFoundError extends Error {
  constructor(befiterId: string) {
    super(`BEFITER_ID_NOT_FOUND:${befiterId}`);
    this.name = 'BefiterIDNotFoundError';
  }
}

export async function getBefiterProfile(befiterId: string): Promise<BefiterIdentity | null> {
  if (!isConfigured() || !befiterId) return null;
  try {
    const res = await callBefiterID("GET", `/api/identity/${befiterId}`);
    return (res?.identity ?? res) as BefiterIdentity | null;
  } catch (err: any) {
    // 404 means the stored befiter_id is stale — let callers know so they can clean up
    if (err.message?.includes('404')) {
      console.error(`[BeFiterID] getBefiterProfile: identity ${befiterId} not found (stale ID)`);
      throw new BefiterIDNotFoundError(befiterId);
    }
    console.error(`[BeFiterID] getBefiterProfile failed for ${befiterId}:`, err.message);
    return null;
  }
}

async function readBefiterIdentityRequired(befiterId: string): Promise<BefiterIdentity> {
  const response = await callBefiterID("GET", `/api/identity/${encodeURIComponent(befiterId)}`);
  const identity = (response?.identity ?? response) as BefiterIdentity | null;
  if (!identity || identity.id !== befiterId) {
    throw new Error("BeFiter ID returned an invalid identity profile.");
  }
  return identity;
}

/**
 * Compare-and-set a member DOB in BeFiter ID. The central DOB is read first,
 * then sent as expectedDateOfBirth so concurrent edits cannot overwrite it.
 */
export async function updateBefiterIdentityDateOfBirth(
  befiterId: string,
  appUserId: string | number,
  dateOfBirth: string,
): Promise<{ status: "updated" | "conflict"; identity: BefiterIdentity }> {
  const validatedAge = deriveAgeFromDateOfBirth(dateOfBirth);
  if (!validatedAge) throw new Error("A valid date of birth is required.");

  const identityId = befiterId.trim();
  if (!identityId) throw new Error("BeFiter ID is required.");
  const before = await readBefiterIdentityRequired(identityId);
  const expectedDateOfBirth = before.dateOfBirth
    ? normalizeISODate(before.dateOfBirth)
    : null;
  if (before.dateOfBirth &&
      (!expectedDateOfBirth || !calculateAgeFromDateOfBirth(expectedDateOfBirth).isValid)) {
    throw new Error("BeFiter ID returned an invalid existing date of birth.");
  }

  try {
    await callBefiterID(
      "POST",
      `/api/identity/${encodeURIComponent(identityId)}/date-of-birth`,
      {
        appUserId: String(appUserId),
        dateOfBirth,
        expectedDateOfBirth,
      },
    );
  } catch (error) {
    if (error instanceof BefiterIDResponseError &&
        error.status === 409 && error.code === "DOB_CONFLICT") {
      return { status: "conflict", identity: await readBefiterIdentityRequired(identityId) };
    }
    throw error;
  }

  const after = await readBefiterIdentityRequired(identityId);
  if (normalizeISODate(after.dateOfBirth) !== dateOfBirth) {
    throw new Error("BeFiter ID did not confirm the updated date of birth.");
  }
  return { status: "updated", identity: after };
}

function buildUpsertPayload(
  appUserId: string | number,
  fields: BefiterUpsertFields
): Record<string, any> {
  const payload: Record<string, any> = {
    appUserId: String(appUserId),
    identityTag: "member",
  };

  for (const [k, v] of Object.entries(fields)) {
    if (v === null || v === undefined || v === "" || v === 0) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    if (k === "profilePhoto" && typeof v === "string" && v.startsWith("data:")) continue;

    // Wire-format guards per Befiter ID guide.
    if (k === "phone") {
      const e164 = normalizePhoneE164(v);
      if (!e164) {
        console.warn(`[BeFiterID] Skipping non-E.164 phone for appUserId=${appUserId}: ${v}`);
        continue;
      }
      // BeFiter ID API accepts `phone` as the input field name for upsert.
      // (`currentPhone` is only the *response* field name returned by the API.)
      payload.phone = e164;
      continue;
    }
    if (k === "fitnessGoals") {
      // BeFiter ID now accepts any string values — no enum enforcement.
      // Goals must be sent inside `metadata` so each app's goals are stored
      // separately and never overwrite each other's records.
      if (Array.isArray(v) && v.length > 0) {
        payload.metadata = { ...(payload.metadata ?? {}), fitnessGoals: v };
      }
      continue;
    }
    if (k === "emergencyContactPhone") {
      const e164 = normalizePhoneE164(v);
      if (!e164) {
        console.warn(`[BeFiterID] Skipping non-E.164 emergencyContactPhone for appUserId=${appUserId}: ${v}`);
        continue;
      }
      payload.emergencyContactPhone = e164;
      continue;
    }
    if (k === "dateOfBirth" || k === "anniversary") {
      const iso = normalizeISODate(v);
      if (!iso) {
        console.warn(`[BeFiterID] Skipping invalid ${k} for appUserId=${appUserId}: ${v}`);
        continue;
      }
      payload[k] = iso;
      continue;
    }
    if (k === "height" || k === "weight") {
      const n = typeof v === "number" ? v : Number(v);
      if (!isFinite(n)) {
        console.warn(`[BeFiterID] Skipping non-numeric ${k} for appUserId=${appUserId}: ${v}`);
        continue;
      }
      payload[k] = n;
      continue;
    }
    if (k === "email" && typeof v === "string") {
      payload.email = v.trim().toLowerCase();
      continue;
    }
    payload[k] = v;
  }

  return payload;
}

export async function upsertBefiterIdentity(
  appUserId: string | number,
  fields: BefiterUpsertFields,
  options: { verifiedIdentityId?: string; verifiedPhone?: string } = {},
): Promise<string | null> {
  if (!isConfigured()) return null;
  try {
    const payload = buildUpsertPayload(appUserId, fields);

    if (Object.keys(payload).length <= 2) {
      console.warn(`[BeFiterID] upsertBefiterIdentity: no fields to upsert for appUserId=${appUserId}`);
      return null;
    }

    const res = await callBefiterID("PUT", "/api/identity/upsert", payload);
    const befiterId: string = res?.identity?.id ?? res?.id ?? null;
    if (befiterId) {
      console.log(`[BeFiterID] Upserted identity for appUserId=${appUserId} → befiterId=${befiterId}`);
    }
    return befiterId;
  } catch (err: any) {
    // 403 = identity exists but was created by another app (e.g. befiter.store).
    // BeFiter ID includes the befiter_id in the 403 body so we can call /link.
    if (err instanceof BefiterID403Error) {
      const existingId = err.body.befiter_id;
      const verifiedPhone = normalizePhoneE164(options.verifiedPhone || "");
      if (
        existingId &&
        options.verifiedIdentityId === existingId &&
        verifiedPhone &&
        verifiedPhone === normalizePhoneE164(fields.phone || "")
      ) {
        console.log(`[BeFiterID] 403 for appUserId=${appUserId} — linking verified identity`);
        try {
          const linkedId = await linkBefiterIdentity(existingId, appUserId, undefined, verifiedPhone);
          if (linkedId !== existingId) {
            throw new BefiterIDResponseError(409, "/api/identity/upsert", {
              code: "verified_identity_link_mismatch",
            });
          }
          return linkedId;
        } catch (linkErr: any) {
          if (linkErr instanceof BefiterIDResponseError && linkErr.status === 409) {
            console.error("[BeFiterID] Link conflict; not retrying or linking further:", {
              status: linkErr.status,
              code: linkErr.code,
              path: linkErr.path,
            });
            throw linkErr;
          }
          console.error(`[BeFiterID] Link failed for appUserId=${appUserId} → ${existingId}:`, linkErr.message);
          return null;
        }
      }
      // Never link from a 403 by email/phone alone. Only a caller that already
      // resolved the exact identity from an OTP-verified contact may authorize
      // this link path.
      throw new BefiterIDResponseError(409, "/api/identity/upsert", {
        code: "verified_identity_link_required",
      });
    }
    if (err instanceof BefiterIDResponseError && err.status === 409) {
      console.error("[BeFiterID] Upsert conflict; not retrying or linking:", {
        status: err.status,
        code: err.code,
        path: err.path,
      });
      throw err;
    }
    console.error(`[BeFiterID] upsertBefiterIdentity failed for appUserId=${appUserId}:`, err.message);
    return null;
  }
}
