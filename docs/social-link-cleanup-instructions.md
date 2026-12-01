# Production duplicate-link correction

## Current status

Production has not been changed. Agent's production SQL access is read-only.
The prepared procedure is `docs/social-link-cleanup.sql`.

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
5. Confirm the transaction's validation notice reports exactly three removed
   duplicate connections, with member records, retained links and Store links
   unchanged. The console should finish with `ROLLBACK`. Any error means stop:
   do not remove checks or manually delete rows to get past it.
6. After reviewing that result, the authorized operator may run the complete
   procedure again with only the final `ROLLBACK;` changed to `COMMIT;`.
   It repeats all checks and aborts if the reviewed rows have changed.
   Never run only the DELETE portion.
7. Ask Agent to recheck production duplicate counts and retained links using
   read-only queries, and recompute the Publish schema diff.

This SQL is a manual data correction, not a schema migration. It must not be
added to startup, build, deployment, or Publish hooks. Publishing the schema
still requires a separate approval; this correction does not publish code,
create API keys, resolve existing TypeScript errors or change Social's secret.
New duplicate writes remain possible until the unique indexes are published.

Do not use **Delete identity** in the admin dashboard. That is not this
correction and has a much broader effect.
