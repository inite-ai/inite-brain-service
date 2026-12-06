/**
 * Per-user memory scope pinning.
 *
 * userId on read/write DTOs is caller-asserted: an M2M credential holds
 * tenant-wide authority and may scope requests to any end-user. A
 * user-bound access token (auth-service token with `org` + `sub`) must
 * NOT — its authority is one user's slice of the tenant. The guard stamps
 * the token's end-user into the ALS request context (authUserId); this
 * helper pins every caller-asserted userId to it at the service entry
 * points, so the enforcement needs no signature threading (same pattern
 * as ABAC row filtering).
 *
 * Pure module — importable from services and pure internals alike.
 */

import { scopeFenceSql } from './scope-visibility';
import { ForbiddenException } from '@nestjs/common';
import { getRequestContext } from '../common/request-context';
import { readSurfaceUserScopeEnabled } from '../common/read-scope-flags';
import { actingRun } from './acting-run';

// The run fence (#1043) is re-exported so a read surface that spells its
// own user clause takes every fence it needs from this one module.
export { runCondition, runFence } from './run-scope';

/**
 * Resolve the effective per-user scope for a request.
 *
 *  - M2M credential (no authUserId): the caller-asserted value passes
 *    through unchanged — tenant-wide authority, pre-existing behavior.
 *  - User-bound token: the token's user wins. An explicit mismatching
 *    assertion is a 403 (attempt to read/write another user's scope);
 *    an omitted one defaults to the token's user, so a user session
 *    always operates on global + own memory, never global-only writes.
 */
export function pinUserScope(requested: string | undefined): string | undefined {
  const authUserId = getRequestContext()?.authUserId;
  if (!authUserId) return pinToRunUser(requested);
  if (requested !== undefined && requested !== authUserId) {
    throw new ForbiddenException(
      'userId does not match the authenticated user scope of this token',
    );
  }
  return authUserId;
}

/**
 * Acting in a run started for a user (#1043), an M2M caller reads and
 * writes as that user: every row written in the run keeps the run's
 * user, so the run can never file one user's scratch as tenant-global
 * memory or under somebody else. A user-bound token never gets here —
 * its runs are its own user's (RunStoreService.actFor).
 */
function pinToRunUser(requested: string | undefined): string | undefined {
  const runUser = actingRun()?.userId;
  if (!runUser) return requested;
  if (requested !== undefined && requested !== runUser) {
    throw new ForbiddenException('userId does not match the user of the run this call acts in');
  }
  return runUser;
}

/**
 * The `knowledge_fact.userId` fence for a read surface: tenant-global
 * rows plus the pinned user's own (the search-lane union), or
 * tenant-global only when no user is in play or READ_SURFACE_USER_SCOPE
 * is cleared. Resolving the user here — not at the MCP edge — is what
 * makes a user-bound token read its own memory on every surface: before,
 * the profile, `why` and memory_diff fenced `userId IS NONE` and a user's
 * token saw an entity with none of the facts it had just written.
 */
export function userReadFence(requested: string | undefined): {
  userId: string | undefined;
  clause: string;
  params: Record<string, unknown>;
} {
  const userId = readSurfaceUserScopeEnabled() ? pinUserScope(requested) : undefined;
  // Trust circles: the scope-tag fence rides along — a circle's rows only
  // for the circle (inert without one unless SCOPE_TAGS_ENABLED).
  const tags = scopeFenceSql(userId, 'readScopeTag');
  return userId === undefined
    ? { userId, clause: `userId IS NONE ${tags.clause}`.trim(), params: { ...tags.params } }
    : {
        userId,
        clause: `(userId IS NONE OR userId = $scopeUserId) ${tags.clause}`.trim(),
        params: { scopeUserId: userId, ...tags.params },
      };
}
