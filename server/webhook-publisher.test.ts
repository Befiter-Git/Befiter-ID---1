import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { buildWebhookDelivery, signWebhookPayload } from "./webhook-publisher";
import { normalizeWebhookTimestamp } from "./webhook-schedule";

const secret = "synthetic-webhook-secret";
const timestamp = String(Math.floor(Date.now() / 1000));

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

test("Store webhook delivery keeps its existing body and signature format", () => {
  const payload = JSON.stringify({
    event_id: "store-event",
    event_type: "identity.updated",
    occurred_at: "2026-12-17T10:00:00.000Z",
    version: "1.0",
    source: "befiter.id",
    data: { befiter_id: "synthetic-identity-id" },
  });
  const event = {
    eventId: "store-event",
    eventType: "identity.updated",
    destination: "store" as const,
    payload,
  };

  const delivery = buildWebhookDelivery(event, secret, timestamp);
  assert.equal(delivery.body, payload);
  assert.equal(delivery.headers["X-Befiter-Signature"], signWebhookPayload(payload, secret, timestamp).header);
  assert.equal(delivery.headers["X-Befiter-Timestamp"], undefined);
});
