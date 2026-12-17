import { and, eq, inArray, or, sql } from "drizzle-orm";
import {
  appLinks, befiterIds, contactVerifications, contactVerificationChallenges, identityCreationAuthorizations,
  identityLinkHandoffs, identityUpdates, publicBefiterIds,
} from "@shared/schema";
import { isValidPublicBefiterId } from "./public-befiter-id";
import { db } from "./db";
import {
  ensurePublicBefiterIdTx, insertWebhookEventsTx, serializeIdentityTx,
} from "./storage";
import {
  AUTHORIZED_V2_FLOWS, assertFreshVerification, DEFAULT_HANDOFF_TTL_SECONDS, generateHandoffToken,
  hashHandoffToken, IdentityV2Error, isFlowAllowedForApp, isMethodValidForContact,
  type AuthorizeCreateV2Request, type CreateHandoffV2Request, type ChangeVerifiedContactV2Request,
} from "./identity-v2";
import { normalisePhone } from "./phone-utils";
import { createHash, randomUUID } from "node:crypto";
import { wakeWebhookWorker } from "./webhook-worker-signal";

type Database = typeof db;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Verification = NonNullable<AuthorizeCreateV2Request["verification"]>;

function fingerprint(value: unknown): string {
  const sort = (item: any): any => Array.isArray(item) ? item.map(sort)
    : item && typeof item === "object"
      ? Object.fromEntries(Object.keys(item).sort().map(k => [k, sort(item[k])])) : item;
  return createHash("sha256").update(JSON.stringify(sort(value))).digest("hex");
}

function normalizeEmail(value: string): string {
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.endsWith("@befiter.invalid")) {
    throw new IdentityV2Error(422, "INVALID_EMAIL", "A valid non-placeholder email is required when supplied");
  }
  return email;
}

function normalizeMobile(value: string): string {
  try { return normalisePhone(value); } catch {
    throw new IdentityV2Error(422, "INVALID_PHONE", "A valid mobile number is required");
  }
}

function normalizeVerification(input: Verification): Verification {
  assertFreshVerification(input);
  if (!isMethodValidForContact(input.contactType, input.method)) {
    throw new IdentityV2Error(422, "VERIFICATION_METHOD_MISMATCH", "Verification method does not match contact");
  }
  return {
    ...input,
    contactValue: input.contactType === "phone"
      ? normalizeMobile(input.contactValue) : normalizeEmail(input.contactValue),
  };
}

export class IdentityV2Storage {
  constructor(private database: Database = db, private wake: () => void = wakeWebhookWorker) {}

