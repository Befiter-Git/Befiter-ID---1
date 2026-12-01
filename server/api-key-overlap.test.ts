import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { mock } from "node:test";
import bcrypt from "bcryptjs";
import { getTableConfig } from "drizzle-orm/pg-core";
import type { Request, Response } from "express";
import { apiKeys, type ApiKey } from "../shared/schema";
import { apiKeyAuth } from "./auth";
import { storage } from "./storage";

// No database queries or persisted fixtures: only the lookup boundary is replaced.
// Real bcrypt verification, middleware responses and caller attribution run below.
test("API-key overlap preserves the existing caller and supports a replacement", async (t) => {
  const records: ApiKey[] = [];
  async function fixture(appName: string) {
    let rawKey: string;
    do {
      rawKey = `befiter_${randomBytes(24).toString("base64url").slice(0, 24)}`;
    } while (records.some((record) => record.keyPrefix === rawKey.slice(0, 10)));
    const record: ApiKey = {
      id: `synthetic-key-${records.length + 1}`,
      appName,
      keyHash: await bcrypt.hash(rawKey, 10),
      keyPrefix: rawKey.slice(0, 10),
      isActive: true,
      createdAt: new Date(),
    };
    records.push(record);
    return { rawKey, record };
  }

  const original = await fixture("befiter_com");
  const originalHash = original.record.keyHash;
  const replacement = await fixture("befiter_com");
  const store = await fixture("befiter_store");
  const lookup = mock.method(storage, "getApiKeyByPrefix", async (prefix: string) =>
    records.find((record) => record.keyPrefix === prefix && record.isActive),
  );

  async function authenticate(rawKey?: string | string[]) {
    const req = { headers: { "x-api-key": rawKey } } as Request;
    let status = 200;
    let body: unknown;
    let nextCalls = 0;
    const res = {
      status(code: number) { status = code; return this; },
      json(value: unknown) { body = value; return this; },
    } as unknown as Response;
    await apiKeyAuth(req, res, () => { nextCalls += 1; });
    return { status, body, nextCalls, appName: req.appName };
  }

  try {
    await t.test("the original key still authenticates as befiter_com", async () => {
      const result = await authenticate(original.rawKey);
      assert.equal(result.status, 200);
      assert.equal(result.nextCalls, 1);
      assert.equal(result.appName, "befiter_com");
    });
    await t.test("a second active key authenticates as the same app", async () => {
      const result = await authenticate(replacement.rawKey);
      assert.equal(result.nextCalls, 1);
      assert.equal(result.appName, "befiter_com");
      assert.notEqual(original.record.id, replacement.record.id);
      assert.notEqual(original.record.keyPrefix, replacement.record.keyPrefix);
    });
    await t.test("adding a replacement preserves the original hash and active state", () => {
      assert.equal(original.record.keyHash, originalHash);
      assert.equal(original.record.isActive, true);
    });
    await t.test("Store authentication retains its distinct app name", async () => {
      const result = await authenticate(store.rawKey);
      assert.equal(result.nextCalls, 1);
      assert.equal(result.appName, "befiter_store");
    });
    await t.test("a correct prefix with an incorrect secret is rejected", async () => {
      const wrongKey = `${original.rawKey.slice(0, -1)}${original.rawKey.endsWith("a") ? "b" : "a"}`;
      const result = await authenticate(wrongKey);
      assert.equal(result.status, 401);
      assert.deepEqual(result.body, { error: "Unauthorized - Invalid API key" });
      assert.equal(result.nextCalls, 0);
      assert.equal(result.appName, undefined);
    });
    await t.test("an unknown prefix is rejected", async () => {
      const result = await authenticate("unknown-synthetic-key");
      assert.equal(result.status, 401);
      assert.equal(result.nextCalls, 0);
      assert.equal(result.appName, undefined);
    });
    await t.test("missing or malformed headers are rejected", async () => {
      for (const header of [undefined, ["synthetic-one", "synthetic-two"]]) {
        const result = await authenticate(header);
        assert.equal(result.status, 401);
        assert.deepEqual(result.body, { error: "Unauthorized - Missing API key" });
        assert.equal(result.nextCalls, 0);
      }
    });
    await t.test("disabling one key does not disable its active peer", async () => {
      replacement.record.isActive = false;
      const disabled = await authenticate(replacement.rawKey);
      const stillActive = await authenticate(original.rawKey);
      assert.equal(disabled.status, 401);
      assert.equal(disabled.nextCalls, 0);
      assert.equal(stillActive.nextCalls, 1);
      assert.equal(stillActive.appName, "befiter_com");
      replacement.record.isActive = true;
    });
    await t.test("schema permits repeated app names but requires unique key prefixes", () => {
      const config = getTableConfig(apiKeys);
      assert.equal(apiKeys.appName.isUnique, false);
      assert.equal(config.uniqueConstraints.some((constraint) =>
        constraint.columns.some((column) => column.name === "app_name"),
      ), false);
      assert.equal(config.indexes.some((index) =>
        index.config.unique && index.config.columns.some((column) =>
          "name" in column && column.name === "app_name",
        ),
      ), false);
      assert.equal(config.indexes.some((index) =>
        index.config.unique && index.config.columns.some((column) =>
          "name" in column && column.name === "key_prefix",
        ),
      ), true);
    });
  } finally {
    lookup.mock.restore();
  }
});
