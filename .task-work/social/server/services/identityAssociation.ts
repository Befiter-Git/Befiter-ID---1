import type { BefiterIdentity } from "../befiter-id-service";
import { createHash } from "node:crypto";

export const SOCIAL_IDENTITY_APP = "befiter_com";

export interface IdentityAppLink {
  appName: string;
  appUserId: string;
  befiterId?: string;
  [key: string]: unknown;
}

export class IdentityAssociationError extends Error {
  constructor() {
    super("identity_association_mismatch");
    this.name = "IdentityAssociationError";
  }
}

function links(identity: BefiterIdentity): IdentityAppLink[] {
  if (!identity.id || !Array.isArray(identity.appLinks) ||
      identity.appLinks.some(link => !link || typeof link.appName !== "string" ||
        typeof link.appUserId !== "string" || !link.appUserId ||
        (link.befiterId !== undefined && link.befiterId !== identity.id))) {
    throw new IdentityAssociationError();
  }
  return identity.appLinks;
}

/** Neither contact equality nor a generic linked:true is association evidence. */
export function requireExactSocialAssociation(
  identity: BefiterIdentity,
  expectedUserId: string | number,
): void {
  const social = links(identity).filter(link => link.appName === SOCIAL_IDENTITY_APP);
  if (social.length !== 1 || social[0].appUserId !== String(expectedUserId)) {
    throw new IdentityAssociationError();
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, v]) => `${JSON.stringify(key)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function identityFields(identity: BefiterIdentity): string {
  // Attestation intentionally updates verification evidence, not identity data.
  const { appLinks, contact_verification, verified_by_app, verified_at, phone, currentPhone, ...core } = identity;
  // The lookup adapter adds the deprecated phone alias to currentPhone. Compare
  // its value, not the adapter's representation, without masking real changes.
  return canonical({ ...core, currentPhone: currentPhone ?? phone });
}

function nonSocialLinks(identity: BefiterIdentity): string {
  return canonical(links(identity)
    .filter(link => link.appName !== SOCIAL_IDENTITY_APP)
    .map(link => canonical(link)).sort());
}

function stableHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function identityContinuityHashes(identity: BefiterIdentity): {
  identity: string;
  storeLinks: string;
} {
  return {
    identity: stableHash(identityFields(identity)),
    storeLinks: stableHash(nonSocialLinks(identity)),
  };
}

export function requireIdentityContinuity(before: BefiterIdentity, after: BefiterIdentity): void {
  const beforeHashes = identityContinuityHashes(before);
  const afterHashes = identityContinuityHashes(after);
  if (before.id !== after.id || beforeHashes.identity !== afterHashes.identity ||
      beforeHashes.storeLinks !== afterHashes.storeLinks) {
    throw new IdentityAssociationError();
  }
}

export function requirePreservedReassociation(
  before: BefiterIdentity,
  after: BefiterIdentity,
  newUserId: string | number,
): void {
  requireExactSocialAssociation(after, newUserId);
  requireIdentityContinuity(before, after);
}
