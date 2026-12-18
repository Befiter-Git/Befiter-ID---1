import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { z } from "zod";
import {
  buildWebhookDelivery,
  getWebhookConfigRetryDelayMs,
  getWebhookRetryDelayMs,
  isRetryableWebhookStatus,
} from "./webhook-publisher";
import { normalizeWebhookTimestamp } from "./webhook-schedule";

const secret = "synthetic-webhook-secret";
const timestamp = String(Math.floor(Date.now() / 1000));
const webhookEnvelopeSchema = z.object({
  eventId: z.string().min(1),
  eventType: z.string().min(1),
  occurredAt: z.string().min(1),
  version: z.number().int().positive(),
  source: z.literal("befiter-id"),
  befiterId: z.string().min(1).nullable(),
  data: z.record(z.unknown()),
});
const identityUpdatedDataSchema = z.object({
  changedFields: z.record(z.object({
    old: z.unknown(),
    new: z.unknown(),
  })),
});

test("webhook retry timestamps normalize PostgreSQL values as UTC", () => {
  assert.equal(
    normalizeWebhookTimestamp("2026-12-17 15:11:19.855809")?.toISOString(),
    "2026-12-17T15:11:19.855Z",
  );
  assert.equal(
    normalizeWebhookTimestamp("2026-12-17 15:11:19")?.toISOString(),
    "2026-12-17T15:11:19.000Z",
  );
  assert.equal(
    normalizeWebhookTimestamp("2026-12-17T15:11:19.855Z")?.toISOString(),
    "2026-12-17T15:11:19.855Z",
  );
  assert.throws(
    () => normalizeWebhookTimestamp("not-a-timestamp"),
    /Invalid webhook retry timestamp returned by the database/,
  );
});

function passesSocialWebhookContract(delivery: { body: string; headers: Record<string, string> }): boolean {
  const ts = Number.parseInt(delivery.headers["X-Befiter-Timestamp"] ?? "", 10);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) return false;
  const expected = `sha256=${createHmac("sha256", secret).update(delivery.body).digest("hex")}`;
  if (delivery.headers["X-Befiter-Signature"] !== expected) return false;

  try {
    const envelope = JSON.parse(delivery.body);
    return typeof envelope.eventId === "string"
      && typeof envelope.eventType === "string"
      && typeof envelope.occurredAt === "string"
      && !Number.isNaN(Date.parse(envelope.occurredAt))
      && envelope.source === "befiter-id";
  } catch {
    return false;
  }
}

function passesStoreWebhookContract(delivery: { body: string; headers: Record<string, string> }): boolean {
  const ts = Number.parseInt(delivery.headers["X-Befiter-Timestamp"] ?? "", 10);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) return false;
  const expected = `sha256=${createHmac("sha256", secret).update(delivery.body).digest("hex")}`;
  if (delivery.headers["X-Befiter-Signature"] !== expected) return false;

  try {
    const parsed = JSON.parse(delivery.body);
    const envelope = webhookEnvelopeSchema.safeParse(parsed);
    if (!envelope.success) return false;
    if (
      delivery.headers["X-Befiter-Event-Id"] !== envelope.data.eventId
      || delivery.headers["X-Befiter-Event-Type"] !== envelope.data.eventType
      || delivery.headers["X-Befiter-Source"] !== envelope.data.source
    ) return false;
    if (envelope.data.eventType === "identity.updated") {
      return identityUpdatedDataSchema.safeParse(envelope.data.data).success;
    }
    return true;
  } catch {
    return false;
  }
}

