/**
 * Read fences for experience memory (#1059, migration 0205).
 *
 * Two tables carry a client agent's experience: `agent_experience` (the
 * raw record of one task and its verified outcome) and the client rows of
 * `strategy_memory` (`source = 'client'`, distilled per user and agent
 * role). Both are personal memory, so every read of them is fenced here,
 * in the fence home, and never spelled by hand at the call site
 * (test/fence-literal-gate.unit-spec.ts).
 *
 * Why not `userReadFence` / `scopeFenceSql` directly: their scope-tag arm
 * reads the array `scope` column of the knowledge tables, and
 * `strategy_memory.scope` is 0092's string `'tenant' | 'global'`. Composed
 * there, a user-bound token would match no strategy row at all. These
 * fences take the same user pinning (`pinUserScope`) and the same run
 * condition (`runCondition`) and leave the tag arm out.
 *
 * Pure module — no DB.
 */

import { pinUserScope } from './user-scope';
import { runCondition, type ActingRun } from './run-scope';

interface Fence {
  /** A bare condition (no leading AND), parenthesised where it ORs. */
  clause: string;
  params: Record<string, unknown>;
}

/**
 * The strategy_memory rows Brain's own (inward) strategy lane and the
 * `/v1/admin/strategy` routes read: admin-authored rows only. That is
 * every row before 0205 (`source` NONE, no owner), so these reads return
 * exactly what they returned before; a client row, personal or
 * tenant-shared, never reaches Brain's synthesize prompt or the admin
 * surface.
 */
export function inwardStrategyFence(): Fence {
  return {
    // `!=` rather than `IS NONE OR = 'admin'`: NONE passes either way and
    // 0205's ASSERT admits only 'admin' | 'client', so the row set is the
    // same; one conjunction keeps the read next to the (companyId, status)
    // index plain.
    clause: "(userId IS NONE AND source != 'client')",
    params: {},
  };
}

/**
 * The client strategy_memory rows one reader may see (recall_strategies,
 * #1059 N+1): the pinned user's own rows plus the tenant-shared ones
 * (`userId` NONE, distilled only from experiences shared at write time),
 * optionally narrowed to one agent role. With no user in play, the
 * tenant-shared rows only: personal memory is never mixed in.
 */
export function clientStrategyFence(requestedUserId?: string, agentRole?: string): Fence {
  const userId = pinUserScope(requestedUserId);
  const owner =
    userId === undefined ? 'userId IS NONE' : '(userId IS NONE OR userId = $strategyUserId)';
  const role = agentRole === undefined ? '' : ' AND agentRole = $strategyAgentRole';
  return {
    clause: `(source = 'client' AND ${owner}${role})`,
    params: {
      ...(userId === undefined ? {} : { strategyUserId: userId }),
      ...(agentRole === undefined ? {} : { strategyAgentRole: agentRole }),
    },
  };
}

/**
 * The agent_experience rows one reader may see: the pinned user's own
 * rows plus the ones written with no user, under the run fence (an
 * experience recorded in a run is visible only inside that run, its
 * private slot rows only to that slot). `share` does not widen this: a
 * user's experience shared with the tenant feeds the tenant's strategies,
 * it is not readable verbatim by another user.
 */
export function experienceReadFence(requestedUserId?: string, acting?: ActingRun): Fence {
  const userId = pinUserScope(requestedUserId);
  const run = runCondition(acting);
  const owner =
    userId === undefined ? 'userId IS NONE' : '(userId IS NONE OR userId = $experienceUserId)';
  return {
    clause: `(${owner} AND ${run.clause})`,
    params: { ...(userId === undefined ? {} : { experienceUserId: userId }), ...run.params },
  };
}

/**
 * The rows of experience memory one user owns, for the erasure that
 * removes them (user forget): their experiences, and every strategy_memory
 * row stamped with them. Run-blind, as every forget is. Bound to `$<param>`.
 */
export function experienceOwnerCondition(param = 'u'): string {
  return `userId = $${param}`;
}
