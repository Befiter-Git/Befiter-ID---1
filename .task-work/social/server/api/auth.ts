import type { Express, Request, Response, NextFunction } from "express";
import { storage } from "../storage";
import {
  clearWebSessionCookie,
  getRequestSessionToken,
  isCookieMutationOriginAllowed,
  sessionDelivery,
  setWebSessionCookie,
} from "../security/authSessions";
import { db } from "../db";
import { adminUsers, loginOtps, termsAgreements, users, memberProfiles, type User } from "@shared/schema";
import { and, desc, eq } from "drizzle-orm";
import crypto from "crypto";
import bcrypt from "bcrypt";
const authErrorName = (error: unknown): string =>
  error instanceof Error ? error.name : "UnknownError";
import { z } from "zod";
import { CURRENT_TERMS_VERSION } from "@shared/constants/terms";
import { calculateAgeFromDateOfBirth, deriveAgeFromDateOfBirth } from "@shared/utils/date-of-birth";
import { hasStudioCompletion } from "../auth/studioCompletion";
import { registerProfessionalSchema, formatZodError } from "../lib/validation";
import { calculateCompleteProfile, calculateTrueAge, calculateFitnessScore, calculateTargetWeight, type BMIInput } from "@shared/utils/bmi-calculations";
import { sendSignupWelcomeEmail, sendOtpEmail } from "../email";
import { lookupBefiterIDForProvisioning, upsertBefiterIdentity, updateBefiterIdentityDateOfBirth, getBefiterProfile, normalizePhoneE164, VerifiedReturnCheckError, reassociateDeletedSocialReturn, type BefiterIdentity, type IdentityContactType } from "../befiter-id-service";
import { syncVerifiedMemberIdentity, VerifiedMemberIdentitySyncError } from "../services/verifiedMemberIdentity";
import { syncStoreByBefiterId } from "../store-sync-service";
import { syncProfileFromBefiterId } from "../utils/sync-profile-from-befiter-id";
import { refreshBefiterProfile } from "../auth/identityProfileRefresh";
import { isDisposableEmail } from "../utils/disposableEmails";
import { registerLimiter, loginLimiter, otpLimiter, otpVerifyLimiter } from "../middleware/rateLimits";
import { sendPhoneOtp, PhoneOtpProviderUnavailableError } from "../phone-otp-service";
import { isDevelopmentDummyOtpContact, takeDevelopmentDummyOtp } from "../dev/dummyOtpDelivery";
import { requireAdmin } from "../middleware/adminAuth";
import { selectCanonicalPhoneAccount } from "../auth/phone-account-selection";
import { selectSignupVerificationChannel } from "../auth/signup-contact-selection";
import { checkStoreIdentityDeletion, createVerifiedIdentityReturn, isVerifiedIdentityReturnSchemaReady, persistBefiterIdentityLink } from "../services/accountDeletionIdentity";

// Validation schemas for input normalization
const loginSchema = z.object({
  email: z.string().email().trim().toLowerCase().optional(),
  identifier: z.string().trim().min(1).optional(),
  password: z.string().min(1, "Password is required")
}).refine((value) => Boolean(value.email || value.identifier), {
  message: "Email or phone is required",
  path: ["identifier"],
});

const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email().optional(),
  password: z.string()
    .min(8, "Password must be at least 8 characters")
    .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
    .regex(/[0-9]/, "Password must contain at least one number")
    .regex(/[!@#$%^&*(),.?":{}|<>]/, "Password must contain at least one special character"),
  // New-flow: fullName is split into firstName/lastName; old-flow: firstName/lastName sent directly
  fullName: z.string().trim().optional(),
  firstName: z.string().trim().optional(),
  lastName: z.string().trim().optional(),
  // OTP tokens prove the contact selected for account creation.
  otpToken: z.string().optional(),
  // Active-member registration requires this WhatsApp OTP token.
  phoneOtpToken: z.string().optional(),
  userType: z.string().optional(),
  username: z.string().optional(),
  profilePhoto: z.string().optional(),
  activityLevel: z.string().optional(),
  interests: z.array(z.string()).optional().default([]),
  fitnessGoals: z.array(z.string()).optional().default([]),
  height: z.number().optional(),
  weight: z.number().optional(),
  heightUnit: z.string().optional(),
  weightUnit: z.string().optional(),
  dateOfBirth: z.string().optional(),
  gender: z.string().optional(),
  phone: z.string().trim().optional(),
  hasAgreedToTerms: z.boolean().optional()
});

const SALT_ROUNDS = 12;

const PHONE_OTP_KEY_PREFIX = "phone:";
function phoneOtpKey(phone: string): string {
  return `${PHONE_OTP_KEY_PREFIX}${normalizePhoneE164(phone)}`;
}

function isPhoneIdentifier(identifier: string): boolean {
  return !identifier.includes("@");
}

type PhoneAccountResolution =
  | { status: "account"; phone: string; user: User; identity?: BefiterIdentity }
  | { status: "identity-only"; phone: string; identity: BefiterIdentity }
  | { status: "new"; phone: string }
  | { status: "unavailable"; phone: string }
  | { status: "conflict"; phone: string };

/**
 * Resolve Phone to the one local account that owns it.
 *
 * Legacy Email-first users may not have Phone copied into their local profile,
 * even though both identifiers are already joined in BeFiter ID. In that case
 * resolve the BeFiter identity back to the local account by stable identity id
 * or its associated Email. Never create or merge accounts in this resolver.
 */
async function resolvePhoneAccount(rawPhone: string): Promise<PhoneAccountResolution> {
  const phone = normalizePhoneE164(rawPhone);
  if (!phone) return { status: "new", phone: "" };

  const localUsers = await storage.getUsersByPhone(phone);
  if (new Set(localUsers.map((user) => user.id)).size > 1) {
    return { status: "conflict", phone };
  }

  const lookup = await lookupBefiterIDForProvisioning("", phone);
  if (lookup.status === "unavailable") {
    const localSelection = selectCanonicalPhoneAccount(localUsers, []);
    return localSelection.status === "account"
      ? { status: "account", phone, user: localSelection.account }
      : { status: "unavailable", phone };
  }
  if (lookup.status === "conflict") return { status: "conflict", phone };
  if (lookup.status === "not_found") {
    const localSelection = selectCanonicalPhoneAccount(localUsers, []);
    return localSelection.status === "account"
      ? { status: "account", phone, user: localSelection.account }
      : { status: "new", phone };
  }
  const identity = lookup.identity;
  if (localUsers.length === 1) {
    const localUser = localUsers[0];
    const identityEmail = identity.email?.trim().toLowerCase();
    if (
      (localUser.befiterId && identity.id && localUser.befiterId !== identity.id) ||
      (localUser.email && identityEmail && localUser.email.toLowerCase() !== identityEmail)
    ) {
      return { status: "conflict", phone };
    }
  }

  const candidates: User[] = [];
  if (identity.id) {
    const idMatches = await db.select().from(users).where(eq(users.befiterId, identity.id));
    candidates.push(...idMatches);
  }
  const identityEmail = identity.email?.trim().toLowerCase();
  if (identityEmail) {
    const emailUser = await storage.getUserByEmail(identityEmail);
    if (emailUser) candidates.push(emailUser);
  }

  const identitySelection = selectCanonicalPhoneAccount(localUsers, candidates);
  if (identitySelection.status === "conflict") return { status: "conflict", phone };
  return identitySelection.status === "account"
    ? { status: "account", phone, user: identitySelection.account, identity }
    : { status: "identity-only", phone, identity };
}

async function getSingleUserByPhone(phone: string) {
  const resolution = await resolvePhoneAccount(phone);
  return resolution.status === "account" ? resolution.user : undefined;
}

async function persistTrustedPhoneLink(resolution: Extract<PhoneAccountResolution, { status: "account" }>) {
  if (!resolution.identity) return;

  const { user, phone, identity } = resolution;
  if ((await checkStoreIdentityDeletion(identity.id)) !== "clear") return;
  if (!user.befiterId && identity.id) {
    if (!(await persistBefiterIdentityLink(user.id, identity.id))) return;
  }

  if (user.userType === "active-user") {
    const profile = await storage.getActiveUserProfile(user.id);
    if (profile) {
      if (normalizePhoneE164(profile.phone) !== phone) {
        await storage.updateActiveUserProfile(user.id, { phone });
      }
    } else {
      await storage.createActiveUserProfile({ userId: user.id, phone });
    }
  }
}

// Generate session token
function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

// Session expires in 30 days
function getSessionExpiry(): Date {
  const expiry = new Date();
  expiry.setDate(expiry.getDate() + 30);
  return expiry;
}

function sendVerifiedReturnError(res: Response, error: unknown): boolean {
  const reason = error instanceof VerifiedReturnCheckError ? error.reason : "";
  if (error instanceof Error && error.message === "verified_return_otp_already_used") {
    res.status(400).json({ error: "This code was already used. Please request a new code." });
    return true;
  }
  if (
    reason === "conflict" ||
    reason === "identity_mismatch" ||
    reason === "contact_mismatch" ||
    reason === "not_verified" ||
    (error instanceof Error && (
      error.message.startsWith("verified_return_identity_conflict") ||
      error.message.startsWith("verified_return_already_completed") ||
      error.message.startsWith("verified_return_in_progress") ||
      error.message.startsWith("verified_return_pending_identity_changed")
    ))
  ) {
    res.status(409).json({
      error: "We couldn't safely match this verified contact to one BeFiter account. Please contact support.",
    });
    return true;
  }
  if (
    reason === "disabled" ||
    reason === "unavailable" ||
    reason === "wrong_app" ||
    (error instanceof Error && error.message.startsWith("verified_return_schema_unavailable")) ||
    (error instanceof Error && (
      error.message.startsWith("verified_return_tombstone_missing")
    ))
  ) {
    res.status(503).json({
      error: "We couldn't complete the secure account check. Please request a new code and try again.",
    });
    return true;
  }
  if ((error as any)?.code === "23505") {
    res.status(409).json({
      error: "This identity is already linked to an account. Please contact support.",
    });
    return true;
  }
  return false;
}

