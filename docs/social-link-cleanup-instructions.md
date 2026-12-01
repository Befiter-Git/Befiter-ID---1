# Production duplicate-link correction

## Current status (2026-12-01)

The authorized user ran the guarded correction in the Production SQL console.
Post-correction read-only verification found three `befiter_com` links remain
for the three reviewed Social user IDs, all three remaining rows retain the
`tag` metadata, and no empty duplicate rows remain. Both global duplicate
checks returned zero groups. The three reviewed identities and their three
`befiter_store` links remain.

The prepared procedure is `docs/social-link-cleanup.sql`; it is still a
rollback-only rehearsal. It was not run as a committed script by Agent.

The correction was rehearsed against synthetic temporary PostgreSQL tables:
exactly three empty Social link rows were removed inside the transaction,
member rows and Store links were preserved, and both formerly failing unique
indexes could then be created. The rehearsal was rolled back.
This is not a rehearsal against a full production fork.

## What the authorized operator must do

1. Open the Replit Database tool and select **Production**, not Development.
2. Verify recovery availability before a committed change; do not assume
   point-in-time recovery is enabled. Arrange a brief write-maintenance window.
3. Open the SQL console. In My Data, Enable Editing is the production editing
   control if needed. Never paste credentials or a connection string into chat.
4. Copy and run the **complete** `docs/social-link-cleanup.sql` file unchanged.
   It ends with `ROLLBACK`, so this first run saves no changes.
5. Run the complete guarded correction only after recovery checks and separate
   explicit approval. It removes exactly three empty duplicate links, preserves
   the tag-bearing rows and Store links, and aborts if any expectation changed.
6. Ask Agent to recheck production duplicate counts and retained links using
   read-only queries, and recompute the Publish schema diff.

For the 2026-12-01 cleanup, the user explicitly approved the saved change after
the rollback-only rehearsal. They ran a guarded `DO` block in Production. The
SQL console returned “Executed. No rows,” which is normal for a block with no
result set. Subsequent SELECT-only verification confirmed the expected state.

This SQL is a manual data correction, not a schema migration. It must not be
added to startup, build, deployment, or Publish hooks. Publishing the schema
still requires a separate approval; the correction did not publish code,
create API keys, resolve existing TypeScript errors or change Social's secret.
New duplicate writes remain possible until the unique indexes are published.

Do not use **Delete identity** in the admin dashboard. That is not this
correction and has a much broader effect.
