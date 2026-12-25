import { NextRequest, NextResponse } from 'next/server'
import { extractAccessToken } from '@/lib/server-auth'
import { access, type Asked, type Scope } from '@/lib/access'
import type { Section } from '@/lib/access-policy'
import { brainFetch, USER_SCOPE } from '@/lib/brain-api'
import { extractProxyPath, collectQuery, isPathAllowed, sectionOfPath } from '@/lib/bff-proxy'

/**
 * /api/app/proxy/[...path] — end-user BFF for the brain backend.
 *
 * Sibling of `/api/admin/proxy` but for the product UI under
 * `/[lang]/app/**`. Guard rails:
 *
 *   1. Tenancy fail-closed (`BRAIN_APP_ENABLED`). brain derives the
 *      tenant (companyId) from the *service* credential, not the end
 *      user (src/auth/api-key.guard.ts), so every authenticated user
 *      maps to the single company this brain-landing instance is bound
 *      to. Until per-user companyId propagation exists, the end-user
 *      surface is only safe on a single-company deployment — so it is
 *      OFF unless the operator explicitly opts in, asserting that.
 *   2. The access policy (lib/access.ts `access.route`): the caller's role in
 *      the organisation their token names must hold the section the path
 *      belongs to, for reading or for writing. Being signed in is not
 *      enough: a storefront customer, a custom role and a token that
 *      names no organisation hold nothing here.
 *   3. A tight, segment-anchored allow-list of user-facing endpoints.
 *      No `v1/admin/*` path is reachable; `/forget` is denied outright.
 *   4. Writes by people are additionally a deployment's choice: the
 *      operator always, a role the policy lets write only when
 *      `BRAIN_APP_ALLOW_USER_WRITES=1`.
 *   5. The M2M token is minted with USER_SCOPE (`brain:read
 *      brain:write`) — no admin, no PII. PII predicates come back
 *      redacted.
 *   6. The internal debug `__trace` is forwarded only for admins.
 *   7. A demo session (`/api/auth/demo`) gets nothing here: writes are
 *      403 `demo_read_only`, reads go to `/api/app/demo` instead.
 */

const ROUTE_PREFIX = '/api/app/proxy/'

// The paths offered, each with the workspace section it belongs to.
const SECTION_OF: ReadonlyArray<readonly [string, Section]> = [
  // Self-serve credentials. Listing is a read: the backend shows a
  // user-bound caller only its own keys, and never a secret or a hash.
  ['v1/keys', 'keys'],
  ['v1/search', 'memory'],
  ['v1/synthesize', 'memory'],
  ['v1/entities/', 'memory'],
  ['v1/communities', 'memory'],
  // The episodic and semantic planes: scenes (what happened, together,
  // when) and the beliefs promoted from them. Both read surfaces fence
  // by the token's own user on the brain side.
  ['v1/scenes', 'memory'],
  ['v1/beliefs', 'memory'],
  ['v1/ingest/fact', 'memory'],
  ['v1/ingest/mention', 'memory'],
  ['v1/ingest/link', 'memory'],
  ['v1/facts/', 'memory'],
  ['v1/stats', 'usage'],
  ['health', 'memory'],
]

// Paths where any method but GET/HEAD changes something. Elsewhere a POST
// asks a question (search, synthesize) and is a read.
const WRITE_PREFIXES = [
  // Issuing and revoking. Held to the same bar as writing memory on
  // purpose: a key carries `brain:write`, so handing one out delegates
  // exactly the authority a writer holds.
  'v1/keys',
  'v1/ingest/fact',
  'v1/ingest/mention',
  'v1/ingest/link',
  'v1/facts/',
]

// Denied even though a broader allow prefix would otherwise sweep them
// in. `v1/entities/` is needed for profiles/timeline/connections but
// must never expose the admin-only GDPR erase.
const DENIED_SUFFIXES = ['/forget']

function appEnabled(): boolean {
  return process.env.BRAIN_APP_ENABLED === '1'
}

const subpathOf = (request: NextRequest): string =>
  extractProxyPath(request, ROUTE_PREFIX).join('/')

