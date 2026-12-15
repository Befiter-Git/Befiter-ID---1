import type { Express, Request, Response } from "express";
import { createServer, type Server } from "http";
import bcrypt from "bcryptjs";
import { randomBytes, randomUUID } from "crypto";
import {
  storage,
  ContactVerificationMismatchError,
  ContactVerificationReferenceConflictError,
  ContactVerificationReferenceUsedError,
  EmailTakenError,
  IdentityNotFoundError,
  LeadNotFoundError,
  extractMetadataBucket,
  isValidEmail,
  quarantineEmailFor,
  quarantineEmailForApp,
  tolerantParse,
  scopeFitnessGoalsToApp,
} from "./storage";
import {
  APP_USER_REASSOCIATION_TTL_MS,
  isAuthorizedReassociationApp,
  ReassociationError,
  REASSOCIATION_APP_NAME,
} from "./app-link-reassociation";
import type { PatchBefiterId, UpdateBefiterId, InsertBefiterId } from "@shared/schema";
import { retryWebhookNow, isChannelConfigured } from "./webhook-publisher";
import { apiKeyAuth } from "./auth";
import { requireAdminSession, sessionMiddleware } from "./admin-auth";
import { readRateLimiter, writeRateLimiter, adminLoginLimiter, apiError } from "./security";
import { normalisePhone } from "./phone-utils";
import { insertBefiterIdSchema, updateBefiterIdSchema, patchBefiterIdSchema, upsertBefiterIdSchema, insertLeadSchema, patchLeadSchema, isValidDateOfBirth } from "@shared/schema";
import {
  DATE_OF_BIRTH_CHANGE_TTL_MS,
  DateOfBirthUpdateError,
  dateOfBirthUpdateRequestSchema,
  isDateOfBirthApp,
} from "./date-of-birth";
import { z } from "zod";

const contactVerificationRequestSchema = z.object({
  contactType: z.enum(["email", "phone"]),
  contactValue: z.string().trim().min(1).max(254),
  context: z.object({
    method: z.enum(["email_otp", "phone_otp", "whatsapp_otp"]),
    reference: z.string().trim().min(1).max(128).optional(),
    purpose: z.enum(["app_user_reassociation", "date_of_birth_change"]).optional(),
    subjectAppUserId: z.string().trim().min(1).max(200).optional(),
  }).strict(),
}).strict().superRefine((request, ctx) => {
  const hasPurpose = request.context.purpose !== undefined;
  if (hasPurpose && (!request.context.reference || !request.context.subjectAppUserId)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Purpose-bound attestations require a unique reference and subjectAppUserId",
      path: ["context"],
    });
  }
  if (hasPurpose && (request.context.reference?.length ?? 0) < 32) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Purpose-bound references must contain at least 32 characters",
      path: ["context", "reference"],
    });
  }
  if (!hasPurpose && request.context.subjectAppUserId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "subjectAppUserId is only valid for reassociation attestations",
      path: ["context", "subjectAppUserId"],
    });
  }
  const methodMatchesContact = request.contactType === "email"
    ? request.context.method === "email_otp"
    : request.context.method === "phone_otp" || request.context.method === "whatsapp_otp";
  if (!methodMatchesContact) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Verification method does not match contact type",
      path: ["context", "method"],
    });
  }
});

const reassociateAppUserRequestSchema = z.object({
  expectedAppUserId: z.string().trim().min(1).max(200),
  newAppUserId: z.string().trim().min(1).max(200),
  attestationReference: z.string().trim().min(32).max(128),
}).strict();

function validateOptionalDobInput(value: unknown): { ok: true; value?: string } | { ok: false } {
  if (value === undefined || value === null || value === "") return { ok: true };
  if (typeof value !== "string" || !isValidDateOfBirth(value)) return { ok: false };
  return { ok: true, value };
}

async function resolveContactMatches(email?: string, normalizedPhone?: string) {
  const [emailIdentity, phoneMatches] = await Promise.all([
    email ? storage.lookupByEmail(email.trim().toLowerCase()) : Promise.resolve(undefined),
    normalizedPhone ? storage.lookupAllByCurrentPhone(normalizedPhone) : Promise.resolve([]),
  ]);
  const conflict = phoneMatches.length > 1
    || Boolean(emailIdentity && phoneMatches.some((identity) => identity.id !== emailIdentity.id));
  const identity = emailIdentity ?? (phoneMatches.length === 1 ? phoneMatches[0] : undefined);
  return {
    emailIdentity,
    phoneMatches,
    identity,
    matchedBy: emailIdentity ? "email" as const : identity ? "phone" as const : undefined,
    conflict,
  };
}

function contactMatchConflict(res: Response) {
  return res.status(409).json({
    error: "The supplied email and phone do not identify one unambiguous identity",
    code: "CONTACT_MATCH_CONFLICT",
  });
}

