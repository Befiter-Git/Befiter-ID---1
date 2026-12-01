---
name: Maintenance rehearsal fixtures
description: Avoid misleading failures when testing exact-ID data corrections.
---

Derive synthetic rehearsal identifiers from the reviewed correction's manifest
instead of retyping its IDs into an independent fixture.

**Why:** Hand-copied identifiers caused repeated fail-closed guard errors in a
synthetic rehearsal even though the reviewed correction matched production.
Those failures did not indicate that production records had changed.

**How to apply:** Validate the parsed manifest, supply synthetic metadata only,
run in temporary development tables inside a rollback-only transaction, and
check that the intended post-correction constraints can be created. Separately
recheck the manifest against production using read-only queries; a self-derived
fixture alone cannot establish that its target identifiers are correct.
