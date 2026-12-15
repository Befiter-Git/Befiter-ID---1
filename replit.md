# BeFiter ID Service

Centralised identity platform for the BeFiter ecosystem. Single source of truth for every BeFiter Member (service taker) across all BeFiter products.

## Architecture

- **Backend**: Node.js + TypeScript + Express.js (port 5000)
- **Database**: PostgreSQL (Replit built-in) via Drizzle ORM
- **Frontend**: React + Vite (admin dashboard only)
- **Styling**: Tailwind CSS + shadcn/ui (dark sidebar, indigo primary)
- **Auth**: API key auth for app-to-app + session-based admin auth

## Core Concept

- **BeFiter Members** (gym members, active users) → stored in this service
- **BeFiter Partners** (staff, owners, professionals) → NOT stored here, managed per-app

## Database Tables

| Table | Purpose |
|-------|---------|
| `befiter_ids` | Core identity records (29 columns) |
| `app_links` | Which apps are linked to each identity |
| `api_keys` | Auth keys for connected apps (with keyPrefix for fast lookup) |
| `identity_updates` | Audit log — one row per changed field |
| `stats` | Persistent counters (duplicate_prevention_count) |
| `contact_verifications` | App-scoped OTP attestations for exact current email/phone values |

## API Key Authentication

- Keys stored as bcrypt hash + 10-char plain prefix
- Validation: filter by unique prefix first → single bcrypt compare (O(1) not O(n))
- Multiple active keys may share an app name during rotation; revoke the previous key only after the replacement is verified
- Rate limit: 100 req/min per API key via express-rate-limit

## REST API Endpoints