test("BeFiter.ID identity webhook delivery matches Social's signature and envelope contract", () => {
  const event = {
    eventId: "event-123",
    eventType: "identity.updated",
    destination: "com" as const,
    payload: JSON.stringify({
      event_id: "event-123",
      event_type: "identity.updated",
      occurred_at: "2026-12-17T10:00:00.000Z",
      version: "1.0",
      source: "befiter.id",
      data: {
        source_app: "befiter_store",
        befiter_id: "synthetic-identity-id",
        changed_fields: ["dateOfBirth"],
        identity: {
          id: "synthetic-identity-id",
          publicBefiterId: "BF-M-ABC1234",
        },
      },
    }),
  };

  const delivery = buildWebhookDelivery(event, secret, timestamp);
  const parsed = JSON.parse(delivery.body);
  assert.equal(parsed.eventId, event.eventId);
  assert.equal(parsed.eventType, event.eventType);
  assert.equal(parsed.occurredAt, "2026-12-17T10:00:00.000Z");
  assert.equal(parsed.source, "befiter-id");
  assert.equal(parsed.befiterId, "synthetic-identity-id");
  assert.equal(parsed.data.identity.publicBefiterId, "BF-M-ABC1234");
  assert.equal(delivery.headers["X-Befiter-Timestamp"], timestamp);
  assert.equal(delivery.headers["X-Befiter-Event-Id"], event.eventId);
  assert.equal(delivery.headers["X-Befiter-Event-Type"], event.eventType);
  assert.equal(delivery.headers["X-Befiter-Source"], "befiter-id");
  assert.equal(parsed.version, "1.0");
  assert.equal(
    delivery.headers["X-Befiter-Signature"],
    `sha256=${createHmac("sha256", secret).update(delivery.body).digest("hex")}`,
  );
  assert.equal(passesSocialWebhookContract(delivery), true);
});

test("BeFiter.ID app-link events use the Social-compatible envelope", () => {
  const event = {
    eventId: "event-linked",
    eventType: "identity.app_linked",
    destination: "com" as const,
    payload: JSON.stringify({
      event_id: "event-linked",
      event_type: "identity.app_linked",
      occurred_at: "2026-12-17T10:00:00.000Z",
      version: "1.0",
      source: "befiter.id",
      data: { befiter_id: "synthetic-identity-id", app_name: "befiter_com" },
    }),
  };
  const delivery = buildWebhookDelivery(event, secret, timestamp);
  const parsed = JSON.parse(delivery.body);
  assert.equal(parsed.eventType, "identity.app_linked");
  assert.equal(parsed.source, "befiter-id");
  assert.equal(parsed.befiterId, "synthetic-identity-id");
  assert.equal(passesSocialWebhookContract(delivery), true);
});

test("legacy identity events derive the Social identity key from the nested identity", () => {
  const event = {
    eventId: "legacy-event",
    eventType: "identity.created",
    destination: "com" as const,
    payload: JSON.stringify({
      event_id: "legacy-event",
      event_type: "identity.created",
      occurred_at: "2026-12-17T10:00:00.000Z",
      version: "1.0",
      source: "befiter.id",
      data: {
        source_app: "befiter_store",
        identity: { id: "legacy-synthetic-id" },
      },
    }),
  };
  const parsed = JSON.parse(buildWebhookDelivery(event, secret, timestamp).body);
  assert.equal(parsed.befiterId, "legacy-synthetic-id");
});

test("Store identity.created delivery matches its receiver contract and preserves the event ID", () => {
  const event = {
    eventId: "store-event",
    eventType: "identity.created",
    destination: "store" as const,
    payload: JSON.stringify({
      event_id: "store-event",
      event_type: "identity.created",
      occurred_at: "2026-12-17T10:00:00.000Z",
      version: "1.0",
      source: "befiter.id",
      data: {
        source_app: "befiter_store",
        identity: {
          id: "synthetic-identity-id",
          fullName: "Synthetic Member",
          currentPhone: "+919876543210",
          publicBefiterId: "BF-M-ABC1234",
        },
      },
    }),
  };

  const delivery = buildWebhookDelivery(event, secret, timestamp);
  const parsed = JSON.parse(delivery.body);
  assert.equal(parsed.eventId, "store-event");
  assert.equal(parsed.eventType, "identity.created");
  assert.equal(parsed.occurredAt, "2026-12-17T10:00:00.000Z");
  assert.equal(parsed.version, 1);
  assert.equal(parsed.source, "befiter-id");
  assert.equal(parsed.befiterId, "synthetic-identity-id");
  assert.deepEqual(parsed.data.identity, {
    id: "synthetic-identity-id",
    fullName: "Synthetic Member",
    currentPhone: "+919876543210",
    publicBefiterId: "BF-M-ABC1234",
  });
  assert.equal(delivery.headers["X-Befiter-Timestamp"], timestamp);
  assert.equal(delivery.headers["X-Befiter-Event-Id"], "store-event");
  assert.equal(delivery.headers["X-Befiter-Event-Type"], "identity.created");
  assert.equal(delivery.headers["X-Befiter-Source"], "befiter-id");
  assert.equal(passesStoreWebhookContract(delivery), true);
});

