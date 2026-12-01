# API-key overlap release preparation

## Status and boundaries

Prepared in the development workspace only. Publishing is not authorized.
Do not generate or revoke production credentials, copy development records, or
change member identities or application links as part of this preparation.

The user selected the path that keeps returning-user reassociation on
2026-12-01. Therefore this is no longer a key-only release plan: the selected
path preserves and publishes the existing development contact-verification
and reassociation feature schema after the exact production link duplicates
are resolved. This choice is not authorization to execute a production write
or publish.

Development already implements multiple keys per app. Production still has
`api_keys_app_name_unique`, which prevents a second `befiter_com` key.
The production read-only inventory found two total keys and one active
`befiter_com` key. No key values or hashes were retrieved for this review.

## Existing implementation and scope

- `shared/schema.ts`: app names are not unique; key prefixes are unique through
  `api_keys_key_prefix_uq`.
- `server/storage.ts`: key creation inserts a new row, without updating peers;
  validation selects an active key by prefix. Admin listing excludes hashes.
- `server/auth.ts`: validates the selected bcrypt hash and derives `req.appName`
  from that record. No caller-supplied app name is trusted.
- `server/routes.ts`: the session-authenticated generation endpoint returns
  the new raw key only in the creation response. The stored value is a hash.
- `client/src/pages/api-keys.tsx`: allows the same exact app name again and has
  a Copy button in the one-time generation dialog.
- `server/api-key-overlap.test.ts`: regression coverage for overlap, rejection
  cases, app attribution, peer independence and schema declarations.

The overlap database changes required at eventual approved publishing are:

1. Remove the unique constraint on `api_keys.app_name`.
2. Add the unique index `api_keys_key_prefix_uq` on `key_prefix`.

These changes do not require updating or deleting any existing key row, hash,
status, identity or app link. Existing prefixes must be checked for collisions
before publishing; report counts only.

## Publishing blocker: unrelated pending changes

The read-only publishing schema preview on 2026-12-01 returned 13 statements.
Besides the two key-rotation changes, the current development snapshot would:

- Add `contact_verifications`, its identity foreign key and a unique index.
- Add `contact_verification_challenges`, its identity foreign key and a unique
  reference index.
- Add `app_link_reassociations` and two unique indexes.
- Add `app_links_app_user_uq` and `app_links_identity_app_uq`.

The preview reported no dropped data-bearing tables/columns or truncation, but
did flag potential backward incompatibility. These are NOT an API-key-only
release. New app-link indexes also require duplicate preflight checks.
Do not approve the current full publish as a targeted key-only release.

Read-only production preflight found **zero duplicate key-prefix groups**, but
**three duplicate `(app_name, app_user_id)` groups** and **three duplicate
`(befiter_id, app_name)` groups**. Therefore the unrelated pending unique app-link
indexes cannot be safely applied to current data. No duplicate rows were printed,
changed or removed. Isolate the key-only release rather than modifying identities
to make this publish pass.

The current workspace also includes unreleased contact-verification and
reassociation handlers. A schema-only review is not a full production source
comparison. The exact production source revision has not been established.

The database classification helper returned `DATABASE_URL: not-connected`,
despite working managed development/production query and schema-preview tools.
Confirm the published database binding before approving publishing; do not
infer a connection string or change its configuration from this discrepancy.

Managed production schema changes must go through the reviewed Publish flow.
Do not add a custom production migration, startup DDL, or build-time schema push.
The project owner must choose either an isolated release snapshot or separately
approve the broader pending feature release after its own review.

## Verification scope

Run:

```text
npm run test:api-keys
npm run test:reassociation
npm run check
npm run build
```

The overlap tests use generated, in-memory synthetic keys and the real
authentication middleware and bcrypt comparisons. They substitute the key
lookup boundary and do not exercise live SQL or the admin browser dialog.
No persisted test records are created. Read-only development index inspection
separately confirms the overlap schema exists.

These tests demonstrate an existing-style key and a second key can authenticate
as the same application; they cannot validate the lost original production
credential. Live production verification remains a post-approval cutover step.

