import { Pool } from "pg";
import type { PoolClient } from "pg";
import { assignPublicIdsForIdentities } from "../server/public-id-assignment";

const CONFIRMATION = "--confirm-production=ASSIGN-766-PUBLIC-IDS";
const UUID_REGEX = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

const EXPECTED = {
  identities: 766,
  appLinks: 1201,
  storeLinks: 727,
  socialLinks: 401,
  legacySocialLinks: 73,
  identitiesWithLinks: 766,
  identitiesWithOneLink: 389,
  identitiesWithMultipleLinks: 377,
  identitiesWithoutLinks: 0,
  orphanLinks: 0,
  identitiesWithBothSocialNames: 60,
  legacyOnlySocialIdentities: 13,
  identitiesWithStoreAndSocial: 375,
} as const;

class AssignmentError extends Error {}

function integer(value: unknown): number {
  const result = Number(value);
  if (!Number.isInteger(result)) throw new AssignmentError("Database returned an invalid aggregate count");
  return result;
}

async function requirePublicIdSchema(client: PoolClient): Promise<void> {
  const relation = await client.query(
    "SELECT to_regclass('public.public_befiter_ids')::text AS table_name",
  );
  if (!relation.rows[0]?.table_name) {
    throw new AssignmentError("public_befiter_ids is not installed; stop before assignment");
  }

  const constraints = await client.query(
    `SELECT conname, contype, pg_get_constraintdef(oid) AS definition
     FROM pg_constraint
     WHERE conrelid = 'public.public_befiter_ids'::regclass`,
  );
  const constraintByName = new Map(
    constraints.rows.map((row) => [String(row.conname), String(row.definition)]),
  );
  const requiredConstraintDefinitions = new Map([
    ["public_befiter_ids_pkey", "PRIMARY KEY (public_befiter_id)"],
    ["public_befiter_ids_befiter_id_fkey", "FOREIGN KEY (befiter_id) REFERENCES befiter_ids(id)"],
    ["public_befiter_ids_format_ck", "^BF-M-[A-Z0-9]{7}$"],
  ]);
  const invalidConstraints = [...requiredConstraintDefinitions.entries()]
    .filter(([name, requiredDefinition]) =>
      !constraintByName.get(name)?.includes(requiredDefinition),
    )
    .map(([name]) => name);
  if (invalidConstraints.length > 0) {
    throw new AssignmentError(`Public ID schema is missing or has invalid required constraints: ${invalidConstraints.join(", ")}`);
  }

  const indexes = await client.query(
    `SELECT indexname, indexdef
     FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = 'public_befiter_ids'`,
  );
  const identityIndex = indexes.rows.find((row) =>
    row.indexname === "public_befiter_ids_identity_uq" &&
    String(row.indexdef).includes("UNIQUE") &&
    String(row.indexdef).includes("(befiter_id)"),
  );
  if (!identityIndex) {
    throw new AssignmentError("Public ID schema is missing the unique identity mapping index");
  }
}

async function readBaseline(client: PoolClient) {
  const identitiesResult = await client.query(
    `SELECT id
     FROM befiter_ids
     ORDER BY id`,
  );
  const identityIds = identitiesResult.rows.map((row) => String(row.id));
  const validUuidCount = identityIds.filter((id) =>
    new RegExp(UUID_REGEX, "i").test(id),
  ).length;

  const linksResult = await client.query(
    `WITH per_identity AS (
       SELECT
         befiter_id,
         count(*) AS link_count,
         bool_or(app_name = 'befiter_store') AS has_store,
         bool_or(app_name = 'befiter_com') AS has_com,
         bool_or(app_name = '(01/12/26) befiter.com') AS has_legacy_social
       FROM app_links
       GROUP BY befiter_id
     )
     SELECT
       (SELECT count(*) FROM app_links)::int AS app_links,
       (SELECT count(*) FROM app_links WHERE app_name = 'befiter_store')::int AS store_links,
       (SELECT count(*) FROM app_links WHERE app_name = 'befiter_com')::int AS social_links,
       (SELECT count(*) FROM app_links WHERE app_name = '(01/12/26) befiter.com')::int AS legacy_social_links,
       (SELECT count(*) FROM befiter_ids b WHERE EXISTS
         (SELECT 1 FROM app_links a WHERE a.befiter_id = b.id))::int AS identities_with_links,
       (SELECT count(*) FROM per_identity WHERE link_count = 1)::int AS identities_with_one_link,
       (SELECT count(*) FROM per_identity WHERE link_count > 1)::int AS identities_with_multiple_links,
       (SELECT count(*) FROM befiter_ids b WHERE NOT EXISTS
         (SELECT 1 FROM app_links a WHERE a.befiter_id = b.id))::int AS identities_without_links,
       (SELECT count(*) FROM app_links a LEFT JOIN befiter_ids b ON b.id = a.befiter_id
         WHERE b.id IS NULL)::int AS orphan_links,
       (SELECT count(*) FROM per_identity WHERE has_com AND has_legacy_social)::int AS identities_with_both_social_names,
       (SELECT count(*) FROM per_identity WHERE has_legacy_social AND NOT has_com)::int AS legacy_only_social_identities,
       (SELECT count(*) FROM per_identity WHERE has_store AND (has_com OR has_legacy_social))::int
         AS identities_with_store_and_social`,
  );
  const linkRow = linksResult.rows[0] ?? {};

  const mappingsResult = await client.query(
    `SELECT
       count(*)::int AS mappings,
       count(DISTINCT befiter_id)::int AS distinct_identities,
       count(DISTINCT public_befiter_id)::int AS distinct_public_ids,
       count(*) FILTER (WHERE public_befiter_id !~ '^BF-M-[A-Z0-9]{7}$')::int AS invalid_format
     FROM public_befiter_ids`,
  );
  const mappingRow = mappingsResult.rows[0] ?? {};

  return {
    identityIds,
    snapshot: {
      identities: identityIds.length,
      validUuidCount,
      appLinks: integer(linkRow.app_links),
      storeLinks: integer(linkRow.store_links),
      socialLinks: integer(linkRow.social_links),
      legacySocialLinks: integer(linkRow.legacy_social_links),
      identitiesWithLinks: integer(linkRow.identities_with_links),
      identitiesWithOneLink: integer(linkRow.identities_with_one_link),
      identitiesWithMultipleLinks: integer(linkRow.identities_with_multiple_links),
      identitiesWithoutLinks: integer(linkRow.identities_without_links),
      orphanLinks: integer(linkRow.orphan_links),
      identitiesWithBothSocialNames: integer(linkRow.identities_with_both_social_names),
      legacyOnlySocialIdentities: integer(linkRow.legacy_only_social_identities),
      identitiesWithStoreAndSocial: integer(linkRow.identities_with_store_and_social),
      publicIdMappings: integer(mappingRow.mappings),
      mappedIdentityCount: integer(mappingRow.distinct_identities),
      distinctPublicIdCount: integer(mappingRow.distinct_public_ids),
      invalidPublicIdFormat: integer(mappingRow.invalid_format),
    },
  };
}