All require `x-api-key` header:

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/identity/lookup` | Looks up email/phone, rejects conflicting matches, returns `matched_by`, `linked`, and caller-specific current-contact verification status; pass `appUserId` to auto-link on the spot |
| POST | `/api/identity/:id/contact-verifications` | Server-to-server OTP attestation for an exact current email or phone; can issue a short-lived, single-use reassociation proof |
| POST | `/api/identity/:id/reassociate-app-user` | Replaces an existing BeFiter.com Social user association after a bound OTP attestation |
| POST | `/api/identity/create` | Smart upsert by email: 201 if new, 200 if existing; updates phone if changed |
| PUT | `/api/identity/upsert` | Idempotent upsert: looks up by appUserId→email→phone→create; auto-links calling app on email/phone match; returns `matched_by` + identity; 201 on create, 200 on match |
| PUT | `/api/identity/:id` | Partial update (currentPhone/email immutable) + audit log |
| PATCH | `/api/identity/:id` | Partial patch with phone archiving + email uniqueness; 404 if not found, 409 if email taken |
| POST | `/api/identity/:id/link` | Link another app to existing identity |
| GET | `/api/identity/:id` | Fetch identity + all app links |

## Admin Dashboard Routes

All require session auth (ADMIN_USERNAME / ADMIN_PASSWORD env vars):

| Path | Page |
|------|------|
| `/admin/login` | Login page |
| `/admin/dashboard` | Stats: total IDs, this month, app breakdown chart, dup-prevention |
| `/admin/identities` | Search by name/phone/email, paginated table |
| `/admin/identity/:id` | Profile view (5 sections) + edit + audit history tab |
| `/admin/api-keys` | Generate keys, show raw key once, activate/deactivate |

## Environment Variables

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | PostgreSQL connection string |
| `ADMIN_USERNAME` | Admin login username (default: "admin") |
| `ADMIN_PASSWORD` | Admin login password (default: "admin123") |
| `SESSION_SECRET` | Session cookie secret |

## Phone Normalisation

All phones stored in E.164 format using libphonenumber-js, default region India (+91):
- `9876543210` → `+919876543210`
- `09876543210` → `+919876543210`
- `+919876543210` → `+919876543210`

## Phone Handling

- `current_phone` — the latest known phone number (unverified, can be recycled by operators)
- `previous_phones` — array of all prior phone numbers for this identity (append-only, read-only)
- Phone is NOT unique — two members can have the same phone (recycled SIM cards)
- On create: if email already exists and phone changed, old phone is archived to `previous_phones`
- All phone inputs (identity create/upsert/patch + lead create/patch) are normalised via `normalisePhone()` before persistence

## Backend Hardening v1.0 (Step 2)

- Helmet sets standard HTTP security headers on all responses.
- CORS is restricted via `ALLOWED_ORIGINS` env (comma-separated list); empty = allow all (dev).
- JSON body limit reduced from 10mb → 1mb (no embedded base64; only URLs).
- `/healthz` returns `{status:"ok",uptime}` for liveness checks.
- Rate limits split per route class (per minute, per API key, falls back to IP):
  - read endpoints (GET): 200/min — `readRateLimiter`
  - write endpoints (POST/PUT/PATCH): 60/min — `writeRateLimiter`
  - `/admin/login`: 10 per 15 min per IP — `adminLoginLimiter`
- Standardized error envelope: `{ error, code, details? }` via `apiError()` with stable `code`s
  (`VALIDATION_FAILED`, `UNAUTHORIZED`, `EMAIL_TAKEN`, `IDENTITY_NOT_FOUND`, `RATE_LIMIT_EXCEEDED`, ...).
- Request logger now redacts PII (`email`, `phone`, `fullName`, `dateOfBirth`, photos, medical fields,
  passwords, raw API keys) and only logs response bodies on errors (status >= 400). Lines truncated at 400 chars.
- Production config gate (`assertProductionConfig`): server refuses to start in `NODE_ENV=production`
  if `SESSION_SECRET` or `ADMIN_PASSWORD` are still defaults.
- Admin session cookie now sets `sameSite: lax` (CSRF defence).

## Outbound Webhooks v1.0 (Step 3)

Whenever an identity is created, updated, or linked to an app, this service publishes a webhook to two downstream apps (`befiter.com` and `befiter.store`) using a durable outbox pattern.

- **Outbox table**: `webhook_events` — one row per (event, destination). Status: `pending` → `success` | `dead`.
- **Events emitted**: `identity.created`, `identity.updated` (with `changed_fields` array), `identity.app_linked`.
- **Envelope**: `{ event_id, event_type, occurred_at, version: "1.0", source: "befiter.id", data }`.
- **Signing**: HMAC-SHA256 over `<unix_ts>.<json_body>`, sent as `X-Befiter-Signature: v1,t=<ts>,sig=<hex>`.
  Also sends `X-Befiter-Event-Id` (for idempotency on the receiver) and `X-Befiter-Event-Type`.
- **Channels & secrets**:
  - `com` channel uses `WEBHOOK_SECRET_ID_TO_COM` and `BEFITER_COM_WEBHOOK_URL`
  - `store` channel uses `BEFITER_ID_WEBHOOK_SECRET` and `BEFITER_STORE_WEBHOOK_URL`
  - If a channel's URL or secret is missing, events for it are recorded but skipped (`last_error: channel_not_configured`) and retried per the schedule.
- **Worker**: runs every 30 s, claims due events (`status=pending AND next_attempt_at <= now()`), POSTs with 15 s timeout.
- **Retry schedule**: 1 m → 5 m → 15 m → 1 h → 6 h, then `dead`. Retried automatically on 5xx, network errors, and any non-2xx.
- **Admin UI hooks**: `GET /admin/webhooks?status=&limit=` lists events; `POST /admin/webhooks/:id/retry` requeues.

### Required env vars for production

| Variable | Purpose |
|----------|---------|
| `BEFITER_COM_WEBHOOK_URL` | Endpoint on befiter.com that receives events from .id |
| `BEFITER_STORE_WEBHOOK_URL` | Endpoint on befiter.store that receives events from .id |
| `WEBHOOK_SECRET_ID_TO_COM` | Shared HMAC secret with com team |
| `BEFITER_ID_WEBHOOK_SECRET` | Shared HMAC secret with store team |

## Data Contract Guarantees (v1.0)

- All identity-returning endpoints respond with the full `BefiterIdWithLinks` shape (identity fields + `appLinks` array)
- `height` and `weight` are serialized as JSON numbers (not strings) via `serializeIdentity()` helper in `storage.ts`
- `dateOfBirth` uses its authorized date-of-birth endpoint; `anniversary` remains validated as `YYYY-MM-DD` on patch
- `languagePreference` accepted on patch/upsert (BCP 47 code, defaults to `"en"`)
- `fitnessGoals` validated against `VALID_FITNESS_GOALS` enum: Weight Loss, Muscle Gain, Flexibility, Endurance, General Fitness, Rehabilitation, Sports Performance, Stress Relief
- `updatedAt` refreshed on every successful patch/update via storage layer

## Key Business Rules

1. **Contact text is not proof of verification** — only a caller-specific OTP attestation marks its exact current email or phone as verified
2. **Lookup returns `contact_verification`** — separate email/phone status with verifier app and timestamp; `verified: false` means no active attestation for that exact current contact
3. **Lookup rejects conflicting contacts** — if the supplied email and phone resolve to different identities, or the phone is ambiguous, it returns `409 CONTACT_MATCH_CONFLICT` without linking
4. **Create is a smart upsert by email**:
   - Same email + same phone → 200, no changes
   - Same email + different phone → 200, archives old phone to `previous_phones`
   - Different email + any phone → 201, new identity (phone uniqueness not enforced)
5. **currentPhone + email immutable** via API PUT — phone only changes via create/upsert flow
6. **identityTag always "member"** — never changes
7. **app_name is free text** — no hardcoded list, open for future products
8. **Every field change logged** — one row per changed field in identity_updates
9. **Duplicate prevention counter** — persisted in DB stats table

## OTP Contact Attestations

After an app's backend completes its own OTP flow, it may call:

```http
POST /api/identity/:befiterId/contact-verifications
x-api-key: <server-side app key>
Content-Type: application/json

