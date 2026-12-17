# Production Public BeFiter ID Reconciliation

## Read-only snapshot

Current snapshot checked on 2026-12-17 using aggregate SELECT queries only. No identity values, contact values, or API key values were selected.

| Check | Result |
|---|---:|
| Central identity records | 766 |
| Identities without an application link | 0 |
| Identities with one application link | 389 |
| Identities with multiple application links | 377 |
| Total application links | 1,201 |
| `befiter_store` links | 727 |
| `befiter_com` links | 401 |
| Legacy `(01/12/26) befiter.com` links | 73 |
| Orphaned application links | 0 |
| Contact-verification records | 0 |
| Active API keys mapped to `befiter_store` | 1 |
| Active API keys mapped to `befiter_com` | 1 |
| Active API keys mapped to the legacy Social name | 1 |
| Identities with both Social app names | 60 |
| Identities linked only to the legacy Social name | 13 |
| Identities linked to Store and at least one Social app name | 375 |

The user confirmed that all 766 current central identity records are genuine and eligible for Public BeFiter ID assignment. The current counts supersede the earlier 1,199-link / 71-legacy-link snapshot. All 766 central IDs match standard UUID syntax. The legacy Social links remain unchanged; 60 identities have both Social app names and 13 have only the legacy name.

Production does not currently contain `public_befiter_ids`, `identity_creation_authorizations`, `identity_link_handoffs`, or `admin_audit_log`. The current Publish schema diff would add all four tables, not only `public_befiter_ids`; it reports no table removals or destructive changes. No schema change or publish was performed. A Public-ID-only production schema operation is not yet available through the current managed Publish diff.

## Production schema blocker and tested one-table DDL

**Blocker:** Replit-managed production schema changes are applied through Publish. The documented flow compares development and production schemas and applies the generated diff; it does not document selecting an individual table from that diff. The current diff contains `public_befiter_ids` plus `identity_creation_authorizations`, `identity_link_handoffs`, and `admin_audit_log`. Publishing that diff would exceed the approved scope. Direct production SQL and custom production migration workarounds are not approved and must not be used. See [How Publish updates your production database](https://docs.replit.com/features/data-and-storage/publish-database-changes).

The following is the exact `public_befiter_ids` portion of the current generated diff. It was tested in development only, in a temporary schema inside a transaction that was rolled back; it is documentation, not an instruction to execute it directly in production.

```sql
CREATE TABLE "public_befiter_ids" (
  "public_befiter_id" varchar(12) PRIMARY KEY,
  "befiter_id" varchar(50) NOT NULL,
  "assigned_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "public_befiter_ids_format_ck"
    CHECK (((public_befiter_id)::text ~ '^BF-M-[A-Z0-9]{7}$'::text))
);

CREATE UNIQUE INDEX "public_befiter_ids_identity_uq"
  ON "public_befiter_ids" ("befiter_id");

ALTER TABLE "public_befiter_ids"
  ADD CONSTRAINT "public_befiter_ids_befiter_id_fkey"
  FOREIGN KEY ("befiter_id") REFERENCES "befiter_ids"("id");
```

The development test confirmed that valid mappings are accepted and the Public ID primary key, unique identity index, format check, and identity foreign key reject invalid or duplicate mappings. The test transaction rolled back; no test schema remained. The development identity, app-link, and Public ID mapping counts remained 10, 10, and 0. Production remains unchanged. Task #41 assignment preparation is complete; production schema work and Public ID assignment remain pending a supported table-only migration path and separate approval.

## Classification and limits

- **Eligible existing identities:** The 766 records in `befiter_ids`, per the user's explicit confirmation. Every record currently has at least one app link; there are no orphaned app links in this snapshot.
- **Linked applications:** 727 Store links, 401 current Social-name links, and 73 legacy Social-name links. These are link counts, not unique-person totals; 377 identities have more than one link.
- **Unverified contacts:** The central service has no contact-verification rows. This proves no existing Store/Social OTP has been attested into BeFiter.ID, but does not show whether the applications independently retain OTP evidence.
- **Bulk-upload, lead, pending-approval, and removed Store records:** Not classified here. Store source and database access were unavailable, and those records are not part of the 766 confirmed central identities.
- **Legacy Social-name overlap:** 60 identities have both Social app names; 13 have only the legacy Social name. Do not rename or remove any links or key based on these counts.

## Safe assignment plan

1. Re-run the read-only preflight immediately before any separately approved operation. Stop if the 766 identity count, UUID syntax, 1,201 link total, per-app link counts, or link distribution differs from the confirmed baseline.
2. The assignment runner selects only rows from `befiter_ids`; it never reads leads or Store bulk-upload tables. It checks the exact baseline and required mapping constraints before writing.
3. Assignment occurs in one transaction after taking share locks on `befiter_ids` and `app_links` and a share-row-exclusive lock on `public_befiter_ids`. This freezes the approved cohort and link totals during the operation.
4. For each central UUID, preserve an existing mapping or reserve a cryptographically generated `BF-M-XXXXXXX` candidate. The public ID primary key and unique identity index enforce global uniqueness and one-to-one mapping. Candidate collisions retry; concurrent assignment of the same UUID is detected by re-reading its mapping.
5. The transaction inserts mappings only. It does not update or delete `befiter_ids` or `app_links`. A rerun after a committed transaction is idempotent; an interrupted uncommitted transaction rolls back as a unit.
6. Verify 766 mappings, 766 distinct UUIDs, 766 distinct Public IDs, valid format for each mapping, and unchanged identity and app-link baselines.
7. Treat a committed Public ID as permanently issued. Recovery is forward-only: never delete a mapping or reuse its Public ID.

## Development rehearsal

`npm run rehearsal:public-id-backfill` uses synthetic records only. It recreates the current aggregate profile (766 identities, 1,201 links, 727 Store, 401 canonical Social, 73 legacy Social, 377 multi-link identities, 60 identities with both Social names, 13 legacy-only, and 375 Store+Social), injects one synthetic collision, assigns once, then reruns to prove idempotency. The script does not import the database module or read `DATABASE_URL`. The database-backed assignment core also has a development test that creates synthetic rows inside a rollback-only transaction.

`server/public-id-assignment.ts` contains the database-backed insert-only allocator. `scripts/assign-public-ids.ts` is production-only, defaults to read-only preflight, and requires `PUBLIC_ID_ASSIGNMENT_TARGET=production`, a separate `PUBLIC_ID_ASSIGNMENT_DATABASE_URL`, `--apply`, and `--confirm-production=ASSIGN-766-PUBLIC-IDS` before it can write. It has not been run against production. The current production schema lacks its required table, and the managed Publish diff includes three other missing v2 tables plus `admin_audit_log`; no publish or alternate schema operation is authorized here.
