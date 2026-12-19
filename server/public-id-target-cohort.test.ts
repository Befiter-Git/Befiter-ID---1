import assert from "node:assert/strict";
import test from "node:test";
import {
  PUBLIC_ID_REPAIR_TARGETS,
  validatePublicIdRepairCohort,
  type PublicIdRepairAppLink,
  type PublicIdRepairMapping,
} from "./public-id-target-cohort";

const links: PublicIdRepairAppLink[] = PUBLIC_ID_REPAIR_TARGETS.flatMap((befiterId) => [
  { befiterId, appName: "befiter_store" },
  { befiterId, appName: "(01/12/26) befiter.com" },
]);

test("repair cohort is fixed to the two reviewed production identities", () => {
  assert.equal(PUBLIC_ID_REPAIR_TARGETS.length, 2);
  assert.equal(
    new Set(PUBLIC_ID_REPAIR_TARGETS).size,
    PUBLIC_ID_REPAIR_TARGETS.length,
  );

  const result = validatePublicIdRepairCohort(
    [...PUBLIC_ID_REPAIR_TARGETS],
    links,
    [],
  );
  assert.deepEqual(result, {
    identityCount: 2,
    appLinkCount: 4,
    alreadyAssigned: 0,
    missing: 2,
  });
});

test("repair preflight accepts valid existing mappings without replacing them", () => {
  const mappings: PublicIdRepairMapping[] = [
    { befiterId: PUBLIC_ID_REPAIR_TARGETS[0], publicBefiterId: "BF-M-ABC1234" },
  ];
  const result = validatePublicIdRepairCohort(
    [...PUBLIC_ID_REPAIR_TARGETS],
    links,
    mappings,
  );

  assert.equal(result.alreadyAssigned, 1);
  assert.equal(result.missing, 1);
});

test("repair preflight rejects an identity outside the allowlist or a missing identity", () => {
  assert.throws(
    () => validatePublicIdRepairCohort([PUBLIC_ID_REPAIR_TARGETS[0]], links, []),
    /do not match the reviewed cohort/,
  );
  assert.throws(
    () => validatePublicIdRepairCohort(
      [...PUBLIC_ID_REPAIR_TARGETS, "d6c624ae-950d-407a-9d78-89e61feb1507"],
      links,
      [],
    ),
    /do not match the reviewed cohort/,
  );
});

test("repair preflight rejects unexpected or incomplete app links", () => {
  assert.throws(
    () => validatePublicIdRepairCohort(
      [...PUBLIC_ID_REPAIR_TARGETS],
      links.filter((link) => link.befiterId !== PUBLIC_ID_REPAIR_TARGETS[1]),
      [],
    ),
    /missing an expected Store or Social app link/,
  );
  assert.throws(
    () => validatePublicIdRepairCohort(
      [...PUBLIC_ID_REPAIR_TARGETS],
      [...links, { befiterId: "d6c624ae-950d-407a-9d78-89e61feb1507", appName: "befiter_store" }],
      [],
    ),
    /outside the reviewed cohort/,
  );
});

test("repair preflight rejects malformed or duplicated Public ID mappings", () => {
  assert.throws(
    () => validatePublicIdRepairCohort(
      [...PUBLIC_ID_REPAIR_TARGETS],
      links,
      [{ befiterId: PUBLIC_ID_REPAIR_TARGETS[0], publicBefiterId: "not-a-public-id" }],
    ),
    /malformed Public ID/,
  );
  assert.throws(
    () => validatePublicIdRepairCohort(
      [...PUBLIC_ID_REPAIR_TARGETS],
      links,
      PUBLIC_ID_REPAIR_TARGETS.map((befiterId) => ({
        befiterId,
        publicBefiterId: "BF-M-ABC1234",
      })),
    ),
    /share the same Public ID/,
  );
});
