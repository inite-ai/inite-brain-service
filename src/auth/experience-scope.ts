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

// ── client_strategy (0206, #1059 N+1) ───────────────────────────────

/**
 * The client_strategy rows one reader may see (recall_strategies,
 * rate_strategy): the pinned user's own strategies plus the tenant-shared
 * ones (`userId` NONE), optionally narrowed to one agent role. With no
 * user in play, the tenant-shared rows only: personal memory is never
 * mixed in. client_strategy has no `source` column (it holds client rows
 * only) and no run column (a strategy is distilled from durable
 * experiences only), so this is the user fence and nothing else.
 */
export function clientStrategyReadFence(requestedUserId?: string, agentRole?: string): Fence {
  const userId = pinUserScope(requestedUserId);
  const owner =
    userId === undefined ? 'userId IS NONE' : '(userId IS NONE OR userId = $csReaderId)';
  const role = agentRole === undefined ? '' : ' AND agentRole = $csAgentRole';
  return {
    clause: `(${owner}${role})`,
    params: {
      ...(userId === undefined ? {} : { csReaderId: userId }),
      ...(agentRole === undefined ? {} : { csAgentRole: agentRole }),
    },
  };
}

/**
 * The client_strategy rows of exactly one owner: a user's own strategies
 * (`owner` set), or the tenant-shared ones (`owner` undefined). The
 * distiller's merge neighbours: a user's experience merges only into that
 * user's strategies, a shared experience only into a shared one, so the
 * user fence holds on the write side too. No pinning: a background pass
 * acts for the owner of the experiences it read.
 */
export function clientStrategyOwnedBy(owner: string | undefined): Fence {
  return owner === undefined
    ? { clause: 'userId IS NONE', params: {} }
    : { clause: 'userId = $csOwner', params: { csOwner: owner } };
}

/**
 * The tenant-shared client strategies that cite any of the experiences
 * bound to `$<param>` (as evidence or as the text's source), for the user
 * forget recompute: what remains of each once the forgotten user's
 * experiences are gone decides whether it survives.
 */
export function sharedStrategiesCiting(param = 'xs'): string {
  return (
    `userId IS NONE AND (sourceExperienceIds CONTAINSANY $${param}` +
    ` OR textExperienceIds CONTAINSANY $${param})`
  );
}

/**
 * The agent_experience rows the distill pass may read: verified
 * (`verifiedBy` other than 'none'), not yet distilled, durable (a run's
 * experience stays in its run), and with an owner the strategy can go to —
 * a user's own experience, or one shared with the tenant. An experience
 * recorded by a tenant-wide credential with no user and not shared has no
 * one to learn from it, so it is stored and never distilled.
 */
export function distillableExperienceCondition(): string {
  const durable = runCondition().clause;
  return (
    `verifiedBy != 'none' AND distilledAt IS NONE AND ${durable}` +
    ` AND (share = 'tenant' OR userId IS NOT NONE)`
  );
}

/**
 * Narrows the distillable experiences to the ones one harness taker may
 * read: a user-bound taker its own private experiences, a tenant-wide
 * taker the ones shared with the tenant. A user's private experience is
 * never handed to another user's agent or to a tenant-wide one.
 */
export function distillTakerCondition(userId: string | undefined): Fence {
  return userId === undefined
    ? { clause: "share = 'tenant'", params: {} }
    : { clause: "(share != 'tenant' AND userId = $dtUser)", params: { dtUser: userId } };
}
