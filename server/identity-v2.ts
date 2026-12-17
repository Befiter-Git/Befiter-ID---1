import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { isValidDateOfBirth } from "@shared/schema";

export const AUTHORIZED_V2_FLOWS = [
  "store_approved_bulk",
  "store_manual_registration",
  "social_direct_signup",
] as const;

export type AuthorizedV2Flow = (typeof AUTHORIZED_V2_FLOWS)[number];

export const V2_VERIFICATION_METHODS = [
  "whatsapp_otp",
  "phone_otp",
  "email_otp",
] as const;

export type V2VerificationMethod = (typeof V2_VERIFICATION_METHODS)[number];

export class IdentityV2Error extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isFlowAllowedForApp(appName: string | undefined, flow: AuthorizedV2Flow): boolean {
  if (!appName) return false;
  if (flow === "store_approved_bulk" || flow === "store_manual_registration") {
    return appName === "befiter_store";
  }
  if (flow === "social_direct_signup") {
    return appName === "befiter_com";
  }
  return false;
}

export function isHandoffSourceAppAllowed(appName: string | undefined): appName is "befiter_store" {
  return appName === "befiter_store";
}

export function isMethodValidForContact(
  contactType: "phone" | "email",
  method: V2VerificationMethod,
): boolean {
  if (contactType === "email") return method === "email_otp";
  return method === "whatsapp_otp" || method === "phone_otp";
}

const verificationAttestationSchema = z.object({
  contactType: z.enum(["phone", "email"]),
  contactValue: z.string().trim().min(1).max(254),
  method: z.enum(V2_VERIFICATION_METHODS),
  reference: z.string().trim().min(32).max(128),
  verifiedAt: z.string().datetime(),
}).strict();

export const authorizeCreateV2RequestSchema = z.object({
  flow: z.enum(AUTHORIZED_V2_FLOWS),
  appUserId: z.string().trim().min(1).max(200),
  authorizationReference: z.string().trim().min(8).max(128),
  fullName: z.string().trim().min(1).max(200),
  phone: z.string().trim().min(1).max(30),
  email: z.string().trim().min(1).max(254).optional(),
  dateOfBirth: z.string().refine(
    (value) => isValidDateOfBirth(value),
    "Must be a valid YYYY-MM-DD date that is not in the future",
  ).optional(),
  gender: z.string().trim().max(50).optional(),
  metadata: z.record(z.unknown()).optional(),
  verification: verificationAttestationSchema.optional(),
}).strict().superRefine((req, ctx) => {
  if (req.verification && !isMethodValidForContact(req.verification.contactType, req.verification.method)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Verification method does not match contactType",
      path: ["verification", "method"],
    });
  }

  if (req.flow === "social_direct_signup") {
    if (!req.verification || req.verification.contactType !== "phone" || req.verification.method !== "whatsapp_otp") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Social direct signup requires verified mobile OTP attestation",
        path: ["verification"],
      });
    }
  }

  if (req.flow === "store_manual_registration") {
    if (!req.verification) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Store manual registration requires an OTP verification attestation",
        path: ["verification"],
      });
    }
  }
});

export type AuthorizeCreateV2Request = z.infer<typeof authorizeCreateV2RequestSchema>;

export const createHandoffV2RequestSchema = z.object({
  befiterId: z.string().trim().min(1).max(50),
  sourceAppUserId: z.string().trim().min(1).max(200),
  targetApp: z.literal("befiter_com"),
  targetAppUserId: z.string().trim().min(1).max(200),
  verification: verificationAttestationSchema,
  ttlSeconds: z.number().int().min(60).max(900).optional(),
}).strict();

export type CreateHandoffV2Request = z.infer<typeof createHandoffV2RequestSchema>;

export const consumeHandoffV2RequestSchema = z.object({
  handoffToken: z.string().trim().min(32).max(256),
  appUserId: z.string().trim().min(1).max(200),
}).strict();

export type ConsumeHandoffV2Request = z.infer<typeof consumeHandoffV2RequestSchema>;

export const updateUnverifiedEmailV2RequestSchema = z.object({
  appUserId: z.string().trim().min(1).max(200),
  email: z.string().trim().min(1).max(254).nullable(),
}).strict();

export type UpdateUnverifiedEmailV2Request = z.infer<typeof updateUnverifiedEmailV2RequestSchema>;

export const changeVerifiedContactV2RequestSchema = z.object({
  appUserId: z.string().trim().min(1).max(200),
  authorizationReference: z.string().trim().min(8).max(128),
  expectedContactValue: z.string().trim().min(1).max(254),
  verification: verificationAttestationSchema,
}).strict();
export type ChangeVerifiedContactV2Request = z.infer<typeof changeVerifiedContactV2RequestSchema>;

export function generateHandoffToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashHandoffToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export const DEFAULT_HANDOFF_TTL_SECONDS = 600;

export function assertFreshVerification(verification: { verifiedAt: string }, now = Date.now()): void {
  const age = now - Date.parse(verification.verifiedAt);
  if (!Number.isFinite(age) || age < -30_000 || age > 600_000) {
    throw new IdentityV2Error(409, "VERIFICATION_EXPIRED", "A fresh application OTP attestation is required");
  }
}
