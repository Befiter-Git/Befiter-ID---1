export function normalizeWebhookTimestamp(value: Date | string | null | undefined): Date | undefined {
  if (value == null) return undefined;
  const normalized = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(normalized.getTime())) {
    throw new Error("Invalid webhook retry timestamp returned by the database");
  }
  return normalized;
}
