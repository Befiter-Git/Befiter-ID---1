import { constantTimeEqual, hashSensitiveValue } from "./sessionCrypto";

export function createOtpState(identifier: string, code: string): string {
  return JSON.stringify({
    hash: hashSensitiveValue(`login-otp:${identifier}`, code),
    attempts: 0,
  });
}

export function evaluateOtp(
  stored: string,
  identifier: string,
  submitted: string,
): { matched: boolean; exhausted: boolean; nextState: string } {
  let hash = stored;
  let attempts = 0;
  if (stored.startsWith("{")) {
    try {
      const value = JSON.parse(stored) as { hash: string; attempts: number };
      if (
        typeof value.hash !== "string" ||
        !Number.isInteger(value.attempts) ||
        value.attempts < 0
      ) throw new Error("Invalid OTP state");
      hash = value.hash;
      attempts = value.attempts;
    } catch {
      return { matched: false, exhausted: true, nextState: stored };
    }
  }
  // Legacy codes are accepted only while the database expiry check permits
  // them, and are hashed as soon as their state is updated.
  if (!hash.startsWith("hmac:v1:")) {
    hash = hashSensitiveValue(`login-otp:${identifier}`, hash);
  }
  const expected = hashSensitiveValue(`login-otp:${identifier}`, submitted);
  const matched = attempts < 5 && constantTimeEqual(hash, expected);
  const nextAttempts = matched ? attempts : Math.min(5, attempts + 1);
  return {
    matched,
    exhausted: nextAttempts >= 5,
    nextState: JSON.stringify({ hash, attempts: nextAttempts }),
  };
}