async function createReturningSocialAccount(
  identity: BefiterIdentity,
  contactType: IdentityContactType,
  verifiedContact: string,
  otpToken: string,
  req: Request,
): Promise<{ user: User; sessionToken: string }> {
  if (!(await storage.consumeOtpToken(otpToken))) {
    throw new Error("verified_return_otp_already_used");
  }
  const nameParts = (identity.fullName || "").trim().split(/\s+/).filter(Boolean);
  const firstName = nameParts[0] || "Member";
  const lastName = nameParts.slice(1).join(" ");
  const baseUsername = contactType === "email"
    ? verifiedContact.split("@")[0]
    : `member${verifiedContact.slice(-4)}`;
  const username = `${baseUsername.replace(/[^a-zA-Z0-9_]/g, "").toLowerCase().slice(0, 24) || "member"}_${crypto.randomBytes(3).toString("hex")}`;
  const sessionToken = generateSessionToken();
  const centralEmail = (identity.email || "").trim().toLowerCase();
  const centralPhone = normalizePhoneE164(identity.currentPhone ?? identity.phone ?? "");
  const verifiedEmail = contactType === "email"
    ? verifiedContact
    : identity.contact_verification?.email?.verified === true && centralEmail
      ? centralEmail
      : null;
  const verifiedPhone = contactType === "phone"
    ? verifiedContact
    : identity.contact_verification?.phone?.verified === true
      ? centralPhone
      : null;
  const user = await createVerifiedIdentityReturn({
    identityId: identity.id,
    identitySnapshot: identity,
    email: verifiedEmail,
    phone: verifiedPhone,
    firstName,
    lastName,
    username,
    password: await bcrypt.hash(crypto.randomBytes(32).toString("hex"), SALT_ROUNDS),
    verificationMethod: contactType,
    sessionToken,
    expiresAt: getSessionExpiry(),
    deviceInfo: req.headers["user-agent"] || "Verified account return",
    verificationContact: verifiedContact,
    verificationContactType: contactType,
    authorizeReassociation: async (oldUserId, newUserId, intent) => {
      return reassociateDeletedSocialReturn(
        identity.id, oldUserId, newUserId, contactType, verifiedContact, identity, intent,
      );
    },
  });
  return { user, sessionToken };
}

// Authentication middleware
export async function authenticate(req: Request, res: Response, next: NextFunction) {
  try {
    const sessionToken = getRequestSessionToken(req);

    if (!sessionToken) {
      return res.status(401).json({ message: 'No session token' });
    }
    if (!isCookieMutationOriginAllowed(req)) {
      return res.status(403).json({ message: 'Request origin is not allowed' });
    }

    const session = await storage.getSession(sessionToken);
    if (!session) {
      return res.status(401).json({ message: 'Invalid or expired session' });
    }

    const user = await storage.getUser(session.userId);
    if (!user) {
      return res.status(401).json({ message: 'User not found' });
    }
    if (!user.isActive) {
      return res.status(401).json({ message: 'This account is no longer active' });
    }
    // Attach user to request object
    (req as any).user = user;
    if (req.headers.authorization) setWebSessionCookie(req, res, sessionToken);
    next();
  } catch (error) {
    console.error('Authentication error:', authErrorName(error));
    res.status(500).json({ message: 'Internal server error' });
  }
}

