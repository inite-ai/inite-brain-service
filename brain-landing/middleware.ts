import { NextResponse, type NextRequest } from 'next/server'
import { jwtVerify, createRemoteJWKSet } from 'jose'
import { refreshAccessToken, setSessionCookies } from '@/lib/token-refresh'
import { acceptedIssuers } from '@/lib/auth-issuer'
import { claimsToBeDemo, isAdminFromToken, isDemoToken, isLiveSession } from '@/lib/token-claims'

/**
 * Edge guard for /(en|ru)/admin/** and /(en|ru)/app/**.
 *
 * Strategy: lightweight JWT verify on the edge (signature + audience).
 *   - /admin/**: requires a token whose `isAdmin` is true.
 *   - /app/**:   requires any valid token (the end-user product shell).
 * This is the outer line only. What a session may open is decided by the
 * access policy, asked by each page itself and by each BFF route
 * (lib/access.ts); this guard sends a visitor with no session to sign in
 * and renews an expired one before the page runs.
 * On a missing/invalid (or non-admin, for /admin) token we redirect
 * into the OAuth init flow (`/api/auth/login?return_url=...`). The init
 * endpoint generates PKCE and bounces the user to auth.inite.ai.
 *
 * ADMIN_DEV_BYPASS=1 short-circuits the JWT check entirely. Never
 * enable in production.
 */

const ADMIN_PATH_RE = /^\/(en|ru)?\/?admin(\/|$)/
const APP_PATH_RE = /^\/(en|ru)?\/?app(\/|$)/

const AUTH_DOMAIN =
  process.env.AUTH_SERVICE_URL ||
  process.env.NEXT_PUBLIC_AUTH_SERVICE_URL ||
  'https://auth.inite.ai'

const EXPECTED_AUDIENCE =
  process.env.OAUTH_CLIENT_ID ||
  process.env.NEXT_PUBLIC_OAUTH_CLIENT_ID ||
  'brain-landing'

const JWKS = createRemoteJWKSet(new URL('/.well-known/jwks.json', AUTH_DOMAIN))

function appOrigin(req: NextRequest): string {
  if (process.env.NEXT_PUBLIC_APP_URL) return process.env.NEXT_PUBLIC_APP_URL
  const host =
    req.headers.get('x-forwarded-host') || req.headers.get('host')
  const proto = req.headers.get('x-forwarded-proto') || 'https'
  return host ? `${proto}://${host}` : 'https://brain.inite.ai'
}

function loginRedirect(req: NextRequest): NextResponse {
  const returnUrl = `${req.nextUrl.pathname}${req.nextUrl.search}`
  const url = new URL('/api/auth/login', appOrigin(req))
  url.searchParams.set('return_url', returnUrl)
  return NextResponse.redirect(url)
}

async function verifyToken(
  token: string,
): Promise<{ valid: boolean; isAdmin: boolean; demo: boolean }> {
  try {
    const { payload } = await jwtVerify(token, JWKS, {
      audience: EXPECTED_AUDIENCE,
      issuer: acceptedIssuers(),
      algorithms: ['RS256'],
    })
    // `platform_role` only; a demo persona or demo-tenant token is never an admin.
    // A demo token is a session for 30 minutes from its `iat`, not for its `exp`.
    return {
      valid: isLiveSession(payload),
      isAdmin: isAdminFromToken(payload),
      demo: isDemoToken(payload),
    }
  } catch {
    return { valid: false, isAdmin: false, demo: claimsToBeDemo(token) }
  }
}

export async function middleware(req: NextRequest) {
  const pathname = req.nextUrl.pathname

  const isAdminPath = ADMIN_PATH_RE.test(pathname)
  const isAppPath = APP_PATH_RE.test(pathname)
  if (!isAdminPath && !isAppPath) {
    return NextResponse.next()
  }

  // Dev escape hatch — fails closed in production (mirrors devBypass in
  // lib/server-auth.ts) so a leaked flag can't disable the edge guard.
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env.ADMIN_DEV_BYPASS === '1'
  ) {
    return NextResponse.next()
  }

  const token = req.cookies.get('access_token')?.value
  const current = token
    ? await verifyToken(token)
    : { valid: false, isAdmin: false, demo: false }
  const refreshToken = req.cookies.get('refresh_token')?.value
  if (current.demo) {
    // A demo session is never an admin and is never renewed: a refresh token
    // found beside it is dropped, not presented to auth.
    const res = current.valid && !isAdminPath ? NextResponse.next() : loginRedirect(req)
    if (refreshToken) res.cookies.set('refresh_token', '', { path: '/', maxAge: 0 })
    return res
  }
  if (current.valid) {
    // /app/** needs any valid session; /admin/** additionally needs admin.
    return isAdminPath && !current.isAdmin ? loginRedirect(req) : NextResponse.next()
  }

  // The access token is gone or expired; the refresh token outlives it
  // by a week. Renew silently and carry the new cookies on this very
  // response, so the page loads instead of bouncing to a consent screen.
  const renewed = refreshToken ? await refreshAccessToken(refreshToken) : null
  if (!renewed) return loginRedirect(req)
  const fresh = await verifyToken(renewed.access_token)
  // A renewal never starts a demo session: only the demo door does.
  if (!fresh.valid || fresh.demo || (isAdminPath && !fresh.isAdmin)) {
    return loginRedirect(req)
  }
  // The page's own gate (lib/access.ts) reads this request's cookie and a
  // server component cannot renew, so the fresh token rides the request on
  // to the page as well as back to the browser.
  req.cookies.set('access_token', renewed.access_token)
  const res = NextResponse.next({ request: { headers: req.headers } })
  setSessionCookies(res, renewed)
  return res
}

export const config = {
  matcher: [
    '/admin/:path*',
    '/en/admin/:path*',
    '/ru/admin/:path*',
    '/app/:path*',
    '/en/app/:path*',
    '/ru/app/:path*',
  ],
}
