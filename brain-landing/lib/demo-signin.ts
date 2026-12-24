import 'server-only'
import { NextRequest, NextResponse } from 'next/server'
import { clientIp, minuteBuckets } from './demo-bucket'
import {
  DEMO_GRANT_TYPE,
  DEMO_SESSION_COOKIE,
  DEMO_SESSION_TTL_S,
  DEMO_SUBJECT_TOKEN_TYPE,
  demoEnabled,
  demoPersona,
} from './demo-tenant'
import { isDemoTenantToken, verifyAccessToken } from './jwt-verify'

/**
 * `POST /api/auth/demo?persona=owner|manager|staff&return_to=/en/app/demo`
 *
 * The demo button is a form on the landing's own page. Only a POST that a
 * page of this origin sent signs anyone in: any other method is 405
 * (`Allow: POST`), a POST from another site or from no page is 403. Both
 * are answered before the bucket and before auth is asked, and set no
 * cookie, so a link, a crawler that follows one and a cross-site form sign
 * nobody in.
 *
 * The landing's own version of @inite/auth's demo door (this repo is
 * public and takes no private package). Server-side, as the brain-landing
 * confidential client, it asks auth.inite.ai for a demo persona of
 * «Atlântica Group (demo)» (RFC 8693, subject `demo:<persona>`), checks the
 * answer is a demo token of the demo tenant, and signs the visitor in with
 * it:
 *   - the access cookie only. No refresh token is stored, whatever auth
 *     answers, and whatever refresh token the browser held is cleared, so
 *     nothing can bring an earlier session back or outlive the demo;
 *   - `demo_session=<end, Unix seconds>`, readable, for the banner.
 * The session ends DEMO_SESSION_TTL_S after the token's `iat` (or with the
 * token, if that is sooner): the cookies last that long and
 * `verifyAccessToken` stops reading the token then.
 *
 * Off unless DEMO_ENABLED=1 (then a 404). In front of the grant sits a
 * per-visitor bucket: 5 a minute per address, 30 a minute for the whole
 * process (auth's own per-client limit).
 */

const AUTH_SERVICE_URL =
  process.env.AUTH_SERVICE_URL ||
  process.env.NEXT_PUBLIC_AUTH_SERVICE_URL ||
  'https://auth.inite.ai'

const CLIENT_ID =
  process.env.OAUTH_CLIENT_ID ||
  process.env.NEXT_PUBLIC_OAUTH_CLIENT_ID ||
  'brain-landing'

const DOOR_PATH = '/api/auth/demo'

const buckets = minuteBuckets(5, 30)

function appOrigin(request: NextRequest): string {
  if (process.env.NEXT_PUBLIC_APP_URL) return process.env.NEXT_PUBLIC_APP_URL
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host')
  const proto = request.headers.get('x-forwarded-proto') || 'https'
  return host ? `${proto}://${host}` : 'https://brain.inite.ai'
}

/**
 * Did a page of this site send the request? `Sec-Fetch-Site` is the
 * browser's own word on it, so it decides when present; without it,
 * `Origin` must be this site's. A request that says neither is not from a
 * page: every current browser sends at least one of them on a POST.
 */
function fromOwnPage(request: NextRequest): boolean {
  const site = request.headers.get('sec-fetch-site')
  if (site) return site === 'same-origin'
  const from = request.headers.get('origin')
  if (!from) return false
  try {
    return from === new URL(appOrigin(request)).origin
  } catch {
    return false
  }
}

/** Where the demo opens. Never the door itself: it answers a GET with 405. */
function landing(asked: string | null, fallback: string): string {
  const path = safeReturnPath(asked)
  if (!path) return fallback
  const pathname = new URL(path, 'http://x').pathname.replace(/\/+$/, '')
  return pathname === DOOR_PATH ? fallback : path
}

/** The form's fields, when the query did not carry them. */
async function formFields(request: NextRequest): Promise<URLSearchParams> {
  const out = new URLSearchParams()
  const type = request.headers.get('content-type') ?? ''
  if (!type.includes('application/x-www-form-urlencoded')) return out
  const text = await request.text().catch(() => '')
  return text.length > 2048 ? out : new URLSearchParams(text)
}