function isWrite(request: NextRequest, subpath: string): boolean {
  const writing = request.method !== 'GET' && request.method !== 'HEAD'
  return writing && isPathAllowed(subpath, { allow: WRITE_PREFIXES })
}

/** The workspace section a request's path belongs to, and whether it reads or writes it. */
function asked(request: NextRequest): Asked | null {
  const subpath = subpathOf(request)
  const section = sectionOfPath(subpath, SECTION_OF, DENIED_SUFFIXES)
  return section ? { section, action: isWrite(request, subpath) ? 'write' : 'read' } : null
}

/** Whether this deployment lets people, not only its operator, write. */
function writesOpen(scope: Scope): boolean {
  return scope.operator || process.env.BRAIN_APP_ALLOW_USER_WRITES === '1'
}

async function forward(scope: Scope, request: NextRequest): Promise<NextResponse> {
  const session = scope.session
  if (!appEnabled()) {
    return NextResponse.json(
      {
        error:
          'end-user app is disabled on this deployment (set BRAIN_APP_ENABLED=1 for single-company instances)',
      },
      { status: 403 },
    )
  }

  const subpath = subpathOf(request)
  const writing = request.method !== 'GET' && request.method !== 'HEAD'
  if (isWrite(request, subpath) && !writesOpen(scope)) {
    return NextResponse.json(
      { error: 'write access requires an admin or BRAIN_APP_ALLOW_USER_WRITES=1' },
      { status: 403 },
    )
  }

  const query = collectQuery(request)
  const body = writing
    ? await request.json().catch(() => undefined)
    : undefined

  // ?debug=1 → forward X-Brain-Debug:1 so the backend returns the
  // per-request __trace span buffer. The trace exposes internal
  // pipeline timings/IDs, so it is forwarded for admins only.
  const wantsDebug = query.debug === '1'
  if (wantsDebug) delete query.debug
  const forwardDebug = wantsDebug && session.isAdmin

  // Ride the user's identity downstream via token exchange: brain then
  // scopes memory to org (tenant) + sub (this user) instead of the
  // anonymous service identity. A real session carries a token; dev-bypass
  // sessions have none and keep the M2M operator path (local dev only —
  // dev-bypass is disabled in production).
  const userToken = await extractAccessToken(request)
  const hasUserIdentity = Boolean(userToken)

  // Pin the backend userId to the SESSION user on the authenticated
  // end-user path. `userId` on brain read/write DTOs is caller-asserted,
  // so a client must not be able to reach another user's slice by passing
  // ?userId= or a userId in the body. Override any client-supplied value
  // with the session's own id (both surfaces). We only rewrite a userId
  // the client actually sent — never inject one — so endpoints whose DTO
  // has no userId field (e.g. ingest/link) aren't tripped by the backend's
  // forbidNonWhitelisted validation. Omitted userIds are scoped to the
  // session user by the backend's pinUserScope on the exchanged token; the
  // fail-closed exchange below guarantees that token is always present.
  if (hasUserIdentity) {
    if ('userId' in query) query.userId = session.userId
    if (body && typeof body === 'object' && !Array.isArray(body) && 'userId' in body) {
      ;(body as Record<string, unknown>).userId = session.userId
    }
  }

  const res = await brainFetch(`/${subpath}`, {
    method: request.method as 'GET' | 'POST' | 'PUT' | 'DELETE',
    body,
    query,
    scope: USER_SCOPE,
    userToken,
    // Fail closed: if the identity-preserving exchange fails for a real
    // end-user session, deny (403) instead of falling back to the
    // tenant-wide M2M credential (which the backend would let assert ANY
    // userId). Only the user-less dev-bypass/system path may ride M2M.
    requireUserIdentity: hasUserIdentity,
    headers: forwardDebug ? { 'X-Brain-Debug': '1' } : undefined,
  })

  return NextResponse.json(res.data ?? { error: res.error, code: res.code }, {
    status: res.status || (res.ok ? 200 : 502),
  })
}

export const GET = access.route(asked, forward)
export const POST = access.route(asked, forward)
export const PUT = access.route(asked, forward)
export const DELETE = access.route(asked, forward)
