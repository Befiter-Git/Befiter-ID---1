export function normalizeWebhookTimestamp(value: Date | string | null | undefined): Date | undefined {
  if (value == null) return undefined;
  let normalized: Date;
  if (value instanceof Date) {
    normalized = value;
  } else {
    // PostgreSQL timestamp-without-time-zone values arrive from the raw MIN()
    // expression as "YYYY-MM-DD HH:mm:ss.ffffff". Treat them as UTC rather
    // than letting JavaScript interpret them in the process's local timezone.
    const postgresTimestamp = value.match(
      /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d+))?$/,
    );
    const timestampValue = postgresTimestamp
      ? `${postgresTimestamp[1]}T${postgresTimestamp[2]}.${(postgresTimestamp[3] ?? "").padEnd(3, "0").slice(0, 3)}Z`
      : value;
    normalized = new Date(timestampValue);
  }
  if (Number.isNaN(normalized.getTime())) {
    throw new Error("Invalid webhook retry timestamp returned by the database");
  }
  return normalized;
}
