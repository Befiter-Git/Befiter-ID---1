type OtpChannel = "email" | "phone";

interface DevelopmentOtp {
  code: string;
  expiresAt: number;
}

const MAX_ENTRIES = 500;
const entries = new Map<string, DevelopmentOtp>();

function syntheticContactKey(channel: OtpChannel, contact: string): string | null {
  if (channel === "email") {
    const normalized = contact.trim().toLowerCase();
    if (!/^(?:befiter-test|befiter-return-live)-[a-z0-9._+-]+@example\.invalid$/.test(normalized)) {
      return null;
    }
    return `email:${normalized}`;
  }

  const normalized = contact.trim().replace(/[\s().-]/g, "");
  // NANP 555-0100 through 555-0199 is reserved for fictional use.
  if (!/^\+120255501\d{2}$/.test(normalized)) return null;
  return `phone:${normalized}`;
}

function pruneExpired(now = Date.now()): void {
  for (const [key, entry] of entries) {
    if (entry.expiresAt <= now) entries.delete(key);
  }
}

export function isDevelopmentDummyOtpContact(channel: OtpChannel, contact: string): boolean {
  return process.env.NODE_ENV === "development" &&
    syntheticContactKey(channel, contact) !== null;
}

/**
 * Keeps an OTP only in the development server's short-lived memory vault.
 * The regular OTP record remains authoritative for expiry and one-time use.
 */
export function storeDevelopmentDummyOtp(
  channel: OtpChannel,
  contact: string,
  code: string,
  expiresAt: Date,
): boolean {
  if (!isDevelopmentDummyOtpContact(channel, contact) ||
      !/^\d{6}$/.test(code) ||
      !Number.isFinite(expiresAt.getTime()) ||
      expiresAt.getTime() <= Date.now()) {
    return false;
  }

  const key = syntheticContactKey(channel, contact);
  if (!key) return false;
  pruneExpired();
  if (entries.size >= MAX_ENTRIES && !entries.has(key)) {
    const oldestKey = entries.keys().next().value;
    if (oldestKey) entries.delete(oldestKey);
  }
  entries.set(key, { code, expiresAt: expiresAt.getTime() });
  return true;
}

/**
 * Returns a code once. Callers must separately confirm the stored OTP record
 * is still unused and unexpired before exposing it.
 */
export function takeDevelopmentDummyOtp(
  channel: OtpChannel,
  contact: string,
): { code: string; expiresAt: Date } | null {
  if (!isDevelopmentDummyOtpContact(channel, contact)) return null;
  const key = syntheticContactKey(channel, contact);
  if (!key) return null;
  const entry = entries.get(key);
  if (!entry) return null;
  entries.delete(key);
  if (entry.expiresAt <= Date.now()) return null;
  return { code: entry.code, expiresAt: new Date(entry.expiresAt) };
}
