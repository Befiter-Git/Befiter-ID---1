import assert from "node:assert/strict";
import { allocatePublicBefiterId } from "../server/public-befiter-id";

const COHORT_SIZE = 766;
const STORE_LINKS = 727;
const SOCIAL_LINKS = 401;
const LEGACY_SOCIAL_ALIAS = "(01/12/26) befiter.com";
const LEGACY_ALIAS_LINKS = 73;
const MULTI_LINK_IDENTITIES = 377;
const IDENTITIES_WITH_BOTH_SOCIAL_NAMES = 60;
const LEGACY_ONLY_SOCIAL_IDENTITIES = 13;
const IDENTITIES_WITH_STORE_AND_SOCIAL = 375;

type SyntheticIdentity = {
  id: string;
  appLinks: string[];
};

function buildSyntheticCohort(): SyntheticIdentity[] {
  const cohort = Array.from({ length: COHORT_SIZE }, (_, index) => ({
    id: `synthetic-identity-${String(index + 1).padStart(4, "0")}`,
    appLinks: [] as string[],
  }));
  let index = 0;
  const add = (...appNames: string[]) => {
    cohort[index].appLinks.push(...appNames);
    index += 1;
  };

  // Recreate the confirmed aggregate shape using synthetic IDs only:
  // 352 Store-only, 375 Store+Social, and 39 Social-only identities.
  for (let i = 0; i < 352; i += 1) add("befiter_store");
  for (let i = 0; i < 304; i += 1) add("befiter_store", "befiter_com");
  for (let i = 0; i < 58; i += 1) add("befiter_store", "befiter_com", LEGACY_SOCIAL_ALIAS);
  for (let i = 0; i < 13; i += 1) add("befiter_store", LEGACY_SOCIAL_ALIAS);
  for (let i = 0; i < 2; i += 1) add("befiter_com", LEGACY_SOCIAL_ALIAS);
  for (let i = 0; i < 37; i += 1) add("befiter_com");

  assert.equal(index, COHORT_SIZE);
  return cohort;
}

function validateCohort(cohort: SyntheticIdentity[]): Record<string, number> {
  const appLinks: Record<string, number> = {};
  let multiLinkIdentities = 0;
  let identitiesWithoutLinks = 0;
  let identitiesWithBothSocialNames = 0;
  let legacyOnlySocialIdentities = 0;
  let identitiesWithStoreAndSocial = 0;

  for (const identity of cohort) {
    if (identity.appLinks.length === 0) identitiesWithoutLinks += 1;
    if (identity.appLinks.length > 1) multiLinkIdentities += 1;
    assert.equal(new Set(identity.appLinks).size, identity.appLinks.length, "duplicate app link on fixture");
    for (const appName of identity.appLinks) appLinks[appName] = (appLinks[appName] ?? 0) + 1;
    const hasStore = identity.appLinks.includes("befiter_store");
    const hasSocial = identity.appLinks.includes("befiter_com");
    const hasLegacySocial = identity.appLinks.includes(LEGACY_SOCIAL_ALIAS);
    if (hasSocial && hasLegacySocial) identitiesWithBothSocialNames += 1;
    if (hasLegacySocial && !hasSocial) legacyOnlySocialIdentities += 1;
    if (hasStore && (hasSocial || hasLegacySocial)) identitiesWithStoreAndSocial += 1;
  }

  assert.equal(cohort.length, COHORT_SIZE);
  assert.equal(identitiesWithoutLinks, 0);
  assert.equal(multiLinkIdentities, MULTI_LINK_IDENTITIES);
  assert.equal(appLinks.befiter_store, STORE_LINKS);
  assert.equal(appLinks.befiter_com, SOCIAL_LINKS);
  assert.equal(appLinks[LEGACY_SOCIAL_ALIAS], LEGACY_ALIAS_LINKS);
  assert.equal(Object.values(appLinks).reduce((sum, count) => sum + count, 0), 1201);
  assert.equal(identitiesWithBothSocialNames, IDENTITIES_WITH_BOTH_SOCIAL_NAMES);
  assert.equal(legacyOnlySocialIdentities, LEGACY_ONLY_SOCIAL_IDENTITIES);
  assert.equal(identitiesWithStoreAndSocial, IDENTITIES_WITH_STORE_AND_SOCIAL);

  return {
    identities: cohort.length,
    links: Object.values(appLinks).reduce((sum, count) => sum + count, 0),
    storeLinks: appLinks.befiter_store,
    socialLinks: appLinks.befiter_com,
    legacySocialAliasLinks: appLinks[LEGACY_SOCIAL_ALIAS],
    identitiesWithMultipleLinks: multiLinkIdentities,
    identitiesWithoutLinks,
    identitiesWithBothSocialNames,
    legacyOnlySocialIdentities,
    identitiesWithStoreAndSocial,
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