export function registerAuthRoutes(app: Express) {
  if (process.env.NODE_ENV === "development") {
    app.post("/api/dev/test-otp/retrieve", authenticate, requireAdmin, async (req, res) => {
      res.setHeader("Cache-Control", "no-store, private");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("X-Robots-Tag", "noindex, nofollow");

      const hasEmail = typeof req.body?.email === "string";
      const hasPhone = typeof req.body?.phone === "string";
      if (hasEmail === hasPhone) {
        return res.status(400).json({ error: "Provide one synthetic email or phone." });
      }

      const channel = hasEmail ? "email" : "phone";
      const purpose = req.body?.purpose ?? "login";
      if (purpose !== "login" && purpose !== "account_deletion") {
        return res.status(400).json({ error: "Invalid OTP retrieval purpose." });
      }
      const contact = hasEmail
        ? req.body.email.trim().toLowerCase()
        : normalizePhoneE164(req.body.phone);
      if (!contact || !isDevelopmentDummyOtpContact(channel, contact)) {
        return res.status(404).json({ error: "No active synthetic development OTP." });
      }

      const otpKey = purpose === "account_deletion"
        ? channel === "email"
          ? `account-deletion:${contact}`
          : `account-deletion:phone:${contact}`
        : channel === "email" ? contact : phoneOtpKey(contact);
      const [storedOtp] = await db.select({
        used: loginOtps.used,
        expiresAt: loginOtps.expiresAt,
      }).from(loginOtps)
        .where(eq(loginOtps.email, otpKey))
        .orderBy(desc(loginOtps.id))
        .limit(1);
      if (!storedOtp || storedOtp.used || storedOtp.expiresAt <= new Date()) {
        takeDevelopmentDummyOtp(channel, contact);
        return res.status(404).json({ error: "No active synthetic development OTP." });
      }

      const otp = takeDevelopmentDummyOtp(channel, contact);
      if (!otp || otp.expiresAt <= new Date()) {
        return res.status(404).json({ error: "No active synthetic development OTP." });
      }
      return res.json({ otp: otp.code, expiresAt: otp.expiresAt.toISOString() });
    });
  }

  // POST /api/auth/register - Register new user
  app.post('/api/auth/register', registerLimiter, async (req, res) => {
    try {
      // Validate and normalize input
      const validationResult = registerSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({ 
          message: 'Invalid input', 
          errors: validationResult.error.issues 
        });
      }

      const { 
        email, password, fullName, userType,
        username, profilePhoto, activityLevel, interests, fitnessGoals,
        height, weight, heightUnit, weightUnit, dateOfBirth, gender, phone,
        otpToken, phoneOtpToken, hasAgreedToTerms
      } = validationResult.data;
      const normalizedPhone = phone ? normalizePhoneE164(phone) : null;
      const isActiveUser = (userType || "active-user") === "active-user";
      const syntheticDevelopmentPhone = Boolean(
        normalizedPhone && isDevelopmentDummyOtpContact("phone", normalizedPhone),
      );

      if (isActiveUser && !email && !normalizedPhone) {
        return res.status(400).json({ message: "A valid WhatsApp phone number is required." });
      }
      if (isActiveUser && !normalizedPhone) {
        return res.status(400).json({ message: "A valid WhatsApp phone number is required." });
      }
      if (!isActiveUser && !email) {
        return res.status(400).json({ message: "An email address is required for this account type." });
      }
      if (phone && !normalizedPhone) {
        return res.status(400).json({ message: "Enter a valid phone number." });
      }
      if (isActiveUser && hasAgreedToTerms !== true) {
        return res.status(400).json({ message: "Please accept the BeFiter user terms before creating your account." });
      }
      // Anti-fake-account: block disposable email domains
      if (email && isDisposableEmail(email)) {
        return res.status(400).json({ message: 'Please use a real, non-disposable email address.' });
      }

      const verificationSelection = selectSignupVerificationChannel({
        email,
        phone: normalizedPhone || undefined,
        otpToken,
        phoneOtpToken,
        requirePhone: isActiveUser,
      });
      if (!verificationSelection.ok) {
        return res.status(400).json({ message: verificationSelection.message });
      }

      // Reject duplicate contacts before consuming an OTP. The browser performs
      // the same availability check before sending a code, but this protects the
      // registration endpoint against stale checks and direct API requests.
      const existingUser = email ? await storage.getUserByEmail(email) : undefined;
      if (existingUser) {
        return res.status(409).json({
          message: "An account already uses this email address. Please sign in instead.",
        });
      }
      if (normalizedPhone && (await storage.getUsersByPhone(normalizedPhone)).length > 0) {
        return res.status(409).json({
          message: "An account already uses this phone number. Please sign in instead.",
        });
      }

      // Derive firstName/lastName: prefer fullName (new flow) → fallback to firstName/lastName (old flow)
      let firstName: string;
      let lastName: string;
      if (fullName) {
        const parts = fullName.trim().split(/\s+/);
        firstName = parts[0] || 'Member';
        lastName = parts.slice(1).join(' ') || '';
      } else {
        firstName = (validationResult.data.firstName || 'Member').trim();
        lastName = (validationResult.data.lastName || '').trim();
      }

      // Verify the selected identifier's OTP token.
      {
        const selectedToken = verificationSelection.channel === "phone" ? phoneOtpToken : otpToken;
        const expectedKey = verificationSelection.channel === "phone"
          ? phoneOtpKey(normalizedPhone || "")
          : email!;
        const otpRecord = selectedToken ? await storage.getOtpByToken(selectedToken) : undefined;
        if (!otpRecord || otpRecord.email !== expectedKey) {
          return res.status(400).json({ message: phoneOtpToken
            ? 'Phone verification failed. Please verify your phone again.'
            : 'Email verification failed. Please verify your email again.' });
        }
        // Token must have been issued within the last 30 minutes
        const thirtyMinsAgo = new Date(Date.now() - 30 * 60 * 1000);
        if (otpRecord.createdAt && otpRecord.createdAt < thirtyMinsAgo) {
          return res.status(400).json({ message: 'Verification expired. Please request a new OTP.' });
        }
      }

      let identityPreflightUnavailable = false;
      const emailIdentityLookup = email && isActiveUser
        ? await lookupBefiterIDForProvisioning(email)
        : { status: "not_found" as const };
      if (emailIdentityLookup.status === "unavailable") {
        identityPreflightUnavailable = true;
      }
      if (emailIdentityLookup.status === "conflict") {
        return res.status(409).json({
          message: "This email is linked to conflicting BeFiter identities. Please contact support.",
        });
      }
      if (emailIdentityLookup.status === "found") {
        const deletionState = await checkStoreIdentityDeletion(emailIdentityLookup.identity.id);
        if (deletionState === "deleted") {
          return res.status(410).json({ message: "This BeFiter identity was disconnected from a deleted Social account." });
        }
        if (deletionState === "unavailable") {
          identityPreflightUnavailable = true;
        }
      }
      const phoneIdentityLookup = isActiveUser && normalizedPhone && !identityPreflightUnavailable
        ? await lookupBefiterIDForProvisioning("", normalizedPhone)
        : identityPreflightUnavailable
          ? { status: "unavailable" as const }
          : { status: "not_found" as const };
      if (phoneIdentityLookup.status === "unavailable") {
        identityPreflightUnavailable = true;
      }
      if (phoneIdentityLookup.status === "conflict" ||
          (!identityPreflightUnavailable &&
            emailIdentityLookup.status === "found" && phoneIdentityLookup.status === "found" &&
            emailIdentityLookup.identity.id !== phoneIdentityLookup.identity.id)) {
        return res.status(409).json({ message: "Your email and phone match different accounts. Please correct the details." });
      }
      for (const lookup of [emailIdentityLookup, phoneIdentityLookup]) {
        if (lookup.status !== "found") continue;
        if (lookup.identity.appLinks?.some(link => link.appName === "befiter_store")) {
          return res.status(409).json({ code: "STUDIO_SETUP_REQUIRED",
            message: "Please finish Studio member setup using Store verification and both agreements." });
        }
        if (lookup.identity.appLinks?.some(link => link.appName === "befiter_com")) {
          return res.status(409).json({ message: "This identity already has a Social account. Please sign in instead." });
        }
      }
      let registrationIdentityId: string | undefined;
      if (normalizedPhone && !identityPreflightUnavailable) {
        if (verificationSelection.channel === "phone") {
          const phoneResolution = await resolvePhoneAccount(normalizedPhone);
          if (phoneResolution.status === "unavailable") {
            identityPreflightUnavailable = true;
          }
          if (!identityPreflightUnavailable && phoneResolution.status === "conflict") {
            return res.status(409).json({
              message: "This phone number is linked to multiple accounts. Please use Email or contact support.",
            });
          }
          if (!identityPreflightUnavailable && phoneResolution.status === "account") {
            return res.status(409).json({
              message: "An account already exists for this phone number. Please sign in instead.",
            });
          }
          if (!identityPreflightUnavailable && phoneResolution.status === "identity-only") {
            const deletionState = await checkStoreIdentityDeletion(phoneResolution.identity.id);
            if (deletionState === "deleted") {
              return res.status(410).json({ message: "This BeFiter identity was disconnected from a deleted Social account." });
            }
            if (deletionState === "unavailable") {
              identityPreflightUnavailable = true;
            } else {
              registrationIdentityId = phoneResolution.identity.id;
            }
          }
        }
      }
      if (!identityPreflightUnavailable && isActiveUser && emailIdentityLookup.status === "found" &&
          phoneIdentityLookup.status !== "found") {
        return res.status(409).json({
          code: "CONTACTS_DO_NOT_MATCH",
          message: "The email and verified phone do not match one BeFiter identity. Please correct the details or verify the email separately.",
        });
      }
      if (!identityPreflightUnavailable && isActiveUser && emailIdentityLookup.status === "found" &&
          phoneIdentityLookup.status === "found" &&
          emailIdentityLookup.identity.id !== phoneIdentityLookup.identity.id) {
        return res.status(409).json({
          code: "CONTACTS_DO_NOT_MATCH",
          message: "Your email and verified phone match different BeFiter identities. Please correct the details.",
        });
      }
      if (!identityPreflightUnavailable && isActiveUser && phoneIdentityLookup.status === "found") {
        if (registrationIdentityId && registrationIdentityId !== phoneIdentityLookup.identity.id) {
          return res.status(409).json({
            code: "IDENTITY_CONFLICT",
            message: "The verified phone could not be linked to one BeFiter identity.",
          });
        }
        registrationIdentityId = phoneIdentityLookup.identity.id;
      }
      // Never carry a UUID from a partial lookup into signup. The durable
      // verified-identity sync will repeat resolution after the ID service
      // recovers, using the new Social user ID and the verified phone.
      if (identityPreflightUnavailable) registrationIdentityId = undefined;

      if (isActiveUser) {
        const dobValidation = calculateAgeFromDateOfBirth(dateOfBirth);
        if (!dobValidation.isValid) {
          return res.status(400).json({
            code: "INVALID_DOB",
            message: dobValidation.error || "A valid date of birth is required.",
          });
        }
      }

      const selectedToken = verificationSelection.channel === "phone" ? phoneOtpToken : otpToken;
      if (!selectedToken || !(await storage.consumeOtpToken(selectedToken))) {
        return res.status(400).json({ message: 'Verification has already been used. Please request a new OTP.' });
      }

      // Hash password securely
      const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

      // Default username to the email prefix or a phone-based member handle.
      const emailUsername = email?.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
      const phoneSuffix = normalizedPhone?.replace(/\D/g, '').slice(-6);
      const finalUsername = username?.trim() || emailUsername || `member${phoneSuffix || ""}`;

      // Create new user with hashed password
      const newUser = await storage.createUser({
        ...(email ? { email } : {}),
        ...(isActiveUser && normalizedPhone ? { phone: normalizedPhone } : {}),
        password: hashedPassword,
        firstName,
        lastName,
        userType: userType || 'active-user',
        username: finalUsername,
        hasPassword: true,
        deletionVerificationMethod: isActiveUser ? "phone" : verificationSelection.channel,
      });

      const forwardedFor = req.headers["x-forwarded-for"];
      const ipAddress = (typeof forwardedFor === "string" ? forwardedFor.split(",")[0]?.trim() : "")
        || req.socket.remoteAddress
        || "unknown";
      if (isActiveUser) {
        await db.insert(termsAgreements).values({
          userId: newUser.id,
          termsVersion: CURRENT_TERMS_VERSION,
          ipAddress,
          userAgent: req.headers["user-agent"] || "unknown",
        });
        await db.update(users).set({ termsAgreedVersion: CURRENT_TERMS_VERSION }).where(eq(users.id, newUser.id));
      } else if (hasAgreedToTerms) {
        await db.update(users).set({ termsAgreedVersion: CURRENT_TERMS_VERSION }).where(eq(users.id, newUser.id));
      }

      // Always create profile record for active users (even with NULL values)
      if ((userType || 'active-user') === 'active-user') {
        // Calculate BMI, fitness score, and target weight if height and weight are provided
        let calculatedFitnessScore = 0;
        let calculatedTargetWeight = 0;
        let bmiValue = 0;
        let calculatedCurrentAge = 0;
        let calculatedTrueAge = 0;

        if (height && weight && heightUnit && weightUnit) {
          const bmiInput: BMIInput = {
            height,
            weight,
            heightUnit: heightUnit as 'cm' | 'ft',
            weightUnit: weightUnit as 'kg' | 'lbs'
          };

          // Calculate age from dateOfBirth for BMI calculations
          let userAge: number | undefined;
          let userGender: string | undefined;

          userAge = deriveAgeFromDateOfBirth(dateOfBirth) ?? undefined;

          if (req.body.gender) {
            userGender = req.body.gender;
          }

          const bmiResult = calculateCompleteProfile(bmiInput, userAge, userGender);
          calculatedFitnessScore = bmiResult.fitnessScore;
          calculatedTargetWeight = bmiResult.targetWeight;
          bmiValue = bmiResult.bmi;
        }

        // Age is always calculated from the verified signup DOB.
        if (dateOfBirth) {
          calculatedCurrentAge = deriveAgeFromDateOfBirth(dateOfBirth) || 0;

          // Calculate True Age if we have all required data
          if (height && weight && calculatedFitnessScore > 0 && calculatedCurrentAge > 0) {
            // Convert height properly based on unit
            let heightInMeters: number;
            if (heightUnit === 'ft') {
              const feet = Math.floor(height);
              const inches = (height - feet) * 10;
              heightInMeters = (feet * 12 + inches) * 0.0254;
            } else {
              heightInMeters = height / 100;
            }

            // Convert weight to kg if needed
            const weightInKg = weightUnit === 'lbs' ? weight * 0.453592 : weight;

            calculatedTrueAge = calculateTrueAge(calculatedCurrentAge, weightInKg, heightInMeters, calculatedFitnessScore);
          }
        }

        const bioValue = req.body.bio && typeof req.body.bio === 'string' && !req.body.bio.startsWith('data:') ? req.body.bio : undefined;
        await storage.createActiveUserProfile({
          userId: newUser.id,
          phone: normalizedPhone || undefined,
          dateOfBirth: req.body.dateOfBirth,
          gender: req.body.gender,
          bio: bioValue,
          profilePhoto,
          activityLevel,
          interests: interests || [],
          fitnessGoals: fitnessGoals || [],
          medicalConditions: req.body.medicalConditions || [],
          height,
          weight,
          heightUnit,
          weightUnit,
          // Store calculated values
          fitnessScore: calculatedFitnessScore,
          targetWeight: calculatedTargetWeight.toString(),
          bmi: bmiValue.toString(),
          currentAge: calculatedCurrentAge,
          trueAge: calculatedTrueAge.toString()
        });
      }

      // Create session for immediate login after registration
      const sessionToken = generateSessionToken();
      const expiresAt = getSessionExpiry();

      await storage.createSession({
        userId: newUser.id,
        sessionToken,
        expiresAt,
        deviceInfo: req.headers['user-agent'] || 'Unknown'
      });

      // Send welcome email (non-blocking)
      if (newUser.email) {
        sendSignupWelcomeEmail(newUser.firstName || 'there', newUser.email).catch(err =>
          console.error('[Email] Welcome email failed:', authErrorName(err))
        );
      }

      let identitySyncPending = false;
      let identitySyncConflict = false;
      let dateOfBirthSyncPending = false;
      let dateOfBirthConflict = false;
      let syncedIdentityId: string | null = null;
      // Central sync occurs only after the phone OTP is consumed and the ID
      // service confirms Social's exact phone attestation.
      if ((userType || 'active-user') === 'active-user' && !syntheticDevelopmentPhone) {
        try {
          const signupProfile = await storage.getActiveUserProfile(newUser.id);
          if (!signupProfile) throw new Error("Signup profile could not be loaded.");
          syncedIdentityId = await syncVerifiedMemberIdentity(
            newUser,
            signupProfile,
            registrationIdentityId,
          );
          if (!newUser.befiterId && !(await persistBefiterIdentityLink(newUser.id, syncedIdentityId))) {
            throw new Error("Central identity link could not be saved.");
          }
        } catch (err) {
          identitySyncPending = true;
          identitySyncConflict = err instanceof VerifiedMemberIdentitySyncError &&
            err.reason === "conflict";
          console.error('[BeFiterID] Signup identity sync failed:', authErrorName(err));
        }
        if (syncedIdentityId && dateOfBirth) {
          try {
            const result = await updateBefiterIdentityDateOfBirth(syncedIdentityId, newUser.id, dateOfBirth);
          dateOfBirthConflict = result.status === "conflict";
          await syncProfileFromBefiterId(newUser.id, result.identity);
          } catch (err) {
            dateOfBirthSyncPending = true;
            console.error('[BeFiterID] Signup DOB sync failed:', authErrorName(err));
          }
        }
      }

      const signupProfile = (userType || 'active-user') === 'active-user'
        ? await storage.getActiveUserProfile(newUser.id)
        : null;
      res.status(201).json({ 
        message: 'User created successfully',
        ...sessionDelivery(req, res, sessionToken),
        user: { 
          id: newUser.id,
          email: newUser.email,
          firstName: newUser.firstName,
          lastName: newUser.lastName,
          userType: newUser.userType,
          dateOfBirth: signupProfile?.dateOfBirth || null,
          currentAge: deriveAgeFromDateOfBirth(signupProfile?.dateOfBirth),
          dateOfBirthSyncPending,
          dateOfBirthConflict,
          identitySyncPending,
          identitySyncConflict,
          ...(syntheticDevelopmentPhone ? { identitySyncSkipped: true } : {}),
          hasAgreedToTerms: hasAgreedToTerms === true
        }
      });
    } catch (error) {
      console.error('Registration error:', authErrorName(error));
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  app.post("/api/auth/identity-sync/retry", authenticate, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.userType !== "active-user") {
        return res.status(403).json({ code: "MEMBER_ONLY", error: "This sync is only available for member accounts." });
      }
      const profile = await storage.getActiveUserProfile(user.id);
      if (!profile || !user.phone || normalizePhoneE164(user.phone) !== normalizePhoneE164(profile.phone || "")) {
        return res.status(409).json({
          code: "PHONE_VERIFICATION_REQUIRED",
          error: "Verify your WhatsApp number before syncing your BeFiter ID profile.",
        });
      }
      if (isDevelopmentDummyOtpContact("phone", profile.phone || "")) {
        return res.status(409).json({
          code: "DEVELOPMENT_TEST_IDENTITY",
          error: "Synthetic development test accounts are not linked to BeFiter ID.",
        });
      }
      const identityId = await syncVerifiedMemberIdentity(user, profile, user.befiterId);
      if (!user.befiterId && !(await persistBefiterIdentityLink(user.id, identityId))) {
        return res.status(503).json({ code: "IDENTITY_SYNC_PENDING", error: "Your verified profile could not be linked yet. Please retry." });
      }
      let dateOfBirthConflict = false;
      if (profile.dateOfBirth) {
        const dobResult = await updateBefiterIdentityDateOfBirth(identityId, user.id, profile.dateOfBirth);
        dateOfBirthConflict = dobResult.status === "conflict";
        await syncProfileFromBefiterId(user.id, dobResult.identity);
      }
      return res.json({ success: true, befiterId: identityId, dateOfBirthConflict });
    } catch (error) {
      if (error instanceof VerifiedMemberIdentitySyncError && error.reason === "conflict") {
        return res.status(409).json({
          code: "PHONE_IDENTITY_CONFLICT",
          error: "Your verified phone does not match the current BeFiter ID phone. The central identity was not changed.",
        });
      }
      console.error("[BeFiterID] Verified identity retry failed:", authErrorName(error));
      return res.status(503).json({
        code: "IDENTITY_SYNC_PENDING",
        error: "Your verified profile could not be synced yet. You can retry without another OTP.",
      });
    }
  });

  // POST /api/auth/register/professional - Register new professional
  app.post('/api/auth/register/professional', registerLimiter, async (req, res) => {
    try {
      const parsed = registerProfessionalSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: 'Invalid registration payload',
          errors: formatZodError(parsed.error),
        });
      }

      const {
        // Step 1: Business Identity
        businessType, businessName, serviceDomain, yearsOfExperience, bio,
        languages, officeAddress, city, state, country, zipCode,
        businessContactEmail, businessContactPhone, website,
        // Step 2: Authorized Person Details
        firstName, lastName, email, phone, password, gender, dateOfBirth, profilePhoto, username,
        // Step 3: Credentials & Tax Documentation
        education, primaryCertification, additionalCertifications,
        awards, professionalLicenses, gstNumber, gstCertificateUrl, idProofFileUrl, verificationNotes,
        // Step 4: Terms
        acceptedTerms, requestVerification
      } = parsed.data as typeof req.body;

      // Validate age (must be 18+)
      const birthDate = new Date(dateOfBirth);
      const today = new Date();
      let age = today.getFullYear() - birthDate.getFullYear();
      const monthDiff = today.getMonth() - birthDate.getMonth();
      if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
        age--;
      }

      if (age < 18) {
        return res.status(400).json({ message: 'You must be at least 18 years old to register as a professional' });
      }

      // Check if terms are accepted
      if (!acceptedTerms) {
        return res.status(400).json({ message: 'You must accept the terms and privacy policy' });
      }

      // Check if user already exists
      const existingUser = await storage.getUserByEmail(email);
      if (existingUser) {
        return res.status(400).json({ message: 'User already exists with this email' });
      }

      // Hash password
      const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

      // Create user account
      const newUser = await storage.createUser({
        email,
        password: hashedPassword,
        firstName,
        lastName,
        userType: 'professional',
        username
      });

      // Ensure credential arrays are properly stringified for database storage
      const stringifyIfNeeded = (arr: any[]) => {
        if (!arr || arr.length === 0) return [];
        return arr.map(item => typeof item === 'string' ? item : JSON.stringify(item));
      };

      // Create professional profile
      await storage.createProfessionalProfile({
        userId: newUser.id,
        phone,
        gender,
        dateOfBirth,
        profilePhoto,
        businessType,
        businessName,
        serviceDomain: req.body.serviceDomain || [],
        yearsOfExperience,
        bio,
        languages,
        officeAddress,
        city,
        state,
        zipCode,
        country,
        businessContactEmail,
        businessContactPhone,
        website,
        education: stringifyIfNeeded(req.body.education || []),
        certifications: stringifyIfNeeded(req.body.certifications || []),
        awards: stringifyIfNeeded(req.body.awards || []),
        professionalLicenses: stringifyIfNeeded(req.body.professionalLicenses || []),
        gstNumber: gstNumber || null,
        gstCertificateUrl: gstCertificateUrl || null,
        idProofFileUrl,
        verificationNotes,
        verificationRequested: requestVerification || false,

        // Health metrics for activity tracking
        activityLevel: req.body.activityLevel,
        height: req.body.height ? parseInt(req.body.height) : null,
        weight: req.body.weight ? String(parseFloat(req.body.weight)) : null,
        heightUnit: req.body.heightUnit || 'cm',
        weightUnit: req.body.weightUnit || 'kg',
        interests: req.body.interests || [],
      });

      // Create session for immediate login
      const sessionToken = generateSessionToken();
      const expiresAt = getSessionExpiry();

      await storage.createSession({
        userId: newUser.id,
        sessionToken,
        expiresAt,
        deviceInfo: req.headers['user-agent'] || 'Unknown'
      });

      res.status(201).json({
        message: 'Professional account created successfully',
        ...sessionDelivery(req, res, sessionToken),
        user: {
          id: newUser.id,
          email: newUser.email,
          firstName: newUser.firstName,
          lastName: newUser.lastName,
          userType: newUser.userType,
          hasAgreedToTerms: false
        }
      });
    } catch (error) {
      console.error('Professional registration error:', authErrorName(error));
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  // POST /api/auth/login - User login
  app.post('/api/auth/login', loginLimiter, async (req, res) => {
    try {
      // Validate and normalize input
      const validationResult = loginSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({ 
          message: 'Invalid input', 
          errors: validationResult.error.issues.map(e => ({
            path: e.path.join('.'),
            message: e.message
          }))
        });
      }

      const { email, identifier, password } = validationResult.data;
      const loginIdentifier = (identifier || email || "").trim();
      const phoneResolution = isPhoneIdentifier(loginIdentifier)
        ? await resolvePhoneAccount(loginIdentifier)
        : null;
      if (phoneResolution?.status === "conflict") {
        return res.status(409).json({
          message: "This phone number is linked to multiple accounts. Please use Email or contact support.",
        });
      }
      const user = phoneResolution?.status === "account"
        ? phoneResolution.user
        : phoneResolution
          ? undefined
          : await storage.getUserByEmail(loginIdentifier.toLowerCase());

      // Compare hashed password securely
      const passwordMatch = user ? await bcrypt.compare(password, user.password) : false;

      if (!user || !passwordMatch) {
        return res.status(401).json({ message: 'Invalid credentials' });
      }
      if (!user.isActive) {
        return res.status(401).json({ message: 'This account is no longer active' });
      }
      await storage.updateUser(user.id, {
        deletionVerificationMethod: isPhoneIdentifier(loginIdentifier) ? "phone" : "email",
      });

      // Password ownership plus the trusted BeFiter ID association proves this
      // legacy Phone belongs to the same existing account. Persist the link so
      // later logins no longer depend on an external lookup.
      if (phoneResolution?.status === "account" && phoneResolution.identity) {
        await persistTrustedPhoneLink(phoneResolution);
      }

      // Create session for cross-device authentication
      const sessionToken = generateSessionToken();
      const expiresAt = getSessionExpiry();

      await storage.createSession({
        userId: user.id,
        sessionToken,
        expiresAt,
        deviceInfo: req.headers['user-agent'] || 'Unknown'
      });

      // Get profile data for active users — same live-recalculation logic as /api/auth/me
      let profileData: Record<string, any> = {};
      if (user.userType === 'active-user') {
        const profile = await storage.getActiveUserProfile(user.id);
        if (profile) {
          const h = profile.height ? Number(profile.height) : null;
          const w = profile.weight ? Number(profile.weight) : null;
          const derivedAge = deriveAgeFromDateOfBirth(profile.dateOfBirth);
          let liveFitnessScore = profile.fitnessScore;
          let liveTargetWeight = profile.targetWeight ? parseFloat(profile.targetWeight) : null;
          let liveTrueAge = profile.trueAge ? parseFloat(profile.trueAge) : null;
          if (h && w && derivedAge) {
            const bmiVal = w / Math.pow(h / 100, 2);
            liveFitnessScore = calculateFitnessScore(bmiVal, derivedAge, profile.gender ?? undefined);
            liveTargetWeight = calculateTargetWeight({ height: h, weight: w, heightUnit: 'cm', weightUnit: 'kg' }).target;
            liveTrueAge = calculateTrueAge(derivedAge, w, h, liveFitnessScore);
          }
          profileData = {
            bio: profile.bio,
            profilePhoto: profile.profilePhoto,
            activityLevel: profile.activityLevel,
            interests: Array.isArray(profile.interests) ? profile.interests : [],
            height: profile.height,
            weight: profile.weight,
            heightUnit: profile.heightUnit,
            weightUnit: profile.weightUnit,
            gender: profile.gender,
            dateOfBirth: profile.dateOfBirth,
            bmi: profile.bmi,
            fitnessScore: liveFitnessScore,
            targetWeight: liveTargetWeight,
            currentAge: derivedAge,
            trueAge: liveTrueAge,
          };
        }
      }

      const loginHasAgreedToTerms = user.termsAgreedVersion === CURRENT_TERMS_VERSION;

      res.json({
        message: 'Login successful',
        ...sessionDelivery(req, res, sessionToken),
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          userType: user.userType,
          username: user.username || '',
          hasAgreedToTerms: loginHasAgreedToTerms,
          ...(user.befiterId ? { befiterId: user.befiterId } : {}),
          ...profileData
        }
      });

      if (user.userType === 'active-user') {
        if (user.befiterId) {
          const deletionState = await checkStoreIdentityDeletion(user.befiterId);
          if (deletionState === "deleted") {
            return res.status(410).json({ message: "This account is no longer active" });
          }
          if (deletionState === "clear") {
            getBefiterProfile(user.befiterId)
              .then(i => i && syncProfileFromBefiterId(user.id, i))
              .catch(() => console.error("Identity synchronization failed"));
            syncStoreByBefiterId(user.id, user.befiterId).catch(() => console.error("Store synchronization failed"));
          }
        } else {
          // Retry verified identity sync only when the account already holds an OTP-proven phone.
          storage.getActiveUserProfile(user.id).then(async (profile) => {
            if (!profile || !user.phone || normalizePhoneE164(user.phone) !== normalizePhoneE164(profile.phone || "") ||
                isDevelopmentDummyOtpContact("phone", user.phone)) return;
            const befiterId = await syncVerifiedMemberIdentity(user, profile);
            if (befiterId) await persistBefiterIdentityLink(user.id, befiterId);
          }).catch(() => console.error("Identity synchronization failed"));
        }
      }
    } catch (error) {
      console.error('Login error:', authErrorName(error));
      res.status(500).json({ 
        message: 'Internal server error',
      });
    }
  });

  // Admin login endpoint
  app.post("/api/auth/admin/login", loginLimiter, async (req, res) => {
    try {
      const { email, password } = req.body;

      if (typeof email !== "string" || typeof password !== "string") {
        return res.status(400).json({ message: "Email and password are required" });
      }

      // Normalize email before query
      const normalizedEmail = email.toLowerCase().trim();

      // Find admin user directly from database
      const [adminRecord] = await db
        .select()
        .from(adminUsers)
        .where(eq(adminUsers.email, normalizedEmail))
        .limit(1);

      if (!adminRecord) {
        return res.status(401).json({ message: "Invalid credentials" });
      }

      // Verify password
      const passwordMatch = await bcrypt.compare(password, adminRecord.password);
      if (!passwordMatch) {
        return res.status(401).json({ message: "Invalid credentials" });
      }

      // Check if admin is active
      if (!adminRecord.isActive) {
        return res.status(403).json({ message: "Admin account is disabled" });
      }

      // Create session token
      const sessionToken = generateSessionToken();
      const expiresAt = getSessionExpiry();

      await storage.createSession({
        userId: adminRecord.userId,
        sessionToken,
        expiresAt,
        deviceInfo: req.headers['user-agent'] || 'Unknown'
      });

      res.json({
        ...sessionDelivery(req, res, sessionToken),
        user: {
          id: adminRecord.id,
          userId: adminRecord.userId,
          email: adminRecord.email,
          role: adminRecord.role,
          isAdmin: true
        }
      });
    } catch (error) {
      console.error('Admin login error:', authErrorName(error));
      res.status(500).json({ 
        message: "Login failed",
      });
    }
  });

  // POST /api/auth/logout - User logout
  app.post('/api/auth/logout', async (req, res) => {
    try {
      if (!req.body?.sessionToken && !isCookieMutationOriginAllowed(req)) {
        return res.status(403).json({ message: "Request origin is not allowed" });
      }
      const sessionToken = getRequestSessionToken(req) || req.body?.sessionToken;

      if (sessionToken) {
        await storage.deleteSession(sessionToken);
      }
      clearWebSessionCookie(req, res);

      res.json({ message: 'Logout successful' });
    } catch (error) {
      console.error('Logout error:', authErrorName(error));
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  // POST /api/auth/logout-all - Revoke every active session for this account.
  app.post('/api/auth/logout-all', async (req, res) => {
    try {
      if (!isCookieMutationOriginAllowed(req)) {
        return res.status(403).json({ message: "Request origin is not allowed" });
      }

      const sessionToken = getRequestSessionToken(req);
      if (!sessionToken) {
        clearWebSessionCookie(req, res);
        return res.status(401).json({ message: "No active session" });
      }

      const session = await storage.getSession(sessionToken);
      if (!session) {
        clearWebSessionCookie(req, res);
        return res.status(401).json({ message: "Invalid or expired session" });
      }

      const revokedCount = await storage.deleteSessionsForUser(session.userId);
      clearWebSessionCookie(req, res);
      return res.json({ message: "Signed out from all devices", revokedCount });
    } catch (error) {
      console.error("Logout-all error:", authErrorName(error));
      return res.status(500).json({ message: "Unable to sign out from all devices" });
    }
  });

  // GET /api/auth/me - Get current user by session
  app.get('/api/auth/me', async (req, res) => {
    try {
      const sessionToken = getRequestSessionToken(req);

      if (!sessionToken) {
        return res.status(401).json({ message: 'No session token' });
      }

      const session = await storage.getSession(sessionToken);
      if (!session) {
        return res.status(401).json({ message: 'Invalid or expired session' });
      }

      const user = await storage.getUser(session.userId);
      if (!user) {
        return res.status(401).json({ message: 'User not found' });
      }
      if (req.headers.authorization) setWebSessionCookie(req, res, sessionToken);

      // Get profile data for active users  
      let profileData = {};
      if (user.userType === 'active-user') {
        const profile = await storage.getActiveUserProfile(user.id);
        if (profile) {
          // Compute fitness metrics live from stored data — always fresh, no external calls
          let liveFitnessScore = profile.fitnessScore;
          let liveTargetWeight = profile.targetWeight ? parseFloat(profile.targetWeight) : null;
          let liveTrueAge = profile.trueAge ? parseFloat(profile.trueAge) : null;

          const h = profile.height ? Number(profile.height) : null;
          const w = profile.weight ? Number(profile.weight) : null;

          // Derive currentAge from dateOfBirth when not stored
          const derivedAge = deriveAgeFromDateOfBirth(profile.dateOfBirth);
          const a = derivedAge;

          if (h && w && a) {
            const bmiVal = w / Math.pow(h / 100, 2);
            liveFitnessScore = calculateFitnessScore(bmiVal, a, profile.gender ?? undefined);
            liveTargetWeight = calculateTargetWeight({ height: h, weight: w, heightUnit: 'cm', weightUnit: 'kg' }).target;
            liveTrueAge = calculateTrueAge(a, w, h, liveFitnessScore);
          }

          profileData = {
            bio: profile.bio,
            profilePhoto: profile.profilePhoto,
            activityLevel: profile.activityLevel,
            interests: profile.interests,
            height: profile.height,
            weight: profile.weight,
            heightUnit: profile.heightUnit,
            weightUnit: profile.weightUnit,
            dateOfBirth: profile.dateOfBirth,
            gender: profile.gender,
            bmi: profile.bmi,
            fitnessScore: liveFitnessScore,
            targetWeight: liveTargetWeight,
            currentAge: derivedAge,
            trueAge: liveTrueAge
          };
        }
      }

      const hasAgreedToTerms = user.termsAgreedVersion === CURRENT_TERMS_VERSION;

      res.json({
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          userType: user.userType,
          username: user.username,
          hasAgreedToTerms,
          ...(user.befiterId ? { befiterId: user.befiterId } : {}),
          ...profileData
        }
      });

      // Once-per-day background BeFiter ID profile refresh
      if (user.befiterId && user.userType === 'active-user') {
        const profile = await storage.getActiveUserProfile(user.id).catch(() => null);
        const lastSync = (profile as any)?.befiterIdSyncedAt;
        const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
        if (!lastSync || new Date(lastSync) < oneDayAgo) {
          void refreshBefiterProfile(user.id, user.befiterId);
        }
      }
    } catch (error) {
      console.error('Get user error:', authErrorName(error));
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  // PUT /api/auth/update-user - Update basic user info
  app.put('/api/auth/update-user', async (req, res) => {
    try {
      const sessionToken = getRequestSessionToken(req);

      if (!sessionToken) {
        return res.status(401).json({ message: 'No session token' });
      }

      const session = await storage.getSession(sessionToken);
      if (!session) {
        return res.status(401).json({ message: 'Invalid or expired session' });
      }

      const { firstName, lastName } = req.body;

      // Update user in database
      const updatedUser = await storage.updateUser(session.userId, {
        firstName,
        lastName
      });

      if (!updatedUser) {
        return res.status(404).json({ message: 'User not found' });
      }

      res.json({ message: 'User updated successfully', user: updatedUser });
    } catch (error) {
      console.error('Update user error:', authErrorName(error));
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  app.put('/api/auth/change-password', loginLimiter, authenticate, async (req, res) => {
    try {
      const parsed = z.object({
        currentPassword: z.string().min(1),
        newPassword: z.string()
          .min(8)
          .regex(/[A-Z]/)
          .regex(/[0-9]/)
          .regex(/[!@#$%^&*(),.?":{}|<>]/),
      }).safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: "Use at least 8 characters, including an uppercase letter, a number, and a symbol.",
        });
      }

      const user = (req as any).user as User;
      if (!(await bcrypt.compare(parsed.data.currentPassword, user.password))) {
        return res.status(400).json({ message: "Current password is incorrect." });
      }

      const hashedPassword = await bcrypt.hash(parsed.data.newPassword, SALT_ROUNDS);
      await storage.updateUser(user.id, { password: hashedPassword });
      return res.json({ message: "Password updated." });
    } catch (error) {
      console.error("Change password error:", authErrorName(error));
      return res.status(500).json({ message: "Could not update password." });
    }
  });

  // GET /api/auth/check-email/:email
  // Returns exactly one of three statuses — no combinations, no flags:
  //   has-account  → user exists in our DB              → show password screen
  //   befiter-id   → not in our DB, found in BeFiter ID → show set-password screen (account will be created)
  //   new          → nowhere                            → show signup prompt
  app.get('/api/auth/check-email/:email', async (req, res) => {
    try {
      const { email } = req.params;

      const emailSchema = z.string().email();
      const validation = emailSchema.safeParse(email.toLowerCase().trim());

      if (!validation.success) {
        return res.status(400).json({ status: 'error', message: 'Invalid email format' });
      }

      res.set('Cache-Control', 'no-store');

      // Step 1 — is this email in our database?
      const existingUser = await storage.getUserByEmail(validation.data);
      if (existingUser) {
        // Passwordless legacy rows resume setup; they are not completed accounts.
        return res.json({
          status: 'has-account',
          hasPassword: !!existingUser.hasPassword,
        });
      }

      const lookup = await lookupBefiterIDForProvisioning(validation.data);
      if (lookup.status === "unavailable") return res.status(503).json({ message: "We couldn't check your account. Please try again." });
      if (lookup.status === "conflict") return res.status(409).json({ message: "Your details match conflicting accounts. Please correct them." });
      return res.json({
        status: lookup.status === "found" ? 'befiter-id' : 'new',
      });
    } catch (error) {
      console.error('Check email error:', authErrorName(error));
      res.status(500).json({ status: 'error', message: 'Unable to check email availability' });
    }
  });

  // GET /api/auth/check-phone/:phone
  // Phone-only BeFiter ID matches are valid identity records. They still
  // require password setup (for first-time Store members) or phone OTP (for
  // local accounts) before a session is issued.
  app.get('/api/auth/check-phone/:phone', async (req, res) => {
    try {
      const phone = normalizePhoneE164(req.params.phone);
      if (!phone) return res.status(400).json({ status: 'error', message: 'Invalid phone number' });
      res.set('Cache-Control', 'no-store');

      const resolution = await resolvePhoneAccount(phone);
      if (resolution.status === "unavailable") {
        return res.status(503).json({ error: "Identity verification is temporarily unavailable. Please try again shortly." });
      }
      if (resolution.status === "conflict") {
        return res.status(409).json({ status: 'error', message: 'This phone number is linked to multiple accounts. Please use Email or contact support.' });
      }
      if (resolution.status === "account") {
        const existingUser = resolution.user;
        return res.json({ status: 'has-account', hasPassword: !!existingUser.hasPassword });
      }
      return res.json({ status: resolution.status === "identity-only" ? 'befiter-id' : 'new' });
    } catch (error) {
      console.error('Check phone error:', authErrorName(error));
      res.status(500).json({ status: 'error', message: 'Unable to check phone availability' });
    }
  });

  // The unified signup form is also the only place that routes Store members.
  // When both contacts are supplied, they must resolve to one exact BeFiter ID
  // identity before we hand the member to the existing Studio login flow.
  app.post('/api/auth/signup-route', async (req, res) => {
    const contactSchema = z.object({
      email: z.string().trim().toLowerCase().email().optional(),
      phone: z.string().trim().optional(),
    }).refine((value) => Boolean(value.email || value.phone), {
      message: "Provide an email address or phone number.",
    });
    const parsed = contactSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        code: "INVALID_CONTACT",
        message: parsed.error.issues[0]?.message || "Enter a valid email address or phone number.",
      });
    }

    const email = parsed.data.email || "";
    const phone = parsed.data.phone ? normalizePhoneE164(parsed.data.phone) : "";
    if (parsed.data.phone && !phone) {
      return res.status(400).json({ code: "INVALID_PHONE", message: "Enter a valid phone number." });
    }
    const contactMismatchMessage = email && phone
      ? "Email and phone don't match one account. Correct them or use new contact details."
      : "This contact could not be verified. Please check it and try again.";
    res.set("Cache-Control", "no-store");

    try {
      const [emailLookup, phoneLookup] = await Promise.all([
        email ? lookupBefiterIDForProvisioning(email) : Promise.resolve(null),
        phone ? lookupBefiterIDForProvisioning("", phone) : Promise.resolve(null),
      ]);
      const lookups = [emailLookup, phoneLookup].filter(Boolean) as NonNullable<typeof emailLookup>[];
      if (lookups.some((lookup) => lookup.status === "unavailable")) {
        return res.status(503).json({
          code: "IDENTITY_CHECK_UNAVAILABLE",
          message: "We couldn't check your details right now. Please try again.",
        });
      }
      if (lookups.some((lookup) => lookup.status === "conflict")) {
        return res.status(409).json({
          code: "CONTACTS_DO_NOT_MATCH",
          message: contactMismatchMessage,
        });
      }

      const emailIdentity = emailLookup?.status === "found" ? emailLookup.identity : null;
      const phoneIdentity = phoneLookup?.status === "found" ? phoneLookup.identity : null;
      const identityId = (identity: BefiterIdentity | null) => identity?.id || null;
      const appLinks = (identity: BefiterIdentity | null) =>
        Array.isArray(identity?.appLinks) ? identity.appLinks : [];
      const getStoreLink = (identity: BefiterIdentity | null) => {
        const links = appLinks(identity).filter((link) => link?.appName === "befiter_store");
        return {
          present: links.length > 0,
          valid: links.length === 1 && Boolean(links[0].appUserId),
          clientId: links.length === 1 && links[0].appUserId ? String(links[0].appUserId) : null,
        };
      };

      if (email && phone && emailIdentity && phoneIdentity &&
          identityId(emailIdentity) !== identityId(phoneIdentity)) {
        return res.status(409).json({
          code: "CONTACTS_DO_NOT_MATCH",
          message: contactMismatchMessage,
        });
      }

      const emailStore = getStoreLink(emailIdentity);
      const phoneStore = getStoreLink(phoneIdentity);
      if ((emailStore.present && !emailStore.valid) || (phoneStore.present && !phoneStore.valid)) {
        return res.status(409).json({
          code: "CONTACTS_DO_NOT_MATCH",
          message: "We couldn't confirm this Studio membership. Please check your details or contact support.",
        });
      }
      const emailStoreLink = emailStore.clientId;
      const phoneStoreLink = phoneStore.clientId;
      const hasAnyStoreLink = Boolean(emailStoreLink || phoneStoreLink);
      if (email && phone && hasAnyStoreLink &&
          (!emailStoreLink || !phoneStoreLink ||
            identityId(emailIdentity) !== identityId(phoneIdentity) ||
            emailStoreLink !== phoneStoreLink)) {
        return res.status(409).json({
          code: "CONTACTS_DO_NOT_MATCH",
          message: contactMismatchMessage,
        });
      }

      const [emailUser, phoneUsers] = await Promise.all([
        email ? storage.getUserByEmail(email) : Promise.resolve(undefined),
        phone ? storage.getUsersByPhone(phone) : Promise.resolve([]),
      ]);
      if (new Set(phoneUsers.map((user) => user.id)).size > 1) {
        return res.status(409).json({
          code: "CONTACTS_DO_NOT_MATCH",
          message: "This phone number is linked to more than one account. Please contact support.",
        });
      }

      const socialLinks = [emailIdentity, phoneIdentity].flatMap(identity =>
        appLinks(identity).filter(link => link?.appName === "befiter_com"));
      if (socialLinks.some(link => !/^[1-9]\d*$/.test(String(link.appUserId)))) {
        return res.status(409).json({ code: "IDENTITY_CONFLICT", message: "Your existing Social link needs to be checked." });
      }
      const socialLinkedUserIds = socialLinks.map(link => Number(link.appUserId))
        .filter((id) => Number.isSafeInteger(id) && id > 0);
      const centralIdentity = emailIdentity || phoneIdentity;
      const identityUsers = centralIdentity?.id
        ? await db.select().from(users).where(eq(users.befiterId, centralIdentity.id)) : [];
      const socialUserIds = new Set([
        ...(emailUser ? [emailUser.id] : []),
        ...phoneUsers.map((user) => user.id),
        ...socialLinkedUserIds,
        ...identityUsers.map(user => user.id),
      ]);
      if (socialUserIds.size > 1) {
        return res.status(409).json({
          code: "CONTACTS_DO_NOT_MATCH",
          message: contactMismatchMessage,
        });
      }
      if (email && phone && socialUserIds.size === 1) {
        const idsForContact = (identity: BefiterIdentity | null, localUserIds: number[]) => {
          const linkedIds = appLinks(identity)
            .filter((link) => link?.appName === "befiter_com")
            .map((link) => Number(link.appUserId))
            .filter((id) => Number.isSafeInteger(id) && id > 0);
          const identityUserIds = identity?.id && identity.id === centralIdentity?.id
            ? identityUsers.map((user) => user.id)
            : [];
          return new Set([...localUserIds, ...linkedIds, ...identityUserIds]);
        };
        const emailSocialUserIds = idsForContact(
          emailIdentity,
          emailUser ? [emailUser.id] : [],
        );
        const phoneSocialUserIds = idsForContact(
          phoneIdentity,
          phoneUsers.map((user) => user.id),
        );
        if (emailSocialUserIds.size === 0 || phoneSocialUserIds.size === 0) {
          return res.status(409).json({
            code: "CONTACTS_DO_NOT_MATCH",
            message: contactMismatchMessage,
          });
        }
      }

      const isStoreMember = Boolean(emailStoreLink || phoneStoreLink);
      const storedMemberPhone = normalizePhoneE164(
        phoneIdentity?.currentPhone ?? phoneIdentity?.phone ??
        emailIdentity?.currentPhone ?? emailIdentity?.phone ?? "",
      );
      const route = isStoreMember
        ? "studio-member"
        : socialUserIds.size
          ? "social-sign-in"
          : "regular-sign-up";
      const socialUserId = [...socialUserIds][0];
      const socialUser = emailUser || phoneUsers[0] || identityUsers[0] ||
        (socialUserId ? await storage.getUser(socialUserId) : undefined);
      const localStoreProfiles = socialUser
        ? await db.select({ clientId: memberProfiles.clientId }).from(memberProfiles)
          .where(eq(memberProfiles.userId, socialUser.id)).limit(1)
        : [];
      const studioLinked = isStoreMember || localStoreProfiles.length > 0;
      const storeClientId = emailStoreLink || phoneStoreLink;
      const [linkedStoreProfile] = storeClientId
        ? await db.select({
            userId: memberProfiles.userId,
            befiterStoreToken: memberProfiles.befiterStoreToken,
          }).from(memberProfiles).where(eq(memberProfiles.clientId, storeClientId)).limit(1)
        : [];
      if (socialLinkedUserIds.length && !socialUser) {
        return res.status(409).json({ code: "IDENTITY_CONFLICT", message: "Your existing Social link needs to be checked. Please contact support." });
      }
      if (linkedStoreProfile?.userId && (!socialUser || linkedStoreProfile.userId !== socialUser.id)) {
        return res.status(409).json({
          code: "IDENTITY_CONFLICT",
          message: "This Studio membership is linked to a different BeFiter account. Please contact support.",
        });
      }
      if (socialUser && !socialUser.isActive) {
        return res.status(410).json({ message: "This Social account is no longer active." });
      }
      const identity = emailIdentity || phoneIdentity;
      if (socialUser?.befiterId && identity?.id && socialUser.befiterId !== identity.id) {
        return res.status(409).json({ code: "IDENTITY_CONFLICT", message: "Your details match different BeFiter identities." });
      }
      const studioCompletionRecorded = socialUser && storeClientId
        ? await hasStudioCompletion(socialUser.id, storeClientId)
        : false;
      const firstTime = studioLinked && !socialUser?.hasPassword;
      const returningStudioCompletionRequired = Boolean(isStoreMember && socialUser?.hasPassword && !studioCompletionRecorded);
      // Never disclose a Studio member's phone number from an email-only lookup.
      if (isStoreMember && (firstTime || returningStudioCompletionRequired) &&
          (!phone || !storedMemberPhone || phone !== storedMemberPhone)) {
        return res.status(409).json({
          code: "STUDIO_PHONE_REQUIRED",
          message: "Enter the phone number registered with your Studio membership to receive a WhatsApp code.",
        });
      }
      const identifier = isStoreMember && (firstTime || returningStudioCompletionRequired)
        ? phone
        : (emailUser ? email : phoneUsers.length ? phone : (email || phone));
      return res.json({ route: studioLinked ? "studio-member" : route, identifier,
        firstTime,
        hasPassword: !!socialUser?.hasPassword,
        returningStudioCompletionRequired });
    } catch (error) {
      console.error("Signup contact routing error:", authErrorName(error));
      return res.status(500).json({
        code: "SIGNUP_ROUTE_CHECK_FAILED",
        message: "We couldn't check your details. Please try again.",
      });
    }
  });

  // GET /api/auth/check-username/:username - Check if username is available  
  app.get('/api/auth/check-username/:username', async (req, res) => {
    try {
      const { username } = req.params;

      // Basic validation - username should be at least 3 characters
      if (!username || username.length < 3) {
        return res.status(400).json({
          available: false,
          message: 'Username must be at least 3 characters'
        });
      }

      // Check if username exists in users table
      const existingProfile = await storage.getUserByUsername(username.trim());

      res.json({
        available: !existingProfile,
        message: existingProfile ? 'Username is already taken' : 'Username is available'
      });
    } catch (error) {
      console.error('Check username error:', authErrorName(error));
      res.status(500).json({ 
        available: false,
        message: 'Unable to check username availability' 
      });
    }
  });

  // POST /api/auth/request-otp — send OTP via Resend (works for any email)
  app.post('/api/auth/request-otp', otpLimiter, async (req, res) => {
    try {
      const { email } = req.body;
      if (!email) return res.status(400).json({ error: 'Email is required' });

      const normalised = email.trim().toLowerCase();
      if (isDisposableEmail(normalised) &&
          !isDevelopmentDummyOtpContact("email", normalised)) {
        return res.status(400).json({ error: 'Please use a real, non-disposable email address.' });
      }

      const code = crypto.randomInt(100000, 1000000).toString();
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
      await storage.createLoginOtp(normalised, code, expiresAt);
      await sendOtpEmail(normalised, code, expiresAt);

      res.json({
        message: 'OTP sent to your email.',
        ...(isDevelopmentDummyOtpContact("email", normalised) ? { developmentOtp: code } : {}),
      });
    } catch (error) {
      console.error('request-otp error:', authErrorName(error));
      res.status(500).json({ error: 'Failed to send OTP. Please try again.' });
    }
  });

  // POST /api/auth/phone/request-otp — provider-neutral phone OTP delivery.
  app.post('/api/auth/phone/request-otp', otpLimiter, async (req, res) => {
    try {
      const phone = normalizePhoneE164(req.body?.phone || '');
      const purpose = ['login', 'signup', 'reset'].includes(req.body?.purpose)
        ? req.body.purpose
        : 'login';
      if (!phone) return res.status(400).json({ error: 'Valid phone number is required' });

      const code = crypto.randomInt(100000, 1000000).toString();
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
      await storage.createLoginOtp(phoneOtpKey(phone), code, expiresAt);
      await sendPhoneOtp(phone, code, expiresAt);

      res.json({
        message: 'Phone OTP sent.',
        ...(isDevelopmentDummyOtpContact("phone", phone) ? { developmentOtp: code } : {}),
      });
    } catch (error) {
      if (error instanceof PhoneOtpProviderUnavailableError) {
        return res.status(503).json({ error: 'Phone OTP delivery is not configured yet. Please use Email instead.' });
      }
      console.error('phone request-otp error:', authErrorName(error));
      res.status(502).json({ error: 'Phone OTP delivery failed. Please try again.' });
    }
  });

  // POST /api/auth/phone/verify-otp — verify phone login, signup, or recovery.
  app.post('/api/auth/phone/verify-otp', otpVerifyLimiter, async (req, res) => {
    try {
      const phone = normalizePhoneE164(req.body?.phone || '');
      const code = String(req.body?.code || '').trim();
      const purpose = ['login', 'signup', 'reset'].includes(req.body?.purpose)
        ? req.body.purpose
        : 'login';
      if (!phone || !/^\d{6}$/.test(code)) {
        return res.status(400).json({ error: 'Valid phone and 6-digit code are required' });
      }

      const otpRecord = await storage.getLoginOtp(phoneOtpKey(phone), code);
      if (!otpRecord) return res.status(400).json({ error: 'Invalid or expired phone OTP' });
      const otpToken = crypto.randomBytes(32).toString('hex');
      if (!(await storage.markOtpUsed(otpRecord.id, otpToken))) {
        return res.status(400).json({ error: "This OTP has already been used" });
      }

      const resolution = await resolvePhoneAccount(phone);
      if (resolution.status === "unavailable") {
        return res.status(503).json({ error: "Identity verification is temporarily unavailable. Please try again shortly." });
      }
      if (resolution.status === "conflict") {
        return res.status(409).json({ error: 'This phone number is linked to multiple accounts. Please use Email or contact support.' });
      }
      if (resolution.status === "identity-only") {
        const deletionState = await checkStoreIdentityDeletion(resolution.identity.id);
        if (deletionState === "deleted") {
          if (!(await isVerifiedIdentityReturnSchemaReady())) {
            return res.status(503).json({ error: "Secure return login is being prepared. Please try again later." });
          }
          // Purpose-bound attestation happens after the fresh user ID is staged,
          // inside createReturningSocialAccount's guarded transaction.
          const verifiedIdentity = resolution.identity;
          let returned: { user: User; sessionToken: string };
          try {
            returned = await createReturningSocialAccount(
              verifiedIdentity,
              "phone",
              phone,
              otpToken,
              req,
            );
          } catch (error) {
            if (sendVerifiedReturnError(res, error)) return;
            throw error;
          }
          syncStoreByBefiterId(returned.user.id, verifiedIdentity.id).catch(() => {});
          return res.json({
            message: "Phone login successful",
            ...sessionDelivery(req, res, returned.sessionToken),
            user: {
              id: returned.user.id,
              email: returned.user.email,
              firstName: returned.user.firstName,
              lastName: returned.user.lastName,
              userType: returned.user.userType,
              username: returned.user.username || "",
              hasAgreedToTerms: false,
              befiterId: returned.user.befiterId,
            },
            needsPassword: true,
          });
        }
        if (deletionState === "unavailable") {
          return res.status(503).json({ error: "Identity linking is temporarily unavailable. Please try again shortly." });
        }
      }
      const user = resolution.status === "account" ? resolution.user : undefined;
      if (purpose === 'reset') {
        if (!user) return res.status(404).json({ error: 'No account was found for this phone number' });
        await storage.updateUser(user.id, { deletionVerificationMethod: "phone" });
        return res.json({ message: 'Phone verified', otpToken });
      }

      if (purpose === 'login' && user) {
        if (!user.isActive) {
          return res.status(401).json({ error: "This account is no longer active" });
        }
        if (user.userType === "active-user" && !user.hasPassword) {
          return res.json({ otpToken, needsPassword: true });
        }
        await storage.updateUser(user.id, { deletionVerificationMethod: "phone" });
        if (resolution.status === "account" && resolution.identity) {
          await persistTrustedPhoneLink(resolution);
        }
        const sessionToken = generateSessionToken();
        await storage.createSession({
          userId: user.id,
          sessionToken,
          expiresAt: getSessionExpiry(),
          deviceInfo: req.headers['user-agent'] || 'Unknown',
        });
        return res.json({
          message: 'Phone login successful',
          ...sessionDelivery(req, res, sessionToken),
          user: {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            userType: user.userType,
            username: user.username || '',
            hasAgreedToTerms: user.termsAgreedVersion === CURRENT_TERMS_VERSION,
            ...(user.befiterId ? { befiterId: user.befiterId } : {}),
          },
        });
      }

      return res.json({ message: 'Phone verified', phoneOtpToken: otpToken, needsSignup: true });
    } catch (error) {
      console.error('phone verify-otp error:', authErrorName(error));
      res.status(500).json({ error: 'Unable to verify phone OTP' });
    }
  });

  // POST /api/auth/verify-otp — verify OTP; creates user from BeFiter ID if needed
  app.post('/api/auth/verify-otp', otpVerifyLimiter, async (req, res) => {
    try {
      const { email, code, forgotPassword, befiterIdentity } = req.body;
      if (!email || !code) return res.status(400).json({ error: 'Email and code are required' });

      const normalised = email.trim().toLowerCase();
      const otp = await storage.getLoginOtp(normalised, code.trim());
      if (!otp) return res.status(400).json({ error: 'Invalid or expired OTP. Please try again.' });

      const otpToken = crypto.randomBytes(32).toString('hex');
      if (!(await storage.markOtpUsed(otp.id, otpToken))) {
        return res.status(400).json({ error: "This OTP has already been used" });
      }

      // Forgot-password flow — return otpToken, no session
      if (forgotPassword) {
        return res.json({ needsPassword: true, otpToken });
      }

      // Check if user already exists in befiter.com
      let user = await storage.getUserByEmail(normalised);
      if (user && !user.isActive) {
        return res.status(410).json({ error: "This account is no longer active." });
      }

      // New user: look up BeFiter ID server-side (do NOT trust caller-supplied identity)
      if (!user) {
        const identityLookup = await lookupBefiterIDForProvisioning(normalised);
        if (identityLookup.status === "unavailable") {
          return res.status(503).json({ error: "Identity verification is temporarily unavailable. Please try again shortly." });
        }
        if (identityLookup.status === "conflict") {
          return res.status(409).json({ error: "This email is linked to conflicting BeFiter identities. Please contact support." });
        }
        const serverIdentity = identityLookup.status === "found" ? identityLookup.identity : null;
        if (serverIdentity) {
          const deletionState = await checkStoreIdentityDeletion(serverIdentity.id);
          if (deletionState === "deleted") {
            if (!(await isVerifiedIdentityReturnSchemaReady())) {
              return res.status(503).json({ error: "Secure return login is being prepared. Please try again later." });
            }
            const verifiedIdentity = serverIdentity;
            let returned: { user: User; sessionToken: string };
            try {
              returned = await createReturningSocialAccount(
                verifiedIdentity,
                "email",
                normalised,
                otpToken,
                req,
              );
            } catch (error) {
              if (sendVerifiedReturnError(res, error)) return;
              throw error;
            }
            syncStoreByBefiterId(returned.user.id, verifiedIdentity.id).catch(() => {});
            return res.json({
              ...sessionDelivery(req, res, returned.sessionToken),
              user: {
                id: returned.user.id,
                email: returned.user.email,
                firstName: returned.user.firstName,
                lastName: returned.user.lastName,
                userType: returned.user.userType,
                username: returned.user.username,
                hasAgreedToTerms: false,
                befiterId: returned.user.befiterId,
              },
              needsPassword: true,
            });
          }
          if (deletionState === "unavailable") {
            return res.status(503).json({ error: "Identity verification is temporarily unavailable. Please try again shortly." });
          }
          const [linkedSocialUser] = await db.select().from(users)
            .where(eq(users.befiterId, serverIdentity.id)).limit(1);
          if (linkedSocialUser) {
            if (!linkedSocialUser.isActive) {
              return res.status(410).json({ error: "This Social account is inactive. Please contact support." });
            }
            if (linkedSocialUser.email?.trim().toLowerCase() !== normalised) {
              return res.status(409).json({
                error: "This BeFiter identity is already linked to a Social account with another sign-in contact. Please use that contact or contact support.",
              });
            }
            user = linkedSocialUser;
          }
        }
      }

      if (!user) {
        // No account yet — this is the signup OTP verification flow.
        // Return otpToken so the frontend can proceed to create an account.
        return res.json({ otpToken, needsSignup: true });
      }
      if (user.userType === "active-user" && !user.hasPassword) {
        return res.json({ otpToken, needsPassword: true });
      }

      await storage.updateUser(user.id, { deletionVerificationMethod: "email" });

      // Create session
      const sessionToken = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      if (!(await storage.consumeOtpToken(otpToken))) {
        return res.status(400).json({ error: "Verification has already been used. Please request a new OTP." });
      }
      await storage.createSession({
        userId: user.id,
        sessionToken,
        expiresAt,
        deviceInfo: 'OTP Login',
      });

      // Sync to BeFiter ID — only active users are members; skip professionals/partners
      if (!user.befiterId && user.userType === 'active-user' &&
          !isDevelopmentDummyOtpContact("phone", user.phone || "")) {
        storage.getActiveUserProfile(user.id).then(async (profile) => {
          if (!profile || !user!.phone || normalizePhoneE164(user!.phone) !== normalizePhoneE164(profile.phone || "")) return;
          const bid = await syncVerifiedMemberIdentity(user!, profile);
          if (bid && await persistBefiterIdentityLink(user!.id, bid)) {
            syncStoreByBefiterId(user!.id, bid).catch(() => {});
          }
        }).catch((err) => {
          console.error("[BeFiterID] OTP login sync failed:", err instanceof Error ? err.name : "UnknownError");
        });
      }

      // For existing BeFiter ID users: refresh profile + membership in background
      if (user.befiterId && user.userType === 'active-user') {
        getBefiterProfile(user.befiterId)
          .then(i => i && syncProfileFromBefiterId(user.id, i))
          .catch(() => {});
        syncStoreByBefiterId(user.id, user.befiterId).catch(() => {});
      }

      return res.json({
        ...sessionDelivery(req, res, sessionToken),
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          userType: user.userType,
          username: user.username,
          hasAgreedToTerms: user.termsAgreedVersion === CURRENT_TERMS_VERSION,
          ...(user.befiterId ? { befiterId: user.befiterId } : {}),
        },
        needsPassword: !user.hasPassword,
      });
    } catch (error) {
      console.error('verify-otp error:', authErrorName(error));
      res.status(500).json({ error: 'Verification failed. Please try again.' });
    }
  });

  // POST /api/auth/create-from-befiter-id — disabled until BeFiter ID provides
  // verifiable end-user authentication proof. Directory lookup is not proof of ownership.
  app.post('/api/auth/create-from-befiter-id', async (req, res) => {
    return res.status(503).json({
      code: "BEFITER_ID_AUTH_PROOF_REQUIRED",
      error: "BeFiter ID sign-in is temporarily unavailable. Please use your verified Social sign-in method.",
    });
  });

  // POST /api/auth/set-password — set/reset password after OTP verification
  // Accepts either otpToken (befiter.com forgot-password flow) or sessionToken (befiter.store first-login / forgot-password flow)
  app.post('/api/auth/set-password', async (req, res) => {
    try {
      const { email, phone, otpToken, password } = req.body;
      const acceptedUserAgreement = req.body.acceptUserAgreement === true;
      const reqSessionToken = req.body.sessionToken || getRequestSessionToken(req);
      if (!otpToken && !req.body.sessionToken && !isCookieMutationOriginAllowed(req)) {
        return res.status(403).json({ error: "Request origin is not allowed" });
      }
      const normalisedEmail = email ? email.trim().toLowerCase() : "";
      const normalisedPhone = phone ? normalizePhoneE164(phone) || "" : "";
      if ((!normalisedEmail && !normalisedPhone) || !password || (!otpToken && !reqSessionToken)) {
        return res.status(400).json({ error: 'Email or phone, password and a valid auth token are required' });
      }
      if (
        typeof password !== "string" ||
        password.length < 8 ||
        !/[A-Z]/.test(password) ||
        !/[0-9]/.test(password) ||
        !/[^A-Za-z0-9\s]/.test(password)
      ) {
        return res.status(400).json({
          error: "Password must include at least 8 characters, an uppercase letter, a number, and a special character.",
        });
      }

      let user = normalisedEmail
        ? await storage.getUserByEmail(normalisedEmail)
        : await getSingleUserByPhone(normalisedPhone);
      if (!user) return res.status(404).json({ error: 'User not found.' });
      if (!user.isActive) return res.status(401).json({ error: "This account is no longer active." });
      if (user.userType === "active-user" && !user.hasPassword && acceptedUserAgreement !== true) {
        return res.status(400).json({ error: "Please accept the BeFiter user agreement before finishing setup." });
      }
      if (user.userType === "active-user" && !user.hasPassword) {
        const [storeProfile] = await db.select({ clientId: memberProfiles.clientId }).from(memberProfiles)
          .where(eq(memberProfiles.userId, user.id)).limit(1);
        const profile = await storage.getActiveUserProfile(user.id);
        const identity = await lookupBefiterIDForProvisioning(user.email || "", profile?.phone || normalisedPhone || undefined);
        if (identity.status === "unavailable") {
          return res.status(503).json({ error: "Could not check your Studio account. Please try again." });
        }
        if (identity.status === "conflict") return res.status(409).json({ error: "Your account links need to be checked." });
        if (storeProfile || (identity.status === "found" && identity.identity.appLinks?.some(link => link.appName === "befiter_store"))) {
          return res.status(409).json({
            code: "STUDIO_SETUP_REQUIRED",
            error: "Please finish Studio member setup using Store verification and both agreements.",
          });
        }
      }

      if (otpToken) {
        const otpRecord = await storage.getOtpByToken(otpToken);
        const expectedOtpKey = normalisedPhone ? phoneOtpKey(normalisedPhone) : normalisedEmail;
        if (!otpRecord || otpRecord.email !== expectedOtpKey) {
          return res.status(400).json({ error: 'Invalid or expired session. Please request a new OTP.' });
        }
        // Consume the token so it cannot be reused
        if (!(await storage.consumeOtpToken(otpToken))) {
          return res.status(400).json({ error: "Verification has already been used. Please request a new OTP." });
        }
      } else if (reqSessionToken) {
        const session = await storage.getSession(reqSessionToken);
        if (!session || session.userId !== user.id) {
          return res.status(400).json({ error: 'Invalid session. Please log in again.' });
        }
      }

      if (!otpToken && !acceptedUserAgreement) {
        return res.status(400).json({ error: "Please accept the User Agreement before continuing." });
      }

      const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
      await storage.updateUser(user.id, { password: hashedPassword });
      await storage.setUserHasPassword(user.id);

      if (acceptedUserAgreement) {
        const [existingAgreement] = await db
          .select({ id: termsAgreements.id })
          .from(termsAgreements)
          .where(and(
            eq(termsAgreements.userId, user.id),
            eq(termsAgreements.termsVersion, CURRENT_TERMS_VERSION),
          ))
          .limit(1);

        if (!existingAgreement) {
          const forwardedFor = req.headers["x-forwarded-for"];
          const ipAddress = (typeof forwardedFor === "string" ? forwardedFor.split(",")[0]?.trim() : "")
            || req.socket.remoteAddress
            || "unknown";
          await db.insert(termsAgreements).values({
            userId: user.id,
            termsVersion: CURRENT_TERMS_VERSION,
            ipAddress,
            userAgent: req.headers["user-agent"] || "unknown",
          });
        }

        if (user.termsAgreedVersion !== CURRENT_TERMS_VERSION) {
          await db.update(users).set({ termsAgreedVersion: CURRENT_TERMS_VERSION }).where(eq(users.id, user.id));
        }
      }

      // Create a fresh session token (or reuse if sessionToken provided)
      const finalSessionToken = reqSessionToken || generateSessionToken();
      if (!reqSessionToken) {
        const expiresAt = getSessionExpiry();
        await storage.createSession({ userId: user.id, sessionToken: finalSessionToken, expiresAt, deviceInfo: 'Set Password' });
      }

      res.json({
        ...sessionDelivery(req, res, finalSessionToken),
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          userType: user.userType,
          hasAgreedToTerms: acceptedUserAgreement || user.termsAgreedVersion === CURRENT_TERMS_VERSION,
        }
      });
    } catch (error) {
      console.error('set-password error:', authErrorName(error));
      res.status(500).json({ error: 'Failed to set password. Please try again.' });
    }
  });
}