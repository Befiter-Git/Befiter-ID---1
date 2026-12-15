import { z } from "zod";
import { isValidDateOfBirth } from "@shared/schema";

export const DATE_OF_BIRTH_CHANGE_TTL_MS = 10 * 60 * 1000;
export const DATE_OF_BIRTH_APPS = ["befiter_com", "befiter_store"] as const;

export type DateOfBirthApp = typeof DATE_OF_BIRTH_APPS[number];

export class DateOfBirthUpdateError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "DateOfBirthUpdateError";
  }
}

export function isDateOfBirthApp(appName: string | undefined): appName is DateOfBirthApp {
  return DATE_OF_BIRTH_APPS.includes(appName as DateOfBirthApp);
}

export function socialDobChangeRequiresOtp(
  appName: string,
  currentDateOfBirth: string | null,
  requestedDateOfBirth: string,
): boolean {
  return appName === "befiter_com"
    && currentDateOfBirth !== null
    && currentDateOfBirth !== requestedDateOfBirth;
}

export const storeDobAuthorizationSchema = z.object({
  actorRole: z.enum(["crm_super_admin", "brand_super_admin"]),
  authorizationReference: z.string().trim().min(8).max(128),
  brandId: z.string().trim().min(1).max(128).optional(),
  otpReference: z.string().trim().min(8).max(128).optional(),
}).strict().superRefine((authorization, ctx) => {
  if (authorization.actorRole === "crm_super_admin" && (authorization.brandId || authorization.otpReference)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "CRM Super Admin authorization must not include brand or OTP fields",
      path: ["actorRole"],
    });
  }
  if (authorization.actorRole === "brand_super_admin" && (!authorization.brandId || !authorization.otpReference)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Brand Super Admin authorization requires its brand ID and OTP reference",
      path: ["actorRole"],
    });
  }
});

export const dateOfBirthUpdateRequestSchema = z.object({
  appUserId: z.string().trim().min(1).max(200),
  dateOfBirth: z.string().refine((value) => isValidDateOfBirth(value), {
    message: "Must be a valid YYYY-MM-DD date that is not in the future",
  }),
  expectedDateOfBirth: z.union([
    z.string().refine((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)),
    z.null(),
  ]),
  attestationReference: z.string().trim().min(32).max(128).optional(),
  storeAuthorization: storeDobAuthorizationSchema.optional(),
}).strict();
