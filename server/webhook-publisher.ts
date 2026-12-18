import { createHmac } from "crypto";
import { storage } from "./storage";
import { registerWebhookWorkerWakeHandler } from "./webhook-worker-signal";
import type { WebhookDestination, WebhookEvent } from "@shared/schema";

const RETRY_SCHEDULE_MS = [
  60 * 1000,
  5 * 60 * 1000,
  15 * 60 * 1000,
  60 * 60 * 1000,
  6 * 60 * 60 * 1000,
];
const CONFIG_RECHECK_MS = 30 * 60 * 1000;
const MAX_TRANSIENT_RETRY_MS = 24 * 60 * 60 * 1000;
const WEBHOOK_BATCH_SIZE = 20;
const DATABASE_ERROR_RETRY_MS = 6 * 60 * 1000;

export function getWebhookRetryDelayMs(attemptIndex: number): number | undefined {
  if (!Number.isInteger(attemptIndex) || attemptIndex < 0) return undefined;
  return RETRY_SCHEDULE_MS[attemptIndex] ?? MAX_TRANSIENT_RETRY_MS;
}

export function getWebhookConfigRetryDelayMs(): number {
  return CONFIG_RECHECK_MS;
}

export function isRetryableWebhookStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 408 || status === 429 || status >= 500;
}

interface ChannelConfig {
  url: string | undefined;
  secret: string | undefined;
}

function channelConfig(destination: WebhookDestination): ChannelConfig {
  if (destination === "com") {
    return {
      url: process.env.BEFITER_COM_WEBHOOK_URL,
      secret: process.env.WEBHOOK_SECRET_ID_TO_COM,
    };
  }
  return {
    url: process.env.BEFITER_STORE_WEBHOOK_URL,
    secret: process.env.BEFITER_ID_WEBHOOK_SECRET,
  };
}

export function isChannelConfigured(destination: WebhookDestination): boolean {
  const cfg = channelConfig(destination);
  return Boolean(cfg.url && cfg.secret);
}

export function signWebhookPayload(body: string, secret: string, ts = Math.floor(Date.now() / 1000).toString()): { ts: string; sig: string; header: string } {
  const sig = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
  return { ts, sig, header: `v1,t=${ts},sig=${sig}` };
}

export function buildWebhookDelivery(
  event: Pick<WebhookEvent, "eventId" | "eventType" | "destination" | "payload">,
  secret: string,
  ts = Math.floor(Date.now() / 1000).toString(),
): { body: string; headers: Record<string, string> } {
  if (event.destination === "store") {
    const source = JSON.parse(event.payload) as Record<string, unknown>;
    const data = source.data && typeof source.data === "object" && !Array.isArray(source.data)
      ? source.data as Record<string, unknown>
      : {};
    const identity = data.identity && typeof data.identity === "object" && !Array.isArray(data.identity)
      ? data.identity as Record<string, unknown>
      : {};
    const eventId = typeof source.event_id === "string" ? source.event_id : event.eventId;
    const eventType = typeof source.event_type === "string" ? source.event_type : event.eventType;
    const sourceBefiterId = data.befiter_id ?? data.befiterId ?? identity.id;
    const storeData = { ...data };

    if (eventType === "identity.updated") {
      const changedFieldNames = Array.isArray(data.changed_fields)
        ? data.changed_fields.filter((field): field is string => typeof field === "string")
        : [];
      storeData.changedFields = Object.fromEntries(
        changedFieldNames.map((field) => [field, { old: null, new: identity[field] }]),
      );
    }

    const payload = {
      eventId,
      eventType,
      occurredAt: typeof source.occurred_at === "string" ? source.occurred_at : new Date().toISOString(),
      version: 1,
      source: "befiter-id",
      befiterId: typeof sourceBefiterId === "string" ? sourceBefiterId : null,
      data: storeData,
    };
    const body = JSON.stringify(payload);
    const signature = createHmac("sha256", secret).update(body).digest("hex");

    return {
      body,
      headers: {
        "Content-Type": "application/json",
        "X-Befiter-Timestamp": ts,
        "X-Befiter-Signature": `sha256=${signature}`,
        "X-Befiter-Event-Id": eventId,
        "X-Befiter-Event-Type": eventType,
        "X-Befiter-Source": "befiter-id",
      },
    };
  }

  if (event.destination === "com") {
    const source = JSON.parse(event.payload) as Record<string, unknown>;
    const data = source.data && typeof source.data === "object" && !Array.isArray(source.data)
      ? source.data as Record<string, unknown>
      : {};
    const embeddedIdentity = data.identity && typeof data.identity === "object" && !Array.isArray(data.identity)
      ? data.identity as Record<string, unknown>
      : {};
    const sourceBefiterId = data.befiter_id ?? data.befiterId ?? embeddedIdentity.id;
    const payload = {
      eventId: typeof source.event_id === "string" ? source.event_id : event.eventId,
      eventType: typeof source.event_type === "string" ? source.event_type : event.eventType,
      occurredAt: typeof source.occurred_at === "string" ? source.occurred_at : new Date().toISOString(),
      version: source.version ?? "1.0",
      source: "befiter-id",
      ...(typeof sourceBefiterId === "string" ? { befiterId: sourceBefiterId } : {}),
      data,
    };
    const body = JSON.stringify(payload);
    const signature = createHmac("sha256", secret).update(body).digest("hex");
    return {
      body,
      headers: {
        "Content-Type": "application/json",
        "X-Befiter-Timestamp": ts,
        "X-Befiter-Signature": `sha256=${signature}`,
        "X-Befiter-Event-Id": payload.eventId,
        "X-Befiter-Event-Type": payload.eventType,
        "X-Befiter-Source": "befiter-id",
      },
    };
  }

  const signature = signWebhookPayload(event.payload, secret, ts);
  return {
    body: event.payload,
    headers: {
      "Content-Type": "application/json",
      "X-Befiter-Signature": signature.header,
      "X-Befiter-Event-Id": event.eventId,
      "X-Befiter-Event-Type": event.eventType,
    },
  };
}

