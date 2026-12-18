import {
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const DEVELOPMENT_SESSION_SECRET = "default-dev-secret-key";
const configuredSecret = process.env.SESSION_SECRET?.trim();

// Never fall back to the known development string. A generated process-local
// key keeps local development usable, while production requires a stable secret.
export const sessionSecretForCookies =
  configuredSecret && configuredSecret !== DEVELOPMENT_SESSION_SECRET
    ? configuredSecret
    : randomBytes(32).toString("base64url");

function deriveKey(purpose: string): Buffer {
  return createHmac("sha256", sessionSecretForCookies)
    .update(`befiter:${purpose}:v1`)
    .digest();
}

export function hashSensitiveValue(purpose: string, value: string): string {
  const digest = createHmac("sha256", deriveKey(purpose))
    .update(value)
    .digest("hex");
  return `hmac:v1:${digest}`;
}

export function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return (
    leftBytes.length === rightBytes.length &&
    timingSafeEqual(leftBytes, rightBytes)
  );
}

export function createSignupUploadGrant(origin: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      scope: "signup-upload",
      origin,
      expiresAt: Date.now() + 15 * 60 * 1000,
      nonce: randomBytes(16).toString("base64url"),
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", deriveKey("signup-upload-grant"))
    .update(payload)
    .digest("base64url");
  return `${payload}.${signature}`;
}

export function verifySignupUploadGrant(
  grant: string,
  origin: string,
  now = Date.now(),
): boolean {
  const [payload, signature, extra] = grant.split(".");
  if (!payload || !signature || extra) return false;

  const expected = createHmac("sha256", deriveKey("signup-upload-grant"))
    .update(payload)
    .digest("base64url");
  if (!constantTimeEqual(signature, expected)) return false;

  try {
    const value = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as { scope?: string; origin?: string; expiresAt?: number };
    return (
      value.scope === "signup-upload" &&
      value.origin === origin &&
      typeof value.expiresAt === "number" &&
      value.expiresAt > now
    );
  } catch {
    return false;
  }
}
