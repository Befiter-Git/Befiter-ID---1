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
