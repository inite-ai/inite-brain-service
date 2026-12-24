/**
 * `/api/auth/demo`: only a same-origin POST opens the door (405 to any
 * other method, 403 to a POST from elsewhere, both before the bucket and
 * the grant, with no cookie). The demo grant is made server-side, behind a
 * per-visitor bucket; only a demo token of the demo tenant signs a visitor
 * in, with the access cookie only (no refresh token) and the readable
 * demo_session cookie, for 30 minutes from the token's `iat`. Off unless
 * DEMO_ENABLED=1.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('server-only', () => ({}))

const DEMO_ORG = 'a7a71c00-de00-4000-8000-000000000001'
vi.mock('@/lib/jwt-verify', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/jwt-verify')>()
  return {
    ...real,
    verifyAccessToken: vi.fn(async (token: string) => {
      if (token === 'DEMO-TOKEN') {
        return { sub: 'ana', demo: true, org_id: DEMO_ORG, org_role: 'owner', iat: issuedAt() }
      }
      if (token === 'OTHER-ORG-DEMO') return { sub: 'x', demo: true, org_id: 'acme' }
      if (token === 'REAL-TOKEN') return { sub: 'mike', roles: ['admin'] }
      return null
    }),
  }
})

process.env.OAUTH_CLIENT_SECRET = 'test-secret'
process.env.OAUTH_CLIENT_ID = 'brain-landing'
process.env.AUTH_SERVICE_URL = 'https://auth.test'
process.env.NEXT_PUBLIC_APP_URL = 'https://brain.test'

let route: typeof import('@/app/api/auth/demo/route')
let issued = 'DEMO-TOKEN'
/** Seconds ago the demo token was issued. */
let tokenAge = 0
function issuedAt(): number {
  return Math.floor(Date.now() / 1000) - tokenAge
}
let grantBodies: URLSearchParams[] = []

beforeAll(async () => {
  route = await import('@/app/api/auth/demo/route')
})

beforeEach(() => {
  process.env.DEMO_ENABLED = '1'
  issued = 'DEMO-TOKEN'
  tokenAge = 0
  grantBodies = []
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).includes('/oauth/token')) throw new Error(`unexpected fetch ${String(url)}`)
    grantBodies.push(new URLSearchParams(String(init?.body ?? '')))
    // Auth signs for two hours and may send a refresh token; neither is taken.
    const tokens = { access_token: issued, refresh_token: 'DEMO-REFRESH', expires_in: 7200 }
    return new Response(JSON.stringify(tokens), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch
})

let ipSeq = 0
let methodSeq = 0
/** The demo button's request: a POST from a page of the site. */
function req(
  query: string,
  ip = `10.0.0.${++ipSeq}`,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): NextRequest {
  return new NextRequest(`https://brain.test/api/auth/demo${query}`, {
    method: init.method ?? 'POST',
    headers: { 'x-forwarded-for': ip, ...(init.headers ?? { origin: 'https://brain.test' }) },
    ...(init.body ? { body: init.body } : {}),
  })
}