  private async transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      const result = await this.database.transaction(async tx => {
        const ready = await tx.execute(sql`select
          to_regclass('public_befiter_ids') is not null and
          to_regclass('identity_creation_authorizations') is not null and
          to_regclass('identity_link_handoffs') is not null as ready`);
        if (!ready.rows[0]?.ready) {
          throw new IdentityV2Error(503, "IDENTITY_V2_NOT_READY",
            "The versioned identity schema has not been enabled; existing APIs remain available");
        }
        // Bounded transition lock also excludes concurrent legacy writers.
        // Uniqueness on app links and reservation tables is a second defense.
        await tx.execute(sql`set local lock_timeout = '5s'`);
        await tx.execute(sql`lock table befiter_ids, app_links in share row exclusive mode`);
        return work(tx);
      });
      this.wake();
      return result;
    } catch (error) {
      if (error instanceof IdentityV2Error) throw error;
      const cause = (error as { cause?: { code?: string } }).cause ?? error as { code?: string };
      if (["23505", "40P01", "40001", "55P03"].includes(cause?.code ?? "")) {
        throw new IdentityV2Error(409, "IDENTITY_CONCURRENT_CONFLICT", "A concurrent identity request conflicted; refresh and retry");
      }
      throw error;
    }
  }

  private async getIdentity(tx: Tx, id: string) {
    const [identity] = await tx.select().from(befiterIds).where(eq(befiterIds.id, id));
    if (!identity) throw new IdentityV2Error(404, "IDENTITY_NOT_FOUND", "Identity not found");
    const links = await tx.select().from(appLinks).where(eq(appLinks.befiterId, id));
    return serializeIdentityTx(tx, identity, links);
  }

  private async assignPublicId(tx: Tx, id: string, appName: string) {
    const reservation = await ensurePublicBefiterIdTx(tx, id);
    if (reservation.assigned) {
      await tx.insert(identityUpdates).values({
        befiterId: id, appName, fieldChanged: "publicBefiterId",
        oldValue: null, newValue: reservation.publicBefiterId,
      });
    }
    return reservation;
  }

  private async assertReferenceUnused(tx: Tx, appName: string, reference: string) {
    const [used] = await tx.select().from(identityCreationAuthorizations).where(and(
      eq(identityCreationAuthorizations.appName, appName),
      or(eq(identityCreationAuthorizations.authorizationReference, reference),
        eq(identityCreationAuthorizations.verificationReference, reference)),
    ));
    if (used) throw new IdentityV2Error(409, "ATTESTATION_REFERENCE_USED", "The authorization or verification reference has already been used");
  }

  async resolve(appName: string, request: AuthorizeCreateV2Request) {
    if (!isFlowAllowedForApp(appName, request.flow)) {
      throw new IdentityV2Error(403, "APP_NOT_ALLOWED", "This application cannot authorize the requested journey");
    }
    const phone = normalizeMobile(request.phone);
    const email = request.email ? normalizeEmail(request.email) : undefined;
    // Normalization before transaction; freshness is checked after idempotent replay.
    const verification = request.verification ? {
      ...request.verification,
      contactValue: request.verification.contactType === "phone"
        ? normalizeMobile(request.verification.contactValue) : normalizeEmail(request.verification.contactValue),
    } : undefined;
    if (request.flow === "social_direct_signup" &&
      (!verification || verification.contactType !== "phone" || verification.method !== "whatsapp_otp")) {
      throw new IdentityV2Error(422, "MOBILE_VERIFICATION_REQUIRED", "Social signup requires WhatsApp mobile verification");
    }
    if (request.flow === "store_manual_registration" && !verification) {
      throw new IdentityV2Error(422, "VERIFICATION_REQUIRED", "Manual registration requires an OTP attestation");
    }
    if (verification && verification.contactValue !== (verification.contactType === "phone" ? phone : email)) {
      throw new IdentityV2Error(409, "CONTACT_MISMATCH", "Attestation must match the exact submitted contact");
    }
    const requestFingerprint = fingerprint({ ...request, phone, email, verification });

    return this.transaction(async tx => {
      const [prior] = await tx.select().from(identityCreationAuthorizations).where(and(
        eq(identityCreationAuthorizations.appName, appName),
        eq(identityCreationAuthorizations.authorizationReference, request.authorizationReference),
      ));
      if (prior) {
        if (prior.requestFingerprint !== requestFingerprint ||
          prior.appUserId !== request.appUserId || prior.flow !== request.flow ||
          prior.verificationReference !== (verification?.reference ?? null) ||
          prior.contactValue !== (verification?.contactValue ?? null) ||
          prior.verificationMethod !== (verification?.method ?? null)) {
          throw new IdentityV2Error(409, "AUTHORIZATION_REFERENCE_CONFLICT", "Reference is bound to another authorization");
        }
        return { identity: await this.getIdentity(tx, prior.befiterId), created: false, replayed: true };
      }
      if (verification) normalizeVerification(verification);
      await this.assertReferenceUnused(tx, appName, request.authorizationReference);
      if (verification) await this.assertReferenceUnused(tx, appName, verification.reference);

      const [link] = await tx.select().from(appLinks).where(and(
        eq(appLinks.appName, appName), eq(appLinks.appUserId, request.appUserId),
      ));
      const matches = await tx.select().from(befiterIds).where(or(
        eq(befiterIds.currentPhone, phone), ...(email ? [sql`lower(${befiterIds.email}) = ${email}`] : []),
      ));
      // Optional emails are conflict signals only, never ownership or link proof.
      // Include per-app unverified emails so duplicate creation also fails closed.
      const metadataMatches = email ? await tx.select().from(appLinks)
        .where(sql`lower(${appLinks.metadata}->>'unverifiedEmail') = ${email}`) : [];
      const candidateIds = new Set([...matches.map(x => x.id), ...metadataMatches.map(x => x.befiterId)]);
      if (candidateIds.size > 1 || (link && Array.from(candidateIds).some(id => id !== link.befiterId))) {
        throw new IdentityV2Error(409, "CONTACT_MATCH_CONFLICT", "Contacts conflict; an authorized identity resolution is required");
      }
      if (!link && candidateIds.size) {
        throw new IdentityV2Error(409, "IDENTITY_LINK_RECOVERY_REQUIRED",
          "Possible existing identity; use an authorized handoff or recovery, never contact-only linking");
      }
      let id = link?.befiterId;
      if (id) {
        const existing = await this.getIdentity(tx, id);
        // A legacy app link is useful evidence, but its original authorized
        // creation must be reviewed before a Public ID is issued on this path.
        const [authorized] = await tx.select().from(identityCreationAuthorizations)
          .where(and(
            eq(identityCreationAuthorizations.befiterId, id),
            inArray(identityCreationAuthorizations.flow, [...AUTHORIZED_V2_FLOWS]),
          )).limit(1);
        if (!authorized) {
          throw new IdentityV2Error(409, "LEGACY_IDENTITY_REVIEW_REQUIRED",
            "Existing genuine identities require the separately approved Public ID assignment process");
        }
        if (existing.currentPhone !== phone || (verification?.contactType === "email" && existing.email !== email)) {
          throw new IdentityV2Error(409, "CONTACT_CHANGE_REQUIRES_RECOVERY", "Existing contacts cannot be replaced through registration");
        }
        if (request.dateOfBirth && request.dateOfBirth !== existing.dateOfBirth) {
          throw new IdentityV2Error(409, "DOB_UPDATE_REQUIRES_AUTHORIZED_ENDPOINT", "Use the existing authorized DOB endpoint");
        }
      } else {
        const [created] = await tx.insert(befiterIds).values({
          fullName: request.fullName, currentPhone: phone,
          // An unverified email is never stored as a matching primary email.
          email: verification?.contactType === "email" ? email! : `quarantine.${randomUUID()}@befiter.invalid`,
          dateOfBirth: request.dateOfBirth, gender: request.gender,
          identityTag: "member", previousPhones: [],
        }).returning();
        id = created.id;
        await tx.insert(appLinks).values({ befiterId: id, appName, appUserId: request.appUserId });
      }
      const identityId = id;
      const md = { ...(request.metadata ?? {}), ...(email && verification?.contactType !== "email" ? { unverifiedEmail: email } : {}) };
      delete (md as Record<string, unknown>).contactVerification;
      await tx.update(appLinks).set({ metadata: sql`coalesce(${appLinks.metadata}, '{}'::jsonb) || ${JSON.stringify(md)}::jsonb` })
        .where(and(eq(appLinks.befiterId, identityId), eq(appLinks.appName, appName)));
      await tx.insert(identityCreationAuthorizations).values({
        befiterId: identityId, appName, appUserId: request.appUserId,
        flow: request.flow, authorizationReference: request.authorizationReference,
        requestFingerprint,
        verificationReference: verification?.reference, contactType: verification?.contactType,
        contactValue: verification?.contactValue, verificationMethod: verification?.method,
      });
      if (verification) {
        await tx.insert(contactVerifications).values({
          befiterId: identityId, contactType: verification.contactType, contactValue: verification.contactValue,
          verifiedByApp: appName, verifiedAt: new Date(verification.verifiedAt),
          verificationContext: { method: verification.method, reference: verification.reference,
            purpose: "identity_creation", subjectAppUserId: request.appUserId },
        }).onConflictDoUpdate({
          target: [contactVerifications.befiterId, contactVerifications.contactType,
            contactVerifications.verifiedByApp, contactVerifications.contactValue],
          set: { invalidatedAt: null, verifiedAt: new Date(verification.verifiedAt),
            verificationContext: { method: verification.method, reference: verification.reference,
              purpose: "identity_creation", subjectAppUserId: request.appUserId } },
        });
      }
      await this.assignPublicId(tx, identityId, appName);
      const identity = await this.getIdentity(tx, identityId);
      await insertWebhookEventsTx(tx, link ? "identity.updated" : "identity.created", {
        source_app: appName, befiter_id: identityId, identity,
        ...(link ? { changed_fields: ["publicBefiterId", "appMetadata", "contactVerification"] } : {}),
      });
      return { identity, created: !link, replayed: false };
    });
  }

  async createHandoff(appName: string, request: CreateHandoffV2Request) {
    if (appName !== "befiter_store" || request.targetApp !== "befiter_com") {
      throw new IdentityV2Error(403, "APP_NOT_ALLOWED", "Only Store may issue a Studio Login handoff to Social");
    }
    const verification = normalizeVerification(request.verification);
    return this.transaction(async tx => {
      const identity = await this.getIdentity(tx, request.befiterId);
      if (!identity.appLinks.some(l => l.appName === appName && l.appUserId === request.sourceAppUserId)) {
        throw new IdentityV2Error(403, "APP_LINK_REQUIRED", "An exact source application link is required");
      }
      if (verification.contactValue !== (verification.contactType === "phone" ? identity.currentPhone : identity.email)) {
        throw new IdentityV2Error(409, "CONTACT_MISMATCH", "Store attestation must match the current identity contact");
      }
      await this.assertReferenceUnused(tx, appName, verification.reference);
      // Reserve the Store attestation so it cannot issue multiple handoffs.
      await tx.insert(identityCreationAuthorizations).values({
        befiterId: identity.id, appName, appUserId: request.sourceAppUserId,
        flow: "store_studio_handoff", authorizationReference: verification.reference,
        requestFingerprint: fingerprint(request),
        verificationReference: verification.reference, contactType: verification.contactType,
        contactValue: verification.contactValue, verificationMethod: verification.method,
      });
      const token = generateHandoffToken();
      const expiresAt = new Date(Date.now() + (request.ttlSeconds ?? DEFAULT_HANDOFF_TTL_SECONDS) * 1000);
      await tx.insert(identityLinkHandoffs).values({
        befiterId: identity.id, sourceApp: appName, sourceAppUserId: request.sourceAppUserId,
        targetApp: request.targetApp, targetAppUserId: request.targetAppUserId,
        tokenHash: hashHandoffToken(token), expiresAt,
      });
      await tx.insert(identityUpdates).values({
        befiterId: identity.id, appName, fieldChanged: "studioHandoff.issued",
        newValue: JSON.stringify({ targetApp: request.targetApp, targetAppUserId: request.targetAppUserId }),
      });
      return { handoffToken: token, expiresAt: expiresAt.toISOString() };
    });
  }

  async consumeHandoff(appName: string, token: string, appUserId: string) {
    return this.transaction(async tx => {
      const [handoff] = await tx.select().from(identityLinkHandoffs)
        .where(eq(identityLinkHandoffs.tokenHash, hashHandoffToken(token))).for("update");
      if (!handoff || handoff.targetApp !== appName || handoff.targetAppUserId !== appUserId) {
        throw new IdentityV2Error(403, "INVALID_HANDOFF", "Invalid or incorrectly bound handoff");
      }
      const identity = await this.getIdentity(tx, handoff.befiterId);
      const sourceStillLinked = identity.appLinks.some(l =>
        l.appName === handoff.sourceApp && l.appUserId === handoff.sourceAppUserId);
      if (!sourceStillLinked) throw new IdentityV2Error(409, "HANDOFF_SOURCE_CHANGED", "The source association changed");
      const ownLink = identity.appLinks.find(l => l.appName === appName);
      // An exact retry is safe even after token expiry, but only while the
      // original source and target associations still exist.
      if (handoff.consumedAt) {
        if (ownLink?.appUserId === appUserId) return { identity, replayed: true };
        throw new IdentityV2Error(409, "HANDOFF_ALREADY_USED", "Handoff has already been consumed");
      }
      if (handoff.expiresAt.getTime() <= Date.now()) {
        throw new IdentityV2Error(409, "HANDOFF_EXPIRED", "Store must provide a fresh authorized handoff");
      }
      const [targetElsewhere] = await tx.select().from(appLinks).where(and(
        eq(appLinks.appName, appName), eq(appLinks.appUserId, appUserId),
      ));
      if ((ownLink && ownLink.appUserId !== appUserId) ||
        (targetElsewhere && targetElsewhere.befiterId !== identity.id)) {
        throw new IdentityV2Error(409, "APP_LINK_CONFLICT", "An existing application association cannot be reassigned");
      }
      if (!ownLink) await tx.insert(appLinks).values({ befiterId: identity.id, appName, appUserId });
      await tx.update(identityLinkHandoffs).set({ consumedAt: new Date() }).where(eq(identityLinkHandoffs.id, handoff.id));
      // Do not opportunistically assign a legacy identity before its approved
      // reconciliation/backfill. New v2 identities already have a Public ID.
      await tx.insert(identityUpdates).values({
        befiterId: identity.id, appName, fieldChanged: "studioHandoff.consumed", newValue: appUserId,
      });
      const updated = await this.getIdentity(tx, identity.id);
      if (!ownLink) await insertWebhookEventsTx(tx, "identity.app_linked", {
        source_app: appName, befiter_id: identity.id, app_name: appName, app_user_id: appUserId, identity: updated,
      });
      return { identity: updated, replayed: false };
    });
  }

  async updateUnverifiedEmail(appName: string, id: string, appUserId: string, email: string | null) {
    const normalized = email === null ? null : normalizeEmail(email);
    return this.transaction(async tx => {
      const identity = await this.getIdentity(tx, id);
      if (!identity.appLinks.some(l => l.appName === appName && l.appUserId === appUserId)) {
        throw new IdentityV2Error(403, "APP_LINK_REQUIRED", "An exact application association is required");
      }
      await tx.update(appLinks).set({
        metadata: sql`coalesce(${appLinks.metadata}, '{}'::jsonb) || ${JSON.stringify({ unverifiedEmail: normalized })}::jsonb`,
      }).where(and(eq(appLinks.befiterId, id), eq(appLinks.appName, appName)));
      await tx.insert(identityUpdates).values({
        befiterId: id, appName, fieldChanged: "appMetadata.unverifiedEmail",
        oldValue: String(identity.appLinks.find(l => l.appName === appName)?.metadata?.unverifiedEmail ?? "") || null,
        newValue: normalized,
      });
      const updated = await this.getIdentity(tx, id);
      await insertWebhookEventsTx(tx, "identity.updated", {
        source_app: appName, befiter_id: id, changed_fields: ["appMetadata"], identity: updated,
      });
      return { identity: updated, emailVerified: false };
    });
  }

  async changeVerifiedContact(appName: string, id: string, request: ChangeVerifiedContactV2Request) {
    if (!["befiter_com", "befiter_store"].includes(appName)) {
      throw new IdentityV2Error(403, "APP_NOT_ALLOWED", "Application not enabled for contact reassociation");
    }
    const proof = request.verification;
    if (proof.contactType === "phone" && proof.method !== "whatsapp_otp") {
      throw new IdentityV2Error(422, "WHATSAPP_VERIFICATION_REQUIRED", "WhatsApp is the enabled mobile OTP channel");
    }
    const expected = proof.contactType === "phone"
      ? normalizeMobile(request.expectedContactValue) : request.expectedContactValue.trim().toLowerCase();
    const value = proof.contactType === "phone" ? normalizeMobile(proof.contactValue) : normalizeEmail(proof.contactValue);
    const requestFingerprint = fingerprint({ id, ...request, expectedContactValue: expected, verification: { ...proof, contactValue: value } });
    return this.transaction(async tx => {
      const identity = await this.getIdentity(tx, id);
      if (!identity.appLinks.some(l => l.appName === appName && l.appUserId === request.appUserId)) {
        throw new IdentityV2Error(403, "APP_LINK_REQUIRED", "An exact application association is required");
      }
      const [prior] = await tx.select().from(identityCreationAuthorizations).where(and(
        eq(identityCreationAuthorizations.appName, appName),
        eq(identityCreationAuthorizations.authorizationReference, request.authorizationReference),
      ));
      if (prior) {
        if (prior.requestFingerprint !== requestFingerprint || prior.befiterId !== id) {
          throw new IdentityV2Error(409, "AUTHORIZATION_REFERENCE_CONFLICT", "Reference is bound to another request");
        }
        return { identity, replayed: true };
      }
      normalizeVerification({ ...proof, contactValue: value });
      await this.assertReferenceUnused(tx, appName, request.authorizationReference);
      await this.assertReferenceUnused(tx, appName, proof.reference);
      const current = proof.contactType === "phone" ? identity.currentPhone : identity.email;
      if (current !== expected) throw new IdentityV2Error(409, "CONTACT_CONFLICT", "Contact changed; refresh before retrying");
      const matches = await tx.select().from(befiterIds).where(proof.contactType === "phone"
        ? or(eq(befiterIds.currentPhone, value), sql`${value} = any(${befiterIds.previousPhones})`)
        : sql`lower(${befiterIds.email}) = ${value}`);
      if (matches.some(x => x.id !== id)) {
        throw new IdentityV2Error(409, "CONTACT_RECOVERY_REQUIRED", "Contact is associated with another identity; manual resolution is required");
      }
      if (current !== value) {
        await tx.update(befiterIds).set(proof.contactType === "phone" ? {
          currentPhone: value, previousPhones: [...(identity.previousPhones ?? []), current], updatedAt: new Date(),
        } : { email: value, updatedAt: new Date() }).where(eq(befiterIds.id, id));
        await tx.update(contactVerifications).set({ invalidatedAt: new Date() })
          .where(and(eq(contactVerifications.befiterId, id), eq(contactVerifications.contactType, proof.contactType)));
        await tx.update(contactVerificationChallenges).set({ invalidatedAt: new Date() })
          .where(and(eq(contactVerificationChallenges.befiterId, id), eq(contactVerificationChallenges.contactType, proof.contactType)));
      }
      await tx.insert(identityCreationAuthorizations).values({
        befiterId: id, appName, appUserId: request.appUserId, flow: "identity_contact_change",
        authorizationReference: request.authorizationReference, requestFingerprint,
        verificationReference: proof.reference, contactType: proof.contactType, contactValue: value, verificationMethod: proof.method,
      });
      const context = { method: proof.method, reference: proof.reference,
        purpose: "identity_contact_change" as const, subjectAppUserId: request.appUserId };
      await tx.insert(contactVerifications).values({
        befiterId: id, contactType: proof.contactType, contactValue: value, verifiedByApp: appName,
        verifiedAt: new Date(proof.verifiedAt), verificationContext: context,
      }).onConflictDoUpdate({
        target: [contactVerifications.befiterId, contactVerifications.contactType, contactVerifications.verifiedByApp, contactVerifications.contactValue],
        set: { invalidatedAt: null, verifiedAt: new Date(proof.verifiedAt), verificationContext: context },
      });
      await tx.insert(identityUpdates).values({
        befiterId: id, appName, fieldChanged: proof.contactType === "phone" ? "currentPhone" : "email",
        oldValue: current, newValue: value,
      });
      const updated = await this.getIdentity(tx, id);
      await insertWebhookEventsTx(tx, "identity.updated", {
        source_app: appName, befiter_id: id,
        changed_fields: [proof.contactType === "phone" ? "currentPhone" : "email", "contactVerification"], identity: updated,
      });
      return { identity: updated, replayed: false };
    });
  }

  async getByPublicId(appName: string, publicBefiterId: string) {
    if (!isValidPublicBefiterId(publicBefiterId)) {
      throw new IdentityV2Error(422, "INVALID_PUBLIC_BEFITER_ID", "Public BeFiter ID must match BF-M-XXXXXXX");
    }
    const ready = await this.database.execute(sql`select to_regclass('public_befiter_ids') is not null as ready`);
    if (!ready.rows[0]?.ready) {
      throw new IdentityV2Error(
        503,
        "IDENTITY_V2_NOT_READY",
        "The versioned identity schema has not been enabled; existing APIs remain available",
      );
    }
    const [mapping] = await this.database.select().from(publicBefiterIds)
      .where(eq(publicBefiterIds.publicBefiterId, publicBefiterId)).limit(1);
    if (!mapping) throw new IdentityV2Error(404, "IDENTITY_NOT_FOUND", "Identity not found");
    const [identity] = await this.database.select().from(befiterIds)
      .where(eq(befiterIds.id, mapping.befiterId)).limit(1);
    if (!identity) throw new IdentityV2Error(404, "IDENTITY_NOT_FOUND", "Identity not found");
    const links = await this.database.select().from(appLinks)
      .where(eq(appLinks.befiterId, mapping.befiterId));
    if (!links.some(l => l.appName === appName)) {
      throw new IdentityV2Error(404, "IDENTITY_NOT_FOUND", "Identity not found");
    }
    return serializeIdentityTx(this.database as unknown as Tx, identity, links);
  }
}