export async function registerRoutes(httpServer: Server, app: Express): Promise<Server> {
  app.use(sessionMiddleware);

  // ─── Admin Auth Routes ────────────────────────────────────────────────────

  app.post("/admin/login", adminLoginLimiter, async (req: Request, res: Response) => {
    const { username, password } = req.body ?? {};
    const adminUsername = process.env.ADMIN_USERNAME || "admin";
    const adminPassword = process.env.ADMIN_PASSWORD || "admin123";

    if (username === adminUsername && password === adminPassword) {
      req.session.adminLoggedIn = true;
      req.session.adminUsername = username;
      return res.json({ success: true });
    }
    return apiError(res, 401, "UNAUTHORIZED", "Invalid username or password");
  });

  app.post("/admin/logout", (req: Request, res: Response) => {
    req.session.destroy(() => {
      res.json({ success: true });
    });
  });

  app.get("/admin/me", (req: Request, res: Response) => {
    if (req.session?.adminLoggedIn) {
      return res.json({ loggedIn: true, username: req.session.adminUsername });
    }
    return res.status(401).json({ loggedIn: false });
  });

  // ─── Admin Data Routes ────────────────────────────────────────────────────

  app.get("/admin/stats", requireAdminSession, async (_req: Request, res: Response) => {
    try {
      const stats = await storage.getDashboardStats();
      return res.json(stats);
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to fetch stats" });
    }
  });

  app.get("/admin/identities", requireAdminSession, async (req: Request, res: Response, next) => {
    if ((req.headers["accept"] || "").startsWith("text/html")) return next();
    try {
      const query = (req.query.q as string) || "";
      const rawPage = parseInt((req.query.page as string) || "1", 10);
      const rawLimit = parseInt((req.query.limit as string) || "50", 10);
      const page = Math.max(1, isNaN(rawPage) ? 1 : rawPage);
      const limit = Math.min(200, Math.max(1, isNaN(rawLimit) ? 50 : rawLimit));
      const result = await storage.searchIdentities(query, page, limit);
      return res.json(result);
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to search identities" });
    }
  });

  app.get("/admin/identity/:befiterId", requireAdminSession, async (req: Request, res: Response, next) => {
    if ((req.headers["accept"] || "").startsWith("text/html")) return next();
    try {
      const identity = await storage.getIdentity(req.params.befiterId);
      if (!identity) return res.status(404).json({ error: "Identity not found" });
      return res.json({ identity });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to fetch identity" });
    }
  });

  app.put("/admin/identity/:befiterId", requireAdminSession, async (req: Request, res: Response) => {
    try {
      const existing = await storage.getIdentity(req.params.befiterId);
      if (!existing) return res.status(404).json({ error: "Identity not found" });
      const requestedDob = req.body?.dateOfBirth === "" || req.body?.dateOfBirth == null
        ? null
        : req.body.dateOfBirth;
      if (
        req.body && Object.hasOwn(req.body, "dateOfBirth")
        && requestedDob !== existing.dateOfBirth
      ) {
        return res.status(409).json({
          error: "Date of birth must be changed through the authorized Store or Social API flow",
          code: "DOB_UPDATE_REQUIRES_AUTHORIZED_ENDPOINT",
        });
      }
      const adminUsername = req.session.adminUsername || "admin";
      const { dateOfBirth: _ignoredDob, ...safeUpdate } = req.body ?? {};
      const updated = await storage.adminUpdateIdentity(req.params.befiterId, safeUpdate, adminUsername);
      return res.json({ identity: updated });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to update identity" });
    }
  });

  app.delete("/admin/identity/:befiterId", requireAdminSession, async (req: Request, res: Response) => {
    try {
      const existing = await storage.getIdentity(req.params.befiterId);
      if (!existing) return res.status(404).json({ error: "Identity not found" });
      const adminUsername = req.session.adminUsername || "admin";
      await storage.deleteIdentity(req.params.befiterId, adminUsername);
      return res.json({ success: true });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to delete identity" });
    }
  });

  app.get("/admin/audit/:befiterId", requireAdminSession, async (req: Request, res: Response) => {
    try {
      const log = await storage.getAuditLog(req.params.befiterId);
      return res.json({ log });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to fetch audit log" });
    }
  });

  app.get("/admin/api-keys", requireAdminSession, async (req: Request, res: Response, next) => {
    if ((req.headers["accept"] || "").startsWith("text/html")) return next();
    try {
      const keys = await storage.getAllApiKeys();
      return res.json({ keys });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to fetch API keys" });
    }
  });

  app.post("/admin/api-keys", requireAdminSession, async (req: Request, res: Response) => {
    try {
      const { appName } = req.body;
      if (!appName || typeof appName !== "string" || !appName.trim()) {
        return res.status(400).json({ error: "appName is required" });
      }

      const rawKey = "befiter_" + randomBytes(24).toString("base64url").slice(0, 24);
      const keyPrefix = rawKey.slice(0, 10);
      const keyHash = await bcrypt.hash(rawKey, 10);

      const key = await storage.createApiKey(appName.trim(), keyHash, keyPrefix);
      const { keyHash: _, ...keyWithoutHash } = key;

      return res.status(201).json({ key: keyWithoutHash, rawKey });
    } catch (err: any) {
      if (err?.code === "23505" && err?.constraint === "api_keys_key_prefix_uq") {
        return res.status(409).json({ error: "Generated key prefix collision. Please try again." });
      }
      console.error(err);
      return res.status(500).json({ error: "Failed to create API key" });
    }
  });

  app.patch("/admin/api-keys/:id", requireAdminSession, async (req: Request, res: Response) => {
    try {
      const { isActive } = req.body;
      if (typeof isActive !== "boolean") {
        return res.status(400).json({ error: "isActive (boolean) is required" });
      }
      const updated = await storage.updateApiKeyStatus(req.params.id, isActive);
      const { keyHash: _, ...keyWithoutHash } = updated;
      return res.json({ key: keyWithoutHash });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to update API key" });
    }
  });

  app.delete("/admin/api-keys/:id", requireAdminSession, async (req: Request, res: Response) => {
    try {
      await storage.deleteApiKey(req.params.id);
      return res.json({ success: true });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to delete API key" });
    }
  });

  // ─── Public API Identity Routes ───────────────────────────────────────────

  // Match supplied contacts, reject cross-identity ambiguity, and report only this app's OTP attestations.
  app.get("/api/identity/lookup", apiKeyAuth, readRateLimiter, async (req: Request, res: Response) => {
    try {
      const phone = typeof req.query.phone === "string" ? req.query.phone : undefined;
      const email = typeof req.query.email === "string" ? req.query.email : undefined;

      if (!phone && !email) {
        return res.status(400).json({ error: "At least one of phone or email is required" });
      }

      let normalizedPhone: string | undefined;
      if (phone) {
        try {
          normalizedPhone = normalisePhone(phone);
        } catch {
          return res.status(422).json({ error: "Invalid phone number", code: "INVALID_CONTACT" });
        }
      }
      const matches = await resolveContactMatches(email, normalizedPhone);
      if (matches.conflict) return contactMatchConflict(res);

      const identity = matches.identity;
      const matchedBy = matches.matchedBy;

      if (identity) {
        const appUserId = (req.query.appUserId as string | undefined)?.trim();
        let linked = await storage.isAppLinked(identity.id, req.appName!);
        if (!linked && appUserId) {
          await storage.ensureAppLink(identity.id, req.appName!, appUserId);
          linked = true;
        }
        await storage.incrementDuplicatePrevention();
        const fullIdentity = await storage.getIdentity(identity.id);
        const [emailVerification, phoneVerification] = fullIdentity
          ? await Promise.all([
            storage.getContactVerification(
              identity.id, "email", fullIdentity.email.trim().toLowerCase(), req.appName!,
            ),
            storage.getContactVerification(
              identity.id, "phone", fullIdentity.currentPhone, req.appName!,
            ),
          ])
          : [undefined, undefined];
        return res.json({
          found: true,
          matched_by: matchedBy,
          linked,
          contact_verification: {
            email: {
              verified: Boolean(emailVerification),
              verified_by_app: emailVerification?.verifiedByApp ?? null,
              verified_at: emailVerification?.verifiedAt?.toISOString() ?? null,
            },
            phone: {
              verified: Boolean(phoneVerification),
              verified_by_app: phoneVerification?.verifiedByApp ?? null,
              verified_at: phoneVerification?.verifiedAt?.toISOString() ?? null,
            },
          },
          identity: fullIdentity ? scopeFitnessGoalsToApp(fullIdentity, req.appName!) : fullIdentity,
        });
      }

      return res.json({ found: false });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Lookup failed" });
    }
  });

  app.post(
    "/api/identity/:befiterId/contact-verifications",
    apiKeyAuth,
    writeRateLimiter,
    async (req: Request, res: Response) => {
      // A browser request is never a trusted OTP-verification attestation.
      // The application's API key must remain on its backend.
      if (req.get("origin") || req.get("referer")) {
        return res.status(403).json({
          error: "Contact verification attestations must come from an application backend",
          code: "SERVER_TO_SERVER_ONLY",
        });
      }

      const parsed = contactVerificationRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: "Invalid contact verification request",
          code: "VALIDATION_FAILED",
          details: parsed.error.flatten(),
        });
      }

      const { contactType, context } = parsed.data;
      if (
        context.purpose === "app_user_reassociation"
        && !isAuthorizedReassociationApp(req.appName)
      ) {
        return res.status(403).json({
          error: "Only BeFiter.com may create reassociation attestations",
          code: "APP_NOT_ALLOWED",
        });
      }
      if (
        context.purpose === "date_of_birth_change"
        && req.appName !== "befiter_com"
      ) {
        return res.status(403).json({
          error: "Only BeFiter.com may create date-of-birth change attestations",
          code: "APP_NOT_ALLOWED",
        });
      }
      const methodMatchesContact = contactType === "email"
        ? context.method === "email_otp"
        : context.method === "phone_otp" || context.method === "whatsapp_otp";
      if (!methodMatchesContact) {
        return res.status(422).json({
          error: "Verification method does not match contact type",
          code: "VERIFICATION_METHOD_MISMATCH",
        });
      }
      if (context.purpose === "date_of_birth_change" && context.method !== "email_otp" && context.method !== "whatsapp_otp") {
        return res.status(422).json({
          error: "Changing an existing date of birth requires email or WhatsApp OTP",
          code: "DOB_OTP_METHOD_NOT_ALLOWED",
        });
      }

      let contactValue: string;
      if (contactType === "email") {
        contactValue = parsed.data.contactValue.toLowerCase();
        if (!isValidEmail(contactValue)) {
          return res.status(422).json({ error: "Invalid email address", code: "INVALID_CONTACT" });
        }
      } else {
        try {
          contactValue = normalisePhone(parsed.data.contactValue);
        } catch {
          return res.status(422).json({ error: "Invalid phone number", code: "INVALID_CONTACT" });
        }
      }

      try {
        if (context.purpose === "date_of_birth_change") {
          const linkedIdentity = await storage.lookupByAppUserId(
            req.appName!,
            context.subjectAppUserId!,
          );
          if (linkedIdentity?.id !== req.params.befiterId) {
            return res.status(403).json({
              error: "The Social user ID is not linked to this identity",
              code: "APP_LINK_MISMATCH",
            });
          }
        }
        const result = await storage.recordContactVerification({
          befiterId: req.params.befiterId as string,
          contactType,
          contactValue,
          verifiedByApp: req.appName!,
          verificationContext: context,
        });
        return res.status(201).json({
          contact_verification: {
            contact_type: result.verification.contactType,
            verified: true,
            verified_by_app: result.verification.verifiedByApp,
            verified_at: result.verification.verifiedAt.toISOString(),
            context: result.verification.verificationContext,
          },
          ...(result.challenge ? {
            [result.challenge.purpose === "date_of_birth_change"
              ? "date_of_birth_attestation"
              : "reassociation_attestation"]: {
              reference: result.challenge.reference,
              purpose: result.challenge.purpose,
              subject_app_user_id: result.challenge.subjectAppUserId,
              verified_at: result.challenge.verifiedAt.toISOString(),
              expires_at: new Date(
                result.challenge.verifiedAt.getTime() + (
                  result.challenge.purpose === "date_of_birth_change"
                    ? DATE_OF_BIRTH_CHANGE_TTL_MS
                    : APP_USER_REASSOCIATION_TTL_MS
                ),
              ).toISOString(),
            },
          } : {}),
        });
      } catch (err) {
        if (err instanceof IdentityNotFoundError) {
          return res.status(404).json({ error: "Identity not found", code: "IDENTITY_NOT_FOUND" });
        }
        if (err instanceof ContactVerificationMismatchError) {
          return res.status(409).json({ error: "Contact does not match the current identity", code: "CONTACT_MISMATCH" });
        }
        if (
          err instanceof ContactVerificationReferenceConflictError
          || err instanceof ContactVerificationReferenceUsedError
        ) {
          return res.status(409).json({ error: err.message, code: err.code });
        }
        console.error(err);
        return res.status(500).json({ error: "Failed to record contact verification" });
      }
    },
  );

  app.post(
    "/api/identity/:befiterId/date-of-birth",
    apiKeyAuth,
    writeRateLimiter,
    async (req: Request, res: Response) => {
      if (req.get("origin") || req.get("referer")) {
        return res.status(403).json({
          error: "Date-of-birth updates must come from an application backend",
          code: "SERVER_TO_SERVER_ONLY",
        });
      }
      if (!isDateOfBirthApp(req.appName)) {
        return res.status(403).json({
          error: "Only BeFiter.com and BeFiter.Store may update date of birth",
          code: "APP_NOT_ALLOWED",
        });
      }

      const parsed = dateOfBirthUpdateRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(422).json({
          error: "Invalid date-of-birth update request",
          code: "VALIDATION_FAILED",
          details: parsed.error.flatten(),
        });
      }
      if (req.appName === "befiter_store" && !parsed.data.storeAuthorization) {
        return res.status(403).json({
          error: "Store must submit its server-side authorization context",
          code: "STORE_AUTHORIZATION_REQUIRED",
        });
      }
      if (req.appName === "befiter_com" && parsed.data.storeAuthorization) {
        return res.status(400).json({
          error: "Store authorization context is not valid for BeFiter.com",
          code: "VALIDATION_FAILED",
        });
      }
      if (req.appName === "befiter_store" && parsed.data.attestationReference) {
        return res.status(400).json({
          error: "Social OTP attestations are not valid for Store updates",
          code: "VALIDATION_FAILED",
        });
      }

      try {
        const result = await storage.updateDateOfBirth({
          befiterId: req.params.befiterId as string,
          appName: req.appName,
          appUserId: parsed.data.appUserId,
          dateOfBirth: parsed.data.dateOfBirth,
          expectedDateOfBirth: parsed.data.expectedDateOfBirth,
          attestationReference: parsed.data.attestationReference,
          storeAuthorization: parsed.data.storeAuthorization,
        });
        return res.json({
          changed: result.changed,
          identity: scopeFitnessGoalsToApp(result.identity, req.appName),
        });
      } catch (error) {
        if (error instanceof DateOfBirthUpdateError) {
          return res.status(error.status).json({ error: error.message, code: error.code });
        }
        console.error(error);
        return res.status(500).json({ error: "Failed to update date of birth" });
      }
    },
  );

  app.post(
    "/api/identity/:befiterId/reassociate-app-user",
    apiKeyAuth,
    writeRateLimiter,
    async (req: Request, res: Response) => {
      if (!isAuthorizedReassociationApp(req.appName)) {
        return res.status(403).json({
          error: "Only the BeFiter.com application may reassociate its user link",
          code: "APP_NOT_ALLOWED",
        });
      }
      if (req.get("origin") || req.get("referer")) {
        return res.status(403).json({
          error: "Reassociation must be requested by an application backend",
          code: "SERVER_TO_SERVER_ONLY",
        });
      }

      const parsed = reassociateAppUserRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: "Invalid reassociation request",
          code: "VALIDATION_FAILED",
          details: parsed.error.flatten(),
        });
      }
      const idempotencyKey = req.get("idempotency-key")?.trim();
      if (
        !idempotencyKey
        || idempotencyKey.length < 8
        || idempotencyKey.length > 128
        || !/^[A-Za-z0-9._:-]+$/.test(idempotencyKey)
      ) {
        return res.status(400).json({
          error: "A valid Idempotency-Key header is required",
          code: "IDEMPOTENCY_KEY_REQUIRED",
        });
      }

      try {
        const result = await storage.reassociateAppUser({
          befiterId: req.params.befiterId as string,
          appName: req.appName!,
          expectedAppUserId: parsed.data.expectedAppUserId,
          newAppUserId: parsed.data.newAppUserId,
          attestationReference: parsed.data.attestationReference,
          idempotencyKey,
        });
        return res.json({
          reassociated: true,
          identity: result.identity,
          reassociation: {
            ...result.reassociation,
            appName: REASSOCIATION_APP_NAME,
            verifiedAt: result.reassociation.verifiedAt.toISOString(),
            changedAt: result.reassociation.changedAt.toISOString(),
          },
        });
      } catch (err) {
        if (err instanceof ReassociationError) {
          return res.status(err.status).json({ error: err.message, code: err.code });
        }
        console.error(err);
        return res.status(500).json({ error: "Failed to reassociate Social account" });
      }
    },
  );

  // Create: smart upsert by email
  // Email exists + same phone   → return existing, link app (200)
  // Email exists + diff phone   → update current_phone, move old to previous_phones, link app (200)
  // Email not found             → create new identity (201)
  // Phone uniqueness is NOT enforced — phone numbers can be recycled by operators
  app.post("/api/identity/create", apiKeyAuth, writeRateLimiter, async (req: Request, res: Response) => {
    try {
      const warnings: string[] = [];
      const incoming = { ...req.body };
      const dobInput = validateOptionalDobInput(incoming.dateOfBirth);
      if (!dobInput.ok) {
        return res.status(422).json({
          error: "dateOfBirth must be a valid YYYY-MM-DD date that is not in the future",
          code: "INVALID_DATE_OF_BIRTH",
        });
      }
      if (req.appName === "befiter_store" && dobInput.value) {
        return res.status(409).json({
          error: "Store must submit DOB through the authorized date-of-birth endpoint",
          code: "DOB_UPDATE_REQUIRES_AUTHORIZED_ENDPOINT",
        });
      }
      if (dobInput.value && req.appName !== "befiter_com") {
        return res.status(403).json({
          error: "Only Social may include DOB during new identity creation",
          code: "APP_NOT_ALLOWED",
        });
      }
      if (incoming.dateOfBirth === null || incoming.dateOfBirth === "") delete incoming.dateOfBirth;
      if (incoming.phone && !incoming.currentPhone) {
        incoming.currentPhone = incoming.phone;
      }
      delete incoming.phone;

      const { appUserId } = incoming;
      if (!appUserId) {
        return res.status(400).json({ error: "appUserId is required" });
      }
      delete incoming.appUserId;

      // Route fitnessGoals + unknown keys + provided metadata into per-app bucket
      const { cleaned, metadata } = extractMetadataBucket(incoming);

      // Lenient phone: try to normalise; if it fails or is missing, quarantine
      // — but only if we have a valid email to anchor the identity.
      const rawEmail = typeof cleaned.email === "string" ? (cleaned.email as string).trim() : "";
      const emailIsValid = isValidEmail(rawEmail);
      const rawPhone = String(cleaned.currentPhone ?? "").trim();
      let normalisedPhone: string | null = null;
      if (rawPhone) {
        try { normalisedPhone = normalisePhone(rawPhone); } catch { normalisedPhone = null; }
      }

      // Reject only when BOTH contact methods are unusable
      if (!emailIsValid && !normalisedPhone) {
        return res.status(422).json({
          error: "At least one usable contact method (email or phone) is required",
          code: "VALIDATION_FAILED",
        });
      }

      let rejectedEmail: string | null = null;
      if (normalisedPhone) {
        cleaned.currentPhone = normalisedPhone;
      } else {
        // Quarantine phone: store nothing in DB column would violate NOT NULL,
        // so persist a unique placeholder; raw is preserved in metadata bucket.
        const placeholder = `unknown-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
        cleaned.currentPhone = placeholder;
        if (rawPhone) {
          metadata.rejectedPhoneAtIntake = rawPhone;
          warnings.push("phone_quarantined");
        } else {
          warnings.push("phone_missing");
        }
      }

      if (!emailIsValid) {
        if (rawEmail) {
          rejectedEmail = rawEmail.slice(0, 254);
          warnings.push("email_quarantined");
        } else {
          warnings.push("email_missing");
        }
        // Use a deterministic quarantine email keyed to (appName, appUserId) so
        // repeated calls from the same caller always hash to the same placeholder
        // and hit the existingByEmail match in createOrUpdateIdentity rather than
        // creating a new row. Phone-based lookup is intentionally avoided: phone
        // is not unique (recycled SIMs) and would risk linking to the wrong person.
        cleaned.email = quarantineEmailForApp(req.appName!, appUserId);
      } else {
        cleaned.email = rawEmail;
      }

      // Tolerant validation: drop any optional Group B field that fails
      // schema-level checks rather than rejecting the whole intake.
      const parsed = tolerantParse(
        insertBefiterIdSchema,
        cleaned,
        new Set(["fullName", "currentPhone", "email"]),
      );
      if (!parsed.ok) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      for (const f of parsed.dropped) warnings.push(`field_dropped:${f}`);

      const matches = await resolveContactMatches(
        parsed.data.email,
        normalisedPhone ?? undefined,
      );
      if (matches.conflict) return contactMatchConflict(res);
      if (
        matches.identity
        && parsed.data.dateOfBirth !== undefined
        && parsed.data.dateOfBirth !== matches.identity.dateOfBirth
      ) {
        return res.status(409).json({
          error: "Existing date of birth must be changed through the authorized date-of-birth endpoint",
          code: "DOB_UPDATE_REQUIRES_AUTHORIZED_ENDPOINT",
        });
      }

      const result = await storage.createOrUpdateIdentity(
        parsed.data as InsertBefiterId, req.appName!, appUserId,
        { metadata, rejectedEmailAtIntake: rejectedEmail },
      );

      const status = result.created ? 201 : 200;
      return res.status(status).json({
        identity: scopeFitnessGoalsToApp(result.identity, req.appName!),
        warnings: warnings.length > 0 ? warnings : undefined,
      });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to create identity" });
    }
  });

  app.put("/api/identity/upsert", apiKeyAuth, writeRateLimiter, async (req: Request, res: Response) => {
    try {
      const warnings: string[] = [];
      const incoming = { ...req.body };
      const dobInput = validateOptionalDobInput(incoming.dateOfBirth);
      if (!dobInput.ok) {
        return res.status(422).json({
          error: "dateOfBirth must be a valid YYYY-MM-DD date that is not in the future",
          code: "INVALID_DATE_OF_BIRTH",
        });
      }
      if (req.appName === "befiter_store" && dobInput.value) {
        return res.status(409).json({
          error: "Store must submit DOB through the authorized date-of-birth endpoint",
          code: "DOB_UPDATE_REQUIRES_AUTHORIZED_ENDPOINT",
        });
      }
      if (dobInput.value && req.appName !== "befiter_com") {
        return res.status(403).json({
          error: "Only Social may include DOB during new identity creation",
          code: "APP_NOT_ALLOWED",
        });
      }
      if (incoming.dateOfBirth === null || incoming.dateOfBirth === "") delete incoming.dateOfBirth;
      const appUserId: string | undefined = incoming.appUserId;
      if (!appUserId || typeof appUserId !== "string") {
        return res.status(400).json({ error: "appUserId is required" });
      }
      delete incoming.appUserId;

      const { cleaned, metadata } = extractMetadataBucket(incoming);
      const appName = req.appName!;

      // Tolerant phone: try to normalise; if it fails, keep the raw value for
      // lookup but mark as quarantinable. We'll only 422 on the create path
      // when both contact methods are unusable.
      let upsertPhoneNormalisedOk = true;
      const rawPhoneForCreate: string = cleaned.phone ? String(cleaned.phone) : "";
      if (cleaned.phone) {
        try {
          cleaned.phone = normalisePhone(String(cleaned.phone));
        } catch {
          upsertPhoneNormalisedOk = false;
          // Never let an unparseable phone reach a PATCH and overwrite a
          // good `currentPhone`. We still keep `rawPhoneForCreate` so the
          // create branch below can quarantine it on a brand-new identity.
          delete cleaned.phone;
          warnings.push("phone_quarantined");
        }
      }

      // Sanitise email; if invalid and we have a phone, we'll quarantine on create
      const rawEmail = typeof cleaned.email === "string" ? (cleaned.email as string).trim() : "";
      const emailIsValid = isValidEmail(rawEmail);
      const profileForPatch: Record<string, unknown> = { ...cleaned };
      if (rawEmail && !emailIsValid) {
        // never PATCH email with a bad value
        delete profileForPatch.email;
        warnings.push("email_quarantined");
      } else if (emailIsValid) {
        profileForPatch.email = rawEmail;
      } else {
        delete profileForPatch.email;
      }

      const parseProfile = tolerantParse(
        upsertBefiterIdSchema.omit({ appUserId: true }),
        profileForPatch,
        new Set(["fullName", "phone", "email"]),
      );
      if (!parseProfile.ok) {
        return res.status(400).json({ error: "Validation failed", details: parseProfile.error.flatten() });
      }
      for (const f of parseProfile.dropped) warnings.push(`field_dropped:${f}`);
      const normalisedProfileData: PatchBefiterId = parseProfile.data as PatchBefiterId;

      const contactMatches = await resolveContactMatches(
        typeof normalisedProfileData.email === "string" ? normalisedProfileData.email : undefined,
        typeof normalisedProfileData.phone === "string" ? normalisedProfileData.phone : undefined,
      );
      if (contactMatches.conflict) return contactMatchConflict(res);

      const byAppUserId = await storage.lookupByAppUserId(appName, appUserId);
      if (
        byAppUserId
        && contactMatches.identity
        && contactMatches.identity.id !== byAppUserId.id
      ) {
        return contactMatchConflict(res);
      }
      if (
        (byAppUserId || contactMatches.identity)
        && normalisedProfileData.dateOfBirth !== undefined
        && normalisedProfileData.dateOfBirth !== (byAppUserId ?? contactMatches.identity)?.dateOfBirth
      ) {
        return res.status(409).json({
          error: "Existing date of birth must be changed through the authorized date-of-birth endpoint",
          code: "DOB_UPDATE_REQUIRES_AUTHORIZED_ENDPOINT",
        });
      }
      if (byAppUserId || contactMatches.identity) {
        delete normalisedProfileData.dateOfBirth;
      }
      if (byAppUserId) {
        if (Object.keys(normalisedProfileData).length > 0 || Object.keys(metadata).length > 0) {
          await storage.patchIdentity(byAppUserId.id, normalisedProfileData, appName, { metadata });
        }
        const identity = await storage.getIdentity(byAppUserId.id);
        return res.json({ identity: identity ? scopeFitnessGoalsToApp(identity, appName) : identity, matched_by: "appUserId", warnings: warnings.length > 0 ? warnings : undefined });
      }

      if (typeof normalisedProfileData.email === "string") {
        const byEmail = contactMatches.emailIdentity;
        if (byEmail) {
          await storage.ensureAppLink(byEmail.id, appName, appUserId);
          if (Object.keys(normalisedProfileData).length > 0 || Object.keys(metadata).length > 0) {
            await storage.patchIdentity(byEmail.id, normalisedProfileData, appName, { metadata });
          }
          const identity = await storage.getIdentity(byEmail.id);
          return res.json({ identity: identity ? scopeFitnessGoalsToApp(identity, appName) : identity, matched_by: "email", warnings: warnings.length > 0 ? warnings : undefined });
        }
      }

      if (typeof normalisedProfileData.phone === "string") {
        const byPhone = contactMatches.phoneMatches[0];
        if (byPhone) {
          await storage.ensureAppLink(byPhone.id, appName, appUserId);
          if (Object.keys(normalisedProfileData).length > 0 || Object.keys(metadata).length > 0) {
            await storage.patchIdentity(byPhone.id, normalisedProfileData, appName, { metadata });
          }
          const identity = await storage.getIdentity(byPhone.id);
          return res.json({ identity: identity ? scopeFitnessGoalsToApp(identity, appName) : identity, matched_by: "phone", warnings: warnings.length > 0 ? warnings : undefined });
        }
      }

      // Create path: tolerant — accept if at least one of (email, phone) is usable.
      const fullName = normalisedProfileData.fullName;
      if (!fullName) {
        return res.status(422).json({ error: "fullName is required to create a new identity", code: "VALIDATION_FAILED" });
      }
      const phoneStr = typeof normalisedProfileData.phone === "string"
        ? normalisedProfileData.phone
        : (rawPhoneForCreate || "");
      let createPhone: string;
      if (phoneStr && upsertPhoneNormalisedOk) {
        try { createPhone = normalisePhone(phoneStr); }
        catch { createPhone = ""; }
      } else { createPhone = ""; }

      if (!emailIsValid && !createPhone) {
        return res.status(422).json({
          error: "At least one usable contact method (email or phone) is required",
          code: "VALIDATION_FAILED",
        });
      }
      if (!createPhone) {
        createPhone = `unknown-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
        if (rawPhoneForCreate) {
          metadata.rejectedPhoneAtIntake = rawPhoneForCreate;
          if (!warnings.includes("phone_quarantined")) warnings.push("phone_quarantined");
        } else {
          warnings.push("phone_missing");
        }
      }

      let createEmail: string;
      let rejectedEmail: string | null = null;
      if (emailIsValid) {
        createEmail = rawEmail.toLowerCase();
      } else {
        if (rawEmail) {
          rejectedEmail = rawEmail.slice(0, 254);
        } else if (!warnings.includes("email_missing")) {
          warnings.push("email_missing");
        }
        createEmail = quarantineEmailForApp(appName, appUserId);
      }

      const { phone: _p, email: _e, ...restProfile } = normalisedProfileData;
      const insertData: InsertBefiterId = {
        ...(restProfile as Partial<InsertBefiterId>),
        fullName,
        email: createEmail,
        currentPhone: createPhone,
      } as InsertBefiterId;
      const result = await storage.createOrUpdateIdentity(
        insertData,
        appName,
        appUserId,
        { metadata, rejectedEmailAtIntake: rejectedEmail },
      );
      const statusCode = result.created ? 201 : 200;
      const matchedBy = result.created ? "created" : "email";
      return res.status(statusCode).json({
        identity: scopeFitnessGoalsToApp(result.identity, appName),
        matched_by: matchedBy,
        warnings: warnings.length > 0 ? warnings : undefined,
      });
    } catch (err) {
      if (err instanceof EmailTakenError || (err as { code?: string })?.code === "EMAIL_TAKEN") {
        return res.status(409).json({ error: "Email already in use" });
      }
      console.error(err);
      return res.status(500).json({ error: "Failed to upsert identity" });
    }
  });

  app.put("/api/identity/:befiterId", apiKeyAuth, writeRateLimiter, async (req: Request, res: Response) => {
    try {
      const existing = await storage.getIdentity(req.params.befiterId);
      if (!existing) return res.status(404).json({ error: "Identity not found" });
      const linked = existing.appLinks.some(l => l.appName === req.appName);
      if (!linked) return res.status(403).json({ error: "Forbidden - identity not linked to your application" });
      const requestedDob = req.body?.dateOfBirth === "" || req.body?.dateOfBirth == null
        ? null
        : req.body.dateOfBirth;
      if (
        req.body && Object.hasOwn(req.body, "dateOfBirth")
        && requestedDob !== existing.dateOfBirth
      ) {
        return res.status(409).json({
          error: "Date of birth must be changed through the authorized date-of-birth endpoint",
          code: "DOB_UPDATE_REQUIRES_AUTHORIZED_ENDPOINT",
        });
      }

      const warnings: string[] = [];
      const body = { ...req.body };
      delete body.dateOfBirth;
      delete body.currentPhone;
      delete body.previousPhones;
      delete body.phone;
      delete body.email;
      delete body.id;
      delete body.createdAt;
      delete body.identityTag;

      // Route fitnessGoals + unknown keys + provided metadata into per-app bucket
      const { cleaned, metadata } = extractMetadataBucket(body);

      const parseResult = tolerantParse(updateBefiterIdSchema, cleaned, new Set());
      if (!parseResult.ok) {
        return res.status(400).json({ error: "Validation failed", details: parseResult.error.flatten() });
      }
      for (const f of parseResult.dropped) warnings.push(`field_dropped:${f}`);

      // updateIdentity writes to befiter_ids columns only — strip metadata key
      // (it lives on app_links, not befiter_ids).
      const { metadata: _md, ...columnData } = parseResult.data as Record<string, unknown>;

      let updated;
      if (Object.keys(columnData).length > 0) {
        updated = await storage.updateIdentity(req.params.befiterId, columnData as UpdateBefiterId, req.appName!);
      } else {
        updated = existing;
      }
      if (Object.keys(metadata).length > 0) {
        // patchIdentity with empty data still merges metadata into the per-app bucket
        updated = await storage.patchIdentity(req.params.befiterId, {} as PatchBefiterId, req.appName!, { metadata });
      }
      return res.json({ identity: updated ? scopeFitnessGoalsToApp(updated, req.appName!) : updated, warnings: warnings.length > 0 ? warnings : undefined });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to update identity" });
    }
  });

  app.patch("/api/identity/:id", apiKeyAuth, writeRateLimiter, async (req: Request, res: Response) => {
    try {
      const existing = await storage.getIdentity(req.params.id);
      if (!existing || !existing.appLinks.some(link => link.appName === req.appName)) {
        return res.status(403).json({ error: "Forbidden - identity not linked to your application" });
      }
      const requestedDob = req.body?.dateOfBirth === "" || req.body?.dateOfBirth == null
        ? null
        : req.body.dateOfBirth;
      if (
        req.body && Object.hasOwn(req.body, "dateOfBirth")
        && requestedDob !== existing.dateOfBirth
      ) {
        return res.status(409).json({
          error: "Date of birth must be changed through the authorized date-of-birth endpoint",
          code: "DOB_UPDATE_REQUIRES_AUTHORIZED_ENDPOINT",
        });
      }
      const warnings: string[] = [];
      const { cleaned, metadata } = extractMetadataBucket({ ...req.body });
      delete cleaned.dateOfBirth;
      // Drop email if malformed - never let bad values overwrite a good email
      if (typeof cleaned.email === "string" && !isValidEmail((cleaned.email as string).trim())) {
        delete cleaned.email;
        warnings.push("email_quarantined");
      }
      const parseResult = tolerantParse(patchBefiterIdSchema, cleaned, new Set());
      if (!parseResult.ok) {
        return res.status(400).json({ error: "Validation failed", details: parseResult.error.flatten() });
      }
      for (const f of parseResult.dropped) warnings.push(`field_dropped:${f}`);
      const data = { ...parseResult.data };
      if (data.phone) {
        try {
          data.phone = normalisePhone(data.phone);
        } catch (phoneErr: any) {
          return res.status(422).json({ error: "Invalid phone number", details: phoneErr.message });
        }
      }

      const updated = await storage.patchIdentity(req.params.id, data, req.appName!, { metadata });
      return res.json({ identity: scopeFitnessGoalsToApp(updated, req.appName!), warnings: warnings.length > 0 ? warnings : undefined });
    } catch (err) {
      if (err instanceof IdentityNotFoundError || (err as { code?: string })?.code === "IDENTITY_NOT_FOUND") {
        return res.status(404).json({ error: "Identity not found" });
      }
      if (err instanceof EmailTakenError || (err as { code?: string })?.code === "EMAIL_TAKEN") {
        return res.status(409).json({ error: "Email already in use" });
      }
      console.error(err);
      return res.status(500).json({ error: "Failed to patch identity" });
    }
  });

  app.post("/api/identity/:befiterId/link", apiKeyAuth, writeRateLimiter, async (req: Request, res: Response) => {
    try {
      const existing = await storage.getIdentity(req.params.befiterId);
      if (!existing) return res.status(404).json({ error: "Identity not found" });

      const { appUserId, email, phone } = req.body;
      if (!appUserId) {
        return res.status(400).json({ error: "appUserId is required" });
      }
      if (typeof email !== "string" || typeof phone !== "string" || !email.trim() || !phone.trim()) {
        return res.status(400).json({ error: "email and phone are required to match the current identity" });
      }
      const normalizedEmail = email.trim().toLowerCase();
      let normalizedLinkPhone: string;
      try {
        normalizedLinkPhone = normalisePhone(phone);
      } catch {
        return res.status(422).json({ error: "Invalid phone number" });
      }

      const matches = await resolveContactMatches(normalizedEmail, normalizedLinkPhone);
      if (
        matches.conflict
        || (matches.emailIdentity && matches.emailIdentity.id !== existing.id)
        || matches.phoneMatches.some((identity) => identity.id !== existing.id)
      ) {
        return contactMatchConflict(res);
      }

      if (!existing.email || normalizedEmail !== existing.email.toLowerCase()) {
        return res.status(403).json({ error: "Forbidden - provided credentials do not match identity record" });
      }
      if (normalizedLinkPhone !== existing.currentPhone) {
        return res.status(403).json({ error: "Forbidden - provided credentials do not match identity record" });
      }

      const alreadyLinked = existing.appLinks.find(l => l.appName === req.appName);
      if (alreadyLinked) {
        return res.status(409).json({ error: "This app is already linked to this identity" });
      }

      await storage.linkApp(req.params.befiterId, req.appName!, appUserId);
      const identity = await storage.getIdentity(req.params.befiterId);
      return res.status(201).json({ identity: identity ? scopeFitnessGoalsToApp(identity, req.appName!) : identity });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to link app" });
    }
  });

  app.get("/api/identity/:befiterId", apiKeyAuth, readRateLimiter, async (req: Request, res: Response) => {
    try {
      const identity = await storage.getIdentity(req.params.befiterId);
      if (!identity) return res.status(404).json({ error: "Identity not found" });
      const linked = identity.appLinks.some(l => l.appName === req.appName);
      if (!linked) return res.status(404).json({ error: "Identity not found" });
      return res.json({ identity: scopeFitnessGoalsToApp(identity, req.appName!) });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to fetch identity" });
    }
  });

  // ─── Leads API (public, api-key protected) ───────────────────────────────

  app.post("/api/leads", apiKeyAuth, writeRateLimiter, async (req: Request, res: Response) => {
    try {
      const parseResult = insertLeadSchema.safeParse(req.body);
      if (!parseResult.success) {
        return res.status(400).json({ error: "Validation failed", details: parseResult.error.flatten() });
      }
      let phone: string;
      try {
        phone = normalisePhone(parseResult.data.phone);
      } catch (phoneErr: any) {
        return res.status(422).json({ error: "Invalid phone number", details: phoneErr.message });
      }
      const data = { ...parseResult.data, phone };
      const lead = await storage.createLead(data, req.appName!);
      return res.status(201).json(lead);
    } catch (err: any) {
      if (err?.code === "23505") {
        return res.status(409).json({ error: "A lead with this storeLeadId already exists" });
      }
      console.error(err);
      return res.status(500).json({ error: "Failed to create lead" });
    }
  });

  app.patch("/api/leads/:id", apiKeyAuth, writeRateLimiter, async (req: Request, res: Response) => {
    try {
      const parseResult = patchLeadSchema.safeParse(req.body);
      if (!parseResult.success) {
        return res.status(400).json({ error: "Validation failed", details: parseResult.error.flatten() });
      }
      const data = { ...parseResult.data };
      if (data.phone) {
        try {
          data.phone = normalisePhone(data.phone);
        } catch (phoneErr: any) {
          return res.status(422).json({ error: "Invalid phone number", details: phoneErr.message });
        }
      }
      const lead = await storage.patchLead(req.params.id, data, req.appName!);
      return res.json(lead);
    } catch (err) {
      if (err instanceof LeadNotFoundError) {
        return res.status(404).json({ error: "Lead not found" });
      }
      console.error(err);
      return res.status(500).json({ error: "Failed to update lead" });
    }
  });

  app.get("/api/leads/lookup", apiKeyAuth, readRateLimiter, async (req: Request, res: Response) => {
    try {
      const storeLeadId = req.query.storeLeadId as string;
      if (!storeLeadId) return res.status(400).json({ error: "storeLeadId query param is required" });
      const lead = await storage.getLeadByStoreId(storeLeadId, req.appName!);
      if (!lead) return res.json({ found: false });
      return res.json({ found: true, lead });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to lookup lead" });
    }
  });

  // ─── Leads Admin (dashboard) ──────────────────────────────────────────────

  // ─── Admin Webhook Events ────────────────────────────────────────────────

  app.get("/admin/webhooks", requireAdminSession, async (req: Request, res: Response, next) => {
    try {
      const status = typeof req.query.status === "string" ? req.query.status : undefined;
      const limit = Math.min(parseInt(String(req.query.limit ?? "100"), 10) || 100, 500);
      const events = await storage.listWebhookEvents(status, limit);
      res.json({
        events,
        channels: {
          com: { configured: isChannelConfigured("com") },
          store: { configured: isChannelConfigured("store") },
        },
      });
    } catch (err) { next(err); }
  });

  app.post("/admin/webhooks/:id/retry", requireAdminSession, async (req: Request, res: Response, next) => {
    try {
      await retryWebhookNow(req.params.id as string);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  app.get("/admin/leads", requireAdminSession, async (req: Request, res: Response, next) => {
    if ((req.headers["accept"] || "").startsWith("text/html")) return next();
    try {
      const query = (req.query.q as string) || "";
      const status = (req.query.status as string) || "";
      const rawPage = parseInt((req.query.page as string) || "1", 10);
      const rawLimit = parseInt((req.query.limit as string) || "50", 10);
      const page = Math.max(1, isNaN(rawPage) ? 1 : rawPage);
      const limit = Math.min(200, Math.max(1, isNaN(rawLimit) ? 50 : rawLimit));
      const result = await storage.searchLeads(query, page, limit, status || undefined);
      return res.json(result);
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to fetch leads" });
    }
  });

  app.get("/admin/metrics", requireAdminSession, async (_req: Request, res: Response, next) => {
    try {
      const metrics = await storage.getMetrics();
      return res.json(metrics);
    } catch (err) { next(err); }
  });

  app.get("/admin/intake-issues", requireAdminSession, async (req: Request, res: Response, next) => {
    if ((req.headers["accept"] || "").startsWith("text/html")) return next();
    try {
      const rawPage = parseInt((req.query.page as string) || "1", 10);
      const rawLimit = parseInt((req.query.limit as string) || "50", 10);
      const page = Math.max(1, isNaN(rawPage) ? 1 : rawPage);
      const limit = Math.min(200, Math.max(1, isNaN(rawLimit) ? 50 : rawLimit));
      const result = await storage.searchIntakeIssues(page, limit);
      return res.json(result);
    } catch (err) { next(err); }
  });

  app.post("/admin/intake-issues/:id/fix-email", requireAdminSession, async (req: Request, res: Response) => {
    try {
      const { email } = req.body ?? {};
      if (!email || typeof email !== "string") return res.status(400).json({ error: "email is required" });
      const adminUsername = req.session.adminUsername || "admin";
      const identity = await storage.clearRejectedEmail(req.params.id as string, email, adminUsername);
      return res.json({ identity });
    } catch (err) {
      if (err instanceof IdentityNotFoundError) return res.status(404).json({ error: "Identity not found" });
      if (err instanceof EmailTakenError) return res.status(409).json({ error: "Email already in use" });
      const msg = err instanceof Error ? err.message : String(err);
      console.error(err);
      return res.status(400).json({ error: msg });
    }
  });

  app.get("/admin/lead/:id", requireAdminSession, async (req: Request, res: Response, next) => {
    if ((req.headers["accept"] || "").startsWith("text/html")) return next();
    try {
      const lead = await storage.getLeadById(req.params.id as string);
      if (!lead) return res.status(404).json({ error: "Lead not found", code: "LEAD_NOT_FOUND" });
      return res.json(lead);
    } catch (err) { next(err); }
  });

  return httpServer;
}