test("Store identity.updated delivery creates changedFields and preserves identity data", () => {
  const identity = {
    id: "synthetic-identity-id",
    fullName: "Updated Synthetic Member",
    dateOfBirth: "1990-04-12",
    publicBefiterId: "BF-M-ABC1234",
  };
  const event = {
    eventId: "store-updated-456",
    eventType: "identity.updated",
    destination: "store" as const,
    payload: JSON.stringify({
      event_id: "store-updated-456",
      event_type: "identity.updated",
      occurred_at: "2026-12-17T10:00:00.000Z",
      version: "1.0",
      source: "befiter.id",
      data: {
        source_app: "befiter_store",
        befiter_id: "synthetic-identity-id",
        changed_fields: ["fullName", "dateOfBirth"],
        identity,
      },
    }),
  };

  const delivery = buildWebhookDelivery(event, secret, timestamp);
  const parsed = JSON.parse(delivery.body);
  assert.equal(parsed.eventId, event.eventId);
  assert.equal(delivery.headers["X-Befiter-Event-Id"], event.eventId);
  assert.deepEqual(parsed.data.changedFields, {
    fullName: { old: null, new: "Updated Synthetic Member" },
    dateOfBirth: { old: null, new: "1990-04-12" },
  });
  assert.deepEqual(parsed.data.identity, identity);
  assert.deepEqual(parsed.data.changed_fields, ["fullName", "dateOfBirth"]);
  assert.equal(passesStoreWebhookContract(delivery), true);
});

test("Store identity.app_linked remains an unchanged acknowledged no-op event", () => {
  const event = {
    eventId: "store-linked-789",
    eventType: "identity.app_linked",
    destination: "store" as const,
    payload: JSON.stringify({
      event_id: "store-linked-789",
      event_type: "identity.app_linked",
      occurred_at: "2026-12-17T10:00:00.000Z",
      version: "1.0",
      source: "befiter.id",
      data: { app_name: "befiter_store", app_user_id: "synthetic-user" },
    }),
  };

  const delivery = buildWebhookDelivery(event, secret, timestamp);
  const parsed = JSON.parse(delivery.body);
  assert.equal(parsed.eventType, "identity.app_linked");
  assert.equal(parsed.befiterId, null);
  assert.equal(Object.hasOwn(parsed, "befiterId"), true);
  assert.deepEqual(parsed.data, { app_name: "befiter_store", app_user_id: "synthetic-user" });
  assert.equal(passesStoreWebhookContract(delivery), true);
});

test("Store delivery falls back to the persisted event ID when payload ID is missing", () => {
  const event = {
    eventId: "persisted-event-id",
    eventType: "identity.created",
    destination: "store" as const,
    payload: JSON.stringify({
      event_type: "identity.created",
      occurred_at: "2026-12-17T10:00:00.000Z",
      data: { identity: { id: "synthetic-identity-id" } },
    }),
  };
  const delivery = buildWebhookDelivery(event, secret, timestamp);
  assert.equal(JSON.parse(delivery.body).eventId, event.eventId);
  assert.equal(delivery.headers["X-Befiter-Event-Id"], event.eventId);
});

test("webhook retries keep transient failures pending with a capped backoff", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((attempt) => getWebhookRetryDelayMs(attempt)),
    [60_000, 300_000, 900_000, 3_600_000, 21_600_000, 86_400_000],
  );
  assert.equal(getWebhookRetryDelayMs(100), 86_400_000);
  assert.equal(getWebhookRetryDelayMs(-1), undefined);
  assert.equal(getWebhookRetryDelayMs(1.5), undefined);
  assert.equal(getWebhookConfigRetryDelayMs(), 30 * 60 * 1000);
});

test("webhook response classification retries recoverable receiver/configuration failures", () => {
  for (const status of [401, 403, 408, 429, 500, 503]) {
    assert.equal(isRetryableWebhookStatus(status), true, `HTTP ${status} should retry`);
  }
  for (const status of [400, 404, 409, 422]) {
    assert.equal(isRetryableWebhookStatus(status), false, `HTTP ${status} should be terminal`);
  }
});
