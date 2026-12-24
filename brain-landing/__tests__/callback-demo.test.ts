/**
 * The OAuth callback never starts a demo session: a code exchange that
 * answers with a demo token sets no cookie. Only the demo door does.
 */
import { describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'

process.env.OAUTH_CLIENT_SECRET = 'test-secret'
process.env.AUTH_SERVICE_URL = 'https://auth.test'
process.env.NEXT_PUBLIC_APP_URL = 'https://brain.test'

const DEMO_ORG = 'a7a71c00-de00-4000-8000-000000000001'
const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`

async function callback(accessToken: string) {
  globalThis.fetch = vi.fn(
    async () =>
      new Response(JSON.stringify({ access_token: accessToken, refresh_token: 'R', expires_in: 300 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  ) as unknown as typeof fetch
  const { GET } = await import('@/app/api/auth/callback/route')
  return GET(
    new NextRequest('https://brain.test/api/auth/callback?code=c&state=s', {
      headers: { cookie: 'oauth_state=s; oauth_code_verifier=v; oauth_return_url=/en/app/search' },
    }),
  )
}

describe('/api/auth/callback', () => {
  it.each([
    ['the demo claim', { sub: 'ana', demo: true }],
    ['the demo organisation', { sub: 'bruno', org_id: DEMO_ORG }],
  ])('signs nobody in with a token of %s', async (_name, claims) => {
    const res = await callback(jwt(claims))
    expect(res.headers.get('location')).toContain('/auth/error?reason=demo_door_only')
    expect(res.cookies.get('access_token')).toBeUndefined()
    expect(res.cookies.get('refresh_token')).toBeUndefined()
  })

  it('signs a person in as before', async () => {
    const token = jwt({ sub: 'mike', org_id: 'acme' })
    const res = await callback(token)
    expect(res.headers.get('location')).toBe('https://brain.test/en/app/search')
    expect(res.cookies.get('access_token')?.value).toBe(token)
    expect(res.cookies.get('refresh_token')?.value).toBe('R')
  })
})
