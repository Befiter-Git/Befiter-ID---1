import type { PoolClient } from "pg";
import {
  allocatePublicBefiterId,
  isValidPublicBefiterId,
} from "./public-befiter-id";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PublicIdAssignmentResult {
  targetCount: number;
  assigned: number;
  alreadyAssigned: number;
}

/**
 * Assign IDs to an explicit, preflighted cohort inside the caller's transaction.
 * This function inserts only into public_befiter_ids; it never changes identities
 * or app links. Re-running it for the same cohort returns the existing mappings.
 */
export async function assignPublicIdsForIdentities(
  client: Pick<PoolClient, "query">,
  identityIds: string[],
  generate?: () => string,
): Promise<PublicIdAssignmentResult> {
  if (new Set(identityIds).size !== identityIds.length) {
    throw new Error("Public ID cohort contains duplicate identity UUIDs");
  }
  if (identityIds.some((id) => !UUID_PATTERN.test(id))) {
    throw new Error("Public ID cohort contains a non-UUID identity reference");
  }

  let assigned = 0;
  let alreadyAssigned = 0;

  for (const identityId of identityIds) {
    const result = await allocatePublicBefiterId({
      findExisting: async () => {
        const existing = await client.query(
          "SELECT public_befiter_id FROM public_befiter_ids WHERE befiter_id = $1 LIMIT 1",
          [identityId],
        );
        const value = existing.rows[0]?.public_befiter_id;
        if (value == null) return null;
        const publicBefiterId = String(value);
        if (!isValidPublicBefiterId(publicBefiterId)) {
          throw new Error("Existing Public BeFiter ID has an invalid format");
        }
        return publicBefiterId;
      },
      tryReserve: async (candidate) => {
        if (!isValidPublicBefiterId(candidate)) {
          throw new Error("Public BeFiter ID generator returned an invalid format");
        }
        const inserted = await client.query(
          `INSERT INTO public_befiter_ids (public_befiter_id, befiter_id)
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING
           RETURNING public_befiter_id`,
          [candidate, identityId],
        );
        const value = inserted.rows[0]?.public_befiter_id;
        return value == null ? null : String(value);
      },
      generate,
    });

    if (result.assigned) assigned += 1;
    else alreadyAssigned += 1;
  }

  return {
    targetCount: identityIds.length,
    assigned,
    alreadyAssigned,
  };
}
