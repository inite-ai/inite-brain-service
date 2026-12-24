/**
 * A demo session resolves to the demo persona, read-only and never an
 * admin, without any verified-email binding; the edge guard and the admin
 * BFF refuse it.
 */
import { describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { isAdminFromToken, isDemoTenantToken, isDemoToken } from '@/lib/jwt-verify'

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
    expect(isDemoToken({ sub: 'm', org_id: 'acme' })).toBe(false)
    expect(isAdminFromToken(noClaim)).toBe(false)
    // The demo door itself still wants the claim.
    expect(isDemoTenantToken(noClaim)).toBe(false)
  })

  it('withUser and withAdmin treat a demo-tenant token without the claim as a demo', async () => {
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
    const { withUser, withAdmin } = await import('@/lib/server-auth')
    const { NextResponse } = await import('next/server')
    const request = () =>
      new NextRequest('https://brain.test/api/auth/me', {
        headers: { cookie: 'access_token=PERSONA' },
      })
    let seen: unknown = null
    await withUser(async (session) => {
      seen = session
      return NextResponse.json({})
    })(request())
    expect(seen).toMatchObject({ userId: 'bruno-demo', demo: true, isAdmin: false })
    let adminRan = false
    const res = await withAdmin(async () => {
      adminRan = true
      return NextResponse.json({})
    })(request())
    expect(adminRan).toBe(false)
    expect(res.status).toBe(401)
    vi.doUnmock('@/lib/jwt-verify')
  })

  it('withUser sees a demo, never an admin; withAdmin refuses it', async () => {
    vi.resetModules()
    vi.doMock('@/lib/jwt-verify', async (importOriginal) => {
      const real = await importOriginal<typeof import('@/lib/jwt-verify')>()
      return { ...real, verifyAccessToken: vi.fn(async () => demoClaims) }
    })
    const { withUser, withAdmin } = await import('@/lib/server-auth')
    const { NextResponse } = await import('next/server')
    const request = () =>
      new NextRequest('https://brain.test/api/auth/me', {
        headers: { cookie: 'access_token=DEMO' },
      })
    let seen: unknown = null
    await withUser(async (session) => {
      seen = session
      return NextResponse.json({})
    })(request())
    expect(seen).toMatchObject({ userId: 'ana-demo', demo: true, isAdmin: false })
    let adminRan = false
    const res = await withAdmin(async () => {
      adminRan = true
      return NextResponse.json({})
    })(request())
    expect(adminRan).toBe(false)
    expect(res.status).toBe(401)
    vi.doUnmock('@/lib/jwt-verify')
  })
})
