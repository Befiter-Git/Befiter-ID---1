import { Pool } from "pg";
import { assignPublicIdsForIdentities } from "../server/public-id-assignment";
import {
  PUBLIC_ID_REPAIR_TARGETS,
  validatePublicIdRepairCohort,
  type PublicIdRepairAppLink,
  type PublicIdRepairMapping,
} from "../server/public-id-target-cohort";

const CONFIRMATION = "--confirm-production=ASSIGN-TWO-PUBLIC-IDS";

class AssignmentError extends Error {}

function int(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) {
    throw new AssignmentError("The database returned an invalid count");
  }
  return parsed;
}

async function readTargets(client: Awaited<ReturnType<Pool["connect"]>>) {
  const identityResult = await client.query(
    "SELECT id FROM befiter_ids WHERE id = ANY($1::varchar[]) ORDER BY id",
    [PUBLIC_ID_REPAIR_TARGETS],
  );
  const appLinkResult = await client.query(
    `SELECT befiter_id, app_name
     FROM app_links
     WHERE befiter_id = ANY($1::varchar[])
     ORDER BY befiter_id, app_name`,
    [PUBLIC_ID_REPAIR_TARGETS],
  );
  const mappingResult = await client.query(
    `SELECT befiter_id, public_befiter_id
     FROM public_befiter_ids
     WHERE befiter_id = ANY($1::varchar[])
     ORDER BY befiter_id`,
    [PUBLIC_ID_REPAIR_TARGETS],
  );

  const preflight = validatePublicIdRepairCohort(
    identityResult.rows.map((row) => String(row.id)),
    appLinkResult.rows.map((row): PublicIdRepairAppLink => ({
      befiterId: String(row.befiter_id),
      appName: String(row.app_name),
    })),
    mappingResult.rows.map((row): PublicIdRepairMapping => ({
      befiterId: String(row.befiter_id),
      publicBefiterId: String(row.public_befiter_id),
    })),
  );

  return {
    preflight,
    appLinks: appLinkResult.rows.map((row) => [
      String(row.befiter_id),
      String(row.app_name),
    ]),
  };
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const confirmed = process.argv.includes(CONFIRMATION);
  if (process.argv.includes("--help")) {
    console.log(
      "Read-only: npm run assign:two-public-ids\n" +
      `Write: PUBLIC_ID_ASSIGNMENT_TARGET=production PUBLIC_ID_ASSIGNMENT_DATABASE_URL=<approved writer URL> ` +
      `npm run assign:two-public-ids -- --apply ${CONFIRMATION}`,
    );
    return;
  }
  if (process.env.PUBLIC_ID_ASSIGNMENT_TARGET !== "production") {
    throw new AssignmentError(
      "Set PUBLIC_ID_ASSIGNMENT_TARGET=production in the approved one-off execution environment",
    );
  }
  const connectionString = process.env.PUBLIC_ID_ASSIGNMENT_DATABASE_URL;
  if (!connectionString) {
    throw new AssignmentError(
      "PUBLIC_ID_ASSIGNMENT_DATABASE_URL is not configured in the approved execution environment",
    );
  }
  if (apply && !confirmed) {
    throw new AssignmentError(`Production writes require --apply ${CONFIRMATION}`);
  }

  const pool = new Pool({ connectionString, max: 1 });
  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query(apply ? "BEGIN" : "BEGIN READ ONLY");
    transactionOpen = true;

    const schema = await client.query(
      "SELECT to_regclass('public.public_befiter_ids') IS NOT NULL AS ready",
    );
    if (schema.rows[0]?.ready !== true) {
      throw new AssignmentError("The Public ID mapping table is not available");
    }

    if (apply) {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SET LOCAL statement_timeout = '30s'");
      await client.query("LOCK TABLE befiter_ids IN SHARE MODE");
      await client.query("LOCK TABLE app_links IN SHARE MODE");
      await client.query("LOCK TABLE public_befiter_ids IN SHARE ROW EXCLUSIVE MODE");
    }

    const before = await readTargets(client);
    if (!apply) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      console.log(JSON.stringify({
        mode: "read-only preflight",
        productionWrites: false,
        identities: before.preflight.identityCount,
        appLinks: before.preflight.appLinkCount,
        alreadyAssigned: before.preflight.alreadyAssigned,
        missingPublicIds: before.preflight.missing,
      }, null, 2));
      return;
    }

    const assignment = await assignPublicIdsForIdentities(
      client,
      [...PUBLIC_ID_REPAIR_TARGETS],
    );
    const after = await readTargets(client);
    if (
      after.preflight.missing !== 0 ||
      after.preflight.alreadyAssigned !== PUBLIC_ID_REPAIR_TARGETS.length ||
      JSON.stringify(after.appLinks) !== JSON.stringify(before.appLinks)
    ) {
      throw new AssignmentError(
        "Post-assignment verification failed; transaction will be rolled back",
      );
    }

    await client.query("COMMIT");
    transactionOpen = false;
    console.log(JSON.stringify({
      mode: "targeted production assignment",
      targetIdentities: assignment.targetCount,
      newlyAssigned: assignment.assigned,
      alreadyAssigned: assignment.alreadyAssigned,
      identityRecordsChanged: false,
      appLinksChanged: false,
      publicIdValuesPrinted: false,
    }, null, 2));
  } catch (error) {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
    if (error instanceof AssignmentError) console.error(error.message);
    else console.error("Assignment aborted; transaction rolled back. Database details were not printed.");
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  if (error instanceof AssignmentError) console.error(error.message);
  else console.error("Assignment runner stopped before any write; database details were not printed.");
  process.exitCode = 1;
});
