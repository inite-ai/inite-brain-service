/**
 * A demo session resolves to the demo persona, read-only and never an
 * admin, without any verified-email binding; the edge guard and the admin
 * BFF refuse it.
 */
import { describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { isAdminFromToken, isDemoTenantToken, isDemoToken } from '@/lib/jwt-verify'
import { claimsToBeDemo, isLiveSession } from '@/lib/token-claims'

vi.mock('server-only', () => ({}))

const DEMO_ORG = 'a7a71c00-de00-4000-8000-000000000001'
const demoClaims = {
  sub: 'ana-demo',
  email: 'ana@demo.invalid',
  demo: true,
  org_id: DEMO_ORG,
  org_role: 'owner',
  // Whatever else a token carries, a demo persona is never an admin.
  roles: ['admin'],
  metadata: { isAdmin: true },
  platform_role: 'superadmin',
}

describe('demo session', () => {
  it('a demo token is never an admin token', () => {
    expect(isAdminFromToken(demoClaims)).toBe(false)
    expect(isAdminFromToken({ sub: 'm', platform_role: 'superadmin' })).toBe(true)
    expect(isDemoTenantToken(demoClaims)).toBe(true)
    expect(isDemoTenantToken({ ...demoClaims, org_id: 'acme' })).toBe(false)
  })

  it('admin is platform_role superadmin and nothing else', () => {
    expect(isAdminFromToken({ sub: 'm', roles: ['admin'] })).toBe(false)
    expect(isAdminFromToken({ sub: 'm', metadata: { isAdmin: true } })).toBe(false)
    expect(isAdminFromToken({ sub: 'm', platform_role: 'admin' })).toBe(false)
    expect(isAdminFromToken({ sub: 'm', platform_role: 'superadmin' })).toBe(true)
  })

  it('a demo-tenant token without the demo claim is still a demo token', () => {
    const noClaim = { sub: 'ana-demo', org_id: DEMO_ORG, platform_role: 'superadmin' }
    expect(isDemoToken(noClaim)).toBe(true)
    expect(isDemoToken({ sub: 'ana-demo', org: DEMO_ORG })).toBe(true)
    expect(isDemoToken({ sub: 'ana-demo', org: { id: DEMO_ORG } })).toBe(true)
    expect(isDemoToken({ sub: 'm', org_id: 'acme' })).toBe(false)
    expect(isAdminFromToken(noClaim)).toBe(false)
    // The demo door itself still wants the claim.
    expect(isDemoTenantToken(noClaim)).toBe(false)
  })

  it('a demo token is a session for 30 minutes from its iat and no longer', () => {
    const now = 1_800_000_000
    expect(isLiveSession({ ...demoClaims, iat: now }, now)).toBe(true)
    expect(isLiveSession({ ...demoClaims, iat: now - 1800 }, now)).toBe(true)
    expect(isLiveSession({ ...demoClaims, iat: now - 1900 }, now)).toBe(false)
    // Without an iat, or with one from the future, its age cannot be read.
    expect(isLiveSession(demoClaims, now)).toBe(false)
    expect(isLiveSession({ ...demoClaims, iat: now + 600 }, now)).toBe(false)
    // By the organisation alone, too.
    expect(isLiveSession({ sub: 'b', org_id: DEMO_ORG, iat: now - 1900 }, now)).toBe(false)
    // Anybody else's token lives as long as auth signed it for.
    expect(isLiveSession({ sub: 'm', iat: now - 86_400 }, now)).toBe(true)
    expect(isLiveSession({ sub: 'm' }, now)).toBe(true)
  })

  it('reads an unverified token only for whether it says demo', () => {
    const jwt = (claims: object) =>
      `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
    expect(claimsToBeDemo(jwt({ sub: 'ana', demo: true }))).toBe(true)
    expect(claimsToBeDemo(jwt({ sub: 'bruno', org_id: DEMO_ORG }))).toBe(true)
    expect(claimsToBeDemo(jwt({ sub: 'm', org_id: 'acme' }))).toBe(false)
    expect(claimsToBeDemo('not-a-token')).toBe(false)
    expect(claimsToBeDemo('a.%%%.c')).toBe(false)
    expect(claimsToBeDemo(null)).toBe(false)
  })

  it('a demo session is never renewed, and a renewal never starts one', async () => {
    vi.resetModules()
    const jwt = (claims: object) =>
      `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
    const ended = jwt({ sub: 'ana-demo', demo: true, org_id: DEMO_ORG })
    vi.doMock('@/lib/jwt-verify', async (importOriginal) => {
      const real = await importOriginal<typeof import('@/lib/jwt-verify')>()
      return {
        ...real,
        // The ended demo token does not verify; what a refresh returns is a demo token.
        verifyAccessToken: vi.fn(async (token: string) =>
          token === 'RENEWED' ? { ...demoClaims, iat: Math.floor(Date.now() / 1000) } : null,
        ),
      }
    })
    process.env.OAUTH_CLIENT_SECRET = 'test-secret'
    const fetched = vi.fn(
      async () =>
        new Response(JSON.stringify({ access_token: 'RENEWED', refresh_token: 'R2' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    globalThis.fetch = fetched as unknown as typeof fetch
    const { access } = await import('@/lib/access')
    const { NextResponse } = await import('next/server')
    const handler = access.route('demo', async () => NextResponse.json({}))
    const visit = (cookie: string) =>
      handler(new NextRequest('https://brain.test/api/app/demo/graph', { headers: { cookie } }))

    // An ended demo token beside a refresh token: auth is not asked.
    const beside = await visit(`access_token=${ended}; refresh_token=LEFTOVER`)
    expect(beside.status).toBe(401)
    expect(fetched).not.toHaveBeenCalled()

    // A refresh that answers with a demo token signs nobody in.
    const renewed = await visit('refresh_token=SOMEBODYS')
    expect(renewed.status).toBe(401)
    expect(fetched).toHaveBeenCalledTimes(1)
    expect(renewed.cookies.get('access_token')).toBeUndefined()
    vi.doUnmock('@/lib/jwt-verify')
  })

  it('a session and the console guard treat a demo-tenant token without the claim as a demo', async () => {
    vi.resetModules()
    vi.doMock('@/lib/jwt-verify', async (importOriginal) => {
      const real = await importOriginal<typeof import('@/lib/jwt-verify')>()
      return {
        ...real,
        verifyAccessToken: vi.fn(async () => ({
          sub: 'bruno-demo',
          org_id: DEMO_ORG,
          roles: ['admin'],
          platform_role: 'superadmin',
        })),
      }
    })
    const { withSession } = await import('@/lib/server-auth')
    const { access } = await import('@/lib/access')
    const { NextResponse } = await import('next/server')
    const request = () =>
      new NextRequest('https://brain.test/api/auth/me', {
        headers: { cookie: 'access_token=PERSONA' },
      })
    let seen: unknown = null
    await withSession(async (session) => {
      seen = session
      return NextResponse.json({})
    })(request())
    expect(seen).toMatchObject({ userId: 'bruno-demo', demo: true, isAdmin: false })
    let adminRan = false
    const res = await access.route('ops', async () => {
      adminRan = true
      return NextResponse.json({})
    })(request())
    expect(adminRan).toBe(false)
    // The demo's own answer: it reads the demo workspace and nothing else.
    expect(res.status).toBe(403)
    expect(((await res.json()) as { code?: string }).code).toBe('demo_workspace_only')
    vi.doUnmock('@/lib/jwt-verify')
  })

  it('a session is a demo, never an admin; the console guard refuses it', async () => {
    vi.resetModules()
    vi.doMock('@/lib/jwt-verify', async (importOriginal) => {
      const real = await importOriginal<typeof import('@/lib/jwt-verify')>()
      return { ...real, verifyAccessToken: vi.fn(async () => demoClaims) }
    })
    const { withSession } = await import('@/lib/server-auth')
    const { access } = await import('@/lib/access')
    const { NextResponse } = await import('next/server')
    const request = () =>
      new NextRequest('https://brain.test/api/auth/me', {
        headers: { cookie: 'access_token=DEMO' },
      })
    let seen: unknown = null
    await withSession(async (session) => {
      seen = session
      return NextResponse.json({})
    })(request())
    expect(seen).toMatchObject({ userId: 'ana-demo', demo: true, isAdmin: false })
    let adminRan = false
    const res = await access.route('ops', async () => {
      adminRan = true
      return NextResponse.json({})
    })(request())
    expect(adminRan).toBe(false)
    // The demo's own answer: it reads the demo workspace and nothing else.
    expect(res.status).toBe(403)
    expect(((await res.json()) as { code?: string }).code).toBe('demo_workspace_only')
    vi.doUnmock('@/lib/jwt-verify')
  })
})