{
  "contactType": "email",
  "contactValue": "person@example.com",
  "context": { "method": "email_otp" }
}
```

Use `phone` with `phone_otp` for phone verification. For BeFiter.com DOB changes, use `whatsapp_otp` for WhatsApp phone verification. Email is trimmed/lowercased and phone is normalized before the service checks it against the identity's current contact. A mismatch returns `409 CONTACT_MISMATCH`; browser-origin requests are rejected. The app identity is taken from the API key, never from the request body.

Lookup returns `contact_verification.email` and `.phone`, each with `verified`, `verified_by_app`, and `verified_at`. Status is scoped to the calling app. Existing identities start unverified, and changing a contact invalidates its previous attestations. The API key must remain on the app backend; matching contact text or linking an app does not create verification status.

### Date-of-birth updates

Use the authenticated server-to-server endpoint `POST /api/identity/:befiterId/date-of-birth` with `appUserId`, a valid past-or-today `dateOfBirth` (`YYYY-MM-DD`), and `expectedDateOfBirth` (the value last read, or `null` when missing). The ID must already have exactly one app link whose `appUserId` matches. A stale expected value returns `409 DOB_CONFLICT`; blank values are rejected and cannot clear DOB.

- BeFiter.com may set a missing DOB after its backend has authenticated the user. Changing an existing DOB requires a fresh `date_of_birth_change` contact-verification attestation, bound to the same identity and Social user ID, using email OTP or WhatsApp OTP. The proof expires after 10 minutes and is single-use.
- BeFiter.Store must send a server-side `storeAuthorization` context. CRM Super Admin context uses `actorRole: "crm_super_admin"` and an authorization reference. Brand Super Admin context uses `actorRole: "brand_super_admin"`, its brand ID, and an OTP reference. Store remains responsible for enforcing its admin permissions, OTP, and brand scope before calling this endpoint; the ID service trusts the authenticated Store backend.
- Initial identity creation (`POST /api/identity/create` and `PUT /api/identity/upsert` when no existing identity matches) may include a valid `dateOfBirth` from `befiter_com` or `befiter_store`. Existing DOB changes through generic APIs (`create`, `upsert`, `PUT`, `PATCH`) and the admin profile editor are blocked (`409 DOB_UPDATE_REQUIRES_AUTHORIZED_ENDPOINT`) so they cannot bypass this policy; blank/null DOB values on generic updates are ignored and never clear an existing DOB.
- Successful changes write the prior and new DOB plus an adjacent authorization-context audit entry, then enqueue a signed `identity.updated` webhook. The event includes `data.befiter_id`, `data.dateOfBirth`, and the canonical `data.identity.dateOfBirth`.

For a Social change, first call the existing contact-verification endpoint after Social verifies the member's current email or WhatsApp OTP, setting `context.purpose` to `date_of_birth_change`, `context.subjectAppUserId` to the linked Social ID, and a unique reference of at least 32 characters. Then pass the returned attestation reference to the DOB endpoint. For first-time Social entry, no OTP attestation is required.

Social OTP attestation request:

```json
{
  "contactType": "email",
  "contactValue": "member@example.test",
  "context": {
    "method": "email_otp",
    "reference": "a-unique-reference-with-at-least-32-characters",
    "purpose": "date_of_birth_change",
    "subjectAppUserId": "social-user-123"
  }
}
```

Then send `appUserId`, `dateOfBirth`, `expectedDateOfBirth`, and the returned `date_of_birth_attestation.reference` to the DOB endpoint. Store sends those first three fields plus `storeAuthorization`, for example `{ "actorRole": "brand_super_admin", "authorizationReference": "store-audit-ref", "brandId": "brand-123", "otpReference": "store-otp-ref" }`; CRM uses `actorRole: "crm_super_admin"` and `authorizationReference` without brand/OTP fields.

### BeFiter.com returning-user reassociation

This API is implemented in development. A production release is still required before production callers can use it.

After BeFiter.com completes OTP for the identity's current contact, it must submit a purpose- and subject-bound attestation:

```json
{
  "contactType": "email",
  "contactValue": "person@example.test",
  "context": {
    "method": "email_otp",
    "reference": "5f47e3ba-7c1b-45a6-bc5a-bcf5a7d83289",
    "purpose": "app_user_reassociation",
    "subjectAppUserId": "social-new-123"
  }
}
```

The reference must be unique and at least 32 characters. The attestation is valid for 10 minutes and can be consumed once. Reassociation requires the authenticated API key to resolve to `befiter_com`, the expected old Social ID to match the existing BeFiter.com link, and the new Social ID not to be linked to another identity.

```http
POST /api/identity/<befiterId>/reassociate-app-user
x-api-key: <BeFiter.com server-side key>
Idempotency-Key: <unique request key>
Content-Type: application/json
```

```json
{
  "expectedAppUserId": "social-old-123",
  "newAppUserId": "social-new-123",
  "attestationReference": "5f47e3ba-7c1b-45a6-bc5a-bcf5a7d83289"
}
```

Success returns `reassociated`, the updated `identity.appLinks` array, and `reassociation.previousAppUserId`, `reassociation.newAppUserId`, timestamps, and audit ID. Repeating the same request with the same idempotency key returns the prior result. Only the existing `befiter_com` app-user ID is changed; the central identity and all `befiter_store` links are preserved.

## Leads & Dashboard (Step 4)

- **Leads list** (`/admin/leads`): search by name/phone/email + status filter dropdown (all/cold/warm/hot/converted/lost), paginated, rows clickable to detail.
- **Lead detail** (`/admin/lead/:id`): full lead view — contact, origin, interest & pricing, timeline.
- **Dashboard**: extended with Lead stats section (Total, This Month, Hot, Follow-ups Due) and Outbound Webhooks section (Pending, Dead, Delivered last 24h).
- **Endpoints**: `GET /admin/leads?q=&status=&page=&limit=`, `GET /admin/lead/:id`, `GET /admin/stats` (now also returns `leads` and `webhooks` blocks).
- **Follow-ups Due** counts open (non-converted, non-lost) leads whose `follow_up_date` (text `YYYY-MM-DD`) is on or before today; non-ISO and empty values are excluded via regex guard before date cast.

## Tolerant Intake & Per-app Metadata (Step 6)

Goal: stop CRM/Social integrations from failing on field-shape mismatches (open-ended fitness goals, malformed emails) without losing the offending data.

### Field grouping

Identity fields are now treated in three groups when received from connected apps:

- **A. Core (strict)** — `fullName`, `currentPhone`, `email`. Validated, normalised, persisted on the identity row.
- **B. Shared (lenient, last-writer-wins)** — known top-level columns (city, occupation, height, etc.). Validated leniently and stored on the identity row; last sender wins.
- **C. Per-app bucket** — `fitnessGoals` and any unknown extra keys. Routed into `app_links.metadata` (jsonb) for the calling app, so each app keeps its own view without colliding with peer apps.

### Lenient email handling

If `email` is missing or malformed at create-time, the service now:
1. Stores the raw bad value in `befiter_ids.rejected_email_at_intake` (255 char cap),
2. Synthesises a unique placeholder `quarantine.<phone-digits>.<random-hex>@befiter.invalid` and uses it as the unique key (random suffix prevents two different people sharing a recycled phone from being merged into one identity),
3. Returns the identity normally with `warnings: ["email_quarantined"]` (or `"email_missing"`),
4. Surfaces the row in the admin **Intake Issues** queue (`/admin/intake-issues`) for an operator to fix.

`PATCH /api/identity/:id` will silently drop a malformed email rather than overwriting a good one.
`PUT /api/identity/upsert` follows the same rules — never PATCHes with a bad email; only quarantines on initial create.

### Top-level `fitnessGoals` is now a union

`fitnessGoals` on the serialised identity is computed as the deduped union of every linked app's `metadata.fitnessGoals` (with the legacy `fitness_goals` column used as a fallback only when no metadata is set). The enum constraint has been removed — any string is accepted.

### Schema changes

- `befiter_ids.rejected_email_at_intake text` (nullable)
- `app_links.metadata jsonb default '{}'::jsonb`

### New admin endpoints

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/admin/intake-issues?page=&limit=` | Paginated list of identities with `rejected_email_at_intake IS NOT NULL` |
| POST | `/admin/intake-issues/:id/fix-email` | Body `{ email }` — replace placeholder, clear rejected value, write `admin_audit_log` rows |