function assertExpectedBaseline(snapshot: Record<string, number>): void {
  const expected = {
    identities: EXPECTED.identities,
    validUuidCount: EXPECTED.identities,
    appLinks: EXPECTED.appLinks,
    storeLinks: EXPECTED.storeLinks,
    socialLinks: EXPECTED.socialLinks,
    legacySocialLinks: EXPECTED.legacySocialLinks,
    identitiesWithLinks: EXPECTED.identitiesWithLinks,
    identitiesWithOneLink: EXPECTED.identitiesWithOneLink,
    identitiesWithMultipleLinks: EXPECTED.identitiesWithMultipleLinks,
    identitiesWithoutLinks: EXPECTED.identitiesWithoutLinks,
    orphanLinks: EXPECTED.orphanLinks,
    identitiesWithBothSocialNames: EXPECTED.identitiesWithBothSocialNames,
    legacyOnlySocialIdentities: EXPECTED.legacyOnlySocialIdentities,
    identitiesWithStoreAndSocial: EXPECTED.identitiesWithStoreAndSocial,
  };
  const differences = Object.entries(expected)
    .filter(([key, value]) => snapshot[key] !== value)
    .map(([key, value]) => `${key}: expected ${value}, found ${snapshot[key]}`);
  if (differences.length > 0) {
    throw new AssignmentError(`Production baseline mismatch; no assignment made. ${differences.join("; ")}`);
  }

  if (
    snapshot.publicIdMappings > EXPECTED.identities ||
    snapshot.mappedIdentityCount !== snapshot.publicIdMappings ||
    snapshot.distinctPublicIdCount !== snapshot.publicIdMappings ||
    snapshot.invalidPublicIdFormat !== 0
  ) {
    throw new AssignmentError("Existing Public ID mappings are inconsistent or outside the approved cohort");
  }
}

async function verifyCompletedAssignment(client: PoolClient): Promise<void> {
  const { snapshot } = await readBaseline(client);
  assertExpectedBaseline(snapshot);
  if (
    snapshot.publicIdMappings !== EXPECTED.identities ||
    snapshot.mappedIdentityCount !== EXPECTED.identities ||
    snapshot.distinctPublicIdCount !== EXPECTED.identities ||
    snapshot.invalidPublicIdFormat !== 0
  ) {
    throw new AssignmentError("Post-assignment verification failed");
  }
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const confirmed = process.argv.includes(CONFIRMATION);
  if (process.env.PUBLIC_ID_ASSIGNMENT_TARGET !== "production") {
    throw new AssignmentError("Set PUBLIC_ID_ASSIGNMENT_TARGET=production in the approved one-off execution environment");
  }
  const connectionString = process.env.PUBLIC_ID_ASSIGNMENT_DATABASE_URL;
  if (!connectionString) {
    throw new AssignmentError("PUBLIC_ID_ASSIGNMENT_DATABASE_URL is not configured");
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
    await requirePublicIdSchema(client);

    if (apply) {
      await client.query("LOCK TABLE befiter_ids IN SHARE MODE");
      await client.query("LOCK TABLE app_links IN SHARE MODE");
      await client.query("LOCK TABLE public_befiter_ids IN SHARE ROW EXCLUSIVE MODE");
    }

    const { identityIds, snapshot } = await readBaseline(client);
    assertExpectedBaseline(snapshot);

    if (!apply) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      console.log(JSON.stringify({
        mode: "read-only production preflight",
        productionWrites: false,
        identities: snapshot.identities,
        appLinks: snapshot.appLinks,
        existingPublicIdMappings: snapshot.publicIdMappings,
      }, null, 2));
      return;
    }

    const assignment = await assignPublicIdsForIdentities(client, identityIds);
    await verifyCompletedAssignment(client);
    await client.query("COMMIT");
    transactionOpen = false;

    console.log(JSON.stringify({
      mode: "production assignment",
      identities: identityIds.length,
      newlyAssigned: assignment.assigned,
      preservedExistingMappings: assignment.alreadyAssigned,
      totalMappings: EXPECTED.identities,
      uniquePublicIds: EXPECTED.identities,
      existingUUIDsAndAppLinksChanged: false,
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
  if (error instanceof AssignmentError) {
    console.error(error.message);
  } else {
    console.error("Assignment runner stopped before any write; database details were not printed.");
  }
  process.exitCode = 1;
});
