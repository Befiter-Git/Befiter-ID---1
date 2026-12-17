# Production Public BeFiter ID Reconciliation

## Read-only snapshot

Snapshot checked on 2026-12-17 using aggregate SELECT queries only. No identity values, contact values, or API key values were selected.

| Check | Result |
|---|---:|
| Central identity records | 766 |
| Identities without an application link | 0 |
| Identities with one application link | 389 |
| Identities with multiple application links | 377 |
| Total application links | 1,199 |
| `befiter_store` links | 727 |
| `befiter_com` links | 401 |
| Legacy `(01/12/26) befiter.com` links | 71 |
| Orphaned application links | 0 |
| Contact-verification records | 0 |
| Active API keys mapped to `befiter_store` | 1 |
| Active API keys mapped to `befiter_com` | 1 |
| Active API keys mapped to the legacy Social name | 1 |

The user confirmed that all 766 current central identity records are genuine and eligible for Public BeFiter ID assignment. The 71 legacy Social links are retained as-is by this plan; this report does not determine whether those identities also have a `befiter_com` link or whether the legacy key is still used.

Production does not currently contain `public_befiter_ids`, `identity_creation_authorizations`, or `identity_link_handoffs`. Therefore, v2 identity write paths are not enabled in production yet and return `503 IDENTITY_V2_NOT_READY` until the additive schema is published. No schema change or publish was performed for this report.

## Classification and limits

- **Eligible existing identities:** The 766 records in `befiter_ids`, per the user's explicit confirmation. Every record currently has at least one app link; there are no orphaned app links in this snapshot.
- **Linked applications:** 727 Store links, 401 current Social-name links, and 71 legacy Social-name links. These are link counts, not unique-person totals; 377 identities have more than one link.
- **Unverified contacts:** The central service has no contact-verification rows. This proves no existing Store/Social OTP has been attested into BeFiter.ID, but does not show whether the applications independently retain OTP evidence.
- **Bulk-upload, lead, pending-approval, and removed Store records:** Not classified here. Store source and database access were unavailable, and those records are not part of the 766 confirmed central identities.
- **Legacy Social-name overlap:** The number of identities that have both the legacy Social app name and `befiter_com` was not verified. Do not rename or remove any links or key based on this snapshot.

## Safe assignment plan

1. Re-run a read-only preflight against the current production schema after the v2 schema is approved for publishing. Confirm the central identity count, the exact 766 eligible UUIDs, the three application-link counts, legacy-name overlap, and the absence of pre-existing Public ID mappings.
2. Keep the approved UUID manifest in a controlled operator workflow. Do not include contact details. Exclude all non-central Store bulk, lead, pending, or removed records.
3. After separate approval, publish the additive v2 schema. Stop if the migration tool proposes destructive changes or unrelated table renames.
4. Assign IDs only to the approved UUID manifest. For each UUID, first return an existing mapping if present; otherwise reserve a cryptographically generated `BF-M-XXXXXXX` candidate under the database's unique constraints. Retry collisions, and on a concurrent reservation re-read the UUID mapping before generating another candidate.
5. Make the assignment job resumable. A rerun must preserve every existing UUID-to-Public-ID mapping and must not create replacement identities or alter app links.
6. Verify exactly 766 mappings, 766 distinct UUIDs, 766 distinct Public IDs, valid format for every Public ID, and no change to identity UUIDs or app links.
7. Treat a committed Public ID as permanently issued. Recovery is forward-only: do not delete a mapping or reuse its Public ID. A transaction fully rolled back before commit has not issued a visible ID and may be retried.

## Development rehearsal

`npm run rehearsal:public-id-backfill` uses synthetic records only. It recreates the aggregate profile (766 identities, 1,199 links, 727 Store, 401 Social, 71 legacy Social alias, 377 multi-link identities), injects one synthetic collision, assigns once, then reruns to prove idempotency. The script does not import the database module or read `DATABASE_URL`.