describe('/api/auth/demo', () => {
  it('is a 404 unless DEMO_ENABLED=1, and asks auth nothing', async () => {
    delete process.env.DEMO_ENABLED
    const res = await route.POST(req('?persona=owner'))
    expect(res.status).toBe(404)
    expect(grantBodies).toHaveLength(0)
  })

  it('refuses a persona that is not one', async () => {
    const res = await route.POST(req('?persona=admin'))
    expect(res.status).toBe(400)
    expect(grantBodies).toHaveLength(0)
  })

  it('makes the demo grant server-side as the confidential client', async () => {
    await route.POST(req('?persona=manager'))
    expect(grantBodies).toHaveLength(1)
    const b = grantBodies[0]!
    expect(b.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:token-exchange')
    expect(b.get('subject_token_type')).toBe('urn:inite:params:oauth:token-type:demo-persona')
    expect(b.get('subject_token')).toBe('demo:manager')
    expect(b.get('client_id')).toBe('brain-landing')
    expect(b.get('client_secret')).toBe('test-secret')
  })

  it('signs in with the access cookie only, clears refresh, writes demo_session', async () => {
    const before = Math.floor(Date.now() / 1000)
    const res = await route.POST(req('?return_to=/ru/app/demo'))
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('https://brain.test/ru/app/demo')
    expect(res.cookies.get('access_token')?.value).toBe('DEMO-TOKEN')
    expect(res.cookies.get('access_token')?.httpOnly).toBe(true)
    expect(res.cookies.get('refresh_token')?.value).toBe('')
    expect(res.cookies.get('refresh_token')?.maxAge).toBe(0)
    const end = Number(res.cookies.get('demo_session')?.value)
    expect(end).toBeGreaterThanOrEqual(before + 1800)
    expect(end).toBeLessThanOrEqual(before + 1801)
    expect(res.cookies.get('access_token')?.maxAge).toBe(1800)
    expect(res.cookies.get('demo_session')?.maxAge).toBe(1800)
    expect(res.headers.get('set-cookie')).not.toContain('DEMO-REFRESH')
    expect(res.cookies.get('demo_session')?.httpOnly).toBe(false)
    expect(grantBodies[0]!.get('subject_token')).toBe('demo:owner')
  })

  it('ignores an off-site return_to', async () => {
    const res = await route.POST(req('?return_to=//evil.example.com/x'))
    expect(res.headers.get('location')).toBe('https://brain.test/en/app/demo')
  })

  it('refuses a token that is not a demo token of the demo tenant', async () => {
    for (const token of ['REAL-TOKEN', 'OTHER-ORG-DEMO']) {
      issued = token
      const res = await route.POST(req('?persona=owner'))
      expect(res.headers.get('location')).toContain('auth_error=demo_unavailable')
      expect(res.cookies.get('access_token')).toBeUndefined()
    }
  })

  it('counts the 30 minutes from the token\'s iat, not from now', async () => {
    tokenAge = 600
    const before = Math.floor(Date.now() / 1000)
    const res = await route.POST(req('?persona=owner'))
    expect(res.cookies.get('access_token')?.maxAge).toBe(1200)
    const end = Number(res.cookies.get('demo_session')?.value)
    expect(end).toBeGreaterThanOrEqual(before + 1200)
    expect(end).toBeLessThanOrEqual(before + 1201)
  })

  it.each(['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const)(
    'answers %s with 405 and Allow: POST, before the bucket and the grant',
    async (method) => {
      const ip = `192.0.2.4${methodSeq++}`
      for (let i = 0; i < 8; i++) {
        const res = await route[method](req('?persona=owner', ip, { method }))
        expect(res.status).toBe(405)
        expect(res.headers.get('allow')).toBe('POST')
        expect(res.headers.get('set-cookie')).toBeNull()
      }
      expect(grantBodies).toHaveLength(0)
      // None of them spent the address's minute.
      expect((await route.POST(req('?persona=owner', ip))).status).toBe(303)
    },
  )

  it('refuses a POST that no page of the site sent, before the bucket and the grant', async () => {
    const ip = '192.0.2.41'
    const refused: Record<string, string>[] = [
      {},
      { origin: 'https://evil.example.com' },
      { origin: 'null' },
      { 'sec-fetch-site': 'cross-site', origin: 'https://brain.test' },
      { 'sec-fetch-site': 'same-site', origin: 'https://brain.test' },
      { 'sec-fetch-site': 'none' },
      { referer: 'https://brain.test/en' },
    ]
    for (const headers of refused) {
      const res = await route.POST(req('?persona=owner', ip, { headers }))
      expect(res.status).toBe(403)
      expect(res.headers.get('set-cookie')).toBeNull()
    }
    expect(grantBodies).toHaveLength(0)
    expect((await route.POST(req('?persona=owner', ip))).status).toBe(303)
  })

  it('takes Sec-Fetch-Site: same-origin as the browser\'s word, whatever Origin says', async () => {
    const res = await route.POST(
      req('?persona=owner', undefined, { headers: { 'sec-fetch-site': 'same-origin', origin: 'null' } }),
    )
    expect(res.status).toBe(303)
    expect(res.cookies.get('access_token')?.value).toBe('DEMO-TOKEN')
  })

  it('reads the form\'s fields when the query carries no persona', async () => {
    const res = await route.POST(
      req('', undefined, {
        headers: {
          origin: 'https://brain.test',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: 'persona=staff&return_to=%2Fru%2Fapp%2Fdemo',
      }),
    )
    expect(res.headers.get('location')).toBe('https://brain.test/ru/app/demo')
    expect(grantBodies[0]!.get('subject_token')).toBe('demo:staff')
  })

  it('never opens on the door itself', async () => {
    const res = await route.POST(req('?return_to=/api/auth/demo%3Fpersona%3Downer'))
    expect(res.headers.get('location')).toBe('https://brain.test/en/app/demo')
  })

  it('holds a per-visitor bucket: five a minute from one address', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 6; i++) statuses.push((await route.POST(req('?persona=owner', '192.0.2.7'))).status)
    expect(statuses.slice(0, 5).every((s) => s === 303)).toBe(true)
    expect(statuses[5]).toBe(429)
    expect(grantBodies).toHaveLength(5)
  })
})