### Integration recipe (for CRM / Social / future apps)

When calling `POST /api/identity/create` or `PUT /api/identity/upsert`:
- Always send `appUserId`, `fullName`, `currentPhone` (or `phone`).
- Send `email` if you have one — bad values are tolerated and quarantined.
- Send anything else inside a `metadata` object, e.g. `{ "metadata": { "fitnessGoals": ["Crossfit"], "leadSource": "instagram" } }`. Top-level `fitnessGoals` arrays are also accepted and routed to the same bucket.
- Unknown top-level keys are silently routed to your app's metadata bucket — no rejections.

## Metrics (Step 5)

- **Page**: `/admin/metrics` — trends + conversion + delivery health.
- **Endpoint**: `GET /admin/metrics` returns:
  - `identitiesPerDay` / `leadsPerDay` — 30-day series, gap-filled via `generate_series`
  - `webhooksPerDay` — 14-day stacked series (success vs dead)
  - `leadStatusBreakdown` — counts per status for pie chart
  - `leadConversionRate` — converted ÷ (converted + lost) × 100, one decimal
  - `webhookSuccessRate` — success ÷ (success + dead) × 100, one decimal (defaults 100% when no events)
- **Charts**: recharts (LineChart, BarChart stacked, PieChart). All read CSS vars for theme parity.
- **Date casting**: `created_at::date` and `delivered_at::date` so series rows match local-server day buckets.

## File Structure

```
server/
  index.ts          — Express app entry
  db.ts             — DB connection
  routes.ts         — All routes (API + admin)
  storage.ts        — Database access layer
  auth.ts           — API key auth middleware
  admin-auth.ts     — Admin session middleware
  rate-limit.ts     — Rate limiter (per API key)
  phone-utils.ts    — normalisePhone() utility
shared/
  schema.ts         — Drizzle schema for all 5 tables
client/src/
  App.tsx           — Router
  pages/
    admin-login.tsx
    dashboard.tsx
    identities.tsx
    identity-profile.tsx
    api-keys.tsx
  components/
    layout/admin-layout.tsx, admin-nav.tsx
    stats/stat-card.tsx, app-breakdown-chart.tsx
    identity/audit-log-table.tsx
  hooks/use-admin-auth.ts
  lib/api.ts
```
