import type { Express, Request, Response } from "express";
import { apiKeyAuth } from "./auth";
import { readRateLimiter, writeRateLimiter } from "./security";
import { scopeFitnessGoalsToApp } from "./storage";
import {
  authorizeCreateV2RequestSchema, consumeHandoffV2RequestSchema, createHandoffV2RequestSchema, changeVerifiedContactV2RequestSchema,
  IdentityV2Error, updateUnverifiedEmailV2RequestSchema,
} from "./identity-v2";
import { IdentityV2Storage } from "./identity-v2-storage";

export function registerIdentityV2Routes(app: Express, service = new IdentityV2Storage()) {
  const backendOnly = (req: Request, res: Response, next: () => void) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.get("origin") || req.get("referer")) {
      res.status(403).json({ error: "Application backend requests only", code: "SERVER_TO_SERVER_ONLY" });
      return;
    }
    next();
  };
  const failure = (res: Response, error: unknown) => {
    if (error instanceof IdentityV2Error) {
      res.status(error.status).json({ error: error.message, code: error.code });
    } else {
      // Do not log DB query parameters, contact data, or handoff tokens.
      console.error("Versioned identity operation failed");
      res.status(500).json({ error: "Identity operation failed", code: "INTERNAL_ERROR" });
    }
  };
  app.post("/api/v2/identity/resolve", apiKeyAuth, writeRateLimiter, backendOnly, async (req, res) => {
    const parsed = authorizeCreateV2RequestSchema.safeParse(req.body);
    if (!parsed.success) { res.status(422).json({ error: "Invalid authorization request", code: "VALIDATION_FAILED" }); return; }
    try {
      const result = await service.resolve(req.appName!, parsed.data);
      res.status(result.created ? 201 : 200).json({ ...result, identity: scopeFitnessGoalsToApp(result.identity, req.appName!) });
    } catch (error) { failure(res, error); }
  });
  app.post("/api/v2/identity/link-handoffs", apiKeyAuth, writeRateLimiter, backendOnly, async (req, res) => {
    const parsed = createHandoffV2RequestSchema.safeParse(req.body);
    if (!parsed.success) { res.status(422).json({ error: "Invalid handoff request", code: "VALIDATION_FAILED" }); return; }
    try { res.status(201).json(await service.createHandoff(req.appName!, parsed.data)); }
    catch (error) { failure(res, error); }
  });
  app.post("/api/v2/identity/link-handoffs/consume", apiKeyAuth, writeRateLimiter, backendOnly, async (req, res) => {
    const parsed = consumeHandoffV2RequestSchema.safeParse(req.body);
    if (!parsed.success) { res.status(422).json({ error: "Invalid handoff consumption", code: "VALIDATION_FAILED" }); return; }
    try {
      const result = await service.consumeHandoff(req.appName!, parsed.data.handoffToken, parsed.data.appUserId);
      res.json({ ...result, identity: scopeFitnessGoalsToApp(result.identity, req.appName!) });
    } catch (error) { failure(res, error); }
  });
  app.patch("/api/v2/identity/:id/unverified-email", apiKeyAuth, writeRateLimiter, backendOnly, async (req, res) => {
    const parsed = updateUnverifiedEmailV2RequestSchema.safeParse(req.body);
    if (!parsed.success) { res.status(422).json({ error: "Invalid email metadata request", code: "VALIDATION_FAILED" }); return; }
    try {
      const result = await service.updateUnverifiedEmail(req.appName!, req.params.id as string, parsed.data.appUserId, parsed.data.email);
      res.json({ ...result, identity: scopeFitnessGoalsToApp(result.identity, req.appName!) });
    } catch (error) { failure(res, error); }
  });
  app.post("/api/v2/identity/:id/contact-changes", apiKeyAuth, writeRateLimiter, backendOnly, async (req, res) => {
    const parsed = changeVerifiedContactV2RequestSchema.safeParse(req.body);
    if (!parsed.success) { res.status(422).json({ error: "Invalid contact change", code: "VALIDATION_FAILED" }); return; }
    try {
      const result = await service.changeVerifiedContact(req.appName!, req.params.id as string, parsed.data);
      res.json({ ...result, identity: scopeFitnessGoalsToApp(result.identity, req.appName!) });
    } catch (error) { failure(res, error); }
  });
  app.get("/api/v2/identity/by-public-id/:publicBefiterId", apiKeyAuth, readRateLimiter, backendOnly, async (req, res) => {
    try {
      const identity = await service.getByPublicId(req.appName!, req.params.publicBefiterId as string);
      res.json({ identity: scopeFitnessGoalsToApp(identity, req.appName!) });
    } catch (error) { failure(res, error); }
  });
}