/** A same-origin path, or null. */
export function safeReturnPath(raw: string | null): string | null {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null
  return raw
}

function failTo(request: NextRequest, returnTo: string, reason: string): NextResponse {
  const url = new URL(returnTo, appOrigin(request))
  url.searchParams.set('auth_error', reason)
  // 303: the form's POST lands on the page as a GET.
  return NextResponse.redirect(url, 303)
}

async function requestDemoToken(
  persona: string,
): Promise<{ accessToken: string; expiresIn: number } | null> {
  const secret = process.env.OAUTH_CLIENT_SECRET || ''
  if (!secret) {
    console.error('[demo] OAUTH_CLIENT_SECRET is not configured')
    return null
  }
  let res: Response
  try {
    res = await fetch(`${AUTH_SERVICE_URL}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: DEMO_GRANT_TYPE,
        subject_token_type: DEMO_SUBJECT_TOKEN_TYPE,
        subject_token: `demo:${persona}`,
        client_id: CLIENT_ID,
        client_secret: secret,
      }),
    })
  } catch {
    console.error('[demo] demo grant: auth unreachable')
    return null
  }
  if (!res.ok) {
    console.error('[demo] demo grant refused:', res.status)
    return null
  }
  const body = (await res.json().catch(() => null)) as {
    access_token?: string
    expires_in?: number
  } | null
  if (!body?.access_token) return null
  const said = body.expires_in
  return {
    accessToken: body.access_token,
    expiresIn: typeof said === 'number' && said > 0 ? said : DEMO_SESSION_TTL_S,
  }
}

export async function demoSignIn(request: NextRequest): Promise<NextResponse> {
  if (!demoEnabled()) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  if (request.method !== 'POST') {
    return NextResponse.json(
      { error: 'method_not_allowed' },
      { status: 405, headers: { Allow: 'POST' } },
    )
  }
  if (!fromOwnPage(request)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })

  // The form's action carries the fields; its body is read only when it does not.
  const query = request.nextUrl.searchParams
  const body = query.has('persona') ? new URLSearchParams() : await formFields(request)
  const field = (name: string) => query.get(name) ?? body.get(name)
  const lang = field('lang') === 'ru' ? 'ru' : 'en'
  const returnTo = landing(field('return_to') ?? field('returnTo'), `/${lang}/app/demo`)
  const persona = demoPersona(field('persona') ?? 'owner')
  if (!persona) return NextResponse.json({ error: 'invalid_persona' }, { status: 400 })

  const retry = buckets.take(clientIp(request.headers))
  if (retry) {
    return NextResponse.json(
      { error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': String(retry) } },
    )
  }

  const grant = await requestDemoToken(persona)
  if (!grant) return failTo(request, returnTo, 'demo_unavailable')
  // Only a demo token of the demo tenant signs a visitor in through this
  // door: anything else auth might answer is refused, not trusted.
  const verified = await verifyAccessToken(grant.accessToken)
  if (!verified || !isDemoTenantToken(verified)) {
    console.error('[demo] the grant did not return a demo token of the demo tenant')
    return failTo(request, returnTo, 'demo_unavailable')
  }

  // The session ends when the landing stops reading the token
  // (DEMO_SESSION_TTL_S from its `iat`) or when the token itself does,
  // whichever is first. `verifyAccessToken` has just checked the `iat`.
  const nowS = Math.floor(Date.now() / 1000)
  const iat = typeof verified.iat === 'number' ? verified.iat : nowS
  const expiresIn = Math.max(1, Math.min(grant.expiresIn, iat + DEMO_SESSION_TTL_S - nowS))

  const secure = process.env.NODE_ENV === 'production'
  // 303: the form's POST lands on the page as a GET.
  const res = NextResponse.redirect(new URL(returnTo, appOrigin(request)), 303)
  res.cookies.set('access_token', grant.accessToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: expiresIn,
  })
  res.cookies.set('refresh_token', '', { path: '/', maxAge: 0 })
  res.cookies.set(DEMO_SESSION_COOKIE, String(nowS + expiresIn), {
    httpOnly: false,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: expiresIn,
  })
  return res
}