async function deliverOne(event: WebhookEvent): Promise<void> {
  const destination = event.destination as WebhookDestination;
  const cfg = channelConfig(destination);

  if (!cfg.url || !cfg.secret) {
    await storage.deferWebhookEvent(
      event.id,
      "channel_not_configured",
      new Date(Date.now() + getWebhookConfigRetryDelayMs()),
    );
    return;
  }

  const delivery = buildWebhookDelivery(event, cfg.secret);

  let response: Response;
  try {
    response = await fetch(cfg.url, {
      method: "POST",
      headers: delivery.headers,
      body: delivery.body,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await scheduleRetry(event, `network_error: ${msg}`);
    return;
  }

  if (response.ok) {
    await storage.markWebhookDelivered(event.id);
    return;
  }

  const bodyText = await response.text().catch(() => "");
  const errorMessage = `http_${response.status}: ${bodyText.slice(0, 200)}`;
  if (isRetryableWebhookStatus(response.status)) {
    await scheduleRetry(event, errorMessage);
  } else {
    await storage.markWebhookDead(event.id, errorMessage);
  }
}

async function scheduleRetry(event: WebhookEvent, errorMsg: string): Promise<void> {
  const nextAttemptIndex = event.attempts;
  const delayMs = getWebhookRetryDelayMs(nextAttemptIndex)!;
  const nextAt = new Date(Date.now() + delayMs);
  await storage.markWebhookFailed(event.id, errorMsg, nextAt);
}

let workerStarted = false;
let workerTimer: NodeJS.Timeout | null = null;
let isRunning = false;
let rerunRequested = false;

function scheduleWorker(delayMs: number): void {
  if (!workerStarted) return;
  if (workerTimer) clearTimeout(workerTimer);
  workerTimer = setTimeout(() => {
    workerTimer = null;
    void tick();
  }, Math.max(0, delayMs));
}

function wakeWorker(): void {
  if (!workerStarted) return;
  if (isRunning) {
    rerunRequested = true;
    return;
  }
  scheduleWorker(0);
}

async function tick(): Promise<void> {
  if (isRunning) {
    rerunRequested = true;
    return;
  }
  isRunning = true;
  rerunRequested = false;
  let nextDelayMs: number | null = null;
  try {
    const due = await storage.claimPendingWebhookEvents(WEBHOOK_BATCH_SIZE);
    for (const event of due) {
      try {
        await deliverOne(event);
      } catch (err) {
        console.error("[webhook-worker] unexpected error delivering event", event.id, err);
        await scheduleRetry(event, `worker_error: ${err instanceof Error ? err.message : String(err)}`)
          .catch(e => console.error("[webhook-worker] scheduleRetry failed", e));
      }
    }
    if (due.length === WEBHOOK_BATCH_SIZE) {
      nextDelayMs = 0;
    } else {
      const nextAttemptAt = await storage.getNextPendingWebhookAt();
      if (nextAttemptAt) {
        nextDelayMs = Math.max(0, nextAttemptAt.getTime() - Date.now());
      }
    }
  } catch (err) {
    console.error("[webhook-worker] tick failed", err);
    nextDelayMs = DATABASE_ERROR_RETRY_MS;
  } finally {
    isRunning = false;
    if (rerunRequested) {
      scheduleWorker(0);
    } else if (nextDelayMs !== null) {
      scheduleWorker(nextDelayMs);
    }
  }
}

export function startWebhookWorker(): void {
  if (workerStarted) return;
  workerStarted = true;
  registerWebhookWorkerWakeHandler(wakeWorker);
  // Recover due events after a deployment restart, then only wake again when
  // a new event arrives or the next retry becomes due.
  scheduleWorker(0);
}

export async function retryWebhookNow(eventId: string): Promise<void> {
  await storage.requeueWebhookEvent(eventId);
}
