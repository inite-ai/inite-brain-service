import type { Surreal } from 'surrealdb';
import type { TxBuilder } from '../db/surreal.service';

/**
 * Forget reaches the communities (#1101). A community's label, summary and
 * summary embedding are model-written text ABOUT its members, so a
 * community that held a forgotten entity still says what the entity was
 * after the entity itself is gone: on co_admin an eval person's community
 * kept serving "tier gold → platinum" through list_communities and the
 * community lane while get_entity_profile said not found.
 *
 * The community goes whole, with every member edge — the same rule the
 * scene leg applies to a mixed-subject scene. Rewriting the summary
 * without the member would be a model call inside a synchronous forget;
 * instead the build signature is dropped, so the next build pass
 * recomputes the surviving members' communities from the graph.
 *
 * Every delete is by pre-collected ids (LET-select → DELETE $ids): a
 * DELETE whose WHERE is planned through an index is a silent no-op on
 * SurrealDB 3.2.4, the trap the rest of the forget cascade documents.
 */

/**
 * The leg inside the entity-forget transaction. Needs `$ent` (the entity
 * record) bound; leaves `$communitiesDel` for the caller's result row.
 */
export function addCommunityForgetLeg(tx: TxBuilder): void {
  tx.add(`LET $communityIds = (SELECT VALUE in FROM community_member WHERE out = $ent)`);
  tx.add(
    `LET $communityMemberIds = (SELECT VALUE id FROM community_member WHERE in INSIDE $communityIds)`,
  );
  tx.add(`DELETE $communityMemberIds`);
  tx.add(`LET $communitiesDel = (DELETE $communityIds RETURN BEFORE)`);
  tx.add(`DELETE community_build_state`);
}

/**
 * The same for a forgotten user's entities, by their ids (the caller owns
 * the user fence); runs before those entities are deleted, since the
 * member edges point at them. Returns how many communities went.
 */
export async function forgetCommunitiesOf(
  db: Pick<Surreal, 'query'>,
  entityIds: unknown[] | undefined,
): Promise<number> {
  if (!entityIds?.length) return 0;
  const [, , , deleted] = await db.query<[unknown, unknown, unknown, unknown[]]>(
    `LET $communityIds = (SELECT VALUE in FROM community_member WHERE out INSIDE $ents);
     LET $communityMemberIds = (SELECT VALUE id FROM community_member WHERE in INSIDE $communityIds);
     DELETE $communityMemberIds;
     DELETE $communityIds RETURN BEFORE;`,
    { ents: entityIds },
  );
  const count = Array.isArray(deleted) ? deleted.length : 0;
  if (count > 0) await db.query(`DELETE community_build_state`);
  return count;
}
