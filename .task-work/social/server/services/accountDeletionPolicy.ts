import crypto from "crypto";

/**
 * Deterministic domain-separated hash used only to prevent a deleted
 * BeFiter ID from being relinked. This remains pseudonymous data.
 */
export function hashDeletedStoreIdentity(value: string): string {
  return crypto
    .createHash("sha256")
    .update(`befiter-social-account-deletion:v1\0${value.trim()}`)
    .digest("hex");
}

export function isValidDeletionConfirmation(acknowledged: boolean, code: string): boolean {
  return acknowledged === true && /^\d{6}$/.test(code);
}
