/**
 * The edge guard's admin decision: `platform_role: "superadmin"` and nothing
 * else, and never a demo persona or a token of the demo tenant.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const DEMO_ORG = 'a7a71c00-de00-4000-8000-000000000001'

const CLAIMS: Record<string, Record<string, unknown>> = {
  SUPERADMIN: { sub: 'op', platform_role: 'superadmin' },
  ROLES_ADMIN: { sub: 'a', roles: ['admin'] },
  METADATA_ADMIN: { sub: 'b', metadata: { isAdmin: true } },
  DEMO_CLAIM: { sub: 'ana', demo: true, org_id: DEMO_ORG, platform_role: 'superadmin' },
  DEMO_ORG_NO_CLAIM: { sub: 'bruno', org_id: DEMO_ORG, platform_role: 'superadmin' },
}
const NOW = () => Math.floor(Date.now() / 1000)
// Demo tokens with an age: a demo session is 30 minutes from `iat`.
const DEMO_AGED: Record<string, () => Record<string, unknown>> = {
  DEMO_FRESH: () => ({ sub: 'ana', demo: true, org_id: DEMO_ORG, platform_role: 'superadmin', iat: NOW() - 60 }),
  DEMO_ORG_FRESH: () => ({ sub: 'bruno', org_id: DEMO_ORG, platform_role: 'superadmin', iat: NOW() - 60 }),
  DEMO_OLD: () => ({ sub: 'ana', demo: true, org_id: DEMO_ORG, iat: NOW() - 3600 }),
}

vi.mock('jose', () => ({
  createRemoteJWKSet: () => ({}),
  jwtVerify: async (token: string) => {
    const payload = CLAIMS[token] ?? DEMO_AGED[token]?.()
    if (!payload) throw new Error('bad token')
    return { payload }
  },
}))

process.env.OAUTH_CLIENT_ID = 'brain-landing'
process.env.AUTH_SERVICE_URL = 'https://auth.test'

process.env.OAUTH_CLIENT_SECRET = 'test-secret'

const fetched = vi.fn(
  async () =>
    new Response(JSON.stringify({ access_token: 'DEMO_FRESH', refresh_token: 'R2' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
)
beforeEach(() => {
  fetched.mockClear()
  globalThis.fetch = fetched as unknown as typeof fetch
})

async function visit(path: string, token: string, refresh?: string) {
  const { middleware } = await import('@/middleware')
  return middleware(
    new NextRequest(`https://brain.inite.ai${path}`, {
      headers: { cookie: `access_token=${token}${refresh ? `; refresh_token=${refresh}` : ''}` },
    }),
  )
}

describe('middleware: who reaches /admin', () => {
  it('a platform superadmin does', async () => {
    expect((await visit('/en/admin/graph', 'SUPERADMIN')).status).toBe(200)
  })

  it.each([
    'ROLES_ADMIN',
    'METADATA_ADMIN',
    'DEMO_CLAIM',
    'DEMO_ORG_NO_CLAIM',
    'DEMO_FRESH',
    'DEMO_ORG_FRESH',
  ])(
    '%s is sent to sign-in',
    async (token) => {
      const res = await visit('/en/admin/graph', token)
      expect(res.status).toBe(307)
      expect(res.headers.get('location')).toContain('/api/auth/login')
    },
  )

  it('/app still takes any valid token', async () => {
    expect((await visit('/en/app/playground', 'ROLES_ADMIN')).status).toBe(200)
  })
})

describe('middleware: a demo session', () => {
  it('reaches /app for 30 minutes from its iat', async () => {
    expect((await visit('/en/app/demo', 'DEMO_FRESH')).status).toBe(200)
    expect((await visit('/en/app/demo', 'DEMO_ORG_FRESH')).status).toBe(200)
  })

  it.each(['DEMO_OLD', 'DEMO_CLAIM', 'DEMO_ORG_NO_CLAIM'])(
    '%s (past 30 minutes, or with no iat) is no session',
    async (token) => {
      const res = await visit('/en/app/demo', token)
      expect(res.status).toBe(307)
      expect(res.headers.get('location')).toContain('/api/auth/login')
    },
  )

  it('is never renewed: a refresh token beside it is dropped, not presented', async () => {
    const ended = await visit('/en/app/demo', 'DEMO_OLD', 'LEFTOVER-1')
    expect(ended.status).toBe(307)
    expect(ended.cookies.get('refresh_token')?.maxAge).toBe(0)
    const live = await visit('/en/app/demo', 'DEMO_FRESH', 'LEFTOVER-2')
    expect(live.status).toBe(200)
    expect(live.cookies.get('refresh_token')?.maxAge).toBe(0)
    // A token that no longer verifies but says demo: the same.
    const said = `h.${Buffer.from(JSON.stringify({ demo: true })).toString('base64url')}.s`
    const expired = await visit('/en/app/demo', said, 'LEFTOVER-3')
    expect(expired.status).toBe(307)
    expect(expired.cookies.get('refresh_token')?.maxAge).toBe(0)
    expect(fetched).not.toHaveBeenCalled()
  })

  it('is not started by a renewal: a refresh that answers with a demo token signs nobody in', async () => {
    const res = await visit('/en/app/demo', 'GONE', 'SOMEBODYS')
    expect(fetched).toHaveBeenCalledTimes(1)
    expect(res.status).toBe(307)
    expect(res.cookies.get('access_token')).toBeUndefined()
  })
})
