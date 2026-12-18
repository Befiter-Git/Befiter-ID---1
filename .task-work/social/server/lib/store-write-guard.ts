const READ_ONLY_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export class ProductionStoreWriteBlockedInDevelopmentError extends Error {
  readonly code = "production_store_write_blocked_in_development";

  constructor() {
    super("Writes to production BeFiter.Store are disabled in development.");
    this.name = "ProductionStoreWriteBlockedInDevelopmentError";
  }
}

export function isSafeDevelopmentStoreTarget(target: string | URL): boolean {
  try {
    const host = new URL(target).hostname.toLowerCase();
    // Never treat a subdomain of the production Store domain as a dev target.
    if (host === "befiter.store" || host.endsWith(".befiter.store")) return false;
    return host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".replit.dev") ||
      /(^|[.-])(dev|development|staging|stage|test)([.-]|$)/i.test(host);
  } catch {
    return false;
  }
}

export function assertStoreWriteAllowed(
  target: string | URL,
  method: string | undefined,
): void {
  const normalizedMethod = (method || "GET").toUpperCase();
  if (process.env.NODE_ENV !== "development" || READ_ONLY_METHODS.has(normalizedMethod)) {
    return;
  }
  if (!isSafeDevelopmentStoreTarget(target)) {
    throw new ProductionStoreWriteBlockedInDevelopmentError();
  }
}

/** All Store network calls use this boundary so development writes cannot reach production. */
export async function fetchStoreApi(
  target: string | URL,
  init: RequestInit = {},
): Promise<globalThis.Response> {
  const method = init.method || "GET";
  assertStoreWriteAllowed(target, method);

  // Do not let a development Store endpoint redirect a write to production.
  const guardedInit = process.env.NODE_ENV === "development" &&
    !READ_ONLY_METHODS.has(method.toUpperCase())
    ? { ...init, redirect: "error" as const }
    : init;

  return globalThis.fetch(target, guardedInit);
}
