import { isValidPublicBefiterId } from "./public-befiter-id";

export const PUBLIC_ID_REPAIR_TARGETS = [
  "790be94a-0711-4d75-9d9f-f233e0e5fc62",
  "1ccbbd75-b80d-4804-bb66-08769cba3db5",
] as const;

export interface PublicIdRepairAppLink {
  befiterId: string;
  appName: string;
}

export interface PublicIdRepairMapping {
  befiterId: string;
  publicBefiterId: string;
}

export interface PublicIdRepairPreflight {
  identityCount: number;
  appLinkCount: number;
  alreadyAssigned: number;
  missing: number;
}

export function validatePublicIdRepairCohort(
  identityIds: string[],
  appLinks: PublicIdRepairAppLink[],
  mappings: PublicIdRepairMapping[],
): PublicIdRepairPreflight {
  const targetSet = new Set<string>(PUBLIC_ID_REPAIR_TARGETS);
  const actualIds = new Set(identityIds);
  if (
    actualIds.size !== PUBLIC_ID_REPAIR_TARGETS.length ||
    PUBLIC_ID_REPAIR_TARGETS.some((id) => !actualIds.has(id))
  ) {
    throw new Error("Production target identities do not match the reviewed cohort");
  }

  const appNamesByIdentity = new Map<string, Set<string>>();
  for (const link of appLinks) {
    if (!targetSet.has(link.befiterId)) {
      throw new Error("App-link query returned an identity outside the reviewed cohort");
    }
    const names = appNamesByIdentity.get(link.befiterId) ?? new Set<string>();
    names.add(link.appName);
    appNamesByIdentity.set(link.befiterId, names);
  }

  for (const id of PUBLIC_ID_REPAIR_TARGETS) {
    const names = appNamesByIdentity.get(id);
    const hasStore = names?.has("befiter_store") ?? false;
    const hasSocial = Array.from(names ?? []).some((name) =>
      name === "befiter_com" || name.endsWith("befiter.com"),
    );
    if (!hasStore || !hasSocial) {
      throw new Error("A target identity is missing an expected Store or Social app link");
    }
  }

  const mappingByIdentity = new Map<string, string>();
  const publicIds = new Set<string>();
  for (const mapping of mappings) {
    if (!targetSet.has(mapping.befiterId)) {
      throw new Error("Public ID query returned an identity outside the reviewed cohort");
    }
    if (mappingByIdentity.has(mapping.befiterId)) {
      throw new Error("A target identity has duplicate Public ID mappings");
    }
    if (!isValidPublicBefiterId(mapping.publicBefiterId)) {
      throw new Error("A target identity has a malformed Public ID mapping");
    }
    if (publicIds.has(mapping.publicBefiterId)) {
      throw new Error("Two target identities share the same Public ID");
    }
    mappingByIdentity.set(mapping.befiterId, mapping.publicBefiterId);
    publicIds.add(mapping.publicBefiterId);
  }

  return {
    identityCount: identityIds.length,
    appLinkCount: appLinks.length,
    alreadyAssigned: mappingByIdentity.size,
    missing: PUBLIC_ID_REPAIR_TARGETS.length - mappingByIdentity.size,
  };
}
