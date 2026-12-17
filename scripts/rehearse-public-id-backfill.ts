import assert from "node:assert/strict";
import { allocatePublicBefiterId } from "../server/public-befiter-id";

const COHORT_SIZE = 766;
const STORE_LINKS = 727;
const SOCIAL_LINKS = 401;
const LEGACY_SOCIAL_ALIAS = "(01/12/26) befiter.com";
const LEGACY_ALIAS_LINKS = 71;
const MULTI_LINK_IDENTITIES = 377;

type SyntheticIdentity = {
  id: string;
  appLinks: string[];
};

function buildSyntheticCohort(): SyntheticIdentity[] {
  const cohort = Array.from({ length: COHORT_SIZE }, (_, index) => ({
    id: `synthetic-identity-${String(index + 1).padStart(4, "0")}`,
    appLinks: index < STORE_LINKS ? ["befiter_store"] : ["befiter_com"],
  }));

  // 377 identities receive one additional app link. The first 56 receive a
  // third link, giving 766 identities and 1,199 links, matching the aggregate
  // production snapshot without copying any production identity data.
  for (let index = 0; index < MULTI_LINK_IDENTITIES; index += 1) {
    cohort[index].appLinks.push(
      index < LEGACY_ALIAS_LINKS ? LEGACY_SOCIAL_ALIAS : "befiter_com",
    );
  }
  for (let index = 0; index < 56; index += 1) {
    cohort[index].appLinks.push("befiter_com");
  }
  return cohort;
}

function validateCohort(cohort: SyntheticIdentity[]): Record<string, number> {
  const appLinks: Record<string, number> = {};
  let multiLinkIdentities = 0;
  let identitiesWithoutLinks = 0;

  for (const identity of cohort) {
    if (identity.appLinks.length === 0) identitiesWithoutLinks += 1;
    if (identity.appLinks.length > 1) multiLinkIdentities += 1;
    assert.equal(new Set(identity.appLinks).size, identity.appLinks.length, "duplicate app link on fixture");
    for (const appName of identity.appLinks) appLinks[appName] = (appLinks[appName] ?? 0) + 1;
  }

  assert.equal(cohort.length, COHORT_SIZE);
  assert.equal(identitiesWithoutLinks, 0);
  assert.equal(multiLinkIdentities, MULTI_LINK_IDENTITIES);
  assert.equal(appLinks.befiter_store, STORE_LINKS);
  assert.equal(appLinks.befiter_com, SOCIAL_LINKS);
  assert.equal(appLinks[LEGACY_SOCIAL_ALIAS], LEGACY_ALIAS_LINKS);
  assert.equal(Object.values(appLinks).reduce((sum, count) => sum + count, 0), 1199);

  return {
    identities: cohort.length,
    links: Object.values(appLinks).reduce((sum, count) => sum + count, 0),
    storeLinks: appLinks.befiter_store,
    socialLinks: appLinks.befiter_com,
    legacySocialAliasLinks: appLinks[LEGACY_SOCIAL_ALIAS],
    identitiesWithMultipleLinks: multiLinkIdentities,
    identitiesWithoutLinks,
  };
}

async function rehearse(): Promise<void> {
  const cohort = buildSyntheticCohort();
  const fixtureCounts = validateCohort(cohort);
  const identityToPublicId = new Map<string, string>();
  const publicIdToIdentity = new Map<string, string>([
    // Force one harmless synthetic collision to exercise collision retry.
    ["BF-M-0000001", "synthetic-reserved-collision"],
  ]);
  let candidate = 1;
  let collisionCount = 0;

  const allocate = (identityId: string) => allocatePublicBefiterId({
    findExisting: async () => identityToPublicId.get(identityId) ?? null,
    generate: () => `BF-M-${(candidate++).toString(36).toUpperCase().padStart(7, "0")}`,
    tryReserve: async (publicId) => {
      if (publicIdToIdentity.has(publicId)) {
        collisionCount += 1;
        return null;
      }
      publicIdToIdentity.set(publicId, identityId);
      identityToPublicId.set(identityId, publicId);
      return publicId;
    },
  });

  let firstPassAssigned = 0;
  for (const identity of cohort) {
    const result = await allocate(identity.id);
    if (result.assigned) firstPassAssigned += 1;
  }

  const stableAssignments = new Map(identityToPublicId);
  let retryPassAssigned = 0;
  for (const identity of cohort) {
    const result = await allocate(identity.id);
    if (result.assigned) retryPassAssigned += 1;
    assert.equal(result.publicBefiterId, stableAssignments.get(identity.id));
  }

  assert.equal(firstPassAssigned, COHORT_SIZE);
  assert.equal(retryPassAssigned, 0);
  assert.equal(identityToPublicId.size, COHORT_SIZE);
  assert.equal(new Set(identityToPublicId.values()).size, COHORT_SIZE);
  assert.equal(collisionCount, 1);

  console.log(JSON.stringify({
    mode: "synthetic dry-run only",
    productionTouched: false,
    ...fixtureCounts,
    firstPassAssigned: firstPassAssigned,
    retryPassAssigned,
    uniquePublicIds: new Set(identityToPublicId.values()).size,
    syntheticCollisionsRetried: collisionCount,
  }, null, 2));
}

await rehearse();
