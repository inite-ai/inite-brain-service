// Hard server-only gate. Importing this file from a 'use client'
// component fails the Next.js build — server-only's module
// initialisation throws under client bundling. Prevents the M2M
// admin credentials in here from ever being bundled into JS sent
// to the browser.
import 'server-only'
import { cookies } from 'next/headers'
import { NextRequest, NextResponse } from 'next/server'
import { verifyAccessToken, isAdminFromToken, type VerifiedToken } from './jwt-verify'
import { claimsToBeDemo, isDemoToken } from './token-claims'
import { renewSession, setSessionCookies, type RefreshedTokens } from './token-refresh'

/**
 * A verified session: any authenticated OAuth user. What the person may
 * open is not decided here; lib/access.ts asks the access policy
 * (lib/access-policy.ts) with the two claims carried below.
 */
export interface UserSession {
  userId: string
  email: string | null
  /** The platform's operator (`platform_role: "superadmin"`), never an organisation role. */
  isAdmin: boolean
  /**
   * A demo persona (auth's demo grant, `/api/auth/demo`): read-only, never
   * an admin, and it reads only the demo workspace (`/api/app/demo`).
   */
  demo: boolean
  /** The organisation the token names (`org`, the engine's tenant), or null. */
  orgId: string | null
  /** The person's role in that one organisation (`org_role`), or null. */
  orgRole: string | null
}

// Sentinel value used by dev-bypass + reused by /api/auth/me.
const DEV_BYPASS_SESSION: UserSession = {
  userId: 'dev-bypass',
  email: 'dev@local',
  isAdmin: true,
  demo: false,
  orgId: 'dev-bypass',
  orgRole: 'owner',
}

export async function extractAccessToken(
  request: NextRequest,
): Promise<string | null> {
  const auth = request.headers.get('authorization')
  if (auth?.startsWith('Bearer ')) return auth.slice(7)
  return request.cookies.get('access_token')?.value ?? null
}

/**
 * Dev escape hatch. When `ADMIN_DEV_BYPASS=1` is set, all requests are
 * treated as an admin synthetic user. Fails closed in production: the
 * bypass is ignored when NODE_ENV==='production' regardless of the flag,
 * so a leaked/copied env var can't expose the full-scope admin BFF.
 */
function devBypass(): UserSession | null {
  if (process.env.NODE_ENV === 'production') return null
  if (process.env.ADMIN_DEV_BYPASS !== '1') return null
  return DEV_BYPASS_SESSION
}

/**
 * The verified token of a request — the one it carries, or, when that is
 * missing or no longer valid, the one a silent refresh just minted (the
 * renewed cookies are reported so the wrapper can set them on the
 * response). Null when neither exists.
 */
async function verifiedSession(request: NextRequest): Promise<{
  decoded: NonNullable<Awaited<ReturnType<typeof verifyAccessToken>>>
  renewed: RefreshedTokens | null
} | null> {
  const token = await extractAccessToken(request)
  const decoded = token ? await verifyAccessToken(token) : null
  if (decoded) return { decoded, renewed: null }
  // A bearer header is the caller's own credential — never refreshed.
  if (request.headers.get('authorization')?.startsWith('Bearer ')) return null
  // A demo session is never renewed: it ends, and the visitor opens it again.
  if (claimsToBeDemo(token)) return null
  const renewed = await renewSession(request)
  if (!renewed) return null
  const fresh = await verifyAccessToken(renewed.access_token)
  // Nor does a renewal ever start one: only the demo door does.
  return fresh && !isDemoToken(fresh) ? { decoded: fresh, renewed } : null
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null

/** The session a verified token makes. */
function sessionOf(decoded: VerifiedToken): UserSession {
  return {
    userId: decoded.sub,
    email: (decoded.email as string) ?? null,
    // A demo persona is never an admin, whatever its token says.
    isAdmin: isAdminFromToken(decoded),
    demo: isDemoToken(decoded),
    orgId: text(decoded.org) ?? text(decoded.org_id),
    orgRole: text(decoded.org_role),
  }
}

/**
 * A session for any valid OAuth token (audience='brain-landing'). The
 * dev-bypass still applies so local development without auth works.
 */
async function getUserSessionWithRenewal(
  request: NextRequest,
): Promise<{ session: UserSession; renewed: RefreshedTokens | null } | null> {
  const bypass = devBypass()
  if (bypass) return { session: bypass, renewed: null }

  const verified = await verifiedSession(request)
  if (!verified) return null
  const { decoded, renewed } = verified

  return { session: sessionOf(decoded), renewed }
}

/**
 * The session of a page render, from the request's cookies. Never renews:
 * a server component cannot set a cookie, so the edge guard (middleware.ts)
 * renews before the page runs and hands the fresh token on in the request.
 */
export async function pageSession(): Promise<UserSession | null> {
  const bypass = devBypass()
  if (bypass) return bypass
  const token = (await cookies()).get('access_token')?.value
  const decoded = token ? await verifyAccessToken(token) : null
  return decoded ? sessionOf(decoded) : null
}

/** A handler's response, carrying the renewed session cookies when a
 *  silent refresh ran for this request. */
function withRenewedCookies(res: NextResponse, renewed: RefreshedTokens | null): NextResponse {
  if (renewed) setSessionCookies(res, renewed)
  return res
}

/**
 * Wraps a Next.js API handler that answers with or without a session
 * (`/api/auth/me`, and under every guard of lib/access.ts): the handler
 * gets the session or null and always runs. The point is the cookies: a session getter that renews without
 * a wrapper rotates the refresh token at the provider and then DROPS
 * the new one, so the browser keeps a revoked token and the next renewal
 * is read as theft (the provider revokes the whole family). Every route
 * that can renew must go through a wrapper that sets what was renewed.
 */
export function withSession(
  handler: (
    session: UserSession | null,
    request: NextRequest,
  ) => Promise<NextResponse>,
) {
  return async (request: NextRequest): Promise<NextResponse> => {
    const resolved = await getUserSessionWithRenewal(request)
    return withRenewedCookies(
      await handler(resolved?.session ?? null, request),
      resolved?.renewed ?? null,
    )
  }
}
