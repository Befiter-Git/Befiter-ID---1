import { randomInt } from "node:crypto";

const PUBLIC_ID_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const PUBLIC_ID_LENGTH = 7;
const PUBLIC_ID_ATTEMPTS = 100;

export function generatePublicBefiterId(randomIndex: (max: number) => number = randomInt): string {
  let suffix = "";
  for (let index = 0; index < PUBLIC_ID_LENGTH; index += 1) {
    suffix += PUBLIC_ID_ALPHABET[randomIndex(PUBLIC_ID_ALPHABET.length)];
  }
  return `BF-M-${suffix}`;
}

export function isValidPublicBefiterId(value: unknown): value is string {
  return typeof value === "string" && /^BF-M-[A-Z0-9]{7}$/.test(value);
}

export function publicBefiterIdAttemptLimit(): number {
  return PUBLIC_ID_ATTEMPTS;
}

export interface PublicIdAllocatorDeps {
  findExisting(): Promise<string | null>;
  tryReserve(candidate: string): Promise<string | null>;
  generate?: () => string;
  maxAttempts?: number;
}

export async function allocatePublicBefiterId(deps: PublicIdAllocatorDeps): Promise<{
  publicBefiterId: string;
  assigned: boolean;
}> {
  const existing = await deps.findExisting();
  if (existing) {
    return { publicBefiterId: existing, assigned: false };
  }

  const generate = deps.generate ?? (() => generatePublicBefiterId());
  const maxAttempts = deps.maxAttempts ?? PUBLIC_ID_ATTEMPTS;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidate = generate();
    const reserved = await deps.tryReserve(candidate);
    if (reserved) {
      return { publicBefiterId: reserved, assigned: true };
    }

    // A concurrent transaction may have assigned a Public ID to this identity
    // while this transaction was attempting its own reservation.
    const assignedConcurrently = await deps.findExisting();
    if (assignedConcurrently) {
      return { publicBefiterId: assignedConcurrently, assigned: false };
    }
    // Otherwise the candidate collided with another identity; retry.
  }

  throw new Error("Could not allocate a unique Public BeFiter ID after repeated collisions");
}
