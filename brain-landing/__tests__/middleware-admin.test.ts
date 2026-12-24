/**
 * The edge guard's admin decision: `platform_role: "superadmin"` and nothing
 * else, and never a demo persona or a token of the demo tenant.
 */
import { describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'

const DEMO_ORG = 'a7a71c00-de00-4000-8000-000000000001'

const CLAIMS: Record<string, Record<string, unknown>> = {
  SUPERADMIN: { sub: 'op', platform_role: 'superadmin' },
  ROLES_ADMIN: { sub: 'a', roles: ['admin'] },
  METADATA_ADMIN: { sub: 'b', metadata: { isAdmin: true } },
  DEMO_CLAIM: { sub: 'ana', demo: true, org_id: DEMO_ORG, platform_role: 'superadmin' },
  DEMO_ORG_NO_CLAIM: { sub: 'bruno', org_id: DEMO_ORG, platform_role: 'superadmin' },
}

vi.mock('jose', () => ({
  createRemoteJWKSet: () => ({}),
  jwtVerify: async (token: string) => {
    const payload = CLAIMS[token]
    if (!payload) throw new Error('bad token')
    return { payload }
  },
}))

process.env.OAUTH_CLIENT_ID = 'brain-landing'
process.env.AUTH_SERVICE_URL = 'https://auth.test'

async function visit(path: string, token: string) {
  const { middleware } = await import('@/middleware')
  return middleware(
    new NextRequest(`https://brain.inite.ai${path}`, {
      headers: { cookie: `access_token=${token}` },
    }),
  )
}

describe('middleware: who reaches /admin', () => {
  it('a platform superadmin does', async () => {
    expect((await visit('/en/admin/graph', 'SUPERADMIN')).status).toBe(200)
  })

  it.each(['ROLES_ADMIN', 'METADATA_ADMIN', 'DEMO_CLAIM', 'DEMO_ORG_NO_CLAIM'])(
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