### Results on 2026-12-01

- `npm run test:api-keys`: passed (9 cases plus parent test).
- `npm run test:reassociation`: passed (11 tests including nested cases).
- `npm run build`: passed, with existing asset-size/tooling warnings.
- `npm run check`: failed with 21 errors in unchanged source:
  18 Express route-parameter type errors in `server/routes.ts`, two audit-array
  inference errors in `server/storage.ts`, and a schema pick error in
  `shared/schema.ts`. These were not widened into unrelated code changes.

Release verdict: **not ready to publish**. Key-overlap logic passed the bounded
regression checks, but release isolation and the existing type-check failures
remain unresolved.

## Selected path: preserve reassociation

1. Have an authorized production database operator review the guarded,
   rollback-by-default `docs/social-link-cleanup.sql`. It removes only the
   three empty duplicate `befiter_com` link rows and aborts if the expected
   rows, metadata, counts, dependencies or preservation checks differ. The
   script rehearsal used synthetic PostgreSQL fixtures only; it has not run
   against production.
2. Verify that the authorized operator's result shows three removed rows,
   zero duplicate `(app_name, app_user_id)` groups, zero duplicate
   `(befiter_id, app_name)` groups, and unchanged identity and Store-link
   counts. Do not adjust or delete any other rows to make validation pass.
3. Recompute the Publish diff and inspect all statements. It will include the
   contact-verification and reassociation tables plus link constraints and
   API-key overlap changes. Confirm the live deployment/source and production
   database binding before publish; production schema is still unchanged.
4. Run project checks and build. The known `npm run check` errors remain and
   must be explicitly resolved or reviewed before any release decision; this
   report does not waive them.
5. Only after separate user approval, publish through Replit's Publish flow.
   Afterward, generate a second production `befiter_com` key from the
   published admin page, save it directly to Social's secret, republish Social,
   and verify. Keep the original key active until confirmed, then review
   revocation separately.

This selected path preserves reassociation instead of removing its development
tables/data or disabling its endpoints. It has not performed production
cleanup, key generation, or publishing.

## Safe copying

Copying a newly generated key is supported while its one-time dialog remains
open. Closing it clears the displayed key. No raw key should enter application
logs, browser storage, source control or chat.

Copying a full key after closing the dialog is not possible with hash-only
storage, including for existing production keys. On 2026-12-01 the user approved
keeping one-time copying, not recoverable key storage. Save the credential in
the caller's secret store or a password manager. This decision does not authorize
publishing, production key generation or revocation.

## Eventual cutover, only after release approval

1. Verify the chosen release diff and production database binding; ensure no
   key-prefix collisions. Review the exact Publish schema plan.
2. Publish the approved release without overwriting production data.
3. Confirm the original key record is still active and unchanged. Verify an
   existing caller if one still holds the old credential.
4. In the authenticated **published production** admin page, generate a second
   key with exact app name `befiter_com`. Leave the original active.
5. Copy directly from the one-time dialog to Social's production
   `BEFITER_ID_API_KEY`. Do not change the already-correct production URL.
6. Republish Social. Call `GET /api/identity/lookup` with its runtime key but no
   contact parameters. A JSON 400 requesting email/phone proves authentication
   passed. Verify application attribution separately through trusted key
   metadata; any active app's key can pass this route's authentication.
7. Verify the approved signup flow and logs, without creating duplicate members.
8. Review old-key revocation separately; never revoke it automatically.

## Rollback considerations

Before any production change, aborting preparation leaves production untouched.
After enabling overlap but before adding a second key, an older application
build can be considered only after reviewing backward compatibility.
Once multiple keys exist for one app, restoring the old app-name uniqueness
constraint will fail. Do not delete keys to force that rollback.
Prefer keeping the expanded schema and reverting only reviewed application
code when appropriate. During a credential cutover, retain the previous caller
configuration securely; it only provides a fallback if that old key actually
authenticates. Social's presently rejected credential is not a working fallback.
