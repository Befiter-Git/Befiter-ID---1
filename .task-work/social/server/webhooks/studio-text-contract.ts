type RecordValue = Record<string, unknown>;

function record(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as RecordValue
    : {};
}

function identifier(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

export function isStudioTextEnvelope(value: unknown): boolean {
  const envelope = record(value);
  const data = record(envelope.data);
  return envelope.eventType === "community.group_message.created" &&
    data.messageType === "text" && !!identifier(data.externalGroupId);
}

export function isIncomingStudioTextEnvelope(value: unknown): boolean {
  const envelope = record(value);
  const data = record(envelope.data);
  return [
    "community.message.created", "community.group_message.created",
    "group.message.created", "group_message.created",
  ].includes(String(envelope.eventType)) &&
    (data.messageType ?? data.message_type ?? "text") === "text";
}

export function isIncomingStudioAccessGrantEnvelope(value: unknown): boolean {
  const envelope = record(value);
  return envelope.eventType === "community.access.granted" ||
    envelope.eventType === "community.group_access.granted";
}

export function studioTextTargetAllowed(url: string): boolean {
  if (process.env.NODE_ENV === "production") return true;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" ||
      host.endsWith(".replit.dev") ||
      /(^|[.-])(dev|development|staging|test)([.-]|$)/.test(host);
  } catch {
    return false;
  }
}

export function buildStudioTextData(input: {
  messageId: number | string;
  externalGroupId: string;
  senderBefiterId: string;
  senderName: string;
  content: string;
  isAnnouncement: boolean;
  createdAt: Date | null;
}): RecordValue {
  if (!identifier(input.messageId) || !input.externalGroupId?.trim() ||
      !input.senderBefiterId?.trim() || !input.content.trim()) {
    throw new Error("Studio text requires a mapped Store group, member identity and message.");
  }
  return {
    messageId: String(input.messageId),
    externalGroupId: input.externalGroupId,
    senderBefiterId: input.senderBefiterId,
    senderName: input.senderName,
    content: input.content,
    messageType: "text",
    isAnnouncement: input.isAnnouncement,
    createdAt: (input.createdAt ?? new Date()).toISOString(),
  };
}

export type StudioTextReceipt = {
  storeMessageId: string;
  outcome: "applied" | "duplicate";
  statusCode: number;
  responseBody: string;
  recordedAt: string;
};

// Fail closed: a transport/queue acknowledgement is not a persistence receipt.
// Accept only an explicit applied/duplicate outcome together with a Store ID.
export function parseStudioTextReceipt(
  statusCode: number,
  bodyText: string,
  expected: { eventId: string; groupId: string },
): StudioTextReceipt | null {
  let body: RecordValue;
  try { body = record(JSON.parse(bodyText)); } catch { return null; }
  if (statusCode !== 200 || body.received !== true ||
      identifier(body.eventId) !== expected.eventId ||
      identifier(body.groupId) !== expected.groupId) return null;
  const outcome = body.duplicate === true
    ? "duplicate"
    : body.applied === true
      ? "applied"
      : null;
  const storeMessageId = identifier(body.messageId);
  if (!outcome || !storeMessageId) return null;
  return {
    storeMessageId, outcome, statusCode,
    responseBody: bodyText.slice(0, 16000),
    recordedAt: new Date().toISOString(),
  };
}

// These are definitive Studio-text rejections, not temporary transport errors.
// Other event types (including bookings) keep their existing retry rules.
export function studioTextRejection(statusCode: number, bodyText: string): string | null {
  const defaults: Record<number, string> = {
    400: "store_invalid_payload", 403: "store_posting_not_allowed",
    404: "store_group_not_found", 409: "store_message_conflict",
  };
  if (!defaults[statusCode]) return null;
  let body: RecordValue;
  try { body = record(JSON.parse(bodyText)); } catch { return defaults[statusCode]; }
  const code = body.code ?? body.error;
  return typeof code === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(code)
    ? code : defaults[statusCode];
}

export function hasActiveStoreAccess(
  access: { status?: string; startsAt?: string | Date | null; endsAt?: string | Date | null } | null | undefined,
  now = Date.now(),
): boolean {
  if (!access || access.status !== "active") return false;
  const start = access.startsAt ? new Date(access.startsAt).getTime() : -Infinity;
  const end = access.endsAt ? new Date(access.endsAt).getTime() : Infinity;
  return !Number.isNaN(start) && !Number.isNaN(end) && start <= now && end >= now;
}
